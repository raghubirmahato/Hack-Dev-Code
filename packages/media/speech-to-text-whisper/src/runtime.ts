/** Verified runtime assets and managed download preparation for local Whisper transcription. */
import { createHash, randomUUID, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream, readFileSync } from 'node:fs'
import { access, appendFile, mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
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
import type { IndicLanguage } from './indic.ts'
import { orderModelSources } from './model-sources.ts'

/** Release-pinned downloadable file verified by exact byte length and SHA-256 digest. */
export interface Asset {
  readonly name: string
  readonly url: string
  readonly sha256: string
  readonly bytes: number
  /**
   * Bytes in base64 added behind the verified download. An ONNX file is a protobuf message, so entries appended to it
   * join its metadata; the recognizer needs three that the published Hindi and Nepali files lack.
   */
  readonly suffix?: string
}

/** A pinned CTC model of one language. */
export interface IndicModelAssets {
  readonly license: string
  readonly model: Asset
  readonly tokens: Asset
}

/** Pinned tinyasr files: two recognition models, language identification and voice detection. */
export interface TinyModelAssets {
  readonly license: string
  readonly english: Asset
  readonly hindi: Asset
  readonly language: Asset
  readonly vad: Asset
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
  /** Whisper tiny, used by `fastEnglish` to transcribe English and identify other languages; absent in older locks. */
  readonly router?: WhisperModelAssets
  /** tinyasr models, gzipped as published; absent in older locks. The module that runs them ships with this package. */
  readonly tiny?: TinyModelAssets
  /** One model each for Hindi and Nepali; absent in older locks. */
  readonly indic?: Readonly<Record<IndicLanguage, IndicModelAssets>>
  readonly vad: Asset
}

/** Prepared model and process paths, private to the local Whisper provider. */
export interface RuntimePaths {
  readonly encoder: string
  readonly decoder: string
  readonly tokens: string
  readonly vad: string
  readonly worker: string
  /** Whisper tiny files when the fast English route is on. */
  readonly routerEncoder?: string | undefined
  readonly routerDecoder?: string | undefined
  readonly routerTokens?: string | undefined
  /** tinyasr files, all five or none. */
  readonly tinyWasm?: string | undefined
  readonly tinyEnglish?: string | undefined
  readonly tinyHindi?: string | undefined
  readonly tinyLanguage?: string | undefined
  readonly tinyVad?: string | undefined
  /** Hindi and Nepali model files; the Hindi ones may be absent when tinyasr hears Hindi. */
  readonly indicHiModel?: string | undefined
  readonly indicHiTokens?: string | undefined
  readonly indicNeModel?: string | undefined
  readonly indicNeTokens?: string | undefined
}

/** The tinyasr files among the runtime paths. */
export type TinyRuntimePaths = Pick<RuntimePaths, 'tinyWasm' | 'tinyEnglish' | 'tinyHindi' | 'tinyLanguage' | 'tinyVad'>

/** The Hindi and Nepali files among the runtime paths. */
export type IndicPaths = Pick<RuntimePaths, 'indicHiModel' | 'indicHiTokens' | 'indicNeModel' | 'indicNeTokens'>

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
 * @param fastEnglish - whether the Whisper tiny fast English route is on; its files count only then.
 * @returns recommended disk and memory estimates in bytes.
 */
export function estimateVariantBytes(
  variant: WhisperModelVariant,
  fastEnglish = false,
): { readonly diskBytes: number; readonly memoryBytes: number } {
  const lock = loadRuntimeLock()
  const entry = lock.models[variant]
  const tiny = fastEnglish ? lock.router : undefined
  const router = tiny === undefined ? 0 : tiny.encoder.bytes + tiny.decoder.bytes + tiny.tokens.bytes
  const raw = entry.encoder.bytes + entry.decoder.bytes + entry.tokens.bytes + lock.vad.bytes + router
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
    const suffix = Buffer.from(asset.suffix ?? '', 'base64')
    if (info.size !== asset.bytes + suffix.length) return false
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(path, { signal, end: asset.bytes - 1 })) digest.update(chunk as Buffer)
    if (digest.digest('hex') !== asset.sha256) return false
    if (suffix.length === 0) return true
    const tail: Buffer[] = []
    for await (const chunk of createReadStream(path, { signal, start: asset.bytes })) tail.push(chunk as Buffer)
    return Buffer.concat(tail).equals(suffix)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

/** Directory holding the Whisper tiny files of the fast English route. */
function routerRoot(config: Config): string {
  return join(config.dataRoot, 'models', 'whisper-tiny')
}

/** Fast English route files, when it is on and the lock pins them; a custom model directory turns it off. */
function routerPaths(config: Config, lock: RuntimeLock): Pick<RuntimePaths, 'routerEncoder' | 'routerDecoder' | 'routerTokens'> {
  if (!config.fastEnglish || lock.router === undefined || config.modelDirectory !== undefined) return {}
  const root = routerRoot(config)
  return {
    routerEncoder: join(root, lock.router.encoder.name),
    routerDecoder: join(root, lock.router.decoder.name),
    routerTokens: join(root, lock.router.tokens.name),
  }
}

/** Directory holding the tinyasr models. */
function tinyRoot(config: Config): string {
  return join(config.dataRoot, 'models', 'tinyasr')
}

/** Languages tinyasr's route covers, Nepali through its own model. */
const TINY_ROUTE_LANGUAGES: ReadonlySet<string> = new Set(['en', 'hi', 'ne'])

/** Whether tinyasr is the recognizer of this configuration once its files are here. */
function wantsTiny(config: Config, lock: RuntimeLock): boolean {
  const allowed = config.languageCandidates
  return config.tinyModels && lock.tiny !== undefined && config.modelDirectory === undefined
    && allowed.length === TINY_ROUTE_LANGUAGES.size && allowed.every(code => TINY_ROUTE_LANGUAGES.has(code))
}

/**
 * Whether tinyasr is to be fetched and used under this configuration.
 * @param config - languages and switches.
 * @param lockOverride - optional lock for tests.
 * @returns true when English, Hindi and Nepali are the languages to choose from.
 */
export function usesTiny(config: Config, lockOverride?: RuntimeLock): boolean {
  return wantsTiny(config, lockOverride ?? loadRuntimeLock())
}

/** The tinyasr downloads paired with their pins, by the name of their runtime path; empty when tinyasr is off. */
function tinyAssets(config: Config, lock: RuntimeLock): readonly (readonly [keyof TinyRuntimePaths, Asset])[] {
  if (lock.tiny === undefined || !wantsTiny(config, lock)) return []
  const { english, hindi, language, vad } = lock.tiny
  return [['tinyEnglish', english], ['tinyHindi', hindi], ['tinyLanguage', language], ['tinyVad', vad]]
}

/** All tinyasr paths, or an empty object when it is off or any file is missing or does not match its pin. */
async function verifiedTiny(config: Config, lock: RuntimeLock, signal: AbortSignal): Promise<TinyRuntimePaths> {
  const assets = tinyAssets(config, lock)
  if (assets.length === 0) return {}
  const found: { -readonly [K in keyof TinyRuntimePaths]: TinyRuntimePaths[K] } = {
    tinyWasm: fileURLToPath(new URL('../runtime/tinyasr/tinyasr.wasm', import.meta.url)),
  }
  for (const [name, asset] of assets) {
    const path = join(tinyRoot(config), asset.name)
    if (!await matchesAsset(path, asset, signal)) return {}
    found[name] = path
  }
  return found
}

/**
 * Fetch the tinyasr models in the background; what is installed keeps transcribing meanwhile.
 * @param config - origins and languages.
 * @param signal - cancellation.
 * @param lockOverride - optional lock for tests.
 * @returns the paths once all files are present and verified, or undefined when tinyasr is off.
 */
export async function prepareTiny(config: Config, signal: AbortSignal, lockOverride?: RuntimeLock): Promise<TinyRuntimePaths | undefined> {
  const { lock } = resolveRuntime(config, lockOverride)
  const assets = tinyAssets(config, lock)
  if (assets.length === 0) return undefined
  await Promise.all(assets.map(async ([, asset]) => { await downloadPinned(config, asset, tinyRoot(config), signal, () => {}) }))
  const verified = await verifiedTiny(config, lock, signal)
  return verified.tinyEnglish === undefined ? undefined : verified
}

/** The optional models that are here. tinyasr replaces Whisper tiny, which then is not loaded at all. */
async function withOptionalModels(config: Config, paths: RuntimePaths, lock: RuntimeLock, signal: AbortSignal): Promise<RuntimePaths> {
  const tiny = await verifiedTiny(config, lock, signal)
  const indic = await verifiedIndic(config, lock, signal, tiny.tinyEnglish !== undefined)
  if (tiny.tinyEnglish === undefined) return { ...await withVerifiedRouter(paths, lock, signal), ...indic }
  const { routerEncoder: _encoder, routerDecoder: _decoder, routerTokens: _tokens, ...mainOnly } = paths
  return { ...mainOnly, ...tiny, ...indic }
}

/** Directory holding the Hindi and Nepali files. */
function indicRoot(config: Config): string {
  return join(config.dataRoot, 'models', 'indicconformer')
}

/** Whether Hindi or Nepali can come up at all under this configuration. */
function wantsIndic(config: Config): boolean {
  const allowed = config.languageCandidates
  return config.indicModels && config.modelDirectory === undefined && (allowed.length === 0 || allowed.includes('hi') || allowed.includes('ne'))
}

/**
 * The Hindi and Nepali files paired with their pins, by the name of their runtime path; empty when they are off. Once
 * tinyasr is here it hears Hindi better, so only Nepali still needs a model of its own.
 */
function indicAssets(config: Config, lock: RuntimeLock, withTiny: boolean): readonly (readonly [keyof IndicPaths, Asset])[] {
  if (!wantsIndic(config) || lock.indic === undefined) return []
  const { hi, ne } = lock.indic
  if (withTiny) return [['indicNeModel', ne.model], ['indicNeTokens', ne.tokens]]
  return [['indicHiModel', hi.model], ['indicHiTokens', hi.tokens], ['indicNeModel', ne.model], ['indicNeTokens', ne.tokens]]
}

/**
 * The Hindi and Nepali files on disk. They are optional like the fast English route: without them Whisper transcribes
 * these languages too.
 * @param config - data directory and languages.
 * @param lock - pinned assets.
 * @param signal - cancellation.
 * @param withTiny - tinyasr is installed.
 * @returns the needed paths, or an empty object when any file is missing or does not match its pin.
 */
async function verifiedIndic(config: Config, lock: RuntimeLock, signal: AbortSignal, withTiny: boolean): Promise<IndicPaths> {
  const found: { -readonly [K in keyof IndicPaths]: IndicPaths[K] } = {}
  for (const [name, asset] of indicAssets(config, lock, withTiny)) {
    const path = join(indicRoot(config), asset.name)
    if (!await matchesAsset(path, asset, signal)) return {}
    found[name] = path
  }
  return found
}

/**
 * Whether the Hindi and Nepali models were asked for before but are not all here, as after closing the app meanwhile.
 * @param config - where the models are kept.
 * @returns true when their folder holds anything.
 */
export async function indicBegun(config: Config): Promise<boolean> {
  try {
    return (await readdir(indicRoot(config))).length > 0
  } catch (_noSuchFolder) {
    return false
  }
}

/**
 * Fetch the Hindi and Nepali models in the background, so that nobody waits for them and an existing install gains them.
 * @param config - origins and languages.
 * @param signal - cancellation.
 * @param lockOverride - optional lock for tests.
 * @returns the paths once all files are present and verified, or undefined when these models are off.
 */
export async function prepareIndic(config: Config, signal: AbortSignal, lockOverride?: RuntimeLock): Promise<IndicPaths | undefined> {
  const { lock } = resolveRuntime(config, lockOverride)
  const withTiny = (await verifiedTiny(config, lock, signal)).tinyEnglish !== undefined
  const assets = indicAssets(config, lock, withTiny)
  if (assets.length === 0) return undefined
  for (const [, asset] of assets) await downloadPinned(config, asset, indicRoot(config), signal, () => {})
  const verified = await verifiedIndic(config, lock, signal, withTiny)
  return verified.indicNeModel === undefined ? undefined : verified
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
    ...routerPaths(config, lock),
  }
  return { lock, modelRoot, paths }
}

