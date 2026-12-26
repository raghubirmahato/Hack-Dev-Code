/**
 * Typed domain errors for the persistent memory store.
 * @module @hackdevcode/dsh-memory-store/errors
 */

import { HarnessError } from '@hackdevcode/dsh-error'

/** Machine-routable failure codes emitted by {@link MemoryStoreError}. */
export type MemoryStoreErrorCode =
  | 'MEMORY_INVALID_ARGUMENT'
  | 'MEMORY_NOT_FOUND'
  | 'MEMORY_VECTOR_INVALID'
  | 'MEMORY_DB_ERROR'
  | 'MEMORY_LOOK_FAILED'

/**
 * Domain error thrown when a memory store request is invalid, targets a missing
 * playbook, supplies a malformed embedding vector, or fails against SQLite.
 */
export class MemoryStoreError extends HarnessError {
  /** Machine-routable memory store failure code. */
  override readonly code: MemoryStoreErrorCode

  /**
   * Create a typed memory store error.
   * @param message - human-readable diagnostic explaining what failed and how to recover.
   * @param code - stable failure code for programmatic routing.
   * @param options - optional error options carrying the underlying cause.
   */
  constructor(message: string, code: MemoryStoreErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
