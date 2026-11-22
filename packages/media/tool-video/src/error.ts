/** Typed `read_video` failures. @module @hackdevcode/dsh-tool-video/error */

import { HarnessError } from '@hackdevcode/dsh-error'

/**
 * Every `read_video` failure the tool classifies itself:
 *
 * - `MODEL_CANNOT_USE_IMAGES`: the calling route accepts text only and nothing describes images for it.
 * - `VIDEO_DECODER_UNAVAILABLE`: FFmpeg (`ffmpeg` and `ffprobe`) is not installed or not on the search path.
 * - `VIDEO_NOT_LOCAL`: the file lives in an execution world this computer cannot open, such as a remote workspace.
 * - `VIDEO_UNREADABLE`: the file has no decodable video stream, or decoding failed.
 * - `VIDEO_WINDOW_INVALID`: `start` and `end` select no part of the video.
 * - `VIDEO_TIMED_OUT`: decoding took longer than the time bound; read a shorter window.
 *
 * Failures the attachment store classifies keep their `AttachmentError` codes.
 */
export const VIDEO_ERROR_CODES = [
  'MODEL_CANNOT_USE_IMAGES',
  'VIDEO_DECODER_UNAVAILABLE',
  'VIDEO_NOT_LOCAL',
  'VIDEO_UNREADABLE',
  'VIDEO_WINDOW_INVALID',
  'VIDEO_TIMED_OUT',
] as const

/** One `read_video` failure code. */
export type VideoErrorCode = typeof VIDEO_ERROR_CODES[number]

/** Typed `read_video` failure; `code` is one of {@link VIDEO_ERROR_CODES}. */
export class VideoError extends HarnessError {
  override readonly code: VideoErrorCode

  /**
   * @param message - model-facing refusal naming the file and the next step.
   * @param code - stable failure code.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, code: VideoErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'VideoError'
    this.code = code
  }
}
