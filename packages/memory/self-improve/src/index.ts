/**
 * Sandboxed worktree self-improvement service enforcing path limits, eval gating,
 * staged data evaluation, durable journaled live commits, and review branches for
 * code/prompt/AGENTS.md changes.
 * @module @hackdevcode/dsh-self-improve
 */

import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import { SelfImproveError } from './errors.ts'
import { fileJournalDir, recoverPendingFileTransactions, withFileJournalLock } from './journal.ts'
import {
  assertAllowedPath,
  classifyPath,
  classifyProposalKind,
  findProtectedPathRule,
  normalizeProposalPath,
  PROTECTED_PATH_RULES,
} from './policy.ts'
import {
  evaluateDataMutation,
  isEvalRegression,
  sanitizeBranchSegment,
  SelfImproveRunner,
} from './runner.ts'
import type {
  ChangeCategory,
  DataMutationEvalResult,
  EvalRunner,
  EvaluateDataMutationOptions,
  SelfImproveConfig,
  SelfImproveProposal,
  SelfImproveResult,
  SelfImproveRunnerOptions,
} from './types.ts'

export {
  assertAllowedPath,
  classifyPath,
  classifyProposalKind,
  evaluateDataMutation,
  findProtectedPathRule,
  isEvalRegression,
  normalizeProposalPath,
  PROTECTED_PATH_RULES,
  sanitizeBranchSegment,
  SelfImproveError,
  SelfImproveRunner,
}
export type * from './errors.ts'
export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    selfImprove: SelfImproveService
  }
}

/**
 * Cordis Host service exposing the sandboxed self-improvement runner (`ctx.selfImprove`).
 */
export class SelfImproveService extends Service {
  /** Plugin configuration schema. */
  static Config: s<SelfImproveConfig> = s.object({
    repoRoot: s.string().description('Repository or target directory root; defaults to the current working directory.'),
    branchPrefix: s.string().description('Git branch prefix for review-only proposals; defaults to self-improve/.'),
    worktreeBaseDir: s.string().description('Parent directory for temporary isolated worktrees; defaults to the OS temp directory.'),
  })

  /** Underlying worktree runner owned by this service. */
  readonly runner: SelfImproveRunner

  /**
   * @param ctx - Host Cordis context.
   * @param config - optional repository root, branch prefix, and worktree base directory overrides.
   */
  constructor(ctx: Context, config: SelfImproveConfig = {}) {
    super(ctx, 'selfImprove')
    const options: SelfImproveRunnerOptions = {
      ...(config.repoRoot === undefined ? {} : { repoRoot: config.repoRoot }),
      ...(config.branchPrefix === undefined ? {} : { branchPrefix: config.branchPrefix }),
      ...(config.worktreeBaseDir === undefined ? {} : { worktreeBaseDir: config.worktreeBaseDir }),
    }
    this.runner = new SelfImproveRunner(options)
  }

  /**
   * Recover uncommitted journaled live file edits left by a crash before the service
   * becomes available. Fails startup loudly when a journal or backup cannot be verified.
   */
  protected async [Service.init](): Promise<void> {
    await withFileJournalLock(fileJournalDir(this.runner.repoRoot), () =>
      recoverPendingFileTransactions(fileJournalDir(this.runner.repoRoot), this.runner.repoRoot))
  }

  /**
   * Validate a candidate edit path against the self-improvement sandbox policy.
   * @param relativePath - repository-relative path to verify.
   * @returns canonical POSIX relative path when allowed.
   */
  assertAllowedPath(relativePath: string): string {
    return assertAllowedPath(relativePath)
  }

  /**
   * Classify a proposal's touched paths into `'data'` or `'review-only'`.
   * @param paths - repository-relative paths touched by the proposal.
   * @returns `'data'` if every path is a recognized data artifact; `'review-only'` otherwise.
   */
  classifyProposalKind(paths: readonly string[]): ChangeCategory {
    return classifyProposalKind(paths)
  }

  /**
   * Run a self-improvement proposal inside an isolated worktree under sandbox and eval limits.
   * Data file edits are evaluated on the isolated copy and committed live through a checksummed
   * crash-recovery journal. A `dataMutation` is staged and evaluated in isolation, then committed
   * live only after evals pass with zero regressions.
   * @param proposal - candidate file edits or transactional data mutation.
   * @param evalRunner - injectable evaluation callback executed against the isolated worktree.
   * @returns terminal outcome (`review-branch-created`, `applied`, or `rolled-back`).
   */
  run<T = unknown>(
    proposal: SelfImproveProposal<T>,
    evalRunner: EvalRunner,
  ): Promise<SelfImproveResult> {
    return this.runner.run(proposal, evalRunner)
  }

  /**
   * Evaluate a standalone data-store mutation (such as website playbooks) on an isolated
   * staged copy. Live state is untouched during staging and evaluation and changes only when
   * `commit` runs after passing evals with zero regressions and optional verification.
   * Regression or throw discards the staged candidate without modifying live state.
   * @param options - proposal metadata, staged stage/apply/commit/discard hooks, and evaluation callback.
   * @returns `{ status: 'applied', ... }` after live commit or `{ status: 'rolled-back', ... }` when the staged candidate was discarded.
   */
  evaluateDataMutation<T>(options: EvaluateDataMutationOptions<T>): Promise<DataMutationEvalResult> {
    return evaluateDataMutation(options)
  }
}

export default SelfImproveService
