/**
 * Daemon unattended preset: in a daemon Host (`unattendedPreset: 'unattended-safe'`), a schedule-started Session gets
 * `unattended-safe`, while an interactive Session created in the same Host keeps the default preset.
 */
import { Context } from '@hackdevcode/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@hackdevcode/dsh-agent-loop-testkit'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { Session, SessionId } from '@hackdevcode/dsh-session'
import { brandString } from '@hackdevcode/dsh-brand'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createAfterScheduleRecord } from '../src/domain.ts'
import type { ScheduleId } from '../src/types.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import type { ScheduleTask } from '../src/storage.ts'

describe('daemon unattended preset on schedule-started Sessions', () => {
  it('sets unattended-safe on a schedule-started Session while keeping interactive Sessions on the default preset', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    const loop = await mountAgentLoopTestHarness(ctx)

    const presets = new Map<SessionId, string>()
    const DEFAULT_PRESET = 'danger-full-access'
    ctx.provide('permissionPresets', {
      current: (session: Session) => presets.get(session.id) ?? DEFAULT_PRESET,
      set: (session: Session, preset: string) => { presets.set(session.id, preset) },
    } as never)

    const agents = new Map<SessionId, Agent>()
    const createSession = async (sessionId: SessionId): Promise<Agent> => {
      const agent = await loop.create(sessionId)
      presets.set(agent.session.id, DEFAULT_PRESET)
      agents.set(agent.session.id, agent)
      onTestFinished(() => { agent.cancel({ kind: 'user' }) })
      return agent
    }

    ctx.provide('sessionController', {
      create: async (spec: { sessionId?: SessionId }) => {
        const id = spec.sessionId ?? brandString<SessionId>(`interactive-${String(agents.size)}`)
        await createSession(id)
        return { sessionId: id }
      },
      resolveAgent: async (sessionId: SessionId) => {
        const found = agents.get(sessionId)
        if (found === undefined) throw new Error(`missing session ${sessionId}`)
        return { agent: found }
      },
    } as never)
    ctx.on('session/flush', () => Promise.resolve(undefined))

    // Interactive Session created in the same daemon Host keeps the default preset.
    const interactive = await createSession(brandString<SessionId>('interactive-1'))
    expect(presets.get(interactive.session.id)).toBe(DEFAULT_PRESET)

    // Schedule-started Session in the daemon Host receives `unattended-safe`.
    const record = createAfterScheduleRecord(brandString<ScheduleId>('sched-unattended'), 'Nightly check', 1, Date.now() - 2_000, 'Check build')
    const tasks: ScheduleTask[] = [{
      record,
      target: { kind: 'new', create: {} },
      involvedSessionIds: [],
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deliveryHistory: { records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false },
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
      {
        retention: { days: 30, records: 200 },
        newSessionIntervalMs: 60_000,
        unattendedPreset: 'unattended-safe',
      },
      async (sessionId) => {
        const found = agents.get(sessionId)
        if (found === undefined) throw new Error(`missing session ${sessionId}`)
        return found
      },
      () => ctx.get('sessionController'),
      () => Promise.resolve(undefined),
      () => Promise.resolve(),
    )
    onTestFinished(() => runtime.dispose())

    const result = await runtime.runNow(record.id)
    expect(result?.admitted).toBe(true)
    const deliveredSessionId = result?.task.lastDelivery?.targetSessionId
    expect(deliveredSessionId).toBeDefined()
    expect(presets.get(deliveredSessionId as SessionId)).toBe('unattended-safe')
    expect(presets.get(interactive.session.id)).toBe(DEFAULT_PRESET)
  })
})
