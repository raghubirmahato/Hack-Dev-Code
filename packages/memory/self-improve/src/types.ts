/**
 * Public type contracts for `@hackdevcode/dsh-self-improve`.
 * @module @hackdevcode/dsh-self-improve/types
 */

/** Category governing whether a proposal may auto-apply after evals or must become a review branch. */
export type ChangeCategory = 'data' | 'review-only'

/** Security boundary domain for a protected-path denial rule. */
export type ProtectedPathCategory =
  | 'eval'
  | 'sandbox'
  | 'permission'
  | 'credential'
  | 'audit'
  | 'traversal'

/** Single protected-path rule evaluated against normalized POSIX relative paths. */
export interface ProtectedPathRule {
  /** Stable identifier for diagnostics and test assertions. */
  readonly id: string
  /** High-level security domain protected by this rule. */
  readonly category: ProtectedPathCategory
  /** Human-readable explanation of why matching paths are denied. */
  readonly description: string
  /** Returns true when the normalized POSIX relative path matches this protected boundary. */
  readonly matches: (normalizedPosixPath: string) => boolean
}

/** Single file creation, overwrite, or deletion within a self-improvement proposal. */
export interface FileEdit {
  /** Repository-relative path to create, update, or delete. */
  readonly path: string
  /** UTF-8 file contents to write; ignored when `delete` is true. */
  readonly content?: string
  /** When true, deletes the file instead of writing `content`. */
  readonly delete?: boolean
}

/** Transactional snapshot/apply/restore hooks for in-process data stores (e.g. SQLite or JSON playbooks). */
export interface DataMutation<T = unknown> {
  /** Capture a restorable snapshot of the current data state before candidate mutation. */
  readonly snapshot: () => Promise<T>
  /** Apply the candidate mutation to the data store. */
  readonly apply: () => Promise<void>
  /** Restore a previously captured snapshot on eval regression or apply failure. */
  readonly restore: (snapshot: T) => Promise<void>
}

/** Metadata passed to an `EvalRunner` describing the candidate proposal under evaluation. */
export interface EvalContext {
  /** Unique proposal identifier. */
  readonly proposalId: string
  /** Human-readable proposal title. */
  readonly title: string
  /** Effective change category enforced by the runner. */
  readonly category: ChangeCategory
  /** Normalized repository-relative paths touched by file edits. */
  readonly paths: readonly string[]
}

/** Outcome returned by an evaluation runner for a candidate proposal. */
export interface EvalOutcome {
  /** Whether the evaluation suite passed overall. */
  readonly passed: boolean
  /** Baseline benchmark score before the candidate change. */
  readonly baselineScore: number
  /** Candidate benchmark score after applying the proposed change. */
  readonly candidateScore: number
  /** Regression identifiers or summaries; any non-empty list triggers automatic rollback. */
  readonly regressions: readonly string[]
  /** Optional human-readable details from the evaluation suite. */
  readonly details?: string
}

/** Injectable evaluation callback invoked against an isolated worktree directory. */
export type EvalRunner = (worktreeDir: string, context: EvalContext) => Promise<EvalOutcome>

/** Input proposal submitted to `SelfImproveRunner.run`. */
export interface SelfImproveProposal<T = unknown> {
  /** Unique identifier used for logging and review branch naming (`self-improve/<id>`). */
  readonly id: string
  /** Short human-readable summary of the proposed change. */
  readonly title: string
  /** Optional caller-requested category; code, prompt, and `AGENTS.md` edits cannot be downgraded to `data`. */
  readonly category?: ChangeCategory
  /** File edits to apply inside the isolated worktree. */
  readonly edits: readonly FileEdit[]
  /** Optional transactional mutation for an in-process data store (allowed only for `data` proposals). */
  readonly dataMutation?: DataMutation<T>
}

/** Result returned when a `review-only` proposal is committed to a dedicated review branch. */
export interface SelfImproveReviewBranchResult {
  /** Outcome discriminator indicating a review branch was created without touching the active branch. */
  readonly status: 'review-branch-created'
  /** Full git branch name created for human review (e.g. `self-improve/fix-1`). */
  readonly branch: string
  /** Effective category enforced for the proposal. */
  readonly category: 'review-only'
  /** Evaluation outcome recorded from the isolated worktree. */
  readonly evalOutcome: EvalOutcome
  /** Always false: review-only changes are never auto-applied to the active tree. */
  readonly applied: false
  /** Normalized repository-relative paths included on the review branch. */
  readonly paths: readonly string[]
}

