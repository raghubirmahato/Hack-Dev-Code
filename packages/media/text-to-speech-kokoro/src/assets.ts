/**
 * First-use download, pinned SHA-256 verification, and extraction for the
 * Apache-2.0 Kokoro-82M (`kokoro-en-v0_19`) ONNX TTS model archive.
 * @module @hackdevcode/dsh-text-to-speech-kokoro/assets
 */

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { promisify } from 'node:util'
import { SpeechSynthesisError } from '@hackdevcode/dsh-text-to-speech'

const execFileAsync = promisify(execFile)

/** Pinned downloadable archive metadata for Kokoro TTS. */
export interface PinnedKokoroArchive {
  readonly name: string
  readonly directory: string
  readonly url: string
  readonly bytes: number
  readonly sha256: string
  readonly license: 'Apache-2.0'
}

/** Resolved on-disk paths inside an extracted Kokoro model directory. */
export interface VerifiedKokoroModelPaths {
  readonly model: string
  readonly voices: string
  readonly tokens: string
  readonly dataDir: string
}

/**
 * Official sherpa-onnx release of Kokoro-82M English v0.19 (Apache-2.0).
 * Downloaded lazily on first synthesis and checked against its pinned SHA-256 digest.
 */
export const KOKORO_EN_V019_ARCHIVE: PinnedKokoroArchive = Object.freeze({
  name: 'kokoro-en-v0_19.tar.bz2',
  directory: 'kokoro-en-v0_19',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-en-v0_19.tar.bz2',
  bytes: 319_625_534,
  sha256: '912804855a04745fa77a30be545b3f9a5d15c4d66db00b88cbcd4921df605ac7',
  license: 'Apache-2.0',
})

/** Injectable seams for {@link ensureKokoroModel}. */
export interface EnsureKokoroOptions {
  readonly archive?: PinnedKokoroArchive
  readonly fetchFn?: typeof fetch
  readonly extractArchive?: (archivePath: string, destinationDir: string, signal?: AbortSignal) => Promise<void>
  readonly signal?: AbortSignal
}

/**
 * Compute lowercase hex SHA-256 digest of a file on disk.
 * @param filePath - path to hash.
 * @returns 64-character lowercase hex digest.
 */
export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: Buffer | string) => { hash.update(chunk) })
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  return hash.digest('hex')
}

async function hasNonEmptyFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path)
    return info.isFile() && info.size > 0
  } catch (_missingFile) {
    // Missing or unreadable extracted model file triggers first-use download and extraction.
    return false
  }
}

async function hasDirectory(path: string): Promise<boolean> {
  try {
    const info = await stat(path)
    return info.isDirectory()
  } catch (_missingDir) {
    // Missing extracted data directory triggers first-use download and extraction.
    return false
  }
}

async function hasCompleteModel(paths: VerifiedKokoroModelPaths): Promise<boolean> {
  return (
    await hasNonEmptyFile(paths.model)
    && await hasNonEmptyFile(paths.voices)
    && await hasNonEmptyFile(paths.tokens)
    && await hasDirectory(paths.dataDir)
  )
}

