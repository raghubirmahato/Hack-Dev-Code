/**
 * Self-improving website playbooks service built on `@hackdevcode/dsh-memory-store`,
 * `@hackdevcode/dsh-feedback-miner`, and `@hackdevcode/dsh-self-improve` with
 * one-click proposal acceptance, staged eval gating, and live commit only after evals pass.
 * @module @hackdevcode/dsh-website-playbooks
 */

import { createHash } from 'node:crypto'
import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-memory-store'
import type { ProposalCard } from '@hackdevcode/dsh-feedback-miner'
import type {} from '@hackdevcode/dsh-feedback-miner'
import type { EvalContext, EvalOutcome } from '@hackdevcode/dsh-self-improve'
import type {} from '@hackdevcode/dsh-self-improve'
import {
  decodeWebsitePlaybook,
  derivePlaybookConfidence,
  encodeWebsiteStep,
  encodeWebsiteTrigger,
  normalizeWebsiteDomain,
  websitePlaybookName,
} from './codec.ts'
import { WebsitePlaybooksError } from './errors.ts'
import type { WebsitePlaybooksErrorCode } from './errors.ts'
import { ExperienceStore, MAX_METRICS_ROWS } from './metrics.ts'
import { buildVoicePreferenceGuidance, detectVoicePreferences } from './voice-preferences.ts'
import type {
  AcceptWebsitePlaybookResult,
  Config,
  CuaActionEvent,
  DeleteWebsitePlaybookResult,
  ExperienceMetricSample,
  ExperienceMetricsFilter,
  ExperienceMetricsSummary,
  HealWebsitePlaybookInput,
  HealWebsitePlaybookResult,
  RecordExperienceInput,
  RecordExperienceMetricsResult,
  RecordSiteOutcomeInput,
  RecordSiteOutcomeResult,
  RollbackWebsitePlaybookOptions,
  RollbackWebsitePlaybookResult,
  SaveWebsitePlaybookInput,
  WebsitePlaybook,
  WebsitePlaybookAnchor,
  WebsitePlaybookEvidenceView,
  WebsitePlaybookInspection,
  WebsitePlaybookProposal,
  WebsitePlaybookStep,
  WebsitePlaybookVersionEntry,
  VoicePreference,
  VoicePreferenceKey,
} from './types.ts'

export {
  computePercentile,
  MAX_DEDUP_KEYS,
  MAX_LATENCY_SAMPLES_PER_KEY,
  summarizeLatency,
} from './metrics.ts'
export {
  decodeWebsitePlaybook,
  decodeWebsiteStep,
  derivePlaybookConfidence,
  encodeWebsiteStep,
  encodeWebsiteTrigger,
  normalizeWebsiteDomain,
  WEBSITE_PLAYBOOK_PREFIX,
  websitePlaybookName,
} from './codec.ts'
export { WebsitePlaybooksError } from './errors.ts'
export type { WebsitePlaybooksErrorCode }
export type * from './types.ts'
declare module '@hackdevcode/cordis' {
  interface Context {
    websitePlaybooks: WebsitePlaybooksService
  }
  interface Events {
    /**
     * Emitted by Computer Use when an action starts or finishes. Only `finish`
     * events are recorded as `computer-use` experience metrics.
     * @param event - action lifecycle payload with tool, phase, timestamp, and optional result.
     * @mode emit
     */
    'cua/action'(event: CuaActionEvent): void
  }
}

/** Injectable evaluation callback verifying an isolated candidate website playbook before it is committed live. */
export type WebsitePlaybookEvalRunner = (
  candidate: WebsitePlaybook,
  previous: WebsitePlaybook | undefined,
  context: EvalContext,
) => Promise<EvalOutcome>

interface CandidatePlaybookPatch {
  readonly domain: string
  readonly proposedTitle: string
  readonly proposedSteps: readonly WebsitePlaybookStep[]
  readonly rationale: string
}

interface StagedWebsitePlaybook {
  readonly previous: WebsitePlaybook | undefined
  candidate: WebsitePlaybook | undefined
}

function defaultEvalRunner(
  candidate: WebsitePlaybook,
  _previous: WebsitePlaybook | undefined,
): Promise<EvalOutcome> {
  const valid = candidate.steps.length > 0
    && candidate.steps.every(step => step.action.trim().length > 0 && step.notes.trim().length > 0)
  return Promise.resolve({
    passed: valid,
    baselineScore: 1,
    candidateScore: valid ? 1 : 0,
    regressions: valid ? [] : ['invalid-playbook-steps'],
    details: valid ? 'Website playbook structural checks passed.' : 'Playbook must have valid non-empty steps.',
  })
}

function deriveProposedSteps(
  current: WebsitePlaybook | undefined,
  input: RecordSiteOutcomeInput,
): WebsitePlaybookStep[] {
  if (input.proposedSteps !== undefined && input.proposedSteps.length > 0) {
    return input.proposedSteps.map(step => ({
      action: step.action.trim(),
      ...step.selector !== undefined && step.selector.trim().length > 0 ? { selector: step.selector.trim() } : {},
      notes: step.notes.trim(),
    }))
  }
  const baseSteps = current === undefined ? [] : [...current.steps]
  const action = input.action?.trim() || 'recover'
  const selector = input.selector?.trim()
  const detail = input.rationale?.trim()
    || input.userComment?.trim()
    || input.errorMessage?.trim()
    || `Adjust interaction on ${normalizeWebsiteDomain(input.domain)}`
  const nextStep: WebsitePlaybookStep = {
    action,
    ...selector !== undefined && selector.length > 0 ? { selector } : {},
    notes: detail,
  }
  const duplicate = baseSteps.some(
    step => step.action === nextStep.action && step.selector === nextStep.selector && step.notes === nextStep.notes,
  )
  return duplicate ? baseSteps : [...baseSteps, nextStep]
}

function deriveFallbackPatch(card: ProposalCard, current: WebsitePlaybook | undefined): CandidatePlaybookPatch {
  const domain = card.domain !== undefined && card.domain.trim().length > 0
    ? normalizeWebsiteDomain(card.domain)
    : ''
  const actionDetail = card.proposedChange.action.trim() || card.summary
  const fallbackStep: WebsitePlaybookStep = {
    action: 'guard',
    notes: actionDetail,
  }
  const steps = current !== undefined && current.steps.length > 0
    ? [...current.steps, fallbackStep]
    : [fallbackStep]
  return {
    domain,
    proposedTitle: current?.title ?? `${domain || 'Website'} workflow`,
    proposedSteps: steps,
    rationale: actionDetail,
  }
}

function mapEvidence(card: ProposalCard): WebsitePlaybookEvidenceView[] {
  return card.evidence.map(item => ({
    signalId: item.signalId,
    signalKind: item.signalKind,
    sessionId: item.sessionId,
    timestamp: item.timestamp,
    excerpt: item.excerpt,
  }))
}

