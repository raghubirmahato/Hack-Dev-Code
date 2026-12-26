/**
 * Copies of a learning database, so that a damaged file or a lost disk block does not cost what was learned over years.
 * @module @hackdevcode/dsh-memory-store/backup
 */

import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

/** Copies kept: so many of the newest ones, and beyond them the newest of each of so many earlier weeks. */
export interface BackupKeep {
  readonly daily: number
  readonly weekly: number
}
const KEEP: BackupKeep = { daily: 3, weekly: 4 }
const WEEK_MS = 7 * 86_400_000

/** One copy. */
export interface BackupFile {
  readonly path: string
  /** Midnight UTC of the day it was made. */
  readonly day: number
}

/** Folder and name pattern of a database's copies. */
function placeOf(dbPath: string): { folder: string; stem: string; ending: string } {
  const ending = extname(dbPath)
  return { folder: join(dirname(dbPath), 'backups'), stem: basename(dbPath, ending), ending }
}

/**
 * The copies of a database.
 * @param dbPath - the database file.
 * @returns the copies, the newest first.
 */
export async function listBackups(dbPath: string): Promise<BackupFile[]> {
  const { folder, stem, ending } = placeOf(dbPath)
  let names: string[]
  try {
    names = await readdir(folder)
  } catch (_noFolder) {
    // No copy was made yet.
    return []
  }
  return names.flatMap((name) => {
    if (!name.startsWith(`${stem}-`) || !name.endsWith(ending)) return []
    const day = Date.parse(`${name.slice(stem.length + 1, name.length - ending.length)}T00:00:00Z`)
    return Number.isNaN(day) ? [] : [{ path: join(folder, name), day }]
  }).sort((a, b) => b.day - a.day)
}

/** Whether SQLite finds a database file whole. */
async function isWhole(path: string): Promise<boolean> {
  const sqlite = await import('node:sqlite')
  let db: DatabaseSync | undefined
  try {
    db = new sqlite.DatabaseSync(path, { readOnly: true })
    return db.prepare('PRAGMA quick_check(1)').get()?.['quick_check'] === 'ok'
  } catch (_unreadable) {
    // A file that cannot be opened or read as a database is not whole.
    return false
  } finally {
    db?.close()
  }
}

/**
 * Make today's copy, when there is none yet, and drop the ones that are no longer needed.
 * @param db - the open database.
 * @param dbPath - its file.
 * @param now - the current time.
 * @param again - replace today's copy, for example after something was removed for good.
 * @param keep - how many copies stay.
 * @returns the copy's path, or undefined when nothing had to be made.
 */
export async function backUp(
  db: DatabaseSync, dbPath: string, now: number = Date.now(), again: boolean = false, keep: BackupKeep = KEEP,
): Promise<string | undefined> {
  if (dbPath === ':memory:') return undefined
  const { folder, stem, ending } = placeOf(dbPath)
  const target = join(folder, `${stem}-${new Date(now).toISOString().slice(0, 10)}${ending}`)
  if (existsSync(target) && !again) return undefined
  await mkdir(folder, { recursive: true })
  const draft = `${target}.${String(process.pid)}.tmp`
  await rm(draft, { force: true })
  try {
    db.prepare('VACUUM INTO ?').run(draft)
    // A copy of a damaged database must not push out a good one.
    if (!await isWhole(draft)) throw new Error('the copy is not a whole database')
    await rename(draft, target)
  } finally {
    await rm(draft, { force: true })
  }
  const weeks = new Set<number>()
  const spare = (await listBackups(dbPath)).slice(keep.daily).filter(({ day }) => {
    const week = Math.floor(day / WEEK_MS)
    if (weeks.has(week) || weeks.size >= keep.weekly) return true
    weeks.add(week)
    return false
  })
  for (const { path } of spare) await rm(path, { force: true })
  return target
}

/**
 * Remove every copy, because each of them still holds something that is to be gone for good.
 * @param dbPath - the database file.
 */
export async function dropBackups(dbPath: string): Promise<void> {
  if (dbPath === ':memory:') return
  for (const { path } of await listBackups(dbPath)) await rm(path, { force: true })
}

/**
 * Whether opening or reading a database failed because its file is damaged, and not because it is busy or forbidden.
 * @param error - what was thrown.
 * @returns true for SQLite's "corrupt" and "not a database".
 */
export function isDamaged(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'errcode' in error ? Number(error.errcode) & 0xff : 0
  return code === 11 || code === 26
}

/**
 * Put the newest whole copy in the place of a damaged database, which is kept beside it.
 * @param dbPath - the database file, which must be closed.
 * @param now - the current time, for the name of the damaged file.
 * @returns the copy that was used, or undefined when there is none; the damaged file is set aside either way.
 */
export async function restoreBackup(dbPath: string, now: number = Date.now()): Promise<BackupFile | undefined> {
  const { copyFile } = await import('node:fs/promises')
  for (const ending of ['', '-wal', '-shm']) {
    if (existsSync(`${dbPath}${ending}`)) await rename(`${dbPath}${ending}`, `${dbPath}.damaged-${String(now)}${ending}`)
  }
  for (const copy of await listBackups(dbPath)) {
    if (!await isWhole(copy.path)) continue
    await copyFile(copy.path, dbPath)
    return copy
  }
  return undefined
}
