/**
 * Host Remote service (`learning`) exposing open known pitfalls from `feedback-miner`,
 * stored procedural playbooks from `memory-store` or `website-playbooks`, cross-domain
 * experience metrics cards, and versioned self-healing playbook actions for Settings → Learning.
 * @module @hackdevcode/dsh-client-ui-settings-learning
 */

import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-brain'
import type {} from '@hackdevcode/dsh-feedback-miner'
import type { MemoryStoreService, ProceduralPlaybook } from '@hackdevcode/dsh-memory-store'
import type {} from '@hackdevcode/dsh-memory-store'
import type {
  ExperienceMetricsSummary,
  WebsitePlaybook,
  WebsitePlaybookAnchor,
  WebsitePlaybookProposal,
  WebsitePlaybookStep,
  WebsitePlaybookVersionEntry,
  VoicePreference,
} from '@hackdevcode/dsh-website-playbooks'
import type {} from '@hackdevcode/dsh-website-playbooks'
import { Remote, RemoteError, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import type {
  LearningApprovePlaybookProposalRequest,
  LearningApprovePlaybookProposalValue,
  LearningBringInRequest,
  LearningBringInValue,
  LearningDeletePlaybookRequest,
  LearningDeletePlaybookValue,
  LearningDeleteVoicePreferenceRequest,
  LearningDeleteVoicePreferenceValue,
  LearningFactView,
  LearningForgetFactRequest,
  LearningForgetFactValue,
  LearningInspectPlaybookRequest,
  LearningMetricCardView,
  LearningListErrorView,
  LearningListSource,
  LearningOverview,
  LearningPlaybookAnchorView,
  LearningPlaybookInspection,
  LearningPlaybookStepView,
  LearningPlaybookVersionView,
  LearningPlaybookView,
  LearningProposalDecisionRequest,
  LearningProposalDecisionValue,
  LearningProposalView,
  LearningRollbackPlaybookRequest,
  LearningRollbackPlaybookValue,
  LearningSaveValue,
  LearningVoicePreferenceView,
  LearningWebsiteProposalView,
} from './types.ts'

export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Host Learning Remote service for inspecting and managing pitfalls, playbooks, and metrics. */
    learningController: LearningController
  }
}

const MAX_LIST_ITEMS = 100
const MAX_EXCERPTS_PER_PROPOSAL = 3
const WEBSITE_PLAYBOOK_PREFIX = 'website:'
/** What a saved file says it is. */
const SAVED_KIND = 'hack-dev-code-learning'

function aggregateConfidence(successCount: number, failureCount: number): number {
  return (successCount + 1) / (successCount + failureCount + 2)
}

function anchorToView(anchor: WebsitePlaybookAnchor): LearningPlaybookAnchorView {
  return {
    kind: anchor.kind,
    value: anchor.value,
    ...anchor.label === undefined ? {} : { label: anchor.label },
    ...anchor.description === undefined ? {} : { description: anchor.description },
  }
}

function stepToView(step: WebsitePlaybookStep): LearningPlaybookStepView {
  return {
    action: step.action,
    ...step.selector === undefined ? {} : { selector: step.selector },
    notes: step.notes,
    fallbacks: (step.fallbacks ?? []).map(anchorToView),
  }
}

function websitePlaybookToView(playbook: WebsitePlaybook): LearningPlaybookView {
  return {
    id: playbook.name,
    name: playbook.name,
    domain: playbook.domain,
    source: 'website',
    trigger: playbook.title,
    steps: playbook.steps.map(step => `${step.action}${step.selector === undefined ? '' : ` (${step.selector})`}: ${step.notes}`),
    successCount: playbook.successCount,
    failureCount: playbook.failureCount,
    updatedAt: playbook.updatedAt,
    version: playbook.version,
    confidence: playbook.confidence,
    ...playbook.latencySummary === undefined ? {} : { latency: playbook.latencySummary },
    stepDetails: playbook.steps.map(stepToView),
  }
}

