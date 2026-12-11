/**
 * Audit log row types, verification outcomes, and plugin configuration.
 * @module @hackdevcode/dsh-audit-log/types
 */

/** Outcome of a tool call recorded in the audit log. */
export type AuditToolResultStatus = 'ok' | 'error' | 'denied' | 'aborted'

/** Pre-execution policy decision captured for a tool call. */
export type AuditToolDecision = 'allow' | 'deny' | 'ask' | 'cancel'

/** Tool-call payload fields stored inside a `tool_call` audit row. */
export interface AuditToolCallPayload {
  /** Registered tool name. */
  readonly tool: string
  /** Lowercase hex SHA-256 hash over canonical JSON of the call arguments (raw arguments are never written). */
  readonly argumentHash: string
  /** Policy decision reached before execution. */
  readonly decision: AuditToolDecision
  /** Entity that approved or denied the call (for example `policy`, `user`, `auto-review`, or `guard`). */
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
}
