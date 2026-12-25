/**
 * The model-facing `read_audio` tool decodes an audio file with FFmpeg to 16 kHz mono PCM,
 * runs voice-activity detection in bounded chunks, and transcribes speech locally with Whisper ONNX
 * through `sherpa-onnx-node`, returning timestamped segments.
 * @module @hackdevcode/dsh-tool-audio
 */

import { join } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { FsError } from '@hackdevcode/dsh-fs'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { defineTool, ToolArgsError, type GenericCallView } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-working-directory'
import { AudioError } from './error.ts'
import {
  formatAudioTimestamp,
  transcribeAudioFile,
  type AudioRecognizer,
  type AudioSegment,
  type AudioTranscriptionResult,
  type TranscribeAudioOptions,
  type VoiceActivityDetector,
} from './transcribe.ts'
import type { RunAudioProgram } from './decode.ts'
import { describeSounds, type HeardSound, type SoundTagger } from './sounds.ts'
import { serviceRecognizer, type LocalSpeechService } from './service-recognizer.ts'
import { registerSpeechTool, type SpeechService } from './speech.ts'

export { AUDIO_ERROR_CODES, AudioError, type AudioErrorCode } from './error.ts'
export {
  ensureAudioModels,
  sha256File,
  WHISPER_TINY_ASSETS,
  type EnsureAudioModelsOptions,
  type PinnedModelAsset,
  type VerifiedAudioModelPaths,
} from './assets.ts'
export {
  decodeToPcm16kMono,
  encodePcm16Wav,
  parsePcm16Wav,
  runAudioProgram,
  TARGET_SAMPLE_RATE,
  type AudioDecodeOptions,
  type DecodedPcmAudio,
  type RunAudioProgram,
} from './decode.ts'
export {
  chunkSpeechIntervals,
  createSherpaWhisperEngine,
  detectEnergySpeechIntervals,
  formatAudioTimestamp,
  transcribeAudioFile,
  transcribePcm,
  type AudioRecognizer,
  type AudioSegment,
  type AudioTranscriptionResult,
  type SpeechInterval,
  type TranscribeAudioOptions,
  type VoiceActivityDetector,
} from './transcribe.ts'

export { describeSounds, nameSounds, onlyVoices, type HeardSound, type SoundTagger } from './sounds.ts'
export { serviceRecognizer, type LocalSpeechService, type NamedRecognizer } from './service-recognizer.ts'
export { chooseVoice, registerSpeechTool, type SpeechService, type SpeechValue } from './speech.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-audio'

/** Required Host services. */
export const inject = ['tools', 'fs', 'workingDirectory']

/** Configuration for `read_audio`. */
export interface Config {
  /** The `ffmpeg` executable on PATH or an absolute path. */
  ffmpegPath: string
  /** Maximum seconds one FFmpeg decode pass may run. */
  timeoutSeconds: number
  /** Maximum seconds per speech chunk passed to Whisper (1–29). */
  chunkSeconds: number
  /** Default ISO language code (`""` for auto-detect). */
  language: string
  /** Optional directory for cached ONNX models; defaults to `<home>/models/whisper-tiny`. */
  modelDir?: string
}

/** Validated configuration schema for `read_audio`. */
export const Config: z<Partial<Config>, Config> = z.object({
  ffmpegPath: z.string().min(1).default('ffmpeg').description('The ffmpeg executable, on PATH or absolute.'),
  timeoutSeconds: z.natural().min(5).max(3600).default(300).description('Most seconds one decoding pass may take.'),
  chunkSeconds: z.natural().min(1).max(29).default(25).description('Maximum speech chunk duration in seconds for Whisper.'),
  language: z.string().default('').description('Optional ISO language code (empty lets Whisper auto-detect).'),
  modelDir: z.string().description('Override folder storing verified Whisper tiny + Silero VAD ONNX assets.'),
})

/** Optional test seams accepted by {@link apply}. */
export interface ToolAudioInternals {
  readonly run?: RunAudioProgram
  readonly vad?: VoiceActivityDetector
  readonly recognizer?: AudioRecognizer
  readonly fetchFn?: typeof fetch
  readonly tagger?: SoundTagger | false
}

