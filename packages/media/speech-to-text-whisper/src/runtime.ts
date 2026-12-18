/** Verified runtime assets and managed download preparation for local Whisper transcription. */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, readFileSync } from 'node:fs'
import { access, mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import type { Context } from '@hackdevcode/cordis'
import type { SpeechPreparationState } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import { timeoutOf } from '@hackdevcode/dsh-timeout'
import type { Config, WhisperModelVariant } from './config.ts'
import { classifyDownloadFailure, SpeechDownloadError } from './download-error.ts'
import { SpeechWhisperError } from './error.ts'
import { orderModelSources } from './model-sources.ts'

/** Release-pinned downloadable file verified by exact byte length and SHA-256 digest. */
export interface Asset {
  readonly name: string
  readonly url: string
  readonly sha256: string
  readonly bytes: number
}

/** Pinned Whisper model bundle (encoder, decoder, tokens, and upstream license). */
export interface WhisperModelAssets {
  readonly license: string
  readonly encoder: Asset
  readonly decoder: Asset
  readonly tokens: Asset
}

/** Complete asset lockfile structure loaded from `runtime/assets.json`. */
export interface RuntimeLock {
  readonly models: Readonly<Record<WhisperModelVariant, WhisperModelAssets>>
  readonly vad: Asset
}

/** Prepared model and process paths, private to the local Whisper provider. */
export interface RuntimePaths {
  readonly encoder: string
  readonly decoder: string
  readonly tokens: string
  readonly vad: string
  readonly worker: string
}

/**
 * Load the bundled pinned asset manifest from `runtime/assets.json`.
 * @returns parsed lockfile containing all Whisper variants and Silero VAD v5.
 */
export function loadRuntimeLock(): RuntimeLock {
  return JSON.parse(readFileSync(new URL('../runtime/assets.json', import.meta.url), 'utf8')) as RuntimeLock
}

/**
 * Compute estimated disk/memory footprint for a Whisper model variant.
 * @param variant - configured Whisper model variant.
 * @returns recommended disk and memory estimates in bytes.
 */
export function estimateVariantBytes(variant: WhisperModelVariant): { readonly diskBytes: number; readonly memoryBytes: number } {
  const lock = loadRuntimeLock()
  const entry = lock.models[variant]
  const raw = entry.encoder.bytes + entry.decoder.bytes + entry.tokens.bytes + lock.vad.bytes
  return {
    diskBytes: Math.ceil(raw * 1.15),
    memoryBytes: Math.ceil(raw * 1.4),
  }
}

async function matchesAsset(path: string, asset: Asset, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  try {
    const info = await stat(path)
    if (!info.isFile()) {
      throw new SpeechWhisperError(`Speech asset is not a regular file: ${path}`, 'SPEECH_WHISPER_VERIFICATION_FAILED')
    }
    if (info.size !== asset.bytes) return false
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(path, { signal })) digest.update(chunk as Buffer)
    return digest.digest('hex') === asset.sha256
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

function resolveRuntime(config: Config, lockOverride?: RuntimeLock): { lock: RuntimeLock; modelRoot: string; paths: RuntimePaths } {
  const supported = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']
  if (!supported.includes(`${process.platform}-${process.arch}`)) {
    throw new SpeechWhisperError(
      `Local speech is unavailable for ${process.platform}-${process.arch}`,
      'SPEECH_WHISPER_UNSUPPORTED_PLATFORM',
    )
  }
  const lock = lockOverride ?? loadRuntimeLock()
  const entry = lock.models[config.model]
  const modelRoot = config.modelDirectory ?? join(config.dataRoot, 'models', `whisper-${config.model}`)
  const paths: RuntimePaths = {
    encoder: join(modelRoot, entry.encoder.name),
    decoder: join(modelRoot, entry.decoder.name),
    tokens: join(modelRoot, entry.tokens.name),
    vad: config.vadModelPath ?? join(config.dataRoot, 'models', 'silero-v5', lock.vad.name),
    /* v8 ignore next -- built worker resolution is exercised by real Node and Electron process smokes */
    worker: fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url)),
  }
  return { lock, modelRoot, paths }
}

