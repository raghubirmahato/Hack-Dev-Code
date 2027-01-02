import { Context } from '@hackdevcode/cordis'
import AgentRegistry from '@hackdevcode/dsh-agent'
import { createLiveSession, registerTestAgent } from '@hackdevcode/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import type { Agent } from '@hackdevcode/dsh-agent'
import type {} from '@hackdevcode/dsh-agent-preset-registry'
import { createAssistantMessage, createUserMessage } from '@hackdevcode/dsh-llm'
import { SessionId, SessionSeq } from '@hackdevcode/dsh-session'
import type { Session, SessionEvent, SessionHeader } from '@hackdevcode/dsh-session'
import type { SessionData } from '@hackdevcode/dsh-session-data'
import SessionStore from '@hackdevcode/dsh-session-store'
import { RemoteError } from '@hackdevcode/dsh-typert-protocol'
import TypertRegistry from '@hackdevcode/dsh-typert-registry'
import type { Workspace, WorkspaceId } from '@hackdevcode/dsh-workspace'
import { describe, expect, it, vi } from 'vitest'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
  type ApiSessionCreated,
  type ApiSessionCreateRequest,
} from '../src/agent.ts'
import { SessionCommandController, undoCut } from '../src/commands.ts'
import { createServiceBackedSession, installSessionReadTestServices, testSessionPersistence } from './test-remote.ts'
import { brandString } from '@hackdevcode/dsh-brand'

async function expectFailure(operation: Promise<unknown>, code: string): Promise<void> {
  await expect(operation).rejects.toMatchObject({ code })
}

/** The Agent controller with a fixed Agent composition, and optionally a fixed creation outcome. */
function controllerAgents(
  ctx: Context,
  fixed: {
    readonly composeAgent?: ApiSessionAgentController['composeAgent']
    readonly createSession?: ApiSessionAgentController['createSession']
  } = {},
): ApiSessionAgentController {
  const agents = new ApiSessionAgentController(ctx)
  vi.spyOn(agents, 'composeAgent').mockImplementation(fixed.composeAgent ?? (() => Promise.resolve({ setup: () => {} })))
  if (fixed.createSession !== undefined) vi.spyOn(agents, 'createSession').mockImplementation(fixed.createSession)
  return agents
}

/** A creation outcome that publishes `sessionId` in `cwd` as a stand-in Agent. */
function publishedSession(ctx: Context, sessionId: SessionId) {
  return async (request: ApiSessionCreateRequest): Promise<ApiSessionCreated> => {
    const session = await createLiveSession(ctx, { id: sessionId, meta: { cwd: request.cwd } })
    return { agent: { id: session.id, session, status: 'idle', ctx } as Agent, agentPreset: undefined }
  }
}

async function baseContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.use(TypertRegistry)
  await ctx.use(SessionStore)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(AgentRegistry)
  await installSessionReadTestServices(ctx)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  return ctx
}

