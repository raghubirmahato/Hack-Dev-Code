/**
 * Delivery retry: a failed delivery is stored with its reason, retried after a capped, doubling delay, and shown as
 * dead-lettered once retries are spent; a later success clears the failure.
 */
import { Context } from '@hackdevcode/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@hackdevcode/dsh-agent-loop-testkit'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { SessionId } from '@hackdevcode/dsh-session'
import { brandString } from '@hackdevcode/dsh-brand'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createAfterScheduleRecord } from '../src/domain.ts'
import type { ScheduleId } from '../src/types.ts'
import { nextFailure, ScheduleRuntime, type ScheduleRetryLimits } from '../src/runtime.ts'
import type { ScheduleTask } from '../src/storage.ts'
import { boundTask } from './harness.ts'

const RETRY: ScheduleRetryLimits = { attempts: 2, initialDelayMs: 1_000, maxDelayMs: 1_500 }

describe('nextFailure', () => {
  it('doubles the delay up to the cap, then dead-letters', () => {
    const first = nextFailure(undefined, 'offline', 0, RETRY)
    expect(first).toEqual({ failedAt: '1970-01-01T00:00:00.000Z', reason: 'offline', attempts: 1, retryAt: '1970-01-01T00:00:01.000Z' })
    const second = nextFailure(first, 'offline', 10_000, RETRY)
    expect(second.retryAt).toBe('1970-01-01T00:00:11.500Z')
    expect(nextFailure(second, 'still offline', 20_000, RETRY)).toEqual({
      failedAt: '1970-01-01T00:00:20.000Z', reason: 'still offline', attempts: 3, deadLetter: true,
    })
    expect(nextFailure(undefined, 'x', 0, { ...RETRY, attempts: 0 }).deadLetter).toBe(true)
  })
})

async function setup(failures: number, retry?: ScheduleRetryLimits) {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-16T00:00:02.000Z'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    vi.useRealTimers()
  })
  await mountAgentLoopTestDependencies(ctx)
  const loop = await mountAgentLoopTestHarness(ctx)
  const agent: Agent = await loop.create(brandString<SessionId>('retry-owner'))
  onTestFinished(() => { agent.cancel({ kind: 'user' }) })
  let remaining = failures
  const resolve = vi.fn((_sessionId: SessionId) => {
    if (remaining > 0) {
      remaining -= 1
      return Promise.reject(new Error('target Session is not reachable'))
    }
    return Promise.resolve({ agent })
  })
  ctx.provide('sessionController', { resolveAgent: resolve } as never)
  // Session persistence acknowledges each delivery.
  ctx.on('session/flush', () => Promise.resolve(undefined))
  const record = createAfterScheduleRecord(brandString<ScheduleId>('retry'), 'Retry me', 1, Date.now() - 2000, 'Retry me')
  const tasks: ScheduleTask[] = [boundTask(agent.session.id, record)]
  const runtime = new ScheduleRuntime(ctx, () => tasks, work => work(), (task) => {
    tasks[0] = task
    return Promise.resolve()
  }, () => {}, {
    retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000, ...retry === undefined ? {} : { retry },
  }, async sessionId => (await resolve(sessionId)).agent, () => ctx.get('sessionController'))
  onTestFinished(() => runtime.dispose())
  return { tasks, resolve, runtime }
}

describe('delivery retry', () => {
  it('retries after the backoff and clears the failure once delivered', async () => {
    const { tasks, resolve, runtime } = await setup(2, RETRY)
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.lastFailure?.attempts).toBe(1) })
    const failure = tasks[0]?.lastFailure
    expect(failure?.reason).toBe('target Session is not reachable')
    expect(Date.parse(failure?.retryAt ?? '') - Date.parse(failure?.failedAt ?? '')).toBe(1_000)
    expect(tasks[0]?.status).toBe('active')
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => { expect(tasks[0]?.lastFailure?.attempts).toBe(2) })
    await vi.advanceTimersByTimeAsync(1_500)
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('ended') })
    expect(tasks[0]?.lastFailure).toBeUndefined()
    expect(tasks[0]?.lastDelivery).toBeDefined()
    expect(resolve).toHaveBeenCalledTimes(3)
  })

  it('dead-letters once retries are spent and stops retrying on its own', async () => {
    const { tasks, resolve, runtime } = await setup(10, RETRY)
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.lastFailure?.attempts).toBe(1) })
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => { expect(tasks[0]?.lastFailure?.attempts).toBe(2) })
    await vi.advanceTimersByTimeAsync(1_500)
    await vi.waitFor(() => { expect(tasks[0]?.lastFailure?.deadLetter).toBe(true) })
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(resolve).toHaveBeenCalledTimes(3)
    expect(tasks[0]?.lastFailure).toMatchObject({ attempts: 3, reason: 'target Session is not reachable' })
  })

  it('without retries, leaves the failed task as stored and waits for the next drive request', async () => {
    const { tasks, resolve, runtime } = await setup(1)
    const before = tasks[0]
    runtime.requestDrive()
    await vi.waitFor(() => { expect(resolve).toHaveBeenCalledTimes(1) })
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(tasks[0]).toBe(before)
    runtime.requestDrive()
    await vi.waitFor(() => { expect(tasks[0]?.status).toBe('ended') })
  })
})
