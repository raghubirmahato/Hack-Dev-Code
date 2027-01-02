/** CPU Whisper inference and Silero VAD v5 segmentation, confined to the recognition process. */
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import type { Transcript } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import type { Config } from './config.ts'
import { createIndicRecognizer, isClearlyIndic, pickIndicLanguage } from './indic.ts'
import type { IndicLanguage } from './indic.ts'
import { validateInput, WHISPER_LANGUAGES } from './input.ts'
import type { TinyEngine } from './tiny-engine.ts'
import { routeTiny } from './tiny-route.ts'
import { isDegenerateTranscript, textBeforeLoop } from './transcript-quality.ts'

/** Decode budget per second of audio, high enough for scripts that need several byte tokens per letter. */
const MAX_TOKENS_PER_SECOND = 40

/** Maximum audio window supported by one Whisper encoder pass (30 seconds at 16 kHz). */
export const WHISPER_MAX_WINDOW_SECONDS = 30

/** Verified files and validated inference settings sent by the Host. */
export interface InferenceConfig extends Config {
  readonly encoder: string
  readonly decoder: string
  readonly tokens: string
  readonly vad: string
  /** Whisper tiny files for the fast English route; absent when `fastEnglish` is off. */
  readonly routerEncoder?: string | undefined
  readonly routerDecoder?: string | undefined
  readonly routerTokens?: string | undefined
  /** Hindi and Nepali model files; without the Hindi ones only Nepali has a model of its own. */
  readonly indicHiModel?: string | undefined
  readonly indicHiTokens?: string | undefined
  readonly indicNeModel?: string | undefined
  readonly indicNeTokens?: string | undefined
}

/**
 * A worker transcript. `promptRejected` marks a call whose vocabulary prompt the engine refused, so the Host can report
 * that the personal vocabulary is not reaching recognition instead of losing it silently.
 */
export interface WhisperTranscript extends Transcript {
  readonly promptRejected?: true
}

/** One synchronous transcription call: WAV bytes, language hint, optional prompt. */
export type Transcribe = (audio: Uint8Array, language: string, initialPrompt?: string) => WhisperTranscript

/** Words per second outside which a fast English transcript is treated as a likely miss and decoded again. */
const FAST_ROUTE_WORD_RATE = { min: 0.6, max: 6 } as const

/** Audio shorter than this is too little for the small model's language identification to be trusted. */
const FAST_ROUTE_MIN_SECONDS = 1.5

/**
 * Whether a fast-route transcript is plausible enough to keep: non-empty, not a decoding loop, and a speaking rate a
 * person can produce. Clips under a second and a half are kept only when English was asked for: on so little audio
 * the small model can label a short Hindi or Nepali phrase as English and return wrong English text.
 * @param transcript - fast-route result.
 * @param englishRequested - the caller asked for English rather than automatic detection.
 * @returns true when the transcript can be returned as is.
 */
export function plausibleFastTranscript(transcript: Transcript, englishRequested = false): boolean {
  const text = transcript.text.trim()
  if (text.length === 0 || isDegenerateTranscript(text)) return false
  if (transcript.audioSeconds < FAST_ROUTE_MIN_SECONDS) return englishRequested
  const rate = text.split(/\s+/u).length / transcript.audioSeconds
  return rate >= FAST_ROUTE_WORD_RATE.min && rate <= FAST_ROUTE_WORD_RATE.max
}

/**
 * Route speech by language: a small model transcribes first and its text is kept for plausible English; every
 * other language, and English it may have misheard, is transcribed by the main model. English then costs one small
 * decode (about 0.15 s) instead of a large one (over a second), while other languages keep the main model's accuracy.
 * @param fast - Whisper tiny transcriber, which also identifies the language.
 * @param main - main-model transcriber.
 * @returns transcriber with the same contract as `main`.
 */
export function routeTranscriber(fast: Transcribe, main: Transcribe): Transcribe {
  return (audio, language, initialPrompt) => {
    if (language !== 'auto' && language !== 'en') return main(audio, language, initialPrompt)
    const first = fast(audio, language, initialPrompt)
    const english = language === 'en' || first.language === 'en'
    if (english && plausibleFastTranscript(first, language === 'en')) return first
    // The main model detects the language itself: the small model can confuse close languages such as Hindi and Nepali.
    const second = main(audio, language, initialPrompt)
    return { ...second, inferenceSeconds: first.inferenceSeconds + second.inferenceSeconds }
  }
}

