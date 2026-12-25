/**
 * Same-session goal-round driver over public agent, session, and goal services.
 * @module @hackdevcode/dsh-goal-round-driver
 */

import { isDeepStrictEqual } from 'node:util'
import { FiberState } from '@hackdevcode/cordis'
import type { Context } from '@hackdevcode/cordis'
import type { Agent, PreStepDecision } from '@hackdevcode/dsh-agent'
import type { GoalMessageSource, GoalRef, GoalView } from '@hackdevcode/dsh-goal'
import { createUserMessage, isFailoverFailure, LlmError } from '@hackdevcode/dsh-llm'
import type { ContentBlock, MessageId, MessageSource } from '@hackdevcode/dsh-llm'
import type { Session, SessionEvent, UserMessage } from '@hackdevcode/dsh-session'
import type {} from '@hackdevcode/dsh-subagent'
import { renderGoalRoundPrompt } from './prompt.ts'

export { renderGoalRoundPrompt } from './prompt.ts'
export { goalBootDomain, RECOVERY_NOTE } from './boot-resume.ts'
import { applyBootResume, BootResumeConfig } from './boot-resume.ts'
import { budgetOverrun } from './budget.ts'

export const name = 'goal-round-driver'
export const inject = ['agents', 'goals', 'sessions']

/** Identity reserved before a goal continuation enters the agent inbox. */
interface RoundIdentity {
  readonly goalId: GoalRef['id']
  readonly revision: number
  readonly round: number
}

/** One queued, claimed, or admitted goal message retained until whole-agent quiescence. */
interface RoundAttempt extends RoundIdentity {
  readonly messageId: MessageId
  readonly content: ContentBlock[]
  phase: 'queued' | 'claimed' | 'admitted'
  cancelled: boolean
  stale: boolean
}

/** Serialized process-local scheduling state for one exact Agent lifecycle. */
interface DriverState {
  readonly agent: Agent
  attempt: RoundAttempt | undefined
  competingQueued: boolean
  needsCheckpoint: boolean
  requested: boolean
  run: Promise<void> | undefined
  stopping: boolean
  quotaSleepTimer: ReturnType<typeof setTimeout> | undefined
  quotaSleepUntil: number | undefined
  /** Passing errors in a row that kept the goal armed; a turn that ends without an error resets it and the outage. */
  transientFailures: number
  /** When the last passing error in the row came. */
  lastTransientAt: number
  /** How long the row of passing errors has lasted. */
  outageMs: number
  /** The last passing error once the row has lasted too long; the next drive blocks the goal with it. */
  unavailable: string | undefined
  /** Whether the current turn ended in an error, so its idle does not reset {@link transientFailures}. */
  erroredTurn: boolean
  /** Turns in a row that ended at the output limit; a completed turn or a goal that cannot be driven resets it. */
  outputLimitTurns: number
}

/** Turns in a row cut off at the output limit after which the goal is blocked. */
const OUTPUT_LIMIT_TURNS = 3

