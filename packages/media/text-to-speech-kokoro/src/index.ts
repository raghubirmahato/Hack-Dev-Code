/**
 * Local offline Kokoro-82M (Apache-2.0) text-to-speech provider backed by `sherpa-onnx-node`.
 * Works with zero cloud accounts or API keys configured, downloading its pinned SHA-256 model
 * archive lazily on first synthesis.
 * @module @hackdevcode/dsh-text-to-speech-kokoro
 */

import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { brandString } from '@hackdevcode/dsh-brand'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { PreparationBackoff, SpeechSynthesisError } from '@hackdevcode/dsh-text-to-speech'
import type { SynthesisInput, SynthesisProviderId, VoiceState } from '@hackdevcode/dsh-text-to-speech/types'
import {
  ensureKokoroModel,
  isKokoroInstalled,
  type EnsureKokoroOptions,
  type VerifiedKokoroModelPaths,
} from './assets.ts'

export {
  ensureKokoroModel,
  KOKORO_EN_V019_ARCHIVE,
  sha256File,
  validateArchiveEntries,
  type EnsureKokoroOptions,
  type PinnedKokoroArchive,
  type VerifiedKokoroModelPaths,
} from './assets.ts'

/** Cordis plugin name. */
export const name = 'text-to-speech-kokoro'

/** Required Host service. */
export const inject = ['textToSpeech']

/** Output sample rate of Kokoro-82M v0.19. */
export const KOKORO_SAMPLE_RATE = 24_000

/** Longest single utterance accepted per synthesis call. */
const MAX_CHARACTERS = 5_000

/** Bytes per 200ms frame of 24 kHz mono 16-bit PCM. */
const CHUNK_BYTES = KOKORO_SAMPLE_RATE * 2 / 5

/** English speaker voices shipped in `kokoro-en-v0_19` (speaker ids 0–10). */
export const KOKORO_EN_VOICES: readonly string[] = Object.freeze([
  'af',
  'af_bella',
  'af_nicole',
  'af_sarah',
  'af_sky',
  'am_adam',
  'am_michael',
  'bf_emma',
  'bf_isabella',
  'bm_george',
  'bm_lewis',
])

/** Validated configuration for local Kokoro TTS. */
export interface Config {
  /** Provider id registered with `ctx.textToSpeech`. */
  providerId: string
  /** Directory caching the verified Kokoro model files; defaults to `<home>/text-to-speech/kokoro`. */
  dataRoot?: string
  /** CPU threads used by ONNX Runtime. */
  threads: number
  /** Speaking rate multiplier (0.5–2.0). */
  speed: number
}

/** Configuration schema for local Kokoro TTS. */
export const Config: z<Partial<Config>, Config> = z.object({
  providerId: z.string().min(1).default('kokoro-local').description('Provider id registered on textToSpeech.'),
  dataRoot: z.string().description('Cache folder storing the verified Kokoro ONNX model.'),
  threads: z.natural().min(1).max(16).default(2).description('CPU threads for sherpa-onnx Kokoro inference.'),
  speed: z.number().min(0.5).max(2.0).default(1.0).description('Speaking speed multiplier.'),
})

/** Injectable synthesis backend interface for deterministic Host tests. */
export interface KokoroSynthesizer {
  generate(request: { readonly text: string; readonly sid: number; readonly speed: number }): Promise<{
    readonly samples: Float32Array
    readonly sampleRate: number
  }> | {
    readonly samples: Float32Array
    readonly sampleRate: number
  }
}

/** Optional deterministic test seams accepted by {@link apply}. */
export interface KokoroInternals extends EnsureKokoroOptions {
  readonly synthesizer?: KokoroSynthesizer
}

/** One sentence for the engine; `enableExternalBuffer: false` has it copy the samples into memory of JavaScript. */
interface SherpaSpeechRequest {
  readonly text: string
  readonly sid: number
  readonly speed: number
  readonly enableExternalBuffer: false
}

