/**
 * Chunked voice-activity detection and local Whisper ONNX recognition through `sherpa-onnx-node`.
 * @module @hackdevcode/dsh-tool-audio/transcribe
 */

import { createRequire } from 'node:module'
import { nameSounds, onlyVoices, type HeardSound, type SoundTagger } from './sounds.ts'
import { ensureAudioModels, ensureSoundTagger, ensureVadModel, type VerifiedAudioModelPaths } from './assets.ts'
import { decodeToPcm16kMono, TARGET_SAMPLE_RATE, type AudioDecodeOptions } from './decode.ts'
import { AudioError } from './error.ts'

/** One timestamped speech segment returned by audio transcription. */
export interface AudioSegment {
  /** Start time in seconds relative to the start of the source file. */
  readonly start: number
  /** End time in seconds relative to the start of the source file. */
  readonly end: number
  /** Transcribed text for this speech segment. */
  readonly text: string
}

/** One detected speech interval in seconds relative to the decoded buffer. */
export interface SpeechInterval {
  readonly start: number
  readonly end: number
}

/** Injectable voice activity detector interface. */
export interface VoiceActivityDetector {
  detect(samples: Float32Array, sampleRate: number): Promise<readonly SpeechInterval[]> | readonly SpeechInterval[]
}

/** Injectable speech-to-text recognizer interface. */
export interface AudioRecognizer {
  recognize(samples: Float32Array, sampleRate: number, language?: string): Promise<string> | string
}

/** Complete transcription output for an audio slice. */
export interface AudioTranscriptionResult {
  readonly durationSeconds: number
  readonly segments: readonly AudioSegment[]
  readonly text: string
  /** What is heard besides words; absent when that model is not at hand. */
  readonly sounds?: readonly HeardSound[]
}

/** Options for {@link transcribePcm} and {@link transcribeAudioFile}. */
export interface TranscribeAudioOptions extends AudioDecodeOptions {
  /** Directory storing verified Whisper + Silero VAD assets. */
  readonly modelDir?: string
  /** Optional ISO language code (empty or undefined lets Whisper auto-detect). */
  readonly language?: string
  /** Maximum duration in seconds of a single recognized chunk (default 25, within Whisper's 30s limit). */
  readonly chunkSeconds?: number
  /** CPU threads for ONNX Runtime (default 2). */
  readonly threads?: number
  /** Injectable VAD seam for deterministic tests. */
  readonly vad?: VoiceActivityDetector
  /** Injectable recognizer seam for deterministic tests. */
  readonly recognizer?: AudioRecognizer
  /** Injectable fetch seam forwarded to first-use model downloads. */
  readonly fetchFn?: typeof fetch
  /** Injectable sound tagger for deterministic tests; `false` names no sounds. */
  readonly tagger?: SoundTagger | false
}

interface SherpaStream {
  acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void
}

interface SherpaRecognizer {
  createStream(): SherpaStream
  decode(stream: SherpaStream): void
  getResult(stream: SherpaStream): { text: string }
}

interface SherpaVad {
  acceptWaveform(samples: Float32Array): void
  isEmpty(): boolean
  front(externalBuffer: false): { start: number; samples: Float32Array }
  pop(): void
  reset(): void
  flush(): void
}

interface SherpaTagger {
  createStream(): SherpaStream
  compute(stream: SherpaStream, topK: number): { name: string; prob: number }[]
}

interface SherpaModule {
  AudioTagging: new (config: object) => SherpaTagger
  OfflineRecognizer: new (config: object) => SherpaRecognizer
  Vad: new (config: object, bufferSeconds: number) => SherpaVad
}

/** Round timestamps to milliseconds for clean, deterministic output. */
function roundTime(seconds: number): number {
  return Math.round(seconds * 1000) / 1000
}

/**
 * Split speech intervals so no chunk sent to Whisper exceeds `maxChunkSeconds`.
 * Adjacent or overlapping intervals are normalized and empty slices are dropped.
 * @param intervals - detected speech windows in seconds.
 * @param totalSeconds - total duration of the decoded audio buffer.
 * @param maxChunkSeconds - maximum duration per chunk (Whisper supports up to 30s; default 25s).
 * @returns ordered non-empty chunks bounded by `maxChunkSeconds`.
 */
