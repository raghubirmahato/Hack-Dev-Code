/**
 * Schedule budgets: a task with `budget` (`tokens`, `usd`, `minutes`) counts only spending attributable to its
 * deliveries via `llm-usage-ledger`, stops delivering when any limit is reached, pauses, and stores `budget-exceeded`.
 * Token and USD checks prefer per-schedule ledger totals and otherwise charge only Session growth since the delivery
 * baseline captured for each delivered Session.
 */
import { Context } from '@hackdevcode/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@hackdevcode/dsh-agent-loop-testkit'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { MessageId } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import { brandString } from '@hackdevcode/dsh-brand'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createEveryScheduleRecord } from '../src/domain.ts'
import { captureBudgetBaseline, resolveScheduleBudget, scheduleBudgetOverrun } from '../src/budget.ts'
import type { ScheduleBudget, ScheduleId, ScheduleTarget } from '../src/types.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import { scheduleTaskSchema, type ScheduleTask } from '../src/storage.ts'

interface UsageEntry {
  totalTokens: number
  costUsd?: number
}

interface UsageBaseline {
  tokens: number
  usd: number
}

interface SetupOptions {
  budget: ScheduleBudget
  createdAt?: string
  deliveredSessions?: SessionId[]
  usageBySession?: Record<string, UsageEntry>
  baselines?: Record<string, UsageBaseline>
  retentionRecords?: number
  target?: ScheduleTarget
  pendingDelivery?: { targetSessionId: SessionId }
  scheduleUsage?: (scheduleId: string) => Promise<{
    readonly total: { readonly totalTokens: number; readonly costUsd?: number }
  }>
  /** `default` mounts the fake Session/schedule ledger, `none` omits `llmUsage`, or a custom service value is used. */
  usageLedger?: 'default' | 'none' | Readonly<Record<string, unknown>>
}

function fakeLedger(
  usageBySession: Record<string, UsageEntry>,
  scheduleUsage?: SetupOptions['scheduleUsage'],
) {
  const sessionUsage = vi.fn((sessionId: SessionId) => {
    const entry = usageBySession[sessionId] ?? { totalTokens: 0 }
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
  })
  return {
    sessionUsage,
    ...(scheduleUsage === undefined ? {} : { scheduleUsage }),
  }
}

