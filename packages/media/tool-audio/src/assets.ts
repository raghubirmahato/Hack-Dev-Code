/**
 * First-use download and pinned SHA-256 verification for Whisper tiny ONNX (MIT)
 * and Silero VAD ONNX (MIT) assets used by `read_audio`.
 * @module @hackdevcode/dsh-tool-audio/assets
 */

import { setTimeout as delay } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { AudioError } from './error.ts'

/** One pinned downloadable model file verified by SHA-256. */
export interface PinnedModelAsset {
  /** Local filename inside the model cache directory. */
  readonly name: string
  /** Upstream immutable commit URL. */
  readonly url: string
  /** Expected byte length. */
  readonly bytes: number
  /** Lowercase hex SHA-256 digest. */
  readonly sha256: string
  /** Upstream license identifier for compliance auditing. */
  readonly license: string
}

/** Resolved on-disk paths for the local Whisper + Silero VAD bundle. */
export interface VerifiedAudioModelPaths {
  readonly encoder: string
  readonly decoder: string
  readonly tokens: string
  readonly vad: string
}

const WHISPER_REV = '65176e2deb88badc814a94058666cadccc29b61c'
const VAD_REV = 'fba88cd2e921609e7675c3aaf51e0b9b295da4bc'

/**
 * Default MIT-licensed OpenAI Whisper tiny (int8 ONNX export via sherpa-onnx, Apache-2.0)
 * plus MIT-licensed Silero VAD ONNX assets, pinned to immutable Hugging Face commits.
 */
export const WHISPER_TINY_ASSETS: Readonly<Record<keyof VerifiedAudioModelPaths, PinnedModelAsset>> = Object.freeze({
  encoder: Object.freeze({
    name: 'tiny-encoder.int8.onnx',
    url: `https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny/resolve/${WHISPER_REV}/tiny-encoder.int8.onnx`,
    bytes: 12_937_772,
    sha256: 'd24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434',
    license: 'MIT',
  }),
  decoder: Object.freeze({
    name: 'tiny-decoder.int8.onnx',
    url: `https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny/resolve/${WHISPER_REV}/tiny-decoder.int8.onnx`,
    bytes: 89_855_401,
    sha256: 'd2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925',
    license: 'MIT',
  }),
  tokens: Object.freeze({
    name: 'tiny-tokens.txt',
    url: `https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny/resolve/${WHISPER_REV}/tiny-tokens.txt`,
    bytes: 816_730,
    sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126',
    license: 'MIT',
  }),
  vad: Object.freeze({
    name: 'silero_vad.onnx',
    url: `https://huggingface.co/csukuangfj/vad/resolve/${VAD_REV}/silero_vad.onnx`,
    bytes: 1_807_522,
    sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28',
    license: 'MIT',
  }),
})

const TAGGER_REV = 'efe3a5cfad74e56598d855d055006903adc00e38'

/** CED tiny by Xiaomi (int8 ONNX export via sherpa-onnx, model files Apache-2.0): names 527 kinds of sound. */
export const SOUND_TAGGER_ASSETS: Readonly<Record<'model' | 'labels', PinnedModelAsset>> = Object.freeze({
  model: Object.freeze({
    name: 'ced-tiny.int8.onnx',
    url: `https://huggingface.co/k2-fsa/sherpa-onnx-ced-tiny-audio-tagging-2024-04-19/resolve/${TAGGER_REV}/model.int8.onnx`,
    bytes: 6_133_417,
    sha256: '73aa22e783115f6a4ae169b36089907e07d0fd44795595eddea9c1bfc74cc945',
    license: 'Apache-2.0',
  }),
  labels: Object.freeze({
    name: 'audioset-labels.csv',
    url: `https://huggingface.co/k2-fsa/sherpa-onnx-ced-tiny-audio-tagging-2024-04-19/resolve/${TAGGER_REV}/class_labels_indices.csv`,
    bytes: 14_675,
    sha256: 'cdd1049833c4b86127c2773ac0d14a2754b6a6d0d1798002ed5c66e699708429',
    license: 'Apache-2.0',
  }),
})

