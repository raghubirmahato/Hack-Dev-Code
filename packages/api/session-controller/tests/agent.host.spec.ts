import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import AgentRegistry from '@hackdevcode/dsh-agent'
import type { Agent } from '@hackdevcode/dsh-agent'
import { createLiveSession, registerTestAgent } from '@hackdevcode/dsh-agent-loop-testkit'
import { agentPresetProjectionDefinition } from '@hackdevcode/dsh-agent-preset-registry'
import { SESSION_FORMAT_VERSION, SessionLogOffset, type SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import type { SessionHeader } from '@hackdevcode/dsh-session'
import { SessionAlreadyOwnedError } from '@hackdevcode/dsh-session-persistence'
import type { SessionObservation } from '@hackdevcode/dsh-session-query'
import TypertRegistry from '@hackdevcode/dsh-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
} from '../src/agent.ts'
import { attachStoredSession, installSessionReadTestServices, mountTestPersistence, storeSession } from './test-remote.ts'
import { brandString } from '@hackdevcode/dsh-brand'

const roots: Context[] = []

/** Session cwd roots created per test, removed after their context settles. */
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function harness(): Promise<{ ctx: Context; agents: ApiSessionAgentController }> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await mountTestPersistence(ctx)
  await installSessionReadTestServices(ctx)
  await ctx.sessionProjections.register(agentPresetProjectionDefinition)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  const agents = new ApiSessionAgentController(ctx)
  agents.initialize()
  return { ctx, agents }
}

function header(id: string, cwd: string | null = '/workspace'): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id: brandString<SessionId>(id),
    createdAt: 1,
    isSeeded: false,
    ...(cwd === null ? {} : { cwd }),
  }
}

/** An Agent over a Session created live on the mounted provider, which stores it. */
async function agent(ctx: Context, meta: SessionHeader): Promise<Agent> {
  const session = await createLiveSession(ctx, { id: meta.id, meta })
  return { id: meta.id, session, status: 'idle', ctx } as Agent
}

/** A retained observation of an ordinary stored Session, as the Host hands one to a resume. */
function observationOf(meta: SessionHeader): SessionObservation {
  return {
    source: 'prepared',
    header: meta,
    events: [],
    cursor: -1,
    projections: { asOfSeq: -1, values: {} },
    retain: vi.fn(),
    [Symbol.dispose]: vi.fn(),
  } as unknown as SessionObservation
}

function unpublishedAgent(ctx: Context, meta: SessionHeader): Agent {
  return {
    id: meta.id,
    session: { id: meta.id, header: meta, events: [] },
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    ctx,
  } as unknown as Agent
}

describe('ApiSession identity failures', () => {
  it('describes cwd conflicts with and without a recorded cwd', () => {
    expect(new ApiSessionCwdConflict(brandString<SessionId>('missing-cwd'), '/wanted', undefined).message)
      .toContain('records no cwd')
    expect(new ApiSessionCwdConflict(brandString<SessionId>('wrong-cwd'), '/wanted', '/existing').message)
      .toContain('belongs to "/existing"')
  })
})

