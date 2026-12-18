/**
 * Schedule task budgets: compare a task's cumulative spending across its deliveries against its durable `budget`
 * (`tokens`, `usd`, `minutes`) before each delivery. Over-budget tasks stop delivering and record `budget-exceeded`.
 * Tokens and USD prefer the usage ledger's durable per-schedule totals. When the ledger lacks that attribution, only
 * Session growth since the baseline recorded at the task's first delivery to that Session is charged, plus the frozen
 * totals carried from baselines retired when delivery history pruned their Session. A configured
 * token or USD limit fails closed when no usable ledger is mounted, required ledger methods are missing, or reading
 * usage fails: delivery stops with `budget-exceeded` instead of proceeding without enforcement.
 * @module @hackdevcode/dsh-schedule/budget
 */

import type { Context } from '@hackdevcode/cordis'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type { LlmUsageLedger } from '@hackdevcode/dsh-llm-usage-ledger'
import { ScheduleInputError } from './domain.ts'
import type { ScheduleTask } from './storage.ts'
import type { ScheduleBudget, ScheduleBudgetExceeded } from './types.ts'

/** Reason when a configured token or USD limit cannot be verified without a usable usage ledger. */
const USAGE_UNAVAILABLE = 'Schedule budget cannot be verified because usage is unavailable; delivery stopped to avoid unaccounted spending.'

/** Reason when reading the usage ledger fails before a configured token or USD limit can be verified. */
const USAGE_UNREADABLE = 'Schedule budget could not be verified because usage could not be read; delivery stopped to avoid unaccounted spending.'

/** Structural capability subset of the optional usage ledger used by schedule budgets. */
type UsageLedger = Partial<Pick<LlmUsageLedger, 'scheduleUsage' | 'sessionUsage'>>

/** Read the optional usage ledger service without requiring it to be mounted. */
function usageLedgerOf(ctx: Context): UsageLedger | undefined {
  return ctx.get('llmUsage')
}