/** Options for {@link ensureAudioModels}. */
export interface EnsureAudioModelsOptions {
  /** Override the asset table (mainly for tests). */
  readonly assets?: Readonly<Record<keyof VerifiedAudioModelPaths, PinnedModelAsset>>
  /** Injectable fetch implementation (defaults to `globalThis.fetch`). */
  readonly fetchFn?: typeof fetch
  /** Cancellation signal for downloads. */
  readonly signal?: AbortSignal
}

/**
 * Compute lowercase hex SHA-256 digest of a file on disk.
 * @param filePath - path to hash.
 * @returns lowercase 64-character hex digest.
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

const inFlightAssets = new Map<string, Promise<string>>()

/** Waits before another try when the line, not the server, was at fault. */
const LINE_WAITS_MS = [1_500, 5_000] as const

/** Download an asset; a line that breaks or is busy gets two more chances. */
async function downloadPatiently(
  target: string, asset: PinnedModelAsset, fetchFn: typeof fetch, signal?: AbortSignal,
): Promise<string> {
  for (const wait of LINE_WAITS_MS) {
    try {
      return await downloadSingleAsset(target, asset, fetchFn, signal)
    } catch (error) {
      // An answer of the server or a wrong file has no cause; asking again would not change it.
      if (!(error instanceof AudioError) || error.cause === undefined) throw error
    }
    await delay(wait, undefined, signal === undefined ? {} : { signal })
  }
  return await downloadSingleAsset(target, asset, fetchFn, signal)
}

async function downloadSingleAsset(
  target: string,
  asset: PinnedModelAsset,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  let existingType: 'file' | 'other' | 'missing' = 'missing'
  try {
    existingType = (await stat(target)).isFile() ? 'file' : 'other'
  } catch (_missingAsset) {
    // Missing asset will be downloaded on first use below.
    existingType = 'missing'
  }
  if (existingType === 'file') {
    const digest = await sha256File(target)
    if (digest === asset.sha256) return target
    await rm(target, { force: true, maxRetries: 3 })
  } else if (existingType === 'other') {
    await rm(target, { recursive: true, force: true, maxRetries: 3 })
  }

  const part = `${target}.part-${process.pid}-${Date.now()}-${randomUUID()}`
  try {
    const response = await fetchFn(asset.url, signal === undefined ? undefined : { signal })
    if (!response.ok || response.body === null) {
      throw new AudioError(
        `failed to download audio model "${asset.name}": HTTP ${response.status}`,
        'AUDIO_MODEL_DOWNLOAD_FAILED',
      )
    }
    const readable = Readable.fromWeb(response.body as WebReadableStream)
    if (signal === undefined) {
      await pipeline(readable, createWriteStream(part))
    } else {
      await pipeline(readable, createWriteStream(part), { signal })
    }
    const actual = await sha256File(part)
    if (actual !== asset.sha256) {
      await rm(part, { force: true, maxRetries: 3 })
      throw new AudioError(
        `checksum mismatch for "${asset.name}": expected ${asset.sha256}, got ${actual}`,
        'AUDIO_MODEL_CHECKSUM_MISMATCH',
      )
    }
    await rename(part, target)
    return target
  } catch (error: unknown) {
    await rm(part, { force: true, maxRetries: 3 }).catch(() => {
      // Best-effort cleanup of a partial download before rethrowing the primary failure.
    })
    if (error instanceof AudioError) throw error
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
    throw new AudioError(
      `failed to download audio model "${asset.name}": ${error instanceof Error ? error.message : String(error)}`,
      'AUDIO_MODEL_DOWNLOAD_FAILED',
      { cause: error },
    )
  }
}

