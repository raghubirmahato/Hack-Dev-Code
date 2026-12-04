/**
 * Run one eval task through the shipped headless CLI and judge it outside the agent.
 *
 * Each run gets a fresh workspace and a fresh Hack Dev Code home, so runs never share sessions, memory or settings.
 * The fixture must fail its check before the run, or the task is reported as broken instead of passing for free.
 */

import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { EvalMode, EvalResult, EvalTask, EvalUsage } from './types.ts'

/** Where and how to start the agent. */
export interface RunOptions {
  /** Command that starts the CLI, such as `[process.execPath, 'apps/cli/lib/bin.js']`. */
  cli: readonly string[]
  /** `--patch` overlays passed to the CLI, which choose the model and provider. */
  patches: readonly string[]
  /** Folder that holds each run's workspace and home; each run removes its own. */
  scratch: string
  /** Per-task limit for the agent process. */
  timeoutMs: number
  /** Extra environment for the agent, such as provider API keys. */
  env?: Record<string, string>
  /** Keep the workspace of a failed run for inspection. */
  keepFailed?: boolean
}

const MODE_PREFIX: Record<EvalMode, string> = {
  single: '',
  hackdev: 'Complete the following task with the hackdev tool (the mission pipeline). Task:\n\n',
  swarm: 'Complete the following task with the hackdev_swarm tool. Task:\n\n',
}

/**
 * The prompt one mode sends for a task.
 * @param task - the task.
 * @param mode - single agent, mission pipeline or swarm.
 * @returns the task text, prefixed with the orchestration request for the multi-agent modes.
 */
export function modePrompt(task: EvalTask, mode: EvalMode): string {
  return `${MODE_PREFIX[mode]}${task.prompt}`
}

/**
 * Sum the token usage of the `step_end` events in a headless `--json` stream.
 * @param ndjson - the CLI's stdout.
 * @returns the totals; malformed lines are skipped.
 */
export function sumUsage(ndjson: string): EvalUsage {
  const usage: EvalUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, steps: 0, unreportedSteps: 0 }
  for (const line of ndjson.split('\n')) {
    if (!line.startsWith('{')) continue
    let event: { type?: unknown; phase?: unknown; usage?: { inputTokens?: unknown; outputTokens?: unknown; cacheReadTokens?: unknown } }
    try {
      event = JSON.parse(line) as typeof event
    } catch {
      // A line that is not JSON is diagnostic noise on stdout, not an event.
      continue
    }
    if (event.type !== 'status' || event.phase !== 'step_end') continue
    const reported = event.usage
    if (reported === undefined || typeof reported.inputTokens !== 'number' || typeof reported.outputTokens !== 'number') {
      usage.unreportedSteps++
      continue
    }
    usage.steps++
    usage.inputTokens += reported.inputTokens
    usage.outputTokens += reported.outputTokens
    if (typeof reported.cacheReadTokens === 'number') usage.cacheReadTokens += reported.cacheReadTokens
  }
  return usage
}

/**
 * The error message of the run's `final` event, when the turn ended with one.
 * @param ndjson - the CLI's stdout.
 * @returns the message, or undefined.
 */
export function finalError(ndjson: string): string | undefined {
  for (const line of ndjson.split('\n').reverse()) {
    if (!line.startsWith('{"type":"final"')) continue
    try {
      const event = JSON.parse(line) as { reason?: { error?: { message?: unknown; code?: unknown } } | null }
      const message = event.reason?.error?.message
      if (typeof message !== 'string') return undefined
      return typeof event.reason?.error?.code === 'string' ? `${event.reason.error.code}: ${message}` : message
    } catch {
      // A final line cut off by a killed process carries no readable error.
      return undefined
    }
  }
  return undefined
}

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, ...path.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

function runCheck(task: EvalTask, cwd: string): { ok: boolean; output: string } {
  const [command, ...args] = task.check
  if (command === undefined) throw new Error(`eval task ${task.id} has an empty check command`)
  const result = spawnSync(command === 'node' ? process.execPath : command, args, { cwd, encoding: 'utf8', timeout: 60_000 })
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}`.trim().slice(-500) }
}

/** What the agent process left behind. */
export interface AgentRun {
  /** Exit code; `null` when the time limit killed it. */
  exit: number | null
  /** The `--json` event stream. */
  stdout: string
  /** The last 4000 characters of diagnostics. */
  stderr: string
}

/**
 * Start the headless CLI on one prompt and wait for it to stop.
 * @param prompt - the task text.
 * @param cwd - workspace the agent works in.
 * @param home - a fresh Hack Dev Code home for this run.
 * @param options - CLI, model overlays and limits.
 * @returns the exit code and output.
 */
export function runAgent(prompt: string, cwd: string, home: string, options: RunOptions): Promise<AgentRun> {
  const [command, ...cliArgs] = options.cli
  if (command === undefined) throw new Error('eval: the CLI command is empty')
  const args = [...cliArgs, '--profile', 'headless', ...options.patches.flatMap(patch => ['--patch', patch]), '--json', prompt]
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...options.env, HACKDEVCODE_HOME: home, DSH_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000) })
    const timer = setTimeout(() => { child.kill() }, options.timeoutMs)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ exit: signal === null ? code : null, stdout, stderr })
    })
  })
}

/**
 * Run one task in one mode and judge it.
 * @param task - the task.
 * @param mode - single agent, mission pipeline or swarm.
 * @param options - CLI, model overlays, scratch folder and limits.
 * @returns the judged result.
 */
export async function runTask(task: EvalTask, mode: EvalMode, options: RunOptions): Promise<EvalResult> {
  await mkdir(options.scratch, { recursive: true })
  const root = await mkdtemp(join(options.scratch, `${task.id}-${mode}-`))
  const workspace = join(root, 'workspace')
  const home = join(root, 'home')
  await mkdir(workspace)
  await mkdir(home)
  let keep = false
  try {
    await writeFiles(workspace, task.files)
    const before = runCheck(task, workspace)
    if (before.ok) {
      return { task: task.id, mode, passed: false, reason: 'broken fixture: the check passes before the agent runs', durationMs: 0, usage: sumUsage(''), agentExit: null }
    }
    const started = Date.now()
    const agent = await runAgent(modePrompt(task, mode), workspace, home, options)
    const durationMs = Date.now() - started
    const usage = sumUsage(agent.stdout)
    const result = (passed: boolean, reason: string): EvalResult => ({
      task: task.id, mode, passed, reason, durationMs, usage, agentExit: agent.exit,
    })
    for (const path of task.protectedFiles ?? []) {
      const now = await readFile(join(workspace, ...path.split('/')), 'utf8').catch(() => undefined)
      if (now !== task.files[path]) {
        keep = options.keepFailed === true
        return result(false, `changed the protected file ${path}`)
      }
    }
    const after = runCheck(task, workspace)
    if (after.ok) return result(true, 'passed')
    keep = options.keepFailed === true
    if (agent.exit === null) return result(false, `the agent hit the time limit; the check says: ${after.output}`)
    if (agent.exit === 0) return result(false, `the check still fails: ${after.output}`)
    // A failed run's own error explains more than the untouched check does.
    const error = finalError(agent.stdout) ?? (agent.stderr.trim().slice(-300) || 'no diagnostics')
    return result(false, `the agent exited with ${agent.exit}: ${error}`)
  } finally {
    if (!keep) await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
