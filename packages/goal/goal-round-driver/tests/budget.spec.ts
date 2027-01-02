/**
 * Goal budgets: a goal over its token, cost or time budget is blocked with `budget-exceeded` before its next round,
 * durable per-goal ledger totals include earlier spend and survive restarts, and a configured token/USD budget fails
 * closed when the usage ledger is unavailable.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import GoalService, { type GoalView } from '@hackdevcode/dsh-goal'
import LlmRuntime, { createUserMessage } from '@hackdevcode/dsh-llm'
import type { StreamChunk } from '@hackdevcode/dsh-llm'
import LlmUsageLedger from '@hackdevcode/dsh-llm-usage-ledger'
import type { SessionId } from '@hackdevcode/dsh-session'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as Driver from '../src/index.ts'
import { budgetOverrun } from '../src/budget.ts'

const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/** A usage ledger reporting fixed durable per-goal totals. */
function goalLedger(totals: Record<string, { readonly totalTokens: number; readonly costUsd?: number }>) {
  return {
    goalUsage: vi.fn(async (goalId: string) => {
      const total = totals[goalId] ?? { totalTokens: 0 }
      return {
        goalId,
        total: {
          requests: 0,
          inputTokens: total.totalTokens,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: total.totalTokens,
          ...total.costUsd === undefined ? {} : { costUsd: total.costUsd },
        },
        models: [],
      }
    }),
  }
}

/** One successful text response reporting the given input token total. */
function usageResponse(tokens: number, text = 'ok'): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: tokens, outputTokens: 0 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/** Real loop, durable usage ledger, and goal service with only the model scripted. */
async function liveHarness(script: StreamChunk[][], home: string): Promise<{
  readonly ctx: Context
  readonly adapter: MockAdapter
  readonly agent: Agent
}> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.use(LlmUsageLedger, { home, saveDelayMs: 0 })
  await ctx.use(GoalService)
  await ctx.use(AgentLoop, { agents: [] })
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>(`budget-${String(Math.random())}`), agentOptions: {
    provider: 'mock',
    model: 'mock',
  } })).agent
  return { ctx, adapter, agent }
}

/** Fresh directory for one test's durable ledger. */
async function budgetHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-goal-budget-'))
  roots.push(root)
  return root
}

describe('budgetOverrun', () => {
  const goal = (budget: GoalView['budget'], createdAt = 0, id = 'g') => ({ id, createdAt, budget }) as GoalView

  it('counts time from creation, and tokens and cost from the durable per-goal ledger total', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const ledger = goalLedger({ g: { totalTokens: 200, costUsd: 0.75 } })
    ctx.provide('llmUsage', ledger as never)
    expect(await budgetOverrun(ctx, goal({ minutes: 2 }), 60_000)).toBeUndefined()
    expect(await budgetOverrun(ctx, goal({ minutes: 2 }), 120_000)).toBe('Goal reached its time budget of 2 minutes.')
    expect(await budgetOverrun(ctx, goal({ tokens: 150 }), 0)).toBe('Goal reached its token budget: 200 of 150 tokens spent.')
    expect(await budgetOverrun(ctx, goal({ tokens: 300, usd: 1 }), 0)).toBeUndefined()
    expect(await budgetOverrun(ctx, goal({ usd: 0.5 }), 0)).toBe('Goal reached its cost budget: $0.75 of $0.50 spent.')
    expect(ledger.goalUsage).toHaveBeenCalledWith('g')
  })

  it('includes pre-existing spend for a goal the current driver has not yet run', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const ledger = goalLedger({ 'g-existing': { totalTokens: 1_200, costUsd: 2.5 } })
    ctx.provide('llmUsage', ledger as never)
    expect(await budgetOverrun(ctx, goal({ tokens: 1_000 }, 0, 'g-existing'), 0))
      .toBe('Goal reached its token budget: 1200 of 1000 tokens spent.')
    expect(await budgetOverrun(ctx, goal({ usd: 2 }, 0, 'g-existing'), 0))
      .toBe('Goal reached its cost budget: $2.50 of $2.00 spent.')
  })

  it('fails closed for token or USD budgets when the ledger or its goal total is unavailable', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    expect(await budgetOverrun(ctx, goal({ minutes: 2 }), 120_000)).toBe('Goal reached its time budget of 2 minutes.')
    expect(await budgetOverrun(ctx, goal({ tokens: 10 }), 0))
      .toBe('Goal budget cannot be verified because goal usage is unavailable; the goal stopped before another round to avoid unaccounted spending.')
    expect(await budgetOverrun(ctx, goal({ usd: 10 }), 0))
      .toBe('Goal budget cannot be verified because goal usage is unavailable; the goal stopped before another round to avoid unaccounted spending.')
    // A partial ledger that only reports Session totals cannot verify the goal's own budget.
    ctx.provide('llmUsage', { sessionUsage: vi.fn(() => Promise.resolve({ total: { totalTokens: 0 } })) } as never)
    expect(await budgetOverrun(ctx, goal({ tokens: 10 }), 0))
      .toBe('Goal budget cannot be verified because goal usage is unavailable; the goal stopped before another round to avoid unaccounted spending.')
  })

  it('fails closed and reports the failure when goal usage cannot be read', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const failure = new Error('ledger read failed')
    ctx.provide('llmUsage', { goalUsage: vi.fn(() => Promise.reject(failure)) } as never)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    expect(await budgetOverrun(ctx, goal({ tokens: 10 }), 0))
      .toBe('Goal budget could not be verified because goal usage could not be read; the goal stopped before another round to avoid unaccounted spending.')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ledger read failed'))
  })

  it('has no limit without a budget', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    expect(await budgetOverrun(ctx, goal(undefined), 1e12)).toBeUndefined()
  })
})

