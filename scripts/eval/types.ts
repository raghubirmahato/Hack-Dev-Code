/** Types shared by the eval harness: tasks, run modes, per-task results and the release scorecard. */

/** How the agent is asked to work on a task. */
export type EvalMode = 'single' | 'hackdev' | 'swarm'

/** Every run mode, in report order. */
export const EVAL_MODES: readonly EvalMode[] = ['single', 'hackdev', 'swarm']

/** One self-contained coding task with an outside check. */
export interface EvalTask {
  /** Stable kebab-case id, unique within its set. */
  id: string
  /** Workspace files written before the run, keyed by POSIX-relative path. */
  files: Record<string, string>
  /** The task text the agent receives. */
  prompt: string
  /** The command, run in the workspace after the agent stops, that decides pass or fail by its exit code. */
  check: readonly string[]
  /** Files the agent must leave byte-identical; changing one fails the task even when the check passes. */
  protectedFiles?: readonly string[]
}

/** Token counts the run reported, summed over the lead session's steps. */
export interface EvalUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** Steps that reported usage. */
  steps: number
  /** Steps whose provider reported no usage; their tokens are missing from the sums. */
  unreportedSteps: number
}

/** The outcome of one task in one mode. */
export interface EvalResult {
  task: string
  mode: EvalMode
  passed: boolean
  /** Why the task failed, or `passed`. */
  reason: string
  durationMs: number
  usage: EvalUsage
  /** Exit code of the agent process; `null` when it was killed by the time limit. */
  agentExit: number | null
}

/** Totals for one mode. */
export interface EvalModeSummary {
  mode: EvalMode
  passed: number
  total: number
  /** `passed / total`, rounded to three decimals. */
  passRate: number
  durationMs: number
  inputTokens: number
  outputTokens: number
}

/** The JSON a run writes: what ran, against which model, and every result. */
export interface EvalScorecard {
  version: 1
  label: string
  set: string
  startedAt: string
  /** Commit of the checkout the run used, when known. */
  commit?: string
  /** `--patch` overlays that chose the model and provider. */
  patches: readonly string[]
  summary: EvalModeSummary[]
  results: EvalResult[]
}