/** The fast English route's files paired with their pinned assets, when it is on. */
function routerAssets(paths: RuntimePaths, lock: RuntimeLock): readonly (readonly [string, Asset])[] {
  const { routerEncoder, routerDecoder, routerTokens } = paths
  if (routerEncoder === undefined || routerDecoder === undefined || routerTokens === undefined || lock.router === undefined) return []
  return [[routerEncoder, lock.router.encoder], [routerDecoder, lock.router.decoder], [routerTokens, lock.router.tokens]]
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
 * Download one pinned asset unless a matching copy exists, trying each reachable origin in order.
 * @param config - origin settings.
 * @param asset - pinned file.
 * @param root - destination directory.
 * @param signal - cancellation.
 * @param report - download progress.
 */
async function downloadPinned(
  config: Config,
  asset: Asset,
  root: string,
  signal: AbortSignal,
  report: (state: SpeechPreparationState) => void,
): Promise<void> {
  if (await matchesAsset(join(root, asset.name), asset, signal)) return
  const origins = config.modelOrigin === undefined ? config.modelOrigins : [config.modelOrigin]
  const urls = await orderModelSources(asset.url, origins, config.modelProbeTimeoutMs, signal)
  for (const [index, url] of urls.entries()) {
    try {
      await downloadAsset({ ...asset, url }, root, signal, report)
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

/**
 * Fetch the fast English route's files for an install whose main model is already prepared, so an existing install
 * gains the route without a new preparation. Runs in the background; the main model keeps working meanwhile.
 * @param config - selected variant and origins.
 * @param signal - cancellation.
 * @param lockOverride - optional lock for tests.
 * @returns the router paths once all three files are present and verified, or undefined when the route is off.
 */
export async function prepareRouter(
  config: Config,
  signal: AbortSignal,
  lockOverride?: RuntimeLock,
): Promise<Pick<RuntimePaths, 'routerEncoder' | 'routerDecoder' | 'routerTokens'> | undefined> {
  const { lock, paths } = resolveRuntime(config, lockOverride)
  if (lock.router === undefined || paths.routerEncoder === undefined) return undefined
  for (const asset of [lock.router.encoder, lock.router.decoder, lock.router.tokens]) {
    await downloadPinned(config, asset, routerRoot(config), signal, () => {})
  }
  const verified = await withVerifiedRouter(paths, lock, signal)
  if (verified.routerEncoder === undefined) return undefined
  return { routerEncoder: verified.routerEncoder, routerDecoder: verified.routerDecoder, routerTokens: verified.routerTokens }
}

/**
 * Keep the fast English route only when its files are present and match their pins. It is optional: without it the
 * main model transcribes everything, so an install that predates it, or a failed tiny download, still works.
 * @param paths - resolved paths, possibly with router files.
 * @param lock - pinned assets.
 * @param signal - cancellation.
 * @returns paths with the router files, or without them when any is missing or does not match.
 */
async function withVerifiedRouter(paths: RuntimePaths, lock: RuntimeLock, signal: AbortSignal): Promise<RuntimePaths> {
  const assets = routerAssets(paths, lock)
  if (assets.length === 0) return paths
  for (const [path, asset] of assets) {
    if (!await matchesAsset(path, asset, signal)) {
      const { routerEncoder: _encoder, routerDecoder: _decoder, routerTokens: _tokens, ...mainOnly } = paths
      return mainOnly
    }
  }
  return paths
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
  if (!await verifyRuntime(config, paths, lock, signal)) return undefined
  return await withOptionalModels(config, paths, lock, signal)
}

/** How long a partial file must have been left alone before another download takes it over; a live one grows all the time. */
const ABANDONED_MS = 15_000

/** The partial files of one asset that no download writes any more. */
async function abandonedPartials(root: string, asset: Asset): Promise<{ path: string; size: number }[]> {
  const found: { path: string; size: number }[] = []
  for (const name of await readdir(root)) {
    if (!name.startsWith(`${asset.name}.`) || !name.endsWith('.part')) continue
    const path = join(root, name)
    const info = await stat(path).catch((_gone: unknown) => undefined)
    if (info !== undefined && Date.now() - info.mtimeMs >= ABANDONED_MS) found.push({ path, size: info.size })
  }
  return found.sort((left, right) => right.size - left.size)
}

/** Delete what interrupted downloads of a finished file left behind. */
async function removeAbandoned(root: string, asset: Asset): Promise<void> {
  for (const { path } of await abandonedPartials(root, asset)) await rm(path, { force: true })
}

/**
 * Take over what an interrupted download of the same file left behind. Renaming makes it this download's own, so that
 * the app and the background service, which share the folder, never write one file together.
 * @param root - the folder of the finished file.
 * @param asset - the file being downloaded.
 * @param partial - this download's own partial file.
 * @param digest - receives the bytes already there.
 * @returns how many bytes are there.
 */
async function resumePartial(root: string, asset: Asset, partial: string, digest: Hash, signal: AbortSignal): Promise<number> {
  for (const { path, size } of await abandonedPartials(root, asset)) {
    if (size === 0 || size >= asset.bytes) {
      await rm(path, { force: true })
      continue
    }
    try {
      await rename(path, partial)
    } catch (_takenByAnotherDownload) {
      continue
    }
    await utimes(partial, new Date(), new Date())
    let length = 0
    for await (const chunk of createReadStream(partial, { signal })) {
      digest.update(chunk as Buffer)
      length += (chunk as Buffer).length
    }
    return length
  }
  return 0
}

/**
 * Download into a unique partial file, verify exact byte length and SHA-256, then publish atomically. An interrupted
 * download leaves its partial file, and the next one goes on from there.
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
    let keepPartial = false
    try {
      let digest = createHash('sha256')
      let completedBytes = await resumePartial(root, asset, partial, digest, signal)
      keepPartial = true
      const response = await fetch(asset.url, { signal, ...completedBytes === 0 ? {} : { headers: { range: `bytes=${completedBytes}-` } } })
      source = new URL(response.url || asset.url).origin
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        keepPartial = response.status >= 500
        throw new SpeechDownloadError({ resource: asset.name, source, reason: 'http', status: response.status })
      }
      const resumed = completedBytes > 0 && response.status === 206
      if (!resumed) {
        // A server without ranges sends the whole file again.
        digest = createHash('sha256')
        completedBytes = 0
        await rm(partial, { force: true })
      }
      const publish = (): void => {
        report({ phase: 'downloading', resource: asset.name, completedBytes, totalBytes: asset.bytes })
      }
      publish()
      const hashing = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          completedBytes += chunk.length
          if (completedBytes > asset.bytes) {
            keepPartial = false
            callback(new SpeechDownloadError({ resource: asset.name, source, reason: 'integrity' }))
            return
          }
          digest.update(chunk)
          publish()
          callback(null, chunk)
        },
      })
      await pipeline(response.body, hashing, createWriteStream(partial, { flags: resumed ? 'a' : 'wx', mode: 0o600 }), { signal })
      keepPartial = false
      if (completedBytes !== asset.bytes || digest.digest('hex') !== asset.sha256) {
        throw new SpeechDownloadError({ resource: asset.name, source, reason: 'integrity' })
      }
      if (asset.suffix !== undefined) await appendFile(partial, Buffer.from(asset.suffix, 'base64'))
      signal.throwIfAborted()
      await rename(partial, destination)
      await removeAbandoned(root, asset)
      return destination
    } finally {
      if (!keepPartial) await rm(partial, { force: true })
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
    await downloadPinned(config, asset, root, signal, (state) => { report({ ...state, step }) })
  }
  if (config.modelDirectory === undefined) {
    report({ phase: 'checking', step: 'model', startedAt: Date.now() })
    await download(entry.encoder, modelRoot, 'model')
    await download(entry.decoder, modelRoot, 'model')
    await download(entry.tokens, modelRoot, 'model')
    // tinyasr and, without it, the fast English route are optional; the main model alone transcribes every language, so
    // a failed download leaves recognition working and the next start retries it. Cancellation still stops here. Every
    // download is waited for: one that went on would report its progress over the finished preparation.
    const optional = async (assets: readonly Asset[], root: string): Promise<boolean> => {
      const results = await Promise.allSettled(assets.map(asset => download(asset, root, 'model')))
      signal.throwIfAborted()
      return results.length > 0 && results.every(result => result.status === 'fulfilled')
    }
    const tiny = await optional(tinyAssets(config, lock).map(([, asset]) => asset), tinyRoot(config))
    if (!tiny && paths.routerEncoder !== undefined && lock.router !== undefined) {
      await optional([lock.router.encoder, lock.router.decoder, lock.router.tokens], routerRoot(config))
    }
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
  return await withOptionalModels(config, paths, lock, signal)
}
