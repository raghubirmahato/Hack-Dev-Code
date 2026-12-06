/**
 * Goal budgets: a goal over its token, cost or time budget is blocked with `budget-exceeded` before its next round, and
 * a goal within it keeps going.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import GoalService, { type GoalView } from '@hackdevcode/dsh-goal'
import type { SessionId } from '@hackdevcode/dsh-session'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as Driver from '../src/index.ts'
import { budgetOverrun } from '../src/budget.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

/** A usage ledger whose Session total grows by `step` tokens and `stepUsd` dollars at every read. */
function growingLedger(step: number, stepUsd = 0) {
  let reads = 0
  return {
    sessionUsage: vi.fn(() => {
      reads += 1
      return Promise.resolve({ total: { totalTokens: reads * step, costUsd: reads * stepUsd } })
    }),
  }
}

describe('budgetOverrun', () => {
  const goal = (budget: GoalView['budget'], createdAt = 0) => ({ id: 'g', createdAt, budget }) as GoalView
  const agent = { session: { id: 's' } } as Agent

  it('counts time from creation, and tokens and cost from the first check', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('llmUsage', growingLedger(100, 0.5) as never)
    const baselines = new Map()
    expect(await budgetOverrun(ctx, agent, goal({ minutes: 2 }), baselines, 60_000)).toBeUndefined()
    expect(await budgetOverrun(ctx, agent, goal({ minutes: 2 }), baselines, 120_000)).toBe('Goal reached its time budget of 2 minutes.')
    expect(await budgetOverrun(ctx, agent, goal({ tokens: 150 }), baselines, 0)).toBeUndefined() // baseline 100
    expect(await budgetOverrun(ctx, agent, goal({ tokens: 150 }), baselines, 0)).toBeUndefined() // 100 spent
    expect(await budgetOverrun(ctx, agent, goal({ tokens: 150 }), baselines, 0)).toBe('Goal reached its token budget: 200 of 150 tokens spent.')
    expect(await budgetOverrun(ctx, agent, goal({ usd: 1 }), baselines, 0)).toBe('Goal reached its cost budget: $1.50 of $1.00 spent.')
  })

  it('has no limit without a budget, and no spending limits without a ledger', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    expect(await budgetOverrun(ctx, agent, goal(undefined), new Map(), 1e12)).toBeUndefined()
    expect(await budgetOverrun(ctx, agent, goal({ tokens: 1 }), new Map(), 1e12)).toBeUndefined()
  })
})

describe('the round driver', () => {
  it('blocks a goal over its token budget before the next round', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    ctx.provide('llmUsage', growingLedger(100) as never)
    await ctx.plugin(GoalService)
    await ctx.plugin(Driver, { bootResume: false })
    await ctx.plugin(AgentLoop, { agents: [] })
    const adapter = new MockAdapter(Array.from({ length: 10 }, () => textResponse('working')))
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('budget'), { provider: 'mock', model: 'mock' })
    ctx.goals.create(agent, { objective: 'Spend carefully', budget: { tokens: 150 } })
    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.phase).toBe('blocked') }, { timeout: 10_000 })
    const goal = ctx.goals.get(agent)
    expect(goal?.blockedReason).toEqual({ code: 'budget-exceeded', message: 'Goal reached its token budget: 200 of 150 tokens spent.' })
    expect(goal?.roundsStarted).toBe(2)
    expect(goal?.budget).toEqual({ tokens: 150 })
  })
})
