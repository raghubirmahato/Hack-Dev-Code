import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { addWorktree, mergeWorktree, removeWorktree, syncWorktree, worktreeHostFunctions } from '@hackdevcode/dsh-hackdev-worktree'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()

/** A repository with one commit of `lines.txt` and `keep.txt`, an uncommitted edit, and an untracked file. */
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'hackdev-worktree-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  git(root, 'init', '-q')
  git(root, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(root, 'lines.txt'), 'one\ntwo\nthree\nfour\nfive\n')
  writeFileSync(join(root, 'keep.txt'), 'keep\n')
  writeFileSync(join(root, '.gitignore'), 'ignored/\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'init')
  writeFileSync(join(root, 'keep.txt'), 'keep, edited before the task\n')
  writeFileSync(join(root, 'draft.txt'), 'untracked draft\n')
  return root
}

const read = (root: string, file: string): string => readFileSync(join(root, file), 'utf8')
const status = (root: string): string => git(root, 'status', '--porcelain')

describe('worktrees in host code', () => {
  it('starts a worktree from the workspace as it is now and merges only the task changes back', async () => {
    const root = repo()
    const head = git(root, 'rev-parse', 'HEAD')
    const indexBefore = git(root, 'diff', '--cached', '--name-only')
    expect(await addWorktree(root, '.hackdev/worktrees/w1-a')).toEqual({ created: true, path: '.hackdev/worktrees/w1-a' })
    const tree = join(root, '.hackdev/worktrees/w1-a')
    expect(read(tree, 'keep.txt')).toBe('keep, edited before the task\n')
    expect(read(tree, 'draft.txt')).toBe('untracked draft\n')

    writeFileSync(join(tree, 'lines.txt'), 'one\ntwo\nTHREE\nfour\nfive\n')
    writeFileSync(join(tree, 'new.txt'), 'made by the task\n')
    rmSync(join(tree, 'draft.txt'))
    mkdirSync(join(tree, 'ignored'))
    writeFileSync(join(tree, 'ignored', 'build.out'), 'not merged\n')
    // Meanwhile the main workspace changes too, in a file the task did not touch.
    writeFileSync(join(root, 'keep.txt'), 'keep, edited during the task\n')

    const merged = await mergeWorktree(root, '.hackdev/worktrees/w1-a')
    expect(merged).toMatchObject({ merged: true, conflicts: [], removed: true, files: ['draft.txt', 'lines.txt', 'new.txt'] })
    expect(read(root, 'lines.txt')).toBe('one\ntwo\nTHREE\nfour\nfive\n')
    expect(read(root, 'new.txt')).toBe('made by the task\n')
    expect(existsSync(join(root, 'draft.txt'))).toBe(false)
    expect(read(root, 'keep.txt')).toBe('keep, edited during the task\n')
    expect(existsSync(join(root, 'ignored'))).toBe(false)
    expect(existsSync(tree)).toBe(false)
    // Nothing was committed, staged or moved in the main workspace.
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(root, 'diff', '--cached', '--name-only')).toBe(indexBefore)
    expect(git(root, 'worktree', 'list')).not.toContain('w1-a')
  })

  it('merges two tasks that edited different lines of one file, and reports a real conflict', async () => {
    const root = repo()
    await addWorktree(root, '.hackdev/worktrees/w1-a')
    await addWorktree(root, '.hackdev/worktrees/w1-b')
    await addWorktree(root, '.hackdev/worktrees/w1-c')
    writeFileSync(join(root, '.hackdev/worktrees/w1-a/lines.txt'), 'ONE\ntwo\nthree\nfour\nfive\n')
    writeFileSync(join(root, '.hackdev/worktrees/w1-b/lines.txt'), 'one\ntwo\nthree\nfour\nFIVE\n')
    writeFileSync(join(root, '.hackdev/worktrees/w1-c/lines.txt'), 'uno\ntwo\nthree\nfour\nfive\n')

    expect((await mergeWorktree(root, '.hackdev/worktrees/w1-a')).merged).toBe(true)
    expect((await mergeWorktree(root, '.hackdev/worktrees/w1-b')).merged).toBe(true)
    expect(read(root, 'lines.txt')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n')

    const conflict = await mergeWorktree(root, '.hackdev/worktrees/w1-c')
    expect(conflict).toMatchObject({ merged: false, conflicts: ['lines.txt'], removed: false })
    // The main workspace is untouched and the worktree is kept for a resolver.
    expect(read(root, 'lines.txt')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n')
    expect(existsSync(join(root, '.hackdev/worktrees/w1-c/lines.txt'))).toBe(true)
    await removeWorktree(root, '.hackdev/worktrees/w1-c')
    expect(existsSync(join(root, '.hackdev/worktrees/w1-c'))).toBe(false)
    expect(status(root)).not.toContain('.hackdev')
  })

  it('keeps a worker on its own branch across rounds, bringing in what others merged meanwhile', async () => {
    const root = repo()
    const parser = '.hackdev/worktrees/parser'
    const cli = '.hackdev/worktrees/cli'
    expect(await addWorktree(root, parser, { branch: 'hackdev/swarm/parser' })).toMatchObject({ created: true })
    expect(await addWorktree(root, cli, { branch: 'hackdev/swarm/cli' })).toMatchObject({ created: true })
    expect(git(join(root, parser), 'branch', '--show-current')).toBe('hackdev/swarm/parser')

    // Round 1: both edit, both merge, both are kept.
    writeFileSync(join(root, parser, 'lines.txt'), 'ONE\ntwo\nthree\nfour\nfive\n')
    writeFileSync(join(root, cli, 'cli.txt'), 'cli v1\n')
    expect(await mergeWorktree(root, parser, undefined, { keep: true })).toMatchObject({ merged: true, removed: false })
    expect(await mergeWorktree(root, cli, undefined, { keep: true })).toMatchObject({ merged: true, removed: false })
    // A kept worktree holds what the workspace held at its merge: parser merged first, so it lacks cli.txt until it syncs.
    expect(existsSync(join(root, parser, 'cli.txt'))).toBe(false)
    expect(read(join(root, cli), 'lines.txt')).toBe('ONE\ntwo\nthree\nfour\nfive\n')

    // Between rounds the parser worker starts an edit, then syncs: it gets cli.txt and keeps its own unmerged edit.
    writeFileSync(join(root, parser, 'lines.txt'), 'ONE\ntwo\nthree\nfour\nFIVE\n')
    expect(await syncWorktree(root, parser)).toMatchObject({ synced: true })
    expect(read(join(root, parser), 'cli.txt')).toBe('cli v1\n')
    expect(read(join(root, parser), 'lines.txt')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n')
    expect(git(join(root, parser), 'branch', '--show-current')).toBe('hackdev/swarm/parser')

    // Round 2 merges only the parser's own new change, not a reversal of anything.
    const second = await mergeWorktree(root, parser, undefined, { keep: true })
    expect(second).toMatchObject({ merged: true, files: ['lines.txt'] })
    expect(read(root, 'lines.txt')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n')
    expect(read(root, 'cli.txt')).toBe('cli v1\n')

    // Removing the worktrees deletes their hackdev branches and leaves other branches alone.
    git(root, 'branch', 'mine')
    await removeWorktree(root, parser)
    await removeWorktree(root, cli)
    expect(git(root, 'branch', '--list', 'hackdev/*')).toBe('')
    expect(git(root, 'branch', '--list', 'mine')).toContain('mine')
  })

  it('reports a sync conflict and leaves the worktree as it was', async () => {
    const root = repo()
    const tree = '.hackdev/worktrees/w'
    await addWorktree(root, tree, { branch: 'hackdev/swarm/w' })
    writeFileSync(join(root, tree, 'lines.txt'), 'mine\ntwo\nthree\nfour\nfive\n')
    writeFileSync(join(root, 'lines.txt'), 'theirs\ntwo\nthree\nfour\nfive\n')
    expect(await syncWorktree(root, tree)).toMatchObject({ synced: false, conflicts: ['lines.txt'] })
    expect(read(join(root, tree), 'lines.txt')).toBe('mine\ntwo\nthree\nfour\nfive\n')
    await expect(addWorktree(root, '.hackdev/worktrees/v', { branch: 'main' })).rejects.toThrow(/must start with hackdev\//u)
  })

  it('refuses a workspace without commits and paths outside the worktrees folder', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'hackdev-worktree-empty-'))
    onTestFinished(() => { rmSync(empty, { recursive: true, force: true }) })
    git(empty, 'init', '-q')
    expect(await addWorktree(empty, '.hackdev/worktrees/x')).toMatchObject({ created: false, reason: expect.stringContaining('at least one commit') as unknown })
    const root = repo()
    await expect(addWorktree(root, '../escape')).rejects.toThrow(/inside \.hackdev\/worktrees/u)
    await expect(mergeWorktree(root, join(root, '.hackdev/worktrees/x'))).rejects.toThrow(/must be relative/u)
  })

  it('offers the operations to workflow scripts as host functions', async () => {
    const root = repo()
    const functions = worktreeHostFunctions(() => Promise.resolve(root))
    const signal = new AbortController().signal
    expect(await functions['worktree.add']!({ path: '.hackdev/worktrees/w2-x' }, { signal })).toMatchObject({ created: true })
    writeFileSync(join(root, '.hackdev/worktrees/w2-x/new.txt'), 'x\n')
    expect(await functions['worktree.merge']!({ path: '.hackdev/worktrees/w2-x' }, { signal })).toMatchObject({ merged: true, files: ['new.txt'] })
    await expect(functions['worktree.add']!({}, { signal })).rejects.toThrow(/\{ path: string \}/u)
  })
})
