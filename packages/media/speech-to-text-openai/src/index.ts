/**
 * Opt-in cloud speech recognition through any OpenAI-compatible `/audio/transcriptions` provider
 * configured in Settings -> Models (Groq, OpenAI, or compatible base URL). Audio leaves this machine
 * only when the user explicitly selects this provider.
 * @module @hackdevcode/dsh-speech-to-text-openai
 */
import type { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/cordis-plugin-loader'
import type {} from '@hackdevcode/dsh-credentials'
import { SpeechTranscriptionError } from '@hackdevcode/dsh-experimental-speech-to-text'
import type { SpeechInput, SpeechPreparationState, SpeechProviderId, Transcript } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import { validateWave } from '@hackdevcode/dsh-experimental-speech-to-text/wave'
import { WHISPER_LANGUAGES } from '@hackdevcode/dsh-speech-to-text-whisper'
import { CloudReadiness } from './availability.ts'
import { Config } from './config.ts'
import { attemptCloudTranscription } from './request.ts'
import { isCloudProviderConfigured, resolveCloudTarget } from './resolve.ts'

export { CloudReadiness, type ReadinessInspection } from './availability.ts'
export { Config } from './config.ts'
export {
  attemptCloudTranscription,
  buildTranscriptionFormData,
  mapHttpStatusToFailureCode,
  normalizeCloudLanguage,
  type CloudAttemptOutcome,
  type CloudTranscriptionRequest,
} from './request.ts'
export {
  buildTranscriptionsEndpoint,
  isCloudProviderConfigured,
  resolveCloudTarget,
  type ResolvedCloudTarget,
} from './resolve.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'speech-to-text-openai'
/** Required Host services (`credentials`, `llm`, and `settings` are read optionally via `ctx.get`). */
export const inject = ['speechToText']

/** Optional deterministic test hooks accepted by {@link apply}. */
export interface OpenAiSpeechInternals {
  readonly fetchFn?: typeof fetch
}

async function inspectReadiness(ctx: Context, config: Config): Promise<SpeechPreparationState> {
  const ready = await isCloudProviderConfigured(ctx, config)
  return ready ? { phase: 'ready' } : { phase: 'unavailable', reason: 'sign-in-required' }
}

async function transcribe(
  ctx: Context,
  config: Config,
  input: SpeechInput,
  signal: AbortSignal,
  internals: OpenAiSpeechInternals,
): Promise<Transcript> {
  const started = performance.now()
  if (input.audio.byteLength > config.maxAudioBytes) {
    throw new SpeechTranscriptionError('invalid-audio', 'Recording exceeds the cloud speech byte limit')
  }
  let audioSeconds: number
  try {
    audioSeconds = validateWave(input.audio, config.maxDurationSeconds)
  } catch (error) {
    throw new SpeechTranscriptionError(
      'invalid-audio',
      error instanceof Error ? error.message : 'Invalid WAV recording',
      { cause: error },
    )
  }
  const target = await resolveCloudTarget(ctx, config)
  const outcome = await attemptCloudTranscription({
    endpoint: target.endpoint,
    apiKey: target.apiKey,
    model: target.model,
    audio: input.audio,
    language: input.language,
    ...input.initialPrompt === undefined ? {} : { initialPrompt: input.initialPrompt },
    timeoutMs: config.timeoutMs,
    maxResponseBytes: config.maxResponseBytes,
    ...internals.fetchFn === undefined ? {} : { fetchFn: internals.fetchFn },
  }, signal)
  if (outcome.kind === 'failed') {
    throw new SpeechTranscriptionError(outcome.code, `Cloud speech recognition failed (${outcome.diagnostic})`)
  }
  const language = outcome.language ?? (input.language === 'auto' ? undefined : input.language)
  return {
    text: outcome.text,
    audioSeconds: outcome.durationSeconds ?? audioSeconds,
    inferenceSeconds: (performance.now() - started) / 1000,
    ...language === undefined ? {} : { language },
  }
}

/**
 * Register the opt-in OpenAI-compatible cloud recognizer (`openai-compatible-speech`) on `ctx.speechToText`.
 * Activation performs no network requests and copies no credentials.
 * @param ctx - Host context carrying `speechToText`.
 * @param config - validated cloud speech settings.
 * @param internals - optional deterministic test hooks.
 */
export function apply(ctx: Context, config: Config, internals: OpenAiSpeechInternals = {}): void {
  const readiness = new CloudReadiness(() => inspectReadiness(ctx, config))
  ctx.effect(() => () => { readiness.dispose() }, 'speech-to-text-openai: readiness')
  const refresh = (): void => { void readiness.refresh() }
  ctx.on('credentials/record-updated', refresh)
  ctx.on('credentials/reference-updated', refresh)
  ctx.on('loader/volatile-update', refresh)
  ctx.effect(() => ctx.speechToText.register({
    info: {
      id: config.providerId as SpeechProviderId,
      name: 'OpenAI-compatible cloud (audio leaves this machine)',
      location: 'cloud',
      authKind: 'api-key',
      languages: WHISPER_LANGUAGES,
    },
    preparation: readiness,
    transcribe: async (input, signal) => await transcribe(ctx, config, input, signal, internals),
  }), 'speech-to-text-openai: provider')
  refresh()
}
