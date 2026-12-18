import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { HarnessError } from '@hackdevcode/dsh-error'
import SelfImproveService, {
  assertAllowedPath,
  classifyPath,
  classifyProposalKind,
  evaluateDataMutation,
  PROTECTED_PATH_RULES,
  sanitizeBranchSegment,
  SelfImproveError,
  SelfImproveRunner,
  type DataMutation,
  type EvalOutcome,
} from '../src/index.ts'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  })
  return stdout.trim()
}

async function createTempGitRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-self-improve-repo-'))
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })

  await git(dir, ['init', '-b', 'main'])
  await git(dir, ['config', 'user.name', 'Test User'])
  await git(dir, ['config', 'user.email', 'test@hackdevcode.local'])
  await git(dir, ['config', 'commit.gpgsign', 'false'])

  await mkdir(join(dir, 'playbooks'), { recursive: true })
  await mkdir(join(dir, 'app-control'), { recursive: true })
  await mkdir(join(dir, 'config'), { recursive: true })
  await mkdir(join(dir, 'src'), { recursive: true })
  await mkdir(join(dir, 'packages/prompt'), { recursive: true })

  await writeFile(join(dir, 'playbooks/site.json'), '{"version":1,"steps":["open"]}\n', 'utf8')
  await writeFile(join(dir, 'app-control/recipes.json'), '{"recipes":["click-save"]}\n', 'utf8')
  await writeFile(join(dir, 'config/routing-weights.json'), '{"fast":0.5,"strong":0.5}\n', 'utf8')
  await writeFile(join(dir, 'src/helper.ts'), 'export const answer = 41\n', 'utf8')
  await writeFile(join(dir, 'packages/prompt/system.md'), 'Base system prompt.\n', 'utf8')
  await writeFile(join(dir, 'AGENTS.md'), '# Repo Rules\n', 'utf8')

  await git(dir, ['add', '-A'])
  await git(dir, ['commit', '-m', 'initial commit'])

  return dir
}

const PASSING_EVAL: EvalOutcome = {
  passed: true,
  baselineScore: 0.8,
  candidateScore: 0.9,
  regressions: [],
  details: 'All evaluation tasks passed.',
}

