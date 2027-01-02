/**
 * First-use download, pinned SHA-256 verification, and safe extraction for
 * quantized int8 Piper (VITS) ONNX voice archives: Hindi, Nepali, and a small English voice that is ready
 * long before the large one.
 * @module @hackdevcode/dsh-text-to-speech-piper/assets
 */

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { SpeechSynthesisError, withArchive } from '@hackdevcode/dsh-text-to-speech'

const execFileAsync = promisify(execFile)

/** Supported Piper voice identifiers shipped in `k2-fsa/sherpa-onnx` release `tts-models`. */
export type PiperVoiceId =
  | 'hi_IN-priyamvada-medium'
  | 'hi_IN-rohan-medium'
  | 'hi_IN-pratham-medium'
  | 'ne_NP-google-medium'
  | 'en_US-kristin-medium'

/** Pinned downloadable Piper voice archive metadata. */
export interface PinnedPiperVoiceArchive {
  readonly voice: PiperVoiceId
  readonly language: 'hi' | 'ne' | 'en'
  readonly name: string
  readonly directory: string
  readonly url: string
  readonly bytes: number
  readonly sha256: string
  readonly datasetLicense: string
}

/** Resolved on-disk paths inside an extracted Piper VITS model directory. */
export interface VerifiedPiperVoicePaths {
  readonly model: string
  readonly tokens: string
  readonly dataDir: string
}

/**
 * Official `k2-fsa/sherpa-onnx` release `tts-models` int8 Piper VITS voice archives.
 * Downloaded lazily per voice on first synthesis and checked against exact pinned SHA-256 digests.
 */
export const PIPER_VOICE_ARCHIVES: Readonly<Record<PiperVoiceId, PinnedPiperVoiceArchive>> = Object.freeze({
  'hi_IN-priyamvada-medium': Object.freeze({
    voice: 'hi_IN-priyamvada-medium',
    language: 'hi',
    name: 'vits-piper-hi_IN-priyamvada-medium-int8.tar.bz2',
    directory: 'vits-piper-hi_IN-priyamvada-medium-int8',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-hi_IN-priyamvada-medium-int8.tar.bz2',
    bytes: 21_097_319,
    sha256: '2997c7bbc211e524af83dfdffe7712942f10bd76c079a526af2e09d1f36a92f2',
    datasetLicense: 'CC-BY-NC-SA-4.0 (AI4Bharat IndicNLP corpus)',
  }),
  'hi_IN-rohan-medium': Object.freeze({
    voice: 'hi_IN-rohan-medium',
    language: 'hi',
    name: 'vits-piper-hi_IN-rohan-medium-int8.tar.bz2',
    directory: 'vits-piper-hi_IN-rohan-medium-int8',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-hi_IN-rohan-medium-int8.tar.bz2',
    bytes: 21_064_499,
    sha256: 'b306822fe16516d3c882e070a7205d781524bd9e8f2d121c3da3e504afe20e05',
    datasetLicense: 'IITM IndicTTS Dataset Licence',
  }),
  'hi_IN-pratham-medium': Object.freeze({
    voice: 'hi_IN-pratham-medium',
    language: 'hi',
    name: 'vits-piper-hi_IN-pratham-medium-int8.tar.bz2',
    directory: 'vits-piper-hi_IN-pratham-medium-int8',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-hi_IN-pratham-medium-int8.tar.bz2',
    bytes: 20_987_965,
    sha256: '20f568c56207c13b9a0d9478aec8b7d1449122e618aeebc7211f6abc942b58b7',
    datasetLicense: 'CC-BY-NC-SA-4.0 (AI4Bharat IndicNLP corpus)',
  }),
  'ne_NP-google-medium': Object.freeze({
    voice: 'ne_NP-google-medium',
    language: 'ne',
    name: 'vits-piper-ne_NP-google-medium-int8.tar.bz2',
    directory: 'vits-piper-ne_NP-google-medium-int8',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-ne_NP-google-medium-int8.tar.bz2',
    bytes: 23_618_640,
    sha256: 'ca1a5a1d6ec542198709b7b30b30e42a7695eea210344675bf7d99e1fc41e7b5',
    datasetLicense: 'CC-BY-SA-4.0 (Google OpenSLR-54 Nepali)',
  }),
  'en_US-kristin-medium': Object.freeze({
    voice: 'en_US-kristin-medium',
    language: 'en',
    name: 'vits-piper-en_US-kristin-medium-int8.tar.bz2',
    directory: 'vits-piper-en_US-kristin-medium-int8',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-kristin-medium-int8.tar.bz2',
    bytes: 20_882_061,
    sha256: '16289d7ee8e6b2311a0a0af6531a55f498f82499644a1bb6fddb991fe6fa950c',
    datasetLicense: 'Public domain (LibriVox)',
  }),
})