function isInsideRoot(root: string, candidate: string): boolean {
  const normalizedRoot = resolve(root)
  const normalizedCandidate = resolve(candidate)
  if (process.platform === 'win32') {
    const r = normalizedRoot.toLowerCase()
    const c = normalizedCandidate.toLowerCase()
    return c === r || c.startsWith(`${r}${sep}`)
  }
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}${sep}`)
}

function validateArchiveDirectoryName(dataRoot: string, directory: string): void {
  const trimmed = directory.trim()
  if (
    trimmed.length === 0
    || trimmed.includes('\0')
    || isAbsolute(trimmed)
    || /^[a-zA-Z]:/.test(trimmed)
    || trimmed.replace(/\\/g, '/').split('/').some(segment => segment === '..')
  ) {
    throw new SpeechSynthesisError(
      'service-unavailable',
      `Unsafe Kokoro archive directory "${directory}"`,
    )
  }
  const resolvedRoot = resolve(dataRoot)
  const resolvedTarget = resolve(resolvedRoot, trimmed)
  if (resolvedTarget === resolvedRoot || !isInsideRoot(resolvedRoot, resolvedTarget)) {
    throw new SpeechSynthesisError(
      'service-unavailable',
      `Kokoro archive directory "${directory}" escapes data root`,
    )
  }
}

/**
 * Validate tar archive member paths to prevent Zip Slip / path traversal escapes outside `destinationDir`.
 * Rejects absolute paths, Windows drive prefixes, NUL bytes, `..` traversal segments, and any resolved
 * path outside `destinationDir`.
 * @param entries - raw member paths listed from the archive.
 * @param destinationDir - target extraction directory.
 * @throws SpeechSynthesisError when any entry attempts path traversal.
 */
export function validateArchiveEntries(entries: readonly string[], destinationDir: string): void {
  const root = resolve(destinationDir)
  for (const raw of entries) {
    const entry = raw.trim()
    if (entry.length === 0) continue
    if (entry.includes('\0')) {
      throw new SpeechSynthesisError('service-unavailable', `Kokoro archive entry contains NUL byte: "${entry}"`)
    }
    const normalized = entry.replace(/\\/g, '/')
    if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || isAbsolute(entry)) {
      throw new SpeechSynthesisError('service-unavailable', `Kokoro archive entry uses an absolute path: "${entry}"`)
    }
    const segments = normalized.split('/')
    if (segments.some(segment => segment === '..')) {
      throw new SpeechSynthesisError('service-unavailable', `Kokoro archive entry attempts path traversal: "${entry}"`)
    }
    const target = resolve(root, normalized)
    if (!isInsideRoot(root, target)) {
      throw new SpeechSynthesisError('service-unavailable', `Kokoro archive entry escapes extraction directory: "${entry}"`)
    }
  }
}

function resolvePaths(dataRoot: string, directory: string): VerifiedKokoroModelPaths {
  const base = join(dataRoot, directory)
  return {
    model: join(base, 'model.onnx'),
    voices: join(base, 'voices.bin'),
    tokens: join(base, 'tokens.txt'),
    dataDir: join(base, 'espeak-ng-data'),
  }
}

async function defaultExtractArchive(archivePath: string, destinationDir: string, signal?: AbortSignal): Promise<void> {
  // GNU tar, which Git for Windows puts on the PATH, reads `C:\...` after -f as a remote host; naming the archive
  // relative to its own folder works for it and for the bsdtar Windows ships.
  const archiveCwd = dirname(archivePath)
  const archiveName = basename(archivePath)
  const { stdout } = await execFileAsync('tar', ['-tjf', archiveName], {
    cwd: archiveCwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    ...signal === undefined ? {} : { signal },
  })
  const entries = stdout.split(/\r?\n/u).filter(line => line.trim().length > 0)
  validateArchiveEntries(entries, destinationDir)
  await execFileAsync('tar', ['-xjf', archiveName, '-C', destinationDir], {
    cwd: archiveCwd,
    windowsHide: true,
    ...signal === undefined ? {} : { signal },
  })
}

async function assertTreeContained(realStage: string, targetPath: string): Promise<void> {
  const info = await lstat(targetPath)
  if (info.isSymbolicLink()) {
    throw new SpeechSynthesisError(
      'service-unavailable',
      `Kokoro extracted archive contains a disallowed symbolic link: "${targetPath}"`,
    )
  }
  const resolved = await realpath(targetPath)
  if (!isInsideRoot(realStage, resolved)) {
    throw new SpeechSynthesisError(
      'service-unavailable',
      `Kokoro extracted asset escapes extraction directory via link: "${targetPath}"`,
    )
  }
  if (info.isDirectory()) {
    const children = await readdir(targetPath)
    for (const child of children) {
      await assertTreeContained(realStage, join(targetPath, child))
    }
  }
}

async function assertRealPathsContained(stageDir: string, stagedPaths: VerifiedKokoroModelPaths): Promise<void> {
  const realStage = await realpath(stageDir)
  for (const extracted of [stagedPaths.model, stagedPaths.voices, stagedPaths.tokens, stagedPaths.dataDir]) {
    await assertTreeContained(realStage, extracted)
  }
}

const inFlightModels = new Map<string, Promise<VerifiedKokoroModelPaths>>()

function coerceError(value: unknown): Error {
  if (value instanceof Error) return value
  return /* plain-error: Wrap non-Error abort reason or rejection for Error-only promise rejection. */ new Error(String(value))
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) return Promise.reject(coerceError(signal.reason))
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = (): void => {
      rejectPromise(coerceError(signal.reason))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolvePromise(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        rejectPromise(coerceError(error))
      },
    )
  })
}

async function prepareKokoroModel(
  dataRoot: string,
  archive: PinnedKokoroArchive,
  options: EnsureKokoroOptions,
): Promise<VerifiedKokoroModelPaths> {
  validateArchiveDirectoryName(dataRoot, archive.directory)
  const paths = resolvePaths(dataRoot, archive.directory)
  if (await hasCompleteModel(paths)) {
    return paths
  }
  options.signal?.throwIfAborted()
  await mkdir(dataRoot, { recursive: true })
  const nonce = `${process.pid}-${Date.now()}-${randomUUID()}`
  const partPath = join(dataRoot, `${archive.name}.part-${nonce}`)
  const stageDir = join(dataRoot, `.stage-${nonce}`)
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const extract = options.extractArchive ?? defaultExtractArchive
  try {
    const response = await fetchFn(archive.url, options.signal === undefined ? undefined : { signal: options.signal })
    if (!response.ok || response.body === null) {
      throw new SpeechSynthesisError(
        'service-unavailable',
        `Kokoro TTS model download failed with HTTP ${response.status}`,
      )
    }
    const readable = Readable.fromWeb(response.body as WebReadableStream)
    if (options.signal === undefined) {
      await pipeline(readable, createWriteStream(partPath))
    } else {
      await pipeline(readable, createWriteStream(partPath), { signal: options.signal })
    }
    const digest = await sha256File(partPath)
    if (digest !== archive.sha256) {
      throw new SpeechSynthesisError(
        'service-unavailable',
        `Kokoro TTS model checksum mismatch: expected ${archive.sha256}, got ${digest}`,
      )
    }
    await mkdir(stageDir, { recursive: true })
    await extract(partPath, stageDir, options.signal)
    const stagedPaths = resolvePaths(stageDir, archive.directory)
    if (!(await hasCompleteModel(stagedPaths))) {
      throw new SpeechSynthesisError(
        'service-unavailable',
        `Kokoro TTS archive extracted without expected model files under ${join(dataRoot, archive.directory)}`,
      )
    }
    await assertRealPathsContained(stageDir, stagedPaths)
    const stagedTarget = join(stageDir, archive.directory)
    const finalTarget = join(dataRoot, archive.directory)
    await rm(finalTarget, { recursive: true, force: true, maxRetries: 3 })
    await rename(stagedTarget, finalTarget)
    return paths
  } catch (error: unknown) {
    if (error instanceof SpeechSynthesisError) throw error
    if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
    throw new SpeechSynthesisError(
      'service-unavailable',
      `Kokoro TTS model preparation failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  } finally {
    await rm(partPath, { force: true, maxRetries: 3 }).catch(() => {
      // Remove temporary archive after extraction or verification failure.
    })
    await rm(stageDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      // Remove temporary staging directory after extraction or verification failure.
    })
  }
}

