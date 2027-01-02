/**
 * Durable tool-registry vocabulary shared with type-only consumers.
 *
 * @module @hackdevcode/dsh-tools/types
 */

declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    /** Tool availability changes supplied by the tool registry. */
    'tool-registry': { kind: 'tool-registry' }
  }
}

export {}
