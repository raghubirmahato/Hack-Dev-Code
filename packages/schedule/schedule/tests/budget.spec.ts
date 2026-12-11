/**
 * Schedule budgets: a task with `budget` (`tokens`, `usd`, `minutes`) counts spend across its deliveries via
 * `llm-usage-ledger`, stops delivering when any limit is reached, pauses, and stores `budget-exceeded` with the hit limit.
 */
import { Context } from '@hackdevcode/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@hackdevcode/dsh-agent-loop-testkit'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { MessageId } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import { brandString } from '@hackdevcode/dsh-brand'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createEveryScheduleRecord } from '../src/domain.ts'
import { resolveScheduleBudget } from '../src/budget.ts'
import type { ScheduleBudget, ScheduleId } from '../src/types.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import type { ScheduleTask } from '../src/storage.ts'

function fakeLedger(bySession: Record<string, { totalTokens: number; costUsd?: number }>) {
  return {
    sessionUsage: (sessionId: SessionId) => {
      const entry = bySession[sessionId] ?? { totalTokens: 0 }
      return Promise.resolve({
        total: {
          inputTokens: entry.totalTokens,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: entry.totalTokens,
          ...(entry.costUsd === undefined ? {} : { costUsd: entry.costUsd }),
        },
        own: { inputTokens: entry.totalTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: entry.totalTokens },
        subagents: [],
      })
    },
  }
}

async function setup(options: {
  budget: ScheduleBudget
  createdAt?: string
  deliveredSessions?: SessionId[]
  usageBySession?: Record<string, { totalTokens: number; costUsd?: number }>
}) {
  vi.useFakeTimers()
  const nowMs = Date.parse('2026-09-16T01:00:00.000Z')
  vi.setSystemTime(new Date(nowMs))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    vi.useRealTimers()
  })
  await mountAgentLoopTestDependencies(ctx)
  const loop = await mountAgentLoopTestHarness(ctx)
  const owner: Agent = await loop.create(brandString<SessionId>('budget-session-owner'))
  onTestFinished(() => { owner.cancel({ kind: 'user' }) })
  const resolve = vi.fn(() => Promise.resolve({ agent: owner }))
  ctx.provide('sessionController', { resolveAgent: resolve } as never)
  ctx.provide('llmUsage', fakeLedger(options.usageBySession ?? {}) as never)
  ctx.on('session/flush', () => Promise.resolve(undefined))

  const createdAt = options.createdAt ?? '2026-09-16T00:50:00.000Z'
  const delivered = options.deliveredSessions ?? []
  const records = delivered.map((sessionId, index) => ({
    scheduledAt: `2026-09-16T00:5${String(index)}:00.000Z`,
    deliveredAt: `2026-09-16T00:5${String(index)}:01.000Z`,
    messageId: brandString<MessageId>(`msg-${String(index)}`),
    targetSessionId: sessionId,
  }))
  const lastDelivery = records.at(-1)
  const record = createEveryScheduleRecord(brandString<ScheduleId>('budget-task'), 'Budgeted task', 60, nowMs - 120_000, 'Run work')
  const tasks: ScheduleTask[] = [{
    record,
    target: delivered.length > 0 ? { kind: 'new', create: {} } : { kind: 'session', sessionId: owner.session.id },
    involvedSessionIds: delivered.length > 0 ? [] : [owner.session.id],
    status: 'active',
    createdAt,
    updatedAt: createdAt,
    budget: options.budget,
    ...(lastDelivery === undefined ? {} : { lastDelivery }),
    deliveryHistory: { records, earlierRecordsUnavailable: false, earlierRecordsPruned: false },
  }]
  const runtime = new ScheduleRuntime(
    ctx,
    () => tasks,
    work => work(),
    (task) => {
      tasks[0] = task
      return Promise.resolve()
    },
    () => {},
    { retention: { days: 30, records: 200 }, newSessionIntervalMs: 60_000 },
    async () => (await resolve()).agent,
    () => ctx.get('sessionController'),
  )
  onTestFinished(() => runtime.dispose())
  return { tasks, resolve, runtime, owner }
}

describe('resolveScheduleBudget', () => {
  it('accepts positive limits and rejects empty or non-positive budgets', () => {
    expect(resolveScheduleBudget({ tokens: 5000, usd: 1.5, minutes: 30 })).toEqual({ tokens: 5000, usd: 1.5, minutes: 30 })
    expect(() => resolveScheduleBudget({})).toThrow('at least one')
    expect(() => resolveScheduleBudget({ tokens: 0 })).toThrow('positive finite')
    expect(() => resolveScheduleBudget({ usd: -1 })).toThrow('positive finite')
    expect(() => resolveScheduleBudget({ minutes: Number.NaN })).toThrow('positive finite')
    expect(() => resolveScheduleBudget({ tokens: Number.POSITIVE_INFINITY })).toThrow('positive finite')
    expect(() => resolveScheduleBudget({ extra: 1 } as never)).toThrow('at least one')
  })
})