describe('ApiSession Agent lookup and recovery', () => {
  it('resumes directly from a retained observation and rejects an invalid observed header', async () => {
    const { ctx, agents } = await harness()
    const meta = header('observed-resume')
    const resumed = unpublishedAgent(ctx, meta)
    const resume = vi.spyOn(ctx.agents, 'resume').mockResolvedValue({
      agent: resumed,
      dispose: () => Promise.resolve(),
    })
    const observed = observationOf(meta)

    await expect(agents.resolveObservedAgent(observed)).resolves.toEqual({ agent: resumed })
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ resumeSessionId: meta.id }))

    const invalid = {
      ...observed,
      header: header('observed-without-cwd', null),
    } as SessionObservation
    await expect(agents.resolveObservedAgent(invalid)).resolves.toMatchObject({
      error: { code: 'session/not-found' },
    })
  })

  it('projects live Agent contexts and maps missing cold identities through Typert lookup failures', async () => {
    const { ctx } = await harness()
    const live = await agent(ctx, header('live'))
    await registerTestAgent(ctx, live)
    const host = ctx.typert.contexts.getHost('agent')
    if (host === undefined) throw new Error('Agent Context resolver was not registered')

    await expect(host.resolve(live.id)).resolves.toBe(live.ctx)
    await expect(host.resolve(brandString<SessionId>('missing'))).rejects.toMatchObject({ code: 'session/not-found' })
  })

  it('returns raced ordinary Agents and ownership failures after resume throws', async () => {
    const ordinary = await harness()
    const ordinaryMeta = await storeSession(ordinary.ctx, header('ordinary-race'))
    // The raced winner publishes the stored log live, as another resume of the same Session would.
    vi.spyOn(ordinary.ctx.agents, 'resume').mockImplementation(async () => {
      const session = await attachStoredSession(ordinary.ctx, ordinaryMeta.id)
      await registerTestAgent(ordinary.ctx, { id: session.id, session, status: 'idle', ctx: ordinary.ctx } as Agent)
      throw new Error('raced publication')
    })
    const resolved = await ordinary.agents.resolveAgent(ordinaryMeta.id)
    expect(resolved).toEqual({ agent: ordinary.ctx.agents.get(ordinaryMeta.id) })

    // A retained observation of an ordinary Session races with a subagent child created under its id.
    const child = await harness()
    const childMeta = header('child-race')
    vi.spyOn(child.ctx.agents, 'resume').mockImplementation(async () => {
      await agent(child.ctx, { ...childMeta, parentSession: brandString<SessionId>('parent'), origin: 'subagent' })
      throw new Error('raced child publication')
    })
    await expect(child.agents.resolveObservedAgent(observationOf(childMeta))).resolves.toMatchObject({
      error: { code: 'session/agent-busy' },
    })
  })

  it('reports not-found and ordinary resume failures without fabricating an Agent', async () => {
    const missing = await harness()
    await expect(missing.agents.resolveAgent(brandString<SessionId>('missing'))).resolves.toMatchObject({
      error: { code: 'session/not-found' },
    })

    const failed = await harness()
    const meta = await storeSession(failed.ctx, header('failed'))
    vi.spyOn(failed.ctx.agents, 'resume').mockRejectedValue(new Error('factory unavailable'))
    await expect(failed.agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'gateway/internal', message: expect.stringContaining('factory unavailable') as string },
    })
  })

  it('identifies a held Session writer without classifying other resume failures as contention', async () => {
    const { ctx, agents } = await harness()
    const meta = await storeSession(ctx, header('owned-session'))
    const resume = vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(meta.id))
    await expect(agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'session/writer-held', details: { sessionId: meta.id } },
    })
    resume.mockRejectedValue(Object.assign(new Error('another module copy'), { name: 'SessionAlreadyOwnedError' }))
    await expect(agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'session/writer-held', details: { sessionId: meta.id } },
    })
    resume.mockRejectedValue(new Error('unrelated failure'))
    await expect(agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'gateway/internal' },
    })
  })

  it('retains resume diagnostics for a Session the backend stores', async () => {
    const { ctx, agents } = await harness()
    const meta = header('stored-resume')
    await createLiveSession(ctx, { id: meta.id, meta })
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new Error('factory unavailable'))
    await expect(agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'gateway/internal', message: expect.stringContaining('factory unavailable') as string },
    })
  })

  it('requires projected observations before activation', async () => {
    const { agents } = await harness()
    const meta = header('unprojected-observation')
    const observed = {
      source: 'prepared',
      header: meta,
      events: [],
      cursor: -1,
      retain: vi.fn(),
      [Symbol.dispose]: vi.fn(),
    } as unknown as SessionObservation

    expect(() => agents.presetForObservation(observed)).toThrow(
      'Agent activation requires a projected Session observation',
    )
  })
})

describe('ApiSession creation', () => {
  it('rejects a resume that subagent routing adopts before publication', async () => {
    const child = await harness()
    const childMeta = header('resume-child-race')
    // The preset resolution of a retained observation overlaps with a subagent child created under its id.
    child.ctx.provide('agentPresets', {
      resolve: async () => {
        await agent(child.ctx, { ...childMeta, parentSession: brandString<SessionId>('parent'), origin: 'subagent' })
        return Promise.resolve({ id: 'standard' })
      },
      mount: () => Promise.resolve(),
    } as never)
    await expect(child.agents.resolveObservedAgent(observationOf(childMeta))).resolves.toMatchObject({
      error: { code: 'session/agent-busy' },
    })
  })

  it('surfaces directory creation failure', async () => {
    const { agents } = await harness()
    const parent = mkdtempSync(join(tmpdir(), 'dsh-session-controller-file-'))
    tempDirs.push(parent)
    const file = join(parent, 'file')
    writeFileSync(file, 'not a directory')
    await expect(agents.createSession({ cwd: join(file, 'child'), reusable: () => true }))
      .rejects.toThrow('failed to ensure project directory')
  })
})

