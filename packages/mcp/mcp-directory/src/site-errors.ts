/**
 * Typed failures of website sessions and their browser profiles. Expected failures carry a stable code so callers
 * and the settings page can tell an invalid profile binding, a locked browser and a failed start apart.
 * @module @hackdevcode/dsh-mcp-directory/site-errors
 */

import { HarnessError } from '@hackdevcode/dsh-error'

/** Machine-routable failure codes of website-session browser handling. */
export type SiteErrorCode =
  | 'SITE_INVALID_ARGUMENT'
  | 'SITE_NOT_FOUND'
  | 'SITE_PROFILE_BINDING_INVALID'
  | 'SITE_PROFILE_UNSAFE_DIRECTORY'
  | 'SITE_PROFILE_NOT_FOUND'
  | 'SITE_BROWSER_UNAVAILABLE'
  | 'SITE_BROWSER_LOCKED'
  | 'SITE_PROFILE_NOT_DRIVEABLE'
  | 'SITE_BROWSER_START_FAILED'
  | 'SITE_BROWSER_ATTACH_FAILED'

/** Typed failure of a website session, its Chrome profile binding or its browser. */
export class SiteError extends HarnessError {
  /** Stable failure code consumers route on. */
  override readonly code: SiteErrorCode

  /**
   * Create a typed website-session error.
   * @param message - actionable explanation for the person or agent.
   * @param code - stable machine code.
   * @param options - optional underlying cause.
   */
  constructor(message: string, code: SiteErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
