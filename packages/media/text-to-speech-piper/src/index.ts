/**
 * Local offline Piper (VITS) int8 Hindi and Nepali text-to-speech provider backed by `sherpa-onnx-node`.
 * Downloads each requested voice archive lazily on first synthesis with pinned SHA-256 verification.
 * @module @hackdevcode/dsh-text-to-speech-piper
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
  ensurePiperVoice,
  isPiperVoiceInstalled,
  PIPER_VOICE_ARCHIVES,
  PIPER_VOICES,
  type EnsurePiperVoiceOptions,
  type PiperVoiceId,
  type VerifiedPiperVoicePaths,
} from './assets.ts'

export {
  ensurePiperVoice,
  PIPER_VOICE_ARCHIVES,
  PIPER_VOICES,
  sha256File,
  validateArchiveEntries,
  type EnsurePiperVoiceOptions,
  type PinnedPiperVoiceArchive,
  type PiperVoiceId,
  type VerifiedPiperVoicePaths,
} from './assets.ts'

/** Cordis plugin name. */
export const name = 'text-to-speech-piper'

/** Required Host service. */
export const inject = ['textToSpeech']

/** Output sample rate of the pinned medium Piper Hindi and Nepali VITS voices. */
export const PIPER_SAMPLE_RATE = 22_050

/** Longest single utterance accepted per synthesis call. */
const MAX_CHARACTERS = 5_000

/** Bytes per 200ms frame of 22.05 kHz mono 16-bit PCM. */
const CHUNK_BYTES = Math.round(PIPER_SAMPLE_RATE * 2 / 5)

/** Validated configuration for local Piper TTS. */
export interface Config {
  /** Provider id registered with `ctx.textToSpeech`. */
  providerId: string
  /** Directory caching verified Piper voice archives; defaults to `<home>/text-to-speech/piper`. */
  dataRoot?: string
  /** CPU threads used by ONNX Runtime. */
  threads: number
  /** Speaking rate multiplier (0.5–2.0). */
  speed: number
}

/** Configuration schema for local Piper TTS. */
export const Config: z<Partial<Config>, Config> = z.object({
  providerId: z.string().min(1).default('piper-local').description('Provider id registered on textToSpeech.'),
  dataRoot: z.string().description('Cache folder storing verified Piper VITS ONNX voice files.'),
  threads: z.natural().min(1).max(16).default(2).description('CPU threads for sherpa-onnx Piper inference.'),
  speed: z.number().min(0.5).max(2.0).default(1.0).description('Speaking speed multiplier.'),
})

/** Injectable per-voice synthesis backend interface for deterministic Host tests. */
export interface PiperSynthesizer {
  generate(request: { readonly text: string; readonly voice: PiperVoiceId; readonly speed: number }): Promise<{
    readonly samples: Float32Array
    readonly sampleRate: number
  }> | {
    readonly samples: Float32Array
    readonly sampleRate: number
  }
}

/** Optional deterministic test seams accepted by {@link apply}. */
export interface PiperInternals extends EnsurePiperVoiceOptions {
  readonly synthesizer?: PiperSynthesizer
}

/** One sentence for the engine; `enableExternalBuffer: false` has it copy the samples into memory of JavaScript. */
interface SherpaSpeechRequest {
  readonly text: string
  readonly sid: number
  readonly speed: number
  readonly enableExternalBuffer: false
}

/** The parts of a `sherpa-onnx-node` `OfflineTts` this provider uses. */
export interface SherpaPiperTts {
  generate(config: SherpaSpeechRequest): { samples: Float32Array; sampleRate: number }
  /** Synthesizes on the native thread pool, leaving the Host's JavaScript thread free; absent in older builds. */
  generateAsync?(config: SherpaSpeechRequest): Promise<{ samples: Float32Array; sampleRate: number }>
}

interface SherpaTtsModule {
  OfflineTts: (new (config: object) => SherpaPiperTts) & {
    /** Loads the model on the native thread pool; absent in older builds. */
    createAsync?(config: object): Promise<SherpaPiperTts>
  }
}

/**
 * Wrap a sherpa-onnx engine so synthesis does not block the Host. With `generateAsync` each sentence is synthesized on
 * the native thread pool, one at a time because the engine handle is shared; the synchronous call that froze the Host
 * for every spoken sentence remains only for builds without it.
 * @param tts - loaded sherpa-onnx `OfflineTts`.
 * @returns the provider's synthesizer.
 */
export function nonBlockingPiperSynthesizer(tts: SherpaPiperTts): PiperSynthesizer {
  let previous: Promise<unknown> = Promise.resolve()
  return {
    generate: (request) => {
      const generateAsync = tts.generateAsync?.bind(tts)
      // Electron, in which the installed app runs, refuses samples in memory that the engine owns.
      const config: SherpaSpeechRequest = { text: request.text, sid: 0, speed: request.speed, enableExternalBuffer: false }
      if (generateAsync === undefined) return tts.generate(config)
      const run = previous.then(() => generateAsync(config))
      // The next sentence waits for this one to settle, whether it succeeded or not; the caller handles the failure.
      previous = run.then(() => undefined, () => undefined)
      return run
    },
  }
}

/**
 * Type guard checking whether a voice id is one of the pinned Piper voices.
 * @param voice - candidate voice id.
 * @returns true when `voice` is a supported {@link PiperVoiceId}.
 */
