/**
 * Permanent Session deletion through the Session command controller: subagent descendants go first and the requested
 * Session last, side conversations stay, each removal forgets its checkpoints and is announced, and a busy, unknown or
 * undeletable Session is refused before anything is removed.
 */
import { Context } from '@hackdevcode/cordis'
import AgentRegistry from '@hackdevcode/dsh-agent'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { SessionDeleteUnsupportedError } from '@hackdevcode/dsh-session-persistence'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import TypertRegistry from '@hackdevcode/dsh-typert-registry'
import { describe, expect, it, vi } from 'vitest'
import { ApiSessionAgentController } from '../src/agent.ts'
import { deletionOrder, SessionCommandController } from '../src/commands.ts'
import { installSessionReadTestServices } from './test-remote.ts'

const id = (value: string): SessionId => brandString<SessionId>(value)

function header(value: string, parent?: { readonly id: string; readonly origin: 'subagent' | 'side' }): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION, id: id(value), createdAt: 1, cwd: '/work', isSeeded: false,
    ...parent === undefined ? {} : { parentSession: id(parent.id), origin: parent.origin },
  }
}

/** A Session store double that lists `headers` and deletes from them, refusing the ids in `refuse`. */
function store(headers: SessionHeader[], refuse: ReadonlySet<string> = new Set()) {
  const deleted: SessionId[] = []
  return {
    deleted,
    list: () => Promise.resolve(headers.map(entry => ({ header: entry, revision: `test:${entry.id}` }))),
    delete: (sessionId: SessionId) => {
      if (refuse.has(sessionId)) return Promise.reject(new SessionDeleteUnsupportedError(sessionId, 'stored elsewhere'))
      deleted.push(sessionId)
      headers.splice(headers.findIndex(entry => entry.id === sessionId), 1)
      return Promise.resolve()
    },
  }
}

async function harness(persistence: ReturnType<typeof store>) {
  const ctx = new Context()
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await installSessionReadTestServices(ctx)
  ctx.provide('sessionPersistence', persistence as never)
  const forgotten: SessionId[] = []
  ctx.provide('workspaceChanges', { forget: (sessionId: SessionId) => { forgotten.push(sessionId); return Promise.resolve(0) } } as never)
  const removed: SessionId[] = []
  ctx.on('api-session/removed', (sessionId) => { removed.push(sessionId) })
  const agents = new ApiSessionAgentController(ctx)
  const controller = new SessionCommandController(ctx, agents, '/default')
  return { ctx, agents, controller, forgotten, removed }
}

describe('deletion order', () => {
  it('lists subagent descendants deepest first and the requested Session last, leaving side conversations out', () => {
    const headers = [
      header('root'), header('child', { id: 'root', origin: 'subagent' }),
      header('grandchild', { id: 'child', origin: 'subagent' }), header('side', { id: 'root', origin: 'side' }),
      header('other'),
    ]
    expect(deletionOrder(id('root'), headers)).toEqual([id('grandchild'), id('child'), id('root')])
    expect(deletionOrder(id('other'), headers)).toEqual([id('other')])
  })
})

describe('Session deletion', () => {
  it('deletes the Session with its subagents, forgets their checkpoints and announces each removal', async () => {
    const persistence = store([
      header('root'), header('child', { id: 'root', origin: 'subagent' }), header('side', { id: 'root', origin: 'side' }),
    ])
    const { ctx, controller, forgotten, removed } = await harness(persistence)

    await expect(controller.delete({ sessionId: id('root') })).resolves.toEqual({ deleted: [id('child'), id('root')] })

    expect(persistence.deleted).toEqual([id('child'), id('root')])
    expect(forgotten).toEqual([id('child'), id('root')])
    expect(removed).toEqual([id('child'), id('root')])
    expect((await persistence.list()).map(entry => entry.header.id)).toEqual([id('side')])
    await ctx.fiber.dispose()
  })

  it('refuses an unknown Session and a Session the store cannot delete', async () => {
    const persistence = store([header('kept')], new Set(['kept']))
    const { ctx, controller, removed } = await harness(persistence)

    await expect(controller.delete({ sessionId: id('missing') })).rejects.toMatchObject({ code: 'session/not-found' })
    await expect(controller.delete({ sessionId: id('kept') })).rejects.toMatchObject({ code: 'session/delete-unsupported' })
    expect(removed).toEqual([])
    await ctx.fiber.dispose()
  })

  it('refuses a Session whose turn is running, before anything is removed', async () => {
    const persistence = store([header('busy')])
    const { ctx, controller, removed } = await harness(persistence)
    const session = await createLiveSession(ctx, { id: id('busy'), meta: { cwd: '/work' } })
    vi.spyOn(ctx.agents, 'get').mockReturnValue({ id: session.id, session, status: 'running', ctx } as Agent)

    await expect(controller.delete({ sessionId: id('busy') })).rejects.toMatchObject({ code: 'session/agent-busy' })
    expect(persistence.deleted).toEqual([])
    expect(removed).toEqual([])
    await ctx.fiber.dispose()
  })
})