function onOptionalEvent(
  ctx: Context,
  name: string,
  listener: (...args: unknown[]) => void,
): () => void {
  const rawOn: unknown = Reflect.get(ctx, 'on')
  if (typeof rawOn !== 'function') return () => undefined
  const register = rawOn as (
    this: Context,
    event: string,
    cb: (...args: unknown[]) => void,
    options?: { global?: boolean },
  ) => () => void
  return register.call(ctx, name, listener, { global: true })
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function buildRollbackEvalOutcome(passed: boolean, regressions: readonly string[], details: string): EvalOutcome {
  return {
    passed,
    baselineScore: 1,
    candidateScore: passed ? 1 : 0,
    regressions,
    details,
  }
}

function validateWebsiteStep(step: WebsitePlaybookStep): boolean {
  try {
    encodeWebsiteStep(step)
    return true
  } catch (_invalidStep) {
    // A malformed candidate step fails structural validation instead of throwing inside the evaluator.
    return false
  }
}

function defaultHealEvalRunner(
  candidate: WebsitePlaybook,
  previous: WebsitePlaybook | undefined,
): Promise<EvalOutcome> {
  const valid = candidate.steps.length > 0 && candidate.steps.every(validateWebsiteStep)
  const changed = previous === undefined
    || JSON.stringify(candidate.steps) !== JSON.stringify(previous.steps)
  const candidateFallbacks = candidate.steps.reduce((count, step) => count + (step.fallbacks?.length ?? 0), 0)
  const previousFallbacks = previous?.steps.reduce((count, step) => count + (step.fallbacks?.length ?? 0), 0) ?? 0
  const regressions: string[] = []
  if (!valid) regressions.push('invalid-playbook-steps')
  if (!changed) regressions.push('no-heal-change')
  if (previous !== undefined && candidateFallbacks <= previousFallbacks) regressions.push('no-new-fallback-anchor')
  // A healed version has no results of its own yet, so its score cannot be compared with the old version's: it passes
  // on structure alone and starts on probation, and the post-promotion check rolls it back if it then fails more than
  // it succeeds.
  const baselineScore = previous?.confidence ?? 0.5
  const passed = regressions.length === 0
  return Promise.resolve({
    passed,
    baselineScore,
    candidateScore: passed ? candidate.confidence : 0,
    regressions,
    details: passed
      ? `Deterministic fallback healing validated with ${String(candidateFallbacks)} fallback anchor(s); `
        + 'on probation until its own results arrive.'
      : `Healing candidate rejected: ${regressions.join(', ')}.`,
  })
}

function defaultRollbackEvalRunner(
  candidate: WebsitePlaybook,
  previous: WebsitePlaybook | undefined,
): Promise<EvalOutcome> {
  const valid = candidate.steps.length > 0 && candidate.steps.every(validateWebsiteStep)
  const versionValid = previous === undefined || candidate.version === previous.version + 1
  const regressions: string[] = []
  if (!valid) regressions.push('invalid-playbook-steps')
  if (!versionValid) regressions.push('invalid-rollback-version')
  return Promise.resolve(buildRollbackEvalOutcome(
    regressions.length === 0,
    regressions,
    regressions.length === 0
      ? `Restore candidate v${String(candidate.version)} validated.`
      : `Restore candidate rejected: ${regressions.join(', ')}.`,
  ))
}

function cloneStep(step: WebsitePlaybookStep): WebsitePlaybookStep {
  const action = step.action.trim()
  const notes = step.notes.trim()
  const selector = step.selector?.trim()
  const fallbacks = step.fallbacks === undefined
    ? undefined
    : step.fallbacks.map(anchor => ({
      kind: anchor.kind,
      value: anchor.value.trim(),
      ...anchor.label === undefined || anchor.label.trim().length === 0 ? {} : { label: anchor.label.trim() },
      ...anchor.description === undefined || anchor.description.trim().length === 0
        ? {}
        : { description: anchor.description.trim() },
    }))
  return {
    action,
    ...selector === undefined || selector.length === 0 ? {} : { selector },
    notes,
    ...fallbacks === undefined || fallbacks.length === 0 ? {} : { fallbacks },
  }
}

function anchorIdentity(anchor: WebsitePlaybookAnchor): string {
  return `${anchor.kind}\u0000${anchor.value.trim()}\u0000${anchor.label?.trim() ?? ''}`
}

function mergeFallbacks(
  supplied: readonly WebsitePlaybookAnchor[],
  existing: readonly WebsitePlaybookAnchor[],
  inferred: readonly WebsitePlaybookAnchor[],
): WebsitePlaybookAnchor[] {
  const seen = new Set<string>()
  const result: WebsitePlaybookAnchor[] = []
  for (const anchor of [...supplied, ...existing, ...inferred]) {
    const value = anchor.value.trim()
    if (value.length === 0) continue
    const normalized: WebsitePlaybookAnchor = {
      kind: anchor.kind,
      value,
      ...anchor.label === undefined || anchor.label.trim().length === 0 ? {} : { label: anchor.label.trim() },
      ...anchor.description === undefined || anchor.description.trim().length === 0
        ? {}
        : { description: anchor.description.trim() },
    }
    const id = anchorIdentity(normalized)
    if (seen.has(id)) continue
    seen.add(id)
    result.push(normalized)
    if (result.length >= 12) break
  }
  return result
}

const ROLE_BY_ACTION: Readonly<Record<string, string>> = {
  click: 'button',
  dblclick: 'button',
  press: 'button',
  submit: 'button',
  fill: 'textbox',
  type: 'textbox',
  input: 'textbox',
  select: 'combobox',
  choose: 'combobox',
  check: 'checkbox',
  uncheck: 'checkbox',
  toggle: 'checkbox',
}

function inferFallbackAnchors(step: WebsitePlaybookStep): WebsitePlaybookAnchor[] {
  const action = step.action.trim().toLowerCase()
  const inferred: WebsitePlaybookAnchor[] = []
  const role = ROLE_BY_ACTION[action]
  if (role !== undefined) {
    inferred.push({ kind: 'role', value: role, description: 'Semantic role fallback inferred from the step action' })
  }
  const noteText = step.notes.trim().slice(0, 80)
  if (noteText.length > 0) {
    inferred.push({ kind: 'text', value: noteText, description: 'Visible text fallback inferred from the step note' })
  }
  if (action === 'shortcut' || action === 'press') {
    const keyValue = (step.selector?.trim() || step.notes.trim()).slice(0, 60)
    if (keyValue.length > 0) {
      inferred.push({ kind: 'shortcut', value: keyValue, description: 'Keyboard shortcut fallback inferred from the step' })
    }
  }
  if (action === 'cli' || action === 'command' || action === 'shell') {
    const cliValue = step.notes.trim().slice(0, 120)
    if (cliValue.length > 0) {
      inferred.push({ kind: 'cli', value: cliValue, description: 'CLI equivalent inferred from the step note' })
    }
  }
  if (step.selector !== undefined && step.selector.trim().length > 0 && inferred.length === 0) {
    inferred.push({
      kind: 'selector',
      value: step.selector.trim(),
      description: 'Selector anchor retained for replay when no semantic fallback applies',
    })
  }
  return inferred
}

interface LiveTalkOutcomePayload {
  readonly sessionId: string
  readonly utterance: string
  readonly reason: string
  readonly detail?: string
  readonly toolNames: readonly string[]
}

function parseLiveTalkOutcome(raw: unknown): LiveTalkOutcomePayload | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  const sessionId = nonEmptyString(record['sessionId'])
  const utterance = nonEmptyString(record['utterance'])
  if (sessionId === undefined || utterance === undefined) return undefined
  const reason = nonEmptyString(record['reason']) ?? 'failure'
  const detail = nonEmptyString(record['detail'])
  const rawTools = Array.isArray(record['toolNames']) ? record['toolNames'] : []
  const toolNames = rawTools
    .map(item => nonEmptyString(item))
    .filter((item): item is string => item !== undefined)
  return {
    sessionId,
    utterance,
    reason,
    ...detail === undefined ? {} : { detail },
    toolNames,
  }
}

function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/**
 * Cordis Host service managing self-improving per-domain website playbooks on top of
 * `ctx.memoryStore`, `ctx.feedbackMiner`, and `ctx.selfImprove`.
 */
export class WebsitePlaybooksService extends Service {
  /** Required backing services for persistence, failure mining, and eval-gated staged commits. */
  static inject = ['memoryStore', 'feedbackMiner', 'selfImprove']

  /** Plugin configuration schema validated by the Cordis loader. */
  static Config: s<Config> = s.object({
    defaultToolName: s.string().default('browser_action').description('Default tool name used when recording website failures without an explicit tool.'),
    metricsDbPath: s.string().description('Explicit SQLite path for experience metrics and playbook version history; defaults to the memoryStore database file.'),
    autoHealAfterFailures: s.natural().min(1).max(100).default(5).description('Cumulative failure-count interval at which a failing playbook attempts deterministic auto-healing.'),
    degradationFailureThreshold: s.natural().min(1).max(100).default(2).description('Post-promotion failure count that triggers automatic rollback when failures outnumber successes.'),
  })

  private readonly defaultToolName: string
  private readonly configuredMetricsDbPath: string | undefined
  private readonly autoHealAfterFailures: number
  private readonly degradationFailureThreshold: number
  private experienceStore: ExperienceStore | undefined
  private readonly patches = new Map<string, CandidatePlaybookPatch>()
  private readonly rollbackReasons = new Map<string, string>()
  private readonly inFlightAccepts = new Map<string, Promise<AcceptWebsitePlaybookResult>>()
  private readonly domainQueues = new Map<string, Promise<void>>()

