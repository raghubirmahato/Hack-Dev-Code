import { describe, expect, it, onTestFinished } from 'vitest'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import { SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader, type SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import * as Jsonl from '@hackdevcode/dsh-session-persistence-jsonl'
import * as Sqlite from '@hackdevcode/dsh-session-persistence-sqlite'
import {
  exportSessionsToJsonl,
  readSessionStore,
  sessionsRoot,
  sessionStoreFile,
  switchSessionStore,
  writeSessionStore,
} from '@hackdevcode/dsh-session-store-switch'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-store-switch-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  return home
}

/** Mount one provider over a Sessions folder for the length of `use`. */
async function withStore<T>(kind: 'jsonl' | 'sqlite', root: string, use: (ctx: Context) => Promise<T>): Promise<T> {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    if (kind === 'jsonl') await ctx.plugin(Jsonl, { root, compression: 'zstd' })
    else await ctx.plugin(Sqlite, { root, compression: 'zstd' })
    return await use(ctx)
  } finally {
    await ctx.fiber.dispose()
  }
}

interface Stored { header: SessionHeader; inherited: number; events: readonly SessionEvent[] }

/** Read every stored Session, keyed by id. */
async function readAll(ctx: Context): Promise<Map<string, Stored>> {
  const all = new Map<string, Stored>()
  for (const snapshot of await ctx.sessionPersistence.list()) {
    const handle = await ctx.sessionPersistence.open(snapshot.header.id, 'read')
    const { events } = await handle.read()
    all.set(snapshot.header.id, { header: handle.header, inherited: handle.inheritedEventCount, events })
    await handle.close()
  }
  return all
}

const endSeed = (seq: number): SessionEvent => ({ type: 'session/end-seed', seq: SessionSeq(seq), time: seq + 1, data: { inherited: true } })

describe('readSessionStore', () => {
  it('reads a missing choice as JSONL and a recorded one as written', async () => {
    const file = sessionStoreFile(await tempHome())
    expect(readSessionStore(file)).toBe('jsonl')
    await writeSessionStore('sqlite', file)
    expect(readSessionStore(file)).toBe('sqlite')
  })

  it('refuses a choice it cannot trust instead of guessing', async () => {
    const file = sessionStoreFile(await tempHome())
    await writeSessionStore('jsonl', file)
    await writeFile(file, '{ "store": "postgres" }')
    expect(() => readSessionStore(file)).toThrow(expect.objectContaining({ code: 'SESSION_STORE_INVALID' }) as Error)
    await writeFile(file, 'not json')
    expect(() => readSessionStore(file)).toThrow(/is not JSON/u)
  })
})

describe('switching stores', () => {
  it('carries every Session JSONL -> SQLite -> JSONL, keeps backups, and keeps what SQLite wrote', async () => {
    const home = await tempHome()
    const root = sessionsRoot(home)
    const fork: SessionHeader = { ...meta('forked', '/w'), isSeeded: true }
    const forkContinuation = [endSeed(6)]

    await withStore('jsonl', root, async (ctx) => {
      const plain = await ctx.sessionPersistence.create(meta('plain', '/w'))
      await plain.append(oneTurnLog())
      await plain.close()
      const seeded = await ctx.sessionPersistence.create(fork, {
        inheritedEventCount: SessionLogOffset(6),
        parentSource: { sessionId: 'plain' as SessionId, endSeq: SessionLogOffset(6), continuation: forkContinuation },
      })
      await seeded.close()
    })
    const original = await withStore('jsonl', root, readAll)
    expect([...original.keys()].sort()).toEqual(['forked', 'plain'])

    const toSqlite = await switchSessionStore('sqlite', { dshHome: home, now: new Date(0) })
    expect(toSqlite).toMatchObject({ from: 'jsonl', to: 'sqlite' })
    expect(await readdir(toSqlite.backup!)).not.toHaveLength(0)
    expect(readSessionStore(sessionStoreFile(home))).toBe('sqlite')

    await withStore('sqlite', root, async (ctx) => {
      expect(await readAll(ctx)).toEqual(original)
      const added = await ctx.sessionPersistence.create(meta('added-in-sqlite', '/w'))
      await added.append(oneTurnLog())
      await added.close()
    })

    const toJsonl = await switchSessionStore('jsonl', { dshHome: home, now: new Date(1000) })
    expect(toJsonl).toMatchObject({ from: 'sqlite', to: 'jsonl', exported: 3 })
    expect(readSessionStore(sessionStoreFile(home))).toBe('jsonl')
    expect(await readdir(toJsonl.backup!)).toContain('.segments')

    const back = await withStore('jsonl', root, readAll)
    expect(back.get('plain')).toEqual(original.get('plain'))
    expect(back.get('forked')).toEqual(original.get('forked'))
    expect(back.get('forked')?.inherited).toBe(6)
    expect(back.get('added-in-sqlite')?.events).toEqual(oneTurnLog())
  })

  it('does nothing when the home already uses the store, and switches an empty home', async () => {
    const home = await tempHome()
    expect(await switchSessionStore('jsonl', { dshHome: home })).toEqual({ from: 'jsonl', to: 'jsonl' })
    expect(await switchSessionStore('sqlite', { dshHome: home })).toEqual({ from: 'jsonl', to: 'sqlite' })
    expect(await switchSessionStore('jsonl', { dshHome: home })).toEqual({ from: 'sqlite', to: 'jsonl', exported: 0 })
  })

  it('refuses to export into a folder that already holds something', async () => {
    const home = await tempHome()
    const target = join(home, 'out')
    await mkdir(target)
    await writeFile(join(target, 'x'), '')
    await expect(exportSessionsToJsonl({ root: sessionsRoot(home), target }))
      .rejects.toMatchObject({ code: 'SESSION_STORE_TARGET_EXISTS' })
  })
})
