/**
 * Self-improvement loop: propose a change, test it outside the agent, keep it or drop it.
 *
 *   pnpm run improve -- [--failure "text"] [--set coding-basic] [--patch model.yml]... [--timeout-min 15]
 *   pnpm run improve -- --rollback
 *   pnpm run improve -- --compare a.yml,b.yml [--set coding-basic]
 *
 * One round takes the most frequent open failure the feedback miner recorded (or `--failure`), picks a parent version
 * from the lineage (usually the newest kept change, sometimes an older one), and has the agent draft a fix in a fresh
 * git worktree on a `self-improve/<id>` branch. The change is refused when it touches the scorer, the guards or this
 * machinery; otherwise the worktree is installed and built, the changed packages' tests run, and both eval splits are
 * scored with the candidate's own CLI: the tasks the improver may see and the ones held out from it. The change is kept
 * as a review branch only when neither split gets worse, one gains, and the jump is believable; main is never changed.
 * Every attempt is recorded in `<DSH_HOME>/self-improve/lineage.jsonl`. `--rollback` retires the newest kept change so
 * the next round builds on the one before. `--compare` scores model overlays on the same tasks and writes
 * `<DSH_HOME>/self-improve/model-routing.json` naming the one that did best.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { resolveDshHome } from '../packages/util/home-paths/src/index.ts'
import { runAgent, runTask, type RunOptions } from './eval/runner.ts'
import { appendLineage, judge, pickParent, protectedChanges, rate, readLineage, type LineageEntry, type SplitScore } from './eval/lineage.ts'
import { splitTasks } from './eval/split.ts'
import { TASK_SETS } from './eval.ts'
import type { EvalTask } from './eval/types.ts'

const root = resolve(import.meta.dirname, '..')

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

/** Run a command in a folder, returning whether it exited 0 and its output tail. */
function run(cwd: string, command: string, args: readonly string[], timeoutMs: number): { ok: boolean; output: string } {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: timeoutMs, shell: process.platform === 'win32', windowsHide: true })
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}`.slice(-4000) }
}

/**
 * The most frequent open failure the feedback miner recorded.
 * @param home - the Hack Dev Code home.
 * @returns its title and summary, or undefined when there is none.
 */
export function topOpenFailure(home: string): string | undefined {
  const path = join(home, 'memory', 'feedback-miner.sqlite')
  if (!existsSync(path)) return undefined
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const row = db.prepare(`
      SELECT p.title AS title, p.summary AS summary, COUNT(s.id) AS seen
      FROM proposal_cards p LEFT JOIN feedback_signals s ON s.fingerprint = p.fingerprint
      WHERE p.status = 'pending'
      GROUP BY p.id ORDER BY seen DESC, p.updated_at DESC LIMIT 1`).get() as { title?: string; summary?: string } | undefined
    return row?.title === undefined ? undefined : `${row.title}: ${row.summary ?? ''}`.trim()
  } finally {
    db.close()
  }
}

/** Score a task split with one CLI. */
async function score(tasks: readonly EvalTask[], options: RunOptions, label: string): Promise<SplitScore> {
  let passed = 0
  for (const task of tasks) {
    const result = await runTask(task, 'single', options)
    if (result.passed) passed += 1
    console.log(`  ${label} ${result.passed ? 'PASS' : 'FAIL'} ${task.id}`)
  }
  return { passed, total: tasks.length }
}

/** The prompt that asks the agent for a fix. */
function fixPrompt(failure: string): string {
  return [
    'You are improving the Hack Dev Code repository in this folder. A failure keeps recurring for its users:',
    '',
    failure,
    '',
    'Find its cause and make the smallest change that fixes it, with a test in the package that pins the fix.',
    'Do not edit scripts/eval, scripts/improve*, packages/guard, packages/memory/self-improve, packages/memory/feedback-miner,',
    'vitest configuration or .github: the change is refused if it does. Do not commit; leave the change in the working tree.',
  ].join('\n')
}

async function improveOnce(values: { set: string; patch: string[]; failure?: string; 'timeout-min': string }): Promise<void> {
  const home = resolveDshHome()
  const lineagePath = join(home, 'self-improve', 'lineage.jsonl')
  const failure = values.failure ?? topOpenFailure(home)
  if (failure === undefined) {
    console.log('No open failure to work on.')
    return
  }
  const set = TASK_SETS[values.set]
  if (set === undefined) throw new Error(`unknown task set "${values.set}"`)
  const { visible, heldOut } = splitTasks(set)
  const lineage = await readLineage(lineagePath)
  const parent = pickParent(lineage, Math.random())
  const baseCommit = parent?.commit ?? git(root, 'rev-parse', 'HEAD')
  const id = `${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`
  const branch = `self-improve/${id}`
  const scratch = join(tmpdir(), 'hackdev-improve')
  const worktree = join(scratch, id)
  const timeoutMs = Number(values['timeout-min']) * 60_000
  const patches = values.patch.map(patch => resolve(patch))
  await mkdir(scratch, { recursive: true })
  console.log(`Round ${id}: ${failure}\nParent: ${parent?.id ?? 'main'} (${baseCommit.slice(0, 10)})`)

  const record = async (fields: Pick<LineageEntry, 'status'> & Partial<LineageEntry>): Promise<void> => {
    await appendLineage(lineagePath, {
      id, ...parent === undefined ? {} : { parent: parent.id }, baseCommit, branch, failure,
      visible: { passed: 0, total: visible.length }, heldOut: { passed: 0, total: heldOut.length },
      patches: values.patch, at: new Date().toISOString(), ...fields,
    })
  }
  const drop = async (reason: string): Promise<void> => {
    console.log(`Dropped: ${reason}`)
    spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', worktree], { windowsHide: true })
    spawnSync('git', ['-C', root, 'branch', '-D', branch], { windowsHide: true })
    await record({ status: 'rejected', reason })
  }

  git(root, 'worktree', 'add', '-b', branch, worktree, baseCommit)
  const improverCli = join(root, 'apps', 'cli', 'lib', 'bin.js')
  if (!existsSync(improverCli)) throw new Error('apps/cli/lib/bin.js is missing; run `pnpm run build:artifacts` first')
  const options = (cliRoot: string): RunOptions => ({
    cli: [process.execPath, join(cliRoot, 'apps', 'cli', 'lib', 'bin.js')], patches, scratch: join(scratch, 'eval'), timeoutMs,
  })
  const improverHome = join(scratch, `${id}-home`)
  await mkdir(improverHome, { recursive: true })
  await runAgent(fixPrompt(failure), worktree, improverHome, options(root))
  await rm(improverHome, { recursive: true, force: true })

  const changed = git(worktree, 'status', '--porcelain').split('\n')
    .filter(line => line.trim() !== '').map(line => line.slice(3).replaceAll('\\', '/'))
  if (changed.length === 0) return drop('the agent made no change')
  const forbidden = protectedChanges(changed)
  if (forbidden.length > 0) return drop(`touched protected files: ${forbidden.join(', ')}`)

  const install = run(worktree, 'pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], timeoutMs)
  if (!install.ok) return drop(`install failed: ${install.output}`)
  const packageOf = (path: string): string | undefined => /^(packages\/[^/]+\/[^/]+|apps\/[^/]+)\//u.exec(path)?.[1]
  const packages = [...new Set(changed.map(packageOf).filter(dir => dir !== undefined))]
  if (packages.length > 0) {
    const tests = run(worktree, 'npx', ['vitest', 'run', ...packages], timeoutMs)
    if (!tests.ok) return drop(`tests of ${packages.join(', ')} failed: ${tests.output}`)
  }
  const build = run(worktree, 'pnpm', ['run', 'build:artifacts'], timeoutMs * 2)
  if (!build.ok) return drop(`build failed: ${build.output}`)

  const parentScores = parent ?? {
    visible: await score(visible, options(root), 'parent visible'),
    heldOut: await score(heldOut, options(root), 'parent held-out'),
  }
  const candidate = {
    visible: await score(visible, options(worktree), 'candidate visible'),
    heldOut: await score(heldOut, options(worktree), 'candidate held-out'),
  }
  const verdict = judge(parentScores, candidate)
  console.log(`Visible ${String(rate(parentScores.visible))} -> ${String(rate(candidate.visible))}, held-out ${String(rate(parentScores.heldOut))} -> ${String(rate(candidate.heldOut))}: ${verdict.reason}`)
  if (verdict.status === 'rejected') return drop(verdict.reason)
  git(worktree, 'add', '-A')
  git(worktree, 'commit', '-q', '-m', `self-improve: ${failure.slice(0, 60)}\n\n${verdict.reason}`)
  const commit = git(worktree, 'rev-parse', 'HEAD')
  spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', worktree], { windowsHide: true })
  await record({ status: verdict.status, reason: verdict.reason, commit, visible: candidate.visible, heldOut: candidate.heldOut })
  console.log(`Kept as ${branch} (${verdict.status}); review and merge it yourself.`)
}

async function rollback(): Promise<void> {
  const lineagePath = join(resolveDshHome(), 'self-improve', 'lineage.jsonl')
  const newest = (await readLineage(lineagePath)).filter(entry => entry.status === 'accepted').at(-1)
  if (newest === undefined) {
    console.log('No kept change to roll back.')
    return
  }
  await appendLineage(lineagePath, { ...newest, status: 'rolled-back', reason: 'rolled back by hand', at: new Date().toISOString() })
  console.log(`Rolled back ${newest.id} (${newest.branch}); the next round builds on the change before it.`)
}

async function compare(values: { set: string; compare: string; 'timeout-min': string }): Promise<void> {
  const set = TASK_SETS[values.set]
  if (set === undefined) throw new Error(`unknown task set "${values.set}"`)
  const home = resolveDshHome()
  const scores: { patch: string; visible: SplitScore; heldOut: SplitScore }[] = []
  const { visible, heldOut } = splitTasks(set)
  for (const patch of values.compare.split(',').map(entry => entry.trim()).filter(entry => entry !== '')) {
    const options: RunOptions = {
      cli: [process.execPath, join(root, 'apps', 'cli', 'lib', 'bin.js')], patches: [resolve(patch)],
      scratch: join(tmpdir(), 'hackdev-improve', 'eval'), timeoutMs: Number(values['timeout-min']) * 60_000,
    }
    scores.push({ patch, visible: await score(visible, options, `${patch} visible`), heldOut: await score(heldOut, options, `${patch} held-out`) })
  }
  // The held-out split decides: it is the one no change was tuned on.
  const best = [...scores].sort((a, b) => rate(b.heldOut) - rate(a.heldOut) || rate(b.visible) - rate(a.visible))[0]
  const routing = { set: values.set, best: best?.patch, scores, at: new Date().toISOString() }
  await mkdir(join(home, 'self-improve'), { recursive: true })
  await writeFile(join(home, 'self-improve', 'model-routing.json'), `${JSON.stringify(routing, null, 2)}\n`)
  console.log(JSON.stringify(routing, null, 2))
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      set: { type: 'string', default: 'coding-basic' },
      patch: { type: 'string', multiple: true, default: [] },
      failure: { type: 'string' },
      'timeout-min': { type: 'string', default: '15' },
      rollback: { type: 'boolean', default: false },
      compare: { type: 'string' },
    },
  })
  if (values.rollback) return rollback()
  if (values.compare !== undefined) return compare({ set: values.set, compare: values.compare, 'timeout-min': values['timeout-min'] })
  return improveOnce(values)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
