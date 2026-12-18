/**
 * Isolated git worktree runner, evaluation gate, staged data-mutation evaluator,
 * and durable journaled live commit for self-improvement proposals.
 * @module @hackdevcode/dsh-self-improve/runner
 */

import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { HarnessError } from '@hackdevcode/dsh-error'
import { SelfImproveError } from './errors.ts'
import {
  applyFileEdits,
  applyFileTransaction,
  beginFileTransaction,
  fileJournalDir,
  finalizeFileTransaction,
  recoverPendingFileTransactions,
  rollbackFileTransaction,
  withFileJournalLock,
} from './journal.ts'
import { assertAllowedPath, classifyProposalKind } from './policy.ts'
import type {
  ChangeCategory,
  DataMutation,
  DataMutationEvalResult,
  EvalContext,
  EvalOutcome,
  EvalRunner,
  EvaluateDataMutationOptions,
  FileEdit,
  RegressionCheck,
  SelfImproveProposal,
  SelfImproveResult,
  SelfImproveRunnerOptions,
} from './types.ts'

const execFileAsync = promisify(execFile)

const DEFAULT_BRANCH_PREFIX = 'self-improve/'
const DEFAULT_GIT_AUTHOR_NAME = 'Hack Dev Code Self-Improve'
const DEFAULT_GIT_AUTHOR_EMAIL = 'self-improve@hackdevcode.local'

interface ValidatedEdit {
  readonly normalizedPath: string
  readonly content?: string
  readonly delete: boolean
}

interface StagedCandidate<T> {
  readonly value: T
  discarded: boolean
}

/**
 * Determine whether an evaluation outcome represents a failure or regression that must
 * discard a staged data candidate and prevent live commit.
 * @param outcome - evaluation result returned by an `EvalRunner` or `evaluate` callback.
 * @returns regression status and an actionable reason when `regressed` is true.
 */
export function isEvalRegression(outcome: EvalOutcome): RegressionCheck {
  if (!outcome.passed) {
    return {
      regressed: true,
      reason: outcome.details !== undefined && outcome.details.length > 0
        ? outcome.details
        : 'Evaluation suite did not pass.',
    }
  }
  if (outcome.regressions.length > 0) {
    return {
      regressed: true,
      reason: `Evaluation regressions detected: ${outcome.regressions.join(', ')}`,
    }
  }
  if (!Number.isFinite(outcome.baselineScore) || !Number.isFinite(outcome.candidateScore)) {
    return {
      regressed: true,
      reason: 'Evaluation produced a non-finite score.',
    }
  }
  if (outcome.candidateScore < outcome.baselineScore) {
    return {
      regressed: true,
      reason: `Candidate score (${outcome.candidateScore}) regressed below baseline (${outcome.baselineScore}).`,
    }
  }
  return { regressed: false }
}

/**
 * Sanitize a proposal identifier into a safe git branch segment.
 * @param id - raw proposal identifier.
 * @returns git-safe branch segment.
 */
export function sanitizeBranchSegment(id: string): string {
  const cleaned = id
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/gu, '-')
    .replace(/\.{2,}/gu, '-')
    .replace(/-{2,}/gu, '-')
    .replace(/^[.-]+|[.-]+$/gu, '')
    .replace(/(?:\.lock)+$/iu, '')
    .replace(/^[.-]+|[.-]+$/gu, '')
  if (cleaned.length === 0) {
    throw new SelfImproveError(
      `Self-improvement proposal id "${id}" cannot be sanitized into a valid git branch name.`,
      'SELF_IMPROVE_INVALID_PROPOSAL',
    )
  }
  return cleaned
}

async function runGit(cwd: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync('git', [...args], {
      cwd,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    })
    return {
      stdout: result.stdout,
      stderr: result.stderr,
    }
  } catch (error) {
    const stderr = (error as { readonly stderr?: unknown }).stderr
    const detail = typeof stderr === 'string' && stderr.trim().length > 0 ? `: ${stderr.trim()}` : ''
    throw new SelfImproveError(
      `Git command failed (git ${args.join(' ')})${detail}`,
      'SELF_IMPROVE_GIT_ERROR',
      { cause: error },
    )
  }
}

async function isGitRepository(dir: string): Promise<boolean> {
  try {
    const result = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: dir,
      windowsHide: true,
    })
    return result.stdout.trim() === 'true'
  } catch {
    return false
  }
}

