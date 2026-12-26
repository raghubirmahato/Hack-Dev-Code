/**
 * Copies of a learning database, so that a damaged file or a lost disk block does not cost what was learned over years.
 * @module @hackdevcode/dsh-memory-store/backup
 */

import { copyFile, mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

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
  const owed = existsSync(owedMark(dbPath))
  if (existsSync(target) && !again && !owed) return undefined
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
  if (owed) {
    await dropBackups(dbPath, target)
    return target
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

/** Says that copies which hold something forgotten are still to be removed. */
const owedMark = (dbPath: string): string => join(placeOf(dbPath).folder, `${placeOf(dbPath).stem}.forget`)

/**
 * Remove every copy, set-aside damaged file and leftover draft, because each of them may still hold something that is to
 * be gone for good. What cannot be removed now, such as a file a virus scanner reads, is removed with the next copy.
 * @param dbPath - the database file.
 * @param except - the copy made after the forgetting, which stays.
 * @returns the files that could not be removed yet.
 */
export async function dropBackups(dbPath: string, except?: string): Promise<string[]> {
  if (dbPath === ':memory:') return []
  const { folder, stem } = placeOf(dbPath)
  const here = dirname(dbPath), damaged = `${basename(dbPath)}.damaged-`
  const named = async (dir: string, fits: (name: string) => boolean): Promise<string[]> => {
    const names = await readdir(dir).catch((): string[] => [])
    return names.filter(fits).map(name => join(dir, name))
  }
  const files = [
    ...(await listBackups(dbPath)).map(({ path }) => path).filter(path => path !== except),
    ...await named(folder, name => name.startsWith(`${stem}-`) && name.endsWith('.tmp')),
    ...await named(here, name => name.startsWith(damaged)),
  ]
  const left: string[] = []
  for (const file of files) await rm(file, { force: true }).catch(() => { left.push(file) })
  if (left.length === 0) await rm(owedMark(dbPath), { force: true })
  else {
    await mkdir(folder, { recursive: true })
    await writeFile(owedMark(dbPath), '')
  }
  return left
}

/**
 * After something was removed for good: make a copy without it, and only then remove the copies that still hold it, so
 * that a memory whose file turns out to be damaged is never left without any.
 * @param db - the open database.
 * @param dbPath - its file.
 * @param keep - how many copies stay in general.
 * @returns why copies with the removed text are still there, or undefined when they are gone.
 */
export async function renewBackups(db: DatabaseSync, dbPath: string, keep: BackupKeep = KEEP): Promise<unknown> {
  if (dbPath === ':memory:') return undefined
  try {
    const made = await backUp(db, dbPath, Date.now(), true, keep)
    const left = await dropBackups(dbPath, made)
    return left.length === 0 ? undefined : new Error(`${left.join(', ')} cannot be removed yet`)
  } catch (error) {
    // Damaged, the file needs its copies to be mended first. Otherwise there was no room for a copy, and none is needed.
    if (!isDamaged(error)) await dropBackups(dbPath)
    return error
  }
}

/**
 * Note that copies hold something forgotten and could not be renewed; the next copy that succeeds removes them.
 * @param dbPath - the database file.
 */
export async function oweForgetting(dbPath: string): Promise<void> {
  await mkdir(placeOf(dbPath).folder, { recursive: true })
  await writeFile(owedMark(dbPath), '')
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

/** A repair takes seconds; a lock older than this was left behind by a process that ended. */
const REPAIR_MS = 60_000

/** How the rows of a damaged database are carried into a new file. */
export interface Rescue {
  /** Makes the tables of a new, empty database. */
  readonly prepare: (db: DatabaseSync) => void
  /** The tables whose rows are carried over, each with an integer row number. */
  readonly tables: readonly string[]
  /** Fill gaps from the newest copy; only for tables whose ids are never given out twice. */
  readonly fromCopy: boolean
  /** Ids and names of rows that were forgotten and must not come back from a copy. */
  readonly except?: ReadonlySet<string>
}

/** What a repair did. */
export type Repair =
  /** Another process repaired it meanwhile. */
  | { readonly kind: 'whole' }
  /** Nothing could be read and there is no copy: the damaged file was only set aside. */
  | { readonly kind: 'none' }
  /** The copy of a day took its place. */
  | { readonly kind: 'copy'; readonly day: number }
  /** So many rows were carried into a new file. */
  | { readonly kind: 'rescued'; readonly rows: number }

/** Read every row that can be read: forward until a bad page, then backward from the end to it. */
function* readableRows(db: DatabaseSync, table: string): Generator<Record<string, unknown>> {
  let from = Number.MIN_SAFE_INTEGER, to = Number.MAX_SAFE_INTEGER
  for (const [compare, order] of [['>', 'ASC'], ['<', 'DESC']] as const) {
    try {
      const until = order === 'ASC' ? '<' : '>'
      const next = db.prepare(`SELECT rowid AS "row number", * FROM ${table}
        WHERE rowid ${compare} ? AND rowid ${until} ? ORDER BY rowid ${order} LIMIT 1`)
      for (;;) {
        const row = order === 'ASC' ? next.get(from, to) : next.get(to, from)
        if (row === undefined) return
        const at = Number(row['row number'])
        if (order === 'ASC') from = at
        else to = at
        yield row
      }
    } catch (error) {
      // The bad page: what lies behind it is read from the other side.
      void error
    }
  }
}

/** Carry the readable rows of one database into another, without those that are there already. */
function carry(from: DatabaseSync, to: DatabaseSync, table: string, except: ReadonlySet<string> = new Set()): number {
  const columns = to.prepare(`PRAGMA table_info(${table})`).all().map(column => String(column['name']))
  let rows = 0
  const known = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  for (const row of readableRows(from, table)) {
    if (except.has(String(row['id'])) || except.has(String(row['name']))) continue
    const present = columns.filter(column => column in row)
    const key = present.join()
    let add = known.get(key)
    if (add === undefined) {
      add = to.prepare(`INSERT OR IGNORE INTO ${table} (${present.join(', ')}) VALUES (${present.map(() => '?').join(', ')})`)
      known.set(key, add)
    }
    try {
      rows += Number(add.run(...present.map(column => row[column] as SQLInputValue)).changes)
    } catch (error) {
      // A row whose values were damaged does not fit the table any more.
      void error
    }
  }
  return rows
}

/** Make a new file from what a damaged one and its newest copy still give. */
async function rescueRows(dbPath: string, draft: string, copy: BackupFile | undefined, rescue: Rescue): Promise<number> {
  const sqlite = await import('node:sqlite')
  const to = new sqlite.DatabaseSync(draft)
  try {
    to.exec('PRAGMA foreign_keys = OFF;')
    rescue.prepare(to)
    let rows = 0
    to.exec('BEGIN;')
    const places: { readonly path: string; readonly except?: ReadonlySet<string> }[] = [{ path: dbPath }]
    if (copy !== undefined && rescue.fromCopy) {
      places.push({ path: copy.path, ...rescue.except === undefined ? {} : { except: rescue.except } })
    }
    for (const { path, except } of places) {
      const from = new sqlite.DatabaseSync(path, { readOnly: true })
      try {
        for (const table of rescue.tables) rows += carry(from, to, table, except)
      } finally {
        from.close()
      }
    }
    to.exec('COMMIT;')
    return rows
  } finally {
    to.close()
  }
}

/**
 * Put a good file in the place of a damaged database, which is kept beside it. With `rescue`, every row that can still be
 * read is carried into a new file and the newest copy fills the gaps; otherwise, or when nothing can be read, the
 * newest whole copy takes its place. Two processes that find it damaged at the same moment do this one after the
 * other, and the second finds it repaired.
 * @param dbPath - the database file, which must be closed.
 * @param rescue - how to carry rows over; for a file that still opens.
 * @param now - the current time, for the name of the damaged file.
 * @returns what was done.
 */
export async function repairDatabase(dbPath: string, rescue?: Rescue, now: number = Date.now()): Promise<Repair> {
  const lock = `${dbPath}.repairing`
  const taken = async (): Promise<boolean> => open(lock, 'wx').then(async (file) => {
    await file.close()
    return true
  }, () => false)
  for (const until = Date.now() + REPAIR_MS; !await taken();) {
    const since = await stat(lock).then(({ mtimeMs }) => mtimeMs, () => Date.now())
    if (Date.now() - since > REPAIR_MS || Date.now() > until) await rm(lock, { force: true })
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const draft = `${dbPath}.${String(process.pid)}.tmp`
  try {
    if (await isWhole(dbPath)) return { kind: 'whole' }
    let copy: BackupFile | undefined
    // Copies that still hold something forgotten bring nothing back by themselves.
    for (const candidate of rescue !== undefined && existsSync(owedMark(dbPath)) ? [] : await listBackups(dbPath)) {
      if (!await isWhole(candidate.path)) continue
      copy = candidate
      break
    }
    let done: Repair = { kind: 'none' }
    if (rescue !== undefined) {
      const rows = await rescueRows(dbPath, draft, copy, rescue).catch(() => 0)
      if (rows > 0 && await isWhole(draft)) done = { kind: 'rescued', rows }
      else for (const ending of ['', '-wal', '-shm', '-journal']) await rm(`${draft}${ending}`, { force: true })
    }
    if (done.kind === 'none' && copy !== undefined) {
      await copyFile(copy.path, draft)
      done = { kind: 'copy', day: copy.day }
    }
    for (const ending of ['', '-wal', '-shm']) {
      if (existsSync(`${dbPath}${ending}`)) await rename(`${dbPath}${ending}`, `${dbPath}.damaged-${String(now)}${ending}`)
    }
    if (done.kind !== 'none') await rename(draft, dbPath)
    return done
  } finally {
    await rm(draft, { force: true })
    await rm(lock, { force: true })
  }
}

/**
 * What a repair means for the person's memory, in words for a log.
 * @param repair - what was done.
 * @param what - the thing that was damaged, such as `the memory file`.
 * @param path - its file.
 * @returns the sentence, or undefined when nothing had to be done.
 */
export function describeRepair(repair: Repair, what: string, path: string): string | undefined {
  switch (repair.kind) {
    case 'whole': return undefined
    case 'none': return `${what} was damaged and no copy exists; a new one is begun and the damaged one kept beside it (${path})`
    case 'copy': return `${what} was damaged; the copy of ${new Date(repair.day).toISOString().slice(0, 10)} is used (${path})`
    case 'rescued': return `${what} was damaged; ${String(repair.rows)} entries were carried into a new one and the damaged one is kept beside it (${path})`
  }
}