  /**
   * Create the website playbooks service.
   * @param ctx - Host Cordis context providing `memoryStore`, `feedbackMiner`, and `selfImprove`.
   * @param config - optional service settings.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'websitePlaybooks')
    this.defaultToolName = config.defaultToolName !== undefined && config.defaultToolName.trim().length > 0
      ? config.defaultToolName.trim()
      : 'browser_action'
    this.configuredMetricsDbPath = config.metricsDbPath !== undefined && config.metricsDbPath.trim().length > 0
      ? config.metricsDbPath.trim()
      : undefined
    this.autoHealAfterFailures = config.autoHealAfterFailures !== undefined && config.autoHealAfterFailures >= 1
      ? Math.floor(config.autoHealAfterFailures)
      : 5
    this.degradationFailureThreshold = config.degradationFailureThreshold !== undefined && config.degradationFailureThreshold >= 1
      ? Math.floor(config.degradationFailureThreshold)
      : 2
  }

  private get experience(): ExperienceStore {
    if (this.experienceStore === undefined) {
      const path = this.configuredMetricsDbPath ?? this.ctx.memoryStore.dbPath
      this.experienceStore = new ExperienceStore(path)
    }
    return this.experienceStore
  }

  protected [Service.init](): void {
    const disposeCua = this.ctx.on('cua/action', (event) => {
      this.recordCuaAction(event)
    })
    const disposeLiveFailed = onOptionalEvent(this.ctx, 'live-talk/turn-failed', (raw: unknown) => {
      this.recordLiveTalkOutcome(raw, 'failed')
    })
    const disposeLiveCompleted = onOptionalEvent(this.ctx, 'live-talk/task-completed', (raw: unknown) => {
      this.recordLiveTalkOutcome(raw, 'completed')
    })
    this.ctx.effect(() => () => {
      disposeCua()
      disposeLiveFailed()
      disposeLiveCompleted()
      this.patches.clear()
      this.rollbackReasons.clear()
      this.inFlightAccepts.clear()
      this.domainQueues.clear()
      this.experienceStore?.close()
      this.experienceStore = undefined
    }, 'website-playbooks: clear in-memory caches and close metrics store')
  }

  private recordCuaAction(event: CuaActionEvent): void {
    if (event.phase !== 'finish') return
    const tool = nonEmptyString(event.tool)
    if (tool === undefined) return
    const action = nonEmptyString(event.action)
    const windowTitle = nonEmptyString(event.target?.windowTitle)
    const taskFamily = action !== undefined && windowTitle !== undefined
      ? `${action} (${windowTitle})`
      : action ?? windowTitle ?? 'cua-action'
    const at = typeof event.at === 'number' && Number.isFinite(event.at) ? event.at : Date.now()
    const errorText = nonEmptyString(event.error)
    const ok = event.ok === true || (event.ok === undefined && errorText === undefined)
    const durationMs = finiteNonNegative(event.durationMs)
    const sample: ExperienceMetricSample = {
      domain: 'computer-use',
      tool,
      taskFamily,
      outcome: ok ? 'success' : 'failure',
      ...durationMs === undefined ? {} : { latencyMs: durationMs },
      ...errorText === undefined ? {} : { errorMessage: errorText },
      timestamp: at,
      idempotencyKey: `cua/action:${event.sessionId ?? ''}:${tool}:${String(at)}:${taskFamily}:${ok ? 'ok' : 'fail'}`,
    }
    void this.recordExperienceMetrics(sample).catch((error: unknown) => {
      this.ctx.logger.warn('website-playbooks: failed to record computer-use action metric: %s', error)
    })
  }

  private recordLiveTalkOutcome(raw: unknown, kind: 'failed' | 'completed'): void {
    const outcome = parseLiveTalkOutcome(raw)
    if (outcome === undefined) return
    const toolText = outcome.toolNames.length > 0 ? outcome.toolNames[0] ?? 'live-talk' : 'live-talk'
    const idempotencyKey = kind === 'failed'
      ? `voice/turn-failed:${shortHash(`${outcome.sessionId}\0${outcome.utterance}\0${outcome.reason}\0${outcome.detail ?? ''}\0${outcome.toolNames.join(',')}`)}`
      : `voice/task-completed:${shortHash(`${outcome.sessionId}\0${outcome.utterance}\0${outcome.toolNames.join(',')}`)}`
    const sample: ExperienceMetricSample = kind === 'failed'
      ? {
        domain: 'voice',
        app: 'live-talk',
        tool: toolText,
        taskFamily: outcome.reason,
        outcome: 'failure',
        ...outcome.reason === 'user-correction' ? { corrected: true } : {},
        ...outcome.reason === 'user-stop' ? { aborted: true } : {},
        ...outcome.reason === 'repeated-request' ? { retries: 1 } : {},
        errorMessage: outcome.detail ?? `Live talk request "${outcome.utterance}" failed: ${outcome.reason}`,
        errorCode: `live-talk-${outcome.reason}`,
        idempotencyKey,
      }
      : {
        domain: 'voice',
        app: 'live-talk',
        tool: toolText,
        taskFamily: 'multi-step-task',
        outcome: 'success',
        idempotencyKey,
      }
    void this.recordExperienceMetrics(sample).catch((error: unknown) => {
      this.ctx.logger.warn('website-playbooks: failed to record live-talk outcome metric: %s', error)
    })
    if (kind === 'failed' && outcome.reason === 'user-correction') {
      const detected = detectVoicePreferences(outcome.utterance)
      if (detected.length > 0) {
        void (async () => {
          for (const preference of detected) {
            await this.experience.recordVoicePreference(preference.key, preference.value, outcome.utterance)
          }
        })().catch((error: unknown) => {
          this.ctx.logger.warn('website-playbooks: failed to record live-talk voice preference: %s', error)
        })
      }
    }
  }

  private enqueueDomain<T>(domain: string, task: () => Promise<T>): Promise<T> {
    const previous = this.domainQueues.get(domain) ?? Promise.resolve()
    const run = previous.then(task)
    const tail = run.then(
      () => undefined,
      () => undefined,
    )
    this.domainQueues.set(domain, tail)
    void tail.finally(() => {
      if (this.domainQueues.get(domain) === tail) {
        this.domainQueues.delete(domain)
      }
    })
    return run
  }

  private async savePlaybookUnlocked(domain: string, input: SaveWebsitePlaybookInput): Promise<WebsitePlaybook> {
    if (input.steps.length === 0) {
      throw new WebsitePlaybooksError('Website playbook must contain at least one step', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
    }
    const existing = await this.getPlaybookRaw(domain)
    const version = input.version ?? (existing === undefined ? 1 : existing.version + 1)
    const trigger = encodeWebsiteTrigger(input.title, version)
    const encodedSteps = input.steps.map(encodeWebsiteStep)

    const saved = await this.ctx.memoryStore.upsertPlaybook({
      keepFailures: true,
      name: websitePlaybookName(domain),
      domain,
      trigger,
      steps: encodedSteps,
    })
    const decoded = decodeWebsitePlaybook(saved)
    if (decoded === undefined) {
      throw new WebsitePlaybooksError(`Failed to decode saved playbook for "${domain}"`, 'WEBSITE_PLAYBOOK_INVALID_DOMAIN')
    }
    return decoded
  }

  private async getPlaybookRaw(domain: string): Promise<WebsitePlaybook | undefined> {
    const stored = await this.ctx.memoryStore.getPlaybook(websitePlaybookName(domain))
    return stored === undefined ? undefined : decodeWebsitePlaybook(stored)
  }

  private async enrichPlaybook(playbook: WebsitePlaybook): Promise<WebsitePlaybook> {
    const summary = await this.experience.summarize({ domain: playbook.domain })
    return summary.latency.count > 0
      ? { ...playbook, latencySummary: summary.latency }
      : playbook
  }

  private async recordPlaybookVersion(
    playbook: WebsitePlaybook,
    source: WebsitePlaybookVersionEntry['source'],
    extra: {
      readonly note?: string
      readonly restoredFromVersion?: number
      readonly promotionBaseline?: { readonly successCount: number; readonly failureCount: number }
    } = {},
  ): Promise<void> {
    const latency = playbook.latencySummary ?? (await this.experience.summarize({ domain: playbook.domain })).latency
    const entry: WebsitePlaybookVersionEntry = {
      domain: playbook.domain,
      version: playbook.version,
      title: playbook.title,
      confidence: playbook.confidence,
      successCount: playbook.successCount,
      failureCount: playbook.failureCount,
      ...latency.count > 0 ? { latencySummary: latency } : {},
      steps: playbook.steps,
      source,
      ...extra.restoredFromVersion === undefined ? {} : { restoredFromVersion: extra.restoredFromVersion },
      ...extra.note === undefined || extra.note.trim().length === 0 ? {} : { note: extra.note.trim() },
      promotionBaseline: extra.promotionBaseline ?? {
        successCount: playbook.successCount,
        failureCount: playbook.failureCount,
      },
      createdAt: Date.now(),
    }
    await this.experience.upsertVersion(entry)
  }

  private async restorePlaybookSnapshot(
    domain: string,
    snapshot: WebsitePlaybook | undefined,
    removedVersion?: number,
  ): Promise<void> {
    if (snapshot === undefined) {
      await this.ctx.memoryStore.deletePlaybook(websitePlaybookName(domain))
    } else {
      await this.ctx.memoryStore.upsertPlaybook({
        keepFailures: true,
        name: websitePlaybookName(domain),
        domain,
        trigger: encodeWebsiteTrigger(snapshot.title, snapshot.version),
        steps: snapshot.steps.map(encodeWebsiteStep),
      })
    }
    if (removedVersion !== undefined) {
      await this.experience.deleteVersion(domain, removedVersion)
    }
  }

  private async writeVersionOrCompensate(
    domain: string,
    previous: WebsitePlaybook | undefined,
    saved: WebsitePlaybook,
    source: WebsitePlaybookVersionEntry['source'],
    extra: {
      readonly note?: string
      readonly restoredFromVersion?: number
      readonly promotionBaseline?: { readonly successCount: number; readonly failureCount: number }
    } = {},
  ): Promise<void> {
    try {
      await this.recordPlaybookVersion(saved, source, extra)
    } catch (error) {
      try {
        await this.restorePlaybookSnapshot(domain, previous, saved.version)
      } catch (restoreError) {
        throw new WebsitePlaybooksError(
          `Failed to record playbook version and failed to restore previous playbook for "${domain}"`,
          'WEBSITE_PLAYBOOK_DB_ERROR',
          { cause: restoreError },
        )
      }
      throw error
    }
  }

  /**
   * Create or update a per-domain website playbook in `ctx.memoryStore`, recording a version
   * snapshot in the experience store. If version recording fails, the previous playbook is restored.
   * @param input - domain, title, ordered steps, and optional explicit version.
   * @returns the persisted website playbook.
   */
  async savePlaybook(input: SaveWebsitePlaybookInput): Promise<WebsitePlaybook> {
    const domain = normalizeWebsiteDomain(input.domain)
    return this.enqueueDomain(domain, async () => {
      const previous = await this.getPlaybookRaw(domain)
      const saved = await this.savePlaybookUnlocked(domain, input)
      await this.writeVersionOrCompensate(domain, previous, saved, 'save', {
        promotionBaseline: { successCount: saved.successCount, failureCount: saved.failureCount },
      })
      return this.enrichPlaybook(saved)
    })
  }

