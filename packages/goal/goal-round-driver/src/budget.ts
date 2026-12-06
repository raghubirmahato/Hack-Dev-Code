/**
 * Goal budgets: before each round, compare a goal's spending with its `budget`. Time counts from the goal's creation.
 * Tokens and USD count the Session and its subagents in the usage ledger, from the first time this process drives the
 * goal, since the ledger keeps Session totals rather than per-goal ones.
 * @module @hackdevcode/dsh-goal-round-driver/budget
 */

import type { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { GoalView } from '@hackdevcode/dsh-goal'
import type {} from '@hackdevcode/dsh-llm-usage-ledger'

/** Session usage when this process first drove a goal, by goal id. */
export type BudgetBaselines = Map<string, { readonly tokens: number; readonly usd: number }>

/**
 * Why a goal is over its budget, or undefined while it is within it.
 * @param ctx - context that may carry the usage ledger.
 * @param agent - the goal's agent.
 * @param goal - the current goal.
 * @param baselines - usage at the first check of each goal in this process.
 * @param now - the current time in milliseconds.
 * @returns the reason, written for the person and the model.
 */
export async function budgetOverrun(
  ctx: Context, agent: Agent, goal: GoalView, baselines: BudgetBaselines, now: number,
): Promise<string | undefined> {
  const budget = goal.budget
  if (budget === undefined) return undefined
  if (budget.minutes !== undefined) {
    const minutes = (now - goal.createdAt) / 60_000
    if (minutes >= budget.minutes) return `Goal reached its time budget of ${String(budget.minutes)} minutes.`
  }
  if (budget.tokens === undefined && budget.usd === undefined) return undefined
  const ledger = ctx.get('llmUsage')
  if (ledger === undefined) return undefined
  const usage = (await ledger.sessionUsage(agent.session.id)).total
  const current = { tokens: usage.totalTokens, usd: usage.costUsd ?? 0 }
  const baseline = baselines.get(goal.id) ?? current
  baselines.set(goal.id, baseline)
  const tokens = current.tokens - baseline.tokens
  if (budget.tokens !== undefined && tokens >= budget.tokens) {
    return `Goal reached its token budget: ${String(tokens)} of ${String(budget.tokens)} tokens spent.`
  }
  const usd = current.usd - baseline.usd
  if (budget.usd !== undefined && usd >= budget.usd) {
    return `Goal reached its cost budget: $${usd.toFixed(2)} of $${budget.usd.toFixed(2)} spent.`
  }
  return undefined
}
