/**
 * SQLite persistence for cross-domain experience metrics and website playbook version
 * history. Opens its own connection to the `ctx.memoryStore` database file (or an explicit
 * `metricsDbPath`) using the same WAL and busy-timeout conventions as the memory store.
 * @module @hackdevcode/dsh-website-playbooks/metrics
 */

import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite'
import { decodeWebsiteStep, encodeWebsiteStep } from './codec.ts'
import { WebsitePlaybooksError } from './errors.ts'
import {
  MAX_VOICE_PREFERENCE_EVIDENCE,
  MAX_VOICE_PREFERENCE_SAMPLE,
  isVoicePreferenceKey,
  voicePreferenceConfidence,
} from './voice-preferences.ts'
import type {
  ExperienceLatencySummary,
  ExperienceMetricKey,
  ExperienceMetricSample,
  ExperienceMetricsFilter,
  ExperienceMetricsSummary,
  RecordExperienceMetricsResult,
  VoicePreference,
  VoicePreferenceKey,
  WebsitePlaybookAnchor,
  WebsitePlaybookStep,
  WebsitePlaybookVersionEntry,
} from './types.ts'

/** Maximum latency samples retained per metric key. */
export const MAX_LATENCY_SAMPLES_PER_KEY = 200

/** Maximum idempotency keys retained for duplicate suppression. */
export const MAX_DEDUP_KEYS = 4096

/** Maximum metric rows returned by one read or summary request. */
export const MAX_METRICS_ROWS = 500

const EXPERIENCE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS rsi_experience_metrics (
  domain TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  app TEXT NOT NULL DEFAULT '',
  tool TEXT NOT NULL DEFAULT '',
  task_family TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0,
  takeovers INTEGER NOT NULL DEFAULT 0,
  aborts INTEGER NOT NULL DEFAULT 0,
  corrections INTEGER NOT NULL DEFAULT 0,
  token_cost REAL NOT NULL DEFAULT 0,
  latency_samples_json TEXT NOT NULL DEFAULT '[]',
  last_error TEXT,
  last_error_code TEXT,
  last_error_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (domain, site, app, tool, task_family)
);

