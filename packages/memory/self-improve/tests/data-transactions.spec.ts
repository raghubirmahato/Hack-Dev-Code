import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import SelfImproveService, {
  evaluateDataMutation,
  SelfImproveError,
  SelfImproveRunner,
  type EvalOutcome,
} from '../src/index.ts'
import {
  applyFileEdits,
  applyFileTransaction,
  beginFileTransaction,
  fileJournalDir,
  recoverPendingFileTransactions,
} from '../src/journal.ts'

const PASSING_EVAL: EvalOutcome = {
  passed: true,
  baselineScore: 1,
  candidateScore: 1,
  regressions: [],
  details: 'All evaluation tasks passed.',
}

async function createDataRoot(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-self-improve-tx-'))
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })
  for (const [relativePath, content] of Object.entries(files)) {
    const dest = join(root, relativePath)
    await mkdir(join(dest, '..'), { recursive: true })
    await writeFile(dest, content, 'utf8')
  }
  return root
}

async function journalEntries(repoRoot: string): Promise<readonly string[]> {
  try {
    return await readdir(fileJournalDir(repoRoot))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

describe('staged data mutations and durable live file journal', () => {
  it('evaluates dataMutation on staged state, keeps live state untouched during eval, and commits only after pass', async () => {
    const repoRoot = await createDataRoot({ 'playbooks/site.json': '{"v":1}\n' })
    const runner = new SelfImproveRunner({ repoRoot })
    let liveState = 'v1'
    let commitCalls = 0
    let discardCalls = 0

    // 1. Passing eval: live state stays v1 while evaluation observes staged v2; commit runs after.
    let liveDuringEval = ''
    let stagedDuringEval = ''
    const passed = await runner.run(
      {
        id: 'staged-pass',
        title: 'Staged data mutation passes',
        edits: [],
        dataMutation: {
          stage: () => Promise.resolve({ value: liveState }),
          apply: (staged) => {
            staged.value = 'v2'
            return Promise.resolve()
          },
          commit: (staged) => {
            commitCalls += 1
            liveState = staged.value
            return Promise.resolve()
          },
          discard: () => {
            discardCalls += 1
            return Promise.resolve()
          },
        },
      },
      (_worktreeDir, context) => {
        liveDuringEval = liveState
        const stagedData = context.stagedData as { readonly value: string } | undefined
        stagedDuringEval = stagedData?.value ?? ''
        return Promise.resolve(PASSING_EVAL)
      },
    )

    expect(passed.status).toBe('applied')
    expect(liveDuringEval).toBe('v1')
    expect(stagedDuringEval).toBe('v2')
    expect(liveState).toBe('v2')
    expect(commitCalls).toBe(1)
    expect(discardCalls).toBe(1)

    // 2. Regression discards the staged candidate and leaves live state at v2.
    commitCalls = 0
    discardCalls = 0
    liveDuringEval = ''
    const regressed = await runner.run(
      {
        id: 'staged-regress',
        title: 'Staged data mutation regresses',
        edits: [],
        dataMutation: {
          stage: () => Promise.resolve({ value: liveState }),
          apply: (staged) => {
            staged.value = 'broken'
            return Promise.resolve()
          },
          commit: (staged) => {
            commitCalls += 1
            liveState = staged.value
            return Promise.resolve()
          },
          discard: () => {
            discardCalls += 1
            return Promise.resolve()
          },
        },
      },
      () => {
        liveDuringEval = liveState
        return Promise.resolve({
          passed: true,
          baselineScore: 1,
          candidateScore: 0.25,
          regressions: [],
        })
      },
    )

    expect(regressed.status).toBe('rolled-back')
    expect(liveDuringEval).toBe('v2')
    expect(liveState).toBe('v2')
    expect(commitCalls).toBe(0)
    expect(discardCalls).toBe(1)

    // 3. Evaluation throw discards the staged candidate and leaves live state unchanged.
    commitCalls = 0
    discardCalls = 0
    await expect(runner.run(
      {
        id: 'staged-eval-throw',
        title: 'Evaluation crashes',
        edits: [],
        dataMutation: {
          stage: () => Promise.resolve({ value: liveState }),
          apply: (staged) => {
            staged.value = 'uncommitted'
            return Promise.resolve()
          },
          commit: (staged) => {
            commitCalls += 1
            liveState = staged.value
            return Promise.resolve()
          },
          discard: () => {
            discardCalls += 1
            return Promise.resolve()
          },
        },
      },
      () => Promise.reject(new Error('evaluation crashed')),
    )).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_EVAL_FAILED' })
    expect(liveState).toBe('v2')
    expect(commitCalls).toBe(0)
    expect(discardCalls).toBe(1)

    // 4. Commit throw discards the staged candidate and surfaces SELF_IMPROVE_COMMIT_FAILED.
    discardCalls = 0
    await expect(runner.run(
      {
        id: 'staged-commit-throw',
        title: 'Commit crashes',
        edits: [],
        dataMutation: {
          stage: () => Promise.resolve({ value: liveState }),
          apply: (staged) => {
            staged.value = 'v3'
            return Promise.resolve()
          },
          commit: () => Promise.reject(new Error('commit failed')),
          discard: () => {
            discardCalls += 1
            return Promise.resolve()
          },
        },
      },
      () => Promise.resolve(PASSING_EVAL),
    )).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_COMMIT_FAILED' })
    expect(liveState).toBe('v2')
    expect(discardCalls).toBe(1)

    // 5. Combining edits with dataMutation is rejected fail-closed before any live change.
    let combinedMutationCalled = false
    await expect(runner.run(
      {
        id: 'combined-edits-and-mutation',
        title: 'Combined proposal must be rejected',
        edits: [{ path: 'playbooks/site.json', content: '{"v":9}\n' }],
        dataMutation: {
          stage: () => {
            combinedMutationCalled = true
            return Promise.resolve({ value: liveState })
          },
          apply: () => Promise.resolve(),
          commit: () => Promise.resolve(),
        },
      },
      () => Promise.resolve(PASSING_EVAL),
    )).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_INVALID_PROPOSAL' })
    expect(combinedMutationCalled).toBe(false)
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":1}\n')
  })

  it('maps stage, evaluate, verify, and commit failures to typed HarnessError codes while preserving HarnessErrors', async () => {
    let applyCalls = 0
    let commitCalls = 0
    let discardCalls = 0

    // Stage failure -> SELF_IMPROVE_STAGE_FAILED, no apply/evaluate/commit.
    await expect(evaluateDataMutation({
      id: 'edm-stage-fail',
      title: 'Stage fails',
      mutation: {
        stage: () => Promise.reject(new Error('stage failed')),
        apply: () => {
          applyCalls += 1
          return Promise.resolve()
        },
        commit: () => {
          commitCalls += 1
          return Promise.resolve()
        },
        discard: () => {
          discardCalls += 1
          return Promise.resolve()
        },
      },
      evaluate: () => Promise.resolve(PASSING_EVAL),
    })).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_STAGE_FAILED' })
    expect(applyCalls).toBe(0)
    expect(commitCalls).toBe(0)
    expect(discardCalls).toBe(0)

    // A HarnessError thrown by evaluate is propagated unchanged after discarding staged state.
    const typedEvalError = new SelfImproveError('typed evaluation failure', 'SELF_IMPROVE_EVAL_FAILED')
    let caughtEval: unknown
    try {
      await evaluateDataMutation({
        id: 'edm-typed-eval',
        title: 'Typed eval failure',
        mutation: {
          stage: () => Promise.resolve({ value: 'staged' }),
          apply: () => Promise.resolve(),
          commit: () => Promise.resolve(),
          discard: () => {
            discardCalls += 1
            return Promise.resolve()
          },
        },
        evaluate: () => Promise.reject(typedEvalError),
      })
    } catch (error) {
      caughtEval = error
    }
    expect(caughtEval).toBe(typedEvalError)
    expect(discardCalls).toBe(1)

    // Commit failure -> SELF_IMPROVE_COMMIT_FAILED after discarding staged state.
    await expect(evaluateDataMutation({
      id: 'edm-commit-fail',
      title: 'Commit fails',
      mutation: {
        stage: () => Promise.resolve({ value: 'staged' }),
        apply: () => Promise.resolve(),
        commit: () => Promise.reject(new Error('commit failed')),
        discard: () => {
          discardCalls += 1
          return Promise.resolve()
        },
      },
      evaluate: () => Promise.resolve(PASSING_EVAL),
    })).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_COMMIT_FAILED' })
    expect(discardCalls).toBe(2)

    // A HarnessError thrown by commit is propagated unchanged after discarding staged state.
    const typedCommitError = new SelfImproveError('typed commit failure', 'SELF_IMPROVE_COMMIT_FAILED')
    await expect(evaluateDataMutation({
      id: 'edm-typed-commit',
      title: 'Typed commit failure',
      mutation: {
        stage: () => Promise.resolve({ value: 'staged' }),
        apply: () => Promise.resolve(),
        commit: () => Promise.reject(typedCommitError),
        discard: () => {
          discardCalls += 1
          return Promise.resolve()
        },
      },
      evaluate: () => Promise.resolve(PASSING_EVAL),
    })).rejects.toBe(typedCommitError)
    expect(discardCalls).toBe(3)
  })

  it('recovers uncommitted partial live file transactions on service startup and prunes orphans', async () => {
    const repoRoot = await createDataRoot({
      'playbooks/a.json': '{"v":"old-a"}\n',
      'playbooks/b.json': '{"v":"old-b"}\n',
    })
    const journalDir = fileJournalDir(repoRoot)
    const edits = [
      { normalizedPath: 'playbooks/a.json', content: '{"v":"new-a"}\n', delete: false },
      { normalizedPath: 'playbooks/b.json', content: '{"v":"new-b"}\n', delete: false },
      { normalizedPath: 'playbooks/c.json', content: '{"v":"new-c"}\n', delete: false },
    ] as const

    // Simulate a crash after the journal was written and only the first live write landed.
    const pending = await beginFileTransaction({
      repoRoot,
      journalDir,
      proposalId: 'crash-mid-apply',
      edits,
    })
    await applyFileEdits(repoRoot, edits.slice(0, 1))
    expect(await readFile(join(repoRoot, 'playbooks/a.json'), 'utf8')).toBe('{"v":"new-a"}\n')
    expect(await readFile(join(repoRoot, 'playbooks/b.json'), 'utf8')).toBe('{"v":"old-b"}\n')
    expect(await journalEntries(repoRoot)).toContain(`${pending.transactionId}.json`)

    // Next startup recovers the journal before the service is available.
    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
    })
    await ctx.plugin(SelfImproveService, { repoRoot })
    expect(await readFile(join(repoRoot, 'playbooks/a.json'), 'utf8')).toBe('{"v":"old-a"}\n')
    expect(await readFile(join(repoRoot, 'playbooks/b.json'), 'utf8')).toBe('{"v":"old-b"}\n')
    await expect(access(join(repoRoot, 'playbooks/c.json'))).rejects.toThrow()
    expect(await journalEntries(repoRoot)).toEqual([])

    // Orphan backup directories past the descriptor commit point are pruned without touching live files.
    await mkdir(journalDir, { recursive: true })
    const orphanDir = join(journalDir, 'txn-1-0123456789abcdef.backup')
    await mkdir(orphanDir, { recursive: true })
    await writeFile(join(orphanDir, 'backup-0.bin'), 'superseded')
    expect(await recoverPendingFileTransactions(journalDir, repoRoot)).toEqual([])
    await expect(access(orphanDir)).rejects.toThrow()
    expect(await readFile(join(repoRoot, 'playbooks/a.json'), 'utf8')).toBe('{"v":"old-a"}\n')
  })

  it('fails loudly on corrupt backups or descriptors without partially restoring live files', async () => {
    const repoRoot = await createDataRoot({ 'playbooks/site.json': '{"v":1}\n' })
    const journalDir = fileJournalDir(repoRoot)
    const pending = await beginFileTransaction({
      repoRoot,
      journalDir,
      proposalId: 'corrupt-backup',
      edits: [{ normalizedPath: 'playbooks/site.json', content: '{"v":2}\n', delete: false }],
    })
    await applyFileTransaction(pending)
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":2}\n')

    // Tamper with the checksummed backup; recovery must refuse and retain the journal.
    const backupNames = await readdir(pending.backupDir)
    expect(backupNames).toHaveLength(1)
    const backupName = backupNames[0]
    if (backupName === undefined) throw new Error('expected a backup file')
    await writeFile(join(pending.backupDir, backupName), 'tampered-backup-bytes')

    const corruptCtx = new Context()
    onTestFinished(async () => {
      await corruptCtx.fiber.dispose()
    })
    await expect(corruptCtx.plugin(SelfImproveService, { repoRoot })).rejects.toMatchObject({
      name: 'SelfImproveError',
      code: 'SELF_IMPROVE_ROLLBACK_FAILED',
    })
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":2}\n')
    expect(await journalEntries(repoRoot)).toContain(`${pending.transactionId}.json`)

    // A malformed descriptor also fails startup loudly and leaves the descriptor for inspection.
    const malformedRoot = await createDataRoot({ 'playbooks/site.json': '{"v":1}\n' })
    const malformedJournalDir = fileJournalDir(malformedRoot)
    await mkdir(malformedJournalDir, { recursive: true })
    const malformedDescriptor = join(malformedJournalDir, 'txn-1-0123456789abcdef.json')
    await writeFile(malformedDescriptor, '{not json')
    const malformedCtx = new Context()
    onTestFinished(async () => {
      await malformedCtx.fiber.dispose()
    })
    await expect(malformedCtx.plugin(SelfImproveService, { repoRoot: malformedRoot })).rejects.toMatchObject({
      name: 'SelfImproveError',
      code: 'SELF_IMPROVE_RECOVERY_FAILED',
    })
    expect(await readFile(join(malformedRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":1}\n')
    await expect(access(malformedDescriptor)).resolves.toBeUndefined()
  })

  it('recovers a real hard-exited process crash during live commit on the next service startup', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'dsh-self-improve-crash-'))
    onTestFinished(async () => {
      await rm(parent, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    })
    const repoRoot = join(parent, 'data')
    const worktreeBaseDir = join(parent, 'worktrees')
    await mkdir(join(repoRoot, 'playbooks'), { recursive: true })
    const original = '{"v":1}\n'
    const candidate = '{"v":2}\n'
    await writeFile(join(repoRoot, 'playbooks/site.json'), original, 'utf8')

    const fixture = join(import.meta.dirname, 'fixtures', 'crash-during-commit.ts')
    const crashed = spawnSync(
      process.execPath,
      ['--import', 'tsx/esm', fixture, repoRoot, candidate, worktreeBaseDir],
      { encoding: 'utf8', timeout: 60_000 },
    )
    if (crashed.status !== 17) {
      throw new Error(`crash fixture exited with ${String(crashed.status)}: ${crashed.stdout}\n${crashed.stderr}`)
    }

    // The hard exit happened after the live write while the journal was still open.
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe(candidate)
    const entriesAfterCrash = await journalEntries(repoRoot)
    expect(entriesAfterCrash.some(name => name.endsWith('.json'))).toBe(true)

    // Next startup restores the pre-commit file and removes the journal before serving work.
    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
    })
    await ctx.plugin(SelfImproveService, { repoRoot })
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe(original)
    expect(await journalEntries(repoRoot)).toEqual([])

    const recoveredRun = await ctx.selfImprove.run(
      {
        id: 'after-crash-recovery',
        title: 'Apply data edit after recovery',
        edits: [{ path: 'playbooks/site.json', content: '{"v":3}\n' }],
      },
      () => Promise.resolve(PASSING_EVAL),
    )
    expect(recoveredRun.status).toBe('applied')
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":3}\n')
    expect(await journalEntries(repoRoot)).toEqual([])
  })

  it('serializes overlapping runs and startup recovery without rolling back an active live commit', async () => {
    const repoRoot = await createDataRoot({ 'playbooks/site.json': '{"v":1}\n' })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const firstRunner = new SelfImproveRunner({
      repoRoot,
      postApplyVerify: async () => {
        entered.resolve(undefined)
        await release.promise
      },
    })
    const first = firstRunner.run(
      {
        id: 'overlap-first',
        title: 'First overlapping proposal',
        edits: [{ path: 'playbooks/site.json', content: '{"v":2}\n' }],
      },
      () => Promise.resolve(PASSING_EVAL),
    )
    const serviceCtx = new Context()
    let secondEvalStarted = false
    let serviceStarted = false
    let second: Promise<Awaited<typeof first>> | undefined
    let service: Promise<void> | undefined
    try {
      await entered.promise
      expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":2}\n')

      second = new SelfImproveRunner({ repoRoot }).run(
        {
          id: 'overlap-second',
          title: 'Second overlapping proposal',
          edits: [{ path: 'playbooks/site.json', content: '{"v":3}\n' }],
        },
        () => {
          secondEvalStarted = true
          return Promise.resolve(PASSING_EVAL)
        },
      )
      service = Promise.resolve(serviceCtx.plugin(SelfImproveService, { repoRoot })).then(() => { serviceStarted = true })
      await new Promise<void>(resolveDelay => setTimeout(resolveDelay, 75))

      expect(secondEvalStarted).toBe(false)
      expect(serviceStarted).toBe(false)
      // Neither the contending run nor startup recovery may restore the active transaction's backups mid-flight.
      expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":2}\n')

      release.resolve(undefined)
      const [firstResult, secondResult] = await Promise.all([first, second])
      await service
      expect(firstResult.status).toBe('applied')
      expect(secondResult.status).toBe('applied')
      expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":3}\n')
      expect(await journalEntries(repoRoot)).toEqual([])
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([first, second ?? Promise.resolve(), service ?? Promise.resolve()])
      await serviceCtx.fiber.dispose()
    }
  })
})
