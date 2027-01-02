/**
 * Basic replay-aware compaction backend.
 *
 * @module @hackdevcode/dsh-compaction-basic
 */

import { Context, Service } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { CompactionEngine, isCompactCheckpointSource, ManualCompactionError } from '@hackdevcode/dsh-compaction'
import type { CompactionResult, CompactionTrigger } from '@hackdevcode/dsh-compaction'
import type { EpochHeader, Session, SessionSeq } from '@hackdevcode/dsh-session'
import type { ProjectionHandle } from '@hackdevcode/dsh-session-projection'
import { CONTEXT_WINDOW_EXCEEDED_CODE, HarnessError, LlmError } from '@hackdevcode/dsh-llm'
import type { LlmCallConfig } from '@hackdevcode/dsh-llm'
import { assertNever } from '@hackdevcode/dsh-util-values'
import type { Agent, ModelSelection, PreStepDecision } from '@hackdevcode/dsh-agent'
import type { TokenMeasurement } from '@hackdevcode/dsh-token-meter'
import type { CommandId } from '@hackdevcode/dsh-commands/types'
// Type-only: makes the optional sibling service available to `ctx.get()`.
import type {} from '@hackdevcode/dsh-compaction-tool-result-pruner'
import { answeredRouteProjectionDefinition } from './answered-route.ts'
import type { AnsweredRoute } from './answered-route.ts'
import {
  resolveCompactSpec,
  resolveConfig,
  resolveTargetPolicy,
  TargetPressureConfigError,
} from './config.ts'
import {
  assertNoActiveCompaction,
  buildSummarizationInput,
  compactSurfaceRegion,
  selectCompactableRange,
  validateSurfaceRegion,
} from './region.ts'
import { summarizeWithLlm } from './summarizer.ts'
import type { SummarizationInput, SummaryResult, SummaryRoute } from './summarizer.ts'
import type {
  BasicCompactionConfig,
  ModelCompactPolicyConfig,
  ResolvedConfig,
} from './types.ts'

export type {
  BasicCompactionConfig,
  CompactionPolicyConfig,
  ModelCompactPolicyConfig,
  ResolvedCompactSpec,
  ResolvedConfig,
  ResolvedRetention,
  ResolvedTargetPolicy,
} from './types.ts'

/** Detach a route that names both provider and model; any other value is no route. */
function completeRoute(route: { provider?: string; model?: string } | undefined): SummaryRoute | undefined {
  if (route?.provider === undefined || route.provider.length === 0
    || route.model === undefined || route.model.length === 0) return undefined
  return { provider: route.provider, model: route.model }
}

/** Whether a span holds nothing but the checkpoint before, which would only lose detail when it is condensed again. */
function isOnlyCheckpoint(session: Session, span: { readonly start: SessionSeq; readonly end: SessionSeq }): boolean {
  if (span.start !== span.end) return false
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const event = session.eventAt(span.start)
  return event?.type === 'user/message' && isCompactCheckpointSource(event.data.source)
}

/** Whether every node of a span is still on the surface, side by side. */
function spanIsOnSurface(session: Session, seqs: readonly SessionSeq[]): boolean {
  const { nodes } = session.surface
  const start = nodes.indexOf(seqs[0] as SessionSeq)
  return start !== -1 && seqs.every((seq, index) => nodes[start + index] === seq)
}

/** Whether two routes name the same provider and model. */
function sameRoute(left: SummaryRoute, right: SummaryRoute): boolean {
  return left.provider === right.provider && left.model === right.model
}

/**
 * Failure codes that mean a route cannot serve this summary at all, so another route may: its credential, account or
 * quota is unusable, the model or adapter is gone, or the request does not fit the route's window.
 */
const ROUTE_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'QUOTA', 'ACCOUNT_QUOTA', 'ACCOUNT_SIGN_IN_REQUIRED',
  'ACCOUNT_TOKEN_INVALID', 'CLIENT_UPGRADE_REQUIRED', 'MODEL_UNSUPPORTED', 'UNKNOWN_MODEL', 'NO_ADAPTER',
  CONTEXT_WINDOW_EXCEEDED_CODE,
])

/**
 * Whether a summary failure belongs to the route rather than to the request or the moment.
 * @param error - what the summary call threw.
 * @returns true for a coded failure in {@link ROUTE_UNAVAILABLE_CODES}.
 */
function routeUnavailable(error: unknown): boolean {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' && ROUTE_UNAVAILABLE_CODES.has(error.code)
}