function memoryPlaybookToView(playbook: ProceduralPlaybook): LearningPlaybookView {
  return {
    id: playbook.id,
    name: playbook.name,
    domain: playbook.domain,
    source: 'memory',
    trigger: playbook.trigger,
    steps: [...playbook.steps],
    successCount: playbook.successCount,
    failureCount: playbook.failureCount,
    updatedAt: playbook.updatedAt,
    version: 1,
    confidence: aggregateConfidence(playbook.successCount, playbook.failureCount),
    stepDetails: playbook.steps.map(step => ({
      action: 'step',
      notes: step,
      fallbacks: [],
    })),
  }
}

function metricSummaryToView(summary: ExperienceMetricsSummary): LearningMetricCardView {
  const key = summary.key
  const id = `metric:${[key.domain ?? '', key.site ?? '', key.app ?? '', key.tool ?? '', key.taskFamily ?? ''].join('|')}`
  return {
    id,
    ...key.domain === undefined ? {} : { domain: key.domain },
    ...key.site === undefined ? {} : { site: key.site },
    ...key.app === undefined ? {} : { app: key.app },
    ...key.tool === undefined ? {} : { tool: key.tool },
    ...key.taskFamily === undefined ? {} : { taskFamily: key.taskFamily },
    attempts: summary.attempts,
    successes: summary.successes,
    failures: summary.failures,
    successRate: summary.successRate,
    retries: summary.retries,
    latency: summary.latency,
    takeovers: summary.takeovers,
    aborts: summary.aborts,
    corrections: summary.corrections,
    tokenCost: summary.tokenCost,
    ...summary.lastError === undefined ? {} : { lastError: summary.lastError },
    ...summary.lastErrorCode === undefined ? {} : { lastErrorCode: summary.lastErrorCode },
    updatedAt: summary.updatedAt,
  }
}

function versionToView(entry: WebsitePlaybookVersionEntry): LearningPlaybookVersionView {
  return {
    version: entry.version,
    title: entry.title,
    confidence: entry.confidence,
    successCount: entry.successCount,
    failureCount: entry.failureCount,
    source: entry.source,
    ...entry.restoredFromVersion === undefined ? {} : { restoredFromVersion: entry.restoredFromVersion },
    ...entry.note === undefined ? {} : { note: entry.note },
    createdAt: entry.createdAt,
  }
}

function proposalToView(proposal: WebsitePlaybookProposal): LearningWebsiteProposalView {
  return {
    id: proposal.id,
    domain: proposal.domain,
    title: proposal.title,
    summary: proposal.summary,
    proposedTitle: proposal.proposedTitle,
    proposedSteps: proposal.proposedSteps.map(stepToView),
    rationale: proposal.rationale,
    evidenceCount: proposal.evidence.length,
    status: proposal.status,
    ...proposal.lastRollbackReason === undefined ? {} : { lastRollbackReason: proposal.lastRollbackReason },
  }
}

function voicePreferenceToView(preference: VoicePreference): LearningVoicePreferenceView {
  return {
    key: preference.key,
    value: preference.value,
    evidenceCount: preference.evidenceCount,
    confidence: preference.confidence,
    sample: preference.sample,
    updatedAt: preference.updatedAt,
  }
}

/** The day as the person's calendar has it, such as `2026-12-27`. */
function localDay(now: Date): string {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-')
}

