/**
 * Git worktrees for Hack Dev Code builders, handled in host code instead of by agents. `addWorktree` gives a task its
 * own detached worktree holding the workspace as it stands now, uncommitted work included, and records that state as
 * the worktree's base commit. `mergeWorktree` brings the task's changes back with a three-way `git merge-tree` of the
 * base, the main workspace as it is now and the task's result, writes only the changed files into the main working
 * tree, and removes the worktree. A conflict, or a merge git cannot finish, leaves the worktree in place and reports
 * it, so the caller can start a resolver. The main workspace's index, HEAD and branches are never touched: snapshots
 * go through a temporary index file.
 *
 * `worktreeHostFunctions` exposes the three operations to workflow scripts as `host('worktree.add' | 'worktree.merge'
 * | 'worktree.remove', { path })`.
 * @module @hackdevcode/dsh-hackdev-worktree
 */

import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, copyFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import type { WorkflowHostFunction } from '@hackdevcode/dsh-workflow'

/** Where task worktrees live, relative to the workspace root; paths outside it are refused. */
export const WORKTREES_DIR = '.hackdev/worktrees'

/** Commit identity and settings for the worktree's own bookkeeping commits, which never reach a branch. */
const COMMIT_CONFIG = ['-c', 'user.name=Hack Dev Code', '-c', 'user.email=hackdev@localhost', '-c', 'commit.gpgsign=false']

/**
 * Per-worktree ref naming the commit a worktree's changes are measured from: the state it started from, then the
 * state of the last merge or sync. `refs/worktree/` refs belong to one worktree, so workers never see each other's.
 */
const BASE_REF = 'refs/worktree/hackdev-base'

/** Branches this library creates and deletes; any other branch is left alone. */
export const BRANCH_PREFIX = 'hackdev/'

/** Everything except the mission's own notes, which stay in the main workspace. */
const ALL_BUT_NOTES = ['--', '.', ':(exclude).hackdev']

/** Result of {@link addWorktree}. */
export interface WorktreeAddResult {
  /** Whether the worktree exists and holds the workspace's current state. */
  readonly created: boolean
  /** The worktree path as given, relative to the workspace root. */
  readonly path: string
  /** Why it was not created. */
  readonly reason?: string
}

/** Result of {@link mergeWorktree}. */
export interface WorktreeMergeResult {
  /** Whether every change reached the main workspace. */
  readonly merged: boolean
  /** Files git could not merge on its own; empty when merged or when the failure was not a conflict. */
  readonly conflicts: readonly string[]
  /** What happened, in a sentence or two. */
  readonly summary: string
  /** Files the merge wrote or deleted in the main workspace. */
  readonly files: readonly string[]
  /** Whether the worktree was removed; it stays when the merge did not finish (for a resolver) or `keep` was asked. */
  readonly removed: boolean
}

/** Result of {@link syncWorktree}. */
export interface WorktreeSyncResult {
  /** Whether the worktree now holds the workspace's current state plus its own unmerged changes. */
  readonly synced: boolean
  /** Files git could not merge on its own; the worktree is unchanged then. */
  readonly conflicts: readonly string[]
  /** What happened. */
  readonly summary: string
}

/** Options for {@link addWorktree}. */
export interface WorktreeAddOptions {
  /**
   * Put the worktree on this branch (created, or reset when it exists) instead of a detached HEAD. It must start
   * with {@link BRANCH_PREFIX}; {@link removeWorktree} deletes it with the worktree.
   */
  readonly branch?: string
  /** Cancellation. */
  readonly signal?: AbortSignal
}

interface GitResult { readonly code: number; readonly stdout: Buffer; readonly stderr: string }

/** Run git without a shell; a non-zero exit is returned, not thrown, unless `check` is set. */
interface GitOptions { input?: Buffer | string; env?: NodeJS.ProcessEnv; check?: boolean; signal?: AbortSignal }

