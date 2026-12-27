/** Resumable download of a pinned voice archive, shared by the local speech providers. */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { SpeechSynthesisError } from './failure.ts'

/** A partial file this old is free although its process id is in use again. */
const ABANDONED_MS = 60 * 60_000
/** Partial files this process is downloading or unpacking. */
const inUse = new Set<string>()

/** Whether the process that wrote a partial file is gone, or is this one and no longer uses the file. */
function isFree(path: string, name: string): boolean {
  if (inUse.has(path)) return false
  const pid = Number(/\.part-(\d+)-/u.exec(name)?.[1])
  if (!Number.isSafeInteger(pid) || pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    // EPERM means that the process exists and belongs to somebody else.
    return (error as NodeJS.ErrnoException).code !== 'EPERM'
  }
}

/** One archive to fetch, pinned by its checksum. */
export interface PinnedArchive {
  readonly name: string
  readonly url: string
  readonly sha256: string
}

/** What the caller supplies for one download. */
export interface ArchiveDownloadOptions {
  /** Name of the voice or model in failure messages. */
  readonly label: string
  readonly fetchFn?: typeof fetch
  readonly signal?: AbortSignal
  /** Called once when bytes are about to come from the network. */
  readonly onDownload?: () => void
}

async function abandonedPartials(root: string, name: string): Promise<{ path: string; size: number }[]> {
  const found: { path: string; size: number }[] = []
  for (const entry of await readdir(root)) {
    if (!entry.startsWith(`${name}.part-`)) continue
    const path = join(root, entry)
    const info = await stat(path).catch((_gone: unknown) => undefined)
    if (info === undefined) continue
    if (isFree(path, entry) || (!inUse.has(path) && Date.now() - info.mtimeMs >= ABANDONED_MS)) found.push({ path, size: info.size })
  }
  return found.sort((left, right) => right.size - left.size)
}

/** Take over what an interrupted download left; renaming makes it this download's own, so two processes never share one. */
async function takeOverPartial(root: string, name: string, partial: string): Promise<number> {
  for (const { path, size } of await abandonedPartials(root, name)) {
    if (size === 0) {
      await rm(path, { force: true })
      continue
    }
    try {
      await rename(path, partial)
    } catch (_takenByAnotherDownload) {
      continue
    }
    await utimes(partial, new Date(), new Date())
    return size
  }
  return 0
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * Download an archive, check its SHA-256 and hand it to `use`. An interrupted download leaves its partial file, and the
 * next one goes on from there; so does a verified archive that could not be unpacked, for example on a full disk. A file
 * with a wrong checksum is deleted, and so is one that `use` reports as unusable with a `SpeechSynthesisError`.
 * @param root - existing folder for the partial file.
 * @param archive - pinned archive.
 * @param options - failure label, fetch seam, cancellation and download notice.
 * @param use - unpacks the verified archive.
 * @returns what `use` returns; the archive is deleted then.
 */
export async function withArchive<T>(root: string, archive: PinnedArchive, options: ArchiveDownloadOptions,
  use: (path: string) => Promise<T>): Promise<T> {
  const partial = join(root, `${archive.name}.part-${process.pid}-${randomUUID()}`)
  inUse.add(partial)
  try {
    await download(root, archive, options, partial)
    let result: T
    try {
      result = await use(partial)
    } catch (error) {
      if (error instanceof SpeechSynthesisError) await rm(partial, { force: true, maxRetries: 3 })
      throw error
    }
    await rm(partial, { force: true, maxRetries: 3 })
    return result
  } finally {
    inUse.delete(partial)
  }
}

async function download(root: string, archive: PinnedArchive, options: ArchiveDownloadOptions, partial: string): Promise<void> {
  const { label, signal } = options
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const present = await takeOverPartial(root, archive.name, partial)
  // The app may have closed between the last byte and the check, or the archive could not be unpacked last time.
  if (present > 0 && await sha256Of(partial) === archive.sha256) return
  options.onDownload?.()
  const response = await fetchFn(archive.url, {
    ...signal === undefined ? {} : { signal },
    ...present === 0 ? {} : { headers: { range: `bytes=${present}-` } },
  })
  if (!response.ok || response.body === null) {
    await response.body?.cancel()
    // The server knows no such range, so the partial file does not fit the archive.
    if (response.status === 416) await rm(partial, { force: true })
    throw new SpeechSynthesisError('service-unavailable', `${label} download failed with HTTP ${response.status}`)
  }
  // A server without ranges sends the whole file again.
  const flags = present > 0 && response.status === 206 ? 'a' : 'w'
  await pipeline(
    Readable.fromWeb(response.body as WebReadableStream), createWriteStream(partial, { flags }), signal === undefined ? {} : { signal },
  )
  const digest = await sha256Of(partial)
  if (digest !== archive.sha256) {
    await rm(partial, { force: true })
    throw new SpeechSynthesisError('service-unavailable', `${label} checksum mismatch: expected ${archive.sha256}, got ${digest}`)
  }
  for (const { path } of await abandonedPartials(root, archive.name)) await rm(path, { force: true })
}

/** Waits after failed preparations in a row, in milliseconds. */
const RETRY_WAITS_MS: readonly number[] = [0, 60_000, 5 * 60_000, 30 * 60_000]

/** Keeps a voice that cannot be prepared from being tried again with every reply. */
export class PreparationBackoff {
  private failures = 0
  private retryAt = 0

  /** @throws SpeechSynthesisError while the wait after the last failure lasts. */
  check(): void {
    if (Date.now() >= this.retryAt) return
    throw new SpeechSynthesisError('service-unavailable', 'The voice could not be prepared a moment ago and is tried again later')
  }

  /** Note a failure: the first is tried again at once, later ones after a growing wait. */
  failed(): void {
    this.retryAt = Date.now() + (RETRY_WAITS_MS[Math.min(this.failures, RETRY_WAITS_MS.length - 1)] ?? 0)
    this.failures += 1
  }
}