describe('Session creation failures', () => {
  it('creates in the default cwd without a named identity when no explicit target is supplied', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [], archivedSessionIds: [] } as never)
    const createSession = vi.fn(publishedSession(ctx, brandString<SessionId>('session-minted')))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, { createSession }), '/default-workspace')

    const created = await controller.create({})

    expect(created).toEqual({ sessionId: 'session-minted' })
    expect(createSession).toHaveBeenCalledOnce()
    const request = createSession.mock.calls[0]?.[0]
    expect(request?.cwd).toBe('/default-workspace')
    expect(Object.keys(request ?? {}).sort()).toEqual(['cwd', 'reusable'])
    await ctx.fiber.dispose()
  })

  it('maps missing Workspaces and attachment failures', async () => {
    const missing = await baseContext()
    missing.provide('workspaceRegistry', { get: () => undefined, list: () => [] } as never)
    const missingController = new SessionCommandController(
      missing,
      controllerAgents(missing),
      '/default',
    )
    await expectFailure(missingController.create({
      workspaceId: 'missing' as WorkspaceId,
    }), 'workspace/not-found')
    await missing.fiber.dispose()

    const failed = await baseContext()
    const workspace = {
      id: 'workspace-1' as WorkspaceId,
      defaultEnvironmentId: 'environment-1',
      attachSession: () => Promise.reject(new Error('read-only workspace')),
    }
    failed.provide('workspaceRegistry', {
      get: () => workspace,
      list: () => [workspace],
      environments: { mainDirectory: () => '/workspace' },
    } as never)
    const failedController = new SessionCommandController(
      failed,
      controllerAgents(failed, { createSession: publishedSession(failed, brandString<SessionId>('workspace-session')) }),
      '/default',
    )
    await expectFailure(failedController.create({
      sessionId: brandString<SessionId>('workspace-session'),
      workspaceId: workspace.id,
    }), 'session/workspace-attach-failed')
    await failed.fiber.dispose()
  })

  it('creates a Workspace Session in the main directory of the default environment and attaches it', async () => {
    const ctx = await baseContext()
    const attachSession = vi.fn<Workspace['attachSession']>(() => Promise.resolve())
    const workspace = {
      id: 'workspace-1' as WorkspaceId,
      defaultEnvironmentId: 'environment-1',
      attachSession,
    }
    const mainDirectory = vi.fn(() => '/environment/main')
    ctx.provide('workspaceRegistry', { get: () => workspace, environments: { mainDirectory } } as never)
    const createSession = vi.fn(publishedSession(ctx, brandString<SessionId>('placed-session')))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, { createSession }), '/default')

    await expect(controller.create({ workspaceId: workspace.id })).resolves.toEqual({ sessionId: 'placed-session' })

    expect(mainDirectory).toHaveBeenCalledExactlyOnceWith('environment-1')
    expect(createSession.mock.calls[0]?.[0].cwd).toBe('/environment/main')
    expect(ctx.sessions.get(brandString<SessionId>('placed-session'))?.header.cwd).toBe('/environment/main')
    expect(attachSession).toHaveBeenCalledExactlyOnceWith('placed-session')
    await ctx.fiber.dispose()
  })

  it.each([
    {
      error: new RemoteError(
        'agent-preset/invalid',
        'agent-presets: preset "broken" failed to mount: invalid composition',
        { agentPreset: 'broken', reason: 'invalid composition' },
      ),
      code: 'agent-preset/invalid',
    },
    {
      error: new ApiSessionCwdConflict(brandString<SessionId>('cwd-less'), '/requested', undefined),
      code: 'session/conflict',
    },
    {
      error: new ApiSessionCwdConflict(brandString<SessionId>('wrong-cwd'), '/requested', '/stored'),
      code: 'session/conflict',
    },
    {
      error: new Error('factory unavailable'),
      code: 'gateway/internal',
    },
  ])('maps $code creation failures', async ({ error, code }) => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [] } as never)
    const controller = new SessionCommandController(
      ctx,
      controllerAgents(ctx, { createSession: () => Promise.reject(error) }),
      '/default',
    )

    await expectFailure(controller.create({
      sessionId: brandString<SessionId>('failed-create'), cwd: '/requested',
    }), code)
    await ctx.fiber.dispose()
  })

  it('rejects contradictory create targets', async () => {
    const ctx = await baseContext()
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expectFailure(controller.create({
      workspaceId: 'workspace-1' as WorkspaceId,
      cwd: '/workspace',
    }), 'gateway/bad-request')
    await ctx.fiber.dispose()
  })

})

async function completedSession(
  ctx: Context,
  id: string,
  cwd?: string,
  lineage: { parentSession?: SessionId; origin?: 'subagent' } = {},
): Promise<Session> {
  const session = await createServiceBackedSession(ctx, brandString<SessionId>(id), {
    ...(cwd === undefined ? {} : { cwd }), ...lineage,
  })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'work' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return session
}

function captureForks(ctx: Context): SessionHeader[] {
  const headers: SessionHeader[] = []
  ctx.agents.setFactory({
    async start(ownerCtx, request) {
      if (request.kind !== 'data') throw new Error('expected a forked Session')
      const { data } = request
      const { header } = data
      headers.push(header)
      await data.close()
      const agent = { id: header.id, status: 'idle', ctx: ownerCtx } as Agent
      return { agent, dispose: () => Promise.resolve() }
    },
  })
  return headers
}

