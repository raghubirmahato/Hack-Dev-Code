/** Typed `read_audio` and `create_speech` failures. @module @hackdevcode/dsh-tool-audio/error */

import { HarnessError } from '@hackdevcode/dsh-error'

/**
 * Every audio tool failure classified by this package:
 *
 * - `AUDIO_DECODER_UNAVAILABLE`: FFmpeg is not installed or not on PATH.
 * - `AUDIO_NOT_LOCAL`: the audio file is outside the local host filesystem.
 * - `AUDIO_UNREADABLE`: FFmpeg could not decode a valid audio stream or WAV payload.
 * - `AUDIO_WINDOW_INVALID`: `start` / `end` do not select a valid slice.
 * - `AUDIO_TIMED_OUT`: decoding exceeded the configured timeout.
 * - `AUDIO_MODEL_DOWNLOAD_FAILED`: first-use download of a Whisper or Silero VAD asset failed.
 * - `AUDIO_MODEL_CHECKSUM_MISMATCH`: downloaded or cached model failed its pinned SHA-256 check.
 * - `AUDIO_RECOGNIZER_UNAVAILABLE`: `sherpa-onnx-node` could not be loaded on this host.
 * - `AUDIO_VOICE_UNAVAILABLE`: no ready speech provider speaks the language.
 * - `AUDIO_NOT_SAVED`: the spoken file may not be written here.
 */
export const AUDIO_ERROR_CODES = [
  'AUDIO_DECODER_UNAVAILABLE',
  'AUDIO_NOT_LOCAL',
  'AUDIO_UNREADABLE',
  'AUDIO_WINDOW_INVALID',
  'AUDIO_TIMED_OUT',
  'AUDIO_MODEL_DOWNLOAD_FAILED',
  'AUDIO_MODEL_CHECKSUM_MISMATCH',
  'AUDIO_RECOGNIZER_UNAVAILABLE',
  'AUDIO_VOICE_UNAVAILABLE',
  'AUDIO_NOT_SAVED',
] as const

/** One audio tool failure code. */
export type AudioErrorCode = typeof AUDIO_ERROR_CODES[number]

/** Typed audio tool failure; `code` is one of {@link AUDIO_ERROR_CODES}. */
export class AudioError extends HarnessError {
  override readonly code: AudioErrorCode

  /**
   * @param message - actionable failure summary.
   * @param code - stable failure code.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, code: AudioErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AudioError'
    this.code = code
  }
}
