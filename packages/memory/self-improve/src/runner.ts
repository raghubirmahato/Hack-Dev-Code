/**
 * Isolated git worktree runner, evaluation gate, automatic rollback, and standalone
 * data-mutation evaluator for self-improvement proposals.
 * @module @hackdevcode/dsh-self-improve/runner
 */

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { HarnessError } from '@hackdevcode/dsh-error'
import { SelfImproveError } from './errors.ts'
import { assertAllowedPath, classifyProposalKind } from './policy.ts'
import type {
  ChangeCategory,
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

/**
 * Determine whether an evaluation outcome represents a failure or regression that must
 * trigger automatic rollback for data changes.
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

function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const rel = relative(rootDir, candidatePath)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function resolveInsideRoot(rootDir: string, normalizedPosixPath: string): string {
  const root = resolve(rootDir)
  const target = resolve(root, normalizedPosixPath)
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  if (!target.startsWith(prefix) || !isPathInsideRoot(root, target)) {
    throw new SelfImproveError(
      `Resolved path "${normalizedPosixPath}" escapes isolated root "${root}".`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: normalizedPosixPath, ruleId: 'path-traversal' },
    )
  }
  return target
}

async function assertSafeRealTarget(rootDir: string, normalizedPosixPath: string): Promise<string> {
  const target = resolveInsideRoot(rootDir, normalizedPosixPath)
  const realRoot = await realpath(resolve(rootDir))
  const segments = normalizedPosixPath.split('/').filter(segment => segment.length > 0)
  let current = realRoot
  let deepestExisting = realRoot

  for (const segment of segments) {
    current = join(current, segment)
    try {
      const stats = await lstat(current)
      if (stats.isSymbolicLink()) {
        throw new SelfImproveError(
          `Self-improvement sandbox denied symlink along target path "${normalizedPosixPath}".`,
          'SELF_IMPROVE_PROTECTED_PATH',
          { path: normalizedPosixPath, ruleId: 'symlink-denied' },
        )
      }
      deepestExisting = current
    } catch (error) {
      if (error instanceof SelfImproveError) throw error
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break
      throw error
    }
  }

  const deepestReal = await realpath(deepestExisting)
  if (!isPathInsideRoot(realRoot, deepestReal)) {
    throw new SelfImproveError(
      `Self-improvement sandbox denied target path escaping real root: "${normalizedPosixPath}".`,
      'SELF_IMPROVE_PROTECTED_PATH',
      { path: normalizedPosixPath, ruleId: 'symlink-denied' },
    )
  }
  return target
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

async function writeFileAtomic(dest: string, content: string | Buffer): Promise<void> {
  const parent = dirname(dest)
  await mkdir(parent, { recursive: true })
  const tempPath = join(parent, `.self-improve-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
  try {
    if (typeof content === 'string') {
      await writeFile(tempPath, content, 'utf8')
    } else {
      await writeFile(tempPath, content)
    }
    await rename(tempPath, dest)
  } catch (error) {
    try {
      await rm(tempPath, { force: true })
    } catch (_tempCleanupFailed) {
      // A leftover temp sibling file holds no live state and the primary error is rethrown.
    }
    throw error
  }
}

async function applyEditsToDirectory(rootDir: string, edits: readonly ValidatedEdit[]): Promise<void> {
  for (const edit of edits) {
    const target = await assertSafeRealTarget(rootDir, edit.normalizedPath)
    if (edit.delete) {
      await rm(target, { force: true })
    } else {
      await writeFileAtomic(target, edit.content ?? '')
    }
  }
}

async function restoreFileSnapshots(rootDir: string, snapshots: ReadonlyMap<string, Buffer | null>): Promise<void> {
  for (const [normalizedPath, original] of snapshots) {
    const dest = await assertSafeRealTarget(rootDir, normalizedPath)
    if (original === null) {
      await rm(dest, { force: true })
    } else {
      await writeFileAtomic(dest, original)
    }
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

/**
 * Evaluate a standalone transactional data-store mutation (e.g. SQLite or JSON website
 * playbooks) and automatically roll back to the pre-change snapshot on any failure or
 * eval regression.
 * @param options - proposal metadata, snapshot/apply/restore hooks, and evaluator callback.
 * @returns `{ status: 'applied', applied: true, evalOutcome }` or `{ status: 'rolled-back', applied: false, evalOutcome, reason }`.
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

  const snapshot = await options.mutation.snapshot()
  const rollback = async (trigger: unknown): Promise<void> => {
    try {
      await options.mutation.restore(snapshot)
    } catch (restoreError) {
      throw new SelfImproveError(
        `Failed to restore data snapshot after failure in proposal "${options.id}".`,
        'SELF_IMPROVE_ROLLBACK_FAILED',
        { cause: restoreError ?? trigger },
      )
    }
  }

  try {
    await options.mutation.apply()
  } catch (applyError) {
    await rollback(applyError)
    if (applyError instanceof HarnessError) throw applyError
    throw new SelfImproveError(
      `Failed to apply candidate data mutation for proposal "${options.id}".`,
      'SELF_IMPROVE_APPLY_FAILED',
      { cause: applyError },
    )
  }

  const context: EvalContext = {
    proposalId: options.id,
    title: options.title,
    category: 'data',
    paths: [],
  }

  let evalOutcome: EvalOutcome
  try {
    evalOutcome = await options.evaluate(context)
  } catch (evalError) {
    await rollback(evalError)
    if (evalError instanceof HarnessError) throw evalError
    throw new SelfImproveError(
      `Evaluation failed for data mutation proposal "${options.id}".`,
      'SELF_IMPROVE_EVAL_FAILED',
      { cause: evalError },
    )
  }

  const regression = isEvalRegression(evalOutcome)
  if (regression.regressed) {
    await rollback(undefined)
    return {
      status: 'rolled-back',
      applied: false,
      evalOutcome,
      reason: regression.reason ?? 'Evaluation regressed.',
    }
  }

  if (options.verify !== undefined) {
    try {
      await options.verify()
    } catch (verifyError) {
      await rollback(verifyError)
      if (verifyError instanceof HarnessError) throw verifyError
      throw new SelfImproveError(
        `Post-apply verification failed for data mutation proposal "${options.id}".`,
        'SELF_IMPROVE_APPLY_FAILED',
        { cause: verifyError },
      )
    }
  }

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
 * - Gates data proposals on passing evals with zero regressions and rolls back automatically on failure.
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

  /**
   * @param options - runner configuration including `repoRoot` and optional branch/worktree overrides.
   */
  constructor(options: SelfImproveRunnerOptions = {}) {
    this.repoRoot = resolve(options.repoRoot ?? process.cwd())
    this.branchPrefix = options.branchPrefix ?? DEFAULT_BRANCH_PREFIX
    this.worktreeBaseDir = resolve(options.worktreeBaseDir ?? tmpdir())
    this.gitAuthorName = options.gitAuthorName ?? DEFAULT_GIT_AUTHOR_NAME
    this.gitAuthorEmail = options.gitAuthorEmail ?? DEFAULT_GIT_AUTHOR_EMAIL
    if (options.postApplyVerify !== undefined) {
      this.postApplyVerify = options.postApplyVerify
    }
  }

  /**
   * Execute a self-improvement proposal inside an isolated worktree under sandbox limits.
   * @param proposal - candidate edits and/or transactional data mutation.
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

    // 2. Create isolated worktree (git worktree when repoRoot is a git repo, else isolated temp copy).
    await mkdir(this.worktreeBaseDir, { recursive: true })
    const tempParent = await mkdtemp(join(this.worktreeBaseDir, 'dsh-self-improve-'))
    const worktreeDir = join(tempParent, 'worktree')
    let gitWorktreeCreated = false

    let hasDataSnapshot = false
    let dataSnapshot: T | undefined

    const restoreDataMutation = async (): Promise<void> => {
      if (!hasDataSnapshot || proposal.dataMutation === undefined) return
      try {
        await proposal.dataMutation.restore(dataSnapshot as T)
        hasDataSnapshot = false
      } catch (restoreError) {
        throw new SelfImproveError(
          `Failed to restore dataMutation snapshot for proposal "${proposal.id}".`,
          'SELF_IMPROVE_ROLLBACK_FAILED',
          { cause: restoreError },
        )
      }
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
            const name = basename(source)
            return name !== '.git' && name !== 'node_modules'
          },
        })
      }

      // 3. Apply candidate file edits ONLY inside the isolated worktree.
      await applyEditsToDirectory(worktreeDir, validatedEdits)

      // 4. For data proposals with an in-process dataMutation, snapshot and apply before eval.
      if (proposal.dataMutation !== undefined) {
        dataSnapshot = await proposal.dataMutation.snapshot()
        hasDataSnapshot = true
        try {
          await proposal.dataMutation.apply()
        } catch (applyError) {
          await restoreDataMutation()
          if (applyError instanceof HarnessError) throw applyError
          throw new SelfImproveError(
            `Failed to apply candidate dataMutation for proposal "${proposal.id}".`,
            'SELF_IMPROVE_APPLY_FAILED',
            { cause: applyError },
          )
        }
      }

      // 5. Run evaluation suite against the isolated worktree.
      const evalContext: EvalContext = {
        proposalId: proposal.id,
        title: proposal.title,
        category: effectiveCategory,
        paths: normalizedPaths,
      }

      let evalOutcome: EvalOutcome
      try {
        evalOutcome = await evalRunner(worktreeDir, evalContext)
      } catch (evalError) {
        await restoreDataMutation()
        if (evalError instanceof HarnessError) throw evalError
        throw new SelfImproveError(
          `Evaluation runner failed for proposal "${proposal.id}".`,
          'SELF_IMPROVE_EVAL_FAILED',
          { cause: evalError },
        )
      }

      // 6. Enforce category-specific landing rule.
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

      // 7. Data proposal: roll back automatically on any failure or regression.
      const regression = isEvalRegression(evalOutcome)
      if (regression.regressed) {
        await restoreDataMutation()
        return {
          status: 'rolled-back',
          category: 'data',
          evalOutcome,
          applied: false,
          reason: regression.reason ?? 'Evaluation regressed.',
          paths: normalizedPaths,
        }
      }

      // 8. Data proposal passed evals: snapshot target files, apply atomically, verify, rollback on throw.
      const fileSnapshots = new Map<string, Buffer | null>()
      for (const edit of validatedEdits) {
        if (fileSnapshots.has(edit.normalizedPath)) continue
        let dest: string
        try {
          dest = await assertSafeRealTarget(this.repoRoot, edit.normalizedPath)
        } catch (pathError) {
          await restoreDataMutation()
          throw pathError
        }
        try {
          fileSnapshots.set(edit.normalizedPath, await readFile(dest))
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            fileSnapshots.set(edit.normalizedPath, null)
          } else {
            await restoreDataMutation()
            throw new SelfImproveError(
              `Failed to snapshot "${edit.normalizedPath}" before applying proposal "${proposal.id}".`,
              'SELF_IMPROVE_APPLY_FAILED',
              { path: edit.normalizedPath, cause: error },
            )
          }
        }
      }

      try {
        await applyEditsToDirectory(this.repoRoot, validatedEdits)
        if (this.postApplyVerify !== undefined) {
          await this.postApplyVerify(this.repoRoot, normalizedPaths)
        }
      } catch (applyError) {
        try {
          await restoreFileSnapshots(this.repoRoot, fileSnapshots)
        } catch (fileRestoreError) {
          await restoreDataMutation()
          throw new SelfImproveError(
            `Failed to roll back target files after apply failure in proposal "${proposal.id}".`,
            'SELF_IMPROVE_ROLLBACK_FAILED',
            { cause: fileRestoreError },
          )
        }
        await restoreDataMutation()
        if (applyError instanceof HarnessError) throw applyError
        throw new SelfImproveError(
          `Failed to apply data proposal "${proposal.id}"; previous state restored.`,
          'SELF_IMPROVE_APPLY_FAILED',
          { cause: applyError },
        )
      }

      return {
        status: 'applied',
        category: 'data',
        evalOutcome,
        applied: true,
        paths: normalizedPaths,
      }
    } finally {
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
