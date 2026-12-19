/**
 * Canonical JSON serialization, SHA-256 hash chaining, and offline verification for JSONL audit logs.
 * @module @hackdevcode/dsh-audit-log/chain
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type { AuditChainStart, AuditRow, AuditRowBody, AuditVerifyResult } from './types.ts'

/** Sentinel `prevHash` of row 1 (64 hexadecimal zeros). */
export const GENESIS_HASH = '0'.repeat(64)

const SHA256_HEX = /^[0-9a-f]{64}$/u

/**
 * Resolve the default audit log JSONL path under the Hack Dev Code home.
 * @param home - optional explicit home directory override.
 * @returns `<home>/audit/audit.jsonl`.
 */
export function defaultAuditLogPath(home?: string): string {
  return join(resolveDshHome(home), 'audit', 'audit.jsonl')
}

/**
 * Produce deterministic canonical JSON with lexically sorted object keys so SHA-256 digests are stable.
 * @param value - JSON-compatible value to serialize.
 * @returns canonical JSON string.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort((left, right) => {
        if (left < right) return -1
        if (left > right) return 1
        return 0
      })
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return 'null'
}

/** Compute lowercase hex SHA-256 of a UTF-8 string. */
function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Compute a lowercase hex SHA-256 digest over canonical JSON of tool arguments.
 * @param args - tool call arguments (never logged in plaintext).
 * @returns 64-character lowercase hex SHA-256 digest.
 */
export function hashArguments(args: unknown): string {
  return sha256Hex(canonicalJson(args ?? null))
}

/**
 * Compute the SHA-256 hash over the canonical representation of an audit row body (all fields except `hash`).
 * @param body - audit row without `hash`.
 * @returns 64-character lowercase hex SHA-256 digest.
 */
export function computeRowHash(body: AuditRowBody): string {
  return sha256Hex(canonicalJson(body))
}

/**
 * Seal an audit row body by attaching its SHA-256 `hash`.
 * @param body - unsealed row body.
 * @returns sealed {@link AuditRow}.
 */
