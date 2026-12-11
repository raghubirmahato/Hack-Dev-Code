/**
 * Sandboxed worktree self-improvement service enforcing path limits, eval gating,
 * automatic rollback for data changes, and review branches for code/prompt/AGENTS.md changes.
 * @module @hackdevcode/dsh-self-improve
 */

import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import { SelfImproveError } from './errors.ts'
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
   * @param proposal - candidate file edits and/or transactional data mutation.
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
   * Evaluate a standalone transactional data-store mutation (such as website playbooks)
   * with automatic snapshot rollback on failure or regression.
   * @param options - proposal metadata, snapshot/apply/restore hooks, and evaluation callback.
   * @returns `{ status: 'applied', ... }` or `{ status: 'rolled-back', ... }`.
   */
  evaluateDataMutation<T>(options: EvaluateDataMutationOptions<T>): Promise<DataMutationEvalResult> {
    return evaluateDataMutation(options)
  }
}

export default SelfImproveService