/** Whether a language has a model of its own. */
function isIndic(language: string | undefined): language is IndicLanguage {
  return language === 'hi' || language === 'ne'
}

/**
 * Send Hindi and Nepali to the models made for them. An explicit request goes there at once. With automatic detection
 * the quick model names the language when there is one, otherwise Whisper does; it may confuse the two languages with
 * each other, which the Indic models then settle, but hardly with English.
 *
 * After a Hindi or Nepali recording its model listens first, and clear text of its own language ends the search. That
 * is safe: neither model wrote clear text for any of 80 English recordings.
 * @param whisper - transcriber for every language, itself possibly routed.
 * @param indic - transcriber that knows only Hindi and Nepali.
 * @param quick - Whisper tiny, asked first in automatic detection to spare the slow model.
 * @returns transcriber with the same contract as `whisper`.
 */
export function routeIndic(whisper: Transcribe, indic: Transcribe, quick?: Transcribe): Transcribe {
  let recent: IndicLanguage | undefined
  return (audio, language, initialPrompt) => {
    if (isIndic(language)) return indic(audio, language)
    if (language !== 'auto') return whisper(audio, language, initialPrompt)
    const likely = recent
    const again = likely === undefined ? undefined : indic(audio, likely)
    if (likely !== undefined && again !== undefined && isClearlyIndic(likely, again.text)) return again
    recent = undefined
    const first = quick?.(audio, language, initialPrompt)
    let spent = (again?.inferenceSeconds ?? 0) + (first?.inferenceSeconds ?? 0)
    if (first?.language === 'en' && plausibleFastTranscript(first)) return { ...first, inferenceSeconds: spent }
    if (!isIndic(first?.language)) {
      const heard = whisper(audio, language, initialPrompt)
      if (!isIndic(heard.language)) return { ...heard, inferenceSeconds: spent + heard.inferenceSeconds }
      spent += heard.inferenceSeconds
    }
    if (likely === undefined || again === undefined) {
      const own = indic(audio, language)
      if (isIndic(own.language)) recent = own.language
      return { ...own, inferenceSeconds: spent + own.inferenceSeconds }
    }
    // One model has listened already; only the other is still to be heard.
    const other = indic(audio, likely === 'hi' ? 'ne' : 'hi')
    recent = likely === 'hi' ? pickIndicLanguage(again.text, other.text, likely) : pickIndicLanguage(other.text, again.text, likely)
    return { ...recent === likely ? again : other, inferenceSeconds: spent + other.inferenceSeconds }
  }
}

/** Minimal stream handle exposed by `sherpa-onnx-node` `OfflineRecognizer`. */
export interface WhisperStream {
  acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void
  setOption?(key: string, value: string): void
}

/** Minimal recognition result returned by `sherpa-onnx-node` `OfflineRecognizer.getResult`. */
export interface WhisperRecognitionResult {
  readonly text: string
  readonly lang?: string
}

/** Minimal offline Whisper recognizer interface (implemented natively by `sherpa-onnx-node` or faked in tests). */
export interface WhisperRecognizerEngine {
  createStream(): WhisperStream
  setConfig(config: object): void
  decode(stream: WhisperStream): void
  getResult(stream: WhisperStream): WhisperRecognitionResult
}

/** Minimal Silero VAD interface (implemented natively by `sherpa-onnx-node` or faked in tests). */
export interface VadEngine {
  acceptWaveform(samples: Float32Array): void
  isEmpty(): boolean
  front(externalBuffer: false): { start: number; samples: Float32Array }
  pop(): void
  reset(): void
  flush(): void
}

interface SherpaModule {
  OfflineRecognizer: new (config: object) => WhisperRecognizerEngine
  Vad: new (config: object, bufferSeconds: number) => VadEngine
}

/** Mutable Whisper native config updated per request when language changes. */
export interface NativeWhisperConfig {
  readonly featConfig: { readonly sampleRate: number; readonly featureDim: number }
  readonly modelConfig: {
    readonly whisper: {
      readonly encoder: string
      readonly decoder: string
      language: string
      readonly task: 'transcribe'
      readonly tailPaddings: number
    }
    readonly tokens: string
    readonly numThreads: number
    readonly provider: 'cpu'
    readonly debug: 0
  }
}

/**
 * Normalize a raw Whisper language tag (such as `en`, `<|hi|>`, `NE`, or `en-US`) to a supported
 * lowercase Whisper language code; unrecognized tags are dropped rather than exposed as invalid language metadata.
 * @param raw - raw `lang` field from `sherpa-onnx`.
 * @returns normalized language code, or `undefined` when absent or empty.
 */
