/**
 * Feedback miner service that ingests thumbs-down feedback, undo forks, and clusters
 * of recurring tool errors into persisted proposal cards with evidence for human review.
 * @module @hackdevcode/dsh-feedback-miner
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite'
import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type {} from '@hackdevcode/dsh-system-prompt'
import type {} from '@hackdevcode/dsh-tools'
import { FeedbackMinerError } from './errors.ts'
import { describeFix, LEARNED_FIXES_SCHEMA_SQL } from './fixes.ts'
import { copyDaily, isDamaged, replaceDamaged } from './safekeeping.ts'
import { registerProposalTools } from './tools.ts'
import type { FeedbackMinerErrorCode } from './errors.ts'
import {
  buildThumbsDownProposal,
  buildToolErrorProposal,
  buildUndoForkProposal,
  FEEDBACK_MINER_SCHEMA_SQL,
  normalizeErrorSignature,
  thumbsDownFingerprint,
  toolErrorFingerprint,
  truncateExcerpt,
  undoForkFingerprint,
} from './schema.ts'
import type { ProposalDraft } from './schema.ts'
import type {
  Config,
  FeedbackSignalKind,
  IngestSignalResult,
  ProposalCard,
  ProposalEvidence,
  ProposalFilter,
  ProposalKind,
  ProposalMetadataValue,
  ProposalStatus,
  ProposedChange,
  ThumbsDownSignal,
  ToolErrorSignal,
  UndoForkSignal,
} from './types.ts'

export { FeedbackMinerError } from './errors.ts'
export type { FeedbackMinerErrorCode }
export {
  normalizeErrorSignature,
  normalizePatternText,
  thumbsDownFingerprint,
  toolErrorFingerprint,
  truncateExcerpt,
  undoForkFingerprint,
} from './schema.ts'
export type * from './types.ts'
export { describeFix } from './fixes.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    feedbackMiner: FeedbackMinerService
  }
}

type SqlRow = Record<string, SQLOutputValue>

function sqlString(row: SqlRow, key: string): string {
  const value = row[key]
  return typeof value === 'string' ? value : ''
}

function sqlNullableString(row: SqlRow, key: string): string | undefined {
  const value = row[key]
  return typeof value === 'string' ? value : undefined
}

function sqlNumber(row: SqlRow, key: string, fallback = 0): number {
  const value = row[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function sqlNullableNumber(row: SqlRow, key: string): number | undefined {
  const value = row[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseSignalKind(raw: string): FeedbackSignalKind {
  if (raw === 'thumbs-down' || raw === 'undo-fork' || raw === 'tool-error') return raw
  return 'tool-error'
}

function parseProposalKind(raw: string): ProposalKind {
  if (raw === 'playbook-update' || raw === 'prompt-tweak' || raw === 'tool-guard' || raw === 'workflow-fix') {
    return raw
  }
  return 'workflow-fix'
}

function parseProposalStatus(raw: string): ProposalStatus {
  if (raw === 'pending' || raw === 'approved' || raw === 'rejected') return raw
  return 'pending'
}

function onOptionalEvent(
  ctx: Context,
  name: string,
  listener: (...args: unknown[]) => void,
): () => void {
  const rawOn: unknown = Reflect.get(ctx, 'on')
  if (typeof rawOn !== 'function') return () => undefined
  const register = rawOn as (
    this: Context,
    event: string,
    cb: (...args: unknown[]) => void,
    options?: { global?: boolean },
  ) => () => void
  return register.call(ctx, name, listener, { global: true })
}

/** The part of the optional audit log a proposal decision is recorded through, without depending on its package. */
interface TrustAudit {
  recordTrustDecision(payload: {
    readonly scope: string
    readonly subject: string
    readonly decision: string
    readonly approver: string
    readonly reason?: string
  }): Promise<unknown>
}

/** Whether an optional service records trust decisions. */
function isTrustAudit(value: unknown): value is TrustAudit {
  return typeof value === 'object' && value !== null && 'recordTrustDecision' in value && typeof value.recordTrustDecision === 'function'
}

/** System prompt section name of the known-pitfalls list. */
export const PITFALLS_SECTION = 'feedback-miner:known-pitfalls'

/** Most recurring failures listed per Session. */
const MAX_PITFALLS = 3

/** Most Session pitfall sections kept in memory. */
const MAX_CACHED_PITFALLS = 512

/** A recurring failure not seen for this long leaves the pitfalls list; it returns when it happens again. */
const PITFALL_MAX_AGE_MS = 30 * 24 * 60 * 60_000

/** How many times a change of arguments must have ended a failure before it is shown as its fix. */
const MIN_FIX_SUCCESSES = 2

/** A success this long after the failure is a different task rather than its correction. */
const RECOVERY_WINDOW_MS = 10 * 60_000

/** Failures of one tool in a row after which a success is worth keeping as a playbook. */
const PLAYBOOK_AFTER_TRIES = 2

/** Sessions whose last failures are remembered while waiting for the call that works. */
const MAX_WAITING_SESSIONS = 256

/** A failed call whose correction has not been seen yet. */
interface WaitingFailure {
  readonly fingerprint: string
  readonly args: unknown
  readonly at: number
  /** Failed calls of the tool in a row. */
  tries: number
}