async function setup(options: SetupOptions) {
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
  const ownerId = brandString<SessionId>('budget-session-owner')
  const owner: Agent = await loop.create(ownerId)
  onTestFinished(() => { owner.cancel({ kind: 'user' }) })
  const resolve = vi.fn(() => Promise.resolve({ agent: owner }))
  ctx.provide('sessionController', { resolveAgent: resolve } as never)
  const usageBySession: Record<string, UsageEntry> = { ...(options.usageBySession ?? {}) }
  if (options.usageLedger !== 'none') {
    const ledger = options.usageLedger === undefined || options.usageLedger === 'default'
      ? fakeLedger(usageBySession, options.scheduleUsage)
      : options.usageLedger
    ctx.provide('llmUsage', ledger as never)
  }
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
  const target: ScheduleTarget = options.target
    ?? (delivered.length > 0 ? { kind: 'new', create: {} } : { kind: 'session', sessionId: owner.session.id })
  const tasks: ScheduleTask[] = [{
    record,
    target,
    involvedSessionIds: target.kind === 'new' ? [] : [target.sessionId],
    status: 'active',
    createdAt,
    updatedAt: createdAt,
    budget: options.budget,
    ...(lastDelivery === undefined ? {} : { lastDelivery }),
    deliveryHistory: { records, earlierRecordsUnavailable: false, earlierRecordsPruned: false },
    ...(options.baselines === undefined ? {} : { budgetBaselines: options.baselines }),
    ...(options.pendingDelivery === undefined ? {} : { pendingDelivery: options.pendingDelivery }),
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
    { retention: { days: 30, records: options.retentionRecords ?? 200 }, newSessionIntervalMs: 60_000 },
    async () => (await resolve()).agent,
    () => ctx.get('sessionController'),
    () => Promise.resolve(undefined),
    () => Promise.resolve(),
  )
  onTestFinished(() => runtime.dispose())
  return { ctx, tasks, resolve, runtime, owner, ownerId, usageBySession, nowMs }
}

const USAGE_UNAVAILABLE_REASON = 'Schedule budget cannot be verified because usage is unavailable; delivery stopped to avoid unaccounted spending.'
const USAGE_UNREADABLE_REASON = 'Schedule budget could not be verified because usage could not be read; delivery stopped to avoid unaccounted spending.'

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
  it('stops a new-session task over its token limit using only post-delivery growth', async () => {
    const s1 = brandString<SessionId>('sched-run-1')
    const s2 = brandString<SessionId>('sched-run-2')
    const { tasks, resolve, runtime } = await setup({
      budget: { tokens: 10_000 },
      target: { kind: 'new', create: {} },
      deliveredSessions: [s1, s2],
      baselines: { [s1]: { tokens: 1_000, usd: 0 }, [s2]: { tokens: 0, usd: 0 } },
      usageBySession: { [s1]: { totalTokens: 7_000 }, [s2]: { totalTokens: 4_500 } },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: 'Schedule reached its token budget: 10500 of 10000 tokens spent.',
    })
  })

  it('stops a new-session task over its USD cost limit using only post-delivery growth', async () => {
    const s1 = brandString<SessionId>('sched-usd-1')
    const s2 = brandString<SessionId>('sched-usd-2')
    const { tasks, resolve, runtime } = await setup({
      budget: { usd: 2.5 },
      target: { kind: 'new', create: {} },
      deliveredSessions: [s1, s2],
      baselines: { [s1]: { tokens: 0, usd: 0.25 }, [s2]: { tokens: 0, usd: 0 } },
      usageBySession: { [s1]: { totalTokens: 1_000, costUsd: 1.25 }, [s2]: { totalTokens: 1_000, costUsd: 1.5 } },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'usd',
      reason: 'Schedule reached its cost budget: $2.50 of $2.50 spent.',
    })
  })

  it.each(['session', 'new'] as const)('stops a %s-target task over its elapsed minutes limit', async (kind) => {
    const target: ScheduleTarget = kind === 'session'
      ? { kind: 'session', sessionId: brandString<SessionId>('budget-session-owner') }
      : { kind: 'new', create: {} }
    const { tasks, resolve, runtime } = await setup({
      budget: { minutes: 10 },
      target,
      createdAt: '2026-09-16T00:45:00.000Z', // 15 minutes elapsed at 01:00:00Z
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'minutes',
      reason: 'Schedule reached its time budget of 10 minutes.',
    })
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
      target: { kind: 'new', create: {} },
      deliveredSessions: [s1],
      baselines: { [s1]: { tokens: 0, usd: 0 } },
      usageBySession: { [s1]: { totalTokens: 50_000 } }, // unpriced: costUsd omitted
    })
    unpriced.runtime.requestDrive()
    await vi.waitFor(() => { expect(unpriced.resolve).toHaveBeenCalledTimes(1) })
    expect(unpriced.tasks[0]?.status).toBe('active')
    expect(unpriced.tasks[0]?.budgetExceeded).toBeUndefined()

    const s2 = brandString<SessionId>('sched-manual-over')
    const manual = await setup({
      budget: { tokens: 100 },
      target: { kind: 'new', create: {} },
      deliveredSessions: [s2],
      baselines: { [s2]: { tokens: 0, usd: 0 } },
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

  it('records a baseline at first delivery to an existing session and charges only later growth', async () => {
    const ownerId = brandString<SessionId>('budget-session-owner')
    const { ctx, tasks, runtime, usageBySession, nowMs } = await setup({
      budget: { tokens: 5_000, usd: 1 },
      usageBySession: { [ownerId]: { totalTokens: 50_000, costUsd: 10 } },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.lastDelivery).toBeDefined() })
    expect(tasks[0]?.status).toBe('active')
    expect(tasks[0]?.budgetBaselines).toEqual({ [ownerId]: { tokens: 50_000, usd: 10 } })
    // Pre-schedule 50,000 tokens and $10 are excluded; only the delta from the delivery baseline counts.
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toBeUndefined()
    usageBySession[ownerId] = { totalTokens: 54_000, costUsd: 10.5 }
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toBeUndefined()
    usageBySession[ownerId] = { totalTokens: 55_000, costUsd: 10.5 }
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: 'Schedule reached its token budget: 5000 of 5000 tokens spent.',
      exceededAt: new Date(nowMs).toISOString(),
    })
    usageBySession[ownerId] = { totalTokens: 54_000, costUsd: 11.25 }
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'usd',
      reason: 'Schedule reached its cost budget: $1.25 of $1.00 spent.',
      exceededAt: new Date(nowMs).toISOString(),
    })
  })

  it('folds a retired baseline into cumulative carry when delivery history prunes its Session', async () => {
    const ownerId = brandString<SessionId>('budget-session-owner')
    const retiredId = brandString<SessionId>('sched-retired-session')
    const { ctx, tasks, runtime, usageBySession, nowMs } = await setup({
      budget: { tokens: 10_000 },
      retentionRecords: 2,
      target: { kind: 'session', sessionId: ownerId },
      deliveredSessions: [retiredId, ownerId],
      baselines: {
        [retiredId]: { tokens: 1_000, usd: 0 },
        [ownerId]: { tokens: 100_000, usd: 0 },
      },
      usageBySession: {
        [retiredId]: { totalTokens: 6_000, costUsd: 0.25 },
        [ownerId]: { totalTokens: 100_000, costUsd: 0 },
      },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.deliveryHistory.earlierRecordsPruned).toBe(true) })
    expect(tasks[0]?.budgetCarry).toEqual({ tokens: 5_000, usd: 0.25 })
    expect(tasks[0]?.budgetBaselines).toEqual({ [ownerId]: { tokens: 100_000, usd: 0 } })
    usageBySession[ownerId] = { totalTokens: 104_000, costUsd: 0.5 }
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toBeUndefined()
    usageBySession[ownerId] = { totalTokens: 106_000, costUsd: 0.5 }
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: 'Schedule reached its token budget: 11000 of 10000 tokens spent.',
      exceededAt: new Date(nowMs).toISOString(),
    })
  })

  it('charges carried fallback spend together with retained baseline growth', async () => {
    const ownerId = brandString<SessionId>('budget-session-owner')
    const { ctx, tasks, nowMs } = await setup({
      budget: { tokens: 800, usd: 1 },
      target: { kind: 'session', sessionId: ownerId },
      deliveredSessions: [ownerId],
      baselines: { [ownerId]: { tokens: 100, usd: 0 } },
      usageBySession: { [ownerId]: { totalTokens: 600, costUsd: 0.6 } },
    })
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toBeUndefined()
    expect(await scheduleBudgetOverrun(ctx, { ...tasks[0]!, budgetCarry: { tokens: 400, usd: 0 } }, nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: 'Schedule reached its token budget: 900 of 800 tokens spent.',
      exceededAt: new Date(nowMs).toISOString(),
    })
  })

  it('does not charge a legacy delivered session that has no recorded baseline', async () => {
    const ownerId = brandString<SessionId>('budget-session-owner')
    const { ctx, tasks, nowMs } = await setup({
      budget: { tokens: 5_000 },
      target: { kind: 'session', sessionId: ownerId },
      deliveredSessions: [ownerId],
      usageBySession: { [ownerId]: { totalTokens: 50_000, costUsd: 10 } },
    })
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toBeUndefined()
  })

  it.each(['new', 'new_once'] as const)('records a zero baseline at first delivery to a %s session and charges its growth', async (kind) => {
    const reserved = brandString<SessionId>('sched-fresh-session')
    const target: ScheduleTarget = kind === 'new'
      ? { kind: 'new', create: {} }
      : { kind: 'new_once', sessionId: reserved, create: {} }
    const { ctx, tasks, runtime, usageBySession, nowMs } = await setup({
      budget: { tokens: 100, usd: 0.25 },
      target,
      pendingDelivery: { targetSessionId: reserved },
    })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.lastDelivery).toBeDefined() })
    expect(tasks[0]?.status).toBe('active')
    expect(tasks[0]?.lastDelivery).toMatchObject({ targetSessionId: reserved })
    expect(tasks[0]?.budgetBaselines).toEqual({ [reserved]: { tokens: 0, usd: 0 } })
    usageBySession[reserved] = { totalTokens: 250, costUsd: 0.5 }
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: 'Schedule reached its token budget: 250 of 100 tokens spent.',
      exceededAt: new Date(nowMs).toISOString(),
    })
    const usdOnly: ScheduleTask = { ...tasks[0]!, budget: { usd: 0.25 } }
    expect(await scheduleBudgetOverrun(ctx, usdOnly, nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'usd',
      reason: 'Schedule reached its cost budget: $0.50 of $0.25 spent.',
      exceededAt: new Date(nowMs).toISOString(),
    })
  })

  it('uses per-schedule ledger totals without charging Session usage', async () => {
    const s1 = brandString<SessionId>('sched-ledger-session')
    const { ctx, tasks, nowMs } = await setup({
      budget: { tokens: 100, usd: 1 },
      target: { kind: 'session', sessionId: s1 },
      deliveredSessions: [s1],
      baselines: { [s1]: { tokens: 0, usd: 0 } },
      usageBySession: { [s1]: { totalTokens: 50_000, costUsd: 10 } },
      scheduleUsage: () => Promise.resolve({ total: { totalTokens: 10, costUsd: 0.05 } }),
    })
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toBeUndefined()
  })

  it('stops from per-schedule ledger token and USD totals when they exceed the limits', async () => {
    const s1 = brandString<SessionId>('sched-ledger-over')
    const tokenSetup = await setup({
      budget: { tokens: 100 },
      target: { kind: 'session', sessionId: s1 },
      deliveredSessions: [s1],
      scheduleUsage: () => Promise.resolve({ total: { totalTokens: 250, costUsd: 5 } }),
    })
    expect(await scheduleBudgetOverrun(tokenSetup.ctx, tokenSetup.tasks[0]!, tokenSetup.nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: 'Schedule reached its token budget: 250 of 100 tokens spent.',
      exceededAt: new Date(tokenSetup.nowMs).toISOString(),
    })
    const usdSetup = await setup({
      budget: { usd: 1.5 },
      target: { kind: 'session', sessionId: s1 },
      deliveredSessions: [s1],
      scheduleUsage: () => Promise.resolve({ total: { totalTokens: 250, costUsd: 2 } }),
    })
    expect(await scheduleBudgetOverrun(usdSetup.ctx, usdSetup.tasks[0]!, usdSetup.nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'usd',
      reason: 'Schedule reached its cost budget: $2.00 of $1.50 spent.',
      exceededAt: new Date(usdSetup.nowMs).toISOString(),
    })
  })

  it('validates and preserves durable fallback baselines in stored tasks', () => {
    const record = createEveryScheduleRecord(brandString<ScheduleId>('baseline-schema'), 'Check', 60, 0, 'Check')
    const base = {
      record,
      target: { kind: 'session', sessionId: 'session-a' },
      involvedSessionIds: ['session-a'],
      status: 'active',
      budget: { tokens: 100 },
      deliveryHistory: { records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false },
    }
    const parsed = scheduleTaskSchema.parse({ ...base, budgetBaselines: { 'session-a': { tokens: 12, usd: 0.5 } } })
    expect(parsed.budgetBaselines).toEqual({ 'session-a': { tokens: 12, usd: 0.5 } })
    const carried = scheduleTaskSchema.parse({ ...base, budgetCarry: { tokens: 12, usd: 0.5 } })
    expect(carried.budgetCarry).toEqual({ tokens: 12, usd: 0.5 })
    const legacy = scheduleTaskSchema.parse(base)
    expect(legacy.budgetBaselines).toBeUndefined()
    expect(() => scheduleTaskSchema.parse({ ...base, budgetBaselines: { 'session-a': { tokens: -1, usd: 0 } } })).toThrow()
    expect(() => scheduleTaskSchema.parse({ ...base, budgetBaselines: { 'session-a': { tokens: 0, usd: Number.POSITIVE_INFINITY } } })).toThrow()
    expect(() => scheduleTaskSchema.parse({ ...base, budgetCarry: { tokens: -1, usd: 0 } })).toThrow()
  })

  it('fails closed for token and USD budgets when the usage ledger is absent, preferring tokens over USD', async () => {
    const tokenOnly = await setup({ budget: { tokens: 100, usd: 1 }, usageLedger: 'none' })
    tokenOnly.runtime.requestDrive()
    await vi.waitFor(() => { expect(tokenOnly.tasks[0]?.status).toBe('paused') })
    expect(tokenOnly.resolve).not.toHaveBeenCalled()
    expect(tokenOnly.tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: USAGE_UNAVAILABLE_REASON,
    })
    expect(await scheduleBudgetOverrun(tokenOnly.ctx, tokenOnly.tasks[0]!, tokenOnly.nowMs)).toEqual({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: USAGE_UNAVAILABLE_REASON,
      exceededAt: new Date(tokenOnly.nowMs).toISOString(),
    })

    const usdOnly = await setup({ budget: { usd: 1 }, usageLedger: 'none' })
    usdOnly.runtime.requestDrive()
    await vi.waitFor(() => { expect(usdOnly.tasks[0]?.status).toBe('paused') })
    expect(usdOnly.resolve).not.toHaveBeenCalled()
    expect(usdOnly.tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'usd',
      reason: USAGE_UNAVAILABLE_REASON,
    })
  })

  it.each([
    ['tokens', { tokens: 100 }, {}],
    ['usd', { usd: 1 }, { scheduleUsage: 'not-a-function', sessionUsage: null }],
  ] as const)('fails closed for a %s budget when the usage ledger lacks required methods', async (limit, budget, usageLedger) => {
    const { tasks, resolve, runtime } = await setup({ budget, usageLedger })
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit,
      reason: USAGE_UNAVAILABLE_REASON,
    })
  })

  it('still enforces a minutes-only budget and delivers within it without a usage ledger', async () => {
    const over = await setup({
      budget: { minutes: 10 },
      createdAt: '2026-09-16T00:45:00.000Z',
      usageLedger: 'none',
    })
    over.runtime.requestDrive()
    await vi.waitFor(() => { expect(over.tasks[0]?.status).toBe('paused') })
    expect(over.resolve).not.toHaveBeenCalled()
    expect(over.tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'minutes',
      reason: 'Schedule reached its time budget of 10 minutes.',
    })

    const within = await setup({
      budget: { minutes: 60 },
      createdAt: '2026-09-16T00:55:00.000Z',
      usageLedger: 'none',
    })
    within.runtime.requestDrive()
    await vi.waitFor(() => { expect(within.tasks[0]?.lastDelivery).toBeDefined() })
    expect(within.tasks[0]?.status).toBe('active')
    expect(within.tasks[0]?.budgetExceeded).toBeUndefined()
  })

  it('logs and fails closed when per-schedule usage cannot be read', async () => {
    const failure = new Error('usage store offline')
    const { ctx, tasks, resolve, runtime } = await setup({
      budget: { tokens: 100, usd: 1 },
      usageLedger: { scheduleUsage: vi.fn(() => Promise.reject(failure)) },
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'tokens',
      reason: USAGE_UNREADABLE_REASON,
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('usage store offline'))
  })

  it('logs and fails closed when fallback Session usage cannot be read', async () => {
    const s1 = brandString<SessionId>('sched-session-read-error')
    const failure = new Error('session usage offline')
    const { ctx, tasks, resolve, runtime } = await setup({
      budget: { usd: 1 },
      target: { kind: 'session', sessionId: s1 },
      deliveredSessions: [s1],
      baselines: { [s1]: { tokens: 0, usd: 0 } },
      usageLedger: { sessionUsage: vi.fn(() => Promise.reject(failure)) },
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('paused') })
    expect(resolve).not.toHaveBeenCalled()
    expect(tasks[0]?.budgetExceeded).toMatchObject({
      code: 'budget-exceeded',
      limit: 'usd',
      reason: USAGE_UNREADABLE_REASON,
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session usage offline'))
  })

  it('uses per-schedule attribution when the ledger has no sessionUsage method', async () => {
    const s1 = brandString<SessionId>('sched-schedule-only')
    const { ctx, tasks, nowMs } = await setup({
      budget: { tokens: 100 },
      target: { kind: 'session', sessionId: s1 },
      deliveredSessions: [s1],
      usageLedger: { scheduleUsage: () => Promise.resolve({ total: { totalTokens: 10 } }) },
    })
    expect(await scheduleBudgetOverrun(ctx, tasks[0]!, nowMs)).toBeUndefined()
  })

  it('leaves the task without a baseline when the ledger is absent or lacks Session usage', async () => {
    const ownerId = brandString<SessionId>('budget-session-owner')
    const absent = await setup({ budget: { tokens: 100 }, usageLedger: 'none' })
    expect(await captureBudgetBaseline(absent.ctx, absent.tasks[0]!, ownerId)).toBe(absent.tasks[0])
    const missing = await setup({
      budget: { tokens: 100 },
      usageLedger: { scheduleUsage: undefined, sessionUsage: null },
    })
    expect(await captureBudgetBaseline(missing.ctx, missing.tasks[0]!, ownerId)).toBe(missing.tasks[0])
  })
})