function validateProposal<T>(proposal: SelfImproveProposal<T>): {
  validatedEdits: readonly ValidatedEdit[]
  normalizedPaths: readonly string[]
  effectiveCategory: ChangeCategory
} {
  if (typeof proposal.id !== 'string' || proposal.id.trim().length === 0) {
    throw new SelfImproveError(
      'Self-improvement proposal requires a non-empty id.',
      'SELF_IMPROVE_INVALID_PROPOSAL',
    )
  }
  if (typeof proposal.title !== 'string' || proposal.title.trim().length === 0) {
    throw new SelfImproveError(
      'Self-improvement proposal requires a non-empty title.',
      'SELF_IMPROVE_INVALID_PROPOSAL',
    )
  }
  if (proposal.edits.length === 0 && proposal.dataMutation === undefined) {
    throw new SelfImproveError(
      `Self-improvement proposal "${proposal.id}" must include at least one file edit or a dataMutation.`,
      'SELF_IMPROVE_INVALID_PROPOSAL',
    )
  }

  // Sandbox guard FIRST: validate EVERY path before touching disk or git.
  const validatedEdits: ValidatedEdit[] = []
  const normalizedPaths: string[] = []
  for (const edit of proposal.edits) {
    const normalizedPath = assertAllowedPath(edit.path)
    const isDelete = edit.delete === true
    if (!isDelete && edit.content === undefined) {
      throw new SelfImproveError(
        `File edit for "${normalizedPath}" must provide content unless delete is true.`,
        'SELF_IMPROVE_INVALID_PROPOSAL',
        { path: normalizedPath },
      )
    }
    validatedEdits.push({
      normalizedPath,
      delete: isDelete,
      ...(edit.content === undefined ? {} : { content: edit.content }),
    })
    normalizedPaths.push(normalizedPath)
  }

  if (proposal.dataMutation !== undefined && validatedEdits.length > 0) {
    throw new SelfImproveError(
      `Proposal "${proposal.id}" cannot combine file edits and a dataMutation; submit separate proposals so each live commit has a single atomic target.`,
      'SELF_IMPROVE_INVALID_PROPOSAL',
    )
  }

  // Fail-safe category: code, prompt, or AGENTS.md edits can NEVER be downgraded to 'data'.
  const inferred = classifyProposalKind(normalizedPaths)
  const effectiveCategory: ChangeCategory =
    inferred === 'review-only' || proposal.category === 'review-only'
      ? 'review-only'
      : 'data'

  if (effectiveCategory === 'review-only' && proposal.dataMutation !== undefined) {
    throw new SelfImproveError(
      `Review-only proposal "${proposal.id}" cannot execute a live dataMutation.`,
      'SELF_IMPROVE_INVALID_PROPOSAL',
    )
  }

  return { validatedEdits, normalizedPaths, effectiveCategory }
}

async function stageCandidate<T>(
  mutation: DataMutation<T>,
  proposalId: string,
): Promise<StagedCandidate<T>> {
  try {
    const value = await mutation.stage()
    return { value, discarded: false }
  } catch (stageError) {
    if (stageError instanceof HarnessError) throw stageError
    throw new SelfImproveError(
      `Failed to stage isolated candidate data for proposal "${proposalId}".`,
      'SELF_IMPROVE_STAGE_FAILED',
      { cause: stageError },
    )
  }
}

async function discardCandidate<T>(
  mutation: DataMutation<T>,
  staged: StagedCandidate<T>,
): Promise<void> {
  if (staged.discarded) return
  staged.discarded = true
  if (mutation.discard === undefined) return
  try {
    await mutation.discard(staged.value)
  } catch (_discardFailed) {
    // Staged resources are isolated from live state; cleanup failure cannot invalidate live data.
  }
}

async function applyCandidate<T>(
  mutation: DataMutation<T>,
  staged: StagedCandidate<T>,
  proposalId: string,
): Promise<void> {
  try {
    await mutation.apply(staged.value)
  } catch (applyError) {
    await discardCandidate(mutation, staged)
    if (applyError instanceof HarnessError) throw applyError
    throw new SelfImproveError(
      `Failed to apply candidate data mutation to its staged copy for proposal "${proposalId}".`,
      'SELF_IMPROVE_APPLY_FAILED',
      { cause: applyError },
    )
  }
}

async function commitCandidate<T>(
  mutation: DataMutation<T>,
  staged: StagedCandidate<T>,
  proposalId: string,
): Promise<void> {
  try {
    await mutation.commit(staged.value)
  } catch (commitError) {
    await discardCandidate(mutation, staged)
    if (commitError instanceof HarnessError) throw commitError
    throw new SelfImproveError(
      `Failed to commit staged data mutation for proposal "${proposalId}".`,
      'SELF_IMPROVE_COMMIT_FAILED',
      { cause: commitError },
    )
  }
  await discardCandidate(mutation, staged)
}

