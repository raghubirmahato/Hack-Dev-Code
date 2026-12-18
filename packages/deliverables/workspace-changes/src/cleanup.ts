/**
 * Opt-in cleanup of checkpoints whose Session no longer exists. A Session's checkpoint index stays as long as the
 * Session does, so every kept chat can still undo its turns; only an orphaned index older than the age limit, or the
 * oldest orphans while the store is over its size limit, are deleted. Kept file copies nothing names go with them, and
 * a working directory's store goes as a whole once it has no index left. A sessions directory that cannot be read
 * stops the sweep before it deletes.
 * @module @hackdevcode/dsh-workspace-changes/cleanup
 */

import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** Milliseconds in one day. */
const DAY_MS = 24 * 60 * 60 * 1000

/** An index younger than this is never deleted, so a Session whose log is not written yet keeps its checkpoints. */
export const CHECKPOINT_CLEANUP_MIN_AGE_MS = DAY_MS

/** What one sweep is told. */
export interface CheckpointCleanupOptions {
  /** The checkpoint root, `checkpoints` in the Hack Dev Code home. */
  readonly root: string
  /** The directory of Session logs: `<project>/<session id>/` folders. */
  readonly sessionsDir: string
  /** Delete orphaned indexes older than this many days; 0 applies no age limit. */
  readonly maxAgeDays: number
  /** Delete the oldest orphaned indexes while the store holds more than this many bytes; 0 applies no size limit. */
  readonly maxTotalBytes: number
  /** The current time, in epoch milliseconds. */
  readonly now: number
}

/** What one sweep did. */
export interface CheckpointCleanupResult {
  /** Orphaned Session indexes deleted. */
  readonly deletedIndexes: number
  /** Working-directory stores deleted whole because no index was left. */
  readonly deletedStores: number
  /** Bytes freed. */
  readonly freedBytes: number
  /** Bytes the store holds after the sweep. */
  readonly totalBytes: number
}

/** One Session's checkpoint index. */
interface Index {
  readonly store: string
  readonly path: string
  readonly sessionId: string
  readonly bytes: number
  readonly mtimeMs: number
}

/** Directory entries, none for a missing directory. */
async function entries(directory: string) {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === 'ENOENT') return []
    throw error
  }
}

/** Total bytes of the regular files below a path. */
async function sizeOf(path: string): Promise<number> {
  const info = await lstat(path)
  if (!info.isDirectory()) return info.isFile() ? info.size : 0
  let total = 0
  for (const entry of await entries(path)) total += await sizeOf(join(path, entry.name))
  return total
}

/**
 * The ids of every Session that has a log folder.
 * @param sessionsDir - the directory of Session logs.
 * @returns the folder names, which are the ids a checkpoint index is named by.
 * @throws when the directory cannot be read (a missing one may be a different configured root and proves nothing),
 *   or when it holds the SQLite store, whose Sessions have no folders.
 */
export async function existingSessions(sessionsDir: string): Promise<Set<string>> {
  const ids = new Set<string>()
  // The SQLite store keeps Sessions as rows in `.segments`, with no folder each: every one would read as deleted.
  if ((await readdir(sessionsDir)).includes('.segments')) {
    throw /* plain-error: Cleanup guard refusing SQLite session store; no dsh-error dependency. */ new Error(
      `Sessions under ${sessionsDir} are stored in SQLite; the checkpoint cleanup reads only JSONL Session folders, so it deletes nothing`,
    )
  }
  for (const project of await readdir(sessionsDir, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    for (const session of await readdir(join(sessionsDir, project.name), { withFileTypes: true })) {
      if (session.isDirectory()) ids.add(session.name)
    }
  }
  return ids
}

/** The kept file copies a store's remaining indexes name. */
async function namedCopies(store: string): Promise<Set<string>> {
  const names = new Set<string>()
  for (const entry of await entries(join(store, 'sessions'))) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const text = await readFile(join(store, 'sessions', entry.name), 'utf8')
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      const record = JSON.parse(line) as { kind?: unknown; files?: unknown }
      if (record.kind !== 'files' || !Array.isArray(record.files)) continue
      for (const file of record.files as { before?: unknown }[]) if (typeof file.before === 'string') names.add(file.before)
    }
  }
  return names
}

