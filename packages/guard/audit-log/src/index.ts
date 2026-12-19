/**
 * Append-only SHA-256 hash-chained JSONL audit log for tool calls and trust decisions.
 * @module @hackdevcode/dsh-audit-log
 */

import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Context, Service } from '@hackdevcode/cordis'
import { HarnessError } from '@hackdevcode/dsh-error'
import s from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-tools'
import {
  canonicalJson,
  chainStartPath,
  computeRowHash,
  defaultAuditLogPath,
  readChainStart,
  GENESIS_HASH,
  hashArguments,
  sealAuditRow,
  verifyAuditLines,
  verifyAuditLog,
} from './chain.ts'
import type {
  AuditChainStart,
  AuditLogConfig,
  AuditLogErrorCode,
  AuditLogFailure,
  AuditLogFailureStage,
  AuditLogHealth,
  AuditRow,
  AuditRowBody,
  AuditToolCallPayload,
  AuditToolDecision,
  AuditToolResultStatus,
  AuditTrustDecisionPayload,
  AuditVerifyErrorCode,
} from './types.ts'

export {
  canonicalJson,
  chainStartPath,
  computeRowHash,
  readChainStart,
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

/**
 * Typed failure raised when the audit log cannot be verified, read, or appended.
 * `code` is `AUDIT_LOG_TAMPERED`, `AUDIT_LOG_UNREADABLE`, or `AUDIT_LOG_WRITE_FAILED`.
 */
export class AuditLogError extends HarnessError {
  override readonly code: AuditLogErrorCode
  /** Whether verification of the existing log at startup or a later append failed. */
  readonly stage: AuditLogFailureStage
  /** Verification failure code when startup verification found the existing log broken. */
  readonly verifyCode?: AuditVerifyErrorCode
  /** 1-based broken row when startup verification found the existing log broken. */
  readonly brokenRow?: number

  /**
   * @param message - human-readable explanation and safe next step.
   * @param code - stable machine-routable failure code.
   * @param stage - operation stage that failed.
   * @param options - original cause and verification details when available.
   */
  constructor(
    message: string,
    code: AuditLogErrorCode,
    stage: AuditLogFailureStage,
    options: { readonly cause?: unknown; readonly verifyCode?: AuditVerifyErrorCode; readonly brokenRow?: number } = {},
  ) {
    super(message, code, options.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
    this.stage = stage
    if (options.verifyCode !== undefined) this.verifyCode = options.verifyCode
    if (options.brokenRow !== undefined) this.brokenRow = options.brokenRow
  }
}

/** Narrow event registration interface for optional cross-plugin Host events. */
interface OptionalEventBus {
  on(name: string, listener: (...args: unknown[]) => void, options?: { global?: boolean }): () => void
}

/** Pending decision captured during `tools/pre-execute` until `tools/result` settles. */
interface PendingToolDecision {
  readonly decision: AuditToolDecision
  /** Approver known before execution; undefined for `ask` until its approval outcome settles. */
  readonly approver?: string
  readonly reason?: string
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function toAuditLogError(error: unknown, stage: AuditLogFailureStage, filePath: string): AuditLogError {
  if (error instanceof AuditLogError) return error
  return stage === 'startup'
    ? new AuditLogError(
      `audit-log: cannot read the existing log ${filePath} to continue its chain; check its permissions or archive it: ${errorMessage(error)}`,
      'AUDIT_LOG_UNREADABLE',
      'startup',
      { cause: error },
    )
    : new AuditLogError(
      `audit-log: failed to append to ${filePath}; the audit log is degraded and refuses further rows until restart: ${errorMessage(error)}`,
      'AUDIT_LOG_WRITE_FAILED',
      'append',
      { cause: error },
    )
}

function failureSnapshot(error: AuditLogError): AuditLogFailure {
  return {
    code: error.code,
    message: error.message,
    stage: error.stage,
    ...error.verifyCode === undefined ? {} : { verifyCode: error.verifyCode },
    ...error.brokenRow === undefined ? {} : { brokenRow: error.brokenRow },
  }
}

/**
 * Attribute a settled `ask` decision: a grant or rejection is the user's decision, while an unavailable approval
 * channel or a cancelled request is resolved by the runtime (`system`).
 */
function askApprover(errorCode: string | undefined): string {
  if (errorCode === 'APPROVAL_UNAVAILABLE' || errorCode === 'APPROVAL_CANCELLED') return 'system'
  return 'user'
}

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

/** Default size of the active log before it is archived. */
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024
/** Default number of archived logs kept. */
const DEFAULT_KEEP_FILES = 10

/**
 * File-name prefix of the archives of an audit log: `audit.jsonl` archives as `audit.0000000001.jsonl`.
 * @param filePath - the active log.
 * @returns the prefix shared by its archives.
 */
function archivePrefix(filePath: string): string {
  return `${basename(filePath).replace(/\.jsonl$/u, '')}.`
}

/**
 * Append-only hash-chained audit log service recording tool executions and trust decisions.
 * Verifies the existing chain before the first append, records tool decisions only after their outcome settles, and
 * exposes verification or append failures through typed {@link AuditLogError} rejections, {@link health}, `flush()`,
 * and the error log. The chain is unkeyed: it detects post-hoc edits that do not rewrite later rows, not an attacker
 * who can replace the whole file or truncate its tail.
 */
export class AuditLogService extends Service {
  /** Plugin configuration schema. */
  static Config: s<AuditLogConfig> = s.object({
    filePath: s.string().description('Explicit JSONL audit log path; defaults to <DSH_HOME>/audit/audit.jsonl.'),
    home: s.string().description('Test seam: overrides the Hack Dev Code home directory when filePath is unset.'),
    maxBytes: s.natural().min(1024).default(DEFAULT_MAX_BYTES)
      .description('Size in bytes past which the active log is archived and a new file continues the chain.'),
    keepFiles: s.natural().default(DEFAULT_KEEP_FILES).description('Archived logs kept; older archives are deleted.'),
  })

  /** Path of the JSONL audit log file owned by this service. */
  readonly filePath: string
  private readonly pending = new Map<string, PendingToolDecision>()
  private tailSeq = 0
  private tailHash = GENESIS_HASH
  private initialized = false
  private needsNewlineSeparator = false
  private queue: Promise<void> = Promise.resolve()
  private initialization: Promise<void> | undefined
  private startupError: AuditLogError | undefined
  private writeError: AuditLogError | undefined
  private lastError: AuditLogError | undefined
  private failedWrites = 0
  private readonly maxBytes: number
  private readonly keepFiles: number
  private activeBytes = 0
  private chainStart: AuditChainStart | undefined

  /**
   * @param ctx - Host Cordis context.
   * @param config - optional path or home overrides.
   */
  constructor(ctx: Context, config: AuditLogConfig = {}) {
    super(ctx, 'auditLog')
    this.filePath = config.filePath !== undefined && config.filePath.length > 0
      ? config.filePath
      : defaultAuditLogPath(config.home)
    this.maxBytes = config.maxBytes ?? DEFAULT_MAX_BYTES
    this.keepFiles = config.keepFiles ?? DEFAULT_KEEP_FILES
  }

  /**
   * Health snapshot of this service. `ok` becomes false after the first startup verification or append failure and
   * stays false for the lifetime of the service instance; `lastFailure` describes the most recent failure.
   */
  get health(): AuditLogHealth {
    const failure = this.lastError
    return {
      ok: failure === undefined,
      state: failure === undefined ? 'ok' : 'degraded',
      failedWrites: this.failedWrites,
      ...failure === undefined ? {} : { lastFailure: failureSnapshot(failure) },
    }
  }

  protected [Service.init](): void {
    // Verify any existing chain at startup so tampering degrades `health` and the error log before the first write.
    void this.ensureInitialized().catch((_initializationFailure: unknown) => {
      // `ensureInitialized` records the typed startup failure in `health` and the error log; writes and `flush`
      // rethrow it to callers.
      void _initializationFailure
    })

    // Capture tool pre-execute decisions and final outcomes whenever `tools` is mounted.
    this.ctx.inject(['tools'], (scope) => {
      // Prepend so the audit observer wraps downstream guards (risk-guard, auto-review, permissions) and sees the final decision.
      scope.on('tools/pre-execute', async (exec, next) => {
        const decision = await next()
        const approver = decision.kind === 'deny'
          ? 'guard'
          : decision.kind === 'ask'
            ? undefined
            : 'policy'
        const reason = decision.kind === 'deny'
          ? nonEmpty(decision.reason)
          : decision.kind === 'ask'
            ? nonEmpty((decision as { readonly reason?: unknown }).reason)
            : undefined
        const sessionId = nonEmpty((exec.agent?.session as { readonly id?: unknown } | undefined)?.id)
        this.pending.set(pendingKey(sessionId, exec.callId), {
          decision: decision.kind,
          ...approver === undefined ? {} : { approver },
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
        const decision: AuditToolDecision = captured?.decision
          ?? (errorCode !== undefined && ABORTED_ERROR_CODES.has(errorCode)
            ? 'cancel'
            : errorCode !== undefined && DENIED_ERROR_CODES.has(errorCode) ? 'deny' : 'allow')
        const approver = captured?.approver
          ?? (decision === 'ask'
            ? askApprover(errorCode)
            : decision === 'deny' ? 'guard' : 'policy')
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
      try {
        await this.flush()
      } catch (error) {
        this.ctx.logger.error('audit-log: failed to flush audit rows on dispose: %s', errorMessage(error))
      }
    }, 'audit-log: flush on dispose')
  }

  /** Verify an existing audit file and load its chain tip once before appending any new row. */
  private ensureInitialized(): Promise<void> {
    if (this.initialized) return Promise.resolve()
    if (this.startupError !== undefined) return Promise.reject(this.startupError)
    this.initialization ??= this.loadExistingChain().then(
      () => {
        this.initialized = true
      },
      (error: unknown) => {
        const failure = toAuditLogError(error, 'startup', this.filePath)
        if (this.startupError === undefined) {
          this.startupError = failure
          this.lastError = failure
          this.ctx.logger.error('audit-log: startup verification failed for %s: %s', this.filePath, failure.message)
        }
        throw this.startupError
      },
    )
    return this.initialization
  }

  /** Read the existing log, verify the complete hash chain from row 1, and load its tail. */
  private async loadExistingChain(): Promise<void> {
    let content: string
    try {
      this.chainStart = await readChainStart(this.filePath)
    } catch (error) {
      throw toAuditLogError(error, 'startup', this.filePath)
    }
    const startSeq = (this.chainStart?.seq ?? 1) - 1
    const startHash = this.chainStart?.prevHash ?? GENESIS_HASH
    try {
      content = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.tailSeq = startSeq
        this.tailHash = startHash
        this.activeBytes = 0
        return
      }
      // Appending without verifying the existing chain would restart it mid-file; refuse until the file is readable.
      throw toAuditLogError(error, 'startup', this.filePath)
    }
    this.activeBytes = Buffer.byteLength(content, 'utf8')
    const verification = verifyAuditLines(content, this.chainStart)
    if (!verification.ok) {
      throw new AuditLogError(
        `audit-log: existing log ${this.filePath} failed integrity verification at row ${String(verification.brokenRow ?? 1)} (${verification.code ?? 'invalid_row'}): ${verification.reason ?? 'the hash chain is broken'}. Archive or restore the file from a trusted copy, then restart the service.`,
        'AUDIT_LOG_TAMPERED',
        'startup',
        {
          ...verification.code === undefined ? {} : { verifyCode: verification.code },
          ...verification.brokenRow === undefined ? {} : { brokenRow: verification.brokenRow },
        },
      )
    }
    if (verification.rows === 0) {
      this.tailSeq = startSeq
      this.tailHash = startHash
      return
    }
    const trimmed = content.trimEnd()
    const lastNewline = trimmed.lastIndexOf('\n')
    const lastLine = lastNewline === -1 ? trimmed : trimmed.slice(lastNewline + 1)
    const parsed = JSON.parse(lastLine) as { seq: number; hash: string }
    this.tailSeq = parsed.seq
    this.tailHash = parsed.hash
    this.needsNewlineSeparator = !content.endsWith('\n')
  }

  /**
   * Archive the active log under its first sequence number and start a new one that continues the chain, so startup
   * verification reads one bounded file; then delete the oldest archives past `keepFiles`. A rotation failure is logged
   * and leaves the active log growing; it does not refuse the row already written.
   */
  private async rotate(): Promise<void> {
    const firstSeq = this.chainStart?.seq ?? 1
    const archive = join(dirname(this.filePath), `${archivePrefix(this.filePath)}${String(firstSeq).padStart(10, '0')}.jsonl`)
    try {
      await rename(this.filePath, archive)
      if (this.chainStart !== undefined) await rename(chainStartPath(this.filePath), chainStartPath(archive))
      const next: AuditChainStart = { seq: this.tailSeq + 1, prevHash: this.tailHash }
      await writeFile(chainStartPath(this.filePath), `${JSON.stringify(next)}\n`, { encoding: 'utf8', mode: 0o600 })
      this.chainStart = next
      this.activeBytes = 0
    } catch (error) {
      this.ctx.logger.warn('audit-log: could not archive %s: %s', this.filePath, error instanceof Error ? error.message : String(error))
      return
    }
    await this.pruneArchives()
  }

  /** Delete archives beyond `keepFiles`, oldest first; a failed delete only logs. */
  private async pruneArchives(): Promise<void> {
    const prefix = archivePrefix(this.filePath)
    let names: string[]
    try {
      // Only `<prefix><ten digits>.jsonl`: never the active log, whose name shares the prefix.
      names = (await readdir(dirname(this.filePath)))
        .filter(name => name.startsWith(prefix) && /^\d{10}\.jsonl$/u.test(name.slice(prefix.length))).sort()
    } catch (error) {
      this.ctx.logger.warn('audit-log: could not list archives: %s', error instanceof Error ? error.message : String(error))
      return
    }
    for (const name of names.slice(0, Math.max(0, names.length - this.keepFiles))) {
      const path = join(dirname(this.filePath), name)
      try {
        await rm(path, { force: true })
        await rm(chainStartPath(path), { force: true })
      } catch (error) {
        this.ctx.logger.warn('audit-log: could not delete archive %s: %s', path, error instanceof Error ? error.message : String(error))
      }
    }
  }

  /** Record a row from an event observer, which cannot reject; failures stay visible through `health` and the log. */
  private observe(write: Promise<AuditRow>): void {
    write.catch((error: unknown) => {
      // `enqueue` already recorded the typed failure in `health`, logged it, and refuses later rows; an observer has
      // no caller to return the rejection to.
      void error
    })
  }

  private enqueue(build: (seq: number, prevHash: string) => AuditRowBody): Promise<AuditRow> {
    const next = this.queue.then(async () => {
      await this.ensureInitialized()
      if (this.writeError !== undefined) {
        this.failedWrites += 1
        throw this.writeError
      }
      try {
        const row = sealAuditRow(build(this.tailSeq + 1, this.tailHash))
        await mkdir(dirname(this.filePath), { recursive: true })
        const separator = this.needsNewlineSeparator ? '\n' : ''
        const line = `${separator}${JSON.stringify(row)}\n`
        await appendFile(this.filePath, line, { encoding: 'utf8', mode: 0o600 })
        this.needsNewlineSeparator = false
        this.tailSeq = row.seq
        this.tailHash = row.hash
        this.activeBytes += Buffer.byteLength(line, 'utf8')
        if (this.activeBytes >= this.maxBytes) await this.rotate()
        return row
      } catch (error) {
        const failure = toAuditLogError(error, 'append', this.filePath)
        this.writeError = failure
        this.lastError = failure
        this.ctx.logger.error('audit-log: failed to append to %s: %s', this.filePath, failure.message)
        this.failedWrites += 1
        throw failure
      }
    })
    // Keep the serialized queue moving after a failed row while each caller still receives its rejection.
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  /**
   * Append one hash-chained `tool_call` row to the audit log.
   * @param payload - tool call audit attributes (with hashed arguments).
   * @param at - optional timestamp override; defaults to now.
   * @returns the sealed audit row once appended to disk; rejects with {@link AuditLogError} when the existing log
   * failed startup verification (`AUDIT_LOG_TAMPERED` or `AUDIT_LOG_UNREADABLE`) or the append failed
   * (`AUDIT_LOG_WRITE_FAILED`).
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
   * @returns the sealed audit row once appended to disk; rejects with {@link AuditLogError} when the existing log
   * failed startup verification (`AUDIT_LOG_TAMPERED` or `AUDIT_LOG_UNREADABLE`) or the append failed
   * (`AUDIT_LOG_WRITE_FAILED`).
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
   * Wait until all queued audit writes have settled on disk and report any retained failure.
   * @returns resolves after the serialized append queue drains when startup verification and every append succeeded;
   * rejects with the retained {@link AuditLogError} when the startup chain was unreadable or tampered with, or any
   * append failed.
   */
  async flush(): Promise<void> {
    await this.queue
    try {
      await this.ensureInitialized()
    } catch (error) {
      throw toAuditLogError(error, 'startup', this.filePath)
    }
    if (this.writeError !== undefined) throw this.writeError
  }
}

export default AuditLogService