/** The parts of a `sherpa-onnx-node` `OfflineTts` this provider uses. */
export interface SherpaKokoroTts {
  generate(config: SherpaSpeechRequest): { samples: Float32Array; sampleRate: number }
  /** Synthesizes on the native thread pool, leaving the Host's JavaScript thread free; absent in older builds. */
  generateAsync?(config: SherpaSpeechRequest): Promise<{ samples: Float32Array; sampleRate: number }>
}

interface SherpaTtsModule {
  OfflineTts: (new (config: object) => SherpaKokoroTts) & {
    /** Loads the model on the native thread pool; absent in older builds. */
    createAsync?(config: object): Promise<SherpaKokoroTts>
  }
}

/**
 * Wrap a sherpa-onnx engine so synthesis does not block the Host. With `generateAsync` each sentence is synthesized on
 * the native thread pool, one at a time because the engine handle is shared; the synchronous call that froze the Host
 * for every spoken sentence remains only for builds without it.
 * @param tts - loaded sherpa-onnx `OfflineTts`.
 * @returns the provider's synthesizer.
 */
export function nonBlockingKokoroSynthesizer(tts: SherpaKokoroTts): KokoroSynthesizer {
  let previous: Promise<unknown> = Promise.resolve()
  return {
    generate: (request) => {
      const generateAsync = tts.generateAsync?.bind(tts)
      // Electron, in which the installed app runs, refuses samples in memory that the engine owns.
      const config: SherpaSpeechRequest = { text: request.text, sid: request.sid, speed: request.speed, enableExternalBuffer: false }
      if (generateAsync === undefined) return tts.generate(config)
      const run = previous.then(() => generateAsync(config))
      // The next sentence waits for this one to settle, whether it succeeded or not; the caller handles the failure.
      previous = run.then(() => undefined, () => undefined)
      return run
    },
  }
}

/**
 * Convert normalized `[-1, 1]` Float32 audio samples into headerless signed 16-bit
 * little-endian PCM bytes (`pcm-s16le`), as required by `TextToSpeech`.
 * @param samples - mono Float32 samples.
 * @returns packed `pcm-s16le` bytes.
 */
export function float32ToPcm16le(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(i * 2, clamped < 0 ? Math.round(clamped * 32_768) : Math.round(clamped * 32_767), true)
  }
  return out
}

