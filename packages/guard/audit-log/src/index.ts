/**
 * Append-only SHA-256 hash-chained JSONL audit log for tool calls and trust decisions.
 * @module @hackdevcode/dsh-audit-log
 */

import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-tools'
import {
  canonicalJson,
  computeRowHash,
  defaultAuditLogPath,
  GENESIS_HASH,
  hashArguments,
  sealAuditRow,
  verifyAuditLines,
  verifyAuditLog,
} from './chain.ts'
import type {
  AuditLogConfig,
  AuditRow,
  AuditRowBody,
  AuditToolCallPayload,
  AuditToolDecision,
  AuditToolResultStatus,
  AuditTrustDecisionPayload,
} from './types.ts'

export {
  canonicalJson,
  computeRowHash,
  defaultAuditLogPath,
  GENESIS_HASH,
  hashArguments,
  sealAuditRow,
  verifyAuditLines,
  verifyAuditLog,
}
export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    auditLog: AuditLogService
  }
}

/** Narrow event registration interface for optional cross-plugin Host events. */
interface OptionalEventBus {
  on(name: string, listener: (...args: unknown[]) => void, options?: { global?: boolean }): () => void
}

/** Pending decision captured during `tools/pre-execute` until `tools/result` settles. */
interface PendingToolDecision {
  readonly decision: AuditToolDecision
  readonly approver: string
  readonly reason?: string
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

const SHA256_HEX = /^[0-9a-f]{64}$/u

const DENIED_ERROR_CODES = new Set([
  'TOOL_DENIED',
  'PERMISSION_DENIED',
  'RISK_DENIED',
  'AUTO_REVIEW_DENIED',
  'AUTO_REVIEW_FAILED',
  'APPROVAL_REJECTED',
  'APPROVAL_UNAVAILABLE',
])

const ABORTED_ERROR_CODES = new Set([
  'TOOL_ABORTED',
  'TOOL_ABORTED_BEFORE_DISPATCH',
  'ABORTED',
  'ABORTED_BEFORE_DISPATCH',
  'APPROVAL_CANCELLED',
])

/** Classify the final status of a settled tool execution. */
function classifyResultStatus(
  isError: boolean,
  errorCode: string | undefined,
  decision: AuditToolDecision,
): AuditToolResultStatus {
  if (decision === 'cancel' || (errorCode !== undefined && ABORTED_ERROR_CODES.has(errorCode))) return 'aborted'
  if (decision === 'deny' || (errorCode !== undefined && DENIED_ERROR_CODES.has(errorCode))) return 'denied'
  return isError ? 'error' : 'ok'
}

function pendingKey(sessionId: string | undefined, callId: string): string {
  return `${sessionId ?? ''}\u0000${callId}`
}

/**
 * Append-only hash-chained audit log service recording tool executions and trust decisions.
 */
export class AuditLogService extends Service {
  /** Plugin configuration schema. */
  static Config: s<AuditLogConfig> = s.object({
    filePath: s.string().description('Explicit JSONL audit log path; defaults to <DSH_HOME>/audit/audit.jsonl.'),
    home: s.string().description('Test seam: overrides the Hack Dev Code home directory when filePath is unset.'),
  })

  /** Path of the JSONL audit log file owned by this service. */
  readonly filePath: string
  private readonly pending = new Map<string, PendingToolDecision>()
  private tailSeq = 0
  private tailHash = GENESIS_HASH
  private initialized = false
  private queue: Promise<void> = Promise.resolve()

  /**
   * @param ctx - Host Cordis context.
   * @param config - optional path or home overrides.
   */
  constructor(ctx: Context, config: AuditLogConfig = {}) {
    super(ctx, 'auditLog')
    this.filePath = config.filePath !== undefined && config.filePath.length > 0
      ? config.filePath
      : defaultAuditLogPath(config.home)
  }