/**
 * Evaluate a standalone data-store mutation (e.g. SQLite or JSON website playbooks) on an
 * isolated staged copy. Live state is untouched during staging and evaluation and changes
 * only when `mutation.commit` runs after evals pass with zero regressions and optional
 * pre-commit verification succeeds. A regression, evaluation throw, or verification throw
 * discards the staged candidate without modifying live state.
 * @param options - proposal metadata, staged stage/apply/commit/discard hooks, and evaluator callback.
 * @returns `{ status: 'applied', applied: true, evalOutcome }` after live commit or
 *   `{ status: 'rolled-back', applied: false, evalOutcome, reason }` when the staged candidate
 *   was discarded and live state is unchanged.
 */
export async function evaluateDataMutation<T>(
  options: EvaluateDataMutationOptions<T>,
): Promise<DataMutationEvalResult> {
  if (typeof options.id !== 'string' || options.id.trim().length === 0) {
    throw new SelfImproveError(
      'Data mutation evaluation requires a non-empty id.',
      'SELF_IMPROVE_INVALID_PROPOSAL',
    )
  }

  const { mutation } = options
  const staged = await stageCandidate(mutation, options.id)
  await applyCandidate(mutation, staged, options.id)

  const context: EvalContext = {
    proposalId: options.id,
    title: options.title,
    category: 'data',
    paths: [],
    stagedData: staged.value,
  }

  let evalOutcome: EvalOutcome
  try {
    evalOutcome = await options.evaluate(staged.value, context)
  } catch (evalError) {
    await discardCandidate(mutation, staged)
    if (evalError instanceof HarnessError) throw evalError
    throw new SelfImproveError(
      `Evaluation failed for data mutation proposal "${options.id}".`,
      'SELF_IMPROVE_EVAL_FAILED',
      { cause: evalError },
    )
  }

  let regression: RegressionCheck
  try {
    regression = isEvalRegression(evalOutcome)
  } catch (regressionError) {
    await discardCandidate(mutation, staged)
    throw regressionError
  }
  if (regression.regressed) {
    await discardCandidate(mutation, staged)
    return {
      status: 'rolled-back',
      applied: false,
      evalOutcome,
      reason: regression.reason ?? 'Evaluation regressed.',
    }
  }

  if (options.verify !== undefined) {
    try {
      await options.verify(staged.value)
    } catch (verifyError) {
      await discardCandidate(mutation, staged)
      if (verifyError instanceof HarnessError) throw verifyError
      throw new SelfImproveError(
        `Pre-commit verification failed for data mutation proposal "${options.id}"; live data was not modified.`,
        'SELF_IMPROVE_APPLY_FAILED',
        { cause: verifyError },
      )
    }
  }

  await commitCandidate(mutation, staged, options.id)
  return {
    status: 'applied',
    applied: true,
    evalOutcome,
  }
}

/**
 * Sandboxed worktree runner enforcing self-improvement limits:
 * - Unconditionally denies writes to protected eval, sandbox, permission, credential, and audit paths.
 * - Isolates candidate edits in a temporary git worktree (or temp copy for non-git data roots).
 * - Routes code, prompt, and `AGENTS.md` proposals exclusively to review branches (`self-improve/<id>`).
 * - Evaluates data file edits inside the isolated copy, then commits live files through a
 *   checksummed durable journal with crash recovery before any new run or service startup.
 * - Serializes all runs and service-startup recovery for one root through `<journal>/run.lock`;
 *   a live owner keeps its lock, while a dead owner's lock is taken over after crash recovery.
 * - Evaluates `dataMutation` candidates on isolated staged state and commits them live only after
 *   passing evals with zero regressions.
 */
export class SelfImproveRunner {
  /** Target repository or data directory root. */
  readonly repoRoot: string
  /** Prefix prepended to generated review branches. */
  readonly branchPrefix: string
  /** Parent directory where temporary isolated worktrees are created. */
  readonly worktreeBaseDir: string
  private readonly gitAuthorName: string
  private readonly gitAuthorEmail: string
  private readonly postApplyVerify?: (repoRoot: string, paths: readonly string[]) => Promise<void>
  private readonly journalDir: string

