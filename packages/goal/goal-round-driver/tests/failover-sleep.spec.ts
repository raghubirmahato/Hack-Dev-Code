/**
 * Provider failover and quota-reset sleep: a 429 or quota error moves the goal
 * round to the next failover route, and when every route is out of quota with a
 * reset time, the goal stays armed and resumes after the reset instead of disarming.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import GoalService from '@hackdevcode/dsh-goal'
import { LlmAdapter, LlmError, type GenerateOptions, type StreamChunk } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import * as Driver from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

function makeAdapter(fn: (options: GenerateOptions) => AsyncIterable<StreamChunk>): LlmAdapter {
  return new (class extends LlmAdapter {
    override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      return fn(options)
    }
  })()
}

async function* okText(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

describe('goal-round-driver provider failover and quota reset sleep', () => {
  it('moves a goal round to the local Ollama failover route on a simulated 429', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    ctx.llm.setFailover([{ provider: 'ollama', model: 'gemma4:e2b' }])
    await ctx.use(GoalService)
    await ctx.use(Driver, { bootResume: false })
    await ctx.use(AgentLoop, { agents: [] })

    const calls: string[] = []
    ctx.llm.registerAdapter(['cloud'], makeAdapter(async function* (options) {
      calls.push(`${options.provider}/${options.model}`)
      throw new LlmError('429 too many requests', 'RATE_LIMIT', { status: 429, providerRetryAfterMs: 60_000 })
    }))
    ctx.llm.registerAdapter(['ollama'], makeAdapter(async function* (options) {
      calls.push(`${options.provider}/${options.model}`)
      yield* okText('completed on ollama')
    }))

    const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>('failover-429'), agentOptions: { provider: 'cloud', model: 'cloud-1' } })).agent
    ctx.goals.create(agent, { objective: 'Keep working through 429', maxGoalRounds: 1 })

    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.phase).toBe('blocked') }, { timeout: 10_000 })
    expect(ctx.goals.get(agent)?.blockedReason?.code).toBe('round-limit')
    expect(calls).toEqual(['cloud/cloud-1', 'ollama/gemma4:e2b'])
  })

  it('keeps the goal armed and resumes after reset when every route is out of quota with a reset time', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    ctx.llm.setFailover([{ provider: 'backup', model: 'backup-1' }])
    await ctx.use(GoalService)
    await ctx.use(Driver, { bootResume: false })
    await ctx.use(AgentLoop, { agents: [] })

    let primaryCalls = 0
    let backupCalls = 0
    ctx.llm.registerAdapter(['primary'], makeAdapter(async function* () {
      primaryCalls += 1
      if (primaryCalls === 1) {
        throw new LlmError('primary quota exhausted', 'QUOTA', { providerRetryAfterMs: 80 })
      }
      yield* okText('resumed after quota reset')
    }))
    ctx.llm.registerAdapter(['backup'], makeAdapter(async function* () {
      backupCalls += 1
      throw new LlmError('backup quota exhausted', 'QUOTA', { providerRetryAfterMs: 5_000 })
    }))

    const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>('quota-sleep'), agentOptions: { provider: 'primary', model: 'p-1' } })).agent
    ctx.goals.create(agent, { objective: 'Wait for quota reset', maxGoalRounds: 2 })

    // After the first round hits quota on both routes, the goal must remain active & armed (not disarmed).
    await vi.waitFor(() => { expect(primaryCalls).toBe(1); expect(backupCalls).toBe(1) }, { timeout: 5_000 })
    expect(ctx.goals.get(agent)?.phase).toBe('active')
    expect(ctx.goals.get(agent)?.activation).toBe('armed')

    // After the 80ms reset window passes, the driver wakes up and runs round 2 automatically.
    await vi.waitFor(() => { expect(primaryCalls).toBe(2) }, { timeout: 5_000 })
    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.phase).toBe('blocked') }, { timeout: 5_000 })
    expect(ctx.goals.get(agent)?.roundsStarted).toBe(2)
    expect(ctx.goals.get(agent)?.blockedReason?.code).toBe('round-limit')
  })

  it('still disarms on a quota error that carries no reset time', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.use(GoalService)
    await ctx.use(Driver, { bootResume: false })
    await ctx.use(AgentLoop, { agents: [] })

    ctx.llm.registerAdapter(['primary'], makeAdapter(async function* () {
      throw new LlmError('permanent quota exhaustion', 'QUOTA')
    }))

    const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>('quota-no-reset'), agentOptions: { provider: 'primary', model: 'p-1' } })).agent
    ctx.goals.create(agent, { objective: 'Fail closed without reset hint', maxGoalRounds: 2 })

    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.activation).toBe('disarmed') }, { timeout: 5_000 })
    expect(ctx.goals.get(agent)?.phase).toBe('active')
  })

  it('cancels the pending quota sleep timer on disarm or dispose and does not fire another round', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.use(GoalService)
    await ctx.use(Driver, { bootResume: false })
    await ctx.use(AgentLoop, { agents: [] })

    let calls = 0
    ctx.llm.registerAdapter(['primary'], makeAdapter(async function* () {
      calls += 1
      if (calls === 1) throw new LlmError('quota sleeping', 'QUOTA', { providerRetryAfterMs: 120 })
      yield* okText('should never run')
    }))

    const agent = (await ctx.agents.create({ sessionId: brandString<SessionId>('quota-cancel-sleep'), agentOptions: { provider: 'primary', model: 'p-1' } })).agent
    ctx.goals.create(agent, { objective: 'Cancel during sleep', maxGoalRounds: 2 })

    await vi.waitFor(() => { expect(calls).toBe(1) }, { timeout: 5_000 })
    expect(ctx.goals.get(agent)?.activation).toBe('armed')

    // Disarming cancels the pending quota sleep timer.
    ctx.goals.disarm(agent)
    await new Promise(resolve => setTimeout(resolve, 220))
    expect(calls).toBe(1)
    expect(ctx.goals.get(agent)?.activation).toBe('disarmed')

    // Disposing the driver plugin while sleeping also cancels the timer cleanly without firing another round.
    const ctx2 = new Context()
    contexts.push(ctx2)
    await mountAgentLoopTestDependencies(ctx2)
    await ctx2.use(GoalService)
    const driverFiber = ctx2.use(Driver, { bootResume: false })
    await driverFiber
    await ctx2.use(AgentLoop, { agents: [] })
    let calls2 = 0
    ctx2.llm.registerAdapter(['primary'], makeAdapter(async function* () {
      calls2 += 1
      if (calls2 === 1) throw new LlmError('quota sleeping', 'QUOTA', { providerRetryAfterMs: 120 })
      yield* okText('should never run after dispose')
    }))
    const agent2 = (await ctx2.agents.create({ sessionId: brandString<SessionId>('quota-dispose-sleep'), agentOptions: { provider: 'primary', model: 'p-1' } })).agent
    ctx2.goals.create(agent2, { objective: 'Dispose during sleep', maxGoalRounds: 2 })
    await vi.waitFor(() => { expect(calls2).toBe(1) }, { timeout: 5_000 })
    await driverFiber.dispose()
    await new Promise(resolve => setTimeout(resolve, 220))
    expect(calls2).toBe(1)
  })
})