  protected [Service.init](): void {
    // Capture tool pre-execute decisions and final outcomes whenever `tools` is mounted.
    this.ctx.inject(['tools'], (scope) => {
      // Prepend so the audit observer wraps downstream guards (risk-guard, auto-review, permissions) and sees the final decision.
      scope.on('tools/pre-execute', async (exec, next) => {
        const decision = await next()
        let approver = 'policy'
        let reason: string | undefined
        if (decision.kind === 'deny') {
          approver = 'guard'
          reason = nonEmpty(decision.reason)
        } else if (decision.kind === 'ask') {
          approver = 'user'
          reason = nonEmpty((decision as { readonly reason?: unknown }).reason)
        }
        const sessionId = nonEmpty((exec.agent?.session as { readonly id?: unknown } | undefined)?.id)
        this.pending.set(pendingKey(sessionId, exec.callId), {
          decision: decision.kind,
          approver,
          ...reason === undefined ? {} : { reason },
        })
        return decision
      }, { prepend: true })

      scope.on('tools/result', (exec, result) => {
        const sessionId = nonEmpty((exec.agent?.session as { readonly id?: unknown } | undefined)?.id)
        const key = pendingKey(sessionId, exec.callId)
        const captured = this.pending.get(key)
        this.pending.delete(key)
        const errorInfo = result.isError ? (result.error.info as { readonly code?: unknown } | undefined) : undefined
        const errorCode = nonEmpty(errorInfo?.code)
        let decision: AuditToolDecision
        if (captured !== undefined) {
          decision = captured.decision
        } else if (errorCode !== undefined && ABORTED_ERROR_CODES.has(errorCode)) {
          decision = 'cancel'
        } else if (errorCode !== undefined && DENIED_ERROR_CODES.has(errorCode)) {
          decision = 'deny'
        } else {
          decision = 'allow'
        }
        const approver = captured?.approver ?? (decision === 'deny' ? 'guard' : 'policy')
        const resultStatus = classifyResultStatus(result.isError, errorCode, decision)
        const reason = captured?.reason ?? (result.isError ? nonEmpty(result.error.message) : undefined)
        this.observe(this.recordToolCall({
          tool: exec.name,
          argumentHash: hashArguments(exec.arguments),
          decision,
          approver,
          resultStatus,
          ...sessionId === undefined ? {} : { sessionId },
          callId: exec.callId,
          ...reason === undefined ? {} : { reason: reason.slice(0, 500) },
        }))
      })
    })

    // Record durable permission/trust Session events without adding a hard dependency on session or presets.
    const bus: OptionalEventBus = this.ctx.events
    bus.on('session/event', (rawSession: unknown, rawEvent: unknown) => {
      if (typeof rawSession !== 'object' || rawSession === null || typeof rawEvent !== 'object' || rawEvent === null) return
      const sessionId = nonEmpty((rawSession as { readonly id?: unknown }).id)
      const event = rawEvent as { readonly type?: unknown; readonly data?: Record<string, unknown> }
      if (event.type === 'permission/preset') {
        const preset = nonEmpty(event.data?.['preset'])
        if (preset !== undefined) {
          this.observe(this.recordTrustDecision({
            scope: 'permission_preset',
            subject: preset,
            decision: 'set',
            approver: 'session',
            ...sessionId === undefined ? {} : { sessionId },
          }))
        }
      } else if (event.type === 'sandbox/mode') {
        const mode = nonEmpty(event.data?.['mode'])
        if (mode !== undefined) {
          this.observe(this.recordTrustDecision({
            scope: 'sandbox_mode',
            subject: mode,
            decision: 'set',
            approver: 'session',
            ...sessionId === undefined ? {} : { sessionId },
          }))
        }
      } else if (event.type === 'approval/policy') {
        const policy = nonEmpty(event.data?.['policy'])
        if (policy !== undefined) {
          this.observe(this.recordTrustDecision({
            scope: 'approval_policy',
            subject: policy,
            decision: 'set',
            approver: 'session',
            ...sessionId === undefined ? {} : { sessionId },
          }))
        }
      }
    }, { global: true })

    this.ctx.effect(() => async () => {
      this.pending.clear()
      await this.flush()
    }, 'audit-log: flush on dispose')
  }