  /**
   * @param options - runner configuration including `repoRoot` and optional branch/worktree overrides.
   */
  constructor(options: SelfImproveRunnerOptions = {}) {
    this.repoRoot = resolve(options.repoRoot ?? process.cwd())
    this.branchPrefix = options.branchPrefix ?? DEFAULT_BRANCH_PREFIX
    this.worktreeBaseDir = resolve(options.worktreeBaseDir ?? tmpdir())
    this.journalDir = fileJournalDir(this.repoRoot)
    this.gitAuthorName = options.gitAuthorName ?? DEFAULT_GIT_AUTHOR_NAME
    this.gitAuthorEmail = options.gitAuthorEmail ?? DEFAULT_GIT_AUTHOR_EMAIL
    if (options.postApplyVerify !== undefined) {
      this.postApplyVerify = options.postApplyVerify
    }
  }

  /**
   * Execute a self-improvement proposal inside an isolated worktree under sandbox limits.
   * @param proposal - candidate edits or transactional data mutation.
   * @param evalRunner - injectable evaluation callback invoked against the isolated worktree.
   * @returns outcome describing whether a review branch was created, data was applied, or data rolled back.
   */
  async run<T = unknown>(
    proposal: SelfImproveProposal<T>,
    evalRunner: EvalRunner,
  ): Promise<SelfImproveResult> {
    // 1. Validate sandbox policy and derive effective category BEFORE touching disk or git.
    const { validatedEdits, normalizedPaths, effectiveCategory } = validateProposal(proposal)
    const sanitizedId = sanitizeBranchSegment(proposal.id)
    const useGit = await isGitRepository(this.repoRoot)

    if (effectiveCategory === 'review-only' && !useGit) {
      throw new SelfImproveError(
        `Review-only proposal "${proposal.id}" requires a git repository at "${this.repoRoot}" to create a review branch.`,
        'SELF_IMPROVE_GIT_ERROR',
      )
    }

    return withFileJournalLock(this.journalDir, () =>
      this.runLocked(proposal, evalRunner, { validatedEdits, normalizedPaths, effectiveCategory }, sanitizedId, useGit))
  }