/** Failure codes of a provider that did not serve the call for a passing reason. */
const PROVIDER_OUTAGE_CODES: ReadonlySet<string> = new Set(['RATE_LIMIT', 'SERVER', 'TRANSPORT'])

/**
 * Whether a shorter history could let a failed summary succeed. It cannot when the provider or the route was
 * unavailable; every other failure, an unclassified one included, may come from the size of the request.
 * @param error - what the summary attempt threw.
 * @returns false for a coded outage or an unusable route, true otherwise.
 */
function mayFitWhenShorter(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') return true
  return error.code === CONTEXT_WINDOW_EXCEEDED_CODE
    || !(PROVIDER_OUTAGE_CODES.has(error.code) || ROUTE_UNAVAILABLE_CODES.has(error.code))
}

/**
 * The header a step on a newly selected route will request under, or undefined
 * when the selection keeps the latest durable route. The previous reasoning
 * effort never carries over; a previous output cap carries over only when the
 * caller set it, so the destination adapter materializes its own defaults.
 */
function switchedHeader(previous: EpochHeader | undefined, selection: Readonly<ModelSelection>): EpochHeader | undefined {
  if (previous === undefined || completeRoute(previous.config) === undefined) return undefined
  if (previous.config.provider === selection.provider && previous.config.model === selection.model) return undefined
  const config: LlmCallConfig = { ...previous.config, ...selection }
  if (selection.reasoningEffort === undefined) delete config.reasoningEffort
  if (previous.adapterDefaults?.maxTokens === true) delete config.maxTokens
  const header: EpochHeader = { ...previous, config }
  delete header.adapterDefaults
  return header
}

/** Resolve the exact provider/model durably routed for the latest request. */
function routedTarget(session: Session): SummaryRoute | undefined {
  return completeRoute(session.requestHeader()?.config)
}

/**
 * Output tokens the routed request reserves, which the provider charges to the
 * same window as the prompt. The effective envelope's own cap wins; otherwise
 * the adapter's per-request default, which the adapter materializes when that
 * envelope omits one. No declared cap means no reservation.
 */
function reservedCompletionTokens(header: EpochHeader, defaultMaxTokens: number | undefined): number {
  return header.config.maxTokens ?? defaultMaxTokens ?? 0
}

/**
 * Resolve the route that summarizes the conversation and selects its policy
 * override. The route that last answered already accepted this history; the
 * latest header may name a route whose only request overflowed.
 * @param agent - supplies the latest header and the live fallback options.
 * @param answered - route recorded on the latest assistant message; `null` before the first one.
 * @returns the first complete route among `answered`, the latest header, and the agent options.
 */
function conversationTarget(
  agent: Agent,
  answered: AnsweredRoute,
): SummaryRoute | undefined {
  return completeRoute(answered ?? undefined) ?? routedTarget(agent.session) ?? completeRoute(agent.options)
}

/**
 * Pressure pruning runs before the summary only when it brings the request to this share of the threshold or below.
 * A smaller gain invalidates the provider's prefix cache and still leaves the summary due within a few steps.
 */
const PRUNE_FIRST_THRESHOLD_SHARE = 0.9

/** Has the pruner shorten every result except those the model has not seen yet, which it would only fetch again. */
const UNSEEN_ONLY = 1

/** From this share of the threshold on, the coming checkpoint is written beside the work, so that nobody waits for it. */
const PREPARE_THRESHOLD_SHARE = 0.85

/** It may begin earlier, but not before this share, when another step like the last one would reach the threshold. */
const PREPARE_EARLIEST_SHARE = 0.5

/** A checkpoint that could not be written ahead is tried again once the conversation grew by this share of the threshold. */
const PREPARE_AGAIN_SHARE = 0.05

/** After this many failed compactions in a row, steps stop asking for a summary that would fail again and only cost time. */
const MAX_PRESSURE_FAILURES = 3

/** A manual compaction of a conversation at least this long leaves its newest part as it is. */
const MANUAL_TAIL_FROM_TOKENS = 40_000
const MANUAL_TAIL_TOKENS = 10_000

/** A checkpoint written ahead of time for a span that is still on the surface. */
interface PreparedSummary {
  readonly seqs: readonly SessionSeq[]
  /** The threshold it was written for; a model with more room needs another span. */
  readonly thresholdTokens: number
  /** The summary, or undefined when it failed; it never rejects. */
  readonly summary: Promise<SummaryResult | undefined>
  readonly controller: AbortController
}

