/**
 * Schedule task budgets: compare a task's cumulative spending across its deliveries against its durable `budget`
 * (`tokens`, `usd`, `minutes`) before each delivery. Over-budget tasks stop delivering and record `budget-exceeded`.
 * @module @hackdevcode/dsh-schedule/budget
 */

import type { Context } from '@hackdevcode/cordis'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type {} from '@hackdevcode/dsh-llm-usage-ledger'
import { ScheduleInputError } from './domain.ts'
import type { ScheduleTask } from './storage.ts'
import type { ScheduleBudget, ScheduleBudgetExceeded } from './types.ts'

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

/**
 * Check whether a scheduled task has reached its configured `budget`.
 *
 * Time counts from `task.createdAt` (or the earliest delivery when legacy tasks have no `createdAt`).
 * Tokens and USD sum usage across every delivered Session via `ctx.llmUsage` (using per-schedule ledger totals when
 * available, otherwise summing `sessionUsage(sessionId).total` across the task's distinct delivered Sessions).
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

  if (budget.tokens === undefined && budget.usd === undefined) return undefined
  const ledger = ctx.get('llmUsage')
  if (ledger === undefined) return undefined

  let totalTokens = 0
  let totalUsd = 0
  // Prefer direct per-schedule ledger attribution when available (added in A3), otherwise sum delivered Sessions.
  const maybeScheduleLedger = ledger as typeof ledger & {
    scheduleUsage?: (scheduleId: string) => Promise<{
      readonly total: { readonly requests?: number; readonly totalTokens: number; readonly costUsd?: number }
    }>
  }
  const sessionIds = taskSessionIds(task)
  let countedViaSchedule = false
  if (typeof maybeScheduleLedger.scheduleUsage === 'function') {
    // A ledger that attributes replies to schedules is authoritative, even at zero: summing the delivered Sessions
    // would charge the person's own conversation in a Session the reminder was delivered to.
    const bySchedule = await maybeScheduleLedger.scheduleUsage(task.record.id)
    totalTokens = bySchedule.total.totalTokens
    totalUsd = bySchedule.total.costUsd ?? 0
    countedViaSchedule = true
  }
  // Never charge an existing interactive Session's pre-schedule usage before the task has delivered once.
  if (!countedViaSchedule && sessionIds.length > 0) {
    for (const sessionId of sessionIds) {
      const usage = (await ledger.sessionUsage(sessionId)).total
      totalTokens += usage.totalTokens
      totalUsd += usage.costUsd ?? 0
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