export function isPiperVoiceId(voice: string): voice is PiperVoiceId {
  return (PIPER_VOICES as readonly string[]).includes(voice)
}

/**
 * Convert normalized `[-1, 1]` Float32 audio samples into headerless signed 16-bit little-endian PCM bytes (`pcm-s16le`).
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

async function createSherpaPiperSynthesizer(paths: VerifiedPiperVoicePaths, threads: number): Promise<PiperSynthesizer> {
  let sherpa: SherpaTtsModule
  try {
    sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as SherpaTtsModule
  } catch (error: unknown) {
    throw new SpeechSynthesisError(
      'service-unavailable',
      'Local Piper TTS requires `sherpa-onnx-node`, which is unavailable in this environment',
      { cause: error },
    )
  }
  const ttsConfig = {
    model: {
      vits: {
        model: paths.model,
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
  return nonBlockingPiperSynthesizer(tts)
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
      (value) => { signal.removeEventListener('abort', onAbort); resolvePromise(value) },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        rejectPromise(coerceError(error))
      },
    )
  })
}

/**
 * Register the offline local Piper Hindi and Nepali TTS provider on `ctx.textToSpeech`.
 * @param ctx - Host context with `textToSpeech`.
 * @param config - validated provider id, cache directory, thread count, and speed.
 * @param internals - optional seams for deterministic tests.
 */
export function apply(ctx: Context, config: Config, internals: PiperInternals = {}): void {
  const dataRoot = config.dataRoot ?? join(resolveDshHome(), 'text-to-speech', 'piper')
  const loadedByVoice = new Map<PiperVoiceId, Promise<PiperSynthesizer>>()
  const states = new Map<string, VoiceState>()
  const backoffs = new Map<PiperVoiceId, PreparationBackoff>()
  // Downloads and models belong to this plugin: a reply that is cut off must not throw away what has arrived.
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort(new DOMException('Piper TTS unloaded', 'AbortError')) }, 'text-to-speech-piper: preparation')

  const load = async (voice: PiperVoiceId): Promise<PiperSynthesizer> => {
    if (internals.synthesizer !== undefined) return internals.synthesizer
    const existing = loadedByVoice.get(voice)
    if (existing !== undefined) return await existing
    const backoff = backoffs.get(voice) ?? new PreparationBackoff()
    backoffs.set(voice, backoff)
    backoff.check()
    const task = ensurePiperVoice(dataRoot, voice, {
      ...internals.archive === undefined ? {} : { archive: internals.archive },
      ...internals.fetchFn === undefined ? {} : { fetchFn: internals.fetchFn },
      ...internals.extractArchive === undefined ? {} : { extractArchive: internals.extractArchive },
      signal: lifetime.signal,
      onDownload: () => { states.set(voice, 'downloading') },
    })
      .then((paths) => {
        states.set(voice, 'loading')
        return createSherpaPiperSynthesizer(paths, config.threads)
      })
      .then((synthesizer) => {
        states.set(voice, 'ready')
        return synthesizer
      })
      .catch((error: unknown) => {
        states.delete(voice)
        backoff.failed()
        if (loadedByVoice.get(voice) === task) loadedByVoice.delete(voice)
        throw error
      })
    loadedByVoice.set(voice, task)
    // Every caller that waits gets the failure; without one it must not end the Host.
    task.catch((_reportedToWaitingCallers: unknown) => undefined)
    return await task
  }

  async function* synthesize(input: SynthesisInput, signal: AbortSignal): AsyncIterable<Uint8Array> {
    signal.throwIfAborted()
    if (input.text.length > MAX_CHARACTERS) {
      throw new SpeechSynthesisError(
        'text-rejected',
        `Piper TTS accepts at most ${MAX_CHARACTERS} characters, got ${input.text.length}`,
      )
    }
    if (!isPiperVoiceId(input.voice)) {
      throw new SpeechSynthesisError(
        'text-rejected',
        `Unsupported Piper voice "${input.voice}"; available voices: ${PIPER_VOICES.join(', ')}`,
      )
    }
    if (input.text.trim().length === 0) return
    const synth = await raceWithAbort(load(input.voice), signal)
    signal.throwIfAborted()
    const generated = await raceWithAbort(
      Promise.resolve(synth.generate({ text: input.text, voice: input.voice, speed: config.speed })),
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
      name: 'Piper (local Hindi, Nepali & small English)',
      location: 'host-local',
      audio: { encoding: 'pcm-s16le', sampleRate: PIPER_SAMPLE_RATE },
      maxCharacters: MAX_CHARACTERS,
      voices: PIPER_VOICES,
    },
    availability: {
      snapshot: () => ({ phase: 'ready' }),
      subscribe: () => () => {},
    },
    synthesize,
    voiceState: voice => internals.synthesizer === undefined ? states.get(voice) ?? 'loading' : 'ready',
    prepare: async (voice, installedOnly) => {
      if (!isPiperVoiceId(voice)) return
      if (installedOnly && !await isPiperVoiceInstalled(dataRoot, internals.archive ?? PIPER_VOICE_ARCHIVES[voice])) return
      await load(voice)
    },
  }), 'text-to-speech-piper: provider')
}
