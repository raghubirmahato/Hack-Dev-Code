/**
 * Coded failures of studying and recalling.
 * @module @hackdevcode/dsh-brain/errors
 */

import { HarnessError } from '@hackdevcode/dsh-error'

/** Stable failure codes of the brain. */
export type BrainErrorCode =
  | 'BRAIN_INVALID_ARGUMENT'
  | 'BRAIN_NOT_FOUND'
  | 'BRAIN_DB_ERROR'
  | 'BRAIN_UNSUPPORTED_SOURCE'
  | 'BRAIN_NO_TEXT'
  | 'BRAIN_SOURCE_UNREADABLE'
  | 'BRAIN_HELPER_MISSING'

/** A failure of studying, recalling or storing. */
export class BrainError extends HarnessError {
  /** Stable failure code. */
  override readonly code: BrainErrorCode

  /**
   * @param message - what failed and what to do about it.
   * @param code - stable code.
   * @param options - the underlying cause, when there is one.
   */
  constructor(message: string, code: BrainErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