CREATE TABLE IF NOT EXISTS rsi_experience_dedup (
  key TEXT PRIMARY KEY,
  recorded_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rsi_playbook_versions (
  domain TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  confidence REAL NOT NULL,
  success_count INTEGER NOT NULL,
  failure_count INTEGER NOT NULL,
  latency_json TEXT,
  source TEXT NOT NULL,
  restored_from_version INTEGER,
  note TEXT,
  promotion_success_count INTEGER,
  promotion_failure_count INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (domain, version)
);

CREATE TABLE IF NOT EXISTS rsi_voice_preferences (
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  evidence_count INTEGER NOT NULL DEFAULT 0,
  sample TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (key, value)
);
`

type SqlRow = Record<string, SQLOutputValue>

interface NormalizedMetricKey {
  readonly domain: string
  readonly site: string
  readonly app: string
  readonly tool: string
  readonly taskFamily: string
}

function cleanDimension(raw: string | undefined): string {
  return raw === undefined ? '' : raw.trim()
}

function normalizeKey(key: ExperienceMetricKey): NormalizedMetricKey {
  return {
    domain: cleanDimension(key.domain),
    site: cleanDimension(key.site),
    app: cleanDimension(key.app),
    tool: cleanDimension(key.tool),
    taskFamily: cleanDimension(key.taskFamily),
  }
}

function publicKey(key: NormalizedMetricKey): ExperienceMetricKey {
  return {
    ...key.domain.length > 0 ? { domain: key.domain } : {},
    ...key.site.length > 0 ? { site: key.site } : {},
    ...key.app.length > 0 ? { app: key.app } : {},
    ...key.tool.length > 0 ? { tool: key.tool } : {},
    ...key.taskFamily.length > 0 ? { taskFamily: key.taskFamily } : {},
  }
}

function sqlString(row: SqlRow, column: string): string {
  const value = row[column]
  return typeof value === 'string' ? value : ''
}

function sqlNumber(row: SqlRow, column: string, fallback = 0): number {
  const value = row[column]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function sqlNullableNumber(row: SqlRow, column: string): number | undefined {
  const value = row[column]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function sqlNullableString(row: SqlRow, column: string): string | undefined {
  const value = row[column]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function rowToVoicePreference(row: SqlRow): VoicePreference | undefined {
  const key = row['key']
  const value = sqlNullableString(row, 'value')
  if (!isVoicePreferenceKey(key) || value === undefined) return undefined
  const evidenceCount = Math.max(0, Math.floor(sqlNumber(row, 'evidence_count')))
  if (evidenceCount === 0) return undefined
  return {
    key,
    value,
    evidenceCount,
    confidence: voicePreferenceConfidence(evidenceCount),
    sample: sqlString(row, 'sample'),
    updatedAt: sqlNumber(row, 'updated_at'),
  }
}

/**
 * Compute linear-interpolated percentile from ascending sorted values.
 * @param sorted - ascending sorted values.
 * @param percentile - fraction in `[0, 1]`.
 * @returns interpolated value, or 0 when empty.
 */
export function computePercentile(sorted: readonly number[], percentile: number): number {
  if (sorted.length === 0) return 0
  const rank = (sorted.length - 1) * percentile
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  const lowerValue = sorted[lower] ?? 0
  const upperValue = sorted[upper] ?? lowerValue
  return lowerValue + (upperValue - lowerValue) * (rank - lower)
}

/**
 * Summarize latency samples into count, p50, and p95.
 * @param samples - finite non-negative latency samples in milliseconds.
 * @returns latency summary.
 */
export function summarizeLatency(samples: readonly number[]): ExperienceLatencySummary {
  if (samples.length === 0) return { count: 0, p50Ms: 0, p95Ms: 0 }
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    count: sorted.length,
    p50Ms: computePercentile(sorted, 0.5),
    p95Ms: computePercentile(sorted, 0.95),
  }
}

function parseLatencySamples(raw: string): number[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is number => typeof item === 'number' && Number.isFinite(item) && item >= 0)
  } catch (_corruptSamples) {
    // Corrupt latency sample JSON degrades to an empty sample list without failing metrics reads.
    return []
  }
}

function validateSample(sample: ExperienceMetricSample): void {
  if (sample.latencyMs !== undefined && (!Number.isFinite(sample.latencyMs) || sample.latencyMs < 0)) {
    throw new WebsitePlaybooksError('Experience metric latencyMs must be a finite non-negative number', 'WEBSITE_PLAYBOOK_INVALID_METRICS')
  }
  if (sample.retries !== undefined && (!Number.isInteger(sample.retries) || sample.retries < 0)) {
    throw new WebsitePlaybooksError('Experience metric retries must be a non-negative integer', 'WEBSITE_PLAYBOOK_INVALID_METRICS')
  }
  if (sample.tokenCost !== undefined && (!Number.isFinite(sample.tokenCost) || sample.tokenCost < 0)) {
    throw new WebsitePlaybooksError('Experience metric tokenCost must be a finite non-negative number', 'WEBSITE_PLAYBOOK_INVALID_METRICS')
  }
  if (sample.timestamp !== undefined && !Number.isFinite(sample.timestamp)) {
    throw new WebsitePlaybooksError('Experience metric timestamp must be finite', 'WEBSITE_PLAYBOOK_INVALID_METRICS')
  }
  const key = normalizeKey(sample)
  if (key.domain.length === 0 && key.site.length === 0 && key.app.length === 0 && key.tool.length === 0 && key.taskFamily.length === 0) {
    throw new WebsitePlaybooksError('Experience metric requires at least one dimension key', 'WEBSITE_PLAYBOOK_INVALID_METRICS')
  }
}

function rowToMetricSummary(row: SqlRow): ExperienceMetricsSummary {
  const key: ExperienceMetricKey = {
    ...sqlString(row, 'domain').length > 0 ? { domain: sqlString(row, 'domain') } : {},
    ...sqlString(row, 'site').length > 0 ? { site: sqlString(row, 'site') } : {},
    ...sqlString(row, 'app').length > 0 ? { app: sqlString(row, 'app') } : {},
    ...sqlString(row, 'tool').length > 0 ? { tool: sqlString(row, 'tool') } : {},
    ...sqlString(row, 'task_family').length > 0 ? { taskFamily: sqlString(row, 'task_family') } : {},
  }
  const attempts = sqlNumber(row, 'attempts')
  const successes = sqlNumber(row, 'successes')
  const failures = sqlNumber(row, 'failures')
  const samples = parseLatencySamples(sqlString(row, 'latency_samples_json'))
  const lastError = sqlNullableString(row, 'last_error')
  const lastErrorCode = sqlNullableString(row, 'last_error_code')
  const lastErrorAt = sqlNullableNumber(row, 'last_error_at')
  return {
    key,
    attempts,
    successes,
    failures,
    successRate: attempts > 0 ? successes / attempts : 0,
    retries: sqlNumber(row, 'retries'),
    latency: summarizeLatency(samples),
    takeovers: sqlNumber(row, 'takeovers'),
    aborts: sqlNumber(row, 'aborts'),
    corrections: sqlNumber(row, 'corrections'),
    tokenCost: sqlNumber(row, 'token_cost'),
    ...lastError === undefined ? {} : { lastError },
    ...lastErrorCode === undefined ? {} : { lastErrorCode },
    ...lastErrorAt === undefined ? {} : { lastErrorAt },
    updatedAt: sqlNumber(row, 'updated_at'),
  }
}

function combineSummaries(key: ExperienceMetricKey, rows: readonly SqlRow[]): ExperienceMetricsSummary {
  let attempts = 0
  let successes = 0
  let failures = 0
  let retries = 0
  let takeovers = 0
  let aborts = 0
  let corrections = 0
  let tokenCost = 0
  let updatedAt = 0
  let lastErrorAt: number | undefined
  let lastError: string | undefined
  let lastErrorCode: string | undefined
  const samples: number[] = []
  for (const row of rows) {
    attempts += sqlNumber(row, 'attempts')
    successes += sqlNumber(row, 'successes')
    failures += sqlNumber(row, 'failures')
    retries += sqlNumber(row, 'retries')
    takeovers += sqlNumber(row, 'takeovers')
    aborts += sqlNumber(row, 'aborts')
    corrections += sqlNumber(row, 'corrections')
    tokenCost += sqlNumber(row, 'token_cost')
    updatedAt = Math.max(updatedAt, sqlNumber(row, 'updated_at'))
    samples.push(...parseLatencySamples(sqlString(row, 'latency_samples_json')))
    const rowErrorAt = sqlNullableNumber(row, 'last_error_at')
    const rowError = sqlNullableString(row, 'last_error')
    if (rowError !== undefined && (lastErrorAt === undefined || (rowErrorAt ?? 0) > lastErrorAt)) {
      lastError = rowError
      lastErrorAt = rowErrorAt
      lastErrorCode = sqlNullableString(row, 'last_error_code')
    }
  }
  const boundedSamples = samples.length > MAX_LATENCY_SAMPLES_PER_KEY
    ? samples.slice(samples.length - MAX_LATENCY_SAMPLES_PER_KEY)
    : samples
  return {
    key,
    attempts,
    successes,
    failures,
    successRate: attempts > 0 ? successes / attempts : 0,
    retries,
    latency: summarizeLatency(boundedSamples),
    takeovers,
    aborts,
    corrections,
    tokenCost,
    ...lastError === undefined ? {} : { lastError },
    ...lastErrorCode === undefined ? {} : { lastErrorCode },
    ...lastErrorAt === undefined ? {} : { lastErrorAt },
    updatedAt,
  }
}

function parseStoredSteps(raw: string): WebsitePlaybookStep[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const lines: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string') return []
      lines.push(item)
    }
    return lines.map(decodeWebsiteStep)
  } catch (_corruptSteps) {
    // Corrupt version history steps degrade to an empty list so inspection and rollback fail visibly on empty content.
    return []
  }
}

function parseStoredLatency(raw: string | undefined): ExperienceLatencySummary | undefined {
  if (raw === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const record = parsed as Record<string, unknown>
    const count = record['count']
    const p50Ms = record['p50Ms']
    const p95Ms = record['p95Ms']
    if (typeof count !== 'number' || typeof p50Ms !== 'number' || typeof p95Ms !== 'number') return undefined
    if (!Number.isFinite(count) || !Number.isFinite(p50Ms) || !Number.isFinite(p95Ms)) return undefined
    return { count, p50Ms, p95Ms }
  } catch (_corruptLatency) {
    // Corrupt latency summary metadata is omitted rather than failing the version record.
    return undefined
  }
}

function rowToVersion(row: SqlRow): WebsitePlaybookVersionEntry {
  const restoredFrom = sqlNullableNumber(row, 'restored_from_version')
  const note = sqlNullableString(row, 'note')
  const latencySummary = parseStoredLatency(sqlNullableString(row, 'latency_json'))
  const promotionSuccess = sqlNullableNumber(row, 'promotion_success_count')
  const promotionFailure = sqlNullableNumber(row, 'promotion_failure_count')
  const sourceRaw = sqlString(row, 'source')
  const source: WebsitePlaybookVersionEntry['source'] = sourceRaw === 'accept' || sourceRaw === 'heal' || sourceRaw === 'rollback'
    ? sourceRaw
    : 'save'
  return {
    domain: sqlString(row, 'domain'),
    version: sqlNumber(row, 'version', 1),
    title: sqlString(row, 'title'),
    confidence: sqlNumber(row, 'confidence'),
    successCount: sqlNumber(row, 'success_count'),
    failureCount: sqlNumber(row, 'failure_count'),
    ...latencySummary === undefined ? {} : { latencySummary },
    steps: parseStoredSteps(sqlString(row, 'steps_json')),
    source,
    ...restoredFrom === undefined ? {} : { restoredFromVersion: restoredFrom },
    ...note === undefined ? {} : { note },
    ...promotionSuccess === undefined || promotionFailure === undefined
      ? {}
      : { promotionBaseline: { successCount: promotionSuccess, failureCount: promotionFailure } },
    createdAt: sqlNumber(row, 'created_at'),
  }
}

function ensureWithinBounds<T>(fn: () => T, operation: string): T {
  try {
    return fn()
  } catch (error) {
    if (error instanceof WebsitePlaybooksError) throw error
    throw new WebsitePlaybooksError(
      `Website playbooks metrics SQLite failure during ${operation}: ${error instanceof Error ? error.message : String(error)}`,
      'WEBSITE_PLAYBOOK_DB_ERROR',
      { cause: error },
    )
  }
}

/** SQLite-backed metrics and version-history store owned by the website playbooks service. */
export class ExperienceStore {
  private db: DatabaseSync | undefined
  private opening: Promise<DatabaseSync> | undefined
  private openEpoch = 0

  /** @param dbPath - SQLite database file path (or `":memory:"`). */
  constructor(private readonly dbPath: string) {}

  private async open(): Promise<DatabaseSync> {
    if (this.db !== undefined) return this.db
    if (this.opening !== undefined) return this.opening
    const epoch = this.openEpoch
    this.opening = (async () => {
      try {
        if (this.dbPath !== ':memory:') {
          await mkdir(dirname(this.dbPath), { recursive: true })
        }
        const sqlite = await import('node:sqlite')
        if (epoch !== this.openEpoch) {
          throw new WebsitePlaybooksError('Website playbooks store was closed while opening SQLite database', 'WEBSITE_PLAYBOOK_DB_ERROR')
        }
        const db = new sqlite.DatabaseSync(this.dbPath)
        db.exec('PRAGMA busy_timeout = 5000;')
        db.exec('PRAGMA journal_mode = WAL;')
        db.exec('PRAGMA synchronous = NORMAL;')
        db.exec(EXPERIENCE_SCHEMA_SQL)
        this.db = db
        return db
      } catch (error) {
        if (error instanceof WebsitePlaybooksError) throw error
        throw new WebsitePlaybooksError(
          `Failed to open website playbooks SQLite database at "${this.dbPath}": ${error instanceof Error ? error.message : String(error)}`,
          'WEBSITE_PLAYBOOK_DB_ERROR',
          { cause: error },
        )
      }
    })().finally(() => {
      this.opening = undefined
    })
    return this.opening
  }

  private async run<T>(operation: string, fn: (db: DatabaseSync) => T): Promise<T> {
    const db = await this.open()
    return ensureWithinBounds(() => fn(db), operation)
  }

  private inTransaction<T>(db: DatabaseSync, fn: () => T): T {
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

  private readSummary(db: DatabaseSync, key: NormalizedMetricKey): ExperienceMetricsSummary {
    const row = db.prepare(
      `SELECT * FROM rsi_experience_metrics
       WHERE domain = ? AND site = ? AND app = ? AND tool = ? AND task_family = ?`,
    ).get(key.domain, key.site, key.app, key.tool, key.taskFamily)
    if (row === undefined) {
      return combineSummaries(publicKey(key), [])
    }
    return rowToMetricSummary(row)
  }

  /**
   * Record one experience metrics sample, updating bounded aggregates and suppressing duplicates.
   * @param sample - validated metric sample with dimension key and outcome.
   * @returns whether the sample was recorded and the updated key summary.
   */
  async record(sample: ExperienceMetricSample): Promise<RecordExperienceMetricsResult> {
    validateSample(sample)
    const key = normalizeKey(sample)
    const now = sample.timestamp ?? Date.now()
    const dedupKey = sample.idempotencyKey?.trim()
    return this.run('record', db => this.inTransaction(db, () => {
      if (dedupKey !== undefined && dedupKey.length > 0) {
        const existingDedup = db.prepare('SELECT key FROM rsi_experience_dedup WHERE key = ?').get(dedupKey)
        if (existingDedup !== undefined) {
          return { recorded: false, duplicate: true, summary: this.readSummary(db, key) }
        }
        db.prepare('INSERT INTO rsi_experience_dedup (key, recorded_at) VALUES (?, ?)').run(dedupKey, now)
        db.prepare(
          `DELETE FROM rsi_experience_dedup WHERE rowid NOT IN (
             SELECT rowid FROM rsi_experience_dedup ORDER BY recorded_at DESC, rowid DESC LIMIT ?
           )`,
        ).run(MAX_DEDUP_KEYS)
      }

      const existing = db.prepare(
        `SELECT * FROM rsi_experience_metrics
         WHERE domain = ? AND site = ? AND app = ? AND tool = ? AND task_family = ?`,
      ).get(key.domain, key.site, key.app, key.tool, key.taskFamily)
      const samples = existing === undefined ? [] : parseLatencySamples(sqlString(existing, 'latency_samples_json'))
      if (sample.latencyMs !== undefined) samples.push(sample.latencyMs)
      const boundedSamples = samples.length > MAX_LATENCY_SAMPLES_PER_KEY
        ? samples.slice(samples.length - MAX_LATENCY_SAMPLES_PER_KEY)
        : samples
      const success = sample.outcome === 'success' ? 1 : 0
      const failure = sample.outcome === 'failure' ? 1 : 0
      const errorMessage = sample.outcome === 'failure' ? sample.errorMessage?.trim() : undefined
      const errorCode = sample.outcome === 'failure' ? sample.errorCode?.trim() : undefined
      const hasError = errorMessage !== undefined && errorMessage.length > 0
      db.prepare(
        `INSERT INTO rsi_experience_metrics (
           domain, site, app, tool, task_family, attempts, successes, failures, retries,
           takeovers, aborts, corrections, token_cost, latency_samples_json,
           last_error, last_error_code, last_error_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(domain, site, app, tool, task_family) DO UPDATE SET
           attempts = attempts + 1,
           successes = successes + excluded.successes,
           failures = failures + excluded.failures,
           retries = retries + excluded.retries,
           takeovers = takeovers + excluded.takeovers,
           aborts = aborts + excluded.aborts,
           corrections = corrections + excluded.corrections,
           token_cost = token_cost + excluded.token_cost,
           latency_samples_json = excluded.latency_samples_json,
           last_error = CASE WHEN excluded.last_error_at IS NOT NULL THEN excluded.last_error ELSE last_error END,
           last_error_code = CASE WHEN excluded.last_error_at IS NOT NULL THEN excluded.last_error_code ELSE last_error_code END,
           last_error_at = CASE WHEN excluded.last_error_at IS NOT NULL THEN excluded.last_error_at ELSE last_error_at END,
           updated_at = excluded.updated_at`,
      ).run(
        key.domain,
        key.site,
        key.app,
        key.tool,
        key.taskFamily,
        success,
        failure,
        sample.retries ?? 0,
        sample.takeover === true ? 1 : 0,
        sample.aborted === true ? 1 : 0,
        sample.corrected === true ? 1 : 0,
        sample.tokenCost ?? 0,
        JSON.stringify(boundedSamples),
        hasError ? errorMessage : null,
        hasError ? errorCode ?? null : null,
        hasError ? now : null,
        Math.max(now, existing === undefined ? 0 : sqlNumber(existing, 'updated_at')),
      )
      return { recorded: true, duplicate: false, summary: this.readSummary(db, key) }
    }))
  }

  private whereFilter(
    filter: ExperienceMetricsFilter,
  ): { readonly sql: string; readonly params: SQLInputValue[]; readonly key: NormalizedMetricKey } {
    const key = normalizeKey(filter)
    const clauses: string[] = []
    const params: SQLInputValue[] = []
    if (key.domain.length > 0) {
      clauses.push('domain = ?')
      params.push(key.domain)
    }
    if (key.site.length > 0) {
      clauses.push('site = ?')
      params.push(key.site)
    }
    if (key.app.length > 0) {
      clauses.push('app = ?')
      params.push(key.app)
    }
    if (key.tool.length > 0) {
      clauses.push('tool = ?')
      params.push(key.tool)
    }
    if (key.taskFamily.length > 0) {
      clauses.push('task_family = ?')
      params.push(key.taskFamily)
    }
    return { sql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params, key }
  }

  /**
   * Read aggregated metrics rows matching optional dimension filters.
   * @param filter - dimension filters and row limit (default 100, capped at 500).
   * @returns aggregated summaries ordered by attempts descending then key.
   */
  async readMetrics(filter: ExperienceMetricsFilter = {}): Promise<ExperienceMetricsSummary[]> {
    const limit = filter.limit ?? 100
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_METRICS_ROWS) {
      throw new WebsitePlaybooksError(
        `Experience metrics limit must be an integer between 1 and ${String(MAX_METRICS_ROWS)}`,
        'WEBSITE_PLAYBOOK_INVALID_METRICS',
      )
    }
    const { sql, params } = this.whereFilter(filter)
    return this.run('readMetrics', (db) => {
      const rows = db.prepare(
        `SELECT * FROM rsi_experience_metrics ${sql}
         ORDER BY attempts DESC, domain ASC, site ASC, app ASC, tool ASC, task_family ASC LIMIT ?`,
      ).all(...params, limit) as SqlRow[]
      return rows.map(rowToMetricSummary)
    })
  }

  /**
   * Aggregate all matching metrics rows into one summary.
   * @param filter - optional dimension filters; all retained rows are aggregated when omitted.
   * @returns combined summary (bounded latency samples recomputed across matching rows).
   */
  async summarize(filter: ExperienceMetricsFilter = {}): Promise<ExperienceMetricsSummary> {
    const { sql, params, key } = this.whereFilter(filter)
    return this.run('summarize', (db) => {
      const rows = db.prepare(`SELECT * FROM rsi_experience_metrics ${sql}`).all(...params) as SqlRow[]
      return combineSummaries(publicKey(key), rows)
    })
  }

  /**
   * Persist one playbook version snapshot, replacing any record with the same domain and version.
   * @param entry - version snapshot to store.
   */
  async upsertVersion(entry: WebsitePlaybookVersionEntry): Promise<void> {
    const encodedSteps = entry.steps.map(encodeWebsiteStep)
    await this.run('upsertVersion', (db) => {
      db.prepare(
        `INSERT INTO rsi_playbook_versions (
           domain, version, title, steps_json, confidence, success_count, failure_count,
           latency_json, source, restored_from_version, note,
           promotion_success_count, promotion_failure_count, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(domain, version) DO UPDATE SET
           title = excluded.title,
           steps_json = excluded.steps_json,
           confidence = excluded.confidence,
           success_count = excluded.success_count,
           failure_count = excluded.failure_count,
           latency_json = excluded.latency_json,
           source = excluded.source,
           restored_from_version = excluded.restored_from_version,
           note = excluded.note,
           promotion_success_count = excluded.promotion_success_count,
           promotion_failure_count = excluded.promotion_failure_count,
           created_at = excluded.created_at`,
      ).run(
        entry.domain,
        entry.version,
        entry.title,
        JSON.stringify(encodedSteps),
        entry.confidence,
        entry.successCount,
        entry.failureCount,
        entry.latencySummary === undefined ? null : JSON.stringify(entry.latencySummary),
        entry.source,
        entry.restoredFromVersion ?? null,
        entry.note ?? null,
        entry.promotionBaseline?.successCount ?? null,
        entry.promotionBaseline?.failureCount ?? null,
        entry.createdAt,
      )
    })
  }

  /**
   * List version snapshots for one domain, newest version first.
   * @param domain - normalized website domain.
   * @returns recorded version snapshots.
   */
  async listVersions(domain: string): Promise<WebsitePlaybookVersionEntry[]> {
    return this.run('listVersions', (db) => {
      const rows = db.prepare(
        'SELECT * FROM rsi_playbook_versions WHERE domain = ? ORDER BY version DESC',
      ).all(domain) as SqlRow[]
      return rows.map(rowToVersion)
    })
  }

  /**
   * Read one domain version snapshot.
   * @param domain - normalized website domain.
   * @param version - positive version number.
   * @returns snapshot when recorded.
   */
  async getVersion(domain: string, version: number): Promise<WebsitePlaybookVersionEntry | undefined> {
    return this.run('getVersion', (db) => {
      const row = db.prepare(
        'SELECT * FROM rsi_playbook_versions WHERE domain = ? AND version = ?',
      ).get(domain, version)
      return row === undefined ? undefined : rowToVersion(row)
    })
  }

  /**
   * Delete version snapshots for one domain.
   * @param domain - normalized website domain.
   * @returns number of removed snapshots.
   */
  async deleteVersions(domain: string): Promise<number> {
    return this.run('deleteVersions', (db) => {
      const info = db.prepare('DELETE FROM rsi_playbook_versions WHERE domain = ?').run(domain)
      return Number(info.changes)
    })
  }

  /**
   * Delete one version snapshot, used to compensate a failed live promotion.
   * @param domain - normalized website domain.
   * @param version - version number to remove.
   */
  async deleteVersion(domain: string, version: number): Promise<void> {
    await this.run('deleteVersion', (db) => {
      db.prepare('DELETE FROM rsi_playbook_versions WHERE domain = ? AND version = ?').run(domain, version)
    })
  }

  /**
   * Record one explicit spoken preference correction. A new value for a key supersedes the previous
   * value so the latest explicit instruction wins; repeated evidence for the same value accumulates.
   * @param key - preference family.
   * @param value - normalized value.
   * @param sample - latest correction text, truncated for bounded storage.
   * @param at - Unix epoch milliseconds when the correction arrived.
   * @returns the updated preference with computed confidence.
   */
  async recordVoicePreference(
    key: VoicePreferenceKey, value: string, sample: string, at: number = Date.now(),
  ): Promise<VoicePreference> {
    const normalizedValue = value.trim()
    if (normalizedValue.length === 0) {
      throw new WebsitePlaybooksError('Voice preference value must not be empty', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
    }
    const boundedSample = sample.trim().slice(0, MAX_VOICE_PREFERENCE_SAMPLE)
    const updatedAt = Number.isFinite(at) ? Math.floor(at) : Date.now()
    return this.run('recordVoicePreference', db => this.inTransaction(db, () => {
      db.prepare('DELETE FROM rsi_voice_preferences WHERE key = ? AND value <> ?').run(key, normalizedValue)
      const current = db.prepare('SELECT evidence_count FROM rsi_voice_preferences WHERE key = ? AND value = ?')
        .get(key, normalizedValue)
      const previous = current === undefined ? 0 : sqlNumber(current, 'evidence_count')
      const evidenceCount = Math.min(MAX_VOICE_PREFERENCE_EVIDENCE, previous + 1)
      db.prepare(
        `INSERT INTO rsi_voice_preferences (key, value, evidence_count, sample, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key, value) DO UPDATE SET
           evidence_count = excluded.evidence_count,
           sample = excluded.sample,
           updated_at = excluded.updated_at`,
      ).run(key, normalizedValue, evidenceCount, boundedSample, updatedAt)
      return {
        key,
        value: normalizedValue,
        evidenceCount,
        confidence: voicePreferenceConfidence(evidenceCount),
        sample: boundedSample,
        updatedAt,
      }
    }))
  }

  /**
   * List learned Live voice preferences with the strongest evidence first.
   * @param limit - maximum rows returned, clamped to `[1, 64]`.
   * @returns valid stored preferences.
   */
  async listVoicePreferences(limit = 32): Promise<VoicePreference[]> {
    const boundedLimit = Math.max(1, Math.min(64, Math.floor(limit)))
    return this.run('listVoicePreferences', (db) => {
      const rows = db.prepare(
        'SELECT * FROM rsi_voice_preferences ORDER BY evidence_count DESC, updated_at DESC LIMIT ?',
      ).all(boundedLimit) as SqlRow[]
      const result: VoicePreference[] = []
      for (const row of rows) {
        const parsed = rowToVoicePreference(row)
        if (parsed !== undefined) result.push(parsed)
      }
      return result
    })
  }

  /**
   * Delete one stored preference value, or all values for a preference family when value is omitted.
   * @param key - preference family.
   * @param value - optional exact value to delete.
   * @returns number of removed rows.
   */
  async forgetVoicePreference(key: VoicePreferenceKey, value?: string): Promise<number> {
    return this.run('forgetVoicePreference', (db) => {
      const info = value === undefined
        ? db.prepare('DELETE FROM rsi_voice_preferences WHERE key = ?').run(key)
        : db.prepare('DELETE FROM rsi_voice_preferences WHERE key = ? AND value = ?').run(key, value.trim())
      return Number(info.changes)
    })
  }

  /** Close the SQLite connection, if open, and invalidate any in-flight open. */
  close(): void {
    this.openEpoch += 1
    if (this.db === undefined) return
    this.db.close()
    this.db = undefined
  }
}

/**
 * Parse fallback anchors defensively from an event payload held as unknown.
 * Exported for tests of event ingestion boundaries only.
 * @param raw - raw candidate anchor array.
 * @returns valid anchors in order.
 */
export function parseFallbackAnchors(raw: readonly unknown[]): WebsitePlaybookAnchor[] {
  const anchors: WebsitePlaybookAnchor[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const kind = record['kind']
    const value = record['value']
    if (typeof kind !== 'string' || typeof value !== 'string') continue
    if (kind !== 'selector' && kind !== 'role' && kind !== 'text' && kind !== 'visual' && kind !== 'shortcut' && kind !== 'cli') continue
    if (value.trim().length === 0) continue
    const label = typeof record['label'] === 'string' ? record['label'] : undefined
    const description = typeof record['description'] === 'string' ? record['description'] : undefined
    anchors.push({
      kind,
      value,
      ...label === undefined ? {} : { label },
      ...description === undefined ? {} : { description },
    })
  }
  return anchors
}