describe('Session fork failures', () => {
  it('maps missing cold sources with and without persistence', async () => {
    const withoutPersistence = await baseContext()
    withoutPersistence.provide('workspaceRegistry', { list: () => [] } as never)
    const unavailableController = new SessionCommandController(
      withoutPersistence, controllerAgents(withoutPersistence), '/default',
    )
    await expectFailure(unavailableController.fork({
      sessionId: brandString<SessionId>('missing'),
    }), 'session/not-found')
    await withoutPersistence.fiber.dispose()

    const missing = await baseContext()
    missing.provide('workspaceRegistry', { list: () => [] } as never)
    missing.provide('sessionPersistence', testSessionPersistence(missing, {
      list: () => Promise.resolve([]),
      inspect: vi.fn(),
    }) as never)
    const missingController = new SessionCommandController(missing, controllerAgents(missing), '/default')
    await expectFailure(missingController.fork({
      sessionId: brandString<SessionId>('missing'),
    }), 'session/not-found')
    await missing.fiber.dispose()
  })

  it('maps an observation failure to an internal fork error', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockRejectedValue(new Error('storage offline'))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expectFailure(controller.fork({ sessionId: brandString<SessionId>('unreadable') }), 'gateway/internal')
    await ctx.fiber.dispose()
  })

  it('rejects a Session with no completed turn', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = await createLiveSession(ctx, { id: brandString<SessionId>('empty-source') })
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expectFailure(controller.fork({ sessionId: source.id }), 'session/fork-unavailable')
    await expect(controller.fork({ sessionId: source.id, atSeq: 0 })).rejects.toMatchObject({
      code: 'session/fork-unavailable',
      message: 'event 0 does not exist in session "empty-source" (last seq: none)',
    })
    await ctx.fiber.dispose()
  })

  it('maps lineage lookup and Agent creation failures', async () => {
    const lineage = await baseContext()
    lineage.provide('workspaceRegistry', { list: () => [] } as never)
    vi.spyOn(lineage.sessionQuery, 'traceSession')
      .mockRejectedValue(new Error('lineage unavailable'))
    const child = await completedSession(lineage, 'subagent-source', '/workspace', {
      parentSession: brandString<SessionId>('parent'),
      origin: 'subagent',
    })
    const lineageController = new SessionCommandController(lineage, controllerAgents(lineage), '/default')
    await expectFailure(lineageController.fork({ sessionId: child.id }), 'gateway/internal')
    await lineage.fiber.dispose()

    const creation = await baseContext()
    creation.provide('workspaceRegistry', { list: () => [] } as never)
    const source = await completedSession(creation, 'creation-source', '/workspace')
    const stored = vi.spyOn(creation.sessionData, 'create')
    vi.spyOn(creation.agents, 'createFromData').mockImplementation(async (data) => {
      await data.close()
      throw new Error('factory failed')
    })
    const creationController = new SessionCommandController(creation, controllerAgents(creation), '/default')
    await expect(creationController.fork({ sessionId: source.id })).rejects.toMatchObject({
      code: 'gateway/internal', message: 'failed to fork session "creation-source": Error: factory failed',
    })
    expect(stored).toHaveBeenCalledOnce()
    await creation.fiber.dispose()
  })

  it('cancels a pending fork on controller disposal before handing data to the Agent registry', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = await completedSession(ctx, 'fork-source')
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      create: async () => {
        entered.resolve(undefined)
        await release.promise
        throw new Error('storage cancelled')
      },
    }) as never)
    const create = vi.spyOn(ctx.agents, 'createFromData')
    let ownerCtx = ctx
    const owner = ctx.use(Object.assign((inner: Context) => { ownerCtx = inner }, {
      inject: ['agents', 'sessionQuery', 'workspaceRegistry'],
    }))
    await owner
    const controller = new SessionCommandController(ownerCtx, controllerAgents(ctx), '/default')
    const starting = controller.fork({ sessionId: source.id })
    try {
      await Promise.race([entered.promise, starting])
      const rejected = expectFailure(starting, 'gateway/internal')
      await owner.dispose()
      await rejected
      expect(create).not.toHaveBeenCalled()
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([starting])
      await ctx.fiber.dispose()
    }
  })

  it('omits absent cwd and preset metadata before reporting Workspace attachment failure', async () => {
    const ctx = await baseContext()
    const source = await completedSession(ctx, 'workspace-source')
    const workspace = {
      id: 'workspace-1' as WorkspaceId,
      sessionIds: [source.id],
      attachSession: () => Promise.reject(new Error('workspace write failed')),
    } as unknown as Workspace
    ctx.provide('workspaceRegistry', { list: () => [workspace] } as never)
    const headers = captureForks(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expectFailure(controller.fork({ sessionId: source.id }), 'session/workspace-attach-failed')
    expect(headers).toHaveLength(1)
    expect(headers[0]).not.toHaveProperty('cwd')
    expect(headers[0]).not.toHaveProperty('agentPreset')
    await ctx.fiber.dispose()
  })

  it('reports a preset the source records but the roster no longer declares with its own code, before storing a child', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = await completedSession(ctx, 'stale-preset-source', '/workspace')
    const refusal = new RemoteError('agent-preset/not-found', 'Unknown agent preset: retired', {
      agentPreset: 'retired', available: ['standard'],
    })
    // The child is stored by the persistence-less `sessionData` service here, so its creation is the observable.
    const stored = vi.spyOn(ctx.sessionData, 'create')
    const create = vi.spyOn(ctx.agents, 'createFromData')
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, {
      composeAgent: () => Promise.reject(refusal),
    }), '/default')

    await expect(controller.fork({ sessionId: source.id })).rejects.toBe(refusal)
    expect(stored).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('carries the composed Agent preset into the child metadata', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = await completedSession(ctx, 'preset-source', '/workspace')
    const headers = captureForks(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, {
      composeAgent: () => Promise.resolve({ agentPreset: 'minimal', setup: () => {} }),
    }), '/default')

    const forked = await controller.fork({ sessionId: source.id })
    expect(forked.sessionId).toMatch(/^session-/)
    expect(headers).toMatchObject([{ id: forked.sessionId, agentPreset: 'minimal' }])
    await ctx.fiber.dispose()
  })
})

