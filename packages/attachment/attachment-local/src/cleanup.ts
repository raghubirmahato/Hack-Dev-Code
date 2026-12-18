/**
 * Opt-in cleanup of attachments no Session uses. A stored attachment is deleted only when no Session log under the
 * sessions directory names it, so every chat keeps its images and files for as long as the chat exists; the age and
 * size limits choose among those unreferenced ones. Anything that cannot be read stops the sweep before it deletes.
 * @module @hackdevcode/dsh-attachment-local/cleanup
 */

import { lstat, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readSessionLogText } from '@hackdevcode/dsh-session-persistence-jsonl'

/** Milliseconds in one day. */
const DAY_MS = 24 * 60 * 60 * 1000

/** An attachment younger than this is never deleted, so one saved just before its Session records it is safe. */
export const ATTACHMENT_CLEANUP_MIN_AGE_MS = DAY_MS

/** Attachment ids as Session logs record them. */
const ATTACHMENT_ID = /sha256:([0-9a-f]{64})/gu

/** What one sweep is told. */
export interface AttachmentCleanupOptions {
  /** The versioned attachment root, `attachments/v1` in the Hack Dev Code home. */
  readonly root: string
  /** The directory holding every Session log, searched for the attachments they name. */
  readonly sessionsDir: string
  /** Delete unreferenced attachments older than this many days; 0 applies no age limit. */
  readonly maxAgeDays: number
  /** Delete the oldest unreferenced attachments while the store holds more than this many bytes; 0 applies no size limit. */
  readonly maxTotalBytes: number
  /** The current time, in epoch milliseconds. */
  readonly now: number
}

/** What one sweep did. */
export interface AttachmentCleanupResult {
  /** Attachments deleted. */
  readonly deleted: number
  /** Bytes their files held. */
  readonly freedBytes: number
  /** Bytes the store holds after the sweep. */
  readonly totalBytes: number
  /** Attachments a Session still names, which were kept whatever their age. */
  readonly referenced: number
}

/** One stored attachment object. */
interface StoredObject {
  readonly sha256: string
  readonly path: string
  /** The file attachment's name directory, for a file object. */
  readonly aliases?: string
  readonly bytes: number
  readonly mtimeMs: number
}

/** Every regular file below a directory; a missing directory has none. */
async function* filesBelow(directory: string): AsyncGenerator<string> {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === 'ENOENT') return
    throw error
  }
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) yield* filesBelow(path)
    else if (entry.isFile()) yield path
  }
}

/**
 * The attachment ids every Session log names.
 * @param sessionsDir - the directory holding the Session logs.
 * @returns the hex digests named anywhere in a log.
 * @throws when the directory or a log cannot be read; a sweep that cannot see every reference must not delete.
 */
export async function referencedAttachments(sessionsDir: string): Promise<Set<string>> {
  // A missing sessions directory may be a different configured root, not an empty one: it proves nothing.
  await readdir(sessionsDir)
  await refuseSqliteStore(sessionsDir)
  const named = new Set<string>()
  for await (const path of filesBelow(sessionsDir)) {
    if (!/\.jsonl(?:\.zstd?)?$/u.test(path)) continue
    // Every frame of a compressed log; Node's own decoders stop after the first.
    const text = await readSessionLogText(path)
    for (const match of text.matchAll(ATTACHMENT_ID)) if (match[1] !== undefined) named.add(match[1])
  }
  return named
}

/**
 * Refuse a sessions directory that holds the SQLite store: its Sessions are rows in `.segments`, not log files, so
 * a scan of the logs would miss their references and delete attachments they still use.
 * @param sessionsDir - the directory holding the Session logs.
 * @throws when `.segments` exists or cannot be checked.
 */
async function refuseSqliteStore(sessionsDir: string): Promise<void> {
  try {
    await stat(join(sessionsDir, '.segments'))
  } catch (error: unknown) {
    // No SQLite store beside the logs: the JSONL logs are every reference there is.
    if ((error as { code?: unknown }).code === 'ENOENT') return
    throw error
  }
  throw /* plain-error: Cleanup guard refusing SQLite session store; no dsh-error dependency. */ new Error(
    `Sessions under ${sessionsDir} are stored in SQLite; the attachment cleanup reads only JSONL logs, so it deletes nothing`,
  )
}

/** The stored image and file objects, each with its size and age. */
async function storedObjects(root: string): Promise<StoredObject[]> {
  const objects: StoredObject[] = []
  for (const [kind, directory] of [['image', 'objects'], ['file', 'file-objects']] as const) {
    for await (const path of filesBelow(join(root, directory))) {
      const sha256 = path.slice(-64)
      if (!/^[0-9a-f]{64}$/u.test(sha256)) continue
      const info = await lstat(path)
      objects.push({
        sha256, path, bytes: info.size, mtimeMs: info.mtimeMs,
        ...kind === 'file' ? { aliases: join(root, 'files', sha256.slice(0, 2), sha256) } : {},
      })
    }
  }
  return objects
}

/**
 * Delete attachments no Session names, by age and then by total size.
 * @param options - the store, the Session logs and the limits.
 * @returns what was deleted and what remains.
 * @throws when the Session logs or the store cannot be read; nothing is deleted then.
 */
export async function cleanAttachments(options: AttachmentCleanupOptions): Promise<AttachmentCleanupResult> {
  const named = await referencedAttachments(options.sessionsDir)
  const objects = await storedObjects(options.root)
  let totalBytes = objects.reduce((sum, object) => sum + object.bytes, 0)
  const oldestFirst = objects
    .filter(object => !named.has(object.sha256) && options.now - object.mtimeMs >= ATTACHMENT_CLEANUP_MIN_AGE_MS)
    .toSorted((left, right) => left.mtimeMs - right.mtimeMs)
  const cutoff = options.maxAgeDays > 0 ? options.now - options.maxAgeDays * DAY_MS : Number.NEGATIVE_INFINITY
  let deleted = 0
  let freedBytes = 0
  for (const object of oldestFirst) {
    const tooOld = object.mtimeMs < cutoff
    const tooBig = options.maxTotalBytes > 0 && totalBytes > options.maxTotalBytes
    if (!tooOld && !tooBig) continue
    // The name directory first: a file attachment is never left reachable by name without its object.
    if (object.aliases !== undefined) await rm(object.aliases, { recursive: true, force: true })
    await rm(object.path, { force: true })
    deleted += 1
    freedBytes += object.bytes
    totalBytes -= object.bytes
  }
  return { deleted, freedBytes, totalBytes, referenced: objects.filter(object => named.has(object.sha256)).length }
}