/**
 * Wait for work that others may still want, but no longer than the caller does.
 * @param work - the work, which goes on when the wait ends early.
 * @param signal - ends the wait.
 * @returns what the work returns.
 */
async function waitFor<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work
  signal.throwIfAborted()
  let stop: (() => void) | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        stop = () => { reject(signal.reason instanceof Error ? signal.reason : new Error('aborted', { cause: signal.reason })) }
        signal.addEventListener('abort', stop, { once: true })
      }),
    ])
  } finally {
    if (stop !== undefined) signal.removeEventListener('abort', stop)
  }
}

const thresholdRatioSchema = z.number()
const maxThresholdTokensSchema = z.number().step(1).min(1)
const headroomTokensSchema = z.number().step(1).min(0)
const retainRatioSchema = z.number()
const retainTokensSchema = z.number().step(1).min(0)
const summarizationProviderSchema = z.string()
const summarizationModelSchema = z.string()
const maxTokensSchema = z.number().step(1).min(1)
const compactionRetriesSchema = z.number().step(1).min(0)
const maxOverflowRetriesSchema = z.number().step(1).min(0)

const modelPolicy: z<ModelCompactPolicyConfig> = z.object({
  provider: z.string().required(),
  model: z.string().required(),
  thresholdRatio: thresholdRatioSchema,
  maxThresholdTokens: maxThresholdTokensSchema,
  headroomTokens: headroomTokensSchema,
  retainRatio: retainRatioSchema,
  retainTokens: retainTokensSchema,
  summarizationProvider: summarizationProviderSchema,
  summarizationModel: summarizationModelSchema,
  maxTokens: maxTokensSchema,
  compactionRetries: compactionRetriesSchema,
  maxOverflowRetries: maxOverflowRetriesSchema,
})

/**
 * Dependency-light compaction backend using `ctx.tokenMeter` for pressure,
 * retention, cited source events, and summary-convergence pricing.
 *
 * `summarize()` is the sole subclass customization hook; the replay and durable
 * mutation strategy stays fixed so every pricing decision uses the singleton
 * token meter.
 */