export function chunkSpeechIntervals(
  intervals: readonly SpeechInterval[],
  totalSeconds: number,
  maxChunkSeconds = 25,
): SpeechInterval[] {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return []
  const limit = Number.isFinite(maxChunkSeconds) ? Math.max(1, maxChunkSeconds) : 25
  const normalized: SpeechInterval[] = []
  for (const raw of intervals) {
    if (!Number.isFinite(raw.start) || !Number.isFinite(raw.end)) continue
    const start = Math.max(0, Math.min(totalSeconds, raw.start))
    const end = Math.max(start, Math.min(totalSeconds, raw.end))
    if (end - start <= 0.01) continue
    normalized.push({ start, end })
  }
  normalized.sort((a, b) => a.start - b.start || a.end - b.end)

  const merged: { start: number; end: number }[] = []
  for (const interval of normalized) {
    const prev = merged.at(-1)
    if (prev !== undefined && interval.start <= prev.end + 0.01) {
      prev.end = Math.max(prev.end, interval.end)
    } else {
      merged.push({ start: interval.start, end: interval.end })
    }
  }

  const chunks: SpeechInterval[] = []
  for (const interval of merged) {
    let cursor = interval.start
    while (cursor < interval.end - 0.01) {
      const next = Math.min(interval.end, cursor + limit)
      chunks.push({ start: roundTime(cursor), end: roundTime(next) })
      cursor = next
    }
  }
  return chunks
}

/**
 * Lightweight energy-based VAD used as a fallback or deterministic helper when
 * Silero VAD is not injected. Detects contiguous regions whose RMS exceeds `threshold`.
 * @param samples - mono Float32 samples.
 * @param sampleRate - sample rate in Hz.
 * @param threshold - RMS speech threshold (default 0.015).
 * @returns detected speech intervals in seconds.
 */
export function detectEnergySpeechIntervals(
  samples: Float32Array,
  sampleRate: number,
  threshold = 0.015,
): SpeechInterval[] {
  const frameSamples = Math.max(1, Math.round(sampleRate * 0.03))
  const minSilenceFrames = Math.max(1, Math.round(0.3 / 0.03))
  const intervals: SpeechInterval[] = []
  let inSpeech = false
  let speechStart = 0
  let silenceFrames = 0
  let lastActiveEnd = 0

  for (let offset = 0; offset < samples.length; offset += frameSamples) {
    const end = Math.min(samples.length, offset + frameSamples)
    let energy = 0
    for (let i = offset; i < end; i += 1) {
      const s = samples[i] ?? 0
      energy += s * s
    }
    const rms = Math.sqrt(energy / Math.max(1, end - offset))
    if (rms >= threshold) {
      if (!inSpeech) {
        inSpeech = true
        speechStart = offset
      }
      silenceFrames = 0
      lastActiveEnd = end
    } else if (inSpeech) {
      silenceFrames += 1
      if (silenceFrames >= minSilenceFrames) {
        intervals.push({ start: speechStart / sampleRate, end: lastActiveEnd / sampleRate })
        inSpeech = false
        silenceFrames = 0
      }
    }
  }
  if (inSpeech && lastActiveEnd > speechStart) {
    intervals.push({ start: speechStart / sampleRate, end: lastActiveEnd / sampleRate })
  }
  return intervals
}

function loadSherpaModule(): SherpaModule {
  try {
    return createRequire(import.meta.url)('sherpa-onnx-node') as SherpaModule
  } catch (error: unknown) {
    throw new AudioError(
      'local audio transcription requires `sherpa-onnx-node`, which is unavailable in this environment',
      'AUDIO_RECOGNIZER_UNAVAILABLE',
      { cause: error },
    )
  }
}

/**
 * Load the model that names sounds.
 * @param paths - verified local paths from {@link ensureSoundTagger}.
 * @returns the tagger.
 */
export function createSoundTagger(paths: { readonly model: string; readonly labels: string }): SoundTagger {
  const sherpa = loadSherpaModule()
  const tagger = new sherpa.AudioTagging({
    model: { ced: paths.model, numThreads: 2, debug: 0, provider: 'cpu' }, labels: paths.labels, topK: 12,
  })
  return (samples, sampleRate) => {
    const stream = tagger.createStream()
    stream.acceptWaveform({ sampleRate, samples })
    return tagger.compute(stream, 12)
  }
}

