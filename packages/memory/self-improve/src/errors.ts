/**
 * Typed error class and machine-routable error codes for self-improvement limits.
 * @module @hackdevcode/dsh-self-improve/errors
 */

import { HarnessError } from '@hackdevcode/dsh-error'

/** Stable machine-routable error codes emitted by `@hackdevcode/dsh-self-improve`. */
export type SelfImproveErrorCode =
  | 'SELF_IMPROVE_PROTECTED_PATH'
  | 'SELF_IMPROVE_INVALID_PROPOSAL'
  | 'SELF_IMPROVE_GIT_ERROR'
  | 'SELF_IMPROVE_STAGE_FAILED'
  | 'SELF_IMPROVE_APPLY_FAILED'
  | 'SELF_IMPROVE_COMMIT_FAILED'
  | 'SELF_IMPROVE_ROLLBACK_FAILED'
  | 'SELF_IMPROVE_RECOVERY_FAILED'
  | 'SELF_IMPROVE_EVAL_FAILED'

/** Structured details attached to a `SelfImproveError`. */
export interface SelfImproveErrorOptions extends ErrorOptions {
  /** Offending path, when the error relates to a specific file edit. */
  readonly path?: string
  /** Protected-path rule identifier that rejected the edit, if applicable. */
  readonly ruleId?: string
}

/**
 * Domain error thrown by `@hackdevcode/dsh-self-improve` for sandbox violations,
 * invalid proposals, git worktree failures, staging/commit failures, and
 * journal recovery or rollback failures.
 */
export class SelfImproveError extends HarnessError {
  /** Machine-routable self-improvement failure code. */
  override readonly code: SelfImproveErrorCode
  /** Offending path, when the error relates to a specific file edit. */
  readonly path?: string
  /** Protected-path rule identifier that rejected the edit, if applicable. */
  readonly ruleId?: string

  /**
   * Create a typed self-improvement domain error.
   * @param message - human-readable diagnostic explaining what failed.
   * @param code - stable failure code for programmatic routing.
   * @param options - optional cause, offending path, and protected-path rule identifier.
   */
  constructor(message: string, code: SelfImproveErrorCode, options?: SelfImproveErrorOptions) {
    super(message, code, options?.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
    if (options?.path !== undefined) this.path = options.path
    if (options?.ruleId !== undefined) this.ruleId = options.ruleId
  }
}
