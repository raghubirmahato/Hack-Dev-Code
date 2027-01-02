/**
 * Auto mode: the `auto` permission preset. Before the tool
 * calls of each model response run, a review model judges all of them
 * together from the agent's conversation; if it denies any call, none runs.
 * A response whose calls are all safe runs without a review. When the review
 * can't produce a verdict, the user is asked; when nobody can be asked, the
 * calls fail. Inner `run_code` calls are covered by the outer call's review.
 *
 * @module @hackdevcode/dsh-experimental-auto-review
 */

declare module '@hackdevcode/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'auto-review': true
  }
}

import { Context, type Volatile } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import { AuxiliaryModel, type AuxiliarySelection } from '@hackdevcode/dsh-auxiliary-model'
import { HarnessError } from '@hackdevcode/dsh-error'
import type { Message, ToolCallBlock } from '@hackdevcode/dsh-llm'
import { AUTO_PRESET } from '@hackdevcode/dsh-permission-presets'
import type { Session } from '@hackdevcode/dsh-session'
import { appendPluginRecord } from '@hackdevcode/dsh-session-store'
import type { ProjectionHandle } from '@hackdevcode/dsh-session-projection'
import type { PreToolDecision, ToolExecution } from '@hackdevcode/dsh-tools'
import type { RiskAutoReviewDecision, RiskAutoReviewer } from '@hackdevcode/dsh-risk-guard'
import type {} from '@hackdevcode/dsh-user-approval'
import { deepEqualJson } from '@hackdevcode/dsh-util-values'
import z from '@hackdevcode/schemastery'
import { compactContext } from './compact.ts'
import { neededSeqsOf, resolveCompactionSpan, resolveTranscriptNodes, SessionEventCache } from './context.ts'
import {
  compactionChainOf,
  factsProjection,
  PERSON_SPEAKERS,
  reviewProjection,
  type AutoReviewFacts,
} from './facts.ts'
import { failurePrompt } from './locales.ts'
import { judgingRulesFor, type JudgingRules } from './policy.ts'
import { buildCompactionRequest, buildReviewRequest, toolCallsOf } from './request.ts'
import { review } from './review.ts'
import { allCallsSafe } from './safe-calls.ts'
import { deniedDecision, failedDecision, STREAK_NOTE_AT, stoppedDecision, userRejectedDecision, type DeniedCall } from './texts.ts'
import type { AutoReviewFailure, AutoReviewRecord } from './types.ts'

export type * from './types.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'experimental-auto-review'
/** Host services required before Auto may be advertised. */
export const inject = ['approval', 'llm', 'permissionPresets', 'sessionProjections', 'sessions', 'tools']

/** Preset live Auto Sessions move to when the plugin is removed while the application runs. */
const REMOVAL_PRESET = 'workspace-write'
/** Preset for a Session that cannot narrow its sandbox, when no preset with full access asks the person. */
const FALLBACK_PRESET = 'danger-full-access'

/** The preset that keeps the sandbox of Auto mode and still asks the person; undefined when there is none. */
function askingPreset(presets: Context['permissionPresets']): string | undefined {
  return presets.names.find((name) => {
    if (name === AUTO_PRESET) return false
    const { sandbox, approval } = presets.resolve(name)
    return sandbox === 'danger-full-access' && approval === 'ask'
  })
}

/** Whether a call will run with the arguments the model wrote, which are what a review of its message judges. */
function runsAsWritten(message: Message, exec: Pick<ToolExecution, 'rootCallId' | 'arguments'>): boolean {
  const call = toolCallsOf(message).find(({ id }) => id === exec.rootCallId)
  if (call === undefined) return false
  try {
    return deepEqualJson(call.arguments.trim() === '' ? {} : JSON.parse(call.arguments), exec.arguments)
  } catch {
    // Arguments that are not JSON never ran as they were written.
    return false
  }
}

/** Plugin config. */
export interface Config {
  /** Let a response whose calls are all safe run without a review. */
  safeCalls: Volatile<boolean>
}

/** Config schema; every field applies at the next review without a restart. */
export const Config = z.object({
  safeCalls: z.boolean().default(true).volatile(),
})

/** How every call of one response proceeds. */
type ResponseDecision =
  | { readonly kind: 'run' }
  | { readonly kind: 'cancel' }
  /** `position` is the call's 1-based position in its response. */
  | { readonly kind: 'reject'; readonly decide: (callId: string, position: number) => PreToolDecision }