function git(cwd: string, args: readonly string[], options: GitOptions = {}): Promise<GitResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('git', args, {
      cwd,
      env: { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...options.signal === undefined ? {} : { signal: options.signal },
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => { out.push(chunk) })
    child.stderr.on('data', (chunk: Buffer) => { err.push(chunk) })
    child.on('error', reject)
    child.on('close', (code) => {
      const result = { code: code ?? 1, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8').trim() }
      if (options.check === true && result.code !== 0) {
        const command = args.filter(arg => !arg.startsWith('user.') && arg !== '-c').join(' ')
        reject(/* plain-error: Git subprocess failure helper; package has no dsh-error dependency. */ new Error(
          `git ${command} failed: ${result.stderr || `exit ${result.code}`}`,
        ))
        return
      }
      resolvePromise(result)
    })
    child.stdin.end(options.input)
  })
}

const text = (result: GitResult): string => result.stdout.toString('utf8').trim()
const nulList = (result: GitResult): string[] => result.stdout.toString('utf8').split('\0').filter(entry => entry.length > 0)

/**
 * Resolve a worktree path given relative to the workspace and require it under {@link WORKTREES_DIR}.
 * @throws when the path is absolute or leaves that folder.
 */
function worktreePath(root: string, path: string): string {
  if (isAbsolute(path)) {
    throw /* plain-error: Worktree path containment invariant; package has no dsh-error dependency. */ new Error(
      `worktree path ${path} must be relative to the workspace`,
    )
  }
  const full = resolve(root, path)
  const inside = relative(resolve(root, WORKTREES_DIR), full)
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    throw /* plain-error: Worktree directory boundary invariant; package has no dsh-error dependency. */ new Error(
      `worktree path ${path} must be inside ${WORKTREES_DIR}`,
    )
  }
  return full
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    // Only absence answers false; any other failure is a real problem with the path.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Run `use` with a fresh temporary index file, removed afterwards. */
async function withTemporaryIndex<T>(use: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'hackdev-index-'))
  try {
    return await use({ GIT_INDEX_FILE: join(dir, 'index') })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Give one task its own git worktree holding the workspace as it stands now: HEAD, the tracked changes (staged or
 * not) and the untracked files that are not ignored, except `.hackdev/`. That state is committed inside the worktree
 * as its base, so {@link mergeWorktree} can tell the task's changes from the workspace's. The worktree is detached,
 * or on `options.branch`.
 * @param root - the workspace root (any folder inside the repository).
 * @param path - the worktree path, relative to the workspace and inside {@link WORKTREES_DIR}.
 * @param options - an optional branch, and cancellation (an `AbortSignal` alone is accepted too).
 * @returns whether it was created and, if not, why; a partial worktree is removed.
 */
export async function addWorktree(root: string, path: string, options: WorktreeAddOptions | AbortSignal = {}): Promise<WorktreeAddResult> {
  const { branch, signal } = options instanceof AbortSignal ? { branch: undefined, signal: options } : options
  if (branch !== undefined && !branch.startsWith(BRANCH_PREFIX)) {
    throw /* plain-error: Worktree branch prefix invariant; package has no dsh-error dependency. */ new Error(
      `worktree branch ${branch} must start with ${BRANCH_PREFIX}`,
    )
  }
  const gitOptions = signal === undefined ? {} : { signal }
  if ((await git(root, ['rev-parse', '--verify', 'HEAD'], gitOptions)).code !== 0) {
    return { created: false, path, reason: 'the workspace is not a git repository with at least one commit' }
  }
  const top = text(await git(root, ['rev-parse', '--show-toplevel'], { ...gitOptions, check: true }))
  const full = worktreePath(root, path)
  if (await exists(full)) return { created: false, path, reason: `${path} already exists` }
  try {
    await mkdir(dirname(full), { recursive: true })
    if (branch !== undefined) await git(top, ['check-ref-format', '--branch', branch], { ...gitOptions, check: true })
    const placement = branch === undefined ? ['--detach'] : ['-B', branch]
    await git(top, ['worktree', 'add', ...placement, full, 'HEAD'], { ...gitOptions, check: true })
    const patch = (await git(top, ['diff', 'HEAD', '--binary'], { ...gitOptions, check: true })).stdout
    if (patch.length > 0) await git(full, ['apply', '--whitespace=nowarn', '-'], { ...gitOptions, input: patch, check: true })
    for (const file of nulList(await git(top, ['ls-files', '--others', '--exclude-standard', '-z'], { ...gitOptions, check: true }))) {
      if (file === '.hackdev' || file.startsWith('.hackdev/')) continue
      await mkdir(dirname(join(full, file)), { recursive: true })
      await copyFile(join(top, file), join(full, file))
    }
    await git(full, ['add', '-A', ...ALL_BUT_NOTES], { ...gitOptions, check: true })
    await git(full, [...COMMIT_CONFIG, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'hackdev: worktree base'], { ...gitOptions, check: true })
    await git(full, ['update-ref', BASE_REF, 'HEAD'], { ...gitOptions, check: true })
    return { created: true, path }
  } catch (error) {
    await removeWorktree(root, path).catch(() => {
      // The add already failed; a leftover folder is reported by that failure, not by this cleanup.
    })
    return { created: false, path, reason: (error instanceof Error ? error.message : String(error)).slice(0, 400) }
  }
}

/**
 * Remove a task worktree, by git when it can and by deleting the folder otherwise, and delete its branch when it is
 * one this library created (under {@link BRANCH_PREFIX}).
 * @param root - the workspace root.
 * @param path - the worktree path, relative to the workspace and inside {@link WORKTREES_DIR}.
 */
export async function removeWorktree(root: string, path: string): Promise<void> {
  const full = worktreePath(root, path)
  const branch = await exists(full) ? text(await git(full, ['symbolic-ref', '--short', '-q', 'HEAD'])) : ''
  if ((await git(root, ['worktree', 'remove', '--force', full])).code !== 0) {
    await rm(full, { recursive: true, force: true })
    await git(root, ['worktree', 'prune'])
  }
  if (branch.startsWith(BRANCH_PREFIX)) await git(root, ['branch', '-D', branch])
}

/** The commit a worktree's changes are measured from; worktrees made before the base ref existed use HEAD. */
async function baseOf(full: string, options: GitOptions): Promise<string> {
  const ref = await git(full, ['rev-parse', '--verify', '-q', BASE_REF], options)
  return ref.code === 0 ? text(ref) : text(await git(full, ['rev-parse', 'HEAD'], { ...options, check: true }))
}

/** Commit everything in a worktree (except `.hackdev/`) and return the new HEAD. */
async function commitAll(full: string, message: string, options: GitOptions): Promise<string> {
  await git(full, ['add', '-A', ...ALL_BUT_NOTES], { ...options, check: true })
  await git(full, [...COMMIT_CONFIG, 'commit', '-q', '--no-verify', '--allow-empty', '-m', message], { ...options, check: true })
  return text(await git(full, ['rev-parse', 'HEAD'], { ...options, check: true }))
}

/** Point a worktree at a new commit with `tree`, after `parents`, and measure its changes from `base` (null: that commit). */
async function moveWorktree(
  full: string, tree: string, parents: readonly string[], base: string | null, options: GitOptions,
): Promise<void> {
  const commit = text(await git(full, [...COMMIT_CONFIG, 'commit-tree', tree, ...parents.flatMap(parent => ['-p', parent]), '-m', 'hackdev: synced with the workspace'], { ...options, check: true }))
  await git(full, ['reset', '-q', '--hard', commit], { ...options, check: true })
  await git(full, ['update-ref', BASE_REF, base ?? commit], { ...options, check: true })
}

/** The main workspace as it is now, as a tree: HEAD plus every change and untracked file, except `.hackdev/`. */
async function snapshot(top: string, signal?: AbortSignal): Promise<string> {
  const options = signal === undefined ? {} : { signal }
  return withTemporaryIndex(async (env) => {
    await git(top, ['read-tree', 'HEAD'], { ...options, env, check: true })
    await git(top, ['add', '-A', ...ALL_BUT_NOTES], { ...options, env, check: true })
    return text(await git(top, ['write-tree'], { ...options, env, check: true }))
  })
}

/**
 * Bring a task worktree's changes into the main workspace and remove the worktree. The task's result is committed in
 * the worktree, then merged three ways against the main workspace as it is now with `git merge-tree`, using the
 * worktree's base as the merge base. A clean result is written file by file into the main working tree (through a
 * temporary index, so line-ending and other checkout filters apply). A conflict leaves both the main workspace and
 * the worktree unchanged and lists the files.
 * @param root - the workspace root.
 * @param path - the worktree path, relative to the workspace and inside {@link WORKTREES_DIR}.
 * @param signal - cancellation.
 * @param mergeOptions - `keep: true` keeps the worktree after a clean merge, reset to what the main workspace now holds.
 * @returns what was merged, or why not.
 */
export async function mergeWorktree(
  root: string, path: string, signal?: AbortSignal, mergeOptions: { readonly keep?: boolean } = {},
): Promise<WorktreeMergeResult> {
  const options = signal === undefined ? {} : { signal }
  const full = worktreePath(root, path)
  const failed = (summary: string, conflicts: readonly string[] = []): WorktreeMergeResult =>
    ({ merged: false, conflicts, summary, files: [], removed: false })
  try {
    const top = text(await git(root, ['rev-parse', '--show-toplevel'], { ...options, check: true }))
    const base = await baseOf(full, options)
    const task = await commitAll(full, 'hackdev: task result', options)
    const mainTree = await snapshot(top, signal)
    const snapshotCommit = [...COMMIT_CONFIG, 'commit-tree', mainTree, '-p', 'HEAD', '-m', 'hackdev: workspace snapshot']
    const main = text(await git(top, snapshotCommit, { ...options, check: true }))
    const merge = await git(top, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${base}`, main, task], options)
    const lines = merge.stdout.toString('utf8').split('\n').map(line => line.trim()).filter(line => line.length > 0)
    if (merge.code === 1) {
      const conflicts = [...new Set(lines.slice(1))]
      return failed(`git could not merge ${conflicts.length} file(s) on its own; the worktree is kept for a resolver`, conflicts)
    }
    if (merge.code !== 0 || lines[0] === undefined) return failed(`git merge-tree failed: ${merge.stderr || `exit ${merge.code}`}`)
    const result = lines[0]
    const changes = nulList(await git(top, ['diff', '--name-status', '--no-renames', '-z', mainTree, result], { ...options, check: true }))
    const written: string[] = []
    const removed: string[] = []
    for (let index = 0; index + 1 < changes.length; index += 2) {
      const [status, file] = changes.slice(index, index + 2)
      if (file === undefined) break
      if (status === 'D') removed.push(file)
      else written.push(file)
    }
    for (const file of removed) {
      await unlink(join(top, ...file.split('/'))).catch((error: unknown) => {
        // A file the task deleted that is already gone needs no deleting.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      })
    }
    if (written.length > 0) {
      await withTemporaryIndex(async (env) => {
        await git(top, ['read-tree', result], { ...options, env, check: true })
        await git(top, ['checkout-index', '-f', '-z', '--stdin'], { ...options, env, input: `${written.join('\0')}\0`, check: true })
      })
    }
    // A kept worktree now holds exactly what the main workspace holds, and measures later changes from there.
    if (mergeOptions.keep === true) await moveWorktree(full, result, [task], null, options)
    else await removeWorktree(root, path)
    const files = [...written, ...removed].sort()
    return {
      merged: true,
      conflicts: [],
      summary: files.length === 0 ? 'the task changed no files' : `merged ${files.length} file(s) into the main workspace`,
      files,
      removed: mergeOptions.keep !== true,
    }
  } catch (error) {
    if (signal?.aborted === true) throw error
    return failed(`the merge did not finish: ${(error instanceof Error ? error.message : String(error)).slice(0, 400)}`)
  }
}

/**
 * Bring the main workspace's current state into a kept worktree, keeping the worktree's own changes that are not
 * merged yet: a three-way `git merge-tree` of the worktree's base, the workspace and the worktree. The worktree then
 * measures its changes from the workspace's state, so a later {@link mergeWorktree} carries only its own work. A
 * conflict leaves the worktree unchanged and lists the files.
 * @param root - the workspace root.
 * @param path - the worktree path, relative to the workspace and inside {@link WORKTREES_DIR}.
 * @param signal - cancellation.
 * @returns whether it was synced, or why not.
 */
export async function syncWorktree(root: string, path: string, signal?: AbortSignal): Promise<WorktreeSyncResult> {
  const options = signal === undefined ? {} : { signal }
  const full = worktreePath(root, path)
  try {
    const top = text(await git(root, ['rev-parse', '--show-toplevel'], { ...options, check: true }))
    const base = await baseOf(full, options)
    const own = await commitAll(full, 'hackdev: work in progress', options)
    const mainTree = await snapshot(top, signal)
    const main = text(await git(top, [...COMMIT_CONFIG, 'commit-tree', mainTree, '-p', 'HEAD', '-m', 'hackdev: workspace snapshot'], { ...options, check: true }))
    const merge = await git(top, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${base}`, main, own], options)
    const lines = merge.stdout.toString('utf8').split('\n').map(line => line.trim()).filter(line => line.length > 0)
    if (merge.code === 1) {
      const conflicts = [...new Set(lines.slice(1))]
      return { synced: false, conflicts, summary: `the workspace's changes conflict with this worktree in ${conflicts.length} file(s)` }
    }
    if (merge.code !== 0 || lines[0] === undefined) return { synced: false, conflicts: [], summary: `git merge-tree failed: ${merge.stderr || `exit ${merge.code}`}` }
    await moveWorktree(full, lines[0], [own, main], main, options)
    return { synced: true, conflicts: [], summary: 'the worktree holds the workspace\'s current state and its own unmerged changes' }
  } catch (error) {
    if (signal?.aborted === true) throw error
    return { synced: false, conflicts: [], summary: `the sync did not finish: ${(error instanceof Error ? error.message : String(error)).slice(0, 400)}` }
  }
}

