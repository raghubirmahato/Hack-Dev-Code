/**
 * Typed domain errors for the self-improving website playbooks service.
 * @module @hackdevcode/dsh-website-playbooks/errors
 */

import { HarnessError } from '@hackdevcode/dsh-error'

/** Machine-routable failure codes emitted by {@link WebsitePlaybooksError}. */
export type WebsitePlaybooksErrorCode =
  | 'WEBSITE_PLAYBOOK_INVALID_DOMAIN'
  | 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT'
  | 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND'
  | 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING'
  | 'WEBSITE_PLAYBOOK_MISSING_DOMAIN'
  | 'WEBSITE_PLAYBOOK_NOT_FOUND'
  | 'WEBSITE_PLAYBOOK_VERSION_NOT_FOUND'
  | 'WEBSITE_PLAYBOOK_NO_PREVIOUS_VERSION'
  | 'WEBSITE_PLAYBOOK_INVALID_METRICS'
  | 'WEBSITE_PLAYBOOK_DB_ERROR'

/**
 * Domain error thrown when a website domain is malformed, a proposal cannot be
 * located or is no longer pending, or required playbook inputs are missing.
 */
export class WebsitePlaybooksError extends HarnessError {
  /** Machine-routable website playbooks failure code. */
  override readonly code: WebsitePlaybooksErrorCode

  /**
   * Create a typed website playbooks error.
   * @param message - human-readable diagnostic describing what failed.
   * @param code - stable failure code for programmatic routing.
   * @param options - optional error options carrying the underlying cause.
   */
  constructor(message: string, code: WebsitePlaybooksErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
