/**
 * Prepare a SWE-sweep submission: run the agent once on a checked-out SWE-sweep task repository with the benchmark's
 * broad instruction, then write the agent's changes as the diff that `sweep eval <task> <diff>` grades.
 *
 * SWE-sweep (facebookresearch/swe-sweep) grades with hidden tests inside its own Harbor containers, so this module
 * only produces the submission; grading stays with the benchmark's CLI.
 */

import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunOptions } from './runner.ts'
import { sumUsage } from './runner.ts'
import type { EvalUsage } from './types.ts'

/** The benchmark's instruction: find and fix bugs with no hint about where they are. */
export const SWESWEEP_PROMPT = 'This repository contains real bugs, and you are not told where they are. Find and fix as many of them as you can. '
  + 'Keep every existing test passing: a change that breaks a test that passed before makes the whole submission score zero. '
  + 'Do not add new features or rewrite code that works. When you are done, stop and list the bugs you fixed.'

/** What one submission run produced. */
export interface SweepSubmission {
  diffPath: string
  /** Bytes in the diff; 0 means the agent changed nothing. */
  diffBytes: number
  durationMs: number
  usage: EvalUsage
  agentExit: number | null
}

function git(repo: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${repo}: ${result.stderr.trim()}`)
  return result.stdout
}

/**
 * Run the agent on a clean SWE-sweep task repository and write its changes as a diff.
 * @param repo - a git checkout of the task repository at its base commit, with no local changes.
 * @param diffPath - where to write the submission diff.
 * @param options - CLI, model overlays, scratch folder and limits.
 * @param run - starts the agent in `repo` with the given prompt and home; injected so tests need no model.
 * @returns the submission summary.
 */
export async function prepareSubmission(
  repo: string,
  diffPath: string,
  options: RunOptions,
  run: (prompt: string, cwd: string, home: string) => Promise<{ exit: number | null; stdout: string }>,
): Promise<SweepSubmission> {
  if (git(repo, ['status', '--porcelain']).trim() !== '') throw new Error(`${repo} has local changes; start from a clean checkout of the task's base commit`)
  const home = await mkdtemp(join(options.scratch, 'swesweep-home-'))
  try {
    const started = Date.now()
    const agent = await run(SWESWEEP_PROMPT, repo, home)
    const durationMs = Date.now() - started
    git(repo, ['add', '--all', '--intent-to-add'])
    const diff = git(repo, ['diff', '--binary'])
    await writeFile(diffPath, diff)
    return { diffPath, diffBytes: Buffer.byteLength(diff), durationMs, usage: sumUsage(agent.stdout), agentExit: agent.exit }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
