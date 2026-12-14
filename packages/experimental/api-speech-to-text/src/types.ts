/** JSON-safe inputs and results of the experimental speech Remote namespace. */
import type { SpeechFailureCode, SpeechProviderId, SpeechSnapshot } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import type {} from '@hackdevcode/dsh-typert-protocol'

declare module '@hackdevcode/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Audio encoding or intake limits prevented transcription. */
    'speech/invalid-audio': { readonly reason: string }
    /** The selected provider rejected transcription; `code` is present when the provider classified the failure. */
    'speech/transcription-failed': { readonly reason: string; readonly code?: SpeechFailureCode }
  }
}

/** Complete recording submitted for transcription, separate from Session admission. */
export interface TranscriptionRequest {
  readonly audioBase64: string
  readonly providerId?: SpeechProviderId
  readonly language?: string
  /** Optional vocabulary or spelling prompt forwarded to providers that support prompt biasing. */
  readonly initialPrompt?: string
  /** Override whether optional LLM clean-up runs on this transcript (defaults to saved preference). */
  readonly cleanup?: boolean
}

/** One VAD-segmented speech phrase submitted for fast live partial transcription while recording. */
export interface PhraseTranscriptionRequest extends TranscriptionRequest {
  /** Monotonic zero-based phrase index within the active recording session. */
  readonly phraseIndex?: number
  /** Previously recognized text in the same recording used to bias Whisper continuity. */
  readonly previousText?: string
}

/** Current provider choices and audio intake limits. */
export interface SpeechCatalog extends SpeechSnapshot {
  readonly maxAudioBytes: number
  readonly maxDurationSeconds: number
}