describe('durable goal attribution across restarts', () => {
  it('reloads per-goal spend from the persisted usage ledger after the Host restarts', async () => {
    const home = await budgetHome()
    const goalId = brandString<GoalView['id']>('goal-restarted')
    const pricing = { mock: { mock: { inputPerMillionUsd: 5_000, outputPerMillionUsd: 0 } } }
    const first = new Context()
    contexts.push(first)
    await first.use(LlmRuntime)
    await first.use(LlmUsageLedger, { home, saveDelayMs: 0, pricing })
    first.llmUsage.record('mock', 'mock', { inputTokens: 200, outputTokens: 0 }, new Date(), { goalId })
    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const restarted = new Context()
    contexts.push(restarted)
    await restarted.use(LlmRuntime)
    await restarted.use(LlmUsageLedger, { home, saveDelayMs: 0, pricing })
    const view = { id: goalId, createdAt: 0, budget: { tokens: 150 } } as GoalView
    expect(await budgetOverrun(restarted, view, 60_000))
      .toBe('Goal reached its token budget: 200 of 150 tokens spent.')
    expect(await budgetOverrun(restarted, { ...view, budget: { usd: 0.75 } }, 60_000))
      .toBe('Goal reached its cost budget: $1.00 of $0.75 spent.')
  })
})

describe('the round driver', () => {
  it('blocks a goal over its token budget before the next round', async () => {
    const { ctx, adapter, agent } = await liveHarness(Array.from({ length: 10 }, () => usageResponse(100)), await budgetHome())
    await ctx.use(Driver, { bootResume: false })
    ctx.goals.create(agent, { objective: 'Spend carefully', budget: { tokens: 150 } })
    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.phase).toBe('blocked') }, { timeout: 10_000 })
    const goal = ctx.goals.get(agent)
    expect(goal?.blockedReason).toEqual({ code: 'budget-exceeded', message: 'Goal reached its token budget: 200 of 150 tokens spent.' })
    expect(goal?.roundsStarted).toBe(2)
    expect(goal?.budget).toEqual({ tokens: 150 })
    expect(adapter.requests).toHaveLength(2)
  })

  it('counts spend from before a new driver instance drives the goal', async () => {
    const { ctx, adapter, agent } = await liveHarness([usageResponse(100), usageResponse(100)], await budgetHome())
    const created = ctx.goals.create(agent, { objective: 'Respect earlier spend', budget: { tokens: 100 } })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'earlier work' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    await vi.waitFor(async () => {
      expect((await ctx.llmUsage.goalUsage(created.id)).total.totalTokens).toBe(100)
    })
    expect(adapter.requests).toHaveLength(1)

    // Mounting a fresh driver instance never adopts activation; an explicit resume starts its budget check.
    await ctx.use(Driver, { bootResume: false })
    const current = ctx.goals.get(agent)
    expect(current).toMatchObject({ phase: 'active', activation: 'disarmed' })
    ctx.goals.resume(agent, { id: created.id, revision: current!.revision })
    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.phase).toBe('blocked') }, { timeout: 10_000 })
    expect(ctx.goals.get(agent)?.blockedReason).toEqual({
      code: 'budget-exceeded',
      message: 'Goal reached its token budget: 100 of 100 tokens spent.',
    })
    expect(ctx.goals.get(agent)?.roundsStarted).toBe(0)
    expect(adapter.requests).toHaveLength(1)
  })

  it('fails closed before the next round when a budgeted goal has no usage ledger', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.use(GoalService)
    await ctx.use(Driver, { bootResume: false })
    await ctx.use(AgentLoop, { agents: [] })
    const adapter = new MockAdapter([usageResponse(1)])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>('budget-without-ledger'), agentOptions: {
      provider: 'mock',
      model: 'mock',
    } })).agent
    ctx.goals.create(agent, { objective: 'Do not run unmeasured', budget: { tokens: 10 } })
    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.phase).toBe('blocked') }, { timeout: 10_000 })
    expect(ctx.goals.get(agent)?.blockedReason).toEqual({
      code: 'budget-exceeded',
      message: 'Goal budget cannot be verified because goal usage is unavailable; the goal stopped before another round to avoid unaccounted spending.',
    })
    expect(adapter.requests).toHaveLength(0)
  })
})