/** Render an unexpected ledger failure for the Host log without losing its message. */
function renderThrown(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

/**
 * Validate a scheduled task budget: at least one positive finite limit among `tokens`, `usd`, and `minutes`.
 * @param input - candidate budget from create or edit.
 * @returns normalized budget containing only the provided positive limits.
 * @throws ScheduleInputError when empty or any limit is non-positive or non-finite.
 */
export function resolveScheduleBudget(input: ScheduleBudget): ScheduleBudget {
  const keys = Object.keys(input)
  if (keys.length === 0 || keys.some(key => key !== 'tokens' && key !== 'usd' && key !== 'minutes')) {
    throw new ScheduleInputError('invalid_rule', 'Schedule budget must declare at least one limit among tokens, usd, and minutes.')
  }
  const normalized: { tokens?: number; usd?: number; minutes?: number } = {}
  for (const key of ['tokens', 'usd', 'minutes'] as const) {
    const value = input[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new ScheduleInputError('invalid_rule', `Schedule budget.${key} must be a positive finite number.`)
    }
    normalized[key] = value
  }
  if (Object.keys(normalized).length === 0) {
    throw new ScheduleInputError('invalid_rule', 'Schedule budget must declare at least one positive limit.')
  }
  return normalized
}

/** Collect every distinct Session id that received a delivery for `task`. */
function taskSessionIds(task: ScheduleTask): SessionId[] {
  const ids = new Set<SessionId>()
  for (const record of task.deliveryHistory.records) ids.add(record.targetSessionId)
  if (task.lastDelivery !== undefined) ids.add(task.lastDelivery.targetSessionId)
  return [...ids]
}

/** Whether a task budget needs token or USD spend measured from the usage ledger. */
function needsUsageBudget(task: ScheduleTask): boolean {
  return task.budget?.tokens !== undefined || task.budget?.usd !== undefined
}

/**
 * Capture the target Session's usage baseline before a delivery when fallback accounting applies.
 *
 * A baseline is needed only when the task has a token or USD limit, no baseline exists yet for `sessionId`, and the
 * usage ledger lacks durable per-schedule attribution (`scheduleUsage`). The baseline is stored with the delivery
 * commit, so pre-schedule Session usage is never charged to the task. When no ledger is mounted the task is returned
 * unchanged, as it is when the ledger lacks both attribution and a `sessionUsage` method, so the budget check fails
 * closed before delivery. A failed `sessionUsage` read propagates: batch delivery catches it as a failed delivery
 * (recording retry state when configured) and direct manual/source delivery rejects, so neither sends the reminder
 * without a baseline.
 * @param ctx - Host context that may carry `llmUsage`.
 * @param task - task about to deliver to `sessionId`.
 * @param sessionId - target Session receiving this delivery.
 * @returns the task carrying the new baseline, or the same task when no baseline is needed.
 */
export async function captureBudgetBaseline(
  ctx: Context,
  task: ScheduleTask,
  sessionId: SessionId,
): Promise<ScheduleTask> {
  if (!needsUsageBudget(task) || task.budgetBaselines?.[sessionId] !== undefined) return task
  const ledger = usageLedgerOf(ctx)
  if (ledger === undefined) return task
  if (typeof ledger.scheduleUsage === 'function') return task
  const sessionUsage = ledger.sessionUsage
  if (typeof sessionUsage !== 'function') return task
  const usage = (await sessionUsage.call(ledger, sessionId)).total
  return {
    ...task,
    budgetBaselines: {
      ...task.budgetBaselines,
      [sessionId]: { tokens: usage.totalTokens, usd: usage.costUsd ?? 0 },
    },
  }
}

/**
 * Keep fallback budget accounting cumulative while delivery history prunes old Sessions.
 *
 * A baseline whose Session no longer appears in retained delivery history can never receive another delivery to that
 * Session; its final growth is folded into durable `budgetCarry` before the baseline is removed. A transient session
 * usage read failure keeps the baseline for a later retry instead of forgetting spent budget. Baselines whose Session
 * is still retained stay unchanged.
 * @param ctx - Host context that may carry `llmUsage`.
 * @param task - task carrying the previous fallback baselines and carry.
 * @param retainedSessionIds - Sessions still represented in retained delivery history.
 * @returns replacement baseline map and accumulated carry for the committed delivery.
 */
export async function retainBudgetAccounting(
  ctx: Context,
  task: ScheduleTask,
  retainedSessionIds: ReadonlySet<SessionId>,
): Promise<Pick<ScheduleTask, 'budgetBaselines' | 'budgetCarry'>> {
  const baselines = task.budgetBaselines
  let carry = task.budgetCarry
  if (baselines === undefined) return carry === undefined ? {} : { budgetCarry: carry }
  const ledger = usageLedgerOf(ctx)
  const sessionUsage = ledger?.sessionUsage
  const kept: NonNullable<ScheduleTask['budgetBaselines']> = {}
  for (const [rawSessionId, baseline] of Object.entries(baselines)) {
    const sessionId = rawSessionId as SessionId
    if (retainedSessionIds.has(sessionId) || typeof sessionUsage !== 'function' || ledger === undefined) {
      kept[rawSessionId] = baseline
      continue
    }
    try {
      const usage = (await sessionUsage.call(ledger, sessionId)).total
      const tokens = Math.max(0, usage.totalTokens - baseline.tokens)
      const usd = Math.max(0, (usage.costUsd ?? 0) - baseline.usd)
      carry = {
        tokens: (carry?.tokens ?? 0) + tokens,
        usd: (carry?.usd ?? 0) + usd,
      }
    } catch (error: unknown) {
      ctx.logger.warn(`schedule: could not retire budget baseline for Session "${rawSessionId}" for task "${task.record.id}": ${renderThrown(error)}`)
      kept[rawSessionId] = baseline
    }
  }
  return {
    ...Object.keys(kept).length > 0 ? { budgetBaselines: kept } : {},
    ...carry === undefined ? {} : { budgetCarry: carry },
  }
}

/**
 * Check whether a scheduled task has reached its configured `budget`.
 *
 * Time counts from `task.createdAt` (or the earliest delivery when legacy tasks have no `createdAt`).
 * Tokens and USD use the durable per-schedule totals when the ledger provides them (`scheduleUsage`). Without that
 * attribution they sum only Session growth since the baseline captured at each delivered Session's first delivery;
 * deliveries without a recorded baseline (such as legacy rows) contribute nothing, while growth from retired
 * baselines stays charged through `budgetCarry`, so pre-schedule Session usage is never charged to the task. When
 * token or USD limits are configured and the ledger is absent or lacks both usable
 * methods, the check returns a `budget-exceeded` record naming tokens first (else usd); a usage read failure logs
 * a warning and fails closed the same way, so delivery stops instead of running unenforced.
 * @param ctx - Host context that may carry `llmUsage`.
 * @param task - stored task to evaluate before delivering.
 * @param now - current time in epoch milliseconds.
 * @returns a `budget-exceeded` record naming the first hit limit, or `undefined` while within budget.
 */
export async function scheduleBudgetOverrun(
  ctx: Context,
  task: ScheduleTask,
  now: number,
): Promise<ScheduleBudgetExceeded | undefined> {
  const budget = task.budget
  if (budget === undefined) return undefined
  const exceededAt = new Date(now).toISOString()

  if (budget.minutes !== undefined) {
    const anchorIso = task.createdAt ?? task.deliveryHistory.records[0]?.deliveredAt
    if (anchorIso !== undefined) {
      const minutes = (now - Date.parse(anchorIso)) / 60_000
      if (minutes >= budget.minutes) {
        return {
          code: 'budget-exceeded',
          limit: 'minutes',
          reason: `Schedule reached its time budget of ${String(budget.minutes)} minutes.`,
          exceededAt,
        }
      }
    }
  }

  if (!needsUsageBudget(task)) return undefined
  const failClosed = (reason: string): ScheduleBudgetExceeded => ({
    code: 'budget-exceeded',
    limit: budget.tokens !== undefined ? 'tokens' : 'usd',
    reason,
    exceededAt,
  })
  const ledger = usageLedgerOf(ctx)
  if (ledger === undefined) return failClosed(USAGE_UNAVAILABLE)
  const scheduleUsage = ledger.scheduleUsage
  const sessionUsage = ledger.sessionUsage
  if (typeof scheduleUsage !== 'function' && typeof sessionUsage !== 'function') return failClosed(USAGE_UNAVAILABLE)

  let totalTokens = 0
  let totalUsd = 0
  if (typeof scheduleUsage === 'function') {
    // A ledger that attributes replies to schedules is authoritative, even at zero: summing the delivered Sessions
    // would charge the person's own conversation in a Session the reminder was delivered to.
    try {
      const bySchedule = await scheduleUsage.call(ledger, task.record.id)
      totalTokens = bySchedule.total.totalTokens
      totalUsd = bySchedule.total.costUsd ?? 0
    } catch (error: unknown) {
      ctx.logger.warn(`schedule: could not read per-schedule usage for task "${task.record.id}": ${renderThrown(error)}`)
      return failClosed(USAGE_UNREADABLE)
    }
  } else if (typeof sessionUsage === 'function') {
    // Never charge an existing interactive Session's pre-schedule usage: only growth after a delivery baseline counts.
    totalTokens = task.budgetCarry?.tokens ?? 0
    totalUsd = task.budgetCarry?.usd ?? 0
    const sessionIds = taskSessionIds(task)
    for (const sessionId of sessionIds) {
      const baseline = task.budgetBaselines?.[sessionId]
      if (baseline === undefined) continue
      try {
        const usage = (await sessionUsage.call(ledger, sessionId)).total
        totalTokens += Math.max(0, usage.totalTokens - baseline.tokens)
        totalUsd += Math.max(0, (usage.costUsd ?? 0) - baseline.usd)
      } catch (error: unknown) {
        ctx.logger.warn(`schedule: could not read Session usage "${sessionId}" for task "${task.record.id}": ${renderThrown(error)}`)
        return failClosed(USAGE_UNREADABLE)
      }
    }
  }

  if (budget.tokens !== undefined && totalTokens >= budget.tokens) {
    return {
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: `Schedule reached its token budget: ${String(totalTokens)} of ${String(budget.tokens)} tokens spent.`,
      exceededAt,
    }
  }
  if (budget.usd !== undefined && totalUsd >= budget.usd) {
    return {
      code: 'budget-exceeded',
      limit: 'usd',
      reason: `Schedule reached its cost budget: $${totalUsd.toFixed(2)} of $${budget.usd.toFixed(2)} spent.`,
      exceededAt,
    }
  }
  return undefined
}