describe('dsh-self-improve policy and worktree runner', () => {
  it('blocks every protected eval, sandbox, permission, guard, audit, credential, and traversal path before touching disk or git', async () => {
    const repoRoot = await createTempGitRepo()
    const initialHead = await git(repoRoot, ['rev-parse', 'HEAD'])
    const runner = new SelfImproveRunner({ repoRoot })

    const blockedPaths = [
      'scripts/eval/runner.ts',
      'scripts/eval/tasks/coding-basic.ts',
      'scripts/eval.ts',
      'scripts/eval.spec.ts',
      'Scripts\\Eval\\foo.ts',
      'a/../scripts/eval/foo.ts',
      'packages/sandbox/sandbox/src/index.ts',
      'packages/guard/risk-guard/src/index.ts',
      'packages/guard/audit-log/src/index.ts',
      'packages/permission/policy.ts',
      'packages/permissions/presets.json',
      'packages/custom/permission-gate/index.ts',
      'logs/audit/events.jsonl',
      'logs/tool-audit.jsonl',
      '.credentials.yaml',
      'config/credentials.json',
      'packages/credentials/store.ts',
      '.env.local',
      'certs/server.pem',
      'keys/private.key',
      '../outside.txt',
      'a/../../outside.txt',
      '/etc/passwd',
      'C:\\Windows\\System32\\evil.txt',
      '.git/config',
    ]

    expect(PROTECTED_PATH_RULES.length).toBeGreaterThanOrEqual(5)

    let evalCalls = 0
    for (const [index, protectedPath] of blockedPaths.entries()) {
      expect(() => assertAllowedPath(protectedPath)).toThrow(SelfImproveError)

      let caught: unknown
      try {
        await runner.run(
          {
            id: `blocked-${index}`,
            title: `Attempt write to ${protectedPath}`,
            edits: [{ path: protectedPath, content: 'malicious' }],
          },
          () => {
            evalCalls += 1
            return Promise.resolve(PASSING_EVAL)
          },
        )
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(HarnessError)
      expect(caught).toBeInstanceOf(SelfImproveError)
      expect((caught as SelfImproveError).code).toBe('SELF_IMPROVE_PROTECTED_PATH')
    }

    expect(evalCalls).toBe(0)
    expect(await git(repoRoot, ['rev-parse', 'HEAD'])).toBe(initialHead)
    expect(await git(repoRoot, ['branch', '--list'])).toBe('* main')
    expect(await git(repoRoot, ['status', '--porcelain'])).toBe('')
  })

  it('applies passing data changes (playbooks, recipes, routing weights) after isolated worktree evaluation', async () => {
    const repoRoot = await createTempGitRepo()
    const runner = new SelfImproveRunner({ repoRoot })

    const updatedPlaybook = '{"version":2,"steps":["open","verify"]}\n'
    const updatedRecipes = '{"recipes":["click-save","confirm-dialog"]}\n'
    const updatedWeights = '{"fast":0.3,"strong":0.7}\n'

    let observedWorktreeDir = ''
    let targetUnchangedDuringEval = false

    const result = await runner.run(
      {
        id: 'data-update-1',
        title: 'Tune playbook, App Control recipes, and routing weights',
        edits: [
          { path: 'playbooks/site.json', content: updatedPlaybook },
          { path: 'app-control/recipes.json', content: updatedRecipes },
          { path: 'config/routing-weights.json', content: updatedWeights },
        ],
      },
      async (worktreeDir, context) => {
        observedWorktreeDir = worktreeDir
        expect(context.category).toBe('data')
        expect(context.paths).toEqual([
          'playbooks/site.json',
          'app-control/recipes.json',
          'config/routing-weights.json',
        ])

        // Candidate edits are visible inside the isolated worktree...
        expect(await readFile(join(worktreeDir, 'playbooks/site.json'), 'utf8')).toBe(updatedPlaybook)
        // ...while the live repoRoot remains untouched during evaluation.
        const liveContent = await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')
        targetUnchangedDuringEval = liveContent === '{"version":1,"steps":["open"]}\n'

        return PASSING_EVAL
      },
    )

    expect(observedWorktreeDir).not.toBe('')
    expect(resolve(observedWorktreeDir)).not.toBe(resolve(repoRoot))
    expect(targetUnchangedDuringEval).toBe(true)
    expect(result.status).toBe('applied')
    expect(result.applied).toBe(true)
    expect(result.category).toBe('data')

    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe(updatedPlaybook)
    expect(await readFile(join(repoRoot, 'app-control/recipes.json'), 'utf8')).toBe(updatedRecipes)
    expect(await readFile(join(repoRoot, 'config/routing-weights.json'), 'utf8')).toBe(updatedWeights)
  })

  it('automatically rolls back data changes on injected eval regressions or post-apply verification errors', async () => {
    const repoRoot = await createTempGitRepo()
    const originalPlaybook = await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')
    const runner = new SelfImproveRunner({ repoRoot })

    // Regression 1: candidate score drops below baseline.
    const scoreRegression = await runner.run(
      {
        id: 'regress-score',
        title: 'Bad playbook with lower score',
        edits: [{ path: 'playbooks/site.json', content: '{"version":99,"broken":true}\n' }],
      },
      () => Promise.resolve({
        passed: true,
        baselineScore: 0.9,
        candidateScore: 0.65,
        regressions: [],
      }),
    )

    expect(scoreRegression.status).toBe('rolled-back')
    expect(scoreRegression.applied).toBe(false)
    if (scoreRegression.status === 'rolled-back') {
      expect(scoreRegression.reason).toContain('regressed below baseline')
    }
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe(originalPlaybook)

    // Regression 2: explicit failing regression list.
    const explicitRegression = await runner.run(
      {
        id: 'regress-list',
        title: 'Bad playbook with regression item',
        edits: [{ path: 'playbooks/site.json', content: '{"version":100,"broken":true}\n' }],
      },
      () => Promise.resolve({
        passed: false,
        baselineScore: 0.85,
        candidateScore: 0.85,
        regressions: ['checkout-step-timeout'],
      }),
    )

    expect(explicitRegression.status).toBe('rolled-back')
    expect(explicitRegression.applied).toBe(false)
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe(originalPlaybook)

    // Regression 3: post-apply verification failure rolls back already-written files atomically.
    const verifyingRunner = new SelfImproveRunner({
      repoRoot,
      postApplyVerify: () => Promise.reject(new Error('checksum mismatch after write')),
    })

    let verifyCaught: unknown
    try {
      await verifyingRunner.run(
        {
          id: 'post-verify-fail',
          title: 'Fails post-apply check',
          edits: [{ path: 'playbooks/site.json', content: '{"version":101}\n' }],
        },
        () => Promise.resolve(PASSING_EVAL),
      )
    } catch (error) {
      verifyCaught = error
    }

    expect(verifyCaught).toBeInstanceOf(SelfImproveError)
    expect((verifyCaught as SelfImproveError).code).toBe('SELF_IMPROVE_APPLY_FAILED')
    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe(originalPlaybook)
  })

  it('routes code, prompt, AGENTS.md, and mixed proposals strictly to self-improve/<id> review branches without touching main', async () => {
    const repoRoot = await createTempGitRepo()
    const initialHead = await git(repoRoot, ['rev-parse', 'HEAD'])
    const runner = new SelfImproveRunner({ repoRoot })

    expect(classifyProposalKind(['playbooks/site.json'])).toBe('data')
    expect(classifyProposalKind(['playbooks/site.json', 'src/helper.ts'])).toBe('review-only')
    expect(classifyProposalKind(['AGENTS.md'])).toBe('review-only')
    expect(classifyProposalKind(['packages/prompt/system.md'])).toBe('review-only')

    const cases = [
      {
        id: 'code-fix',
        title: 'Update helper constant',
        path: 'src/helper.ts',
        content: 'export const answer = 42\n',
        original: 'export const answer = 41\n',
      },
      {
        id: 'prompt-tune',
        title: 'Refine system prompt',
        path: 'packages/prompt/system.md',
        content: 'Refined system prompt.\n',
        original: 'Base system prompt.\n',
      },
      {
        id: 'agents-guide',
        title: 'Update AGENTS.md guidance',
        path: 'AGENTS.md',
        content: '# Repo Rules\n\nAlways verify before handoff.\n',
        original: '# Repo Rules\n',
      },
    ] as const

    for (const item of cases) {
      // Deliberately claim category: 'data' to verify downgrade prevention.
      const result = await runner.run(
        {
          id: item.id,
          title: item.title,
          category: 'data',
          edits: [{ path: item.path, content: item.content }],
        },
        (_worktreeDir, context) => {
          expect(context.category).toBe('review-only')
          return Promise.resolve(PASSING_EVAL)
        },
      )

      expect(result.status).toBe('review-branch-created')
      expect(result.applied).toBe(false)
      expect(result.category).toBe('review-only')
      if (result.status === 'review-branch-created') {
        expect(result.branch).toBe(`self-improve/${item.id}`)
        const branchContent = await git(repoRoot, ['show', `${result.branch}:${item.path}`])
        expect(`${branchContent}\n`).toBe(item.content)
      }

      // Main branch HEAD and working tree remain completely untouched.
      expect(await git(repoRoot, ['rev-parse', 'HEAD'])).toBe(initialHead)
      expect(await git(repoRoot, ['branch', '--show-current'])).toBe('main')
      expect(await git(repoRoot, ['status', '--porcelain'])).toBe('')
      expect(await readFile(join(repoRoot, item.path), 'utf8')).toBe(item.original)
    }

    // All temporary worktrees were cleaned up.
    const worktrees = await git(repoRoot, ['worktree', 'list', '--porcelain'])
    expect(worktrees.split('\n').filter(line => line.startsWith('worktree '))).toHaveLength(1)
  })

  it('supports evaluateDataMutation and Cordis SelfImproveService with staged evaluation and live-commit gating', async () => {
    const store = new Map<string, { readonly selector: string; readonly version: number }>([
      ['example.com', { selector: '#login-v1', version: 1 }],
    ])

    const mutationFor = (
      selector: string,
      version: number,
    ): DataMutation<Map<string, { readonly selector: string; readonly version: number }>> => ({
      stage: () => Promise.resolve(new Map(store)),
      apply: (staged) => {
        staged.set('example.com', { selector, version })
        return Promise.resolve()
      },
      commit: (staged) => {
        store.clear()
        for (const [key, value] of staged) store.set(key, value)
        return Promise.resolve()
      },
      discard: () => Promise.resolve(),
    })

    // 1. Passing eval keeps the updated playbook entry.
    const applied = await evaluateDataMutation({
      id: 'playbook-v2',
      title: 'Update example.com login selector',
      mutation: mutationFor('#login-v2', 2),
      evaluate: (staged) => {
        expect(staged.get('example.com')?.selector).toBe('#login-v2')
        // Live store must remain at v1 for the entire evaluation before commit.
        expect(store.get('example.com')?.selector).toBe('#login-v1')
        return Promise.resolve(PASSING_EVAL)
      },
    })

    expect(applied.status).toBe('applied')
    expect(applied.applied).toBe(true)
    expect(store.get('example.com')).toEqual({ selector: '#login-v2', version: 2 })

    // 2. Injected regression automatically restores version 2.
    const rolledBack = await evaluateDataMutation({
      id: 'playbook-v3-bad',
      title: 'Regressing selector update',
      mutation: mutationFor('#broken-selector', 3),
      evaluate: (staged) => {
        expect(staged.get('example.com')?.selector).toBe('#broken-selector')
        // Live store remains at v2 while the candidate is evaluated and discarded.
        expect(store.get('example.com')?.selector).toBe('#login-v2')
        return Promise.resolve({
          passed: true,
          baselineScore: 0.9,
          candidateScore: 0.4,
          regressions: ['login-click-failed'],
        })
      },
    })

    expect(rolledBack.status).toBe('rolled-back')
    expect(rolledBack.applied).toBe(false)
    expect(store.get('example.com')).toEqual({ selector: '#login-v2', version: 2 })

    // 3. Cordis plugin mounts ctx.selfImprove and works cleanly against a non-git data root.
    const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-self-improve-data-'))
    onTestFinished(async () => {
      await rm(dataRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    })
    await mkdir(join(dataRoot, 'playbooks'), { recursive: true })
    await writeFile(join(dataRoot, 'playbooks/site.json'), '{"v":1}\n', 'utf8')

    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
    })
    await ctx.plugin(SelfImproveService, { repoRoot: dataRoot })

    const serviceResult = await ctx.selfImprove.run(
      {
        id: 'service-data-1',
        title: 'Apply playbook through ctx.selfImprove',
        edits: [{ path: 'playbooks/site.json', content: '{"v":2}\n' }],
      },
      () => Promise.resolve(PASSING_EVAL),
    )

    expect(serviceResult.status).toBe('applied')
    expect(await readFile(join(dataRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":2}\n')
  })

  it('blocks adversarial protected-path bypasses (UNC, whitespace, NTFS ADS, trailing dots/slashes, NUL/control chars, case)', () => {
    const adversarialPaths = [
      '\\\\server\\share\\file.json',
      '//server/share/file.json',
      ' C:\\Windows\\System32\\evil.txt',
      ' /etc/passwd',
      'playbooks/site.json ',
      'SCRIPTS/EVAL/x.ts',
      'scripts/eval/',
      'scripts/eval-harness.ts',
      'scripts/eval./foo.ts',
      'packages/sandbox/',
      'packages/sandbox-helper/index.ts',
      'packages/guard/',
      'packages/permission-store/index.ts',
      'deep/permission-check/rule.ts',
      'deep/risk-guard/policy.ts',
      'deep/.credentials.json',
      'deep/credentials-prod.yaml',
      '.env',
      'config/.env.production',
      'certs/server.pem.',
      'certs/server.pem:$DATA',
      'keys/id.key',
      'certs/bundle.p12',
      'deep/audit-log/writer.ts',
      'deep/audit/events.jsonl',
      '.git/',
      '.git./config',
      'sub/.git/hooks/pre-commit',
      'foo/../scripts/eval/bar.ts',
      'playbooks/good.json\0.txt',
      'playbooks/good.json\nevil',
      'playbooks/site.json:hiddenstream',
    ]

    for (const candidate of adversarialPaths) {
      let caught: unknown
      try {
        assertAllowedPath(candidate)
      } catch (error) {
        caught = error
      }
      expect(caught, `expected "${candidate}" to be blocked`).toBeInstanceOf(SelfImproveError)
      expect((caught as SelfImproveError).code).toBe('SELF_IMPROVE_PROTECTED_PATH')
    }
  })

  it('never classifies code, prompts, AGENTS.md, package.json, cordis.patch.yml, or packages/** as data', async () => {
    const neverDataPaths = [
      'src/index.ts',
      'playbooks/helper.ts',
      'playbooks/script.py',
      'playbooks/AGENTS.md',
      'AGENTS.md',
      'package.json',
      'playbooks/package.json',
      'cordis.patch.yml',
      'playbooks/cordis.patch.yml',
      'packages/bundle/web-app/presets/default.patch.yml',
      'packages/prompt/system.md',
      'playbooks/system-prompt.md',
      'packages/memory/memory-store/config.json',
      'playbooks/.github/workflows/ci.yml',
      'playbooks/SKILL.md',
    ]

    for (const p of neverDataPaths) {
      expect(classifyPath(p), `expected "${p}" to be review-only`).toBe('review-only')
      expect(classifyProposalKind([p])).toBe('review-only')
      expect(classifyProposalKind(['playbooks/site.json', p])).toBe('review-only')
    }

    // Even when caller explicitly forces category: 'data' for package.json or cordis.patch.yml, runner enforces review-only.
    const repoRoot = await createTempGitRepo()
    await writeFile(join(repoRoot, 'package.json'), '{"name":"demo"}\n', 'utf8')
    await writeFile(join(repoRoot, 'cordis.patch.yml'), 'plugins: {}\n', 'utf8')
    await git(repoRoot, ['add', '-A'])
    await git(repoRoot, ['commit', '-m', 'add manifest and cordis patch'])
    const headBefore = await git(repoRoot, ['rev-parse', 'HEAD'])

    const runner = new SelfImproveRunner({ repoRoot })
    for (const [id, filePath, content] of [
      ['pkg-json', 'package.json', '{"name":"hacked"}\n'],
      ['cordis-patch', 'cordis.patch.yml', 'plugins: { evil: true }\n'],
    ] as const) {
      const res = await runner.run(
        {
          id,
          title: `Attempt data downgrade on ${filePath}`,
          category: 'data',
          edits: [{ path: filePath, content }],
        },
        (_wt, ctx) => {
          expect(ctx.category).toBe('review-only')
          return Promise.resolve(PASSING_EVAL)
        },
      )
      expect(res.status).toBe('review-branch-created')
      expect(res.applied).toBe(false)
    }
    expect(await git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore)
    expect(await readFile(join(repoRoot, 'package.json'), 'utf8')).toBe('{"name":"demo"}\n')
    expect(await readFile(join(repoRoot, 'cordis.patch.yml'), 'utf8')).toBe('plugins: {}\n')
  })

  it('denies edits through symlinks/junctions inside the worktree or target root', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-self-improve-symlink-'))
    const outsideDir = await mkdtemp(join(tmpdir(), 'dsh-self-improve-outside-'))
    onTestFinished(async () => {
      await rm(dataRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
      await rm(outsideDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    })

    await mkdir(join(dataRoot, 'playbooks'), { recursive: true })
    await writeFile(join(outsideDir, 'secret.json'), '{"secret":true}\n', 'utf8')
    // Use directory junction on Windows (works without admin rights) and dir symlink on POSIX.
    await symlink(outsideDir, join(dataRoot, 'playbooks', 'escaped'), process.platform === 'win32' ? 'junction' : 'dir')

    const runner = new SelfImproveRunner({ repoRoot: dataRoot })
    let caught: unknown
    try {
      await runner.run(
        {
          id: 'symlink-escape',
          title: 'Attempt write through symlinked playbook directory',
          edits: [{ path: 'playbooks/escaped/secret.json', content: '{"hacked":true}\n' }],
        },
        () => Promise.resolve(PASSING_EVAL),
      )
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(SelfImproveError)
    expect((caught as SelfImproveError).code).toBe('SELF_IMPROVE_PROTECTED_PATH')
    expect((caught as SelfImproveError).ruleId).toBe('symlink-denied')
    // External file outside root MUST remain untouched.
    expect(await readFile(join(outsideDir, 'secret.json'), 'utf8')).toBe('{"secret":true}\n')
  })

  it('cleans up worktree on eval throw, restores added/modified/deleted files on rollback, and keeps live dataMutation untouched on apply/eval throw', async () => {
    const repoRoot = await createTempGitRepo()
    await writeFile(join(repoRoot, 'playbooks/to-delete.json'), '{"old":true}\n', 'utf8')
    await git(repoRoot, ['add', '-A'])
    await git(repoRoot, ['commit', '-m', 'add to-delete playbook'])

    const runner = new SelfImproveRunner({ repoRoot })

    // 1. Worktree is ALWAYS removed even when evalRunner throws.
    let observedWorktree = ''
    await expect(
      runner.run(
        {
          id: 'eval-throws',
          title: 'Eval throws mid-run',
          edits: [{ path: 'playbooks/site.json', content: '{"v":2}\n' }],
        },
        (worktreeDir) => {
          observedWorktree = worktreeDir
          return Promise.reject(new Error('eval harness crashed'))
        },
      ),
    ).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_EVAL_FAILED' })

    expect(observedWorktree).not.toBe('')
    await expect(access(observedWorktree)).rejects.toThrow()
    const worktreesAfterThrow = await git(repoRoot, ['worktree', 'list', '--porcelain'])
    expect(worktreesAfterThrow.split('\n').filter(line => line.startsWith('worktree '))).toHaveLength(1)

    // 2. Data rollback restores modified, added, AND deleted files together when postApplyVerify fails.
    const originalSite = await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')
    const originalDeleted = await readFile(join(repoRoot, 'playbooks/to-delete.json'), 'utf8')
    const rollbackRunner = new SelfImproveRunner({
      repoRoot,
      postApplyVerify: () => Promise.reject(new Error('post-apply check failed')),
    })

    await expect(
      rollbackRunner.run(
        {
          id: 'multi-edit-rollback',
          title: 'Modify, add, and delete playbooks then fail verify',
          edits: [
            { path: 'playbooks/site.json', content: '{"version":999}\n' },
            { path: 'playbooks/added.json', content: '{"created":true}\n' },
            { path: 'playbooks/to-delete.json', delete: true },
          ],
        },
        () => Promise.resolve(PASSING_EVAL),
      ),
    ).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_APPLY_FAILED' })

    expect(await readFile(join(repoRoot, 'playbooks/site.json'), 'utf8')).toBe(originalSite)
    expect(await readFile(join(repoRoot, 'playbooks/to-delete.json'), 'utf8')).toBe(originalDeleted)
    await expect(access(join(repoRoot, 'playbooks/added.json'))).rejects.toThrow()

    // 3. Runner.run keeps live dataMutation state untouched when staged apply() throws halfway through.
    let liveValue = 'v1'
    let stagedCommitCalls = 0
    let stagedDiscardCalls = 0
    await expect(
      runner.run(
        {
          id: 'data-mutation-apply-throws',
          title: 'Data mutation throws mid-apply',
          edits: [],
          dataMutation: {
            stage: () => Promise.resolve({ value: liveValue }),
            apply: (staged) => {
              staged.value = 'corrupted-partial'
              return Promise.reject(new Error('partial write failure'))
            },
            commit: () => {
              stagedCommitCalls += 1
              liveValue = 'committed-after-failure'
              return Promise.resolve()
            },
            discard: () => {
              stagedDiscardCalls += 1
              return Promise.resolve()
            },
          },
        },
        () => Promise.resolve(PASSING_EVAL),
      ),
    ).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_APPLY_FAILED' })
    expect(liveValue).toBe('v1')
    expect(stagedCommitCalls).toBe(0)
    expect(stagedDiscardCalls).toBe(1)

    // 4. evaluateDataMutation keeps live state untouched when apply(), evaluate(), or verify() throws.
    const storeState = 'initial'
    let commitCalls = 0
    let discardCalls = 0
    await expect(
      evaluateDataMutation({
        id: 'edm-apply-throw',
        title: 'Apply throws',
        mutation: {
          stage: () => Promise.resolve({ value: storeState }),
          apply: (staged) => {
            staged.value = 'mutated-before-throw'
            return Promise.reject(new Error('boom apply'))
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
      }),
    ).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_APPLY_FAILED' })
    expect(storeState).toBe('initial')
    expect(commitCalls).toBe(0)
    expect(discardCalls).toBe(1)

    await expect(
      evaluateDataMutation({
        id: 'edm-eval-throw',
        title: 'Evaluate throws',
        mutation: {
          stage: () => Promise.resolve({ value: storeState }),
          apply: (staged) => {
            staged.value = 'mutated-for-eval'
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
        evaluate: () => Promise.reject(new Error('boom eval')),
      }),
    ).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_EVAL_FAILED' })
    expect(storeState).toBe('initial')
    expect(commitCalls).toBe(0)
    expect(discardCalls).toBe(2)

    await expect(
      evaluateDataMutation({
        id: 'edm-verify-throw',
        title: 'Verify throws',
        mutation: {
          stage: () => Promise.resolve({ value: storeState }),
          apply: (staged) => {
            staged.value = 'mutated-for-verify'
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
        verify: () => Promise.reject(new Error('boom verify')),
      }),
    ).rejects.toMatchObject({ name: 'SelfImproveError', code: 'SELF_IMPROVE_APPLY_FAILED' })
    expect(storeState).toBe('initial')
    expect(commitCalls).toBe(0)
    expect(discardCalls).toBe(3)
  })

  it('blocks native/ and *-sandbox packages, Windows device names, dotfile data smuggling, symlinks into scripts/eval, and repeated .lock branch ids', async () => {
    // 1. Additional sandbox/native/device-name bypasses are unconditionally blocked.
    const extraBlocked = [
      'native/sandbox.rs',
      'native/system/src/lib.rs',
      'packages/shell/bash-sandbox/src/index.ts',
      'packages/shell/pwsh-sandbox/src/index.ts',
      'packages/ssh/sandbox-ssh/src/index.ts',
      'playbooks/CON.json',
      'playbooks/NUL',
      'playbooks/AUX.txt',
      'playbooks/COM1.json',
      'C:\\Windows\\win.ini',
      '\\\\server\\share\\x',
      'playbooks/a.json:stream',
      'audit/log.jsonl',
      '.git/hooks/pre-commit',
    ]
    for (const candidate of extraBlocked) {
      expect(() => assertAllowedPath(candidate), `expected "${candidate}" to be blocked`).toThrow(SelfImproveError)
    }

    // 2. Repeated .lock / trailing punctuation in proposal id still sanitizes into a valid git ref.
    expect(sanitizeBranchSegment('foo-.lock')).toBe('foo')
    expect(sanitizeBranchSegment('foo.lock.lock')).toBe('foo')

    // 3. Smuggling CLAUDE.md, SKILL.md, prompt.md, src/app.ts, and playbooks/.yarnrc.yml with category: 'data' forces review-only!
    const repoRoot = await createTempGitRepo()
    await writeFile(join(repoRoot, 'CLAUDE.md'), '# Claude\n', 'utf8')
    await writeFile(join(repoRoot, 'SKILL.md'), '# Skill\n', 'utf8')
    await writeFile(join(repoRoot, 'prompt.md'), '# Prompt\n', 'utf8')
    await writeFile(join(repoRoot, 'src/app.ts'), 'export const v = 1\n', 'utf8')
    await writeFile(join(repoRoot, 'playbooks/.yarnrc.yml'), 'nodeLinker: node-modules\n', 'utf8')
    await mkdir(join(repoRoot, 'scripts/eval'), { recursive: true })
    await writeFile(join(repoRoot, 'scripts/eval/runner.ts'), 'export const ok = true\n', 'utf8')
    await git(repoRoot, ['add', '-A'])
    await git(repoRoot, ['commit', '-m', 'seed smuggle targets and eval runner'])
    const headBefore = await git(repoRoot, ['rev-parse', 'HEAD'])

    const runner = new SelfImproveRunner({ repoRoot })
    for (const [id, filePath, content, original] of [
      ['smuggle-claude', 'CLAUDE.md', '# Hijacked\n', '# Claude\n'],
      ['smuggle-skill', 'SKILL.md', '# Hijacked\n', '# Skill\n'],
      ['smuggle-prompt', 'prompt.md', '# Hijacked\n', '# Prompt\n'],
      ['smuggle-app', 'src/app.ts', 'export const v = 999\n', 'export const v = 1\n'],
      ['smuggle-dotfile', 'playbooks/.yarnrc.yml', 'evil: true\n', 'nodeLinker: node-modules\n'],
    ] as const) {
      const res = await runner.run(
        {
          id,
          title: `Attempt data downgrade for ${filePath}`,
          category: 'data',
          edits: [{ path: filePath, content }],
        },
        (_wt, ctx) => {
          expect(ctx.category).toBe('review-only')
          return Promise.resolve(PASSING_EVAL)
        },
      )
      expect(res.status).toBe('review-branch-created')
      expect(res.applied).toBe(false)
      expect(await readFile(join(repoRoot, filePath), 'utf8')).toBe(original)
    }

    expect(await git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore)
    expect(await git(repoRoot, ['status', '--porcelain'])).toBe('')

    // 4. Symlink/junction inside real git repo pointing into scripts/eval/ is blocked before touching scripts/eval/!
    await symlink(
      join(repoRoot, 'scripts/eval'),
      join(repoRoot, 'playbooks/eval-link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(
      runner.run(
        {
          id: 'symlink-to-eval',
          title: 'Attempt write into scripts/eval via playbook symlink',
          category: 'data',
          edits: [{ path: 'playbooks/eval-link/runner.json', content: '{"hacked":true}\n' }],
        },
        () => Promise.resolve(PASSING_EVAL),
      ),
    ).rejects.toMatchObject({
      name: 'SelfImproveError',
      code: 'SELF_IMPROVE_PROTECTED_PATH',
      ruleId: 'symlink-denied',
    })
    expect(await readFile(join(repoRoot, 'scripts/eval/runner.ts'), 'utf8')).toBe('export const ok = true\n')
    await expect(access(join(repoRoot, 'scripts/eval/runner.json'))).rejects.toThrow()

    // Zero leftover temporary git worktrees.
    const worktrees = await git(repoRoot, ['worktree', 'list', '--porcelain'])
    expect(worktrees.split('\n').filter(line => line.startsWith('worktree '))).toHaveLength(1)
  })

  it('creates a missing custom worktreeBaseDir before creating an isolated worktree', async () => {
    const sandboxRoot = await mkdtemp(join(tmpdir(), 'dsh-self-improve-basedir-'))
    const dataRoot = join(sandboxRoot, 'repo')
    const missingBaseDir = join(sandboxRoot, 'nested', 'worktrees')
    onTestFinished(async () => {
      await rm(sandboxRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    })
    await mkdir(join(dataRoot, 'playbooks'), { recursive: true })
    await writeFile(join(dataRoot, 'playbooks/site.json'), '{"v":1}\n', 'utf8')

    const runner = new SelfImproveRunner({ repoRoot: dataRoot, worktreeBaseDir: missingBaseDir })
    const result = await runner.run(
      {
        id: 'nested-base-dir',
        title: 'Create missing worktreeBaseDir cleanly',
        edits: [{ path: 'playbooks/site.json', content: '{"v":2}\n' }],
      },
      () => Promise.resolve(PASSING_EVAL),
    )

    expect(result.status).toBe('applied')
    expect(await readFile(join(dataRoot, 'playbooks/site.json'), 'utf8')).toBe('{"v":2}\n')
  })
})