/** A response decision, or a technical failure that the user is asked about once. */
type ReviewOutcome = ResponseDecision | { readonly kind: 'failed'; readonly failure: AutoReviewFailure }

/** Append one Auto mode fact to the reviewed Session. */
function record(session: Session, data: AutoReviewRecord): void {
  appendPluginRecord(session, 'plugin:auto-review/review', data)
}

/** The current assistant message holding a root call, searched from the newest. */
function responseOf(history: readonly Message[], callId: string): Message | undefined {
  return history.findLast(message => message.role === 'assistant' && toolCallsOf(message).some(call => call.id === callId))
}

/**
 * Responses in a row before `reviewed`, since the latest message from a
 * person, whose every call Auto mode rejected or stopped. Responses without
 * calls are skipped; any other result ends the run.
 */
function priorRejections(history: readonly Message[], facts: AutoReviewFacts, reviewed: Message): number {
  const results = new Map<string, string | undefined>()
  let responses: ToolCallBlock[][] = []
  for (const message of history) {
    if (message.id === reviewed.id) break
    switch (message.role) {
      case 'tool':
        results.set(message.toolCallId, facts.codes[message.id])
        break
      case 'user':
        if (PERSON_SPEAKERS.has(facts.speakers[message.id] ?? 'host')) responses = []
        break
      case 'assistant': {
        const calls = toolCallsOf(message)
        if (calls.length > 0) responses.push(calls)
        break
      }
      default:
        break
    }
  }
  let streak = 0
  for (const calls of responses.toReversed()) {
    const rejected = calls.every((call) => {
      const code = results.get(call.id)
      return code === 'AUTO_REVIEW_DENIED' || code === 'AUTO_REVIEW_STOPPED'
    })
    if (!rejected) break
    streak++
  }
  return streak
}