export function normalizeDetectedLanguage(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const stripped = raw.trim().replace(/^<\|/u, '').replace(/\|>$/u, '').trim().toLowerCase()
  const base = stripped.split(/[-_]/u)[0] ?? ''
  if (base.length === 0 || base === 'auto' || !WHISPER_LANGUAGES.includes(base)) return undefined
  return base
}

/**
 * Split one speech segment into contiguous chunks each at most `maxChunkSamples` long
 * so no single Whisper call exceeds 30 seconds.
 * @param speech - 16 kHz mono float32 speech samples.
 * @param maxChunkSamples - upper bound in samples (at most `30 * 16000`).
 * @returns non-empty array of bounded sample slices.
 */
export function splitSpeechForWhisper(speech: Float32Array, maxChunkSamples: number): Float32Array[] {
  if (speech.length <= maxChunkSamples) return [speech]
  const chunks: Float32Array[] = []
  for (let offset = 0; offset < speech.length; offset += maxChunkSamples) {
    chunks.push(speech.subarray(offset, Math.min(speech.length, offset + maxChunkSamples)))
  }
  return chunks
}

/**
 * Choose the language reported with a transcript: an explicit non-`auto` hint always wins so a misdetected
 * language cannot reroute spoken replies or learned preferences; automatic mode takes the dominant detected tag.
 */
function pickTranscriptLanguage(detected: readonly string[], requestedLanguage: string): string | undefined {
  if (requestedLanguage !== 'auto') return requestedLanguage
  if (detected.length > 0) {
    const counts = new Map<string, number>()
    let winner = detected[0]
    let winnerCount = 0
    for (const code of detected) {
      const next = (counts.get(code) ?? 0) + 1
      counts.set(code, next)
      if (next > winnerCount) {
        winner = code
        winnerCount = next
      }
    }
    return winner
  }
  return undefined
}

/**
 * Build a synchronous Whisper transcriber over injectable native or fake engines.
 * Enforces the 30-second Whisper window per decode call, restores cold-VAD onset padding,
 * passes `initialPrompt` when provided, and surfaces detected language on {@link Transcript}.
 * @param config - validated inference settings and model paths.
 * @param nativeConfig - mutable recognizer config updated with the active language hint.
 * @param recognizer - offline Whisper recognizer instance.
 * @param detector - Silero VAD v5 detector instance.
 * @returns synchronous transcription function accepting WAV bytes, language hint, and optional prompt; its result
 *   carries `promptRejected` when the engine refused the prompt.
 */
