/**
 * One daily copy of the miner's database, so that a damaged file neither costs the learned fixes nor stops the miner.
 * @module @hackdevcode/dsh-feedback-miner/safekeeping
 */

import { existsSync } from 'node:fs'
import { copyFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { DatabaseSync } from 'node:sqlite'

const DAY_MS = 86_400_000
/** SQLite's codes for a damaged file and for one that is no database. */
const SQLITE_CORRUPT = 11, SQLITE_NOTADB = 26

const copyOf = (dbPath: string): string => `${dbPath}.copy`

/**
 * Whether a failure means that the file is damaged, and not that it is busy or forbidden.
 * @param error - what was thrown, or an error that has it as its cause.
 * @returns true for SQLite's "corrupt" and "not a database".
 */
export function isDamaged(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = 'errcode' in error ? Number(error.errcode) & 0xff : 0
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB || ('cause' in error && isDamaged(error.cause))
}

/**
 * Copy the database when the last copy is a day old. One that does not check out is not copied over a good one.
 * @param db - the open database.
 * @param dbPath - its file.
 * @param now - the current time.
 * @throws what SQLite reports when the file is damaged.
 */
export async function copyDaily(db: DatabaseSync, dbPath: string, now: number = Date.now()): Promise<void> {
  const made = await stat(copyOf(dbPath)).then(file => file.mtimeMs, () => 0)
  if (now - made < DAY_MS) return
  const checked = db.prepare('PRAGMA quick_check(1)').get()
  if (checked?.['quick_check'] !== 'ok') throw Object.assign(new Error('the database does not check out'), { errcode: SQLITE_CORRUPT })
  const draft = `${copyOf(dbPath)}.${String(process.pid)}`
  await rm(draft, { force: true })
  db.prepare('VACUUM INTO ?').run(draft)
  await rename(draft, copyOf(dbPath))
}

/** A replacement takes moments; a lock older than this was left behind by a process that ended. */
const LOCK_MS = 30_000

/** Whether a file opens and checks out. */
async function isSound(path: string): Promise<boolean> {
  if (!existsSync(path)) return false
  const { DatabaseSync } = await import('node:sqlite')
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      return db.prepare('PRAGMA quick_check(1)').get()?.['quick_check'] === 'ok'
    } finally { db.close() }
  } catch (_unreadable) {
    // One that cannot be read is not sound.
    return false
  }
}

/**
 * Set a damaged database aside and put the last copy in its place, or nothing, so that a new one is made. Of several
 * processes that find it damaged, one does this while the others wait and then find it mended.
 * @param dbPath - the database file, which this process must have closed.
 * @param now - the current time, which names the file set aside.
 * @returns what is in its place: the last copy, a new file to be made, or what another process put there.
 */
export async function replaceDamaged(dbPath: string, now: number = Date.now()): Promise<'copy' | 'new' | 'mended'> {
  const lock = `${dbPath}.lock`
  for (;;) {
    try {
      await writeFile(lock, String(process.pid), { flag: 'wx' })
      break
    } catch (error) {
      if (!existsSync(lock)) throw error
      const since = await stat(lock).then(file => file.mtimeMs, () => Date.now())
      if (Date.now() - since > LOCK_MS) await rm(lock, { force: true })
      else await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  try {
    if (await isSound(dbPath)) return 'mended'
    if (existsSync(dbPath)) await rename(dbPath, `${dbPath}.damaged-${String(now)}`)
    for (const ending of ['-wal', '-shm']) await rm(`${dbPath}${ending}`, { force: true })
    if (!await isSound(copyOf(dbPath))) return 'new'
    await copyFile(copyOf(dbPath), dbPath)
    return 'copy'
  } finally {
    await rm(lock, { force: true })
  }
}
