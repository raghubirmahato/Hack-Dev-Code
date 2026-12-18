/**
 * Host-only workflow request and live-run handles. The browser-safe durable
 * vocabulary remains in `./types` so Client programs never import Agent or
 * host Cordis context declarations.
 *
 * @module @hackdevcode/dsh-workflow
 */

import type { Agent } from '@hackdevcode/dsh-agent'
import type {
  WorkflowMeta, WorkflowResult, WorkflowRunId,
} from './types.ts'

/**
 * One host function a script may call as `host(name, input)`. It runs in the host process, outside the script's
 * sandbox, with JSON in and JSON out; a rejection rejects the script's call. The signal aborts when the run is
 * cancelled.
 */
export type WorkflowHostFunction = (input: unknown, context: { readonly signal: AbortSignal }) => Promise<unknown>

/**
 * What a caller asks for when starting a workflow run. `meta` and `args` are
 * plain JSON data by the seam contract. `parent` is required because every
 * `agent()` spawned by the script is attributed to that live Agent.
 */
export interface WorkflowStartRequest {
  /** The plain-JS script body (top-level await allowed; ends with `return <json-value>`). */
  script: string
  /** The workflow's identity block, as plain JSON data (shape-validated by the engine). */
  meta: WorkflowMeta
  /** Optional input exposed verbatim to the script as the `args` global. */
  args?: unknown
  /** Optional engine-wide child-provider override for this run. */
  subagentProvider?: string
  /** Optional per-run total-child ceiling. */
  maxTotalAgents?: number
  /**
   * Optional per-run wall-clock deadline in milliseconds, overriding the
   * engine's configured `timeoutMs`. Must be a positive safe integer within
   * the Node timer range. On expiry the engine aborts the script and its
   * running children and resolves the result with `stopReason: 'error'` and
   * `errorCode: 'TIMEOUT'`.
   */
  timeoutMs?: number
  /** The agent on whose behalf the run executes (parent of every child). */
  parent: Agent
  /** Cancels the run when aborted. */
  signal?: AbortSignal
  /**
   * Named host functions the script may call as `host(name, input)`. The caller that starts the run owns them and
   * what they may do; a name not listed here rejects the script's call.
   */
  hostFunctions?: Readonly<Record<string, WorkflowHostFunction>>
}

/**
 * Holder-owned live workflow. `result` never rejects; consumers may cancel
 * and must call idempotent `dispose()` to await script and child quiescence.
 */
export interface WorkflowRun {
  readonly id: WorkflowRunId
  /** The validated meta block available before the script body runs. */
  readonly meta: WorkflowMeta
  readonly result: Promise<WorkflowResult>
  /** Cancel the run and its children. */
  cancel(reason?: string): void
  /** Cancel if needed and await script and child cleanup. */
  dispose(): Promise<void>
}