/**
 * Build the Silero voice-activity detector alone.
 * @param model - verified local path of the Silero VAD model.
 * @param options - thread count and max segment length.
 * @returns a detector for 16 kHz mono PCM.
 */
export function createSherpaVad(
  model: string, options: { readonly threads?: number; readonly maxSegmentSeconds?: number } = {},
): VoiceActivityDetector {
  const sherpa = loadSherpaModule()
  const threads = options.threads ?? 2
  const maxSegmentSeconds = Math.min(29, Math.max(5, options.maxSegmentSeconds ?? 25))
  const silero = new sherpa.Vad({
    sileroVad: {
      model,
      threshold: 0.5,
      minSilenceDuration: 0.35,
      minSpeechDuration: 0.2,
      maxSpeechDuration: maxSegmentSeconds,
      windowSize: 512,
    },
    sampleRate: TARGET_SAMPLE_RATE,
    numThreads: threads,
    provider: 'cpu',
    debug: 0,
  }, maxSegmentSeconds + 2)

  return {
    detect(samples, sampleRate) {
      silero.reset()
      const intervals: SpeechInterval[] = []
      const drain = (): void => {
        while (!silero.isEmpty()) {
          const seg = silero.front(false)
          intervals.push({
            start: seg.start / sampleRate,
            end: (seg.start + seg.samples.length) / sampleRate,
          })
          silero.pop()
        }
      }
      for (let offset = 0; offset < samples.length; offset += 512) {
        silero.acceptWaveform(samples.subarray(offset, Math.min(samples.length, offset + 512)))
        drain()
      }
      silero.flush()
      drain()
      return intervals
    },
  }
}

/**
 * Build a local Silero VAD + Whisper ONNX engine backed by `sherpa-onnx-node`.
 * @param paths - verified local model paths from {@link ensureAudioModels}.
 * @param options - thread count, language hint, and max VAD segment length.
 * @returns a VAD + recognizer pair ready to transcribe 16 kHz mono PCM.
 */
export function createSherpaWhisperEngine(
  paths: VerifiedAudioModelPaths,
  options: { readonly threads?: number; readonly language?: string; readonly maxSegmentSeconds?: number } = {},
): { readonly vad: VoiceActivityDetector; readonly recognizer: AudioRecognizer } {
  const sherpa = loadSherpaModule()
  const threads = options.threads ?? 2
  const whisperRecognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: TARGET_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: paths.encoder,
        decoder: paths.decoder,
        language: options.language ?? '',
        task: 'transcribe',
        tailPaddings: -1,
      },
      tokens: paths.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  })
  const recognizer: AudioRecognizer = {
    recognize(samples, sampleRate) {
      const stream = whisperRecognizer.createStream()
      stream.acceptWaveform({ sampleRate, samples })
      whisperRecognizer.decode(stream)
      return whisperRecognizer.getResult(stream).text.trim()
    },
  }

  return { vad: createSherpaVad(paths.vad, options), recognizer }
}

/**
 * Run VAD, chunking, and recognition over already-decoded mono PCM samples.
 * @param samples - mono normalized Float32 audio samples.
 * @param sampleRate - sample rate in Hz.
 * @param options - VAD, recognizer, chunk size, time offset, and language hint.
 * @returns timestamped speech segments and joined transcript text.
 */
export async function transcribePcm(
  samples: Float32Array,
  sampleRate: number,
  options: {
    readonly vad: VoiceActivityDetector
    readonly recognizer: AudioRecognizer
    readonly chunkSeconds?: number
    readonly timeOffsetSeconds?: number
    readonly language?: string
    readonly signal?: AbortSignal
  },
): Promise<AudioTranscriptionResult> {
  const durationSeconds = samples.length / sampleRate
  const offset = options.timeOffsetSeconds ?? 0
  options.signal?.throwIfAborted()
  const detected = await options.vad.detect(samples, sampleRate)
  const chunks = chunkSpeechIntervals(detected, durationSeconds, options.chunkSeconds ?? 25)
  const segments: AudioSegment[] = []
  for (const chunk of chunks) {
    options.signal?.throwIfAborted()
    const startIdx = Math.max(0, Math.floor(chunk.start * sampleRate))
    const endIdx = Math.min(samples.length, Math.ceil(chunk.end * sampleRate))
    if (endIdx <= startIdx) continue
    const slice = samples.subarray(startIdx, endIdx)
    const text = (await options.recognizer.recognize(slice, sampleRate, options.language)).trim()
    if (text.length === 0) continue
    segments.push({
      start: roundTime(offset + chunk.start),
      end: roundTime(offset + chunk.end),
      text,
    })
  }
  return {
    durationSeconds: roundTime(durationSeconds),
    segments,
    text: segments.map(seg => seg.text).join(' ').trim(),
  }
}