/** Install the Auto preset and its review gate; preserve Session selection on application shutdown. */
export async function apply(ctx: Context, config: Config): Promise<void> {
  // Retain injected services while this context drains on disposal.
  const { permissionPresets, approval, sessions } = ctx
  const logger = ctx.logger('auto-review')
  for (const preset of [REMOVAL_PRESET, FALLBACK_PRESET]) {
    if (!permissionPresets.names.includes(preset)) {
      throw /* plain-error: plugin startup configuration invariant; callers do not branch on a code */ new Error(`auto-review: the permission preset "${preset}" must be configured; Auto Sessions move to it when this plugin is removed`)
    }
  }
  const slot = AuxiliaryModel.bindSlot(ctx, {
    id: 'auto-review', defaultModel: 'primary', defaultEffort: 'inherit', notice: 'fullAccess',
    label: {
      en: 'Auto review', zh: '\u81ea\u52a8\u5ba1\u67e5', ja: '\u81ea\u52d5\u30ec\u30d3\u30e5\u30fc', de: 'Automatische Prüfung',
      es: 'Revisión automática', fr: 'Vérification automatique', pt: 'Revisão automática', ru: '\u0410\u0432\u0442\u043e\u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0430',
    },
  })
  const facts: ProjectionHandle<AutoReviewFacts> = await ctx.sessionProjections.register(factsProjection)
  await ctx.sessionProjections.register(reviewProjection)

  let accepting = true
  const lifecycle = new AbortController()
  /** Read live abort state across awaits. */
  const closed = (): boolean => lifecycle.signal.aborted
  const active = new Set<Promise<unknown>>()
  /** One decision per response, keyed by Session id and assistant message id; cleared when its step ends. */
  const responses = new Map<string, Promise<ResponseDecision>>()
  /** Discardable in-memory event cache for live Auto Sessions; missing seqs backfill via `readEvents()`. */
  const eventCache = new SessionEventCache()

  /**
   * Ensure every main compaction in the Session's blockchain has a matching
   * durable `plugin:auto-review/compaction` summary, processing uncovered
   * compactions sequentially in order. Spans without trusted messages carry the
   * previous summary forward without a model call.
   */
  async function catchUpCompactions(
    session: Session,
    selection: AuxiliarySelection,
    judgingRules: JudgingRules,
    signal: AbortSignal,
  ): Promise<{ readonly kind: 'ok'; readonly summary: string | null } | { readonly kind: 'failed'; readonly failure: AutoReviewFailure }> {
    let sessionFacts = facts.stateOf(session)
    const chain = compactionChainOf(sessionFacts)
    if (chain.pending.length === 0) return { kind: 'ok', summary: chain.summary }

    let prevSummary = chain.summary ?? ''
    let prevCompactionId = chain.lastCoveredId
    try {
      for (const block of chain.pending) {
        signal.throwIfAborted()
        if (!block.hasTrusted) {
          appendPluginRecord(session, 'plugin:auto-review/compaction', {
            compactionId: block.compactionId,
            prevCompactionId,
            summary: prevSummary,
            attempts: 0,
          })
          prevCompactionId = block.compactionId
          sessionFacts = facts.stateOf(session)
          continue
        }
        const needed = neededSeqsOf(block.nodes, block.headerSeqs, block.systemSeq)
        const events = await eventCache.resolve(session, needed)
        signal.throwIfAborted()
        const span = resolveCompactionSpan(block, events, sessionFacts.imageOffloads)
        const request = buildCompactionRequest({
          system: span.system,
          tools: span.tools,
          nodes: span.nodes,
          facts: sessionFacts,
          priorSummary: prevSummary === '' ? null : prevSummary,
        })
        const compacted = await compactContext({ ctx, sessionId: session.id, selection, judgingRules, signal }, request)
        if (compacted.kind === 'failed') return compacted
        appendPluginRecord(session, 'plugin:auto-review/compaction', {
          compactionId: block.compactionId,
          prevCompactionId,
          summary: compacted.summary,
          route: compacted.route,
          attempts: compacted.attempts,
        })
        prevSummary = compacted.summary
        prevCompactionId = block.compactionId
        sessionFacts = facts.stateOf(session)
      }
      return { kind: 'ok', summary: prevSummary }
    } finally {
      eventCache.prune(session.id, sessionFacts)
    }
  }

  /** Ask the user once for the whole response, or fail every call when nobody can be asked. */
  async function onFailure(
    agent: Agent,
    message: Message,
    calls: readonly ToolCallBlock[],
    failure: AutoReviewFailure,
    signal: AbortSignal,
  ): Promise<ResponseDecision> {
    const session = agent.session
    const attended = approval.overrideOf(session) !== 'never'
    const refs = calls.map(call => ({ callId: call.id, name: call.name }))
    record(session, { kind: 'failed', message: message.id, calls: refs, failure, attended })
    const fail: ResponseDecision = { kind: 'reject', decide: (_callId, position) => failedDecision(position, failure) }
    if (!attended) return fail
    // The first call carries the prompt; the answer applies to every call of the response.
    const [first] = calls
    /* v8 ignore next -- a reviewed response always has at least one call. */
    if (first === undefined) return fail
    const outcome = await approval.request({
      agent,
      toolName: first.name,
      callId: first.id,
      reason: `The auto-permission reviewer couldn't review ${calls.length} tool call(s) in this response: ${failure.message}`,
      displayReason: failurePrompt(calls.length, failure.message),
      signal,
    })
    switch (outcome) {
      case 'allowed-once':
        record(session, { kind: 'user-decision', message: message.id, decision: 'allowed' })
        return { kind: 'run' }
      case 'rejected':
        record(session, { kind: 'user-decision', message: message.id, decision: 'rejected' })
        return { kind: 'reject', decide: (_callId, position) => userRejectedDecision(position, failure) }
      case 'cancelled':
        record(session, { kind: 'user-decision', message: message.id, decision: 'cancelled' })
        return { kind: 'cancel' }
      case 'unavailable':
        record(session, { kind: 'user-decision', message: message.id, decision: 'unavailable' })
        return fail
    }
  }

  /** Decide every call of one response by skipping or reviewing it; a technical failure is returned, not asked about. */
  async function decideResponse(agent: Agent, message: Message, signal: AbortSignal): Promise<ReviewOutcome> {
    const session = agent.session
    const calls = toolCallsOf(message)
    const allSafe = config.safeCalls.get() && await allCallsSafe(ctx, agent, calls, signal)
    // A cancellation that arrived during the shortcut decides nothing.
    signal.throwIfAborted()
    if (allSafe) {
      record(session, { kind: 'exempt', message: message.id, calls: calls.map(call => ({ callId: call.id, name: call.name })) })
      return { kind: 'run' }
    }
    const selection = await slot.resolve(agent.model.current(), signal)
    const judgingRules = judgingRulesFor(selection.route.model)
    const caughtUp = await catchUpCompactions(session, selection, judgingRules, signal)
    if (caughtUp.kind === 'failed') return caughtUp

    const sessionFacts = facts.stateOf(session)
    const needed = neededSeqsOf(sessionFacts.activeNodes, [])
    const events = await eventCache.resolve(session, needed)
    signal.throwIfAborted()
    const nodes = resolveTranscriptNodes(sessionFacts.activeNodes, events, sessionFacts.imageOffloads)
    const result = await review({ ctx, agent, selection, judgingRules, signal }, buildReviewRequest({
      nodes,
      tools: session.toolHistory(),
      facts: sessionFacts,
      compactionSummary: caughtUp.summary,
      reviewed: message.id,
    }))
    if (result.kind === 'failed') return { kind: 'failed', failure: result.failure }
    record(session, { kind: 'reviewed', message: message.id, calls: result.calls, route: result.route, attempts: result.attempts })
    // Verdicts follow the response order, so a verdict's position in the response is its offset plus one.
    const positioned: DeniedCall[] = result.calls.map((verdict, offset) => ({ position: offset + 1, verdict }))
    const denied = positioned.filter(call => call.verdict.outcome === 'deny')
    if (denied.length === 0) return { kind: 'run' }
    const note = priorRejections(session.deriveMessages(), sessionFacts, message) === STREAK_NOTE_AT - 1
    const verdicts = new Map<string, DeniedCall>(positioned.map(call => [call.verdict.callId, call]))
    return {
      kind: 'reject',
      decide: (callId, position) => {
        const call = verdicts.get(callId)
        /* v8 ignore next -- parseVerdict returns one verdict per call of the response. */
        if (call === undefined) return failedDecision(position, { code: 'UNKNOWN', message: 'the call has no verdict' })
        return call.verdict.outcome === 'deny'
          ? deniedDecision(call, note && call === denied[0])
          : stoppedDecision(call.position, denied)
      },
    }
  }

  /**
   * Contain unexpected review errors as technical failures, then handle a
   * failure exactly once; cancellation stays cancellation. A failure prompt
   * that throws, such as one requested outside an open turn, cancels the calls.
   */
  async function settleResponse(agent: Agent, message: Message, signal: AbortSignal): Promise<ResponseDecision> {
    let outcome: ReviewOutcome
    try {
      outcome = await decideResponse(agent, message, signal)
    } catch (error) {
      if (signal.aborted) return { kind: 'cancel' }
      if (error instanceof HarnessError) {
        outcome = { kind: 'failed', failure: { code: error.code, message: error.message } }
      } else {
        const text = error instanceof Error ? error.message : String(error)
        outcome = { kind: 'failed', failure: { code: 'UNKNOWN', message: `the review failed unexpectedly (${text})` } }
      }
    }
    if (outcome.kind !== 'failed') return outcome
    try {
      return await onFailure(agent, message, toolCallsOf(message), outcome.failure, signal)
    } catch (error) {
      logger.warn(`auto-review: could not ask about the failed review of message ${message.id}: ${String(error)}`)
      return { kind: 'cancel' }
    }
  }

  /**
   * Move one live Auto Session to Workspace write. A Session that cannot
   * narrow its sandbox, such as one with open persistent terminals, moves to
   * a preset with full access that asks the person, or without one to Full
   * access, which states that its calls are no longer reviewed. A failure is logged and never stops the withdrawal.
   */
  function migrate(session: Session): void {
    try {
      permissionPresets.set(session, REMOVAL_PRESET)
      return
    } catch (error) {
      logger.warn(`auto-review: could not move Session ${session.id} to ${REMOVAL_PRESET}: ${String(error)}`)
    }
    // Nothing checks its calls any more, so a preset that asks the person comes before one that does not.
    const fallback = askingPreset(permissionPresets) ?? FALLBACK_PRESET
    try {
      permissionPresets.set(session, fallback)
    } catch (error) {
      logger.warn(`auto-review: could not move Session ${session.id} to ${fallback}: ${String(error)}`)
    }
  }

  ctx.effect(function* () {
    yield ctx.on('session/event', (session, event) => {
      if (permissionPresets.current(session) === AUTO_PRESET) eventCache.observe(session.id, event)
      if (event.type !== 'step/end' && event.type !== 'turn/end') return
      const prefix = `${session.id}\0`
      for (const key of responses.keys()) if (key.startsWith(prefix)) responses.delete(key)
    })

    yield ctx.on('session/disposed', (session) => {
      eventCache.delete(session.id)
    })

    yield ctx.on('tools/pre-execute', async (exec: ToolExecution, next): Promise<PreToolDecision> => {
      const agent = exec.agent
      // Inner run_code calls are covered by the outer call's review.
      if (agent === undefined || exec.parent !== undefined) return next()
      if (permissionPresets.current(agent.session) !== AUTO_PRESET) return next()
      if (!accepting || lifecycle.signal.aborted) return { kind: 'cancel' }

      const message = responseOf(agent.session.deriveMessages(), exec.rootCallId)
      if (message === undefined) {
        return {
          kind: 'deny',
          reason: 'The auto-permission reviewer couldn\'t find this call in your conversation, so it was not executed.',
          info: { name: 'AutoReviewFailedError', code: 'AUTO_REVIEW_FAILED', reason: 'the call is not in the conversation' },
        }
      }
      const key = `${agent.session.id}\0${message.id}`
      let decision = responses.get(key)
      if (decision === undefined) {
        decision = settleResponse(agent, message, AbortSignal.any([exec.signal, lifecycle.signal]))
        const started = decision
        responses.set(key, started)
        active.add(started)
        void started.finally(() => active.delete(started))
      }
      const settled = await decision
      if (closed()) return { kind: 'cancel' }
      switch (settled.kind) {
        case 'run':
          return next()
        case 'cancel':
          return { kind: 'cancel' }
        case 'reject':
          return settled.decide(exec.rootCallId, toolCallsOf(message).findIndex(call => call.id === exec.rootCallId) + 1)
      }
    }, { prepend: true })

    yield permissionPresets.registerAuto(() => {
      if (!accepting) throw new Error('auto-review: integration is closing')
    })

    // The risk guard asks for one verdict on a call it would otherwise refuse, whatever the Session's preset is. It
    // gets the review of the whole response; whatever keeps that review from reaching a verdict denies the call.
    const reviewer: RiskAutoReviewer = {
      async review(agent, exec, outerSignal): Promise<RiskAutoReviewDecision> {
        if (!accepting || closed()) return { decision: 'deny', reason: 'auto-review integration is closing' }
        if (outerSignal.aborted) return { decision: 'deny', reason: 'auto-review timed out or aborted' }
        const callId = exec.rootCallId
        const message = responseOf(agent.session.deriveMessages(), callId)
        if (message === undefined) return { decision: 'deny', reason: 'auto-review could not find this call in the conversation' }
        // A hook may have replaced the arguments, and the review reads only what the model wrote.
        if (exec.parent === undefined && !runsAsWritten(message, exec)) {
          return { decision: 'deny', reason: 'a hook changed the arguments of this call, so its review does not cover it' }
        }
        const signal = AbortSignal.any([outerSignal, lifecycle.signal])
        const running = decideResponse(agent, message, signal)
        active.add(running)
        try {
          const outcome = await running
          if (closed()) return { decision: 'deny', reason: 'auto-review integration disposed' }
          if (outcome.kind === 'run') return { decision: 'allow' }
          if (outcome.kind === 'failed') return { decision: 'deny', reason: `auto-review failed: ${outcome.failure.message}` }
          if (outcome.kind === 'cancel') return { decision: 'deny', reason: 'auto-review was cancelled' }
          const decided = outcome.decide(callId, toolCallsOf(message).findIndex(call => call.id === callId) + 1)
          return decided.kind === 'deny' ? { decision: 'deny', reason: decided.reason } : { decision: 'deny' }
        } catch (error: unknown) {
          return { decision: 'deny', reason: `auto-review failed: ${error instanceof Error ? error.message : String(error)}` }
        } finally {
          active.delete(running)
        }
      },
    }
    ctx.provide('riskAutoReviewer', reviewer)
    yield () => {
      if (ctx.get('riskAutoReviewer') === reviewer) ctx.provide('riskAutoReviewer', undefined)
    }

    yield async () => {
      accepting = false
      try {
        // Root unload begins before child cleanup; only live plugin removal changes Session policy.
        if (ctx[Context.root].fiber.isReady) {
          for (const session of sessions.list()) {
            if (permissionPresets.current(session) === AUTO_PRESET) migrate(session)
          }
        }
      } finally {
        lifecycle.abort(new Error('auto-review integration disposed'))
        await Promise.allSettled([...active])
        responses.clear()
        eventCache.clear()
      }
    }
  }, 'auto-review lifecycle')
}