/**
 * Delete the checkpoints of Sessions that no longer exist, by age and then by total size.
 * @param options - the store, the Session logs and the limits.
 * @returns what was deleted and what remains.
 * @throws when the sessions directory or the store cannot be read; nothing is deleted then.
 */
export async function cleanCheckpoints(options: CheckpointCleanupOptions): Promise<CheckpointCleanupResult> {
  const sessions = await existingSessions(options.sessionsDir)
  const stores = (await entries(options.root)).filter(entry => entry.isDirectory()).map(entry => join(options.root, entry.name))
  const indexes: Index[] = []
  for (const store of stores) {
    for (const entry of await entries(join(store, 'sessions'))) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const path = join(store, 'sessions', entry.name)
      const info = await lstat(path)
      indexes.push({ store, path, sessionId: entry.name.slice(0, -'.jsonl'.length), bytes: info.size, mtimeMs: info.mtimeMs })
    }
  }
  let totalBytes = 0
  for (const store of stores) totalBytes += await sizeOf(store)
  const before = totalBytes
  const cutoff = options.maxAgeDays > 0 ? options.now - options.maxAgeDays * DAY_MS : Number.NEGATIVE_INFINITY
  const orphans = indexes
    .filter(index => !sessions.has(index.sessionId) && options.now - index.mtimeMs >= CHECKPOINT_CLEANUP_MIN_AGE_MS)
    .toSorted((left, right) => left.mtimeMs - right.mtimeMs)
  let deletedIndexes = 0
  let deletedStores = 0
  for (const index of orphans) {
    const tooOld = index.mtimeMs < cutoff
    const tooBig = options.maxTotalBytes > 0 && totalBytes > options.maxTotalBytes
    if (!tooOld && !tooBig) continue
    await rm(index.path, { force: true })
    deletedIndexes += 1
    totalBytes -= index.bytes
    // What the index alone kept goes at once, so the size limit counts it before choosing the next orphan.
    const tidied = await tidyStore(index.store)
    totalBytes -= tidied.freedBytes
    if (tidied.removed) deletedStores += 1
  }
  return { deletedIndexes, deletedStores, freedBytes: before - totalBytes, totalBytes }
}

/**
 * Remove one deleted Session's checkpoint index from every store under the checkpoint root, then tidy each store it
 * was in: a store with no index left goes whole, and kept copies no remaining index names are removed.
 * @param root - the checkpoint root, `checkpoints` in the Hack Dev Code home.
 * @param sessionId - the deleted Session.
 * @returns the bytes freed.
 */
export async function forgetSessionCheckpoints(root: string, sessionId: string): Promise<number> {
  let freedBytes = 0
  for (const store of (await entries(root)).filter(entry => entry.isDirectory()).map(entry => join(root, entry.name))) {
    const index = join(store, 'sessions', `${sessionId}.jsonl`)
    let bytes: number
    try {
      bytes = (await lstat(index)).size
    } catch (error: unknown) {
      // This store never recorded the Session.
      if ((error as { code?: unknown }).code === 'ENOENT') continue
      throw error
    }
    await rm(index, { force: true })
    freedBytes += bytes + (await tidyStore(store)).freedBytes
  }
  return freedBytes
}

/** Remove a store with no index left, or else the kept copies no remaining index names. */
async function tidyStore(store: string): Promise<{ removed: boolean; freedBytes: number }> {
  const remaining = (await entries(join(store, 'sessions'))).some(entry => entry.isFile() && entry.name.endsWith('.jsonl'))
  if (!remaining) {
    // Git snapshot objects can only be pruned by reachability, so a store with no index left goes as a whole.
    const freedBytes = await sizeOf(store)
    await rm(store, { recursive: true, force: true })
    return { removed: true, freedBytes }
  }
  const named = await namedCopies(store)
  let freedBytes = 0
  for (const copy of await entries(join(store, 'files'))) {
    if (!copy.isFile() || named.has(copy.name)) continue
    const path = join(store, 'files', copy.name)
    freedBytes += (await lstat(path)).size
    await rm(path, { force: true })
  }
  return { removed: false, freedBytes }
}