export function buildTranscriber(
  config: InferenceConfig,
  nativeConfig: NativeWhisperConfig,
  recognizer: WhisperRecognizerEngine,
  detector: VadEngine,
): Transcribe {
  const maxChunkSamples = Math.min(WHISPER_MAX_WINDOW_SECONDS, config.segmentSeconds) * 16000
  const onsetPadding = Math.round(config.vadOnsetPaddingSeconds * 16000)

  return (audio, language, initialPrompt) => {
    const audioSeconds = validateInput(audio, language, config.maxAudioBytes)
    const pcm = new DataView(audio.buffer, audio.byteOffset + 44, audio.byteLength - 44)
    const samples = Float32Array.from({ length: pcm.byteLength / 2 }, (_, i) => pcm.getInt16(i * 2, true) / 32768)
    nativeConfig.modelConfig.whisper.language = language === 'auto' ? '' : language
    recognizer.setConfig(nativeConfig)
    detector.reset()

    const trimmedPrompt = initialPrompt?.trim()
    // Language candidates narrow automatic detection only; an explicit language is passed as the language itself.
    const knownCandidates = config.languageCandidates.filter(code => code !== 'auto' && WHISPER_LANGUAGES.includes(code))
    const candidates = language === 'auto' && knownCandidates.length > 0 ? [...new Set(knownCandidates)].join(',') : undefined
    const started = performance.now()
    const texts: string[] = []
    const detectedLanguages: string[] = []
    let isFirstSegment = true
    // Set inside the decode callback, which control-flow analysis cannot follow, so it lives on an object.
    const prompt = { rejected: false }

    const decodeChunk = (chunk: Float32Array): void => {
      if (chunk.length === 0) return
      const stream = recognizer.createStream()
      if (typeof stream.setOption === 'function') {
        try {
          // Devanagari and other non-Latin scripts take several byte-level tokens per letter; the default budget of
          // six tokens per second cuts their sentences short.
          stream.setOption('max_tokens_per_second', String(MAX_TOKENS_PER_SECOND))
        } catch (_unsupportedTokenBudget) {
          // Builds before sherpa-onnx 2.0 have no token budget option and decode until end-of-text.
        }
      }
      if (trimmedPrompt && typeof stream.setOption !== 'function') {
        // A build without stream options cannot take the vocabulary at all; say so like a refusal.
        prompt.rejected = true
      } else if (trimmedPrompt) {
        try {
          stream.setOption?.('initial_prompt', trimmedPrompt)
        } catch (_unsupportedStreamOption) {
          // Some sherpa-onnx Whisper builds reject stream-level initial_prompt. Recognition still runs, but the personal
          // vocabulary is lost, so the transcript says so and the Host reports it.
          prompt.rejected = true
        }
      }
      if (candidates !== undefined && typeof stream.setOption === 'function') {
        try {
          stream.setOption('language_candidates', candidates)
        } catch (_unsupportedCandidates) {
          // Builds before sherpa-onnx 2.0 have no language candidates and detect among every language.
        }
      }
      stream.acceptWaveform({ sampleRate: 16000, samples: chunk })
      recognizer.decode(stream)
      const result = recognizer.getResult(stream)
      const text = result.text.trim()
      // A decoding loop (one word or syllable repeated to the token limit) is cut off; the real phrase before it stays.
      const kept = text.length > 0 && isDegenerateTranscript(text) ? textBeforeLoop(text) : text
      if (kept.length > 0) texts.push(kept)
      const detected = normalizeDetectedLanguage(result.lang)
      if (detected !== undefined) detectedLanguages.push(detected)
    }

    const drain = (): void => {
      while (!detector.isEmpty()) {
        // Electron's V8 memory cage requires copied native buffers, including VAD output.
        const segment = detector.front(false)
        let speech = segment.samples
        if (isFirstSegment) {
          isFirstSegment = false
          const from = Math.max(0, segment.start - onsetPadding)
          if (from < segment.start) {
            const restored = new Float32Array(segment.start - from + speech.length)
            restored.set(samples.subarray(from, segment.start))
            restored.set(speech, segment.start - from)
            speech = restored
          }
        }
        for (const bounded of splitSpeechForWhisper(speech, maxChunkSamples)) {
          decodeChunk(bounded)
        }
        detector.pop()
      }
    }

    for (let offset = 0; offset < samples.length; offset += 512) {
      detector.acceptWaveform(samples.subarray(offset, offset + 512))
      drain()
    }
    detector.flush()
    drain()

    const resolvedLanguage = pickTranscriptLanguage(detectedLanguages, language)
    return {
      text: texts.join(' ').trim(),
      audioSeconds,
      inferenceSeconds: (performance.now() - started) / 1000,
      ...resolvedLanguage === undefined ? {} : { language: resolvedLanguage },
      ...prompt.rejected ? { promptRejected: true } : {},
    }
  }
}

/**
 * Load one native Whisper + Silero VAD v5 model pair; every recording resets VAD and updates its language hint.
 * @param config - verified ONNX paths and explicit CPU/VAD limits.
 * @param tiny - tinyasr, which then hears English and Hindi; Whisper is loaded only when it is needed.
 * @returns synchronous inference confined to its dedicated process.
 */