describe('Session undo', () => {
  /** Two turns, each opened by the person's prompt; the second also has an assistant reply. */
  async function twoTurnSession(ctx: Context, id: string) {
    const session = await completedSession(ctx, id, '/workspace')
    const prompt = createUserMessage({ content: [{ type: 'text', text: 'second prompt' }], source: { kind: 'user' } })
    // The prompt is queued before its turn starts, as the Agent records it.
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [prompt] })
    session.append('turn/start', { turn: 2 })
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    session.append('user/message', prompt, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    return session
  }

  it('cuts before the turn the newest prompt opened, puts its files back, and returns the prompt', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = await twoTurnSession(ctx, 'undo-source')
    const restore = vi.fn((_sessionId: SessionId, _cwd: string, _afterTurn: number, _signal: AbortSignal) =>
      Promise.resolve({ restored: ['a.txt', 'b.txt'], removed: ['new.txt'] }))
    const inherit = vi.fn(() => Promise.resolve())
    ctx.provide('workspaceChanges', { restore, inherit } as never)
    let createdSession: Awaited<ReturnType<typeof createLiveSession>> | undefined
    const create = vi.spyOn(ctx.agents, 'createFromData').mockImplementation(
      async (data: SessionData) => {
        const events = data.snapshotEvents()
        await data.close()
        createdSession = await createLiveSession(ctx, { id: data.header.id, seed: events, meta: { cwd: '/workspace', isSeeded: true }, inheritedEventCount: data.inheritedEventCount })
        return {
          agent: { id: createdSession.id, session: createdSession, status: 'idle', ctx } as Agent,
          dispose: () => Promise.resolve(),
        }
      },
    )
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    const forked = await controller.fork({ sessionId: source.id, undoLastPrompt: true })
    expect(forked.undone).toEqual({ prompt: 'second prompt', restored: 2, removed: 1 })
    expect(restore.mock.calls[0]?.slice(0, 3)).toEqual([source.id, '/workspace', 1])
    expect(inherit).toHaveBeenCalledWith(source.id, forked.sessionId, '/workspace', 1)
    // The child keeps turn 1 and the queueing of the prompt, and nothing of turn 2.
    const turnOneEnd = source.snapshotEvents().find(event => event.type === 'turn/end')!
    expect(create.mock.calls[0]?.[0].inheritedEventCount).toBe(turnOneEnd.seq + 2)
    // The kept history ends with the prompt queued; the child cancels it so it does not wait to run again.
    expect(createdSession?.snapshotEvents().at(-1)).toMatchObject({
      type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' },
    })
    await ctx.fiber.dispose()
  })

  it('undoes the only prompt into a blank Session and keeps files on a Host without change records', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = await completedSession(ctx, 'undo-only', '/workspace')
    const createSession = vi.fn(publishedSession(ctx, SessionId('undo-blank')))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, { createSession }), '/default')

    const forked = await controller.fork({ sessionId: source.id, undoLastPrompt: true })
    expect(forked).toEqual({ sessionId: 'undo-blank', undone: { prompt: 'work', restored: 0, removed: 0 } })
    expect(createSession.mock.calls[0]?.[0].cwd).toBe('/workspace')
    await ctx.fiber.dispose()
  })

  /** Publish each created child as a registered idle Agent whose disposal is observed. */
  function publishChildren(ctx: Context) {
    const dispose = vi.fn(() => Promise.resolve())
    vi.spyOn(ctx.agents, 'createFromData').mockImplementation(async (data: SessionData) => {
      const events = data.snapshotEvents()
      await data.close()
      const session = await createLiveSession(ctx, {
        id: data.header.id, seed: events, meta: { cwd: '/workspace', isSeeded: true }, inheritedEventCount: data.inheritedEventCount,
      })
      const agent = { id: session.id, session, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, ctx } as unknown as Agent
      await registerTestAgent(ctx, agent)
      return { agent, dispose }
    })
    return dispose
  }

  it.each(['branch', 'undo'] as const)('lets the Session made by a %s be released when idle and deleted', async (kind) => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = await twoTurnSession(ctx, `owned-${kind}`)
    const dispose = publishChildren(ctx)
    const agents = controllerAgents(ctx)
    const controller = new SessionCommandController(ctx, agents, '/default')
    const turnOneEnd = source.snapshotEvents().find(event => event.type === 'turn/end')!
    const fork = () => controller.fork({
      sessionId: source.id, ...kind === 'undo' ? { undoLastPrompt: true } : { atSeq: turnOneEnd.seq },
    })

    const idle = await fork()
    expect(await agents.releaseIdle(30 * 60_000, Date.now() + 31 * 60_000)).toEqual([idle.sessionId])
    expect(dispose).toHaveBeenCalledOnce()

    const child = await fork()
    await agents.release([child.sessionId])
    expect(dispose).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('moves the reminders to the new Session, naming when the undone turn ran', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const retargetSession = vi.fn(() => Promise.resolve(1))
    ctx.provide('schedule' as never, { retargetSession } as never)
    publishChildren(ctx)
    const createSession = vi.fn(publishedSession(ctx, SessionId('undo-reminder-blank')))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, { createSession }), '/default')
    const undoneTurn = (session: Session) => [{
      startedAt: session.snapshotEvents().findLast(event => event.type === 'turn/start')!.time,
      endedAt: session.snapshotEvents().findLast(event => event.type === 'turn/end')!.time,
    }]

    const second = await twoTurnSession(ctx, 'undo-reminder')
    const forked = await controller.fork({ sessionId: second.id, undoLastPrompt: true })
    expect(retargetSession).toHaveBeenLastCalledWith(second.id, forked.sessionId, undoneTurn(second))

    const only = await completedSession(ctx, 'undo-reminder-only', '/workspace')
    await controller.fork({ sessionId: only.id, undoLastPrompt: true })
    expect(retargetSession).toHaveBeenLastCalledWith(only.id, 'undo-reminder-blank', undoneTurn(only))

    // A branch leaves the source in use, so its reminders stay there.
    await controller.fork({ sessionId: second.id })
    expect(retargetSession).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('names each undone turn on its own, and ends an open one at its last event unless the source still works', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const retargetSession = vi.fn(() => Promise.resolve(0))
    ctx.provide('schedule' as never, { retargetSession } as never)
    publishChildren(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(1_000)
      const source = await twoTurnSession(ctx, 'undo-periods')
      // A reminder delivered later opened a turn of its own, and the next one never ended.
      vi.setSystemTime(5_000)
      source.append('turn/start', { turn: 3 })
      vi.setSystemTime(6_000)
      source.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
      vi.setSystemTime(8_000)
      source.append('turn/start', { turn: 4 })
      vi.setSystemTime(9_000)

      const ended = [{ startedAt: 1_000, endedAt: 1_000 }, { startedAt: 5_000, endedAt: 6_000 }]
      await controller.fork({ sessionId: source.id, undoLastPrompt: true })
      expect(retargetSession).toHaveBeenLastCalledWith(source.id, expect.any(String), [...ended, { startedAt: 8_000, endedAt: 8_000 }])

      const get = ctx.agents.get.bind(ctx.agents)
      vi.spyOn(ctx.agents, 'get').mockImplementation(id => id === source.id ? { status: 'running' } as Agent : get(id))
      await controller.fork({ sessionId: source.id, undoLastPrompt: true })
      expect(retargetSession).toHaveBeenLastCalledWith(source.id, expect.any(String), [...ended, { startedAt: 8_000 }])
    } finally {
      vi.useRealTimers()
    }
    await ctx.fiber.dispose()
  })

  it('fails the undo when a reminder cannot be moved, so the source is not archived with it', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    ctx.provide('schedule' as never, { retargetSession: () => Promise.reject(new Error('disk full')) } as never)
    publishChildren(ctx)
    const source = await twoTurnSession(ctx, 'undo-reminder-failed')
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')
    await expect(controller.fork({ sessionId: source.id, undoLastPrompt: true })).rejects.toMatchObject({
      code: 'session/undo-failed', message: expect.stringContaining('disk full') as string,
    })
    await ctx.fiber.dispose()
  })

  it('refuses a Session without a prompt, and fails rather than undoing without the files', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const empty = await createLiveSession(ctx, { id: SessionId('undo-empty'), meta: { cwd: '/workspace' } })
    empty.append('turn/start', { turn: 1 })
    empty.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')
    await expectFailure(controller.fork({ sessionId: empty.id, undoLastPrompt: true }), 'session/fork-unavailable')
    const source = await twoTurnSession(ctx, 'undo-refused')
    ctx.provide('workspaceChanges', { restore: () => Promise.reject(new Error('not a repository')) } as never)
    await expectFailure(controller.fork({ sessionId: source.id, undoLastPrompt: true }), 'session/undo-failed')
    await ctx.fiber.dispose()
  })

  it('cuts a prompt sent into a running turn on its own, keeping that turn', () => {
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
      { type: 'user/message', seq: SessionSeq(1), time: 1, surfaceOp: 'append', data: createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }) },
      { type: 'assistant/message', seq: SessionSeq(2), time: 2, surfaceOp: 'append', data: {
        turn: 1, step: 1, stream: [],
        message: createAssistantMessage({ content: [{ type: 'text', text: 'reply' }], source: { provider: 'test', model: 'test' } }),
      } },
      { type: 'user/message', seq: SessionSeq(3), time: 3, surfaceOp: 'append', data: createUserMessage({ content: [{ type: 'text', text: 'also this' }], source: { kind: 'user' } }) },
    ]
    expect(undoCut(events)).toEqual({ boundary: 2, afterTurn: 1, prompt: 'also this' })
    expect(undoCut(events.slice(0, 2))).toEqual({ boundary: -1, afterTurn: 0, prompt: 'first' })
    expect(undoCut(events.slice(0, 1))).toBeUndefined()
  })
})