/** Collapse text to one bounded line. */
function condense(text: string, max: number): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 3).trimEnd()}...`
}

const IGNORED_ABORT_CODES = new Set(['ABORTED', 'ABORTED_BEFORE_DISPATCH', 'TOOL_ABORTED', 'TOOL_ABORTED_BEFORE_DISPATCH'])

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined

function isForkedTurnReason(reason: unknown): boolean {
  if (reason === 'forked') return true
  if (typeof reason === 'object' && reason !== null) {
    return (reason as { readonly kind?: unknown }).kind === 'forked'
  }
  return false
}

function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;')
  try {
    const result = fn()
    db.exec('COMMIT;')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK;')
    } catch (_rollbackFailed) {
      // Best-effort rollback before propagating the primary database failure.
    }
    throw error
  }
}

/**
 * Resolve the default SQLite path for the feedback miner under the Hack Dev Code home directory.
 * @param home - optional home directory override.
 * @returns absolute path to `memory/feedback-miner.sqlite`.
 */
export function defaultFeedbackMinerPath(home?: string): string {
  const base = home !== undefined && home.trim().length > 0 ? home : resolveDshHome()
  return join(base, 'memory', 'feedback-miner.sqlite')
}

function summarizeArgs(args: unknown): string | undefined {
  if (args === undefined) return undefined
  try {
    return truncateExcerpt(JSON.stringify(args), 200)
  } catch (_unserializableArgs) {
    // Non-serializable arguments are omitted from evidence summaries.
    return undefined
  }
}

function parseJsonObject<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch (_corruptJson) {
    // Corrupted JSON degrades safely to the caller-supplied fallback shape.
    return fallback
  }
}

function rowToProposal(row: SqlRow): ProposalCard {
  const kind = parseProposalKind(sqlString(row, 'kind'))
  const domain = sqlNullableString(row, 'domain')
  const summary = sqlString(row, 'summary')
  const fallbackChange: ProposedChange = {
    kind,
    target: domain ?? 'general',
    action: summary,
    details: {},
  }
  const decidedAt = sqlNullableNumber(row, 'decided_at')
  const decisionNote = sqlNullableString(row, 'decision_note')
  return {
    id: sqlString(row, 'id'),
    kind,
    title: sqlString(row, 'title'),
    summary,
    ...domain === undefined ? {} : { domain },
    proposedChange: parseJsonObject<ProposedChange>(sqlString(row, 'proposed_change_json'), fallbackChange),
    evidence: parseJsonObject<ProposalEvidence[]>(sqlString(row, 'evidence_json'), []),
    fingerprint: sqlString(row, 'fingerprint'),
    status: parseProposalStatus(sqlString(row, 'status')),
    ...decidedAt === undefined ? {} : { decidedAt },
    ...decisionNote === undefined ? {} : { decisionNote },
    createdAt: sqlNumber(row, 'created_at'),
    updatedAt: sqlNumber(row, 'updated_at'),
  }
}

function signalRowToEvidence(row: SqlRow): ProposalEvidence {
  const metadata = parseJsonObject<Record<string, ProposalMetadataValue> | undefined>(sqlString(row, 'payload_json'), undefined)
  return {
    signalId: sqlString(row, 'id'),
    signalKind: parseSignalKind(sqlString(row, 'kind')),
    sessionId: sqlString(row, 'session_id'),
    timestamp: sqlNumber(row, 'timestamp'),
    excerpt: sqlString(row, 'excerpt'),
    ...metadata === undefined || Object.keys(metadata).length === 0 ? {} : { metadata },
  }
}

function appendBoundedEvidence(
  existing: readonly ProposalEvidence[],
  incoming: readonly ProposalEvidence[],
  maxItems: number,
): ProposalEvidence[] {
  const byId = new Map<string, ProposalEvidence>()
  for (const item of existing) byId.set(item.signalId, item)
  for (const item of incoming) byId.set(item.signalId, item)
  const merged = [...byId.values()].sort((a, b) => a.timestamp - b.timestamp || a.signalId.localeCompare(b.signalId))
  if (merged.length <= maxItems) return merged
  return merged.slice(merged.length - maxItems)
}

/** What a Live talk failure kind says about the turn, as a proposal reads it. */
const LIVE_TALK_FAILURES: Readonly<Record<string, string>> = {
  'tool-error': 'a tool failed',
  'user-correction': 'the person said it was wrong',
  'user-stop': 'the person stopped it',
  'repeated-request': 'the person had to repeat it',
}

/**
 * Turn a `live-talk/turn-failed` outcome into a thumbs-down signal in the `voice` domain. The comment carries the
 * spoken request, so the same request failing again joins the same proposal.
 * @param raw - the event payload, read defensively because the Live talk package is optional.
 * @returns the signal, or undefined when the payload names no Session or request.
 */
export function liveTalkFailureSignal(raw: unknown): ThumbsDownSignal | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const outcome = raw as Record<string, unknown>
  const sessionId = nonEmpty(outcome['sessionId'])
  const utterance = nonEmpty(outcome['utterance'])
  if (sessionId === undefined || utterance === undefined) return undefined
  const reason = nonEmpty(outcome['reason']) ?? 'failure'
  const detail = nonEmpty(outcome['detail'])
  const tools = Array.isArray(outcome['toolNames']) ? outcome['toolNames'].filter((name): name is string => typeof name === 'string') : []
  return {
    sessionId,
    messageId: `live-talk:${createHash('sha256').update(`${sessionId}\0${utterance}`).digest('hex').slice(0, 16)}`,
    category: `voice-${reason}`,
    comment: `Live talk request "${utterance}" went wrong: ${LIVE_TALK_FAILURES[reason] ?? reason}${detail === undefined ? '' : ` (${detail})`}`,
    ...tools.length === 0 ? {} : { context: `Tools used: ${tools.join(', ')}` },
    domain: 'voice',
  }
}

/**
 * Cordis service that mines thumbs-down feedback, undo forks, and clusters of
 * recurring tool errors into persisted proposal cards with evidence for human
 * approval or rejection.
 */
export class FeedbackMinerService extends Service {
  /** Plugin configuration schema validated by the Cordis loader. */
  static Config: s<Config> = s.object({
    dbPath: s.string().description('Explicit SQLite path for mined feedback signals and proposal cards; defaults to <DSH_HOME>/memory/feedback-miner.sqlite.'),
    home: s.string().description('Test seam: overrides the Hack Dev Code home directory when dbPath is unset.'),
    minErrorClusterSize: s.natural().min(1).max(100).default(2).description('Minimum recurring matching tool errors required before creating a proposal card.'),
    maxEvidencePerProposal: s.natural().min(1).max(200).default(20).description('Maximum evidence records retained on a single proposal card.'),
  })

  /** Path of the SQLite database file owned by this service. */
  readonly dbPath: string
  /** Minimum matching tool errors required to raise a proposal card. */
  readonly minErrorClusterSize: number
  private readonly maxEvidencePerProposal: number
  private db: DatabaseSync | undefined
  private opening: Promise<DatabaseSync> | undefined
  private openEpoch = 0
  /** Set once a damaged file was replaced; a second time in one process says that the disk is at fault. */
  private replaced = false
  private lastTimestamp = 0
  private queue: Promise<void> = Promise.resolve()
  private readonly recentFeedbackEvents = new Set<string>()
  /** The pitfalls section of each Session, fixed at its first request; bounded by MAX_CACHED_PITFALLS. */
  private readonly sessionPitfalls = new Map<string, string>()
  /** By Session, then tool: the last failure whose correction has not been seen yet. */
  private readonly waiting = new Map<string, Map<string, WaitingFailure>>()
  /** Session and tool pairs that were already asked for a playbook. */
  private readonly asked = new Set<string>()

  /**
   * Create the feedback miner service.
   * @param ctx - Host Cordis context owning the service lifecycle.
   * @param config - database path and clustering thresholds.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'feedbackMiner')
    this.dbPath = config.dbPath !== undefined && config.dbPath.trim().length > 0
      ? config.dbPath
      : defaultFeedbackMinerPath(config.home)
    this.minErrorClusterSize = config.minErrorClusterSize ?? 2
    this.maxEvidencePerProposal = config.maxEvidencePerProposal ?? 20
  }

  protected [Service.init](): void {
    // Observe tool execution failures whenever `tools` is mounted.
    this.ctx.inject(['tools'], (scope) => {
      const disposeTools = registerProposalTools(scope, this)
      scope.effect(() => disposeTools, 'feedback-miner: unregister feedback_proposals')
      scope.on('tools/result', (exec, result) => {
        try {
          if (!result.isError) return
          const errorInfo = result.error.info as { readonly code?: unknown } | undefined
          const errorCode = nonEmpty(errorInfo?.code)
          if (errorCode !== undefined && IGNORED_ABORT_CODES.has(errorCode)) return
          const sessionId = nonEmpty((exec.agent?.session as { readonly id?: unknown } | undefined)?.id) ?? 'unknown-session'
          const errorMessage = nonEmpty(result.error.message) ?? 'Tool execution failed'
          const argsSummary = summarizeArgs(exec.arguments)
          void this.ingestToolError({
            sessionId,
            tool: exec.name,
            ...errorCode === undefined ? {} : { errorCode },
            errorMessage,
            ...argsSummary === undefined ? {} : { argsSummary },
          }).catch((error: unknown) => {
            this.ctx.logger.warn('feedback-miner: failed to ingest tools/result error: %s', error)
          })
        } catch (error) {
          this.ctx.logger.warn('feedback-miner: unexpected error in tools/result listener: %s', error)
        }
      })
    })

    // Learn what ends a failure, and show it with the same failure the next time.
    this.ctx.inject(['tools'], (scope) => {
      scope.on('tools/sanitize-result', async (exec, _result, next) => {
        const result = await next()
        try {
          const sessionId = nonEmpty((exec.agent?.session as { readonly id?: unknown } | undefined)?.id)
          if (sessionId === undefined) return result
          if (!result.isError) {
            const tries = await this.noteRecovery(sessionId, exec.name, exec.arguments)
            const key = `${sessionId}\0${exec.name}`
            if (tries < PLAYBOOK_AFTER_TRIES || this.asked.has(key) || scope.tools.get('memory_store', exec.agent) === undefined) return result
            this.asked.add(key)
            const lesson = `This worked after ${String(tries)} failed calls of ${exec.name}. If what made the difference would help in a later Session, `
              + 'store it now with memory_store as a playbook: the trigger, the steps that worked, and the pitfall.'
            return { ...result, content: [...result.content, { type: 'text', text: lesson }] }
          }
          const errorCode = nonEmpty((result.error.info as { readonly code?: unknown } | undefined)?.code)
          if (errorCode !== undefined && IGNORED_ABORT_CODES.has(errorCode)) return result
          const fix = await this.noteFailure({
            sessionId, tool: exec.name, errorMessage: nonEmpty(result.error.message) ?? 'Tool execution failed',
            ...errorCode === undefined ? {} : { errorCode },
          }, exec.arguments)
          if (fix === undefined) return result
          return { ...result, content: [...result.content, { type: 'text', text: `What ended this failure in earlier Sessions: ${fix}.` }] }
        } catch (error) {
          // Learning must never change the outcome of a call.
          this.ctx.logger.warn('feedback-miner: could not learn from a %s result: %s', exec.name, error)
          return result
        }
      })
    })

    // Show each new Session the most frequent open failures, fixed for that Session so its prompt prefix stays cached.
    this.ctx.inject(['systemPrompt'], (scope) => {
      const order = scope.systemPrompt.getSectionOrder('CUSTOM_INSTRUCTIONS') + 60
      scope.on('system-prompt/assemble', async (_assembly, context, next) => {
        const result = await next()
        const sessionId = context.session?.id
        if (sessionId === undefined || sessionId.length === 0) return result
        if (result.sections.some(section => section.name === PITFALLS_SECTION)) return result
        let text: string
        try {
          text = await this.getSessionPitfalls(sessionId)
        } catch (error: unknown) {
          // A store that cannot be read must not stop the request; the Session runs without the pitfalls list.
          this.ctx.logger.warn('feedback-miner: could not read pitfalls for %s: %s', sessionId, error)
          return result
        }
        if (text.length === 0) return result
        return { ...result, sections: [...result.sections, { name: PITFALLS_SECTION, order, text, interpolate: false }] }
      })
    })

    // Observe optional session and cold feedback events without taking hard dependencies.
    const disposeFeedbackCommitted = onOptionalEvent(this.ctx, 'feedback/committed', (rawInspection: unknown) => {
      try {
        if (typeof rawInspection !== 'object' || rawInspection === null) return
        const events = (rawInspection as { readonly events?: unknown }).events
        if (!Array.isArray(events) || events.length === 0) return
        const last = events.at(-1) as { readonly type?: unknown; readonly data?: Record<string, unknown> } | undefined
        if (last?.type !== 'feedback/message-put') return
        const metaSessionId = nonEmpty((rawInspection as { readonly meta?: { readonly id?: unknown } }).meta?.id)
        this.handleMessageFeedbackEvent(last.data, metaSessionId)
      } catch (error) {
        this.ctx.logger.warn('feedback-miner: unexpected error in feedback/committed listener: %s', error)
      }
    })

    const disposeSessionEvent = onOptionalEvent(this.ctx, 'session/event', (rawSession: unknown, rawEvent: unknown) => {
      try {
        if (typeof rawSession !== 'object' || rawSession === null || typeof rawEvent !== 'object' || rawEvent === null) return
        const sessionId = nonEmpty((rawSession as { readonly id?: unknown }).id)
        const event = rawEvent as { readonly type?: unknown; readonly data?: Record<string, unknown> }
        if (event.type === 'feedback/message-put') {
          this.handleMessageFeedbackEvent(event.data, sessionId)
        } else if (event.type === 'turn/end' && isForkedTurnReason(event.data?.['reason']) && sessionId !== undefined) {
          const turnValue = event.data?.['turn']
          const turnId = typeof turnValue === 'number' || typeof turnValue === 'string' ? String(turnValue) : 'unknown'
          void this.ingestUndoFork({
            sessionId,
            turnId,
            reason: `Turn ${turnId} ended via session fork/undo`,
          }).catch((error: unknown) => {
            this.ctx.logger.warn('feedback-miner: failed to ingest forked turn event: %s', error)
          })
        }
      } catch (error) {
        this.ctx.logger.warn('feedback-miner: unexpected error in session/event listener: %s', error)
      }
    })

    // A Live talk turn that failed (a tool error, the person correcting or stopping it, or a request repeated) is
    // negative feedback in the `voice` domain, grouped by failure kind and request so a recurring one becomes a pitfall.
    const disposeLiveTalk = onOptionalEvent(this.ctx, 'live-talk/turn-failed', (rawOutcome: unknown) => {
      try {
        const signal = liveTalkFailureSignal(rawOutcome)
        if (signal === undefined) return
        void this.ingestThumbsDown(signal).catch((error: unknown) => {
          this.ctx.logger.warn('feedback-miner: failed to ingest live-talk failure: %s', error)
        })
      } catch (error) {
        this.ctx.logger.warn('feedback-miner: unexpected error in live-talk/turn-failed listener: %s', error)
      }
    })

    this.ctx.effect(() => async () => {
      disposeFeedbackCommitted()
      disposeSessionEvent()
      disposeLiveTalk()
      await this.flush()
      this.recentFeedbackEvents.clear()
      this.asked.clear()
      this.waiting.clear()
      this.close()
    }, 'feedback-miner: flush and close sqlite')
  }

  private handleMessageFeedbackEvent(data: Record<string, unknown> | undefined, fallbackSessionId?: string): void {
    if (data === undefined) return
    const rawItem = data['item']
    if (typeof rawItem !== 'object' || rawItem === null) return
    const item = rawItem as Record<string, unknown>
    if (item['rating'] !== 'negative') return
    const sessionId = nonEmpty(data['sessionId']) ?? fallbackSessionId
    const messageId = nonEmpty(item['messageId'])
    if (sessionId === undefined || messageId === undefined) return
    const comment = nonEmpty(item['note'])
    const category = nonEmpty(item['category'])
    const timestamp = typeof item['updatedAt'] === 'number' && Number.isFinite(item['updatedAt'])
      ? item['updatedAt']
      : undefined
    const dedupeKey = `${sessionId}\0${messageId}\0${timestamp ?? ''}\0${category ?? ''}\0${comment ?? ''}`
    if (this.recentFeedbackEvents.has(dedupeKey)) return
    this.recentFeedbackEvents.add(dedupeKey)
    if (this.recentFeedbackEvents.size > 256) {
      const oldest = this.recentFeedbackEvents.values().next().value
      if (oldest !== undefined) this.recentFeedbackEvents.delete(oldest)
    }
    void this.ingestThumbsDown({
      sessionId,
      messageId,
      ...comment === undefined ? {} : { comment },
      ...category === undefined ? {} : { category },
      ...timestamp === undefined ? {} : { timestamp },
    }).catch((error: unknown) => {
      this.ctx.logger.warn('feedback-miner: failed to ingest thumbs-down event: %s', error)
    })
  }

  private nextTimestamp(): number {
    const now = Date.now()
    this.lastTimestamp = now > this.lastTimestamp ? now : this.lastTimestamp + 1
    return this.lastTimestamp
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async open(): Promise<DatabaseSync> {
    if (this.db !== undefined) return this.db
    if (this.opening !== undefined) return this.opening
    return this.startOpening(this.openFile().catch((error: unknown) => this.exchange(error)))
  }

  private startOpening(work: Promise<DatabaseSync>): Promise<DatabaseSync> {
    const opening = work.finally(() => { if (this.opening === opening) this.opening = undefined })
    this.opening = opening
    return opening
  }

  /** Exchange a damaged file, once in this process, and open what is in its place; any other failure stays one. */
  private async exchange(error: unknown): Promise<DatabaseSync> {
    if (this.replaced || this.dbPath === ':memory:' || !isDamaged(error)) throw error
    this.replaced = true
    try {
      const now = await replaceDamaged(this.dbPath)
      const place = { copy: 'its last daily copy is used', new: 'a new one was started', mended: 'another process has mended it' }[now]
      this.ctx.logger.warn('feedback-miner: the database "%s" was damaged and set aside; %s', this.dbPath, place)
    } catch (failed) {
      this.ctx.logger.warn('feedback-miner: the damaged database could not be replaced: %s', failed instanceof Error ? failed.message : String(failed))
      throw error
    }
    return this.openFile()
  }

  private async openFile(): Promise<DatabaseSync> {
    const epoch = this.openEpoch
    return (async () => {
      let db: DatabaseSync | undefined
      try {
        if (this.dbPath !== ':memory:') {
          await mkdir(dirname(this.dbPath), { recursive: true })
        }
        const sqlite = await import('node:sqlite')
        if (epoch !== this.openEpoch) {
          throw new FeedbackMinerError('Feedback miner was closed while opening SQLite database', 'FEEDBACK_DB_ERROR')
        }
        db = new sqlite.DatabaseSync(this.dbPath)
        db.exec('PRAGMA busy_timeout = 5000;')
        db.exec('PRAGMA journal_mode = WAL;')
        db.exec('PRAGMA synchronous = NORMAL;')
        db.exec(FEEDBACK_MINER_SCHEMA_SQL)
        db.exec(LEARNED_FIXES_SCHEMA_SQL)
        const maxRow = db.prepare(
          `SELECT MAX(ts) AS max_ts FROM (
             SELECT MAX(created_at) AS ts FROM feedback_signals
             UNION ALL
             SELECT MAX(updated_at) AS ts FROM proposal_cards
             UNION ALL
             SELECT MAX(decided_at) AS ts FROM proposal_cards
           )`,
        ).get() as { max_ts?: number | null } | undefined
        const persistedMaxTs = typeof maxRow?.max_ts === 'number' && Number.isFinite(maxRow.max_ts) ? maxRow.max_ts : 0
        if (persistedMaxTs > this.lastTimestamp) {
          this.lastTimestamp = persistedMaxTs
        }
        if (this.dbPath !== ':memory:') {
          await copyDaily(db, this.dbPath).catch((error: unknown) => {
            if (isDamaged(error)) throw error
            this.ctx.logger.warn('feedback-miner: no daily copy was made: %s', error instanceof Error ? error.message : String(error))
          })
        }
        if (epoch !== this.openEpoch) {
          db.close()
          throw new FeedbackMinerError('Feedback miner was closed while initializing SQLite database', 'FEEDBACK_DB_ERROR')
        }
        this.db = db
        return db
      } catch (error) {
        if (db !== undefined && this.db !== db) {
          try {
            db.close()
          } catch (_closeFailed) {
            // Closing a partially initialized handle is best-effort before surfacing the primary error.
          }
        }
        if (error instanceof FeedbackMinerError) throw error
        throw new FeedbackMinerError(
          `Failed to open feedback miner SQLite database at "${this.dbPath}": ${error instanceof Error ? error.message : String(error)}`,
          'FEEDBACK_DB_ERROR',
          { cause: error },
        )
      }
    })()
  }

  private async runDb<T>(operation: string, fn: (db: DatabaseSync) => T): Promise<T> {
    const db = await this.open()
    try {
      return fn(db)
    } catch (error) {
      if (error instanceof FeedbackMinerError) throw error
      if (isDamaged(error) && !this.replaced && this.dbPath !== ':memory:') {
        if (this.db === db) {
          db.close()
          this.db = undefined
          // Whoever asks meanwhile waits for the exchange instead of opening the file in the middle of it.
          void this.startOpening(this.exchange(error)).catch(() => undefined)
        }
        return this.runDb(operation, fn)
      }
      throw new FeedbackMinerError(
        `Feedback miner SQLite failure during ${operation}: ${error instanceof Error ? error.message : String(error)}`,
        'FEEDBACK_DB_ERROR',
        { cause: error },
      )
    }
  }

  private upsertPendingProposal(
    db: DatabaseSync,
    fingerprint: string,
    buildDraft: (evidenceCount: number) => ProposalDraft,
    newEvidence: readonly ProposalEvidence[],
    now: number,
  ): { proposal: ProposalCard; created: boolean } {
    const existingRow = db.prepare(
      `SELECT * FROM proposal_cards
       WHERE fingerprint = ? AND status = 'pending'
       ORDER BY created_at DESC LIMIT 1`,
    ).get(fingerprint)

    if (existingRow !== undefined) {
      const existingCard = rowToProposal(existingRow)
      const mergedEvidence = appendBoundedEvidence(existingCard.evidence, newEvidence, this.maxEvidencePerProposal)
      const draft = buildDraft(mergedEvidence.length)
      db.prepare(
        `UPDATE proposal_cards
         SET summary = ?, domain = COALESCE(domain, ?), proposed_change_json = ?, evidence_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(draft.summary, draft.domain ?? null, JSON.stringify(draft.proposedChange), JSON.stringify(mergedEvidence), now, existingCard.id)
      const updated = db.prepare('SELECT * FROM proposal_cards WHERE id = ?').get(existingCard.id)
      if (updated === undefined) {
        throw new FeedbackMinerError(`Failed to reload updated proposal "${existingCard.id}"`, 'FEEDBACK_DB_ERROR')
      }
      return { proposal: rowToProposal(updated), created: false }
    }

    const boundedEvidence = appendBoundedEvidence([], newEvidence, this.maxEvidencePerProposal)
    const draft = buildDraft(boundedEvidence.length)
    const id = randomUUID()
    db.prepare(
      `INSERT INTO proposal_cards (
         id, kind, title, summary, domain, proposed_change_json, evidence_json,
         fingerprint, status, decided_at, decision_note, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?)`,
    ).run(
      id,
      draft.kind,
      draft.title,
      draft.summary,
      draft.domain ?? null,
      JSON.stringify(draft.proposedChange),
      JSON.stringify(boundedEvidence),
      fingerprint,
      now,
      now,
    )
    const createdRow = db.prepare('SELECT * FROM proposal_cards WHERE id = ?').get(id)
    if (createdRow === undefined) {
      throw new FeedbackMinerError(`Failed to reload created proposal "${id}"`, 'FEEDBACK_DB_ERROR')
    }
    return { proposal: rowToProposal(createdRow), created: true }
  }

  /**
   * Ingest a thumbs-down user feedback signal and create or enrich a pending proposal card.
   * @param signal - negative user rating details.
   * @returns stored signal id and the created or updated proposal card.
   */
  ingestThumbsDown(signal: ThumbsDownSignal): Promise<IngestSignalResult> {
    return this.enqueue(async () => {
      const sessionId = signal.sessionId.trim()
      const messageId = signal.messageId.trim()
      if (sessionId.length === 0 || messageId.length === 0) {
        throw new FeedbackMinerError('Thumbs-down signal requires non-empty sessionId and messageId', 'FEEDBACK_INVALID_ARGUMENT')
      }
      if (signal.timestamp !== undefined && !Number.isFinite(signal.timestamp)) {
        throw new FeedbackMinerError('Thumbs-down signal timestamp must be a finite number', 'FEEDBACK_INVALID_ARGUMENT')
      }
      return this.runDb('ingestThumbsDown', db => runInTransaction(db, () => {
        const now = this.nextTimestamp()
        const timestamp = signal.timestamp ?? now
        const signalId = randomUUID()
        const fingerprint = thumbsDownFingerprint(signal)
        let excerptText = `Thumbs-down on message ${messageId}`
        if (signal.comment && signal.comment.trim().length > 0) {
          excerptText = `Thumbs-down on ${messageId}: ${signal.comment}`
        } else if (signal.context && signal.context.trim().length > 0) {
          excerptText = `Thumbs-down on ${messageId}: ${signal.context}`
        }
        const excerpt = truncateExcerpt(excerptText)
        const metadata: Record<string, ProposalMetadataValue> = {
          messageId,
          ...signal.category === undefined ? {} : { category: signal.category },
          ...signal.comment === undefined ? {} : { comment: truncateExcerpt(signal.comment, 200) },
          ...signal.context === undefined ? {} : { context: truncateExcerpt(signal.context, 200) },
        }
        const domain = signal.domain?.trim() || null

        db.prepare(
          `INSERT INTO feedback_signals (
             id, kind, fingerprint, session_id, tool, domain, excerpt, payload_json, timestamp, created_at
           ) VALUES (?, 'thumbs-down', ?, ?, NULL, ?, ?, ?, ?, ?)`,
        ).run(signalId, fingerprint, sessionId, domain, excerpt, JSON.stringify(metadata), timestamp, now)

        const evidence: ProposalEvidence = {
          signalId,
          signalKind: 'thumbs-down',
          sessionId,
          timestamp,
          excerpt,
          metadata,
        }
        const { proposal, created } = this.upsertPendingProposal(
          db,
          fingerprint,
          count => buildThumbsDownProposal(signal, count),
          [evidence],
          now,
        )
        return { signalId, proposal, created }
      }))
    })
  }

  /**
   * Ingest an undo/fork signal and create or enrich a pending proposal card.
   * @param signal - undone or forked turn details.
   * @returns stored signal id and the created or updated proposal card.
   */
  ingestUndoFork(signal: UndoForkSignal): Promise<IngestSignalResult> {
    return this.enqueue(async () => {
      const sessionId = signal.sessionId.trim()
      const turnId = signal.turnId.trim()
      if (sessionId.length === 0 || turnId.length === 0) {
        throw new FeedbackMinerError('Undo-fork signal requires non-empty sessionId and turnId', 'FEEDBACK_INVALID_ARGUMENT')
      }
      if (signal.timestamp !== undefined && !Number.isFinite(signal.timestamp)) {
        throw new FeedbackMinerError('Undo-fork signal timestamp must be a finite number', 'FEEDBACK_INVALID_ARGUMENT')
      }
      return this.runDb('ingestUndoFork', db => runInTransaction(db, () => {
        const now = this.nextTimestamp()
        const timestamp = signal.timestamp ?? now
        const signalId = randomUUID()
        const fingerprint = undoForkFingerprint(signal)
        const tools = (signal.revertedTools ?? []).map(t => t.trim()).filter(t => t.length > 0)
        let excerptText = `Undo/fork turn ${turnId}`
        if (signal.reason && signal.reason.trim().length > 0) {
          excerptText = `Undo/fork turn ${turnId}: ${signal.reason}`
        } else if (tools.length > 0) {
          excerptText = `Undo/fork turn ${turnId} reverting ${tools.join(', ')}`
        }
        const excerpt = truncateExcerpt(excerptText)
        const metadata: Record<string, ProposalMetadataValue> = {
          turnId,
          ...tools.length > 0 ? { revertedTools: tools } : {},
          ...signal.reason === undefined ? {} : { reason: truncateExcerpt(signal.reason, 200) },
        }
        const domain = signal.domain?.trim() || null

        db.prepare(
          `INSERT INTO feedback_signals (
             id, kind, fingerprint, session_id, tool, domain, excerpt, payload_json, timestamp, created_at
           ) VALUES (?, 'undo-fork', ?, ?, NULL, ?, ?, ?, ?, ?)`,
        ).run(signalId, fingerprint, sessionId, domain, excerpt, JSON.stringify(metadata), timestamp, now)

        const evidence: ProposalEvidence = {
          signalId,
          signalKind: 'undo-fork',
          sessionId,
          timestamp,
          excerpt,
          metadata,
        }
        const { proposal, created } = this.upsertPendingProposal(
          db,
          fingerprint,
          count => buildUndoForkProposal(signal, count),
          [evidence],
          now,
        )
        return { signalId, proposal, created }
      }))
    })
  }

  /**
   * Ingest a tool error signal and cluster matching failures by `(tool, normalizedSignature)`.
   * A proposal card is created only once the active cluster reaches `minErrorClusterSize`,
   * carrying every clustered failure as evidence.
   * @param signal - tool execution failure details.
   * @returns stored signal id plus the proposal card once the cluster meets threshold.
   */
  ingestToolError(signal: ToolErrorSignal): Promise<IngestSignalResult> {
    return this.enqueue(async () => {
      const sessionId = signal.sessionId.trim()
      const tool = signal.tool.trim()
      const errorMessage = signal.errorMessage.trim()
      if (sessionId.length === 0 || tool.length === 0 || errorMessage.length === 0) {
        throw new FeedbackMinerError('Tool-error signal requires non-empty sessionId, tool, and errorMessage', 'FEEDBACK_INVALID_ARGUMENT')
      }
      if (signal.timestamp !== undefined && !Number.isFinite(signal.timestamp)) {
        throw new FeedbackMinerError('Tool-error signal timestamp must be a finite number', 'FEEDBACK_INVALID_ARGUMENT')
      }
      return this.runDb('ingestToolError', db => runInTransaction(db, () => {
        const now = this.nextTimestamp()
        const timestamp = signal.timestamp ?? now
        const signalId = randomUUID()
        const signature = normalizeErrorSignature(signal.errorCode, errorMessage)
        const fingerprint = toolErrorFingerprint(signal)
        const excerpt = truncateExcerpt(
          signal.errorCode !== undefined && signal.errorCode.trim().length > 0
            ? `${tool} [${signal.errorCode.trim()}]: ${errorMessage}`
            : `${tool}: ${errorMessage}`,
        )
        const metadata: Record<string, ProposalMetadataValue> = {
          tool,
          signature,
          ...signal.errorCode === undefined ? {} : { errorCode: signal.errorCode.trim() },
          ...signal.argsSummary === undefined ? {} : { argsSummary: truncateExcerpt(signal.argsSummary, 200) },
        }
        const domain = signal.domain?.trim() || null

        db.prepare(
          `INSERT INTO feedback_signals (
             id, kind, fingerprint, session_id, tool, domain, excerpt, payload_json, timestamp, created_at
           ) VALUES (?, 'tool-error', ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(signalId, fingerprint, sessionId, tool, domain, excerpt, JSON.stringify(metadata), timestamp, now)

        // Count signals recorded after the latest decided proposal for this fingerprint so
        // historical resolved incidents do not trigger premature proposals.
        const lastDecided = db.prepare(
          `SELECT MAX(decided_at) AS decided_at FROM proposal_cards
           WHERE fingerprint = ? AND status != 'pending'`,
        ).get(fingerprint) as { decided_at?: number | null } | undefined
        const since = lastDecided?.decided_at ?? 0

        const clusterRows = db.prepare(
          `SELECT * FROM feedback_signals
           WHERE fingerprint = ? AND created_at > ?
           ORDER BY timestamp ASC, id ASC`,
        ).all(fingerprint, since)

        if (clusterRows.length < this.minErrorClusterSize) {
          return { signalId, created: false }
        }

        const clusterEvidence = clusterRows.map(signalRowToEvidence)
        const { proposal, created } = this.upsertPendingProposal(
          db,
          fingerprint,
          count => buildToolErrorProposal(signal, signature, count),
          clusterEvidence,
          now,
        )
        return { signalId, proposal, created }
      }))
    })
  }

  /**
   * Remember a failed call until the same tool works in this Session, and look up what ended this failure before.
   * @param signal - the failure.
   * @param args - the failed call's arguments, kept in memory only.
   * @returns the change that has ended this failure before, or undefined when none is established.
   */
  async noteFailure(signal: ToolErrorSignal, args: unknown): Promise<string | undefined> {
    const fingerprint = toolErrorFingerprint(signal)
    const tools = this.waiting.get(signal.sessionId) ?? new Map<string, WaitingFailure>()
    const earlier = tools.get(signal.tool)
    this.waiting.delete(signal.sessionId)
    this.waiting.set(signal.sessionId, tools)
    if (this.waiting.size > MAX_WAITING_SESSIONS) {
      const oldest = this.waiting.keys().next().value
      if (oldest !== undefined) this.waiting.delete(oldest)
    }
    // The first failure of a row stays the one to compare with: the correction may take several tries.
    if (earlier?.fingerprint !== fingerprint || Date.now() - earlier.at > RECOVERY_WINDOW_MS) {
      tools.set(signal.tool, { fingerprint, args, at: Date.now(), tries: (earlier?.tries ?? 0) + 1 })
    } else {
      earlier.tries++
      const tried = describeFix(earlier.args, args)
      if (tried !== undefined) {
        await this.enqueue(() => this.runDb('noteFailure', (db) => {
          db.prepare('UPDATE learned_fixes SET failures = failures + 1 WHERE fingerprint = ? AND fix = ?').run(fingerprint, tried)
        }))
      }
    }
    return this.learnedFix(fingerprint)
  }

  /**
   * Record the change of arguments that ended this Session's last failure of a tool.
   * @param sessionId - Session the call belongs to.
   * @param tool - the tool that just worked.
   * @param args - the arguments that worked.
   * @returns how many calls of the tool failed before it, 0 when none did lately.
   */
  async noteRecovery(sessionId: string, tool: string, args: unknown): Promise<number> {
    const failure = this.waiting.get(sessionId)?.get(tool)
    if (failure === undefined) return 0
    this.waiting.get(sessionId)?.delete(tool)
    if (Date.now() - failure.at > RECOVERY_WINDOW_MS) return 0
    const fix = describeFix(failure.args, args)
    if (fix === undefined) return failure.tries
    await this.enqueue(() => this.runDb('noteRecovery', (db) => {
      db.prepare(
        `INSERT INTO learned_fixes (fingerprint, fix, tool, successes, failures, last_at) VALUES (?, ?, ?, 1, 0, ?)
         ON CONFLICT (fingerprint, fix) DO UPDATE SET successes = successes + 1, last_at = excluded.last_at`,
      ).run(failure.fingerprint, fix, tool, this.nextTimestamp())
    }))
    return failure.tries
  }

  /**
   * The change that ended a failure most often, once it did so repeatedly and more often than it failed.
   * @param fingerprint - the failure.
   * @returns the change in words, or undefined.
   */
  async learnedFix(fingerprint: string): Promise<string | undefined> {
    await this.flush()
    return this.runDb('learnedFix', (db) => {
      const row = db.prepare(
        `SELECT fix FROM learned_fixes WHERE fingerprint = ? AND successes >= ? AND successes > failures
         ORDER BY successes - failures DESC, last_at DESC LIMIT 1`,
      ).get(fingerprint, MIN_FIX_SUCCESSES)
      return row === undefined ? undefined : sqlString(row, 'fix')
    })
  }

  /** The note of the last fix recorded for a failure that has come back since. */
  private failedFixNote(fingerprint: string): Promise<string | undefined> {
    return this.runDb('failedFixNote', (db) => {
      const row = db.prepare(
        `SELECT decision_note FROM proposal_cards WHERE fingerprint = ? AND status = 'approved' AND decision_note IS NOT NULL
         ORDER BY decided_at DESC LIMIT 1`,
      ).get(fingerprint)
      return row === undefined ? undefined : sqlNullableString(row, 'decision_note')
    })
  }

  /** One line of the pitfalls list: the failure, what ends it, and an earlier fix that did not hold. */
  private async pitfallLine(card: ProposalCard): Promise<string> {
    const fix = await this.learnedFix(card.fingerprint)
    const note = fix === undefined ? await this.failedFixNote(card.fingerprint) : undefined
    return `- ${condense(card.title, 120)} (seen ${String(card.evidence.length)} times): ${condense(card.summary, 200)}`
      + (fix === undefined ? '' : ` What ended it before: ${condense(fix, 200)}.`)
      + (note === undefined ? '' : ` It came back after this fix: ${condense(note, 160)}`)
  }

  /**
   * The known-pitfalls section for one Session: the open proposals with the most evidence, computed once per Session.
   * @param sessionId - Session the section belongs to.
   * @returns the fixed Markdown section, or an empty string when nothing recurs.
   */
  async getSessionPitfalls(sessionId: string): Promise<string> {
    const cached = this.sessionPitfalls.get(sessionId)
    if (cached !== undefined) return cached
    const open = await this.listProposals({ status: 'pending', limit: 50 })
    const top = open.filter(card => Date.now() - card.updatedAt < PITFALL_MAX_AGE_MS)
      .sort((left, right) => right.evidence.length - left.evidence.length || left.id.localeCompare(right.id))
      .slice(0, MAX_PITFALLS)
    const text = top.length === 0 ? '' : [
      '# Known pitfalls',
      'Failures that recurred in earlier Sessions; avoid repeating them, and store a playbook when you find the fix.',
      '',
      ...await Promise.all(top.map(card => this.pitfallLine(card))),
    ].join('\n')
    this.sessionPitfalls.set(sessionId, text)
    if (this.sessionPitfalls.size > MAX_CACHED_PITFALLS) {
      const oldest = this.sessionPitfalls.keys().next().value
      if (oldest !== undefined) this.sessionPitfalls.delete(oldest)
    }
    return text
  }

  /**
   * List persisted proposal cards matching optional status, kind, domain, and limit filters.
   * @param filter - optional filtering criteria.
   * @returns proposal cards ordered by most recently updated first.
   */
  async listProposals(filter: ProposalFilter = {}): Promise<ProposalCard[]> {
    await this.flush()
    const limit = filter.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1) {
      throw new FeedbackMinerError('listProposals limit must be a positive integer', 'FEEDBACK_INVALID_ARGUMENT')
    }
    return this.runDb('listProposals', (db) => {
      const clauses: string[] = []
      const params: SQLInputValue[] = []
      if (filter.status !== undefined) {
        clauses.push('status = ?')
        params.push(filter.status)
      }
      if (filter.kind !== undefined) {
        clauses.push('kind = ?')
        params.push(filter.kind)
      }
      if (filter.domain !== undefined && filter.domain.trim().length > 0) {
        clauses.push('domain = ?')
        params.push(filter.domain.trim())
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
      const rows = db.prepare(
        `SELECT * FROM proposal_cards ${whereSql} ORDER BY updated_at DESC, id ASC LIMIT ?`,
      ).all(...params, limit)
      return rows.map(rowToProposal)
    })
  }

  /**
   * Retrieve a single proposal card by identifier.
   * @param id - proposal card identifier.
   * @returns the proposal card, or `undefined` if not found.
   */
  async getProposal(id: string): Promise<ProposalCard | undefined> {
    await this.flush()
    return this.runDb('getProposal', (db) => {
      const row = db.prepare('SELECT * FROM proposal_cards WHERE id = ?').get(id.trim())
      return row === undefined ? undefined : rowToProposal(row)
    })
  }

  private async decideProposal(id: string, status: 'approved' | 'rejected', note?: string): Promise<ProposalCard> {
    const card = await this.decideProposalRow(id, status, note)
    // Every decision about a lesson is a trust decision; the audit log records it when it is mounted.
    const auditLog: unknown = this.ctx.get('auditLog')
    const audit = isTrustAudit(auditLog) ? auditLog : undefined
    audit?.recordTrustDecision({
      scope: 'feedback_proposal', subject: card.id, decision: card.status, approver: 'reviewer',
      ...card.decisionNote === undefined ? {} : { reason: card.decisionNote.slice(0, 500) },
    }).catch((error: unknown) => {
      this.ctx.logger.warn('feedback-miner: could not audit the decision on %s: %s', card.id, error)
    })
    return card
  }

  private decideProposalRow(id: string, status: 'approved' | 'rejected', note?: string): Promise<ProposalCard> {
    return this.enqueue(async () => {
      const trimmedId = id.trim()
      if (trimmedId.length === 0) {
        throw new FeedbackMinerError('Proposal id must be non-empty', 'FEEDBACK_INVALID_ARGUMENT')
      }
      return this.runDb('decideProposal', db => runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM proposal_cards WHERE id = ?').get(trimmedId)
        if (existing === undefined) {
          throw new FeedbackMinerError(`Proposal card "${trimmedId}" was not found`, 'FEEDBACK_PROPOSAL_NOT_FOUND')
        }
        const existingStatus = parseProposalStatus(sqlString(existing, 'status'))
        if (existingStatus !== 'pending') {
          throw new FeedbackMinerError(
            `Proposal card "${trimmedId}" is already ${existingStatus}`,
            'FEEDBACK_PROPOSAL_ALREADY_DECIDED',
          )
        }
        const now = this.nextTimestamp()
        const cleanNote = note !== undefined && note.trim().length > 0 ? note.trim() : null
        db.prepare(
          `UPDATE proposal_cards
           SET status = ?, decided_at = ?, decision_note = ?, updated_at = ?
           WHERE id = ?`,
        ).run(status, now, cleanNote, now, trimmedId)
        const updated = db.prepare('SELECT * FROM proposal_cards WHERE id = ?').get(trimmedId)
        if (updated === undefined) {
          throw new FeedbackMinerError(`Proposal card "${trimmedId}" was not found after update`, 'FEEDBACK_DB_ERROR')
        }
        return rowToProposal(updated)
      }))
    })
  }

  /**
   * Approve a pending proposal card with an optional reviewer note.
   * @param id - proposal card identifier.
   * @param note - optional approval comment recorded on the card.
   * @returns the updated proposal card with `status: "approved"`.
   */
  approveProposal(id: string, note?: string): Promise<ProposalCard> {
    return this.decideProposal(id, 'approved', note)
  }

  /**
   * Reject a pending proposal card with an optional reviewer note.
   * @param id - proposal card identifier.
   * @param note - optional rejection rationale recorded on the card.
   * @returns the updated proposal card with `status: "rejected"`.
   */
  rejectProposal(id: string, note?: string): Promise<ProposalCard> {
    return this.decideProposal(id, 'rejected', note)
  }

  /**
   * Wait until all queued signal ingests and proposal decisions have settled in SQLite.
   * @returns resolves once the serialized write queue drains.
   */
  async flush(): Promise<void> {
    await this.queue
  }

  /**
   * Close the underlying SQLite connection, if open, and invalidate any in-flight open.
   */
  close(): void {
    this.openEpoch += 1
    if (this.db === undefined) return
    this.db.close()
    this.db = undefined
  }
}

export default FeedbackMinerService
