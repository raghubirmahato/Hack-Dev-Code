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

/** What the lead session's tools did during one task. */
export interface EvalTools {
  calls: number
  /** Calls whose result was an error. */
  failed: number
  /** Calls with the same tool and the same input as an earlier one. */
  repeated: number
  /** Calls per tool. */
  byName: Record<string, number>
}

/** Token counts used by spawned member/subagent sessions during `hackdev` or `swarm` runs. */
export interface EvalMemberUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** Distinct member/subagent sessions recorded in the run's usage ledger. */
  sessions: number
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
  /** Tool calls of the lead session; omitted when the task never started. */
  tools?: EvalTools
  /** Member/subagent tokens recorded for multi-agent (`hackdev` / `swarm`) runs; omitted when none ran. */
  memberUsage?: EvalMemberUsage
  /** USD cost recorded by `llm-usage-ledger` for this task, rounded to 6 decimals; omitted when unpriced. */
  costUsd?: number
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
  /** Summed member/subagent input tokens across tasks in this mode; omitted when no member tokens were recorded. */
  memberInputTokens?: number
  /** Summed member/subagent output tokens across tasks in this mode; omitted when no member tokens were recorded. */
  memberOutputTokens?: number
  /** Summed USD cost of priced tasks in this mode, rounded to 6 decimals; omitted when all tasks are unpriced. */
  costUsd?: number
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