  /** Run one proposal with the per-root journal lock held, after validation outside the lock. */
  private async runLocked<T>(
    proposal: SelfImproveProposal<T>,
    evalRunner: EvalRunner,
    validated: {
      readonly validatedEdits: readonly ValidatedEdit[]
      readonly normalizedPaths: readonly string[]
      readonly effectiveCategory: ChangeCategory
    },
    sanitizedId: string,
    useGit: boolean,
  ): Promise<SelfImproveResult> {
    const { validatedEdits, normalizedPaths, effectiveCategory } = validated

    // 2. Recover any uncommitted live file transaction from a prior crash before new work starts.
    await recoverPendingFileTransactions(this.journalDir, this.repoRoot)

    // 3. Create isolated worktree (git worktree when repoRoot is a git repo, else isolated temp copy).
    await mkdir(this.worktreeBaseDir, { recursive: true })
    const tempParent = await mkdtemp(join(this.worktreeBaseDir, 'dsh-self-improve-'))
    const worktreeDir = join(tempParent, 'worktree')
    let gitWorktreeCreated = false
    let stagedCandidate: StagedCandidate<T> | undefined

    const discardStaged = async (): Promise<void> => {
      if (stagedCandidate === undefined || proposal.dataMutation === undefined) return
      await discardCandidate(proposal.dataMutation, stagedCandidate)
    }

    try {
      if (useGit) {
        await runGit(this.repoRoot, ['worktree', 'add', '--detach', worktreeDir, 'HEAD'])
        gitWorktreeCreated = true
      } else {
        await mkdir(worktreeDir, { recursive: true })
        await cp(this.repoRoot, worktreeDir, {
          recursive: true,
          verbatimSymlinks: true,
          filter: (source) => {
            const resolvedSource = resolve(source)
            if (resolvedSource === this.journalDir || resolvedSource.startsWith(`${this.journalDir}${sep}`)) {
              return false
            }
            const name = basename(source)
            return name !== '.git' && name !== 'node_modules'
          },
        })
      }

      // 4. Apply candidate file edits ONLY inside the isolated worktree.
      await applyFileEdits(worktreeDir, validatedEdits)

      // 5. Stage and apply an in-process dataMutation on isolated state; live data stays untouched.
      if (proposal.dataMutation !== undefined) {
        stagedCandidate = await stageCandidate(proposal.dataMutation, proposal.id)
        await applyCandidate(proposal.dataMutation, stagedCandidate, proposal.id)
      }

      // 6. Run evaluation suite against the isolated worktree and staged candidate state.
      const evalContext: EvalContext = {
        proposalId: proposal.id,
        title: proposal.title,
        category: effectiveCategory,
        paths: normalizedPaths,
        ...(stagedCandidate === undefined ? {} : { stagedData: stagedCandidate.value }),
      }

      let evalOutcome: EvalOutcome
      try {
        evalOutcome = await evalRunner(worktreeDir, evalContext)
      } catch (evalError) {
        await discardStaged()
        if (evalError instanceof HarnessError) throw evalError
        throw new SelfImproveError(
          `Evaluation runner failed for proposal "${proposal.id}".`,
          'SELF_IMPROVE_EVAL_FAILED',
          { cause: evalError },
        )
      }

      // 7. Enforce category-specific landing rule.
      if (effectiveCategory === 'review-only') {
        const branchName = `${this.branchPrefix}${sanitizedId}`
        await runGit(worktreeDir, ['checkout', '-b', branchName])
        if (normalizedPaths.length > 0) {
          await runGit(worktreeDir, ['add', '-A', '--', ...normalizedPaths])
        }
        await runGit(worktreeDir, [
          '-c', `user.name=${this.gitAuthorName}`,
          '-c', `user.email=${this.gitAuthorEmail}`,
          '-c', 'commit.gpgsign=false',
          'commit',
          '--allow-empty',
          '-m', `self-improve(${proposal.id}): ${proposal.title}`,
        ])

        return {
          status: 'review-branch-created',
          branch: branchName,
          category: 'review-only',
          evalOutcome,
          applied: false,
          paths: normalizedPaths,
        }
      }

      // 8. Data proposal: discard staged candidate on regression without touching live state.
      const regression = isEvalRegression(evalOutcome)
      if (regression.regressed) {
        await discardStaged()
        return {
          status: 'rolled-back',
          category: 'data',
          evalOutcome,
          applied: false,
          reason: regression.reason ?? 'Evaluation regressed.',
          paths: normalizedPaths,
        }
      }

      if (proposal.dataMutation !== undefined) {
        // validateProposal rejects combined edits and dataMutation, so this is the only live commit target.
        if (stagedCandidate === undefined) {
          throw new SelfImproveError(
            `Staged dataMutation for proposal "${proposal.id}" was not available to commit.`,
            'SELF_IMPROVE_COMMIT_FAILED',
          )
        }
        await commitCandidate(proposal.dataMutation, stagedCandidate, proposal.id)
        return {
          status: 'applied',
          category: 'data',
          evalOutcome,
          applied: true,
          paths: normalizedPaths,
        }
      }

      // 9. Data file edits passed evals: commit live files through a durable checksummed journal.
      const transaction = await beginFileTransaction({
        repoRoot: this.repoRoot,
        journalDir: this.journalDir,
        proposalId: proposal.id,
        edits: validatedEdits,
      })
      try {
        await applyFileTransaction(transaction)
        if (this.postApplyVerify !== undefined) {
          await this.postApplyVerify(this.repoRoot, normalizedPaths)
        }
      } catch (applyError) {
        try {
          await rollbackFileTransaction(transaction)
        } catch (rollbackError) {
          throw new SelfImproveError(
            `Failed to roll back live data edits for proposal "${proposal.id}"; the journal was retained for recovery.`,
            'SELF_IMPROVE_ROLLBACK_FAILED',
            { cause: rollbackError },
          )
        }
        if (applyError instanceof HarnessError) throw applyError
        throw new SelfImproveError(
          `Failed to apply data proposal "${proposal.id}"; previous state restored.`,
          'SELF_IMPROVE_APPLY_FAILED',
          { cause: applyError },
        )
      }
      await finalizeFileTransaction(transaction)

      return {
        status: 'applied',
        category: 'data',
        evalOutcome,
        applied: true,
        paths: normalizedPaths,
      }
    } finally {
      await discardStaged()
      if (gitWorktreeCreated) {
        try {
          await runGit(this.repoRoot, ['worktree', 'remove', '--force', worktreeDir])
        } catch (_worktreeRemoveFailed) {
          // Directory removal and worktree prune below clean up any leftover worktree metadata.
        }
      }
      try {
        await rm(tempParent, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
      } catch (_tempDirCleanupFailed) {
        // Temporary worktree directory holds no committed state once execution settles.
      }
      if (useGit) {
        try {
          await runGit(this.repoRoot, ['worktree', 'prune'])
        } catch (_worktreePruneFailed) {
          // Stale worktree pruning is best-effort after temporary directory teardown.
        }
      }
    }
  }
}

export type { FileEdit }
