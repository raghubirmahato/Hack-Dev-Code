import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as WorkspaceChanges from '../src/index.ts'
import { cleanCheckpoints, existingSessions } from '../src/cleanup.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()
const homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

function home(): { root: string; sessions: string } {
  const dir = mkdtempSync(join(tmpdir(), 'checkpoint-cleanup-'))
  homes.push(dir)
  const sessions = join(dir, 'sessions')
  mkdirSync(sessions, { recursive: true })
  return { root: join(dir, 'checkpoints'), sessions }
}

/** A Session log folder, which is how a Session is known to exist. */
function session(sessions: string, id: string): void {
  mkdirSync(join(sessions, '--project--', id), { recursive: true })
}

/** A Session's checkpoint index in one working-directory store, `days` old, naming kept file copies. */
function index(root: string, store: string, id: string, days: number, copies: readonly string[] = []): string {
  const directory = join(root, store)
  mkdirSync(join(directory, 'sessions'), { recursive: true })
  mkdirSync(join(directory, 'files'), { recursive: true })
  for (const copy of copies) writeFileSync(join(directory, 'files', copy), Buffer.alloc(100))
  const record = { seq: 1, turn: 1, kind: 'files', files: copies.map(copy => ({ path: `${copy}.txt`, before: copy })) }
  const path = join(directory, 'sessions', `${id}.jsonl`)
  writeFileSync(path, `${JSON.stringify(record)}\n`)
  const time = (NOW - days * DAY) / 1000
  utimesSync(path, time, time)
  return path
}

describe('checkpoint cleanup', () => {
  it('knows a Session exists by its log folder', async () => {
    const { sessions } = home()
    session(sessions, 'alive')
    expect(await existingSessions(sessions)).toEqual(new Set(['alive']))
  })

  it('refuses a sessions directory that holds the SQLite store', async () => {
    const { sessions } = home()
    session(sessions, 'alive')
    mkdirSync(join(sessions, '.segments'))
    await expect(existingSessions(sessions)).rejects.toThrow(/stored in SQLite/u)
  })

  it('deletes only old indexes of Sessions that no longer exist, with the copies only they named', async () => {
    const { root, sessions } = home()
    session(sessions, 'alive')
    const alive = index(root, 'shared', 'alive', 400, ['kept-copy'])
    const gone = index(root, 'shared', 'gone', 40, ['gone-copy'])
    const young = index(root, 'shared', 'young-orphan', 0.5)
    const lonely = index(root, 'lonely', 'deleted-session', 40, ['only-copy'])
    mkdirSync(join(root, 'lonely', 'objects', 'ab'), { recursive: true })
    writeFileSync(join(root, 'lonely', 'objects', 'ab', 'snapshot'), 'git object')

    const result = await cleanCheckpoints({ root, sessionsDir: sessions, maxAgeDays: 30, maxTotalBytes: 0, now: NOW })
    expect(result).toMatchObject({ deletedIndexes: 2, deletedStores: 1 })
    expect(result.freedBytes).toBeGreaterThan(200)
    expect([alive, young].map(existsSync)).toEqual([true, true])
    expect(existsSync(gone)).toBe(false)
    expect(existsSync(join(root, 'shared', 'files', 'kept-copy'))).toBe(true)
    expect(existsSync(join(root, 'shared', 'files', 'gone-copy'))).toBe(false)
    // A store with no index left goes whole, git snapshot objects included.
    expect(existsSync(join(root, 'lonely'))).toBe(false)
    expect(existsSync(lonely)).toBe(false)
  })

  it('deletes the oldest orphans until the store fits, and never an existing Session', async () => {
    const { root, sessions } = home()
    session(sessions, 'alive')
    const alive = index(root, 'a', 'alive', 300, ['a1', 'a2', 'a3'])
    const oldest = index(root, 'b', 'old-orphan', 20, ['b1'])
    const newer = index(root, 'c', 'new-orphan', 5, ['c1'])
    const result = await cleanCheckpoints({ root, sessionsDir: sessions, maxAgeDays: 0, maxTotalBytes: 700, now: NOW })
    expect(result.deletedIndexes).toBe(1)
    expect([alive, oldest, newer].map(existsSync)).toEqual([true, false, true])
    const tight = await cleanCheckpoints({ root, sessionsDir: sessions, maxAgeDays: 0, maxTotalBytes: 1, now: NOW })
    expect(tight.deletedIndexes).toBe(1)
    expect(existsSync(alive)).toBe(true)
  })

  it('deletes nothing when the sessions directory cannot be read', async () => {
    const { root, sessions } = home()
    const orphan = index(root, 'a', 'orphan', 400)
    await expect(cleanCheckpoints({ root, sessionsDir: join(sessions, 'missing'), maxAgeDays: 1, maxTotalBytes: 0, now: NOW })).rejects.toThrow()
    expect(existsSync(orphan)).toBe(true)
  })

  it('is off by default', () => {
    expect(WorkspaceChanges.Config({} as WorkspaceChanges.Config)).toMatchObject({ cleanupMaxAgeDays: 0, cleanupMaxTotalMiB: 0, cleanupIntervalHours: 24, sessionsDir: '' })
  })
})