async function createSherpaKokoroSynthesizer(paths: VerifiedKokoroModelPaths, threads: number): Promise<KokoroSynthesizer> {
  let sherpa: SherpaTtsModule
  try {
    sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as SherpaTtsModule
  } catch (error: unknown) {
    throw new SpeechSynthesisError(
      'service-unavailable',
      'Local Kokoro TTS requires `sherpa-onnx-node`, which is unavailable in this environment',
      { cause: error },
    )
  }
  const ttsConfig = {
    model: {
      kokoro: {
        model: paths.model,
        voices: paths.voices,
        tokens: paths.tokens,
        dataDir: paths.dataDir,
      },
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    maxNumSentences: 1,
  }
  // Loading the model off the Host thread too keeps the first spoken reply from freezing the Host.
  const tts = typeof sherpa.OfflineTts.createAsync === 'function'
    ? await sherpa.OfflineTts.createAsync(ttsConfig)
    : new sherpa.OfflineTts(ttsConfig)
  return nonBlockingKokoroSynthesizer(tts)
}

function coerceError(value: unknown): Error {
  if (value instanceof Error) return value
  return /* plain-error: Wrap non-Error abort reason or rejection for Error-only promise rejection. */ new Error(String(value))
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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

/**
 * Register the offline local Kokoro TTS provider on `ctx.textToSpeech`.
 * No DeepSeek account or cloud credentials are needed.
 * @param ctx - Host context with `textToSpeech`.
 * @param config - validated provider id, cache path, thread count, and speed.
 * @param internals - optional seams for deterministic tests.
 */
export function apply(ctx: Context, config: Config, internals: KokoroInternals = {}): void {
  const dataRoot = config.dataRoot ?? join(resolveDshHome(), 'text-to-speech', 'kokoro')
  let loaded: Promise<KokoroSynthesizer> | undefined
  const backoff = new PreparationBackoff()
  let state: VoiceState = internals.synthesizer === undefined ? 'loading' : 'ready'
  // The download and the model belong to this plugin: a reply that is cut off must not throw away what has arrived.
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort(new DOMException('Kokoro TTS unloaded', 'AbortError')) }, 'text-to-speech-kokoro: preparation')

  const load = async (): Promise<KokoroSynthesizer> => {
    if (internals.synthesizer !== undefined) return internals.synthesizer
    if (loaded !== undefined) return await loaded
    backoff.check()
    const task = ensureKokoroModel(dataRoot, {
      ...internals.archive === undefined ? {} : { archive: internals.archive },
      ...internals.fetchFn === undefined ? {} : { fetchFn: internals.fetchFn },
      ...internals.extractArchive === undefined ? {} : { extractArchive: internals.extractArchive },
      signal: lifetime.signal,
      onDownload: () => { state = 'downloading' },
    })
      .then((paths) => {
        state = 'loading'
        return createSherpaKokoroSynthesizer(paths, config.threads)
      })
      .then((synthesizer) => {
        state = 'ready'
        return synthesizer
      })
      .catch((error: unknown) => {
        state = 'loading'
        backoff.failed()
        if (loaded === task) loaded = undefined
        throw error
      })
    loaded = task
    // Every caller that waits gets the failure; without one it must not end the Host.
    task.catch((_reportedToWaitingCallers: unknown) => undefined)
    return await task
  }

  async function* synthesize(input: SynthesisInput, signal: AbortSignal): AsyncIterable<Uint8Array> {
    signal.throwIfAborted()
    if (input.text.length > MAX_CHARACTERS) {
      throw new SpeechSynthesisError(
        'text-rejected',
        `Kokoro TTS accepts at most ${MAX_CHARACTERS} characters, got ${input.text.length}`,
      )
    }
    const sid = KOKORO_EN_VOICES.indexOf(input.voice)
    if (sid < 0) {
      throw new SpeechSynthesisError(
        'text-rejected',
        `Unsupported Kokoro voice "${input.voice}"; available voices: ${KOKORO_EN_VOICES.join(', ')}`,
      )
    }
    if (input.text.trim().length === 0) return
    const synth = await raceWithAbort(load(), signal)
    signal.throwIfAborted()
    const generated = await raceWithAbort(
      Promise.resolve(synth.generate({ text: input.text, sid, speed: config.speed })),
      signal,
    )
    signal.throwIfAborted()
    const pcm = float32ToPcm16le(generated.samples)
    for (let offset = 0; offset < pcm.byteLength; offset += CHUNK_BYTES) {
      signal.throwIfAborted()
      yield pcm.subarray(offset, Math.min(pcm.byteLength, offset + CHUNK_BYTES))
    }
  }

  ctx.effect(() => ctx.textToSpeech.register({
    info: {
      id: brandString<SynthesisProviderId>(config.providerId),
      name: 'Kokoro (local)',
      location: 'host-local',
      audio: { encoding: 'pcm-s16le', sampleRate: KOKORO_SAMPLE_RATE },
      maxCharacters: MAX_CHARACTERS,
      voices: KOKORO_EN_VOICES,
    },
    availability: {
      snapshot: () => ({ phase: 'ready' }),
      subscribe: () => () => {},
    },
    synthesize,
    voiceState: () => state,
    prepare: async (_voice, installedOnly) => {
      if (installedOnly && !await isKokoroInstalled(dataRoot, internals.archive)) return
      await load()
    },
  }), 'text-to-speech-kokoro: provider')
}