  /**
   * Look up the active website playbook for a domain.
   * @param domain - website hostname or URL.
   * @returns the active website playbook with derived confidence and latency summary, or `undefined` if none exists.
   */
  async getPlaybook(domain: string): Promise<WebsitePlaybook | undefined> {
    const normalized = normalizeWebsiteDomain(domain)
    const decoded = await this.getPlaybookRaw(normalized)
    return decoded === undefined ? undefined : this.enrichPlaybook(decoded)
  }

  /**
   * List persisted website playbooks, optionally restricted to one domain.
   * @param domain - optional domain filter.
   * @returns active website playbooks ordered by effectiveness in `memoryStore`.
   */
  async listPlaybooks(domain?: string): Promise<WebsitePlaybook[]> {
    const normalized = domain !== undefined && domain.trim().length > 0 ? normalizeWebsiteDomain(domain) : undefined
    const rows = await this.ctx.memoryStore.listPlaybooks({
      ...normalized === undefined ? {} : { domain: normalized },
      limit: 100,
    })
    const result: WebsitePlaybook[] = []
    for (const row of rows) {
      const decoded = decodeWebsitePlaybook(row)
      if (decoded !== undefined) result.push(await this.enrichPlaybook(decoded))
    }
    return result
  }

  /**
   * List Live voice response preferences learned from explicit spoken corrections.
   * @returns learned preferences with evidence counts and confidence, strongest first.
   */
  async listVoicePreferences(): Promise<VoicePreference[]> {
    return this.experience.listVoicePreferences()
  }

  /**
   * Build fixed prompt guidance for the currently learned Live voice preferences.
   * Live talk snapshots this text when a Session first assembles its prompt so KV cache stability is preserved.
   * @returns model-facing guidance, or undefined when no usable preference is stored.
   */
  async voiceGuidance(): Promise<string | undefined> {
    return buildVoicePreferenceGuidance(await this.listVoicePreferences())
  }

  /**
   * Forget one stored voice preference value, or every value in a family when value is omitted.
   * @param key - preference family.
   * @param value - optional exact value to forget.
   * @returns number of removed preference rows.
   */
  async forgetVoicePreference(key: VoicePreferenceKey, value?: string): Promise<number> {
    return this.experience.forgetVoicePreference(key, value)
  }

  /**
   * Record one experience metrics sample (idempotent when `idempotencyKey` is supplied, with
   * latency samples and duplicate keys bounded in SQLite).
   * @param sample - dimension key, outcome, and optional latency/retries/takeover/abort/correction/token cost/error.
   * @returns whether the sample was recorded and the updated summary for its key.
   */
  async recordExperienceMetrics(sample: ExperienceMetricSample): Promise<RecordExperienceMetricsResult> {
    return this.experience.record(sample)
  }