/**
 * Decode an audio (or video) file with FFmpeg to 16 kHz mono PCM, run VAD + chunking,
 * and transcribe with local Whisper ONNX (or injected test seams).
 * @param filePath - absolute host path to the media file.
 * @param displayPath - path reported in failure messages.
 * @param options - decode, model cache, chunking, and test seam options.
 * @returns duration, timestamped segments, and combined text.
 */
export async function transcribeAudioFile(
  filePath: string,
  displayPath: string,
  options: TranscribeAudioOptions = {},
): Promise<AudioTranscriptionResult> {
  const decoded = await decodeToPcm16kMono(filePath, displayPath, options)
  if (decoded.samples.length === 0) {
    return { durationSeconds: 0, segments: [], text: '' }
  }
  let vad = options.vad
  let recognizer = options.recognizer
  if (vad === undefined || recognizer === undefined) {
    if (options.modelDir === undefined) {
      throw new AudioError('cannot transcribe audio: modelDir is required when no recognizer is injected', 'AUDIO_RECOGNIZER_UNAVAILABLE')
    }
    const ensure = {
      ...options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn },
      ...options.signal === undefined ? {} : { signal: options.signal },
    }
    const shared = {
      ...options.threads === undefined ? {} : { threads: options.threads },
      ...options.chunkSeconds === undefined ? {} : { maxSegmentSeconds: options.chunkSeconds },
    }
    if (recognizer === undefined) {
      const paths = await ensureAudioModels(options.modelDir, ensure)
      const engine = createSherpaWhisperEngine(paths, {
        ...shared,
        ...options.language === undefined ? {} : { language: options.language },
      })
      vad ??= engine.vad
      recognizer = engine.recognizer
    }
    vad ??= createSherpaVad(await ensureVadModel(options.modelDir, ensure), shared)
  }
  const result = await transcribePcm(decoded.samples, decoded.sampleRate, {
    vad,
    recognizer,
    chunkSeconds: options.chunkSeconds ?? 25,
    timeOffsetSeconds: options.startSeconds ?? 0,
    ...options.language === undefined ? {} : { language: options.language },
    ...options.signal === undefined ? {} : { signal: options.signal },
  })
  const tagger = await soundTagger(options)
  if (tagger === undefined) return result
  const at = options.startSeconds ?? 0
  const segments = onlyVoices(result.segments, decoded.samples, decoded.sampleRate, tagger, at)
  return {
    ...result, segments, text: segments.map(one => one.text).join(' ').trim(),
    sounds: nameSounds(decoded.samples, decoded.sampleRate, tagger, at),
  }
}

/** The tagger of a call; without a network or its files, words alone are still an answer. */
async function soundTagger(options: TranscribeAudioOptions): Promise<SoundTagger | undefined> {
  if (options.tagger !== undefined) return options.tagger === false ? undefined : options.tagger
  if (options.modelDir === undefined) return undefined
  try {
    return createSoundTagger(await ensureSoundTagger(options.modelDir, {
      ...options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn },
      ...options.signal === undefined ? {} : { signal: options.signal },
    }))
  } catch (error) {
    if (options.signal?.aborted === true) throw error
    return undefined
  }
}

/**
 * Format seconds as `MM:SS.t` or `H:MM:SS.t` for model-facing transcript lines.
 * @param seconds - non-negative timestamp in seconds.
 * @returns formatted timestamp string.
 */
export function formatAudioTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
  const totalTenths = Math.round(safe * 10)
  const hours = Math.floor(totalTenths / 36_000)
  const minutes = Math.floor((totalTenths % 36_000) / 600)
  const secs = Math.floor((totalTenths % 600) / 10)
  const tenths = totalTenths % 10
  const pad = (n: number): string => String(n).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(secs)}.${tenths}`
    : `${pad(minutes)}:${pad(secs)}.${tenths}`
}