/** Structured output returned by `read_audio`. */
export interface AudioReadValue {
  readonly path: string
  readonly duration: number
  readonly start: number
  readonly end?: number
  readonly segments: readonly AudioSegment[]
  readonly text: string
  /** The model of the speech service that recognized it; absent for the small built-in one. */
  readonly model?: string
  /** What is heard besides words. */
  readonly sounds?: readonly HeardSound[]
}

/** Optional media-cache service shape consumed when mounted (C4). */
interface OptionalMediaCache {
  getOrComputeFile<T>(
    filePath: string,
    kind: string,
    pipelineVersion: string,
    compute: () => Promise<T>,
  ): Promise<T>
}

const AUDIO_PIPELINE_VERSION = 'whisper-tiny-int8:v1'

/** Render timestamped segments for the model. */
function renderAudioRead(value: AudioReadValue): string {
  const range = value.end === undefined
    ? `${formatAudioTimestamp(value.start)}–${formatAudioTimestamp(value.start + value.duration)}`
    : `${formatAudioTimestamp(value.start)}–${formatAudioTimestamp(value.end)}`
  const header = `Audio transcript for ${value.path} (${range}, ${value.segments.length} segment${value.segments.length === 1 ? '' : 's'}):`
  const sounds = describeSounds(value.sounds, formatAudioTimestamp)
  const heard = sounds === '' ? '' : `\n${sounds}`
  if (value.segments.length === 0) return `${header}\n(no speech detected)${heard}`
  const by = value.model === undefined
    ? '\nRecognized with the smallest model, which is right for clear English only. For another language, or when it reads oddly, say so: '
      + 'the larger model is set up under Settings, Voice input.'
    : `\nRecognized with ${value.model} on this computer.`
  const lines = value.segments.map(seg =>
    `[${formatAudioTimestamp(seg.start)} - ${formatAudioTimestamp(seg.end)}] ${seg.text}`)
  return `${header}\n${lines.join('\n')}${by}${heard}`
}

function validateWindow(args: { start?: number; end?: number }): { start: number; end?: number } {
  const problems: string[] = []
  const start = args.start ?? 0
  if (!Number.isFinite(start) || start < 0) problems.push('start must be zero or more seconds')
  if (args.end !== undefined && (!Number.isFinite(args.end) || args.end <= start)) {
    problems.push('end must be greater than start')
  }
  if (problems.length > 0) throw new ToolArgsError(problems)
  return { start, ...args.end === undefined ? {} : { end: args.end } }
}

/**
 * Register the `read_audio` tool on the current Host scope.
 * @param ctx - plugin context carrying `tools`, `fs`, and `workingDirectory`.
 * @param config - validated FFmpeg, chunking, and model directory configuration.
 * @param internals - optional deterministic test seams (decoder, VAD, recognizer, fetch).
 */