/** First wait after a passing error, doubled after each further one. */
const TRANSIENT_RETRY_INITIAL_MS = 30_000
/** Longest wait between automatic resumes. */
const TRANSIENT_RETRY_MAX_MS = 30 * 60_000
/** How long passing errors in a row may last before the goal is blocked; each resume uses a round, so about 50 of them. */
const TRANSIENT_OUTAGE_MAX_MS = 24 * 60 * 60_000
/** Most time between two errors that counts as outage: a computer that slept meanwhile did not try. */
const TRANSIENT_GAP_MAX_MS = 2 * 60 * 60_000
/** Most characters of the last error in the reason of a blocked goal. */
const UNAVAILABLE_CHARS = 500
/** System errors of a disk or network that is briefly busy or unreachable. */
const TRANSIENT_SYSTEM_CODES = new Set(['EBUSY', 'EAGAIN', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ENETUNREACH', 'EAI_AGAIN'])

/**
 * Whether an error is passing: a provider outage or a rate limit without a reset hint, or a busy or unreachable disk or
 * network. A refused key, an exhausted quota, an invalid request or a bug is not.
 */
function isTransientError(error: unknown): boolean {
  // An exhausted quota without a reset time does not refill by waiting minutes: it stops the goal as before.
  if (error instanceof LlmError) {
    const reason = isFailoverFailure(error.failure)
    return reason === 'outage' || reason === 'rate-limit'
  }
  const code = (error as { readonly code?: unknown } | null)?.code
  return typeof code === 'string' && TRANSIENT_SYSTEM_CODES.has(code)
}

/**
 * Extract a positive provider reset delay when `error` is a rate-limit, quota or
 * outage failure carrying a reset hint; otherwise `undefined`.
 */
function resetHintMs(error: unknown): number | undefined {
  if (!(error instanceof LlmError)) return undefined
  if (isFailoverFailure(error.failure) === undefined) return undefined
  const delay = error.failure.providerRetryAfterMs
  return delay !== undefined && Number.isFinite(delay) && delay > 0 ? delay : undefined
}

/** Whether a source identifies an automatic, positive-numbered goal round. */
function isGoalRoundSource(source: MessageSource): source is GoalMessageSource {
  return source.kind === 'goal' && source.round > 0
}

/** Compare a source to one reserved identity. */
function sameRound(source: GoalMessageSource, round: RoundIdentity): boolean {
  return source.goalId === round.goalId
    && source.revision === round.revision
    && source.round === round.round
}

/** Compare the complete queued record to the driver's reservation. */
function sameQueued(content: readonly ContentBlock[], source: MessageSource, attempt: RoundAttempt): boolean {
  return isGoalRoundSource(source) && sameRound(source, attempt) && isDeepStrictEqual(content, attempt.content)
}

/** Exact current ref for a view. */
function goalRef(goal: GoalView): GoalRef {
  return { id: goal.id, revision: goal.revision }
}

/** Forget a row of passing errors, so the next one starts with short waits and its full time. */
function resetOutage(state: DriverState): void {
  state.transientFailures = 0
  state.outageMs = 0
  state.unavailable = undefined
}

/** Human-readable unexpected values for logs. */
function renderThrown(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

/** Install automatic same-session continuation and its race fences. */
/** Round driver options. */
export type Config = BootResumeConfig

export const Config = BootResumeConfig

export function apply(ctx: Context, config: Config = {}): void {
  // Storage may mount after the driver; the resumer starts once it is present.
  if (config.bootResume !== false) {
    ctx.inject(['storageDomain'], (inner) => { void applyBootResume(inner, config.unattendedPreset) })
  }
  const states = new Map<Agent, DriverState>()
  // Releases drivers still joining subagents when the plugin unloads.
  const unloading = Promise.withResolvers<void>()

  /** Create state for an exact currently live agent. */
  function stateFor(agent: Agent): DriverState {
    const existing = states.get(agent)
    if (existing !== undefined) return existing
    const state: DriverState = {
      agent,
      attempt: undefined,
      competingQueued: false,
      needsCheckpoint: false,
      requested: false,
      run: undefined,
      stopping: false,
      quotaSleepTimer: undefined,
      quotaSleepUntil: undefined,
      transientFailures: 0,
      lastTransientAt: 0,
      outageMs: 0,
      unavailable: undefined,
      erroredTurn: false,
      outputLimitTurns: 0,
    }
    states.set(agent, state)
    return state
  }

  /** Read only when the exact Agent remains live. */
  function currentGoal(state: DriverState): GoalView | undefined {
    if (ctx.agents.get(state.agent.id) !== state.agent) return undefined
    return ctx.goals.get(state.agent)
  }

  /** Whether a goal may receive automatic rounds. */
  function drivable(goal: GoalView | undefined): goal is GoalView {
    return goal !== undefined && goal.phase === 'active' && goal.activation === 'armed'
  }

  /** Largest safe 32-bit signed delay accepted by Node's `setTimeout`. */
  const MAX_TIMEOUT_MS = 2_147_483_647

  /** Cancel any pending quota-reset sleep timer for this agent. */
  function clearQuotaSleep(state: DriverState): void {
    if (state.quotaSleepTimer === undefined) return
    clearTimeout(state.quotaSleepTimer)
    state.quotaSleepTimer = undefined
    state.quotaSleepUntil = undefined
  }

  /** Arm a quota-reset sleep timer until `untilMs`, chaining safe chunks when delays exceed 32-bit timer limits. */
  function scheduleQuotaSleep(state: DriverState, untilMs: number): void {
    clearQuotaSleep(state)
    state.quotaSleepUntil = untilMs
    const remaining = Math.max(0, untilMs - Date.now())
    const delay = Math.min(remaining, MAX_TIMEOUT_MS)
    state.quotaSleepTimer = setTimeout(() => {
      state.quotaSleepTimer = undefined
      if (state.stopping) {
        state.quotaSleepUntil = undefined
        return
      }
      if (state.quotaSleepUntil !== undefined && Date.now() < state.quotaSleepUntil) {
        scheduleQuotaSleep(state, state.quotaSleepUntil)
        return
      }
      state.quotaSleepUntil = undefined
      requestDrive(state)
    }, delay)
  }

  /** Whether this exact lifecycle is quiescent with no competing prompt or pending quota sleep. */
  function readyToDrive(state: DriverState): boolean {
    return ctx.fiber.state === FiberState.ACTIVE
      && !state.stopping
      && state.quotaSleepTimer === undefined
      && ctx.agents.get(state.agent.id) === state.agent
      && state.agent.status === 'idle'
      && !state.competingQueued
  }

  /** Recheck every condition that an awaited checkpoint may have changed. */
  function readyAfterCheckpoint(state: DriverState): boolean {
    return readyToDrive(state) && !state.needsCheckpoint
  }

  /** Remove automatic authority while preserving the durable phase. */
  function disarm(state: DriverState): void {
    clearQuotaSleep(state)
    resetOutage(state)
    try {
      const goal = currentGoal(state)
      if (goal?.activation === 'armed') ctx.goals.disarm(state.agent)
    } catch (error: unknown) {
      ctx.logger.warn(`goal-round-driver: could not disarm agent "${state.agent.id}": ${renderThrown(error)}`)
    }
  }

  /** Preserve claimed step context when this driver drops only its own round. */
  function restoreOtherClaimed(agent: Agent, messages: UserMessage[], messageId: MessageId): void {
    const retained = messages.filter(message => message.id !== messageId
      && !(message.source.kind === 'goal' && message.source.round === 0))
    for (const message of retained.toReversed()) {
      if (agent.inbox.nextStep.some(candidate => candidate.id === message.id)
        || agent.inbox.nextTurn.some(candidate => candidate.id === message.id)) continue
      agent.inbox.prepend('next-step', message)
    }
  }

  /** Process admitted work at quiescence, then reserve at most one next round. */
  async function drive(state: DriverState): Promise<void> {
    const { agent } = state
    if (!readyToDrive(state)) return

    if (state.needsCheckpoint) {
      state.needsCheckpoint = false
      try {
        await ctx.sessions.flush(agent.session)
      } catch (error: unknown) {
        ctx.logger.warn(`goal-round-driver: durability checkpoint failed for agent "${agent.id}": ${renderThrown(error)}`)
        disarm(state)
        return
      }
      // A mutation or ordinary prompt may have arrived while the checkpoint
      // was settling. Give it its own checkpoint / turn before reserving.
      if (!readyAfterCheckpoint(state)) return
    }

    const attempt = state.attempt
    if (attempt !== undefined) {
      state.attempt = undefined
      state.needsCheckpoint = true
      state.requested = true
      return
    }

    const goal = currentGoal(state)
    if (!drivable(goal)) {
      state.outputLimitTurns = 0
      resetOutage(state)
      return
    }
    if (state.unavailable !== undefined) {
      const reason = state.unavailable
      // A manual resume starts with the full time again.
      resetOutage(state)
      ctx.goals.block(agent, goalRef(goal), {
        code: 'provider-unavailable',
        message: `Every try failed for about ${String(TRANSIENT_OUTAGE_MAX_MS / 3_600_000)} hours. Last error: ${reason}`,
      })
      return
    }
    // A round started while descendants progress would only wait for them.
    // Every goal mutation requests a checkpoint, so passing the recheck
    // proves this goal view is still current.
    const subagents = ctx.get('subagents')
    if (subagents !== undefined) {
      await Promise.race([subagents.waitForTreeWork(agent), unloading.promise])
      if (!readyAfterCheckpoint(state)) return
    }
    if (goal.roundsStarted >= goal.maxGoalRounds) {
      ctx.goals.block(agent, goalRef(goal), {
        code: 'round-limit',
        message: `Goal reached its configured limit of ${goal.maxGoalRounds} rounds.`,
      })
      return
    }
    if (state.outputLimitTurns >= OUTPUT_LIMIT_TURNS) {
      // A manual resume starts with a fresh count.
      state.outputLimitTurns = 0
      ctx.goals.block(agent, goalRef(goal), {
        code: 'output-limit',
        message: `${OUTPUT_LIMIT_TURNS} turns in a row were cut off at the model's output limit. `
          + 'Raise the output limit, choose another model, or split the goal, then resume it.',
      })
      return
    }
    // The usage read awaits, so the checkpoint is rechecked before acting on this goal view.
    const overrun = await budgetOverrun(ctx, goal, Date.now())
    if (!readyAfterCheckpoint(state)) return
    if (overrun !== undefined) {
      ctx.goals.block(agent, goalRef(goal), { code: 'budget-exceeded', message: overrun })
      return
    }

    const round = goal.roundsStarted + 1
    const content = renderGoalRoundPrompt(goal, round, state.outputLimitTurns > 0)
    const message = createUserMessage({
      content,
      source: { kind: 'goal', goalId: goal.id, revision: goal.revision, round },
    })
    const reservation: RoundAttempt = {
      goalId: goal.id,
      revision: goal.revision,
      round,
      messageId: message.id,
      content,
      phase: 'queued',
      cancelled: false,
      stale: false,
    }
    state.attempt = reservation
    try {
      agent.followup(message)
    } catch (error: unknown) {
      state.attempt = undefined
      ctx.logger.warn(`goal-round-driver: could not queue round ${round} for agent "${agent.id}": ${renderThrown(error)}`)
      const latest = currentGoal(state)
      if (latest !== undefined && latest.id === goal.id && latest.revision === goal.revision
        && latest.phase === 'active' && latest.activation === 'armed') {
        ctx.goals.block(agent, goalRef(latest), {
          code: 'queue-failed',
          message: `Could not queue goal round ${round}: ${renderThrown(error)}`,
        })
      }
    }
  }

  /** Coalesce triggers onto one agent-local serialized driver. */
  function requestDrive(state: DriverState): void {
    /* v8 ignore next -- teardown may race a final trigger after synchronously closing the step fence */
    if (state.stopping) return
    state.requested = true
    if (state.run !== undefined) return
    let run: Promise<void>
    try {
      run = ctx.agents.withoutInitiator(async () => {
        while (state.requested && !state.stopping) {
          state.requested = false
          try {
            await drive(state)
          } catch (error: unknown) {
            ctx.logger.warn(`goal-round-driver: driver failed for agent "${state.agent.id}": ${renderThrown(error)}`)
            disarm(state)
          }
        }
      })
    } catch (error: unknown) {
      ctx.logger.warn(`goal-round-driver: could not start driver for agent "${state.agent.id}": ${renderThrown(error)}`)
      disarm(state)
      return
    }
    state.run = run
    const retire = (): void => {
      state.run = undefined
      if (state.requested && !state.stopping) requestDrive(state)
    }
    void run.then(retire, (error: unknown) => {
      ctx.logger.warn(`goal-round-driver: driver task rejected for agent "${state.agent.id}": ${renderThrown(error)}`)
      disarm(state)
      retire()
    })
  }

  // One composite effect keeps the step fence installed until this
  // plugin's own scheduling tasks settle.
  ctx.effect(function* () {
    ctx.on('agent/error', ({ agent, error }) => {
      const state = stateFor(agent)
      state.erroredTurn = true
      const resetDelayMs = resetHintMs(error)
      // Only a quota is known to be back at that time: a server that is down asks for seconds again and again.
      const quota = error instanceof LlmError && isFailoverFailure(error.failure) === 'quota'
      if (quota && resetDelayMs !== undefined && !state.stopping && drivable(currentGoal(state))) {
        state.attempt = undefined
        // The provider answers and names its time, so this is no outage of unknown length.
        resetOutage(state)
        ctx.logger.warn(
          `goal-round-driver: agent "${agent.id}" hit its quota with reset in ${resetDelayMs}ms; `
          + 'keeping goal armed until reset',
        )
        scheduleQuotaSleep(state, Date.now() + resetDelayMs)
        return
      }
      // A passing outage or busy disk resumes on its own with a growing wait, for about a day, instead of stopping the goal.
      if (isTransientError(error) && !state.stopping && drivable(currentGoal(state))) {
        const now = Date.now()
        if (state.transientFailures > 0) state.outageMs += Math.min(TRANSIENT_GAP_MAX_MS, Math.max(0, now - state.lastTransientAt))
        state.lastTransientAt = now
        if (state.outageMs >= TRANSIENT_OUTAGE_MAX_MS) {
          // The next drive blocks the goal: blocking appends an event, which must not happen inside this listener.
          state.attempt = undefined
          state.unavailable = renderThrown(error).slice(0, UNAVAILABLE_CHARS)
          scheduleQuotaSleep(state, now)
          return
        }
        const growing = Math.min(TRANSIENT_RETRY_MAX_MS, TRANSIENT_RETRY_INITIAL_MS * 2 ** state.transientFailures)
        const waitMs = Math.max(resetDelayMs ?? 0, growing)
        state.transientFailures += 1
        state.attempt = undefined
        ctx.logger.warn(
          `goal-round-driver: agent "${agent.id}" hit a passing error (${renderThrown(error)}); `
          + `resuming the goal in ${String(waitMs)}ms (attempt ${String(state.transientFailures)})`,
        )
        scheduleQuotaSleep(state, now + waitMs)
        return
      }
      clearQuotaSleep(state)
      disarm(state)
    })

    ctx.on('agent/disposed', ({ agent }) => {
      const existing = states.get(agent)
      if (existing !== undefined) clearQuotaSleep(existing)
      states.delete(agent)
    })
    ctx.on('agent/created', ({ agent }) => {
      const state = stateFor(agent)
      clearQuotaSleep(state)
      state.attempt = undefined
      state.competingQueued = false
      state.needsCheckpoint = false
      state.outputLimitTurns = 0
      resetOutage(state)
    })
    ctx.on('agent/status', ({ agent, status }) => {
      const state = stateFor(agent)
      if (status === 'idle') {
        if (!state.erroredTurn) resetOutage(state)
        state.erroredTurn = false
        state.competingQueued = false
        const attempt = state.attempt
        const goal = currentGoal(state)
        // Fence the pause to the exact dropped attempt's ref. A resume bumps
        // the revision, so a host pause followed by an immediate resume (before
        // the aborted turn converges to idle) must not re-pause the resumed goal.
        const pause = attempt !== undefined
          && (attempt.phase === 'queued' || attempt.phase === 'claimed' || attempt.cancelled)
          && goal !== undefined && goal.phase === 'active' && goal.activation === 'armed'
          && attempt.goalId === goal.id && attempt.revision === goal.revision
        // A reservation still queued when the agent reaches idle cannot run:
        // withdraw it so human input queued behind it is not stranded.
        if (pause || attempt?.phase === 'queued') {
          state.attempt = undefined
          try {
            if (attempt.phase === 'queued') agent.inbox.remove(attempt.messageId)
            if (pause) ctx.goals.pause(agent, goalRef(goal))
          } catch (error: unknown) {
            ctx.logger.warn(`goal-round-driver: could not settle cancelled goal round for agent "${agent.id}": ${renderThrown(error)}`)
            disarm(state)
          }
        }
        requestDrive(state)
      }
    })
    ctx.on('goal/changed', ({ agent, change }) => {
      const state = stateFor(agent)
      state.needsCheckpoint = true
      if (!drivable(currentGoal(state))) {
        clearQuotaSleep(state)
        resetOutage(state)
      }
      // A host-initiated pause stops goal execution: abort the live turn so the
      // model cannot keep acting or resume in the same turn. A model-initiated
      // pause (update_goal inside its own turn) finishes normally.
      if (change.operation === 'pause' && agent.status === 'running'
        && ctx.agents.currentInitiator() !== agent) {
        agent.cancel({ kind: 'user' }, { keepInbox: true })
      }
      requestDrive(state)
    })

    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (!agent.inbox.nextTurn.some(candidate => candidate.id === message.id)) return
      const state = stateFor(agent)
      const attempt = state.attempt
      if (attempt !== undefined && sameQueued(message.content, message.source, attempt)) return
      state.competingQueued = true
      if (attempt?.phase === 'queued') attempt.stale = true
    })
    ctx.on('agent/inbox/claimed', ({ agent, message }) => {
      const state = stateFor(agent)
      const attempt = state.attempt
      if (attempt !== undefined && sameQueued(message.content, message.source, attempt)) {
        attempt.phase = 'claimed'
      }
    })
    ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      const state = stateFor(agent)
      const attempt = state.attempt
      if (attempt !== undefined && sameQueued(message.content, message.source, attempt)) {
        attempt.cancelled = true
      }
    })

    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      const agent = ctx.agents.get(session.id)
      if (agent === undefined || agent.session !== session) return
      const state = stateFor(agent)
      switch (event.type) {
        case 'user/message':
          if (state.attempt !== undefined && event.data.id === state.attempt.messageId) {
            state.attempt.phase = 'admitted'
          }
          return
        case 'turn/end':
          if (event.data.reason.kind === 'max-tokens') {
            // The next drive acts on the count: blocking appends an event, which must not happen inside this listener.
            state.outputLimitTurns += 1
            return
          }
          if (event.data.reason.kind === 'completed') state.outputLimitTurns = 0
          if (event.data.reason.kind !== 'aborted') return
          const abortReason = event.data.reason.reason
          // Agent disposal aborts the round without a pause decision, so continuation
          // is only disarmed and the durable phase stays active, as on driver unload.
          if (abortReason.kind === 'disposed') {
            disarm(state)
            return
          }
          if (state.attempt?.phase === 'claimed' || state.attempt?.phase === 'admitted') {
            state.attempt.cancelled = true
          }
          else disarm(state)
          return
        default:
          return
      }
    })

    /** Fail closed unless the queued prompt still owns the exact live revision. */
    function validReservation(
      state: DriverState,
      content: readonly ContentBlock[],
      source: GoalMessageSource,
    ): boolean {
      const attempt = state.attempt
      const goal = currentGoal(state)
      return ctx.fiber.state === FiberState.ACTIVE
        && !state.stopping && attempt !== undefined && attempt.phase === 'claimed'
      && !attempt.stale && sameQueued(content, source, attempt)
      && goal !== undefined && goal.id === source.goalId && goal.revision === source.revision
      && goal.phase === 'active' && goal.activation === 'armed'
      && source.round === goal.roundsStarted + 1
    }

    ctx.on('agent/pre-step', async ({ agent, messages, signal }, next): Promise<PreStepDecision> => {
      const submitted = messages.find((message): message is UserMessage & { source: GoalMessageSource } =>
        isGoalRoundSource(message.source))
      if (submitted === undefined) return next()
      const { content, source } = submitted
      const state = stateFor(agent)
      let valid = false
      try {
        valid = validReservation(state, content, source)
      } catch (error: unknown) {
        ctx.logger.warn(`goal-round-driver: pre-step check failed for agent "${agent.id}": ${renderThrown(error)}`)
        disarm(state)
      }
      if (!valid) {
        const attempt = state.attempt
        if (attempt !== undefined && sameRound(source, attempt)) {
          attempt.stale = true
          state.attempt = undefined
        }
        restoreOtherClaimed(agent, messages, submitted.id)
        requestDrive(state)
        return { kind: 'reject' }
      }
      let decision: PreStepDecision
      try {
        decision = await next()
      } catch (error: unknown) {
        if (signal.aborted) throw error
        // A throwing downstream hook drops the whole step proposal. Clear the
        // reservation before the balanced no-step turn returns to idle so the
        // next drive pass can reschedule the round.
        state.attempt = undefined
        requestDrive(state)
        throw error
      }
      if (signal.aborted) {
        if (decision.kind === 'enter') restoreOtherClaimed(agent, decision.messages, submitted.id)
        return decision
      }
      if (decision.kind === 'reject') {
        state.attempt = undefined
        const goal = currentGoal(state)
        if (goal !== undefined && goal.id === source.goalId && goal.revision === source.revision
          && goal.phase === 'active' && goal.activation === 'armed') {
          ctx.goals.block(agent, goalRef(goal), {
            code: 'prompt-rejected',
            message: 'Goal round was rejected before entering its step.',
          })
        }
        return decision
      }
      try {
        valid = validReservation(state, content, source)
      } catch (error: unknown) {
        ctx.logger.warn(`goal-round-driver: post-decision check failed for agent "${agent.id}": ${renderThrown(error)}`)
        disarm(state)
        valid = false
      }
      if (!valid) {
        state.attempt = undefined
        restoreOtherClaimed(agent, decision.messages, submitted.id)
        requestDrive(state)
        return { kind: 'reject' }
      }
      return { ...decision, startsRequestSeries: true }
    })

    // Loading a lifecycle driver over existing agents never inherits hidden
    // automatic authority from an earlier producer instance.
    for (const agent of ctx.agents.list()) {
      const state = stateFor(agent)
      disarm(state)
    }

    // Yielded after listener registration, so this close runs first and the
    // composite effect removes listeners only after its promise settles.
    yield async () => {
      unloading.resolve()
      const waits: Promise<void>[] = []
      for (const state of states.values()) {
        state.stopping = true
        clearQuotaSleep(state)
        disarm(state)
        const attempt = state.attempt
        if (attempt !== undefined) {
          attempt.stale = true
          /* v8 ignore next -- followup reserves the live agent before publishing a queued attempt */
          if (state.agent.status === 'running') {
            state.agent.cancel({ kind: 'parent' })
            waits.push(state.agent.whenIdle())
          }
        }
        if (state.run !== undefined) waits.push(state.run)
      }
      await Promise.allSettled(waits)
      states.clear()
    }
  }, 'goal-round-driver lifecycle')
}