export class BasicCompactionEngine extends CompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']

  static Config: z<BasicCompactionConfig> = z.object({
    thresholdRatio: thresholdRatioSchema,
    maxThresholdTokens: maxThresholdTokensSchema,
    headroomTokens: headroomTokensSchema,
    retainRatio: retainRatioSchema,
    retainTokens: retainTokensSchema,
    summarizationProvider: summarizationProviderSchema,
    summarizationModel: summarizationModelSchema,
    maxTokens: maxTokensSchema,
    compactionRetries: compactionRetriesSchema,
    maxOverflowRetries: maxOverflowRetriesSchema,
    modelPolicies: z.array(modelPolicy),
    auto: z.boolean(),
  })

  /** Resolved and validated compaction configuration. */
  readonly config: ResolvedConfig

  private readonly warnedPressureConfigTargets = new Set<string>()
  private readonly overflowRetries = new WeakMap<Agent, number>()
  private readonly overflowAgents = new WeakMap<Session, Agent>()
  /** Failed compactions in a row before a step, for the model the Session ran on. */
  private readonly pressureFailures = new WeakMap<Agent, { readonly route: string; readonly count: number }>()
  /** The route a Session is switching to while the switch compacts its history. */
  private readonly switchDestinations = new WeakMap<Session, SummaryRoute>()
  /** Registered at construction; `summarize()` awaits it, so no read precedes readiness. */
  private readonly answeredRoute: Promise<ProjectionHandle<AnsweredRoute>>
  /** Checkpoints written ahead of time, at most one per Session. */
  private readonly ahead = new WeakMap<Session, PreparedSummary>()
  private readonly aheadRunning = new Set<AbortController>()
  /** The size of each Session's request at its last step, which tells how fast it grows. */
  private readonly lastTotals = new WeakMap<Session, number>()
  /** The size from which on a failed preparation is tried again. */
  private readonly prepareAgainAt = new WeakMap<Session, number>()

  constructor(ctx: Context, config: BasicCompactionConfig = {}) {
    super(ctx)
    this.config = resolveConfig(config)
    this.answeredRoute = this.ctx.sessionProjections.register(answeredRouteProjectionDefinition)
    if (this.config.auto) this._registerAutomaticCompaction()
    this.ctx.effect(() => () => { for (const controller of this.aheadRunning) controller.abort() }, 'compaction-basic.ahead')
    this.ctx.on('session/disposed', (session) => { this.dropAhead(session) })
  }

  /** Fail plugin activation when the answered-route projection cannot register. */
  protected async [Service.init](): Promise<void> {
    await this.answeredRoute
  }

  /**
   * Register between-step pressure, model-switch pressure, and request-overflow
   * recovery. Pressure and overflow dispatch through `compactIfNeeded`; a model
   * switch prices the step's selected route at pre-step, before the claimed
   * input is committed to the step. All summaries use `summarize`.
   */
  private _registerAutomaticCompaction(): void {
    const { ctx } = this
    const logResult = (result: CompactionResult, trigger: string): void => {
      ctx.logger.info(
        `compaction (${trigger}): shadowed ${result.shadowedSeqs.length} surface nodes `
        + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, `
        + `~${result.shadowedTokenCount} tokens)`,
      )
    }

    ctx.on('agent/pre-step', async (
      { agent, signal, modelSelection },
      next,
    ): Promise<PreStepDecision> => {
      if (signal.aborted) return next()
      const switched = switchedHeader(agent.session.requestHeader(), modelSelection)
      if (switched !== undefined) {
        // The step's route is fixed here, and the claimed input is still
        // recoverable: a failure returns it to the queue instead of losing it
        // behind `step/start`. The previous route summarizes the history.
        // While the switch compacts, the destination is the summary's fallback: the durable route is still the
        // previous one, which may be the very route that can no longer answer (a removed provider, a spent quota).
        const destination = completeRoute(switched.config)
        if (destination !== undefined) this.switchDestinations.set(agent.session, destination)
        try {
          const result = await this.compactPressure(agent, switched, signal, true)
          if (result !== null) logResult(result, 'model switch')
        } catch (error: unknown) {
          signal.throwIfAborted()
          const message = error instanceof Error ? error.message : String(error)
          throw new LlmError(
            `Cannot switch to ${modelSelection.provider}/${modelSelection.model}: context compaction failed: ${message}. `
            + 'The previous request model is preserved; retry or select a model with a larger context window.',
            'MODEL_SWITCH_COMPACTION_FAILED',
            { cause: error },
          )
        } finally {
          this.switchDestinations.delete(agent.session)
        }
        return next()
      }
      const routed = routedTarget(agent.session)
      const route = routed === undefined ? '' : `${routed.provider}/${routed.model}`
      const recorded = this.pressureFailures.get(agent)
      const failures = recorded?.route === route ? recorded.count : 0
      if (failures >= MAX_PRESSURE_FAILURES) return next()
      try {
        const result = await this.compactIfNeeded(agent, 'pressure', signal)
        this.pressureFailures.delete(agent)
        if (result !== null) logResult(result, 'step pressure')
      } catch (error: unknown) {
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- the value can change while the call above is awaited.
        if (!signal.aborted && !(error instanceof TargetPressureConfigError)) {
          this.pressureFailures.set(agent, { route, count: failures + 1 })
          if (failures + 1 >= MAX_PRESSURE_FAILURES) {
            ctx.logger.warn(`step compaction is paused after ${String(failures + 1)} failures in a row, until /compact succeeds or the model changes`)
          }
        }
        if (error instanceof TargetPressureConfigError) {
          if (this.warnedPressureConfigTargets.has(error.targetKey)) return next()
          this.warnedPressureConfigTargets.add(error.targetKey)
        }
        const message = error instanceof Error ? error.message : String(error)
        ctx.logger.warn(`step compaction failed: ${message}; continuing the turn`)
      }
      return next()
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.overflowRetries.delete(agent)
    })
    // A successful response starts a fresh overflow-recovery sequence even
    // when tool calls continue the same turn into another request.
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'assistant/message') return
      const agent = this.overflowAgents.get(session)
      if (agent !== undefined) this.overflowRetries.delete(agent)
    })

    ctx.on('agent/request-finish', async (
      { agent, reason, signal },
      next,
    ) => {
      // A reply cut at a cap that was lowered because the conversation nearly fills the window would have gone on with
      // more room, so it is handled like an overflow: condense, then ask again.
      const cutShort = reason.kind === 'max-tokens' && reason.maxTokens !== undefined
      const overflowed = reason.kind === 'error' && reason.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE
      if ((!cutShort && !overflowed) || signal.aborted) return next()
      this.overflowAgents.set(agent.session, agent)
      const target = routedTarget(agent.session)
      if (target === undefined) return next()
      const policy = resolveTargetPolicy(this.config, target)
      const retries = this.overflowRetries.get(agent) ?? 0
      if (retries >= policy.maxOverflowRetries) return next()

      const generation = agent.session.surface.replaceGeneration
      let result: CompactionResult | null
      try {
        result = await this.compactIfNeeded(agent, 'context-overflow', signal)
      } catch (recoveryError: unknown) {
        const message = recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
        // A model-free prune can land before later summary work fails. That
        // durable reduction is sufficient retry proof; do not discard it just
        // because the optional second phase threw. Cancellation still wins.
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while recovery is awaited.
        if (!signal.aborted && agent.session.surface.replaceGeneration > generation) {
          ctx.logger.warn(
            `context-overflow compaction failed after durable surface progress: ${message}; `
            + 'retrying from the replacement surface',
          )
          this.overflowRetries.set(agent, retries + 1)
          return { kind: 'retry' }
        }
        ctx.logger.warn(
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while recovery is awaited.
          `context-overflow compaction failed: ${message}; ${signal.aborted
            ? 'cancellation prevents retry'
            : 'preserving the original request error'}`,
        )
        return next()
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while compaction is awaited.
      if (signal.aborted
        || agent.session.surface.replaceGeneration <= generation) return next()
      if (result !== null) logResult(result, 'context overflow recovery')
      this.overflowRetries.set(agent, retries + 1)
      return { kind: 'retry' }
    })
  }

  /**
   * Summarize the replayed conversation region through a direct one-shot
   * `ctx.llm.stream()` call whose prefix reuses the conversation's own system
   * prompt, tools, and messages so the provider's KV cache is not invalidated.
   * Without a configured summary target the call goes to the route recorded
   * on the latest assistant message, then the latest request header, then the
   * agent options. A model selected for a later request is not used.
   * Override this sole hook for a template or remote summarizer.
   * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
   * @param agent - supplies the session history, fallback model, and session id.
   * @param signal - optional cancellation forwarded to the adapter.
   * @returns safe text summary blocks and the exact auxiliary call envelope and output.
   */
  protected async summarize(
    input: SummarizationInput,
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<SummaryResult> {
    const target = conversationTarget(agent, (await this.answeredRoute).stateOf(agent.session))
    const config = target === undefined
      ? this.config
      : resolveTargetPolicy(this.config, target)
    try {
      return await summarizeWithLlm(this.ctx, config, input, agent, target, signal)
    } catch (error) {
      // The route that answered last may no longer serve requests (a revoked key, an exhausted quota, a removed
      // model) or may be unable to hold the summary request. The route the conversation uses now, or the one it is
      // switching to, is the person's current choice, so the summary falls back to it once instead of leaving the
      // history uncompacted and the switch refused.
      const fallback = this.switchDestinations.get(agent.session) ?? routedTarget(agent.session) ?? completeRoute(agent.options)
      if (signal?.aborted === true || config.summarizationProvider.length > 0 || fallback === undefined
        || target === undefined || sameRoute(fallback, target) || !routeUnavailable(error)) throw error
      this.ctx.logger.warn(
        'compaction-basic: summarizing on %s/%s failed (%s); summarizing on the current route %s/%s instead',
        target.provider, target.model, error instanceof Error ? error.message : String(error), fallback.provider, fallback.model,
      )
      try {
        return await summarizeWithLlm(this.ctx, resolveTargetPolicy(this.config, fallback), input, agent, fallback, signal)
      } catch (fallbackError: unknown) {
        // Both routes failed; the first reason is usually the one to fix, so it leads.
        const first = error instanceof Error ? error.message : String(error)
        const second = fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
        const code = error instanceof HarnessError ? error.code : 'COMPACTION_SUMMARY_FAILED'
        throw new HarnessError(
          `${first}; summarizing on ${fallback.provider}/${fallback.model} also failed: ${second}`,
          code,
          { cause: error },
        )
      }
    }
  }

  /**
   * Compact for replayed step-boundary pressure or one provider-confirmed context
   * overflow. Both triggers price the latest durable routed request envelope;
   * overflow bypasses the normal threshold and retained-tail policy so it can
   * force one useful balanced reduction.
   * @param agent - agent whose latest durable routed request is measured.
   * @param trigger - normal step-boundary pressure or context-overflow recovery.
   * @param signal - live turn cancellation signal forwarded to summarization.
   * @returns the latest summary compaction result, or `null` when no summary ran.
   */
  override async compactIfNeeded(
    agent: Agent,
    trigger: CompactionTrigger,
    signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    const header = agent.session.requestHeader()
    if (header === undefined || routedTarget(agent.session) === undefined) return null
    switch (trigger) {
      case 'pressure':
        return this.compactPressure(agent, header, signal, false)
      case 'context-overflow': {
        this.dropAhead(agent.session)
        this.ctx.get('toolResultPruner')?.pruneSession(agent.session)
        const measurement = this.ctx.tokenMeter.measure(agent.session)
        const range = selectCompactableRange(agent.session, measurement, 0)
        if (range === null) return null
        return this.compactRegion(range.start, range.end, agent, signal)
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(trigger, 'compaction trigger')
    }
  }

  /**
   * Price the proposed header; switch checks require history below its threshold.
   * Step pressure summarizes the unpruned history unless pruning alone frees enough; pruning is then
   * the fallback for a failed or insufficient summary.
   */
  private async compactPressure(
    agent: Agent,
    header: EpochHeader,
    signal: AbortSignal,
    requireBelowThreshold: boolean,
  ): Promise<CompactionResult | null> {
    const target = header.config
    const policy = resolveTargetPolicy(this.config, target)
    const meter = this.ctx.tokenMeter
    let measurement = meter.measure(agent.session, header)
    const pruner = this.ctx.get('toolResultPruner')
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    assertNoActiveCompaction(agent.session, 'automatic pressure compaction')
    const targetKey = `${target.provider}/${target.model}`
    if (info.context === undefined) {
      throw new TargetPressureConfigError(
        targetKey,
        `compaction-basic: no context capacity for ${targetKey}; `
        + 'configure contextWindow on that adapter model',
      )
    }
    const spec = resolveCompactSpec(
      policy,
      info.context.contextWindow,
      reservedCompletionTokens(header, info.defaultMaxTokens),
    )
    const growth = Math.max(0, measurement.totalTokens - (this.lastTotals.get(agent.session) ?? measurement.totalTokens))
    this.lastTotals.set(agent.session, measurement.totalTokens)
    if ((this.ahead.get(agent.session)?.thresholdTokens ?? spec.thresholdTokens) < spec.thresholdTokens) this.dropAhead(agent.session)
    if (measurement.totalTokens < spec.thresholdTokens) {
      // A server on this machine usually answers one request at a time, so the step would wait behind the checkpoint.
      const beside = info.local !== true || spec.summarizationProvider !== ''
      if (!requireBelowThreshold && beside) this.prepareAhead(agent, measurement, growth, spec.thresholdTokens, spec.retainTokens)
      return null
    }

    let prunable = pruner !== undefined
    // A switch destination may have a window too small for the unpruned history, so it always prunes first, and all of it.
    const span = selectCompactableRange(agent.session, measurement, spec.retainTokens)
    const pruneAll = requireBelowThreshold || span === null || isOnlyCheckpoint(agent.session, span)
    // Otherwise the results the model is working with stay whole.
    const keepTokens = requireBelowThreshold ? 0 : pruneAll ? UNSEEN_ONLY : Math.max(UNSEEN_ONLY, spec.retainTokens)
    const enough = spec.thresholdTokens * PRUNE_FIRST_THRESHOLD_SHARE
    // Shortening results inside a span whose checkpoint is written already would only make that one useless.
    const written = this.aheadOf(agent.session) !== undefined
    const remaining = pruner === undefined ? 0 : measurement.totalTokens - pruner.estimateSavings(agent.session, keepTokens)
    if (pruner !== undefined && (pruneAll || (!written && remaining <= enough))) {
      prunable = !pruneAll
      pruner.pruneSession(agent.session, keepTokens)
      measurement = meter.measure(agent.session, header)
      if (measurement.totalTokens < spec.thresholdTokens) return null
    }

    let result: CompactionResult | null = null
    for (let attempt = 0; attempt <= spec.compactionRetries; attempt += 1) {
      const ahead = this.aheadOf(agent.session)
      const range = ahead === undefined
        ? selectCompactableRange(agent.session, measurement, spec.retainTokens)
        : { start: ahead.seqs[0] as SessionSeq, end: ahead.seqs.at(-1) as SessionSeq }
      if (range === null) {
        if (result === null && !requireBelowThreshold) return null
        throw new Error(
          'no safe compaction range can reduce context below threshold '
          + `(${measurement.totalTokens} estimated tokens >= threshold ${spec.thresholdTokens})`,
        )
      }
      try {
        result = ahead === undefined
          ? await this.compactRegion(range.start, range.end, agent, signal)
          : await this.compactSpan(range.start, range.end, agent, signal, ahead)
        this.ahead.delete(agent.session)
        this.prepareAgainAt.delete(agent.session)
      } catch (error: unknown) {
        // After a stop the checkpoint is still being written, and the next turn can use it.
        if (!signal.aborted) this.dropAhead(agent.session)
        if (signal.aborted || pruner === undefined || !prunable) throw error
        // A prune that neither clears the threshold nor helps the next summary would only cost it the original results.
        const prunedTokens = meter.measure(agent.session, header).totalTokens - pruner.estimateSavings(agent.session, UNSEEN_ONLY)
        if (prunedTokens >= spec.thresholdTokens && !mayFitWhenShorter(error)) throw error
        pruner.pruneSession(agent.session, UNSEEN_ONLY)
        measurement = meter.measure(agent.session, header)
        if (measurement.totalTokens >= spec.thresholdTokens) throw error
        this.ctx.logger.warn(
          `compaction summary failed: ${error instanceof Error ? error.message : String(error)}; `
          + 'pruning old tool results brought the context below the threshold instead',
        )
        return null
      }
      measurement = meter.measure(agent.session, header)
      this.lastTotals.set(agent.session, measurement.totalTokens)
      if (measurement.totalTokens < spec.thresholdTokens) return result
      if (pruner !== undefined && prunable) {
        prunable = false
        pruner.pruneSession(agent.session, UNSEEN_ONLY)
        measurement = meter.measure(agent.session, header)
        if (measurement.totalTokens < spec.thresholdTokens) return result
      }
      // What keeps it above is a result the model has yet to see; once it has, the next step can shorten that one.
      if (!requireBelowThreshold && pruner !== undefined
        && measurement.totalTokens - pruner.estimateSavings(agent.session) < spec.thresholdTokens) return result
    }

    throw new Error(
      `compaction still above threshold after ${spec.compactionRetries + 1} compaction attempts `
      + `(${measurement.totalTokens} estimated tokens >= threshold ${spec.thresholdTokens})`,
    )
  }

  /**
   * Compact one inclusive positional range from the agent-owned surface using
   * the effective token meter for all retention and shrink pricing.
   * @param start - inclusive first surface-node seq.
   * @param end - inclusive last surface-node seq.
   * @param agent - owner of the target session, used by the summarizer.
   * @param signal - optional summarization cancellation signal.
   * @returns the successful durable compaction result.
   */
  override async compactRegion(
    start: SessionSeq,
    end: SessionSeq,
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<CompactionResult> {
    const result = await this.compactSpan(start, end, agent, signal)
    // A checkpoint that was written, also after an overflow, ends the pause of the step compaction.
    this.pressureFailures.delete(agent)
    return result
  }

  /** Condense a span inside the open turn, with the checkpoint that was written ahead for it when there is one. */
  private compactSpan(
    start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal, ahead?: PreparedSummary,
  ): Promise<CompactionResult> {
    const dependencies = this.regionDependencies()
    return compactSurfaceRegion(
      ahead === undefined ? dependencies : {
        ...dependencies,
        summarize: async (input, owner, abort) =>
          await waitFor(ahead.summary, abort) ?? await this.summarize(input, owner, abort),
      },
      agent.session,
      start,
      end,
      agent,
      { owner: 'current-turn', stability: 'whole-surface' },
      signal,
    )
  }

  /**
   * Begin the coming checkpoint while the conversation goes on, once the threshold is near. The span that is condensed
   * no longer changes, so what is written now is as good as what would be written later, and the step that reaches the
   * threshold only has to put it in place.
   */
  private prepareAhead(
    agent: Agent, measurement: TokenMeasurement, growth: number, thresholdTokens: number, retainTokens: number,
  ): void {
    const { session } = agent
    const near = measurement.totalTokens >= thresholdTokens * PREPARE_THRESHOLD_SHARE
      || (measurement.totalTokens >= thresholdTokens * PREPARE_EARLIEST_SHARE && measurement.totalTokens + growth >= thresholdTokens)
    if (!near) return
    if (this.aheadOf(session) !== undefined || measurement.totalTokens < (this.prepareAgainAt.get(session) ?? 0)) return
    // Shortening old tool results may be enough when the threshold is reached, also after another step like the last one.
    const savings = this.ctx.get('toolResultPruner')?.estimateSavings(session, retainTokens) ?? 0
    const then = Math.max(thresholdTokens, measurement.totalTokens + growth)
    if (then - savings <= thresholdTokens * PRUNE_FIRST_THRESHOLD_SHARE) return
    const range = selectCompactableRange(session, measurement, retainTokens)
    if (range === null || isOnlyCheckpoint(session, range)) return
    const { shadowedSeqs } = validateSurfaceRegion(session, range.start, range.end)
    const controller = new AbortController()
    this.aheadRunning.add(controller)
    const summary = this.summarize(buildSummarizationInput(session, shadowedSeqs), agent, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          this.ctx.logger.warn(`compaction-basic: writing a checkpoint ahead failed: ${error instanceof Error ? error.message : String(error)}`)
          if (this.ahead.get(session)?.controller === controller) this.ahead.delete(session)
          this.prepareAgainAt.set(session, measurement.totalTokens + thresholdTokens * PREPARE_AGAIN_SHARE)
        }
        return undefined
      })
      .finally(() => { this.aheadRunning.delete(controller) })
    this.ahead.set(session, { seqs: [...shadowedSeqs], thresholdTokens, summary, controller })
  }

  /** The checkpoint written ahead, while the span it condenses is still there unchanged. */
  private aheadOf(session: Session): PreparedSummary | undefined {
    const prepared = this.ahead.get(session)
    if (prepared === undefined || spanIsOnSurface(session, prepared.seqs)) return prepared
    this.dropAhead(session)
    return undefined
  }

  /** Give up a checkpoint written ahead. */
  private dropAhead(session: Session): void {
    this.ahead.get(session)?.controller.abort()
    this.ahead.delete(session)
  }

  /**
   * Force one useful idle-session compaction below the pressure threshold, and
   * resolve only after its standalone marker pair is durably checkpointed.
   * @param agent - idle agent whose next-turn admission this call reserves.
   * @param signal - cancellation scoped to this compaction request.
   * @param sourceCommandId - initiating command identity for presentation correlation.
   * @returns the committed result, or `null` when no safe useful range exists.
   */
  override compactNow(
    agent: Agent,
    signal: AbortSignal,
    sourceCommandId?: CommandId,
  ): Promise<CompactionResult | null> {
    signal.throwIfAborted()
    try {
      return agent.runMaintenance(async (agentSignal) => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        try {
          operationSignal.throwIfAborted()
          this.pressureFailures.delete(agent)
          this.dropAhead(agent.session)
          this.prepareAgainAt.delete(agent.session)
          const measurement = this.ctx.tokenMeter.measure(agent.session)
          // The last exchange is what the next message is about, so it stays as it is when there is enough before it.
          const older = measurement.surfaceTokens >= MANUAL_TAIL_FROM_TOKENS
            ? selectCompactableRange(agent.session, measurement, MANUAL_TAIL_TOKENS)
            : null
          // One large step at the end can make up most of the conversation; keeping it would condense almost nothing.
          const until = older === null ? -1 : measurement.nodes.findIndex(node => node.seq === older.end)
          const condensed = measurement.nodes.slice(0, until + 1).reduce((sum, node) => sum + node.tokens, 0)
          const range = older !== null && condensed >= measurement.surfaceTokens / 2
            ? older
            : selectCompactableRange(agent.session, measurement, 0)
          if (range === null) return null
          return await compactSurfaceRegion(
            this.regionDependencies(),
            agent.session,
            range.start,
            range.end,
            agent,
            {
              owner: null,
              stability: 'selected-span',
              ...sourceCommandId === undefined ? {} : { sourceCommandId },
              flush: async () => {
                await this.ctx.sessions.flush(agent.session)
              },
            },
            operationSignal,
          )
        } catch (error: unknown) {
          if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) {
            throw new ManualCompactionError(
              'cancelled',
              'manual compaction was cancelled',
              { cause: error },
            )
          }
          operationSignal.throwIfAborted()
          throw error
        }
      })
    } catch (error: unknown) {
      throw new ManualCompactionError(
        'busy',
        'manual compaction requires an idle agent with no waking queued work',
        { cause: error },
      )
    }
  }

  /** Bind the effective token meter and dynamically dispatched summarizer hook. */
  private regionDependencies(): Parameters<typeof compactSurfaceRegion>[0] {
    return {
      meter: this.ctx.tokenMeter,
      summarize: (input, owner, abort) => this.summarize(input, owner, abort),
      recover: (error, agent, sourceEventSeqs, signal) => this.ctx.waterfall('compaction/summary-error', {
        session: agent.session,
        sourceEventSeqs,
        error,
        ...signal === undefined ? {} : { signal },
      }, () => false),
    }
  }
}

export default BasicCompactionEngine