export function createTranscriber(
  config: InferenceConfig,
  tiny?: TinyEngine,
): Transcribe {
  // sherpa-onnx-node publishes a CommonJS Node-API binding with JSDoc but no TypeScript declarations.
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as SherpaModule
  const effectiveSegmentSeconds = Math.min(WHISPER_MAX_WINDOW_SECONDS, config.segmentSeconds)
  const nativeConfig: NativeWhisperConfig = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: config.encoder,
        decoder: config.decoder,
        language: '',
        task: 'transcribe',
        tailPaddings: config.tailPaddings,
      },
      tokens: config.tokens,
      numThreads: config.threads,
      provider: 'cpu',
      debug: 0,
    },
  }
  const detector = new sherpa.Vad({
    sileroVad: {
      model: config.vad,
      threshold: config.vadThreshold,
      minSilenceDuration: config.minSilenceSeconds,
      minSpeechDuration: config.minSpeechSeconds,
      maxSpeechDuration: effectiveSegmentSeconds,
      windowSize: 512,
    },
    sampleRate: 16000,
    numThreads: config.threads,
    provider: 'cpu',
    debug: 0,
  }, effectiveSegmentSeconds + config.minSilenceSeconds + 1)

  const loadMain = (): Transcribe => buildTranscriber(config, nativeConfig, new sherpa.OfflineRecognizer(nativeConfig), detector)
  if (tiny !== undefined) {
    // Loading Whisper takes seconds and half a gigabyte of memory, and nearly every recording does without it.
    let loaded: Transcribe | undefined
    const whisper: Transcribe = (...recording) => (loaded ??= loadMain())(...recording)
    return routeTiny(tiny, loadNepali(config, sherpa, nativeConfig, detector), whisper, config.maxAudioBytes)
  }
  const indic = loadIndic(config, sherpa, nativeConfig, detector)
  // Only the Nepali model is here, and tinyasr, which was to hear the rest, did not load.
  const nepali = indic === undefined ? loadNepali(config, sherpa, nativeConfig, detector) : undefined
  const main = nepali === undefined ? loadMain() : withNepali(loadMain(), nepali)
  if (config.routerEncoder === undefined || config.routerDecoder === undefined || config.routerTokens === undefined) {
    return indic === undefined ? main : routeIndic(main, indic)
  }
  const routerConfig: NativeWhisperConfig = {
    ...nativeConfig,
    modelConfig: {
      ...nativeConfig.modelConfig,
      whisper: { ...nativeConfig.modelConfig.whisper, encoder: config.routerEncoder, decoder: config.routerDecoder },
      tokens: config.routerTokens,
    },
  }
  // Both transcribers run in turn on one process, so they share the voice activity detector, which each call resets.
  const fast = buildTranscriber(config, routerConfig, new sherpa.OfflineRecognizer(routerConfig), detector)
  return indic === undefined ? routeTranscriber(fast, main) : routeIndic(main, indic, fast)
}

/** Whisper names the language, and Nepali is then heard by the model made for it. */
function withNepali(whisper: Transcribe, nepali: Transcribe): Transcribe {
  return (audio, language, initialPrompt) => {
    if (language === 'ne') return nepali(audio, language)
    const heard = whisper(audio, language, initialPrompt)
    return heard.language === 'ne' ? nepali(audio, 'ne') : heard
  }
}

/** Loads one Hindi or Nepali model. These gain from twice the threads, unlike Whisper; half the processor stays free. */
function indicLoader(config: InferenceConfig, sherpa: SherpaModule, nativeConfig: NativeWhisperConfig):
(model: string, tokens: string) => WhisperRecognizerEngine {
  const threads = Math.max(config.threads, Math.min(config.threads * 2, Math.floor(availableParallelism() / 2)))
  return (model, tokens) => new sherpa.OfflineRecognizer({
    featConfig: nativeConfig.featConfig,
    modelConfig: { nemoCtc: { model }, tokens, numThreads: threads, provider: 'cpu', debug: 0 },
  })
}

/** The Nepali model as a transcriber, or undefined when its files are not here. */
function loadNepali(
  config: InferenceConfig, sherpa: SherpaModule, nativeConfig: NativeWhisperConfig, detector: VadEngine,
): Transcribe | undefined {
  const { indicNeModel: model, indicNeTokens: tokens } = config
  if (model === undefined || tokens === undefined) return undefined
  const engine = indicLoader(config, sherpa, nativeConfig)(model, tokens)
  return buildTranscriber(config, structuredClone(nativeConfig), createIndicRecognizer({ hi: engine, ne: engine }), detector)
}

/** The Hindi and Nepali models behind one transcriber, or undefined when their files are not here. */
function loadIndic(
  config: InferenceConfig, sherpa: SherpaModule, nativeConfig: NativeWhisperConfig, detector: VadEngine,
): Transcribe | undefined {
  const { indicHiModel: hi, indicHiTokens: hiTokens, indicNeModel: ne, indicNeTokens: neTokens } = config
  if (hi === undefined || hiTokens === undefined || ne === undefined || neTokens === undefined) return undefined
  const load = indicLoader(config, sherpa, nativeConfig)
  // Loaded at once: the files are only on computers of people who speak these languages, and a sentence should not wait.
  return buildTranscriber(
    config, structuredClone(nativeConfig), createIndicRecognizer({ hi: load(hi, hiTokens), ne: load(ne, neTokens) }), detector,
  )
}
