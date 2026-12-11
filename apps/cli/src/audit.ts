/**
 * `hackdev audit verify [--file <path>]`: verify the hash-chained JSONL audit log and report the first broken row.
 * @module @hackdevcode/dsh/audit
 */

import { resolve } from 'node:path'
import { defaultAuditLogPath, verifyAuditLog } from '@hackdevcode/dsh-audit-log'
import type { AuditInvocation } from './args.ts'

/**
 * Run `hackdev audit verify`, printing the result to stdout/stderr.
 * @param invocation - parsed audit command invocation.
 * @returns `0` when the audit log is intact, `1` when missing or broken.
 */
export async function runAudit(invocation: AuditInvocation): Promise<number> {
  const target = invocation.file !== undefined ? resolve(invocation.file) : defaultAuditLogPath()
  const result = await verifyAuditLog(target)
  if (result.ok) {
    process.stdout.write(`Audit log OK: ${String(result.rows)} row(s) verified (${target}).\n`)
    return 0
  }
  const row = result.brokenRow ?? 1
  const code = result.code ?? 'invalid_row'
  const reason = result.reason ?? 'Audit log verification failed.'
  process.stderr.write(`Audit log BROKEN at row ${String(row)} (${code}): ${reason} (${target})\n`)
  return 1
}