/** Result returned when a `data` proposal fails evaluation or regresses and is automatically rolled back. */
export interface SelfImproveRolledBackResult {
  /** Outcome discriminator indicating the candidate was discarded and prior state preserved. */
  readonly status: 'rolled-back'
  /** Effective category enforced for the proposal. */
  readonly category: 'data'
  /** Evaluation outcome that triggered rollback. */
  readonly evalOutcome: EvalOutcome
  /** Always false: rolled-back changes are not active. */
  readonly applied: false
  /** Actionable explanation of why rollback occurred. */
  readonly reason: string
  /** Normalized repository-relative paths from the rejected proposal. */
  readonly paths: readonly string[]
}

/** Result returned when a `data` proposal passes evaluation with zero regressions and applies cleanly. */
export interface SelfImproveAppliedResult {
  /** Outcome discriminator indicating the candidate passed evals and was applied. */
  readonly status: 'applied'
  /** Effective category enforced for the proposal. */
  readonly category: 'data'
  /** Passing evaluation outcome. */
  readonly evalOutcome: EvalOutcome
  /** Always true: the data change is active. */
  readonly applied: true
  /** Normalized repository-relative paths applied to the target root. */
  readonly paths: readonly string[]
}

/** Discriminated union of all terminal outcomes from `SelfImproveRunner.run`. */
export type SelfImproveResult =
  | SelfImproveReviewBranchResult
  | SelfImproveRolledBackResult
  | SelfImproveAppliedResult

/** Options for the standalone `evaluateDataMutation` helper. */
export interface EvaluateDataMutationOptions<T> {
  /** Identifier of the data mutation proposal. */
  readonly id: string
  /** Human-readable description of the data update. */
  readonly title: string
  /** Snapshot, apply, and restore callbacks for the target data store. */
  readonly mutation: DataMutation<T>
  /** Evaluation callback executed against the mutated candidate state. */
  readonly evaluate: (context: EvalContext) => Promise<EvalOutcome>
  /** Optional post-apply verification callback; throwing restores the snapshot. */
  readonly verify?: () => Promise<void>
}

/** Discriminated union of outcomes returned by `evaluateDataMutation`. */
export type DataMutationEvalResult =
  | {
    /** Outcome discriminator indicating the mutation passed evals and stayed applied. */
    readonly status: 'applied'
    /** Always true when applied. */
    readonly applied: true
    /** Passing evaluation outcome. */
    readonly evalOutcome: EvalOutcome
  }
  | {
    /** Outcome discriminator indicating the mutation regressed and was restored to its snapshot. */
    readonly status: 'rolled-back'
    /** Always false when rolled back. */
    readonly applied: false
    /** Failing or regressing evaluation outcome. */
    readonly evalOutcome: EvalOutcome
    /** Actionable explanation of why rollback occurred. */
    readonly reason: string
  }

/** Configuration options for `SelfImproveRunner`. */
export interface SelfImproveRunnerOptions {
  /** Repository or target directory root; defaults to `process.cwd()`. */
  readonly repoRoot?: string
  /** Prefix for review branches; defaults to `self-improve/`. */
  readonly branchPrefix?: string
  /** Parent directory for temporary worktrees; defaults to `os.tmpdir()`. */
  readonly worktreeBaseDir?: string
  /** Git author name used when committing review branches. */
  readonly gitAuthorName?: string
  /** Git author email used when committing review branches. */
  readonly gitAuthorEmail?: string
  /** Optional post-apply verification hook for data edits; throwing triggers full rollback. */
  readonly postApplyVerify?: (repoRoot: string, paths: readonly string[]) => Promise<void>
}

/** Configuration schema interface for `SelfImproveService`. */
export interface SelfImproveConfig {
  /** Repository or target directory root; defaults to `process.cwd()`. */
  readonly repoRoot?: string
  /** Prefix for review branches; defaults to `self-improve/`. */
  readonly branchPrefix?: string
  /** Parent directory for temporary worktrees; defaults to `os.tmpdir()`. */
  readonly worktreeBaseDir?: string
}

/** Result of evaluating whether an `EvalOutcome` represents a failure or regression. */
export interface RegressionCheck {
  /** True when the candidate failed evals, reported regressions, or scored below baseline. */
  readonly regressed: boolean
  /** Human-readable reason when `regressed` is true. */
  readonly reason?: string
}
