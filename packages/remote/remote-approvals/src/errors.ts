/**
 * Typed error definitions for `@hackdevcode/dsh-remote-approvals`.
 * @module @hackdevcode/dsh-remote-approvals/errors
 */

import { HarnessError } from '@hackdevcode/dsh-error'

/** Stable machine-routable failure codes raised by remote approvals. */
export type RemoteApprovalErrorCode =
  | 'REMOTE_APPROVAL_DISABLED'
  | 'REMOTE_APPROVAL_KILL_SWITCH'
  | 'REMOTE_APPROVAL_UNAUTHORIZED'
  | 'REMOTE_APPROVAL_FORBIDDEN'
  | 'REMOTE_APPROVAL_RISK_EXCEEDED'
  | 'REMOTE_APPROVAL_RATE_LIMITED'
  | 'REMOTE_APPROVAL_INVALID_CONFIG'
  | 'REMOTE_APPROVAL_PAYLOAD_TOO_LARGE'
  | 'REMOTE_APPROVAL_INVALID_PAIRING_CODE'
  | 'REMOTE_APPROVAL_NOT_FOUND'
  | 'REMOTE_APPROVAL_TIMEOUT'
  | 'REMOTE_APPROVAL_ABORTED'
  | 'REMOTE_APPROVAL_PUSH_FAILED'
  | 'REMOTE_APPROVAL_STORAGE_ERROR'

/**
 * Structured error thrown for expected failures in the remote-approvals subsystem.
 */
export class RemoteApprovalError extends HarnessError {
  /** Stable machine-routable failure code for remote-approval outcomes. */
  override readonly code: RemoteApprovalErrorCode

  /**
   * Construct a remote-approval error with a stable code and optional cause.
   * @param message - human-readable summary of the failure.
   * @param code - machine-routable {@link RemoteApprovalErrorCode}.
   * @param options - optional standard error options including `cause`.
   */
  constructor(message: string, code: RemoteApprovalErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