/**
 * Ensure the Apache-2.0 Kokoro TTS model files exist under `dataRoot`, downloading and
 * verifying the pinned SHA-256 archive on first use.
 * @param dataRoot - cache directory under the Hack Dev Code home.
 * @param options - optional archive override, fetch seam, archive extractor, and abort signal.
 * @returns verified local paths required by `sherpa-onnx-node`'s `OfflineTts`.
 */
export async function ensureKokoroModel(
  dataRoot: string,
  options: EnsureKokoroOptions = {},
): Promise<VerifiedKokoroModelPaths> {
  const archive = options.archive ?? KOKORO_EN_V019_ARCHIVE
  validateArchiveDirectoryName(dataRoot, archive.directory)
  const key = resolve(dataRoot, archive.directory)
  for (;;) {
    options.signal?.throwIfAborted()
    const existing = inFlightModels.get(key)
    if (existing !== undefined) {
      try {
        return await raceWithAbort(existing, options.signal)
      } catch (error: unknown) {
        if (!options.signal?.aborted && error instanceof Error && error.name === 'AbortError') continue
        throw error
      }
    }
    const task = prepareKokoroModel(dataRoot, archive, options).finally(() => {
      if (inFlightModels.get(key) === task) inFlightModels.delete(key)
    })
    inFlightModels.set(key, task)
    return await raceWithAbort(task, options.signal)
  }
}