export function apply(ctx: Context, config: Config, internals: ToolAudioInternals = {}): void {
  // Speech is an optional plugin: the tool exists only while it is mounted.
  ctx.inject(['textToSpeech'], (scope) => {
    registerSpeechTool(scope, (scope.get as (name: string) => unknown)('textToSpeech') as SpeechService)
  })

  const resolvedModelDir = config.modelDir ?? join(resolveDshHome(), 'models', 'whisper-tiny')

  ctx.tools.register(defineTool({
    name: 'read_audio',
    description: 'Transcribe a local audio file (WAV, MP3, M4A, OGG, FLAC, WebM, Opus and other FFmpeg formats) '
      + 'on this computer, in the language that is spoken, returning timestamped speech segments, and name what else is heard (music, instruments, birds, water, engines); '
      + 'install no other recognizer and draw no spectrograms. '
      + 'Use start and end to read one slice of a long recording.',
    parameters: {
      file_path: { type: 'string', required: true, description: 'Path to the audio file, resolved by the filesystem backend.' },
      start: { type: 'number', description: 'Seconds from the start of the audio where transcription begins; default 0.' },
      end: { type: 'number', description: 'Seconds from the start of the audio where transcription ends; default the end.' },
      language: { type: 'string', description: 'Optional ISO language hint (for example "en"); omit for auto-detection.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true, description: 'Canonical absolute path in the filesystem execution world.' },
          duration: { type: 'number', required: true, description: 'Duration in seconds of the transcribed audio window.' },
          start: { type: 'number', required: true },
          end: { type: 'number' },
          segments: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                start: { type: 'number', required: true },
                end: { type: 'number', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
          text: { type: 'string', required: true, description: 'Full transcript joined across all segments.' },
          sounds: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                start: { type: 'number', required: true },
                end: { type: 'number', required: true },
                name: { type: 'string', required: true },
                sure: { type: 'number', required: true },
              },
            },
          },
          model: { type: 'string', description: 'Speech model that recognized it; absent for the small built-in one.' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderAudioRead(value) }],
      presentationMeta: (_args, value) => ({ path: value.path }),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (args.file_path.trim().length === 0) throw new ToolArgsError(['file_path must be a non-empty string'])
      const window = validateWindow(args)
      const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const target = await ctx.fs.resolve(args.file_path, { ...cwd === undefined ? {} : { cwd }, signal: exec.signal })
      const info = await ctx.fs.stat(target, exec.signal)
      if (info === undefined) {
        ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
        throw new FsError(`cannot read "${target.displayPath}": not found`, 'FS_NOT_FOUND')
      }
      if (info.type !== 'file') throw new FsError(`cannot read "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
      const path = ctx.fs.processPath(target)
      if (ctx.fs.processPathFromHostPath(path) !== path) {
        throw new AudioError(
          `cannot read "${target.displayPath}": the file is not on this computer; copy it into a local folder first`,
          'AUDIO_NOT_LOCAL',
        )
      }
      await ctx.fs.readByteRange(target, { offset: 0, length: 1 }, exec.signal)
      ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)

      const language = (args.language ?? config.language).trim()
      const recognizer = internals.recognizer === undefined
        ? serviceRecognizer((ctx.get as (name: string) => unknown)('speechToText') as LocalSpeechService | undefined, language, exec.signal)
        : undefined
      const transcribeOptions: TranscribeAudioOptions = {
        ffmpegPath: config.ffmpegPath,
        timeoutMs: config.timeoutSeconds * 1000,
        chunkSeconds: config.chunkSeconds,
        modelDir: resolvedModelDir,
        startSeconds: window.start,
        ...window.end === undefined ? {} : { endSeconds: window.end },
        ...language === '' ? {} : { language },
        signal: exec.signal,
        ...internals.run === undefined ? {} : { run: internals.run },
        ...internals.vad === undefined ? {} : { vad: internals.vad },
        ...internals.recognizer === undefined ? {} : { recognizer: internals.recognizer },
        ...recognizer === undefined ? {} : { recognizer },
        ...internals.fetchFn === undefined ? {} : { fetchFn: internals.fetchFn },
        // A test that brings its own words brings its own sounds too, or has none.
        ...internals.tagger === undefined && internals.recognizer === undefined ? {} : { tagger: internals.tagger ?? false },
      }

      const compute = (): Promise<AudioTranscriptionResult> =>
        transcribeAudioFile(path, target.displayPath, transcribeOptions)

      const cache = (ctx.get as (name: string) => unknown)('mediaCache') as OptionalMediaCache | undefined
      const cacheKeyVersion = `${recognizer?.name ?? AUDIO_PIPELINE_VERSION}:sounds1:s=${window.start}:e=${window.end ?? 'end'}:l=${language || 'auto'}:c=${config.chunkSeconds}`
      const result = cache === undefined
        ? await compute()
        : await cache.getOrComputeFile(path, 'audio_transcript', cacheKeyVersion, compute)

      return {
        path,
        duration: result.durationSeconds,
        start: window.start,
        ...window.end === undefined ? {} : { end: window.end },
        segments: [...result.segments],
        text: result.text,
        ...recognizer === undefined ? {} : { model: recognizer.name },
        ...result.sounds === undefined ? {} : { sounds: [...result.sounds] },
      } satisfies AudioReadValue
    },
  }))
}

/**
 * Presentation view exported for tool renderers.
 * @param view - call view carrying the audio file path.
 * @returns the unchanged call view.
 */
export function describeAudioCall(view: GenericCallView): GenericCallView {
  return view
}
