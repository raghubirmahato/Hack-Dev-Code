/** Local multilingual Whisper ONNX provider; activation performs no downloads or model loading. */
import { isAbsolute } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-experimental-speech-to-text'
import type {} from '@hackdevcode/dsh-subprocess'
import type { SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import { Config } from './config.ts'
import { SpeechWhisperError } from './error.ts'
import { WHISPER_LANGUAGES } from './input.ts'
import { WhisperWorker, type WhisperWorkerInternals } from './recognizer.ts'
import { estimateVariantBytes } from './runtime.ts'

export { Config, type WhisperModelVariant } from './config.ts'
export { classifyDownloadFailure, SpeechDownloadError } from './download-error.ts'
export { SPEECH_WHISPER_ERROR_CODES, SpeechWhisperError, type SpeechWhisperErrorCode } from './error.ts'
export {
  buildTranscriber,
  createTranscriber,
  normalizeDetectedLanguage,
  splitSpeechForWhisper,
  WHISPER_MAX_WINDOW_SECONDS,
  type InferenceConfig,
  type NativeWhisperConfig,
  type VadEngine,
  type WhisperRecognitionResult,
  type WhisperRecognizerEngine,
  type WhisperStream,
} from './inference.ts'
export { boundWhisperPrompt, MAX_INITIAL_PROMPT_BYTES, SpeechInputError, validateInput, WHISPER_LANGUAGES } from './input.ts'
export { orderModelSources } from './model-sources.ts'
export { INITIAL_PROMPT_HEADER, startRecognitionServer } from './process-server.ts'
export { readReady, readTranscript, WhisperWorker, type WhisperWorkerInternals } from './recognizer.ts'
export {
  downloadAsset,
  estimateVariantBytes,
  inspectRuntime,
  loadRuntimeLock,
  prepareRuntime,
  type Asset,
  type RuntimeLock,
  type RuntimePaths,
  type WhisperModelAssets,
} from './runtime.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'speech-to-text-whisper'
/** Required Host services. */
export const inject = ['speechToText', 'subprocess']

const VARIANT_LABELS: Readonly<Record<Config['model'], string>> = {
  turbo: 'Whisper Turbo (INT8)',
  'large-v3': 'Whisper Large-v3 (INT8)',
  medium: 'Whisper Medium (INT8)',
  small: 'Whisper Small (INT8)',
}

/**
 * Register the local multilingual Whisper recognizer and inspect disk caches without downloading or loading models.
 * @param ctx - Host registry and subprocess owner.
 * @param config - validated runtime configuration.
 * @param internals - optional deterministic test hooks.
 */
export function apply(ctx: Context, config: Config, internals?: WhisperWorkerInternals): void {
  for (const path of [config.dataRoot, config.modelDirectory, config.vadModelPath]) {
    if (path !== undefined && !isAbsolute(path)) {
      throw new SpeechWhisperError(`Whisper paths must be absolute: ${path}`, 'SPEECH_WHISPER_INVALID_CONFIG')
    }
  }
  for (const origin of config.modelOrigin === undefined ? config.modelOrigins : [config.modelOrigin]) new URL(origin)
  const worker = new WhisperWorker(ctx, config, internals)
  const { diskBytes, memoryBytes } = estimateVariantBytes(config.model, config.fastEnglish)
  ctx.effect(() => {
    const unregister = ctx.speechToText.register({
      info: {
        id: config.providerId as SpeechProviderId,
        name: VARIANT_LABELS[config.model],
        location: 'host-local',
        languages: WHISPER_LANGUAGES,
        downloadSources: worker.downloadSources,
        setupEstimate: {
          recommendedDiskBytes: diskBytes,
          expectedMemoryBytes: memoryBytes,
          minimumMinutes: 1,
          maximumMinutes: 15,
        },
      },
      preparation: worker,
      transcribe: async (input, signal) => await worker.transcribe(input, signal),
    })
    worker.inspect()
    return async () => {
      const removing = unregister()
      await worker.dispose()
      await removing
    }
  })
}
