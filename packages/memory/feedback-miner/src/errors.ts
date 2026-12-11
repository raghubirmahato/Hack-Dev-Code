/**
 * Typed domain errors for the feedback miner service.
 * @module @hackdevcode/dsh-feedback-miner/errors
 */

import { HarnessError } from '@hackdevcode/dsh-error'

/** Machine-routable failure codes emitted by {@link FeedbackMinerError}. */
export type FeedbackMinerErrorCode =
  | 'FEEDBACK_INVALID_ARGUMENT'
  | 'FEEDBACK_PROPOSAL_NOT_FOUND'
  | 'FEEDBACK_PROPOSAL_ALREADY_DECIDED'
  | 'FEEDBACK_DB_ERROR'

/**
 * Domain error thrown when a feedback signal is malformed, a proposal id is
 * unknown or already decided, or SQLite persistence fails.
 */
export class FeedbackMinerError extends HarnessError {
  /** Machine-routable feedback miner failure code. */
  override readonly code: FeedbackMinerErrorCode

  /**
   * Create a typed feedback miner error.
   * @param message - human-readable diagnostic describing the failure.
   * @param code - stable failure code for programmatic routing.
   * @param options - optional error options carrying the underlying cause.
   */
  constructor(message: string, code: FeedbackMinerErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