/** Ordered list of all Piper voice ids offered by `piper-local`. */
export const PIPER_VOICES: readonly PiperVoiceId[] = Object.freeze([
  'hi_IN-priyamvada-medium',
  'hi_IN-rohan-medium',
  'hi_IN-pratham-medium',
  'ne_NP-google-medium',
  'en_US-kristin-medium',
])

/** Injectable seams for {@link ensurePiperVoice}. */
export interface EnsurePiperVoiceOptions {
  readonly archive?: PinnedPiperVoiceArchive
  readonly fetchFn?: typeof fetch
  readonly extractArchive?: (archivePath: string, destinationDir: string, signal?: AbortSignal) => Promise<void>
  readonly signal?: AbortSignal
  /** Called once when the files are not on this computer and the download begins. */
  readonly onDownload?: () => void
}

/**
 * Compute lowercase hex SHA-256 digest of a file on disk.
 * @param filePath - path to hash.
 * @returns 64-character lowercase hex digest.
 */
export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolveHash, rejectHash) => {
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: Buffer | string) => { hash.update(chunk) })
    stream.on('error', rejectHash)
    stream.on('end', resolveHash)
  })
  return hash.digest('hex')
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
    throw new SpeechSynthesisError('service-unavailable', `Unsafe Piper archive directory "${directory}"`)
  }
  const resolvedRoot = resolve(dataRoot)
  const resolvedTarget = resolve(resolvedRoot, trimmed)
  if (resolvedTarget === resolvedRoot || !isInsideRoot(resolvedRoot, resolvedTarget)) {
    throw new SpeechSynthesisError('service-unavailable', `Piper archive directory "${directory}" escapes data root`)
  }
}

/**
 * Validate tar archive member paths to prevent Zip Slip / path traversal escapes outside `destinationDir`.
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
      throw new SpeechSynthesisError('service-unavailable', `Piper archive entry contains NUL byte: "${entry}"`)
    }
    const normalized = entry.replace(/\\/g, '/')
    if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || isAbsolute(entry)) {
      throw new SpeechSynthesisError('service-unavailable', `Piper archive entry uses an absolute path: "${entry}"`)
    }
    if (normalized.split('/').some(segment => segment === '..')) {
      throw new SpeechSynthesisError('service-unavailable', `Piper archive entry attempts path traversal: "${entry}"`)
    }
    const target = resolve(root, normalized)
    if (!isInsideRoot(root, target)) {
      throw new SpeechSynthesisError('service-unavailable', `Piper archive entry escapes extraction directory: "${entry}"`)
    }
  }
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
    // Missing espeak-ng-data directory triggers first-use download and extraction.
    return false
  }
}

/** Discover the verified `.onnx` file (preferring `.int8.onnx`), `tokens.txt`, and `espeak-ng-data` in `dir`. */
async function discoverModelPaths(dir: string): Promise<VerifiedPiperVoicePaths | undefined> {
  let children: string[]
  try {
    children = await readdir(dir)
  } catch (_missingDir) {
    // Absent voice directory means the voice has not been prepared yet.
    return undefined
  }
  const onnxCandidates = children.filter(name => name.endsWith('.onnx')).sort((a, b) => {
    const aInt8 = a.includes('.int8.') ? 0 : 1
    const bInt8 = b.includes('.int8.') ? 0 : 1
    return aInt8 - bInt8 || a.localeCompare(b)
  })
  const modelName = onnxCandidates[0]
  if (modelName === undefined) return undefined
  const paths: VerifiedPiperVoicePaths = {
    model: join(dir, modelName),
    tokens: join(dir, 'tokens.txt'),
    dataDir: join(dir, 'espeak-ng-data'),
  }
  if (
    await hasNonEmptyFile(paths.model)
    && await hasNonEmptyFile(paths.tokens)
    && await hasDirectory(paths.dataDir)
  ) {
    return paths
  }
  return undefined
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
    throw new SpeechSynthesisError('service-unavailable', `Piper extracted archive contains a disallowed symbolic link: "${targetPath}"`)
  }
  const resolved = await realpath(targetPath)
  if (!isInsideRoot(realStage, resolved)) {
    throw new SpeechSynthesisError('service-unavailable', `Piper extracted asset escapes extraction directory via link: "${targetPath}"`)
  }
  if (info.isDirectory()) {
    const children = await readdir(targetPath)
    for (const child of children) await assertTreeContained(realStage, join(targetPath, child))
  }
}

const inFlightVoices = new Map<string, Promise<VerifiedPiperVoicePaths>>()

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
      (value) => { signal.removeEventListener('abort', onAbort); resolvePromise(value) },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        rejectPromise(coerceError(error))
      },
    )
  })
}

