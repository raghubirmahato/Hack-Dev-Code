/**
 * Audit log row types, verification outcomes, and plugin configuration.
 * @module @hackdevcode/dsh-audit-log/types
 */

/** Outcome of a tool call recorded in the audit log. */
export type AuditToolResultStatus = 'ok' | 'error' | 'denied' | 'aborted'

/**
 * Pre-execution policy decision captured for a tool call. An `ask` row records the settled approval outcome through
 * `approver` (`user` after a grant or rejection, `system` when no approval channel was available or the request was
 * cancelled) and `resultStatus`.
 */
export type AuditToolDecision = 'allow' | 'deny' | 'ask' | 'cancel'

/** Tool-call payload fields stored inside a `tool_call` audit row. */
export interface AuditToolCallPayload {
  /** Registered tool name. */
  readonly tool: string
  /** Lowercase hex SHA-256 hash over canonical JSON of the call arguments (raw arguments are never written). */
  readonly argumentHash: string
  /** Policy decision reached before execution. */
  readonly decision: AuditToolDecision
  /**
   * Entity that settled the call after execution: `policy` for an allowed call, `guard` for a denied one, `user` when
   * an `ask` was granted or rejected through the approval channel, or `system` when an `ask` could not reach a person
   * or was cancelled before a decision.
   */
  readonly approver: string
  /** Final execution status. */
  readonly resultStatus: AuditToolResultStatus
  /** Session id when available. */
  readonly sessionId?: string
  /** Tool call id when available. */
  readonly callId?: string
  /** Short non-secret policy or error reason when present. */
  readonly reason?: string
}

/** Trust-decision payload fields stored inside a `trust_decision` audit row. */
export interface AuditTrustDecisionPayload {
  /** Trust area changed (for example `permission_preset`, `sandbox_mode`, `approval_policy`, or `workspace_mcp`). */
  readonly scope: string
  /** Subject of the trust decision (for example preset id, mode name, or server id). */
  readonly subject: string
  /** Decision applied (for example `set`, `allow`, `deny`, or `revoke`). */
  readonly decision: string
  /** Entity that made the trust decision (for example `user`, `daemon`, or `policy`). */
  readonly approver: string
  /** Session id when scoped to a Session. */
  readonly sessionId?: string
  /** Short non-secret rationale when present. */
  readonly reason?: string
}

/** Common hash-chain header present on every audit row before hashing. */
export interface AuditRowBase {
  /** 1-based monotonic row sequence number. */
  readonly seq: number
  /** ISO-8601 UTC timestamp when the row was recorded. */
  readonly timestamp: string
  /** Lowercase hex SHA-256 hash of the previous row, or 64 zeros for row 1. */
  readonly prevHash: string
}

/** Tool-call audit row without its computed `hash`. */
export interface AuditToolCallBody extends AuditRowBase, AuditToolCallPayload {
  /** Row discriminator. */
  readonly kind: 'tool_call'
}

/** Trust-decision audit row without its computed `hash`. */
export interface AuditTrustDecisionBody extends AuditRowBase, AuditTrustDecisionPayload {
  /** Row discriminator. */
  readonly kind: 'trust_decision'
}

/** Any audit row payload prior to adding its SHA-256 `hash`. */
export type AuditRowBody = AuditToolCallBody | AuditTrustDecisionBody

/** A complete hash-chained JSONL audit row on disk. */
export type AuditRow = AuditRowBody & {
  /** Lowercase hex SHA-256 over canonical JSON of the row body (every field except `hash`). */
  readonly hash: string
}

/** Machine-readable failure code returned by {@link verifyAuditLog}. */
export type AuditVerifyErrorCode =
  | 'file_missing'
  | 'invalid_json'
  | 'invalid_row'
  | 'seq_mismatch'
  | 'prev_hash_mismatch'
  | 'hash_mismatch'

/** Result of verifying an audit JSONL file or content string. */
export interface AuditVerifyResult {
  /** True when every row parses cleanly and forms an unbroken hash chain from row 1. */
  readonly ok: boolean
  /** Number of valid rows verified before completion or the first broken row. */
  readonly rows: number
  /** 1-based line number of the first broken row when `ok` is false. */
  readonly brokenRow?: number
  /** Failure code when `ok` is false. */
  readonly code?: AuditVerifyErrorCode
  /** Human-readable explanation of the first integrity failure when `ok` is false. */
  readonly reason?: string
}

/** Plugin configuration for `@hackdevcode/dsh-audit-log`. */
export interface AuditLogConfig {
  /** Explicit JSONL output path; defaults to `<DSH_HOME>/audit/audit.jsonl`. */
  readonly filePath?: string
  /** Test seam: overrides the Hack Dev Code home directory when `filePath` is omitted. */
  readonly home?: string
  /** Size in bytes past which the active log is archived and a new one continues the chain; defaults to 20 MiB. */
  readonly maxBytes?: number
  /** Archived logs kept next to the active one; older archives are deleted. Defaults to 10. */
  readonly keepFiles?: number
}

/** Where a log file's chain starts: row 1 of a fresh chain, or the row after the archive it continues. */
export interface AuditChainStart {
  /** Sequence number of the file's first row. */
  readonly seq: number
  /** Hash its first row must name as `prevHash`. */
  readonly prevHash: string
}

/** Machine-readable failure codes raised by the audit log service. */
export type AuditLogErrorCode =
  | 'AUDIT_LOG_UNREADABLE'
  | 'AUDIT_LOG_TAMPERED'
  | 'AUDIT_LOG_WRITE_FAILED'

/** Operation stage in which the audit log failed. */
export type AuditLogFailureStage = 'startup' | 'append'

/** Snapshot of the most recent failure that degraded the audit log service. */
export interface AuditLogFailure {
  /** Stable machine-readable failure class. */
  readonly code: AuditLogErrorCode
  /** Human-readable explanation of the failure and the safe next step. */
  readonly message: string
  /** Whether verification of the existing log at startup or a later append failed. */
  readonly stage: AuditLogFailureStage
  /** Verification failure code when startup verification found the existing log broken. */
  readonly verifyCode?: AuditVerifyErrorCode
  /** 1-based broken row when startup verification found the existing log broken. */
  readonly brokenRow?: number
}

/** Health snapshot of the audit log service. */
export interface AuditLogHealth {
  /** True only while the existing log verified cleanly and every append attempt has succeeded. */
  readonly ok: boolean
  /** `'ok'` before any failure, `'degraded'` from the first startup or append failure onward. */
  readonly state: 'ok' | 'degraded'
  /** Number of row appends that failed or were refused after the log became degraded. */
  readonly failedWrites: number
  /** Most recent failure, retained for diagnostics for the lifetime of the service instance. */
  readonly lastFailure?: AuditLogFailure
}
