/** Typed local Whisper speech provider failures. @module @hackdevcode/dsh-speech-to-text-whisper/error */

import { HarnessError } from '@hackdevcode/dsh-error'

/**
 * Every operational failure classified by `@hackdevcode/dsh-speech-to-text-whisper`
 * outside `SpeechDownloadError` and `SpeechInputError`.
 */
export const SPEECH_WHISPER_ERROR_CODES = [
  'SPEECH_WHISPER_INVALID_CONFIG',
  'SPEECH_WHISPER_UNSUPPORTED_PLATFORM',
  'SPEECH_WHISPER_INVALID_SOURCE',
  'SPEECH_WHISPER_CONFLICT',
  'SPEECH_WHISPER_NOT_READY',
  'SPEECH_WHISPER_QUEUE_FULL',
  'SPEECH_WHISPER_VERIFICATION_FAILED',
  'SPEECH_WHISPER_WORKER_FAILED',
  'SPEECH_WHISPER_RESPONSE_TOO_LARGE',
] as const

/** One operational Whisper speech failure code. */
export type SpeechWhisperErrorCode = typeof SPEECH_WHISPER_ERROR_CODES[number]

/** Typed local Whisper speech provider failure; `code` is one of {@link SPEECH_WHISPER_ERROR_CODES}. */
export class SpeechWhisperError extends HarnessError {
  override readonly code: SpeechWhisperErrorCode

  /**
   * @param message - human-readable explanation of the failure.
   * @param code - stable failure code.
   * @param options - optional underlying cause.
   */
  constructor(message: string, code: SpeechWhisperErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'SpeechWhisperError'
    this.code = code
  }
}