function coerceError(value: unknown): Error {
  if (value instanceof Error) return value
  return /* plain-error: Wrap non-Error abort reason or rejection for Error-only promise rejection. */ new Error(String(value))
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) {
    return Promise.reject(coerceError(signal.reason))
  }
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

async function ensureSingleAsset(
  cacheDir: string,
  asset: PinnedModelAsset,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  const target = join(cacheDir, asset.name)
  const key = resolve(target)
  for (;;) {
    signal?.throwIfAborted()
    const existing = inFlightAssets.get(key)
    if (existing !== undefined) {
      try {
        return await raceWithAbort(existing, signal)
      } catch (error: unknown) {
        // If another caller's AbortSignal cancelled the shared download while ours did not, retry cleanly.
        if (!signal?.aborted && error instanceof Error && error.name === 'AbortError') continue
        throw error
      }
    }
    const task = downloadPatiently(target, asset, fetchFn, signal).finally(() => {
      if (inFlightAssets.get(key) === task) inFlightAssets.delete(key)
    })
    inFlightAssets.set(key, task)
    return await raceWithAbort(task, signal)
  }
}

/**
 * Ensure the model that names sounds.
 * @param cacheDir - directory storing downloaded model assets.
 * @param options - fetch seam and abort signal.
 * @returns verified local paths of the model and its labels.
 */
export async function ensureSoundTagger(
  cacheDir: string, options: Pick<EnsureAudioModelsOptions, 'fetchFn' | 'signal'> = {},
): Promise<{ readonly model: string; readonly labels: string }> {
  await mkdir(cacheDir, { recursive: true })
  const get = (asset: PinnedModelAsset): Promise<string> =>
    ensureSingleAsset(cacheDir, asset, options.fetchFn ?? globalThis.fetch, options.signal)
  const [model, labels] = await Promise.all([get(SOUND_TAGGER_ASSETS.model), get(SOUND_TAGGER_ASSETS.labels)])
  return { model, labels }
}

/**
 * Ensure the speech detector alone, for a recognizer that brings its own model.
 * @param cacheDir - directory storing downloaded model assets.
 * @param options - optional asset overrides, fetch seam, and abort signal.
 * @returns verified local path of the Silero VAD model.
 */
export async function ensureVadModel(cacheDir: string, options: EnsureAudioModelsOptions = {}): Promise<string> {
  await mkdir(cacheDir, { recursive: true })
  return await ensureSingleAsset(cacheDir, (options.assets ?? WHISPER_TINY_ASSETS).vad, options.fetchFn ?? globalThis.fetch, options.signal)
}

/**
 * Ensure all pinned Whisper tiny + Silero VAD model files exist under `cacheDir`
 * and match their expected SHA-256 digests, downloading any missing files on first use.
 * @param cacheDir - directory storing downloaded model assets.
 * @param options - optional asset overrides, fetch seam, and abort signal.
 * @returns verified local paths for encoder, decoder, tokens, and VAD.
 */
export async function ensureAudioModels(
  cacheDir: string,
  options: EnsureAudioModelsOptions = {},
): Promise<VerifiedAudioModelPaths> {
  await mkdir(cacheDir, { recursive: true })
  const assets = options.assets ?? WHISPER_TINY_ASSETS
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const settled = await Promise.allSettled([
    ensureSingleAsset(cacheDir, assets.encoder, fetchFn, options.signal),
    ensureSingleAsset(cacheDir, assets.decoder, fetchFn, options.signal),
    ensureSingleAsset(cacheDir, assets.tokens, fetchFn, options.signal),
    ensureSingleAsset(cacheDir, assets.vad, fetchFn, options.signal),
  ])
  const rejected = settled.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected')
  if (rejected !== undefined) throw rejected.reason
  const [encoder, decoder, tokens, vad] = settled.map(entry => (entry as PromiseFulfilledResult<string>).value)
  return {
    encoder: encoder as string,
    decoder: decoder as string,
    tokens: tokens as string,
    vad: vad as string,
  }
}
