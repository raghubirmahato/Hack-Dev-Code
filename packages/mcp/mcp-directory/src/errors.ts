/**
 * Typed failures for the MCP directory, OAuth connectors, website sessions,
 * App Control probing/verification, and directory skill installation.
 * @module @hackdevcode/dsh-mcp-directory/errors
 */

import { HarnessError } from '@hackdevcode/dsh-llm'

/** Every machine-routable failure raised by the MCP directory package. */
export const MCP_DIRECTORY_ERROR_CODES = [
  'MCP_DIRECTORY_INVALID_ARGUMENT',
  'MCP_DIRECTORY_NOT_FOUND',
  'MCP_DIRECTORY_ALREADY_EXISTS',
  'MCP_DIRECTORY_CONFLICT',
  'MCP_DIRECTORY_UNAVAILABLE',
  'MCP_DIRECTORY_CANCELLED',
  'MCP_DIRECTORY_TIMEOUT',
  'MCP_DIRECTORY_OAUTH_INVALID_STATE',
  'MCP_DIRECTORY_OAUTH_FAILED',
  'MCP_DIRECTORY_BROWSER_FAILED',
  'MCP_DIRECTORY_VERIFY_FAILED',
  'MCP_DIRECTORY_DISCOVERY_FAILED',
  'MCP_DIRECTORY_BUILDER_FAILED',
  'MCP_DIRECTORY_SKILL_INSTALL_FAILED',
] as const

/** One {@link McpDirectoryError} code. */
export type McpDirectoryErrorCode = typeof MCP_DIRECTORY_ERROR_CODES[number]

/** Typed MCP directory failure; `code` is one of {@link MCP_DIRECTORY_ERROR_CODES}. */
export class McpDirectoryError extends HarnessError {
  override readonly code: McpDirectoryErrorCode

  /**
   * @param message - actionable failure description.
   * @param code - machine-routable failure code.
   * @param options - optional underlying cause.
   */
  constructor(message: string, code: McpDirectoryErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'McpDirectoryError'
    this.code = code
  }
}