describe('ApiSession idle Agent release', () => {
  it('keeps a Session with a queued message or a running job of its own, and releases it once both are gone', async () => {
    const { ctx, agents } = await harness()
    const owned = unpublishedAgent(ctx, header('idle-work'))
    const dispose = vi.fn(() => Promise.resolve())
    expect(agents.own({ agent: owned, dispose })).toBe(owned)
    vi.spyOn(ctx.agents, 'get').mockReturnValue(owned)
    vi.spyOn(ctx.agents, 'list').mockReturnValue([owned])
    const later = Date.now() + 31 * 60_000
    const release = () => agents.releaseIdle(30 * 60_000, later)
    const inbox = owned.inbox as unknown as { nextTurn: unknown[]; nextStep: unknown[] }

    for (const queue of [inbox.nextTurn, inbox.nextStep]) {
      queue.push({ id: 'queued' })
      expect(await release()).toEqual([])
      queue.pop()
    }
    let jobs: { owner?: SessionId; status: string }[] = []
    ctx.provide('jobs' as never, { list: () => jobs } as never)
    for (const status of ['running', 'stopping']) {
      jobs = [{ owner: owned.id, status }]
      expect(await release()).toEqual([])
    }
    expect(dispose).not.toHaveBeenCalled()

    // A settled job and a running job that belongs to nobody hold no Session.
    jobs = [{ owner: owned.id, status: 'completed' }, { status: 'running' }]
    expect(await release()).toEqual([owned.id])
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('releases an idle resumed Session after the idle time, unless it has a turn, an active goal or a live subagent', async () => {
    const { ctx, agents } = await harness()
    const meta = header('idle-release')
    const resumed = unpublishedAgent(ctx, meta)
    const dispose = vi.fn(() => Promise.resolve())
    vi.spyOn(ctx.agents, 'resume').mockResolvedValue({ agent: resumed, dispose })
    const observed: SessionObservation = {
      source: 'prepared',
      data: {} as never,
      header: meta,
      inheritedEventCount: SessionLogOffset(0),
      events: [],
      cursor: -1,
      projections: { asOfSeq: -1, values: {}, meta: {} },
      retain: vi.fn(),
      [Symbol.dispose]: vi.fn(),
    }
    await expect(agents.resolveObservedAgent(observed)).resolves.toEqual({ agent: resumed })
    let live: Agent[] = [resumed]
    vi.spyOn(ctx.agents, 'get').mockImplementation(id => live.find(agent => agent.id === id))
    vi.spyOn(ctx.agents, 'list').mockImplementation(() => live)
    const later = Date.now() + 31 * 60_000

    // Recently used: kept.
    expect(await agents.releaseIdle(30 * 60_000, Date.now())).toEqual([])
    // A turn is running: kept.
    ;(resumed as { status: string }).status = 'running'
    expect(await agents.releaseIdle(30 * 60_000, later)).toEqual([])
    ;(resumed as { status: string }).status = 'idle'
    // An active goal: kept.
    const disposeGoals = ctx.provide('goals' as never, { get: () => ({ phase: 'active' }) } as never)
    expect(await agents.releaseIdle(30 * 60_000, later)).toEqual([])
    disposeGoals()
    // A live subagent: kept.
    const child = unpublishedAgent(ctx, { ...header('idle-release-child'), parentSession: meta.id })
    live = [resumed, child]
    expect(await agents.releaseIdle(30 * 60_000, later)).toEqual([])
    live = [resumed]
    expect(dispose).not.toHaveBeenCalled()

    // The list owner republishes the entry; while disposal runs, it is a release, not a removal.
    const republished: unknown[] = []
    let releasingDuringDispose = false
    dispose.mockImplementation(() => {
      releasingDuringDispose = agents.isReleasing(meta.id)
      return Promise.resolve()
    })
    // A long interval: the sweep below is driven by hand.
    agents.startIdleRelease(60 * 60_000, {
      before: () => ({ sessionId: meta.id }) as never,
      after: (summary) => { republished.push(summary) },
    })
    expect(await agents.releaseIdle(30 * 60_000, later)).toEqual([meta.id])
    expect(dispose).toHaveBeenCalledOnce()
    expect(releasingDuringDispose).toBe(true)
    expect(agents.isReleasing(meta.id)).toBe(false)
    expect(republished).toEqual([{ sessionId: meta.id }])
    // Released once: a later sweep has nothing left to release.
    expect(await agents.releaseIdle(30 * 60_000, later)).toEqual([])
  })
})
