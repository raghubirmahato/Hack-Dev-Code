/** Runs a goal's completion check outside the agent: the command's exit code, not the agent's report, decides. */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'

/** The tail of the check's output kept for the agent and the log. */
const OUTPUT_TAIL_CHARS = 4_000
/** Wait for the output pipes to close after the check ended: a background process it started can hold them open. */
const PIPE_GRACE_MS = 2_000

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

/** End the check's shell and every process below it; killing only the shell would leave a test runner behind. */
function stopTree(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    // The tree is found through the shell, so it must still be alive here.
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => { child.kill() })
    return
  }
  try {
    // The shell was started as the leader of its own process group.
    process.kill(-child.pid, 'SIGKILL')
  } catch (error) {
    // ESRCH: the whole group has already ended.
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL')
  }
}

/**
 * Run the check command in the workspace through the platform shell. The result comes at most about two seconds after
 * the command ends or is stopped. A background process left by a check that ended by itself is not killed, but its
 * output pipe is closed.
 * @param command - the command to run.
 * @param cwd - the workspace folder.
 * @param timeoutMs - time limit, after which the command and its child processes are killed and the check fails.
 * @param signal - cancellation from the tool call, which kills the same processes and rejects with its reason.
 * @returns its exit code and output tail.
 */
export async function runCompletionCheck(
  command: string, cwd: string, timeoutMs: number, signal?: AbortSignal,
): Promise<CompletionCheckResult> {
  signal?.throwIfAborted()
  const { promise, resolve, reject } = Promise.withResolvers<CompletionCheckResult>()
  let output = ''
  let timedOut = false
  let exited = false
  let grace: ReturnType<typeof setTimeout> | undefined
  const child = spawn(command, {
    cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group lets stopTree reach every descendant; Windows finds them through the shell instead.
    detached: process.platform !== 'win32',
  })
  const append = (chunk: Buffer): void => {
    output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL_CHARS)
  }
  child.stdout.on('data', append)
  child.stderr.on('data', append)
  // Later calls change nothing: the promise is settled and the pipes are closed.
  const release = (): void => {
    clearTimeout(timer)
    clearTimeout(grace)
    signal?.removeEventListener('abort', onAbort)
    child.stdout.destroy()
    child.stderr.destroy()
  }
  const settle = (exitCode: number | null): void => {
    release()
    resolve({ exitCode: timedOut ? null : exitCode, timedOut, output })
  }
  const settleAfterGrace = (exitCode: number | null): void => {
    clearTimeout(grace)
    grace = setTimeout(() => { settle(exitCode) }, PIPE_GRACE_MS)
  }
  function onAbort(): void {
    if (!exited) stopTree(child)
    release()
    reject(signal?.reason)
  }
  const timer = setTimeout(() => {
    timedOut = true
    stopTree(child)
    settleAfterGrace(null)
  }, timeoutMs)
  signal?.addEventListener('abort', onAbort, { once: true })
  child.on('error', (error) => {
    release()
    reject(error)
  })
  child.on('exit', (code) => {
    exited = true
    clearTimeout(timer)
    if (!timedOut) settleAfterGrace(code)
  })
  child.on('close', settle)
  return promise
}