describe('schedule budget enforcement', () => {
  it('stops a task over its token limit across multiple delivered Sessions', async () => {
    const s1 = brandString<SessionId>('sched-run-1')
    const s2 = brandString<SessionId>('sched-run-2')
    const { tasks, resolve, runtime } = await setup({
      budget: { tokens: 10_000 },
      deliveredSessions: [s1, s2],
      usageBySession: { [s1]: { totalTokens: 6_000 }, [s2]: { totalTokens: 4_500 } },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'tokens',
    })
    expect(tasks[0]?.budgetExceeded?.reason).toContain('10500')
    expect(tasks[0]?.budgetExceeded?.reason).toContain('10000')
  })

  it('stops a task over its USD cost limit', async () => {
    const s1 = brandString<SessionId>('sched-usd-1')
    const s2 = brandString<SessionId>('sched-usd-2')
    const { tasks, resolve, runtime } = await setup({
      budget: { usd: 2.5 },
      deliveredSessions: [s1, s2],
      usageBySession: { [s1]: { totalTokens: 1_000, costUsd: 1.25 }, [s2]: { totalTokens: 1_000, costUsd: 1.5 } },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'usd',
    })
    expect(tasks[0]?.budgetExceeded?.reason).toContain('$2.75')
    expect(tasks[0]?.budgetExceeded?.reason).toContain('$2.50')
  })

  it('stops a task over its elapsed minutes limit', async () => {
    const { tasks, resolve, runtime } = await setup({
      budget: { minutes: 10 },
      createdAt: '2026-09-16T00:45:00.000Z', // 15 minutes elapsed at 01:00:00Z
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'minutes',
    })
    expect(tasks[0]?.budgetExceeded?.reason).toContain('10 minutes')
  })

  it('delivers normally while within all configured limits', async () => {
    const ownerId = brandString<SessionId>('budget-session-owner')
    const { tasks, resolve, runtime } = await setup({
      budget: { tokens: 10_000, usd: 5, minutes: 60 },
      createdAt: '2026-09-16T00:55:00.000Z',
      usageBySession: { [ownerId]: { totalTokens: 2_000, costUsd: 0.5 } },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.lastDelivery).toBeDefined() })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(tasks[0]?.status).toBe('active')
    expect(tasks[0]?.budgetExceeded).toBeUndefined()
  })

  it('does not falsely trip a USD budget for unpriced models, and reports budgetExceeded on manual runNow', async () => {
    const s1 = brandString<SessionId>('sched-unpriced-1')
    const unpriced = await setup({
      budget: { usd: 1 },
      deliveredSessions: [s1],
      usageBySession: { [s1]: { totalTokens: 50_000 } }, // unpriced: costUsd omitted
    })
    unpriced.runtime.requestDrive()
    await vi.waitFor(() => { expect(unpriced.resolve).toHaveBeenCalledTimes(1) })
    expect(unpriced.tasks[0]?.status).toBe('active')
    expect(unpriced.tasks[0]?.budgetExceeded).toBeUndefined()

    const s2 = brandString<SessionId>('sched-manual-over')
    const manual = await setup({
      budget: { tokens: 100 },
      deliveredSessions: [s2],
      usageBySession: { [s2]: { totalTokens: 250 } },
    })
    const result = await manual.runtime.runNow(manual.tasks[0]!.record.id)
    expect(result?.admitted).toBe(false)
    expect(result?.budgetExceeded).toBe(true)
    expect(result?.task.status).toBe('paused')
    expect(result?.task.budgetExceeded).toMatchObject({ code: 'budget-exceeded', limit: 'tokens' })
  })

  it('does not charge an existing session\'s pre-schedule usage before the task\'s first delivery', async () => {
    const ownerId = brandString<SessionId>('budget-session-owner')
    // Existing interactive session already spent 50,000 tokens before this schedule ever ran once.
    const { tasks, resolve, runtime } = await setup({
      budget: { tokens: 5_000 },
      usageBySession: { [ownerId]: { totalTokens: 50_000, costUsd: 10 } },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.lastDelivery).toBeDefined() })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(tasks[0]?.status).toBe('active')
    expect(tasks[0]?.budgetExceeded).toBeUndefined()
  })
})
