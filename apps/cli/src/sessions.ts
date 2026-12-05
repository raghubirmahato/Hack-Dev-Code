/** `hackdev sessions`: print, switch, and export the home's Session store. */
import { resolve } from 'node:path'
import {
  exportSessionsToJsonl,
  readSessionStore,
  sessionsRoot,
  sessionStoreFile,
  SessionStoreError,
  switchSessionStore,
} from '@hackdevcode/dsh-session-store-switch'
import type { SessionsInvocation } from './args.ts'

/**
 * Run one `hackdev sessions` command, reporting to stdout and failures to stderr.
 * @param invocation - the parsed command.
 * @returns the process exit code.
 */
export async function runSessions(invocation: SessionsInvocation): Promise<number> {
  try {
    if (invocation.action === 'export-jsonl') return await exportJsonl(invocation.target)
    if (invocation.store === undefined) {
      process.stdout.write(`${readSessionStore()} (${sessionStoreFile()})\n`)
      return 0
    }
    const report = await switchSessionStore(invocation.store)
    if (report.from === report.to) {
      process.stdout.write(`Sessions are already stored in ${report.to}.\n`)
      return 0
    }
    const lines = [`Sessions are now stored in ${report.to} (were ${report.from}).`]
    if (report.exported !== undefined) lines.push(`Exported ${report.exported} Session(s) to JSONL.`)
    if (report.backup !== undefined) lines.push(`The previous Sessions folder is kept at ${report.backup}.`)
    lines.push('Restart any Hack Dev Code window that was open; it still uses the old store.')
    process.stdout.write(`${lines.join('\n')}\n`)
    return 0
  } catch (error) {
    if (!(error instanceof SessionStoreError)) throw error
    process.stderr.write(`hackdev sessions: ${error.code}: ${error.message}\n`)
    return 1
  }
}

async function exportJsonl(target: string): Promise<number> {
  if (readSessionStore() !== 'sqlite') {
    process.stderr.write('hackdev sessions: this home keeps its Sessions in JSONL already; there is no SQLite store to export.\n')
    return 1
  }
  const destination = resolve(target)
  const report = await exportSessionsToJsonl({ root: sessionsRoot(), target: destination })
  for (const failure of report.failures) {
    const reason = failure.error instanceof Error ? failure.error.message : String(failure.error)
    process.stderr.write(`hackdev sessions: ${failure.sessionId} was not exported: ${reason}\n`)
  }
  process.stdout.write(`Exported ${report.copied} Session(s) to ${destination}.\n`)
  return report.failures.length === 0 ? 0 : 1
}
