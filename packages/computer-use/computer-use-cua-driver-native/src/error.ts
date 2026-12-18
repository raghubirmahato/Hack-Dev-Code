/** Machine-routable Cua Driver SDK failures. @module */

import { HarnessError } from '@hackdevcode/dsh-error'

/**
 * Every {@link CuaDriverError} code:
 * - `CUA_DRIVER_FAILED` — the native SDK or desktop helper rejected the operation; inspect fresh desktop state before retrying.
 * - `CUA_DRIVER_INVALID_RESULT` — the native SDK or helper returned unexpected or non-JSON output; report rather than retrying unchanged.
 * - `CUA_DRIVER_INVALID_ARGUMENT` — a tool or helper argument violated a documented constraint; correct the input before retrying.
 * - `CUA_DRIVER_NOT_FOUND` — the named display, window, control, or playbook does not exist; inspect current state and pick another target.
 * - `CUA_DRIVER_CONFLICT` — multiple targets match ambiguously or another task holds a window reservation; disambiguate or wait.
 * - `CUA_DRIVER_REJECTED` — security policy, elevation settings, or the user refused the operation; stop and explain.
 * - `CUA_DRIVER_TIMEOUT` — a wait or helper deadline elapsed before the expected outcome appeared; inspect state before retrying.
 * - `CUA_DRIVER_UNAVAILABLE` — a required helper, platform capability, or stored artifact is unavailable or closed.
 */
export const CUA_DRIVER_ERROR_CODES = [
  'CUA_DRIVER_FAILED',
  'CUA_DRIVER_INVALID_RESULT',
  'CUA_DRIVER_INVALID_ARGUMENT',
  'CUA_DRIVER_NOT_FOUND',
  'CUA_DRIVER_CONFLICT',
  'CUA_DRIVER_REJECTED',
  'CUA_DRIVER_TIMEOUT',
  'CUA_DRIVER_UNAVAILABLE',
] as const

/** One code from {@link CUA_DRIVER_ERROR_CODES}. */
export type CuaDriverErrorCode = typeof CUA_DRIVER_ERROR_CODES[number]

/** Cua Driver native SDK failure carrying a stable {@link CuaDriverErrorCode}; the SDK's error is its `cause`. */
export class CuaDriverError extends HarnessError {
  override readonly code: CuaDriverErrorCode

  /**
   * @param message - names the failed Cua Driver tool or the SDK's own message.
   * @param code - the failure class consumers route on.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, code: CuaDriverErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'CuaDriverError'
    this.code = code
  }
}
