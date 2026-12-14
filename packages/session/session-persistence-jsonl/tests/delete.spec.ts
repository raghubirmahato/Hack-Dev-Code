/**
 * Permanent deletion of one stored Session: the Session directory and every log generation go, other Sessions stay,
 * and a Session another handle writes to (or one created but not yet written) is refused with its log intact.
 */

import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import { SESSION_FORMAT_VERSION, SessionSeq, type SessionHeader, type SessionId } from '@hackdevcode/dsh-session'
import {
  SessionAlreadyOwnedError,
  SessionPersistenceNotFoundError,
  type SessionPersistence,
} from '@hackdevcode/dsh-session-persistence'
import * as JsonlSessionPersistence from '../src/index.ts'
import { sessionDir } from '../src/format.ts'

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const id = (value: string): SessionId => brandString<SessionId>(value)

function meta(value: string): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: id(value), createdAt: 1_000, cwd: '/work', isSeeded: false }
}

const EVENTS = [
  { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
  { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
] as const

async function mount(): Promise<{ root: string; store: SessionPersistence }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-jsonl-delete-'))
  dirs.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  return { root, store: ctx.sessionPersistence }
}

async function stored(store: SessionPersistence, value: string): Promise<void> {
  const handle = await store.create(meta(value))
  await handle.append([...EVENTS])
  await handle.close()
}

describe('deleting a stored Session', () => {
  it('removes its directory and log, and leaves other Sessions alone', async () => {
    const { root, store } = await mount()
    await stored(store, 'gone')
    await stored(store, 'kept')
    expect(existsSync(sessionDir(root, '/work', id('gone')))).toBe(true)

    await store.delete(id('gone'))

    expect(await store.stat(id('gone'))).toBeUndefined()
    expect(existsSync(sessionDir(root, '/work', id('gone')))).toBe(false)
    expect((await store.list()).map(snapshot => snapshot.header.id)).toEqual([id('kept')])
    await expect(store.open(id('gone'), 'read')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
  })

  it('refuses a Session another handle writes to, and keeps its log', async () => {
    const { store } = await mount()
    const writer = await store.create(meta('busy'))
    await writer.append([...EVENTS])

    await expect(store.delete(id('busy'))).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    expect(await store.stat(id('busy'))).toBeDefined()

    await writer.close()
    await store.delete(id('busy'))
    expect(await store.stat(id('busy'))).toBeUndefined()
  })

  it('refuses a Session created but not yet written, and reports an unknown one', async () => {
    const { store } = await mount()
    const pending = await store.create(meta('pending'))

    await expect(store.delete(id('pending'))).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await pending.close()
    await expect(store.delete(id('never-stored'))).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
  })

  it('stops before removing anything when cancelled', async () => {
    const { store } = await mount()
    await stored(store, 'cancelled')
    const controller = new AbortController()
    controller.abort()

    await expect(store.delete(id('cancelled'), { signal: controller.signal })).rejects.toThrow()
    expect(await store.stat(id('cancelled'))).toBeDefined()
  })
})
