/**
 * Choose where every Hack Dev Code process on one home keeps its Sessions, the JSONL files or the SQLite database,
 * and move between the two. The choice is one small file under the home's `config` category that each bundle reads
 * at boot, so two processes sharing a home never write the same Sessions folder in different formats. Switching to
 * SQLite copies the Sessions folder to a backup first (the SQLite provider imports the JSONL histories on first
 * open and leaves them in place); switching back exports every stored Session to fresh JSONL, moves the SQLite
 * folder to a backup, and puts the export in its place.
 *
 * The SQLite and JSONL providers load only when a copy runs, so reading the choice at boot stays cheap.
 * @module @hackdevcode/dsh-session-store-switch
 */

import { readFileSync } from 'node:fs'
import { cp, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import { HarnessError } from '@hackdevcode/dsh-error'
import { dshPath, resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type { SessionId } from '@hackdevcode/dsh-session'
import type { SessionPersistence } from '@hackdevcode/dsh-session-persistence'

/** The two Session stores a home can use. */
export const SESSION_STORES = ['jsonl', 'sqlite'] as const

/** Which provider keeps a home's Sessions. */
export type SessionStoreKind = typeof SESSION_STORES[number]

/** A store choice that cannot be read, or a switch or export that could not finish. */
export class SessionStoreError extends HarnessError {}

/** Codes {@link SessionStoreError} carries. */
export type SessionStoreErrorCode = 'SESSION_STORE_INVALID' | 'SESSION_STORE_COPY_FAILED' | 'SESSION_STORE_TARGET_EXISTS'

function storeError(message: string, code: SessionStoreErrorCode, options?: ErrorOptions): SessionStoreError {
  return new SessionStoreError(message, code, options)
}

/**
 * The file that records a home's store choice.
 * @param dshHome - explicit home; omission resolves the running home.
 * @returns its absolute path.
 */
export function sessionStoreFile(dshHome?: string): string {
  return dshPath({ category: 'config', dshHome }, 'session-store-switch', 'store.json')
}

/**
 * The folder a home's Sessions live in, whichever store it uses.
 * @param dshHome - explicit home; omission resolves the running home.
 * @returns its absolute path.
 */
export function sessionsRoot(dshHome?: string): string {
  return join(resolveDshHome(dshHome), 'sessions')
}

function isStoreKind(value: unknown): value is SessionStoreKind {
  return (SESSION_STORES as readonly unknown[]).includes(value)
}

/**
 * Read a home's store choice. A missing file means JSONL, the shipped default. Anything else that is not a valid
 * choice throws rather than falling back, because a process that guessed wrong would write a second format.
 * @param file - the choice file; defaults to the running home's.
 * @returns the chosen store.
 * @throws {@link SessionStoreError} `SESSION_STORE_INVALID` for an unreadable or unknown choice.
 */
export function readSessionStore(file: string = sessionStoreFile()): SessionStoreKind {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    // No choice recorded yet: the home keeps the default JSONL store.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'jsonl'
    throw storeError(`session store choice ${file} cannot be read: ${(error as Error).message}`, 'SESSION_STORE_INVALID', { cause: error })
  }
  let store: unknown
  try {
    store = (JSON.parse(text) as { store?: unknown } | null)?.store
  } catch (error) {
    throw storeError(`session store choice ${file} is not JSON; fix or delete it`, 'SESSION_STORE_INVALID', { cause: error })
  }
  if (!isStoreKind(store)) {
    throw storeError(`session store choice ${file} names ${JSON.stringify(store)}; use "jsonl" or "sqlite"`, 'SESSION_STORE_INVALID')
  }
  return store
}

/**
 * Record a home's store choice, replacing the file in one rename.
 * @param store - the store to record.
 * @param file - the choice file; defaults to the running home's.
 */
export async function writeSessionStore(store: SessionStoreKind, file: string = sessionStoreFile()): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify({ store })}\n`)
  await rename(temporary, file)
}

/** One Session a copy could not carry over. */
export interface SessionCopyFailure {
  /** The Session. */
  readonly sessionId: SessionId
  /** Why. */
  readonly error: unknown
}

/** What a copy carried over. */
export interface SessionCopyReport {
  /** How many Sessions were copied. */
  readonly copied: number
  /** The Sessions that were not; empty when the copy is complete. */
  readonly failures: readonly SessionCopyFailure[]
}

/**
 * Copy every stored Session from one provider to another, header, inherited-prefix length and all events, keeping
 * each Session's id. The target must copy fork history rather than share it (JSONL does). A Session that fails is
 * reported and the rest are still copied.
 * @param from - the provider to read.
 * @param to - the provider to write; it must hold none of the Sessions yet.
 * @param signal - cancellation, checked between Sessions.
 * @returns how many were copied and which failed.
 */
export async function copySessions(from: SessionPersistence, to: SessionPersistence, signal?: AbortSignal): Promise<SessionCopyReport> {
  const failures: SessionCopyFailure[] = []
  let copied = 0
  for (const snapshot of await from.list({ ...signal === undefined ? {} : { signal } })) {
    signal?.throwIfAborted()
    try {
      await copyOne(from, to, snapshot.header.id, signal)
      copied++
    } catch (error) {
      if (signal?.aborted === true) throw error
      failures.push({ sessionId: snapshot.header.id, error })
    }
  }
  return { copied, failures }
}

async function copyOne(from: SessionPersistence, to: SessionPersistence, id: SessionId, signal: AbortSignal | undefined): Promise<void> {
  const options = signal === undefined ? {} : { signal }
  const source = await from.open(id, 'read', options)
  let read: Awaited<ReturnType<typeof source.read>>
  try {
    read = await source.read(undefined, undefined, options)
  } finally {
    await source.close()
  }
  const inherited = source.inheritedEventCount
  const target = await to.create(source.header, { ...options, ...inherited > 0 ? { inheritedEventCount: inherited } : {} })
  try {
    if (read.events.length > 0) await target.append(read.events, options)
    else await target.flush(options)
  } finally {
    await target.close()
  }
}

/** Options for {@link exportSessionsToJsonl}. */
export interface ExportOptions {
  /** The SQLite store's Sessions folder. */
  readonly root: string
  /** A new folder for the JSONL copy; it must not exist or must be empty. */
  readonly target: string
  /** Compression of the written JSONL logs (default `zstd`, the shipped setting). */
  readonly compression?: 'zstd' | 'none'
  /** Cancellation. */
  readonly signal?: AbortSignal
}

async function isEmptyOrMissing(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length === 0
  } catch (error) {
    // A folder that does not exist yet is an acceptable export target.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

/**
 * Export every Session in a SQLite store to a new JSONL folder. The database opens with `recovery: report`, so a
 * damaged database is reported instead of being moved aside.
 * @param options - the source, the target, and the written compression.
 * @returns how many Sessions were copied and which failed.
 * @throws {@link SessionStoreError} `SESSION_STORE_TARGET_EXISTS` when the target holds anything.
 */
export async function exportSessionsToJsonl(options: ExportOptions): Promise<SessionCopyReport> {
  if (!await isEmptyOrMissing(options.target)) {
    throw storeError(`export target ${options.target} is not empty; choose a new folder`, 'SESSION_STORE_TARGET_EXISTS')
  }
  const compression = options.compression ?? 'zstd'
  const [{ default: SessionStore }, Sqlite, Jsonl] = await Promise.all([
    import('@hackdevcode/dsh-session-store'),
    import('@hackdevcode/dsh-session-persistence-sqlite'),
    import('@hackdevcode/dsh-session-persistence-jsonl'),
  ])
  const source = new Context()
  const target = new Context()
  try {
    await source.plugin(SessionStore)
    await source.plugin(Sqlite, { root: options.root, compression, recovery: 'report' })
    await target.plugin(SessionStore)
    await target.plugin(Jsonl, { root: options.target, compression })
    return await copySessions(source.sessionPersistence, target.sessionPersistence, options.signal)
  } finally {
    const results = await Promise.allSettled([source.fiber.dispose(), target.fiber.dispose()])
    const failures = results.filter(result => result.status === 'rejected').map((result): unknown => result.reason)
    if (failures.length > 0) {
      throw /* plain-error: Teardown preserves multiple disposal rejections via AggregateError. */ new AggregateError(
        failures,
        'closing the session stores after the export failed',
      )
    }
  }
}

/** What {@link switchSessionStore} did. */
export interface SwitchReport {
  /** The store before. */
  readonly from: SessionStoreKind
  /** The store now. */
  readonly to: SessionStoreKind
  /** Where the previous Sessions folder was copied or moved; absent when nothing changed or there was no folder. */
  readonly backup?: string
  /** How many Sessions the export carried over, when switching to JSONL. */
  readonly exported?: number
}

/** Options for {@link switchSessionStore}. */
export interface SwitchOptions {
  /** Explicit home; omission resolves the running home. */
  readonly dshHome?: string
  /** Clock for the backup folder names. */
  readonly now?: Date
  /** Cancellation for the export. */
  readonly signal?: AbortSignal
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    // Only absence answers false; any other failure is a real problem with the path.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Move a home to another Session store. Every Hack Dev Code process on the home must be closed first: a process
 * still running keeps its old store until it restarts.
 *
 * - To SQLite: the Sessions folder is copied to `backup/session-store-switch/sessions-jsonl-<time>`, then the
 *   choice is recorded. The SQLite provider imports each JSONL history the first time it opens it.
 * - To JSONL: every Session is exported to a sibling folder; if any fails, the export is removed, nothing else
 *   changes, and the error lists the failures. Otherwise the SQLite Sessions folder moves to
 *   `backup/session-store-switch/sessions-sqlite-<time>`, the export takes its place, and the choice is recorded.
 * @param to - the store to use.
 * @param options - home, clock, and cancellation.
 * @returns what changed.
 * @throws {@link SessionStoreError} `SESSION_STORE_COPY_FAILED` when the export to JSONL is incomplete.
 */
export async function switchSessionStore(to: SessionStoreKind, options: SwitchOptions = {}): Promise<SwitchReport> {
  const file = sessionStoreFile(options.dshHome)
  const from = readSessionStore(file)
  if (from === to) return { from, to }
  const root = sessionsRoot(options.dshHome)
  const stamp = (options.now ?? new Date()).toISOString().replaceAll(/[:.]/gu, '-')
  const backupDir = dshPath({ category: 'backup', dshHome: options.dshHome }, 'session-store-switch')

  if (to === 'sqlite') {
    let backup: string | undefined
    if (await exists(root)) {
      backup = join(backupDir, `sessions-jsonl-${stamp}`)
      await mkdir(backupDir, { recursive: true })
      await cp(root, backup, { recursive: true, errorOnExist: true, force: false })
    }
    await writeSessionStore('sqlite', file)
    return { from, to, ...backup === undefined ? {} : { backup } }
  }

  if (!await exists(root)) {
    await writeSessionStore('jsonl', file)
    return { from, to, exported: 0 }
  }
  const exportDir = `${root}.jsonl-export-${stamp}`
  const report = await exportSessionsToJsonl({ root, target: exportDir, ...options.signal === undefined ? {} : { signal: options.signal } })
  if (report.failures.length > 0) {
    await rm(exportDir, { recursive: true, force: true })
    const lines = report.failures.map(failure => `${failure.sessionId}: ${failure.error instanceof Error ? failure.error.message : String(failure.error)}`)
    throw storeError(
      `${report.failures.length} Session(s) could not be exported, so the store stays SQLite:\n${lines.join('\n')}`,
      'SESSION_STORE_COPY_FAILED',
    )
  }
  const backup = join(backupDir, `sessions-sqlite-${stamp}`)
  await mkdir(backupDir, { recursive: true })
  await rename(root, backup)
  await rename(exportDir, root)
  await writeSessionStore('jsonl', file)
  return { from, to, backup, exported: report.copied }
}