function errorCodeOf(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined
  const value: unknown = Reflect.get(error, 'code')
  return typeof value === 'string' ? value : undefined
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function listErrorOf(source: LearningListSource, action: string, error: unknown): LearningListErrorView {
  return {
    source,
    action,
    code: errorCodeOf(error) ?? 'UNKNOWN',
    message: errorMessageOf(error),
  }
}

function mapWebsiteError(error: unknown, action: string, id: string, notFoundKind?: 'proposal' | 'playbook' | 'version'): RemoteError {
  const code = errorCodeOf(error) ?? 'UNKNOWN'
  const message = errorMessageOf(error)
  if (notFoundKind !== undefined) {
    const notFound = code === 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND'
      || code === 'WEBSITE_PLAYBOOK_NOT_FOUND'
      || code === 'WEBSITE_PLAYBOOK_VERSION_NOT_FOUND'
    if (notFound) {
      return new RemoteError('learning/not-found', message, { kind: notFoundKind, id }, { cause: error })
    }
  }
  return new RemoteError('learning/action-failed', message, { action, code }, { cause: error })
}

function mapFeedbackError(error: unknown, action: string, id: string): RemoteError {
  const code = errorCodeOf(error) ?? 'UNKNOWN'
  const message = errorMessageOf(error)
  if (code === 'FEEDBACK_PROPOSAL_NOT_FOUND') {
    return new RemoteError('learning/not-found', `Proposal "${id}" was not found`, { kind: 'proposal', id }, { cause: error })
  }
  return new RemoteError('learning/action-failed', message, { action, code }, { cause: error })
}

function mapMemoryError(error: unknown, action: string, id: string): RemoteError {
  const code = errorCodeOf(error) ?? 'UNKNOWN'
  const message = errorMessageOf(error)
  if (code === 'MEMORY_NOT_FOUND') {
    return new RemoteError('learning/not-found', `Playbook "${id}" was not found`, { kind: 'playbook', id }, { cause: error })
  }
  return new RemoteError('learning/action-failed', message, { action, code }, { cause: error })
}

/** Host service backing the `ctx.remote.learning` namespace. */
export class LearningController extends TypertRemoteService {
  static inject = ['typert']

  /** @param ctx - Host Cordis context carrying `typert` and optional `feedbackMiner` / `memoryStore` / `websitePlaybooks`. */
  constructor(ctx: Context) {
    super(ctx, 'learningController', { namespace: 'learning' })
  }

  /**
   * Read open known pitfalls (pending proposals), stored playbooks, aggregated experience
   * metrics cards, and pending website playbook proposals.
   * @returns current pitfalls, playbooks, metrics, proposals, and availability flags for each backing store.
   */
  @Remote('list')
  async list(): Promise<LearningOverview> {
    const feedback = this.ctx.get('feedbackMiner')
    const memory = this.ctx.get('memoryStore')
    const website = this.ctx.get('websitePlaybooks')
    const errors: LearningListErrorView[] = []

    let proposals: LearningProposalView[] = []
    if (feedback !== undefined) {
      try {
        proposals = (await feedback.listProposals({ status: 'pending', limit: MAX_LIST_ITEMS })).map((card): LearningProposalView => ({
          id: card.id,
          kind: card.kind,
          title: card.title,
          summary: card.summary,
          ...card.domain === undefined ? {} : { domain: card.domain },
          evidenceCount: card.evidence.length,
          evidenceExcerpts: card.evidence
            .slice(-MAX_EXCERPTS_PER_PROPOSAL)
            .map(item => item.excerpt)
            .filter(excerpt => excerpt.trim().length > 0),
          proposedAction: card.proposedChange.action,
          createdAt: card.createdAt,
          updatedAt: card.updatedAt,
        }))
      } catch (error) {
        errors.push(listErrorOf('feedback', 'listProposals', error))
      }
    }

    const playbooks: LearningPlaybookView[] = []
    let facts: LearningFactView[] = []
    if (website !== undefined) {
      try {
        playbooks.push(...(await website.listPlaybooks()).map(websitePlaybookToView))
      } catch (error) {
        errors.push(listErrorOf('websitePlaybooks', 'listPlaybooks', error))
      }
    }
    if (memory !== undefined) {
      try {
        const rows = await memory.listPlaybooks({ limit: MAX_LIST_ITEMS })
        // Website playbooks are persisted in memory-store under the website: prefix;
        // the website source owns them, so never duplicate them as memory playbooks.
        playbooks.push(...rows
          .filter(row => !row.name.startsWith(WEBSITE_PLAYBOOK_PREFIX))
          .map(memoryPlaybookToView))
        const wishes = await memory.preferences()
        const about = await memory.aboutPerson(MAX_LIST_ITEMS, new Set(wishes.map(fact => fact.id)))
        facts = [...wishes, ...about].slice(0, MAX_LIST_ITEMS).map(fact => ({ id: fact.id, text: fact.content }))
      } catch (error) {
        errors.push(listErrorOf('memory', 'listPlaybooks', error))
      }
    }

    let metrics: LearningMetricCardView[] = []
    if (website !== undefined) {
      try {
        metrics = (await website.readMetrics({ limit: MAX_LIST_ITEMS })).map(metricSummaryToView)
      } catch (error) {
        errors.push(listErrorOf('metrics', 'readMetrics', error))
      }
    }

    let websiteProposals: LearningWebsiteProposalView[] = []
    if (website !== undefined) {
      try {
        websiteProposals = (await website.listPendingProposals()).map(proposalToView)
      } catch (error) {
        errors.push(listErrorOf('websiteProposals', 'listPendingProposals', error))
      }
    }

    let voicePreferences: LearningVoicePreferenceView[] = []
    if (website !== undefined) {
      try {
        voicePreferences = (await website.listVoicePreferences()).map(voicePreferenceToView)
      } catch (error) {
        errors.push(listErrorOf('voicePreferences', 'listVoicePreferences', error))
      }
    }

    return {
      proposals,
      playbooks,
      feedbackAvailable: feedback !== undefined,
      memoryAvailable: memory !== undefined,
      metrics,
      websiteProposals,
      websitePlaybooksAvailable: website !== undefined,
      voicePreferences,
      errors,
      facts,
    }
  }

  /**
   * Forget one thing remembered about the person, for good and in every backup copy.
   * @param request - the fact's id.
   * @returns whether it was still there.
   * @throws {RemoteError} `learning/unavailable` without a memory store; `learning/action-failed` otherwise.
   */
  @Remote('forgetFact')
  async forgetFact(request: LearningForgetFactRequest): Promise<LearningForgetFactValue> {
    const memory = this.memory()
    try {
      return { id: request.id, removed: (await memory.forget([request.id])).removed.length > 0 }
    } catch (error) {
      throw mapMemoryError(error, 'forgetFact', request.id)
    }
  }

  /**
   * Save everything learned (facts, lessons and studied sources) to one file in the person's Downloads folder.
   * @returns the file and how much it holds.
   * @throws {RemoteError} `learning/unavailable` without a memory store; `learning/action-failed` otherwise.
   */
  @Remote('saveAll')
  async saveAll(): Promise<LearningSaveValue> {
    const memory = this.memory()
    try {
      const learned = await memory.exportLearned()
      const sources = await this.ctx.get('brain')?.store.exportSources() ?? []
      const downloads = join(homedir(), 'Downloads')
      const path = join(existsSync(downloads) ? downloads : homedir(), `${SAVED_KIND}-${localDay(new Date())}.json`)
      // Readable by its owner only: it tells much about the person.
      await writeFile(path, `${JSON.stringify({ kind: SAVED_KIND, format: 1, ...learned, sources })}\n`, { mode: 0o600 })
      return { path, facts: learned.facts.length, lessons: learned.lessons.length, sources: sources.length }
    } catch (error) {
      throw new RemoteError('learning/action-failed', errorMessageOf(error), { action: 'saveAll', code: errorCodeOf(error) ?? 'UNKNOWN' }, { cause: error })
    }
  }

  /**
   * Add what a saved file holds and is not known here; nothing known here is lost.
   * @param request - the file's path.
   * @returns how much was new.
   * @throws {RemoteError} `learning/unavailable` without a memory store; `learning/action-failed` for a file that cannot be used.
   */
  @Remote('bringIn')
  async bringIn(request: LearningBringInRequest): Promise<LearningBringInValue> {
    const memory = this.memory()
    const refuse = (message: string, error?: unknown): RemoteError =>
      new RemoteError('learning/action-failed', message, { action: 'bringIn', code: errorCodeOf(error) ?? 'UNKNOWN' }, { cause: error })
    const path = request.path.trim().replace(/^"(.*)"$/u, '$1')
    if (!isAbsolute(path)) throw refuse('Give the full path of the saved file.')
    let saved: unknown
    try {
      saved = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      throw refuse(errorCodeOf(error) === 'ENOENT' ? `There is no file at ${path}.` : `${path} could not be read as a saved file.`, error)
    }
    if (typeof saved !== 'object' || saved === null || Reflect.get(saved, 'kind') !== SAVED_KIND) {
      throw refuse(`${path} was not saved by Hack Dev Code's Learning page.`)
    }
    try {
      const added = await memory.importLearned(saved)
      const sources = await this.ctx.get('brain')?.store.importSources(Reflect.get(saved, 'sources') ?? []) ?? 0
      return { ...added, sources }
    } catch (error) {
      throw refuse(errorMessageOf(error), error)
    }
  }

  private memory(): MemoryStoreService {
    const memory = this.ctx.get('memoryStore')
    if (memory === undefined) throw new RemoteError('learning/unavailable', 'Memory store is not mounted on this Host', { store: 'memory' })
    return memory
  }

  /**
   * Mark an open known pitfall proposal as resolved (approved), removing it from open pitfalls.
   * @param request - proposal id and optional resolution note.
   * @returns the updated proposal status.
   */
  @Remote('resolveProposal')
  async resolveProposal(request: LearningProposalDecisionRequest): Promise<LearningProposalDecisionValue> {
    const feedback = this.ctx.get('feedbackMiner')
    if (feedback === undefined) {
      throw new RemoteError('learning/unavailable', 'Feedback miner is not mounted on this Host', { store: 'feedback' })
    }
    try {
      const updated = await feedback.approveProposal(request.id, request.note)
      return { id: updated.id, status: 'approved' }
    } catch (error) {
      throw mapFeedbackError(error, 'resolveProposal', request.id)
    }
  }

  /**
   * Dismiss an open known pitfall proposal (rejected), removing it from open pitfalls.
   * @param request - proposal id and optional dismissal note.
   * @returns the updated proposal status.
   */
  @Remote('dismissProposal')
  async dismissProposal(request: LearningProposalDecisionRequest): Promise<LearningProposalDecisionValue> {
    const feedback = this.ctx.get('feedbackMiner')
    if (feedback === undefined) {
      throw new RemoteError('learning/unavailable', 'Feedback miner is not mounted on this Host', { store: 'feedback' })
    }
    try {
      const updated = await feedback.rejectProposal(request.id, request.note)
      return { id: updated.id, status: 'rejected' }
    } catch (error) {
      throw mapFeedbackError(error, 'dismissProposal', request.id)
    }
  }

  /**
   * Forget one learned Live voice preference value so future Live talk Sessions no longer apply it.
   * @param request - preference family and exact value to forget.
   * @returns whether a stored preference row was removed.
   * @throws {RemoteError} `learning/unavailable` when website playbooks are not mounted; a mapped action failure otherwise.
   */
  @Remote('deleteVoicePreference')
  async deleteVoicePreference(request: LearningDeleteVoicePreferenceRequest): Promise<LearningDeleteVoicePreferenceValue> {
    const website = this.ctx.get('websitePlaybooks')
    if (website === undefined) {
      throw new RemoteError('learning/unavailable', 'Website playbooks service is not mounted on this Host', { store: 'website' })
    }
    try {
      const removed = await website.forgetVoicePreference(request.key, request.value)
      return { key: request.key, value: request.value, removed: removed > 0 }
    } catch (error) {
      throw mapWebsiteError(error, 'deleteVoicePreference', `${request.key}:${request.value}`)
    }
  }

  /**
   * Inspect one website playbook domain: active playbook, version history, and per-key metrics.
   * @param request - normalized or raw domain to inspect.
   * @returns inspection detail with typed view projections.
   */
  @Remote('inspectPlaybook')
  async inspectPlaybook(request: LearningInspectPlaybookRequest): Promise<LearningPlaybookInspection> {
    const website = this.ctx.get('websitePlaybooks')
    if (website === undefined) {
      throw new RemoteError('learning/unavailable', 'Website playbooks service is not mounted on this Host', { store: 'website' })
    }
    try {
      const inspection = await website.inspectPlaybook(request.domain)
      return {
        domain: inspection.domain,
        ...inspection.playbook === undefined ? {} : { playbook: websitePlaybookToView(inspection.playbook) },
        versions: inspection.versions.map(versionToView),
        metrics: inspection.metrics.map(metricSummaryToView),
      }
    } catch (error) {
      throw mapWebsiteError(error, 'inspectPlaybook', request.domain, 'playbook')
    }
  }

  /**
   * Accept one pending website playbook proposal through the staged eval gate; a passing
   * evaluation promotes the new version atomically and a regression leaves the live version intact.
   * @param request - pending proposal card identifier.
   * @returns applied or rolled-back outcome with optional rollback reason.
   */
  @Remote('approvePlaybookProposal')
  async approvePlaybookProposal(request: LearningApprovePlaybookProposalRequest): Promise<LearningApprovePlaybookProposalValue> {
    const website = this.ctx.get('websitePlaybooks')
    if (website === undefined) {
      throw new RemoteError('learning/unavailable', 'Website playbooks service is not mounted on this Host', { store: 'website' })
    }
    try {
      const result = await website.acceptProposal(request.id)
      if (result.status === 'applied') {
        return { id: request.id, status: 'applied', playbook: websitePlaybookToView(result.playbook) }
      }
      return {
        id: request.id,
        status: 'rolled-back',
        reason: result.reason,
        ...result.playbook === undefined ? {} : { playbook: websitePlaybookToView(result.playbook) },
      }
    } catch (error) {
      throw mapWebsiteError(error, 'approvePlaybookProposal', request.id, 'proposal')
    }
  }

  /**
   * Roll back one website playbook to a prior version through the staged eval gate.
   * @param request - domain, optional target version, and optional reason.
   * @returns applied or rolled-back restore outcome.
   */
  @Remote('rollbackPlaybook')
  async rollbackPlaybook(request: LearningRollbackPlaybookRequest): Promise<LearningRollbackPlaybookValue> {
    const website = this.ctx.get('websitePlaybooks')
    if (website === undefined) {
      throw new RemoteError('learning/unavailable', 'Website playbooks service is not mounted on this Host', { store: 'website' })
    }
    try {
      const result = await website.rollbackPlaybook(request.domain, {
        ...request.toVersion === undefined ? {} : { toVersion: request.toVersion },
        ...request.reason === undefined ? {} : { reason: request.reason },
      })
      if (result.status === 'applied') {
        return {
          domain: result.playbook.domain,
          status: 'applied',
          playbook: websitePlaybookToView(result.playbook),
          restoredFromVersion: result.restoredFromVersion,
        }
      }
      return {
        domain: request.domain,
        status: 'rolled-back',
        reason: result.reason,
        restoredFromVersion: result.restoredFromVersion,
        ...result.playbook === undefined ? {} : { playbook: websitePlaybookToView(result.playbook) },
      }
    } catch (error) {
      throw mapWebsiteError(error, 'rollbackPlaybook', request.domain, 'playbook')
    }
  }

  /**
   * Permanently delete a stored procedural playbook by unique name. Website playbooks owned
   * by `ctx.websitePlaybooks` also drop their version history; plain memory playbooks are deleted
   * from `ctx.memoryStore`.
   * @param request - playbook name to delete.
   * @returns deletion result.
   */
  @Remote('deletePlaybook')
  async deletePlaybook(request: LearningDeletePlaybookRequest): Promise<LearningDeletePlaybookValue> {
    const website = this.ctx.get('websitePlaybooks')
    if (website !== undefined && request.name.startsWith(WEBSITE_PLAYBOOK_PREFIX)) {
      const domain = request.name.slice(WEBSITE_PLAYBOOK_PREFIX.length)
      try {
        const deleted = await website.deletePlaybook(domain)
        return { name: deleted.name, deleted: true }
      } catch (error) {
        throw mapWebsiteError(error, 'deletePlaybook', request.name, 'playbook')
      }
    }
    const memory = this.ctx.get('memoryStore')
    if (memory === undefined) {
      throw new RemoteError('learning/unavailable', 'Memory store is not mounted on this Host', { store: 'memory' })
    }
    let deleted: boolean
    try {
      // For good: a repair from an older copy must not bring it back.
      deleted = (await memory.forget([request.name])).removed.length > 0
    } catch (error) {
      throw mapMemoryError(error, 'deletePlaybook', request.name)
    }
    if (!deleted) {
      throw new RemoteError('learning/not-found', `Playbook "${request.name}" was not found`, { kind: 'playbook', id: request.name })
    }
    return { name: request.name, deleted: true }
  }
}

export default LearningController
