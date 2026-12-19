/** Runs a goal's completion check outside the agent: the command's exit code, not the agent's report, decides. */

import { spawn } from 'node:child_process'

/** The tail of the check's output kept for the agent and the log. */
const OUTPUT_TAIL_CHARS = 4_000

/** Result of one completion check run. */
export interface CompletionCheckResult {
  /** Exit code, or null when the process was stopped by a signal or the time limit. */
  readonly exitCode: number | null
  /** Whether the time limit stopped it. */
  readonly timedOut: boolean
  /** The last part of its combined output. */
  readonly output: string
}

/** Commands that start with something that succeeds whatever the state of the work. */
const TRIVIAL_START = new RegExp(
  '^(?:true|:|exit(?:\\s+0)?|echo\\b|rem\\b|cd\\b|ls\\b|dir\\b|pwd\\b|cls\\b|clear\\b'
  + '|cmd\\s+/c\\s+exit|powershell[^|]*-command\\s+["\']?exit)',
  'u',
)

/**
 * Commands that prove nothing: they succeed whatever the state of the work, so an agent could pass any goal with them.
 * @param command - the check command.
 * @returns whether the command is refused as a check.
 */
export function isTrivialCheck(command: string): boolean {
  const text = command.trim().toLowerCase()
  if (!/[a-z0-9]/u.test(text)) return true
  return TRIVIAL_START.test(text)
    || /(?:\|\|\s*(?:true|exit\s+0|:)\s*$|;\s*(?:true|exit\s+0)\s*$)/u.test(text)
}

/**
 * Run the check command in the workspace through the platform shell.
 * @param command - the command to run.
 * @param cwd - the workspace folder.
 * @param timeoutMs - time limit, after which the process is killed and the check fails.
 * @param signal - cancellation from the tool call.
 * @returns its exit code and output tail.
 */
export function runCompletionCheck(command: string, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<CompletionCheckResult> {
  return new Promise((resolve, reject) => {
    let output = ''
    let timedOut = false
    const child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...signal === undefined ? {} : { signal } })
    const append = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL_CHARS)
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ exitCode: code, timedOut, output })
    })
  })
}
