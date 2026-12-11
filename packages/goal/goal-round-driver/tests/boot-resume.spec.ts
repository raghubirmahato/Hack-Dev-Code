/**
 * Boot resume: an active `on-boot` goal is recorded, and once the Session controller appears after a restart, its
 * Session is loaded, the goal re-armed, and a recovery note queued; other goals are left for a person.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import GoalService from '@hackdevcode/dsh-goal'
import type { SessionId } from '@hackdevcode/dsh-session'
import Storage from '@hackdevcode/dsh-storage'
import { DomainFacility } from '@hackdevcode/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { applyBootResume, RECOVERY_NOTE } from '../src/boot-resume.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Storage)
  const backend = new MemoryStorageBackend(new MemoryMediaPool())
  ctx.effect(() => ctx.storage.backend.register('fixture', backend))
  const facility = new DomainFacility(ctx, { backend: 'fixture' })
  ctx.effect(() => {
    const unmount = ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    return async () => { await facility.closeAll(); unmount() }
  })
  await ctx.plugin(GoalService)
  await ctx.plugin(AgentLoop, { agents: [] })
  let registry: ReturnType<typeof applyBootResume>
  await ctx.plugin({ inject: ['storageDomain'], apply: (inner: Context) => { registry = applyBootResume(inner) } })
  const agent = await ctx.agentLoop.create(brandString<SessionId>(`boot-${String(Math.random())}`), { provider: 'mock', model: 'mock' })
  const recorded = async (): Promise<string[]> => {
    const domain = await registry
    return domain === undefined ? [] : [...domain.table('sessions').entries()].map(([id]) => id)
  }
  /** What a restart leaves: the durable goal, disarmed, and a Session controller that appears late. */
  const restart = (target: Agent) => {
    ctx.goals.disarm(target)
    const resolveAgent = vi.fn(() => Promise.resolve({ agent: target }))
    ctx.provide('sessionController', { resolveAgent } as never)
    return resolveAgent
  }
  return { ctx, agent, recorded, restart }
}

function notes(agent: Agent): string[] {
  return agent.inbox.nextStep.flatMap(message => message.source.kind === 'goal-boot-resume'
    ? message.content.map(block => block.type === 'text' ? block.text : '') : [])
}

describe('goal boot resume', () => {
  it('records an active on-boot goal and resumes it with a recovery note after a restart', async () => {
    const { ctx, agent, recorded, restart } = await setup()
    ctx.goals.create(agent, { objective: 'Migrate the docs', autoResume: 'on-boot' })
    await vi.waitFor(async () => { expect(await recorded()).toEqual([agent.session.id]) })
    expect(ctx.goals.get(agent)?.autoResume).toBe('on-boot')

    const resolveAgent = restart(agent)
    expect(ctx.goals.get(agent)?.activation).toBe('disarmed')
    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.activation).toBe('armed') })
    expect(resolveAgent).toHaveBeenCalledWith(agent.session.id)
    expect(notes(agent)).toEqual([RECOVERY_NOTE])
    // It stays recorded while the goal runs, for the next restart.
    expect(await recorded()).toEqual([agent.session.id])
  })

  it('leaves a manual goal for a person, and forgets an on-boot goal once it is paused', async () => {
    const manual = await setup()
    manual.ctx.goals.create(manual.agent, { objective: 'Manual work' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(await manual.recorded()).toEqual([])
    manual.restart(manual.agent)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(manual.ctx.goals.get(manual.agent)?.activation).toBe('disarmed')

    const paused = await setup()
    const goal = paused.ctx.goals.create(paused.agent, { objective: 'Pause me', autoResume: 'on-boot' })
    await vi.waitFor(async () => { expect(await paused.recorded()).toHaveLength(1) })
    paused.ctx.goals.pause(paused.agent, { id: goal.id, revision: goal.revision })
    await vi.waitFor(async () => { expect(await paused.recorded()).toEqual([]) })
  })

  it('keeps autoResume through phase changes and lets edit switch it off', async () => {
    const { ctx, agent, recorded } = await setup()
    const created = ctx.goals.create(agent, { objective: 'Keep it', autoResume: 'on-boot' })
    const paused = ctx.goals.pause(agent, { id: created.id, revision: created.revision })
    expect(paused.autoResume).toBe('on-boot')
    const resumed = ctx.goals.resume(agent, { id: paused.id, revision: paused.revision })
    expect(resumed.autoResume).toBe('on-boot')
    const edited = ctx.goals.edit(agent, { id: resumed.id, revision: resumed.revision }, { autoResume: 'manual' })
    expect(edited.autoResume).toBeUndefined()
    await vi.waitFor(async () => { expect(await recorded()).toEqual([]) })
  })

  it('applies unattendedPreset to boot-resumed Sessions while leaving interactive Sessions untouched', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(Storage)
    const backend = new MemoryStorageBackend(new MemoryMediaPool())
    ctx.effect(() => ctx.storage.backend.register('fixture', backend))
    const facility = new DomainFacility(ctx, { backend: 'fixture' })
    ctx.effect(() => {
      const unmount = ctx.storage.mount('domain', facility)
      ctx.provide('storageDomain', facility)
      return async () => { await facility.closeAll(); unmount() }
    })
    await ctx.plugin(GoalService)
    await ctx.plugin(AgentLoop, { agents: [] })
    const presetsBySession = new Map<string, string>()
    ctx.provide('permissionPresets', {
      set: (session: { id: string }, preset: string) => { presetsBySession.set(session.id, preset) },
    } as never)
    let registry: ReturnType<typeof applyBootResume>
    await ctx.plugin({
      inject: ['storageDomain'],
      apply: (inner: Context) => { registry = applyBootResume(inner, 'unattended-safe') },
    })

    const resumedAgent = await ctx.agentLoop.create(brandString<SessionId>('boot-unattended'), { provider: 'mock', model: 'mock' })
    const interactiveAgent = await ctx.agentLoop.create(brandString<SessionId>('interactive-session'), { provider: 'mock', model: 'mock' })
    presetsBySession.set(resumedAgent.session.id, 'danger-full-access')
    presetsBySession.set(interactiveAgent.session.id, 'danger-full-access')

    ctx.goals.create(resumedAgent, { objective: 'Overnight build', autoResume: 'on-boot' })
    await vi.waitFor(async () => {
      const domain = await registry
      expect(domain === undefined ? [] : [...domain.table('sessions').entries()].map(([id]) => id)).toEqual([resumedAgent.session.id])
    })

    ctx.goals.disarm(resumedAgent)
    ctx.provide('sessionController', {
      resolveAgent: vi.fn((id: SessionId) => Promise.resolve({ agent: id === resumedAgent.session.id ? resumedAgent : interactiveAgent })),
    } as never)

    await vi.waitFor(() => { expect(ctx.goals.get(resumedAgent)?.activation).toBe('armed') })
    expect(presetsBySession.get(resumedAgent.session.id)).toBe('unattended-safe')
    expect(presetsBySession.get(interactiveAgent.session.id)).toBe('danger-full-access')
  })
})
