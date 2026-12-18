/**
 * Goal budgets: before each round, compare a goal's spending with its `budget`. Time counts from the goal's creation.
 * Tokens and USD come from the usage ledger's durable per-goal totals, which cover the Session and its subagents and
 * survive Host restarts. When a token or USD limit is configured but the usage ledger or its per-goal total cannot be
 * read, the check fails closed and blocks the goal instead of silently proceeding without enforcement.
 * @module @hackdevcode/dsh-goal-round-driver/budget
 */

import type { Context } from '@hackdevcode/cordis'
import type { GoalView } from '@hackdevcode/dsh-goal'
import type {} from '@hackdevcode/dsh-llm-usage-ledger'

/** Reason for a configured token or USD limit that cannot be verified because no usage ledger is available. */
const USAGE_UNAVAILABLE = 'Goal budget cannot be verified because goal usage is unavailable; the goal stopped before another round to avoid unaccounted spending.'

/** Render an unexpected failure for the Host log without losing its message. */
function renderThrown(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

/**
 * Why a goal is over its budget, or undefined while it is within it.
 * @param ctx - context that may carry the usage ledger.
 * @param goal - the current goal.
 * @param now - the current time in milliseconds.
 * @returns the reason, written for the person and the model; a configured token or USD limit with an unavailable or
 * unreadable goal total returns a fail-closed reason instead of allowing the round.
 */
export async function budgetOverrun(
  ctx: Context, goal: GoalView, now: number,
): Promise<string | undefined> {
  const budget = goal.budget
  if (budget === undefined) return undefined
  if (budget.minutes !== undefined) {
    const minutes = (now - goal.createdAt) / 60_000
    if (minutes >= budget.minutes) return `Goal reached its time budget of ${String(budget.minutes)} minutes.`
  }
  if (budget.tokens === undefined && budget.usd === undefined) return undefined
  const ledger = ctx.get('llmUsage')
  if (ledger === undefined || typeof ledger.goalUsage !== 'function') return USAGE_UNAVAILABLE
  let usage: { readonly totalTokens: number; readonly costUsd?: number }
  try {
    usage = (await ledger.goalUsage(goal.id)).total
  } catch (error: unknown) {
    ctx.logger.warn(`goal-round-driver: could not read goal usage for goal "${goal.id}": ${renderThrown(error)}`)
    return 'Goal budget could not be verified because goal usage could not be read; the goal stopped before another round to avoid unaccounted spending.'
  }
  const tokens = usage.totalTokens
  if (budget.tokens !== undefined && tokens >= budget.tokens) {
    return `Goal reached its token budget: ${String(tokens)} of ${String(budget.tokens)} tokens spent.`
  }
  const usd = usage.costUsd ?? 0
  if (budget.usd !== undefined && usd >= budget.usd) {
    return `Goal reached its cost budget: $${usd.toFixed(2)} of $${budget.usd.toFixed(2)} spent.`
  }
  return undefined
}