async function preparePiperVoice(
  dataRoot: string,
  archive: PinnedPiperVoiceArchive,
  options: EnsurePiperVoiceOptions,
): Promise<VerifiedPiperVoicePaths> {
  validateArchiveDirectoryName(dataRoot, archive.directory)
  const finalTarget = join(dataRoot, archive.directory)
  const existing = await discoverModelPaths(finalTarget)
  if (existing !== undefined) return existing

  options.signal?.throwIfAborted()
  await mkdir(dataRoot, { recursive: true })
  const nonce = `${process.pid}-${Date.now()}-${randomUUID()}`
  const stageDir = join(dataRoot, `.stage-${nonce}`)
  const extract = options.extractArchive ?? defaultExtractArchive

  try {
    await withArchive(dataRoot, archive, {
      label: `Piper voice "${archive.voice}"`,
      ...options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn },
      ...options.signal === undefined ? {} : { signal: options.signal },
      ...options.onDownload === undefined ? {} : { onDownload: options.onDownload },
    }, async (path) => {
      await mkdir(stageDir, { recursive: true })
      await extract(path, stageDir, options.signal)
    })
    // Locate the extracted directory (either exact archive.directory or the single extracted top-level directory).
    let stagedTarget = join(stageDir, archive.directory)
    let stagedPaths = await discoverModelPaths(stagedTarget)
    if (stagedPaths === undefined) {
      const topEntries = await readdir(stageDir)
      for (const name of topEntries) {
        const candidate = join(stageDir, name)
        const discovered = await discoverModelPaths(candidate)
        if (discovered !== undefined) {
          stagedTarget = candidate
          stagedPaths = discovered
          break
        }
      }
    }
    if (stagedPaths === undefined) {
      throw new SpeechSynthesisError(
        'service-unavailable',
        `Piper archive for "${archive.voice}" extracted without expected ONNX, tokens.txt, and espeak-ng-data files`,
      )
    }
    const realStage = await realpath(stageDir)
    await assertTreeContained(realStage, stagedTarget)
    await rm(finalTarget, { recursive: true, force: true, maxRetries: 3 })
    await rename(stagedTarget, finalTarget)
    const verified = await discoverModelPaths(finalTarget)
    if (verified === undefined) {
      throw new SpeechSynthesisError('service-unavailable', `Piper voice "${archive.voice}" disappeared after staging rename`)
    }
    return verified
  } catch (error: unknown) {
    if (error instanceof SpeechSynthesisError) throw error
    if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
    throw new SpeechSynthesisError(
      'service-unavailable',
      `Piper voice "${archive.voice}" preparation failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  } finally {
    await rm(stageDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      // Remove temporary staging directory after extraction or verification failure.
    })
  }
}

/**
 * Ensure the requested Piper voice archive is cached under `dataRoot`, downloading and verifying
 * its exact pinned SHA-256 digest on first use.
 * @param dataRoot - cache directory under the Hack Dev Code home.
 * @param voice - Piper voice id to prepare.
 * @param options - optional archive override, fetch seam, archive extractor, and abort signal.
 * @returns verified local paths required by `sherpa-onnx-node`'s VITS `OfflineTts`.
 */
export async function ensurePiperVoice(
  dataRoot: string,
  voice: PiperVoiceId,
  options: EnsurePiperVoiceOptions = {},
): Promise<VerifiedPiperVoicePaths> {
  const archive = options.archive ?? PIPER_VOICE_ARCHIVES[voice]
  validateArchiveDirectoryName(dataRoot, archive.directory)
  const key = resolve(dataRoot, archive.directory)
  for (;;) {
    options.signal?.throwIfAborted()
    const existing = inFlightVoices.get(key)
    if (existing !== undefined) {
      try {
        return await raceWithAbort(existing, options.signal)
      } catch (error: unknown) {
        if (!options.signal?.aborted && error instanceof Error && error.name === 'AbortError') continue
        throw error
      }
    }
    const task = preparePiperVoice(dataRoot, archive, options).finally(() => {
      if (inFlightVoices.get(key) === task) inFlightVoices.delete(key)
    })
    inFlightVoices.set(key, task)
    return await raceWithAbort(task, options.signal)
  }
}

/**
 * Check whether a voice is on this computer.
 * @param dataRoot - folder of extracted voices.
 * @param archive - pinned archive of the voice.
 * @returns true when no download is needed.
 */
export async function isPiperVoiceInstalled(dataRoot: string, archive: PinnedPiperVoiceArchive): Promise<boolean> {
  return await discoverModelPaths(join(dataRoot, archive.directory)) !== undefined
}