function pathArgument(input: unknown): string {
  const path = (input as { path?: unknown } | null)?.path
  if (typeof path !== 'string' || path.length === 0) {
    throw /* plain-error: Workflow host-function input invariant; package has no dsh-error dependency. */ new Error(
      'worktree functions take { path: string }',
    )
  }
  return normalize(path).split(sep).join('/')
}

/**
 * The worktree operations as workflow host functions, for `ctx.workflowEngine.start({ hostFunctions })`.
 * @param workspace - resolves the run's workspace root when a function is called.
 * @returns `worktree.add` (`{ path, branch? }`), `worktree.merge` (`{ path, keep? }`), `worktree.sync` and
 *   `worktree.remove` (`{ path }`).
 */
export function worktreeHostFunctions(workspace: () => Promise<string>): Record<string, WorkflowHostFunction> {
  return {
    'worktree.add': async (input, { signal }) => {
      const branch = (input as { branch?: unknown } | null)?.branch
      return addWorktree(await workspace(), pathArgument(input), { signal, ...typeof branch === 'string' ? { branch } : {} })
    },
    'worktree.merge': async (input, { signal }) =>
      mergeWorktree(await workspace(), pathArgument(input), signal, { keep: (input as { keep?: unknown } | null)?.keep === true }),
    'worktree.sync': async (input, { signal }) => syncWorktree(await workspace(), pathArgument(input), signal),
    'worktree.remove': async (input) => {
      await removeWorktree(await workspace(), pathArgument(input))
      return null
    },
  }
}