  /** Load the chain tip from an existing audit file once before appending new rows. */
  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return
    let content: string
    try {
      content = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.initialized = true
        return
      }
      // Appending without the chain tip would restart the chain mid-file; refuse until the file is readable.
      throw /* plain-error: Audit-log chain continuity guard; package has no dsh-error dependency. */ new Error(
        `audit-log: cannot read the existing log ${this.filePath} to continue its chain`,
        { cause: error },
      )
    }
    const lines = content.split(/\r?\n/u).filter(line => line.trim() !== '')
    const last = lines.at(-1)
    if (last !== undefined) {
      let parsed: { seq?: unknown; hash?: unknown }
      try {
        parsed = JSON.parse(last) as { seq?: unknown; hash?: unknown }
      } catch (error) {
        throw /* plain-error: Audit-log tail corruption guard; package has no dsh-error dependency. */ new Error(
          `audit-log: the last row of ${this.filePath} is not JSON; run "hackdev audit verify" and archive the file`,
          { cause: error },
        )
      }
      if (typeof parsed.seq !== 'number' || !Number.isInteger(parsed.seq) || parsed.seq < 1
        || typeof parsed.hash !== 'string' || !SHA256_HEX.test(parsed.hash)) {
        throw /* plain-error: Audit-log tail schema guard; package has no dsh-error dependency. */ new Error(
          `audit-log: the last row of ${this.filePath} has no valid seq and hash; run "hackdev audit verify" and archive the file`,
        )
      }
      this.tailSeq = parsed.seq
      this.tailHash = parsed.hash
    }
    this.initialized = true
  }

  /** Record a row from an event observer, where a failed write is reported in the log instead of rejecting. */
  private observe(write: Promise<AuditRow>): void {
    write.catch((error: unknown) => {
      // The append queue already logged the failure; observers have no caller to report it to.
      void error
    })
  }

  private enqueue(build: (seq: number, prevHash: string) => AuditRowBody): Promise<AuditRow> {
    let sealed: AuditRow | undefined
    const next = this.queue.then(async () => {
      await this.ensureInitialized()
      const row = sealAuditRow(build(this.tailSeq + 1, this.tailHash))
      await mkdir(dirname(this.filePath), { recursive: true })
      await appendFile(this.filePath, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 })
      this.tailSeq = row.seq
      this.tailHash = row.hash
      sealed = row
    })
    this.queue = next.catch((error: unknown) => {
      this.ctx.logger.warn('audit-log: failed to append to %s: %s', this.filePath, error)
    })
    return next.then(() => {
      if (sealed === undefined) {
        throw /* plain-error: Internal append queue invariant; sealed is assigned before next resolves. */ new Error(
          'audit-log: row was not written',
        )
      }
      return sealed
    })
  }

  /**
   * Append one hash-chained `tool_call` row to the audit log.
   * @param payload - tool call audit attributes (with hashed arguments).
   * @param at - optional timestamp override; defaults to now.
   * @returns the sealed audit row once appended to disk.
   */
  recordToolCall(payload: AuditToolCallPayload, at: Date = new Date()): Promise<AuditRow> {
    const timestamp = at.toISOString()
    return this.enqueue((seq, prevHash) => ({
      seq,
      timestamp,
      prevHash,
      kind: 'tool_call',
      ...payload,
    }))
  }

  /**
   * Append one hash-chained `trust_decision` row to the audit log.
   * @param payload - trust or permission decision attributes.
   * @param at - optional timestamp override; defaults to now.
   * @returns the sealed audit row once appended to disk.
   */
  recordTrustDecision(payload: AuditTrustDecisionPayload, at: Date = new Date()): Promise<AuditRow> {
    const timestamp = at.toISOString()
    return this.enqueue((seq, prevHash) => ({
      seq,
      timestamp,
      prevHash,
      kind: 'trust_decision',
      ...payload,
    }))
  }

  /**
   * Wait until all queued audit writes have settled on disk.
   * @returns resolves after the serialized append queue drains.
   */
  async flush(): Promise<void> {
    await this.queue
  }
}

export default AuditLogService