async function verifyRuntime(config: Config, paths: RuntimePaths, lock: RuntimeLock, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  try {
    await Promise.all([paths.encoder, paths.decoder, paths.tokens, paths.vad].map(path => access(path)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
  const entry = lock.models[config.model]
  const verified: readonly (readonly [string, Asset])[] = [
    ...config.modelDirectory === undefined
      ? [[paths.encoder, entry.encoder], [paths.decoder, entry.decoder], [paths.tokens, entry.tokens]] as const
      : [],
    ...config.vadModelPath === undefined ? [[paths.vad, lock.vad]] as const : [],
  ]
  for (const [path, asset] of verified) {
    if (!await matchesAsset(path, asset, signal)) return false
  }
  signal.throwIfAborted()
  return true
}

/**
 * Inspect existing models without downloading, writing files or starting the worker.
 * @param config - model paths and selected Whisper variant.
 * @param signal - provider cancellation or inspection deadline.
 * @param lockOverride - optional lockfile override for deterministic tests.
 * @returns cached paths when all files exist and managed assets match their pinned size and hash; otherwise undefined.
 */
export async function inspectRuntime(
  config: Config,
  signal: AbortSignal,
  lockOverride?: RuntimeLock,
): Promise<RuntimePaths | undefined> {
  const { lock, paths } = resolveRuntime(config, lockOverride)
  return await verifyRuntime(config, paths, lock, signal) ? paths : undefined
}

/**
 * Download into a unique partial file, verify exact byte length and SHA-256, then publish atomically.
 * @param asset - pinned release identity.
 * @param root - provider-owned cache directory.
 * @param signal - preparation cancellation.
 * @param report - Host-owned progress publisher.
 * @returns verified local file path; failures carry localized-UI diagnostics through {@link SpeechDownloadError}.
 */
export async function downloadAsset(
  asset: Asset,
  root: string,
  signal: AbortSignal,
  report: (state: SpeechPreparationState) => void = () => {},
): Promise<string> {
  signal.throwIfAborted()
  const destination = join(root, asset.name)
  const partial = `${destination}.${randomUUID()}.part`
  let source = new URL(asset.url).origin
  try {
    await mkdir(root, { recursive: true })
    if (await matchesAsset(destination, asset, signal)) return destination
    try {
      const response = await fetch(asset.url, { signal })
      source = new URL(response.url || asset.url).origin
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new SpeechDownloadError({ resource: asset.name, source, reason: 'http', status: response.status })
      }
      const digest = createHash('sha256')
      let completedBytes = 0
      const publish = (): void => {
        report({ phase: 'downloading', resource: asset.name, completedBytes, totalBytes: asset.bytes })
      }
      publish()
      const hashing = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          completedBytes += chunk.length
          if (completedBytes > asset.bytes) {
            callback(new SpeechDownloadError({ resource: asset.name, source, reason: 'integrity' }))
            return
          }
          digest.update(chunk)
          publish()
          callback(null, chunk)
        },
      })
      await pipeline(response.body, hashing, createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal })
      if (completedBytes !== asset.bytes || digest.digest('hex') !== asset.sha256) {
        throw new SpeechDownloadError({ resource: asset.name, source, reason: 'integrity' })
      }
      signal.throwIfAborted()
      await rename(partial, destination)
      return destination
    } finally {
      await rm(partial, { force: true })
    }
  } catch (error) {
    const timedOut = timeoutOf(signal)
    if ((signal.aborted && !timedOut) || error instanceof SpeechDownloadError) throw error
    throw new SpeechDownloadError({
      resource: asset.name,
      source,
      ...timedOut ? { reason: 'timeout' } : classifyDownloadFailure(error),
    }, { cause: error })
  }
}

/**
 * Resolve the bundled native runtime and prepare verified Whisper + Silero VAD v5 ONNX models on demand.
 * @param _ctx - Host context owning the preparation task.
 * @param config - model paths, variant, and download source policy.
 * @param signal - preparation cancellation or deadline.
 * @param report - Host-owned progress publisher.
 * @param lockOverride - optional lockfile override for deterministic tests.
 * @returns verified model and worker paths.
 */
export async function prepareRuntime(
  _ctx: Context,
  config: Config,
  signal: AbortSignal,
  report: (state: SpeechPreparationState) => void = () => {},
  lockOverride?: RuntimeLock,
): Promise<RuntimePaths> {
  const { lock, modelRoot, paths } = resolveRuntime(config, lockOverride)
  const entry = lock.models[config.model]
  const download = async (asset: Asset, root: string, step: 'model' | 'vad'): Promise<void> => {
    if (await matchesAsset(join(root, asset.name), asset, signal)) return
    const origins = config.modelOrigin === undefined ? config.modelOrigins : [config.modelOrigin]
    const urls = await orderModelSources(asset.url, origins, config.modelProbeTimeoutMs, signal)
    for (const [index, url] of urls.entries()) {
      try {
        await downloadAsset({ ...asset, url }, root, signal, (state) => { report({ ...state, step }) })
        return
      } catch (error) {
        if (
          signal.aborted
          || !(error instanceof SpeechDownloadError)
          || error.download.reason === 'storage'
          || error.download.reason === 'unknown'
          || index === urls.length - 1
        ) {
          throw error
        }
      }
    }
  }
  if (config.modelDirectory === undefined) {
    report({ phase: 'checking', step: 'model', startedAt: Date.now() })
    await download(entry.encoder, modelRoot, 'model')
    await download(entry.decoder, modelRoot, 'model')
    await download(entry.tokens, modelRoot, 'model')
  }
  if (config.vadModelPath === undefined) {
    report({ phase: 'checking', step: 'vad', startedAt: Date.now() })
    await download(lock.vad, join(config.dataRoot, 'models', 'silero-v5'), 'vad')
  }
  report({ phase: 'checking', step: 'verify', startedAt: Date.now() })
  if (!await verifyRuntime(config, paths, lock, signal)) {
    throw new SpeechWhisperError(
      'Speech model verification failed: missing or corrupted Whisper model files',
      'SPEECH_WHISPER_VERIFICATION_FAILED',
    )
  }
  return paths
}