export function sealAuditRow(body: AuditRowBody): AuditRow {
  return { ...body, hash: computeRowHash(body) }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isValidRowStructure(parsed: unknown): parsed is AuditRow {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false
  const row = parsed as Record<string, unknown>
  if (typeof row['seq'] !== 'number' || !Number.isInteger(row['seq']) || row['seq'] < 1) return false
  if (!isNonEmptyString(row['timestamp'])) return false
  if (typeof row['prevHash'] !== 'string' || !SHA256_HEX.test(row['prevHash'])) return false
  if (typeof row['hash'] !== 'string' || !SHA256_HEX.test(row['hash'])) return false
  if (row['kind'] === 'tool_call') {
    return isNonEmptyString(row['tool'])
      && typeof row['argumentHash'] === 'string' && SHA256_HEX.test(row['argumentHash'])
      && (row['decision'] === 'allow' || row['decision'] === 'deny' || row['decision'] === 'ask' || row['decision'] === 'cancel')
      && isNonEmptyString(row['approver'])
      && (row['resultStatus'] === 'ok' || row['resultStatus'] === 'error'
        || row['resultStatus'] === 'denied' || row['resultStatus'] === 'aborted')
  }
  if (row['kind'] === 'trust_decision') {
    return isNonEmptyString(row['scope'])
      && isNonEmptyString(row['subject'])
      && isNonEmptyString(row['decision'])
      && isNonEmptyString(row['approver'])
  }
  return false
}

/**
 * Verify a JSONL audit log string from line 1, reporting the first broken row if any modification,
 * deletion, or reordering occurred.
 * @param content - raw UTF-8 content of an audit JSONL file.
 * @returns verification summary naming the first broken 1-based row on failure.
 */
export function verifyAuditLines(content: string, start?: AuditChainStart): AuditVerifyResult {
  const rawLines = content.split(/\r?\n/u)
  // Ignore a single trailing empty line after the final newline.
  if (rawLines.at(-1) === '') rawLines.pop()

  let expectedSeq = start?.seq ?? 1
  let expectedPrevHash = start?.prevHash ?? GENESIS_HASH
  let verified = 0

  for (let index = 0; index < rawLines.length; index += 1) {
    const lineNumber = index + 1
    const line = rawLines[index] ?? ''
    if (line.trim() === '') {
      return {
        ok: false,
        rows: verified,
        brokenRow: lineNumber,
        code: 'invalid_json',
        reason: `Blank line at row ${String(lineNumber)} breaks the append-only log.`,
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (error) {
      return {
        ok: false,
        rows: verified,
        brokenRow: lineNumber,
        code: 'invalid_json',
        reason: `Row ${String(lineNumber)} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
    if (!isValidRowStructure(parsed)) {
      return {
        ok: false,
        rows: verified,
        brokenRow: lineNumber,
        code: 'invalid_row',
        reason: `Row ${String(lineNumber)} is missing required audit fields or has malformed hashes.`,
      }
    }
    if (parsed.seq !== expectedSeq) {
      return {
        ok: false,
        rows: verified,
        brokenRow: lineNumber,
        code: 'seq_mismatch',
        reason: `Row ${String(lineNumber)} has seq ${String(parsed.seq)}, expected ${String(expectedSeq)} (row deleted or reordered).`,
      }
    }
    if (parsed.prevHash !== expectedPrevHash) {
      return {
        ok: false,
        rows: verified,
        brokenRow: lineNumber,
        code: 'prev_hash_mismatch',
        reason: `Row ${String(lineNumber)} prevHash does not match row ${String(lineNumber - 1)} (chain broken).`,
      }
    }
    const { hash, ...body } = parsed
    const expectedHash = computeRowHash(body)
    if (hash !== expectedHash) {
      return {
        ok: false,
        rows: verified,
        brokenRow: lineNumber,
        code: 'hash_mismatch',
        reason: `Row ${String(lineNumber)} hash does not match its canonical contents (row modified).`,
      }
    }
    expectedSeq += 1
    expectedPrevHash = hash
    verified += 1
  }

  return { ok: true, rows: verified }
}

/**
 * Read and verify a hash-chained JSONL audit log file on disk.
 * @param filePath - path to the audit JSONL file.
 * @returns verification result naming the first broken row when tampered or missing.
 */
export async function verifyAuditLog(filePath: string): Promise<AuditVerifyResult> {
  const start = await readChainStart(filePath)
  let content: string
  try {
    content = await readFile(filePath, 'utf8')
  } catch (error) {
    return {
      ok: false,
      rows: 0,
      brokenRow: 1,
      code: 'file_missing',
      reason: `Could not read audit log at ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  return verifyAuditLines(content, start)
}

/**
 * Path of the small file recording where a log file's chain starts, written when an earlier file was archived.
 * @param filePath - audit log file.
 * @returns the start file path.
 */
export function chainStartPath(filePath: string): string {
  return `${filePath}.start.json`
}

/**
 * Read where a log file's chain starts.
 * @param filePath - audit log file.
 * @returns the recorded start, or undefined for a file whose chain starts at row 1.
 */
export async function readChainStart(filePath: string): Promise<AuditChainStart | undefined> {
  let text: string
  try {
    text = await readFile(chainStartPath(filePath), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  const parsed = JSON.parse(text) as Partial<AuditChainStart>
  if (typeof parsed.seq !== 'number' || !Number.isInteger(parsed.seq) || parsed.seq < 1
    || typeof parsed.prevHash !== 'string' || !/^[0-9a-f]{64}$/u.test(parsed.prevHash)) {
    throw new Error(`Malformed chain start in ${chainStartPath(filePath)}`)
  }
  return { seq: parsed.seq, prevHash: parsed.prevHash }
}
