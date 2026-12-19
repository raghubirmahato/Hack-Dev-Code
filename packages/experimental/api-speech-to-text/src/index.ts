/** Authenticated, cancellation-aware Client access to the speech capability. */
import { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import { SpeechTranscriptionError } from '@hackdevcode/dsh-experimental-speech-to-text'
import type { SpeechPreparationOptions, SpeechProviderId, SpeechSelectionPatch, Transcript } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import type { PhraseTranscriptionRequest, SpeechCatalog, TranscriptionRequest } from './types.ts'
import { validateWave } from '@hackdevcode/dsh-experimental-speech-to-text/wave'
import { cleanDictationTranscript, DEFAULT_CLEANUP_TIMEOUT_MS } from './cleanup.ts'
import { applyVocabularySpellings, canonicalizeDictationTerms } from './glossary.ts'

export type * from './types.ts'
export {
  buildCleanupUserMessage, cleanDictationTranscript, DEFAULT_CLEANUP_TIMEOUT_MS, DICTATION_CLEANUP_PROMPT,
  MIN_CLEANUP_MAX_TOKENS,
} from './cleanup.ts'
export type { CleanupOptions, CleanupResult } from './cleanup.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Experimental speech Remote controller. */
    speechController: SpeechController
  }
}

/** Limits applied before decoding or calling a provider. */
export interface Config {
  /** Maximum decoded WAV bytes per request. */
  maxAudioBytes: number
  /** Maximum PCM recording duration in seconds. */
  maxDurationSeconds: number
  /** Maximum time in milliseconds to wait for optional LLM dictation clean-up before falling back to raw text. */
  cleanupTimeoutMs?: number
}

/** Speech calls never activate or submit to an Agent. */
export default class SpeechController extends TypertRemoteService {
  static inject = ['speechToText', 'typert']
  static Config: z<Config> = z.object({
    maxAudioBytes: z.natural().min(46).default(4 * 1024 * 1024),
    maxDurationSeconds: z.number().min(1).default(120),
    cleanupTimeoutMs: z.natural().min(50).default(DEFAULT_CLEANUP_TIMEOUT_MS),
  })

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'speechController', { namespace: 'speech' })
  }

  /**
   * Read provider choices without preparing a recognizer.
   * @returns available providers, resolved default, and recording limits.
   */
  @Remote
  catalog(): SpeechCatalog {
    return {
      ...this.ctx.speechToText.snapshot(),
      maxAudioBytes: this.config.maxAudioBytes,
      maxDurationSeconds: this.config.maxDurationSeconds,
    }
  }

  /**
   * Follow provider readiness independently of Session and preparation lifetimes.
   * @param signal - Client observation lifetime.
   * @returns initial and subsequent complete readiness snapshots.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<SpeechCatalog> {
    for await (const snapshot of this.ctx.speechToText.follow(signal)) {
      yield { ...snapshot, maxAudioBytes: this.config.maxAudioBytes, maxDurationSeconds: this.config.maxDurationSeconds }
    }
  }

  /**
   * Persist the user's recognition preferences.
   * @param patch - changed preference fields.
   * @returns after preferences are saved.
   */
  @Remote
  configure(patch: SpeechSelectionPatch): Promise<void> { return this.ctx.speechToText.configure(patch) }

  /**
   * Start or join one Host-owned preparation task.
   * @param providerId - selected recognizer.
   * @param options - task-local source selection validated by the provider.
   */
  @Remote
  prepare(providerId: SpeechProviderId, options?: SpeechPreparationOptions): void { this.ctx.speechToText.prepare(providerId, options) }

  /**
   * Explicitly cancel resource preparation.
   * @param providerId - selected recognizer.
   * @returns after the preparation task settles.
   */
  @Remote
  cancelPreparation(providerId: SpeechProviderId): Promise<void> { return this.ctx.speechToText.cancelPreparation(providerId) }

  private async runTranscription(
    request: TranscriptionRequest,
    signal: AbortSignal,
    defaultCleanup: boolean,
    extraPrompt?: string,
  ): Promise<Transcript> {
    signal.throwIfAborted()
    const encoded = request.audioBase64
    if (encoded.length > Math.ceil(this.config.maxAudioBytes / 3) * 4) {
      throw new RemoteError('speech/invalid-audio', 'Audio is invalid or exceeds the configured byte limit', { reason: 'encoding-or-size' })
    }
    const audio = Buffer.from(encoded, 'base64')
    try {
      if (audio.toString('base64') !== encoded) throw new Error('Audio must use canonical base64 encoding')
      if (audio.length > this.config.maxAudioBytes) throw new Error('Audio exceeds the configured byte limit')
      validateWave(audio, this.config.maxDurationSeconds)
      const combinedPrompt = [request.initialPrompt?.trim(), extraPrompt?.trim()]
        .filter((part): part is string => part !== undefined && part.length > 0)
        .join(' ')
      const spec = this.ctx.speechToText.resolve({
        audio,
        ...request.providerId === undefined ? {} : { providerId: request.providerId },
        ...request.language === undefined ? {} : { language: request.language },
        ...combinedPrompt.length === 0 ? {} : { initialPrompt: combinedPrompt },
      })
      const transcript = await this.ctx.speechToText.transcribe(spec, signal)
      signal.throwIfAborted()
      const prefs = this.ctx.speechToText.dictationPreferences()
      const normalized = applyVocabularySpellings(canonicalizeDictationTerms(transcript.text), prefs.vocabulary)
      const canonicalTranscript = normalized === transcript.text ? transcript : { ...transcript, text: normalized }
      const shouldClean = request.cleanup ?? (defaultCleanup && prefs.cleanup)
      if (!shouldClean || canonicalTranscript.text.trim().length === 0) return canonicalTranscript
      const cleaned = await cleanDictationTranscript(this.ctx, canonicalTranscript.text, {
        vocabulary: prefs.vocabulary,
        ...canonicalTranscript.language === undefined ? {} : { language: canonicalTranscript.language },
        timeoutMs: this.config.cleanupTimeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS,
        signal,
      })
      signal.throwIfAborted()
      return cleaned.cleaned
        ? { ...canonicalTranscript, text: applyVocabularySpellings(canonicalizeDictationTerms(cleaned.text), prefs.vocabulary) }
        : canonicalTranscript
    } catch (error) {
      signal.throwIfAborted()
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('speech/transcription-failed', reason,
        error instanceof SpeechTranscriptionError ? { reason, code: error.code } : { reason })
    }
  }

  /**
   * Validate and transcribe one recording through the explicit provider selection.
   * @param request - canonical WAV encoded as base64, provider id, language hint, and optional clean-up override.
   * @param signal - Client cancellation or Remote contribution disposal.
   * @returns final transcript without adding a Session event.
   */
  @Remote
  async transcribe(request: TranscriptionRequest, signal: AbortSignal): Promise<Transcript> {
    return await this.runTranscription(request, signal, true)
  }

  /**
   * Transcribe one VAD-segmented speech phrase while recording so partial text appears live in the draft.
   * Defaults clean-up to off for low latency while preserving personal vocabulary and prior-phrase context.
   * @param request - phrase WAV encoded as base64, provider id, language hint, and optional previous context.
   * @param signal - Client cancellation or Remote contribution disposal.
   * @returns phrase transcript without adding a Session event.
   */
  @Remote
  async transcribePhrase(request: PhraseTranscriptionRequest, signal: AbortSignal): Promise<Transcript> {
    const tailContext = request.previousText?.trim().slice(-200)
    return await this.runTranscription(request, signal, false, tailContext)
  }
}