  /**
   * Simplified cross-domain experience ingestion for other packages (for example Computer Use).
   * Maps `task` to `taskFamily`, `success` to the sample outcome, and `costTokens` to `tokenCost`.
   * @param input - domain, task, success flag, and optional latency/retries/cost/error/metadata.
   * @returns whether the sample was recorded and the updated summary for its key.
   */
  async recordExperience(input: RecordExperienceInput): Promise<RecordExperienceMetricsResult> {
    const domain = input.domain.trim()
    if (domain.length === 0) {
      throw new WebsitePlaybooksError('recordExperience requires a non-empty domain', 'WEBSITE_PLAYBOOK_INVALID_METRICS')
    }
    const taskFamily = input.taskFamily?.trim() || input.task?.trim()
    return this.recordExperienceMetrics({
      domain,
      ...input.site === undefined ? {} : { site: input.site },
      ...input.app === undefined ? {} : { app: input.app },
      ...input.tool === undefined ? {} : { tool: input.tool },
      ...taskFamily === undefined || taskFamily.length === 0 ? {} : { taskFamily },
      outcome: input.success ? 'success' : 'failure',
      ...input.latencyMs === undefined ? {} : { latencyMs: input.latencyMs },
      ...input.retries === undefined ? {} : { retries: input.retries },
      ...input.costTokens === undefined ? {} : { tokenCost: input.costTokens },
      ...input.error === undefined ? {} : { errorMessage: input.error },
      ...input.errorCode === undefined ? {} : { errorCode: input.errorCode },
      ...input.takeover === undefined ? {} : { takeover: input.takeover },
      ...input.aborted === undefined ? {} : { aborted: input.aborted },
      ...input.corrected === undefined ? {} : { corrected: input.corrected },
      ...input.timestamp === undefined ? {} : { timestamp: input.timestamp },
      ...input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey },
    })
  }

  /**
   * Read aggregated experience metrics rows matching optional dimension filters.
   * @param filter - dimension filters and bounded row limit.
   * @returns matching metrics summaries ordered by attempts descending.
   */
  async readMetrics(filter: ExperienceMetricsFilter = {}): Promise<ExperienceMetricsSummary[]> {
    return this.experience.readMetrics(filter)
  }

  /**
   * Aggregate experience metrics matching optional dimension filters into one summary.
   * @param filter - optional dimension filters.
   * @returns combined metrics summary.
   */
  async metricsSummary(filter: ExperienceMetricsFilter = {}): Promise<ExperienceMetricsSummary> {
    return this.experience.summarize(filter)
  }

  /**
   * List recorded version snapshots for one website domain, newest first.
   * @param domain - website hostname or URL.
   * @returns version history entries.
   */
  async listPlaybookVersions(domain: string): Promise<WebsitePlaybookVersionEntry[]> {
    return this.experience.listVersions(normalizeWebsiteDomain(domain))
  }

  /**
   * Inspect one website domain: active playbook, version history, per-key metrics, and summary.
   * @param domain - website hostname or URL.
   * @returns full inspection view.
   */
  async inspectPlaybook(domain: string): Promise<WebsitePlaybookInspection> {
    const normalized = normalizeWebsiteDomain(domain)
    const [playbook, versions, metrics, summary] = await Promise.all([
      this.getPlaybook(normalized),
      this.experience.listVersions(normalized),
      this.experience.readMetrics({ domain: normalized, limit: MAX_METRICS_ROWS }),
      this.experience.summarize({ domain: normalized }),
    ])
    return {
      domain: normalized,
      ...playbook === undefined ? {} : { playbook },
      versions,
      metrics,
      summary,
    }
  }

  /**
   * Delete one website playbook and its version history. Recorded experience metrics are retained.
   * @param domain - website hostname or URL.
   * @returns deletion result with removed version count.
   */
  async deletePlaybook(domain: string): Promise<DeleteWebsitePlaybookResult> {
    const normalized = normalizeWebsiteDomain(domain)
    return this.enqueueDomain(normalized, async () => {
      const name = websitePlaybookName(normalized)
      const deleted = (await this.ctx.memoryStore.forget([name])).removed.length > 0
      const deletedVersions = await this.experience.deleteVersions(normalized)
      if (!deleted && deletedVersions === 0) {
        throw new WebsitePlaybooksError(`Website playbook for "${normalized}" was not found`, 'WEBSITE_PLAYBOOK_NOT_FOUND')
      }
      return { domain: normalized, name, deleted: true, deletedVersions }
    })
  }

  private async toWebsiteProposal(card: ProposalCard): Promise<WebsitePlaybookProposal> {
    const rawDomain = card.domain
    if (rawDomain === undefined || rawDomain.trim().length === 0) {
      throw new WebsitePlaybooksError(
        `Proposal "${card.id}" has no website domain attached`,
        'WEBSITE_PLAYBOOK_MISSING_DOMAIN',
      )
    }
    const domain = normalizeWebsiteDomain(rawDomain)
    const current = await this.getPlaybookRaw(domain)
    const patch = this.patches.get(card.id) ?? deriveFallbackPatch(card, current)
    const lastRollbackReason = this.rollbackReasons.get(card.id)
    return {
      id: card.id,
      domain,
      title: card.title,
      summary: card.summary,
      proposedTitle: patch.proposedTitle,
      proposedSteps: patch.proposedSteps,
      currentSteps: current?.steps ?? [],
      rationale: patch.rationale,
      evidence: mapEvidence(card),
      status: card.status,
      ...lastRollbackReason === undefined ? {} : { lastRollbackReason },
    }
  }

  private shouldAutoHeal(playbook: WebsitePlaybook): boolean {
    return playbook.failureCount > 0 && playbook.failureCount % this.autoHealAfterFailures === 0
  }

  private async maybeAutoRollbackUnlocked(
    domain: string,
    playbook: WebsitePlaybook,
  ): Promise<RollbackWebsitePlaybookResult | undefined> {
    if (playbook.version <= 1) return undefined
    const latest = await this.experience.getVersion(domain, playbook.version)
    if (latest === undefined || latest.version !== playbook.version) return undefined
    if (latest.promotionBaseline === undefined || latest.source === 'rollback') return undefined
    const postFailure = playbook.failureCount - latest.promotionBaseline.failureCount
    const postSuccess = playbook.successCount - latest.promotionBaseline.successCount
    if (postFailure < this.degradationFailureThreshold || postFailure <= postSuccess) return undefined
    return this.rollbackPlaybookUnlocked(domain, {
      reason: `Post-promotion metrics degraded for v${String(playbook.version)}: `
        + `${String(postFailure)} failures vs ${String(postSuccess)} successes.`,
    }, defaultRollbackEvalRunner)
  }

  private async healPlaybookUnlocked(
    domain: string,
    input: HealWebsitePlaybookInput,
    evalRunner: WebsitePlaybookEvalRunner,
  ): Promise<HealWebsitePlaybookResult> {
    const previous = await this.getPlaybookRaw(domain)
    if (previous === undefined) {
      throw new WebsitePlaybooksError(`Website playbook for "${domain}" was not found`, 'WEBSITE_PLAYBOOK_NOT_FOUND')
    }
    const baseSteps = input.proposedSteps !== undefined && input.proposedSteps.length > 0
      ? input.proposedSteps.map(cloneStep)
      : previous.steps.map(cloneStep)
    const selectorFilter = input.failedSelector?.trim()
    const actionFilter = input.failedAction?.trim()
    let targets: number[]
    if (selectorFilter !== undefined && selectorFilter.length > 0) {
      targets = baseSteps.map((step, index) => step.selector === selectorFilter ? index : -1).filter(index => index >= 0)
    } else if (actionFilter !== undefined && actionFilter.length > 0) {
      targets = baseSteps.map((step, index) => step.action.toLowerCase() === actionFilter.toLowerCase() ? index : -1)
        .filter(index => index >= 0)
    } else {
      targets = baseSteps.map((_step, index) => index)
    }
    if (selectorFilter !== undefined && selectorFilter.length > 0 && targets.length === 0
      && actionFilter !== undefined && actionFilter.length > 0) {
      targets = baseSteps.map((step, index) => step.action.toLowerCase() === actionFilter.toLowerCase() ? index : -1)
        .filter(index => index >= 0)
    }
    const targetSet = new Set(targets)
    const supplied = input.fallbackAnchors ?? []
    const steps: WebsitePlaybookStep[] = []
    let addedFallbacks = 0
    for (let index = 0; index < baseSteps.length; index += 1) {
      const step = baseSteps[index]
      if (step === undefined) continue
      if (!targetSet.has(index)) {
        steps.push(step)
        continue
      }
      const existing = step.fallbacks ?? []
      const inferred = inferFallbackAnchors(step)
      const merged = mergeFallbacks(supplied, existing, inferred)
      addedFallbacks += Math.max(0, merged.length - existing.length)
      steps.push(merged.length > 0 ? { ...step, fallbacks: merged } : step)
    }
    const previousVersion = previous.version
    const nextVersion = previousVersion + 1
    let healedCandidate: WebsitePlaybook | undefined
    const evalResult = await this.ctx.selfImprove.evaluateDataMutation<StagedWebsitePlaybook>({
      id: `website-playbook-heal-${domain}-v${String(nextVersion)}`,
      title: `Heal website playbook for ${domain}`,
      mutation: {
        stage: () => Promise.resolve({ previous, candidate: undefined }),
        apply: (staged) => {
          const candidate: WebsitePlaybook = {
            domain,
            name: websitePlaybookName(domain),
            title: previous.title,
            steps,
            version: nextVersion,
            successCount: previous.successCount,
            failureCount: previous.failureCount,
            // The old version's record says nothing about the healed steps: the candidate starts at the neutral score.
            confidence: derivePlaybookConfidence(0, 0),
            updatedAt: Date.now(),
          }
          for (const step of candidate.steps) encodeWebsiteStep(step)
          staged.candidate = candidate
          return Promise.resolve()
        },
        commit: async (staged) => {
          const candidate = staged.candidate
          if (candidate === undefined) {
            throw new WebsitePlaybooksError(
              `Staged healed website playbook for "${domain}" was not constructed`,
              'WEBSITE_PLAYBOOK_INVALID_DOMAIN',
            )
          }
          const saved = await this.savePlaybookUnlocked(domain, {
            domain,
            title: candidate.title,
            steps: candidate.steps,
            version: candidate.version,
          })
          await this.writeVersionOrCompensate(domain, staged.previous, saved, 'heal', {
            ...input.reason === undefined ? {} : { note: input.reason },
            promotionBaseline: { successCount: saved.successCount, failureCount: saved.failureCount },
          })
          healedCandidate = saved
        },
        discard: () => Promise.resolve(),
      },
      evaluate: (staged, context) => {
        const candidate = staged.candidate
        if (candidate === undefined) {
          return Promise.resolve({
            passed: false,
            baselineScore: previous.confidence,
            candidateScore: 0,
            regressions: ['missing-heal-candidate'],
            details: 'Healed website playbook candidate was not constructed.',
          })
        }
        return evalRunner(candidate, staged.previous, context)
      },
    })
    if (evalResult.status === 'applied') {
      const finalPlaybook = healedCandidate ?? await this.getPlaybookRaw(domain)
      if (finalPlaybook === undefined) {
        throw new WebsitePlaybooksError(`Healed playbook for "${domain}" could not be reloaded`, 'WEBSITE_PLAYBOOK_NOT_FOUND')
      }
      return {
        status: 'applied',
        applied: true,
        playbook: await this.enrichPlaybook(finalPlaybook),
        previousVersion,
        evalOutcome: evalResult.evalOutcome,
        addedFallbacks,
      }
    }
    return {
      status: 'rolled-back',
      applied: false,
      playbook: await this.getPlaybook(domain),
      previousVersion,
      evalOutcome: evalResult.evalOutcome,
      reason: evalResult.reason,
      addedFallbacks,
    }
  }

  /**
   * Deterministically heal a website playbook after repeated failures or an explicit failure signal.
   * Builds a candidate with ordered fallback anchors (supplied fallbacks first, existing anchors,
   * then inferred semantic/text/shortcut/CLI anchors), evaluates it through
   * `ctx.selfImprove.evaluateDataMutation` shadow validation, and atomically promotes it only when
   * the evaluation passes with no regressions; otherwise the previous live version stays active.
   * @param input - domain, optional failed step selector/action, fallback anchors, candidate steps, and reason.
   * @param evalRunner - optional evaluation callback; defaults to deterministic structural/shadow validation.
   * @returns applied or rolled-back healing outcome.
   */
  async healPlaybook(
    input: HealWebsitePlaybookInput,
    evalRunner: WebsitePlaybookEvalRunner = defaultHealEvalRunner,
  ): Promise<HealWebsitePlaybookResult> {
    const domain = normalizeWebsiteDomain(input.domain)
    return this.enqueueDomain(domain, () => this.healPlaybookUnlocked(domain, input, evalRunner))
  }

  private async rollbackPlaybookUnlocked(
    domain: string,
    options: RollbackWebsitePlaybookOptions,
    evalRunner: WebsitePlaybookEvalRunner,
  ): Promise<RollbackWebsitePlaybookResult> {
    const current = await this.getPlaybookRaw(domain)
    if (current === undefined) {
      throw new WebsitePlaybooksError(`Website playbook for "${domain}" was not found`, 'WEBSITE_PLAYBOOK_NOT_FOUND')
    }
    const versions = await this.experience.listVersions(domain)
    let target: WebsitePlaybookVersionEntry | undefined
    if (options.toVersion !== undefined) {
      if (!Number.isInteger(options.toVersion) || options.toVersion < 1) {
        throw new WebsitePlaybooksError('Rollback toVersion must be a positive integer', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
      }
      target = versions.find(entry => entry.version === options.toVersion)
      if (target === undefined) {
        throw new WebsitePlaybooksError(
          `Website playbook version ${String(options.toVersion)} for "${domain}" was not found`,
          'WEBSITE_PLAYBOOK_VERSION_NOT_FOUND',
        )
      }
    } else {
      target = versions.find(entry => entry.version < current.version)
      if (target === undefined) {
        throw new WebsitePlaybooksError(
          `Website playbook for "${domain}" has no prior version to restore`,
          'WEBSITE_PLAYBOOK_NO_PREVIOUS_VERSION',
        )
      }
    }
    if (target.version >= current.version) {
      throw new WebsitePlaybooksError(
        `Rollback target v${String(target.version)} must be older than active v${String(current.version)}`,
        'WEBSITE_PLAYBOOK_INVALID_ARGUMENT',
      )
    }
    const previousVersion = current.version
    const restoredFromVersion = target.version
    const restoredTitle = target.title
    const restoredSteps = target.steps.map(cloneStep)
    let restoredCandidate: WebsitePlaybook | undefined
    const evalResult = await this.ctx.selfImprove.evaluateDataMutation<StagedWebsitePlaybook>({
      id: `website-playbook-rollback-${domain}-v${String(previousVersion + 1)}`,
      title: `Rollback website playbook for ${domain}`,
      mutation: {
        stage: () => Promise.resolve({ previous: current, candidate: undefined }),
        apply: (staged) => {
          const candidate: WebsitePlaybook = {
            domain,
            name: websitePlaybookName(domain),
            title: restoredTitle,
            steps: restoredSteps,
            version: previousVersion + 1,
            successCount: current.successCount,
            failureCount: current.failureCount,
            confidence: derivePlaybookConfidence(current.successCount, current.failureCount),
            updatedAt: Date.now(),
          }
          for (const step of candidate.steps) encodeWebsiteStep(step)
          staged.candidate = candidate
          return Promise.resolve()
        },
        commit: async (staged) => {
          const candidate = staged.candidate
          if (candidate === undefined) {
            throw new WebsitePlaybooksError(
              `Staged rollback website playbook for "${domain}" was not constructed`,
              'WEBSITE_PLAYBOOK_INVALID_DOMAIN',
            )
          }
          const saved = await this.savePlaybookUnlocked(domain, {
            domain,
            title: candidate.title,
            steps: candidate.steps,
            version: candidate.version,
          })
          await this.writeVersionOrCompensate(domain, staged.previous, saved, 'rollback', {
            ...options.reason === undefined ? {} : { note: options.reason },
            restoredFromVersion,
            promotionBaseline: { successCount: saved.successCount, failureCount: saved.failureCount },
          })
          restoredCandidate = saved
        },
        discard: () => Promise.resolve(),
      },
      evaluate: (staged, context) => {
        const candidate = staged.candidate
        if (candidate === undefined) {
          return Promise.resolve(buildRollbackEvalOutcome(
            false,
            ['missing-rollback-candidate'],
            'Rollback candidate was not constructed.',
          ))
        }
        return evalRunner(candidate, staged.previous, context)
      },
    })
    if (evalResult.status === 'applied') {
      const finalPlaybook = restoredCandidate ?? await this.getPlaybookRaw(domain)
      if (finalPlaybook === undefined) {
        throw new WebsitePlaybooksError(`Restored playbook for "${domain}" could not be reloaded`, 'WEBSITE_PLAYBOOK_NOT_FOUND')
      }
      return {
        status: 'applied',
        applied: true,
        playbook: await this.enrichPlaybook(finalPlaybook),
        previousVersion,
        restoredFromVersion,
        evalOutcome: evalResult.evalOutcome,
      }
    }
    return {
      status: 'rolled-back',
      applied: false,
      playbook: await this.getPlaybook(domain),
      previousVersion,
      restoredFromVersion,
      evalOutcome: evalResult.evalOutcome,
      reason: evalResult.reason,
    }
  }

  /**
   * Explicitly rollback a website playbook to a prior version (defaults to the newest version
   * older than the active one) through the staged evaluation gate. The restore is promoted as a
   * new monotonic version with `restoredFromVersion` recorded in version history.
   * @param domain - website hostname or URL.
   * @param options - optional target version and reason.
   * @param evalRunner - optional verification callback; defaults to structural/version validation.
   * @returns applied or rolled-back rollback outcome.
   */
  async rollbackPlaybook(
    domain: string,
    options: RollbackWebsitePlaybookOptions = {},
    evalRunner: WebsitePlaybookEvalRunner = defaultRollbackEvalRunner,
  ): Promise<RollbackWebsitePlaybookResult> {
    const normalized = normalizeWebsiteDomain(domain)
    return this.enqueueDomain(normalized, () => this.rollbackPlaybookUnlocked(normalized, options, evalRunner))
  }

  /**
   * Record a website interaction outcome: stores one experience metrics sample, updates
   * `successCount`/`failureCount` in `ctx.memoryStore`, triggers deterministic auto-rollback
   * when post-promotion metrics degraded, optionally auto-heals on repeated failures, and
   * feeds failures into `ctx.feedbackMiner` to produce a pending website playbook proposal.
   * @param input - domain, outcome flag, sessionId, failure/patch details, and optional metric fields.
   * @returns updated playbook (if present), mined signal/proposal, and any healing/rollback outcome.
   */
  async recordSiteOutcome(input: RecordSiteOutcomeInput): Promise<RecordSiteOutcomeResult> {
    const domain = normalizeWebsiteDomain(input.domain)
    const sessionId = input.sessionId.trim()
    if (sessionId.length === 0) {
      throw new WebsitePlaybooksError('recordSiteOutcome requires a non-empty sessionId', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
    }

    return this.enqueueDomain(domain, async () => {
      const toolName = input.tool?.trim() || this.defaultToolName
      const failureMessage = input.errorMessage?.trim()
        || input.userComment?.trim()
        || input.rationale?.trim()
        || 'site interaction failed'
      await this.recordExperienceMetrics({
        domain,
        site: domain,
        tool: toolName,
        taskFamily: input.action?.trim() || 'site-interaction',
        outcome: input.succeeded ? 'success' : 'failure',
        ...input.latencyMs === undefined ? {} : { latencyMs: input.latencyMs },
        ...input.retries === undefined ? {} : { retries: input.retries },
        ...input.takeover === undefined ? {} : { takeover: input.takeover },
        ...input.aborted === undefined ? {} : { aborted: input.aborted },
        ...input.corrected === undefined ? {} : { corrected: input.corrected },
        ...input.tokenCost === undefined ? {} : { tokenCost: input.tokenCost },
        ...input.succeeded ? {} : { errorMessage: failureMessage },
        ...input.succeeded || input.errorCode?.trim() === undefined ? {} : { errorCode: input.errorCode.trim() },
        ...input.metricsIdempotencyKey === undefined ? {} : { idempotencyKey: input.metricsIdempotencyKey },
      })

      const existing = await this.getPlaybookRaw(domain)
      let playbook = existing
      if (existing !== undefined) {
        const updated = await this.ctx.memoryStore.recordPlaybookOutcome(existing.name, input.succeeded)
        playbook = decodeWebsitePlaybook(updated)
      }

      if (input.succeeded) {
        return {
          domain,
          ...playbook === undefined ? {} : { playbook: await this.enrichPlaybook(playbook) },
        }
      }

      let healing: HealWebsitePlaybookResult | undefined
      let rollback: RollbackWebsitePlaybookResult | undefined
      let healingError: string | undefined
      let rollbackError: string | undefined
      if (playbook !== undefined) {
        try {
          rollback = await this.maybeAutoRollbackUnlocked(domain, playbook)
        } catch (error) {
          rollbackError = error instanceof Error ? error.message : String(error)
          this.ctx.logger.warn('website-playbooks: automatic rollback check failed for %s: %s', domain, rollbackError)
        }
        if (rollback?.status === 'applied') {
          playbook = rollback.playbook
        } else if (rollback === undefined && this.shouldAutoHeal(playbook)) {
          try {
            healing = await this.healPlaybookUnlocked(domain, {
              domain,
              ...input.action?.trim() === undefined ? {} : { failedAction: input.action.trim() },
              ...input.selector?.trim() === undefined ? {} : { failedSelector: input.selector.trim() },
              ...input.fallbackAnchors === undefined ? {} : { fallbackAnchors: input.fallbackAnchors },
              ...input.proposedSteps === undefined ? {} : { proposedSteps: input.proposedSteps },
              reason: `Auto-heal after ${String(playbook.failureCount)} cumulative failures on ${domain}`,
            }, defaultHealEvalRunner)
          } catch (error) {
            healingError = error instanceof Error ? error.message : String(error)
            this.ctx.logger.warn('website-playbooks: automatic heal failed for %s: %s', domain, healingError)
          }
          if (healing?.status === 'applied') playbook = healing.playbook
        }
      }

      const proposedSteps = deriveProposedSteps(playbook, input)
      for (const step of proposedSteps) encodeWebsiteStep(step)
      const proposedTitle = input.proposedTitle?.trim() || playbook?.title || `${domain} workflow`
      const rationale = input.rationale?.trim()
        || input.userComment?.trim()
        || input.errorMessage?.trim()
        || `Update ${domain} playbook after site interaction failure`

      const trimmedUserComment = input.userComment?.trim()
      const hasUserCommentOnly = trimmedUserComment !== undefined
        && trimmedUserComment.length > 0
        && (input.errorMessage === undefined || input.errorMessage.trim().length === 0)

      const sideOutcomes = {
        ...healing === undefined ? {} : { healing },
        ...rollback === undefined ? {} : { rollback },
        ...healingError === undefined ? {} : { healingError },
        ...rollbackError === undefined ? {} : { rollbackError },
      }

      let mined
      if (hasUserCommentOnly) {
        mined = await this.ctx.feedbackMiner.ingestThumbsDown({
          sessionId,
          messageId: `${domain}:${input.action?.trim() || 'interaction'}`,
          category: 'website-playbook',
          comment: trimmedUserComment,
          domain,
        })
      } else {
        mined = await this.ctx.feedbackMiner.ingestToolError({
          sessionId,
          tool: toolName,
          ...input.errorCode === undefined ? {} : { errorCode: input.errorCode },
          errorMessage: input.errorMessage?.trim() || rationale,
          ...input.selector === undefined && input.action === undefined
            ? {}
            : { argsSummary: JSON.stringify({ domain, action: input.action, selector: input.selector }) },
          domain,
        })
      }

      if (mined.proposal === undefined) {
        return {
          domain,
          ...playbook === undefined ? {} : { playbook: await this.enrichPlaybook(playbook) },
          signalId: mined.signalId,
          ...sideOutcomes,
        }
      }

      this.patches.set(mined.proposal.id, {
        domain,
        proposedTitle,
        proposedSteps,
        rationale,
      })

      const proposal = await this.toWebsiteProposal(mined.proposal)
      return {
        domain,
        ...playbook === undefined ? {} : { playbook: await this.enrichPlaybook(playbook) },
        signalId: mined.signalId,
        proposal,
        ...sideOutcomes,
      }
    })
  }

  /**
   * List pending website playbook proposals ready for one-click review.
   * @param domain - optional website domain filter.
   * @returns pending website playbook proposals enriched with current and proposed steps.
   */
  async listPendingProposals(domain?: string): Promise<WebsitePlaybookProposal[]> {
    const normalized = domain !== undefined && domain.trim().length > 0 ? normalizeWebsiteDomain(domain) : undefined
    const cards = await this.ctx.feedbackMiner.listProposals({
      status: 'pending',
      ...normalized === undefined ? {} : { domain: normalized },
    })
    const results: WebsitePlaybookProposal[] = []
    for (const card of cards) {
      if (card.domain === undefined || card.domain.trim().length === 0) continue
      results.push(await this.toWebsiteProposal(card))
    }
    return results
  }

  /**
   * One-click accept for a pending website playbook proposal.
   * Deduplicates concurrent calls for the same `proposalId`, serializes updates per domain,
   * and evaluates a candidate playbook built in memory through `ctx.selfImprove.evaluateDataMutation`.
   * The live `ctx.memoryStore` playbook is untouched during evaluation; only a passing eval with
   * zero regressions commits the new version (a single atomic upsert) and approves the E2 proposal.
   * A regression or thrown evaluation discards the staged candidate, leaving the previous playbook
   * and pending proposal unchanged.
   * @param proposalId - pending `feedbackMiner` proposal card identifier.
   * @param evalRunner - optional site evaluation callback receiving the isolated candidate
   *   and previous playbook; defaults to structural validation.
   * @returns `{ status: 'applied', ... }` or `{ status: 'rolled-back', ... }`.
   */
  acceptProposal(
    proposalId: string,
    evalRunner: WebsitePlaybookEvalRunner = defaultEvalRunner,
  ): Promise<AcceptWebsitePlaybookResult> {
    const trimmedId = proposalId.trim()
    if (trimmedId.length === 0) {
      return Promise.reject(
        new WebsitePlaybooksError('Proposal id must be non-empty', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT'),
      )
    }

    const existingInFlight = this.inFlightAccepts.get(trimmedId)
    if (existingInFlight !== undefined) return existingInFlight

    const run = (async (): Promise<AcceptWebsitePlaybookResult> => {
      const initialCard = await this.ctx.feedbackMiner.getProposal(trimmedId)
      if (initialCard === undefined) {
        throw new WebsitePlaybooksError(`Proposal "${trimmedId}" was not found`, 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND')
      }
      if (initialCard.status !== 'pending') {
        throw new WebsitePlaybooksError(
          `Proposal "${trimmedId}" is already ${initialCard.status}`,
          'WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING',
        )
      }
      if (initialCard.domain === undefined || initialCard.domain.trim().length === 0) {
        throw new WebsitePlaybooksError(
          `Proposal "${trimmedId}" has no website domain attached`,
          'WEBSITE_PLAYBOOK_MISSING_DOMAIN',
        )
      }
      const domain = normalizeWebsiteDomain(initialCard.domain)

      return this.enqueueDomain(domain, async () => {
        const card = await this.ctx.feedbackMiner.getProposal(trimmedId)
        if (card === undefined) {
          throw new WebsitePlaybooksError(`Proposal "${trimmedId}" was not found`, 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND')
        }
        if (card.status !== 'pending') {
          throw new WebsitePlaybooksError(
            `Proposal "${trimmedId}" is already ${card.status}`,
            'WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING',
          )
        }

        const view = await this.toWebsiteProposal(card)
        let committedCandidate: WebsitePlaybook | undefined
        let previousForCompensation: WebsitePlaybook | undefined

        const restoreSnapshot = async (snapshot: WebsitePlaybook | undefined): Promise<void> => {
          await this.restorePlaybookSnapshot(domain, snapshot, committedCandidate?.version)
        }

        const evalResult = await this.ctx.selfImprove.evaluateDataMutation<StagedWebsitePlaybook>({
          id: `website-playbook-${trimmedId}`,
          title: view.title,
          mutation: {
            stage: async () => {
              const previous = await this.getPlaybookRaw(domain)
              previousForCompensation = previous
              return { previous, candidate: previous }
            },
            apply: (staged) => {
              const previous = staged.previous
              const candidate: WebsitePlaybook = {
                domain,
                name: websitePlaybookName(domain),
                title: view.proposedTitle,
                steps: view.proposedSteps,
                version: (previous?.version ?? 0) + 1,
                successCount: previous?.successCount ?? 0,
                failureCount: previous?.failureCount ?? 0,
                confidence: derivePlaybookConfidence(previous?.successCount ?? 0, previous?.failureCount ?? 0),
                updatedAt: Date.now(),
              }
              // Validate encodability on the staged record before evaluation or live commit.
              encodeWebsiteTrigger(candidate.title, candidate.version)
              for (const step of candidate.steps) encodeWebsiteStep(step)
              staged.candidate = candidate
              return Promise.resolve()
            },
            commit: async (staged) => {
              const candidate = staged.candidate
              if (candidate === undefined) {
                throw new WebsitePlaybooksError(
                  `Staged website playbook for "${domain}" was not constructed`,
                  'WEBSITE_PLAYBOOK_INVALID_DOMAIN',
                )
              }
              const saved = await this.savePlaybookUnlocked(domain, {
                domain,
                title: candidate.title,
                steps: candidate.steps,
                version: candidate.version,
              })
              await this.writeVersionOrCompensate(domain, staged.previous, saved, 'accept', {
                note: `Applied proposal ${trimmedId}`,
                promotionBaseline: { successCount: saved.successCount, failureCount: saved.failureCount },
              })
              committedCandidate = saved
            },
            discard: () => Promise.resolve(),
          },
          evaluate: (staged, context) => {
            const candidate = staged.candidate
            if (candidate === undefined) {
              return Promise.resolve({
                passed: false,
                baselineScore: 1,
                candidateScore: 0,
                regressions: ['missing-candidate-playbook'],
                details: 'Candidate website playbook was not present during evaluation.',
              })
            }
            return evalRunner(candidate, staged.previous, context)
          },
        })

        if (evalResult.status === 'applied') {
          let approvedCard: ProposalCard
          try {
            approvedCard = await this.ctx.feedbackMiner.approveProposal(
              trimmedId,
              `Applied website playbook update for ${domain} (score ${evalResult.evalOutcome.candidateScore}).`,
            )
          } catch (approveError) {
            await restoreSnapshot(previousForCompensation)
            throw approveError
          }
          this.rollbackReasons.delete(trimmedId)
          const finalPlaybook = committedCandidate ?? await this.getPlaybook(domain)
          if (finalPlaybook === undefined) {
            throw new WebsitePlaybooksError(`Applied playbook for "${domain}" could not be reloaded`, 'WEBSITE_PLAYBOOK_INVALID_DOMAIN')
          }
          const approvedView = await this.toWebsiteProposal(approvedCard)
          this.patches.delete(trimmedId)
          return {
            status: 'applied',
            applied: true,
            proposal: approvedView,
            playbook: await this.enrichPlaybook(finalPlaybook),
            evalOutcome: evalResult.evalOutcome,
          }
        }

        this.rollbackReasons.set(trimmedId, evalResult.reason)
        // The staged candidate was discarded without touching live memoryStore state.
        const restoredPlaybook = await this.getPlaybook(domain)
        const pendingCard = await this.ctx.feedbackMiner.getProposal(trimmedId) ?? card
        const rolledBackView = await this.toWebsiteProposal(pendingCard)
        return {
          status: 'rolled-back',
          applied: false,
          proposal: rolledBackView,
          playbook: restoredPlaybook,
          evalOutcome: evalResult.evalOutcome,
          reason: evalResult.reason,
        }
      })
    })().finally(() => {
      if (this.inFlightAccepts.get(trimmedId) === run) {
        this.inFlightAccepts.delete(trimmedId)
      }
    })

    this.inFlightAccepts.set(trimmedId, run)
    return run
  }

  /**
   * Reject a pending website playbook proposal without modifying the active playbook.
   * @param proposalId - pending `feedbackMiner` proposal card identifier.
   * @param note - optional reviewer rejection note.
   * @returns the rejected website playbook proposal view.
   */
  async rejectProposal(proposalId: string, note?: string): Promise<WebsitePlaybookProposal> {
    const trimmedId = proposalId.trim()
    if (trimmedId.length === 0) {
      throw new WebsitePlaybooksError('Proposal id must be non-empty', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
    }
    const existing = await this.ctx.feedbackMiner.getProposal(trimmedId)
    if (existing === undefined) {
      throw new WebsitePlaybooksError(`Proposal "${trimmedId}" was not found`, 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND')
    }
    const domain = existing.domain !== undefined && existing.domain.trim().length > 0
      ? normalizeWebsiteDomain(existing.domain)
      : undefined
    const runReject = async (): Promise<WebsitePlaybookProposal> => {
      const current = await this.ctx.feedbackMiner.getProposal(trimmedId)
      if (current === undefined) {
        throw new WebsitePlaybooksError(`Proposal "${trimmedId}" was not found`, 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND')
      }
      if (current.status !== 'pending') {
        throw new WebsitePlaybooksError(
          `Proposal "${trimmedId}" is already ${current.status}`,
          'WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING',
        )
      }
      const rejectedCard = await this.ctx.feedbackMiner.rejectProposal(trimmedId, note)
      this.rollbackReasons.delete(trimmedId)
      const view = await this.toWebsiteProposal(rejectedCard)
      this.patches.delete(trimmedId)
      return view
    }
    return domain === undefined ? runReject() : this.enqueueDomain(domain, runReject)
  }
}

export default WebsitePlaybooksService
