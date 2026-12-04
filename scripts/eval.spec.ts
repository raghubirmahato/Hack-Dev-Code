import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runTask, sumUsage, type RunOptions } from './eval/runner.ts'
import { renderSummary, summarize } from './eval/scorecard.ts'
import { prepareSubmission } from './eval/swesweep.ts'
import { codingBasic } from './eval/tasks/coding-basic.ts'
import type { EvalResult } from './eval/types.ts'

/** A reference solution for each `coding-basic` task, proving every task can pass. */
const SOLUTIONS: Record<string, Record<string, string>> = {
  'fix-add': { 'add.js': 'function add(a, b) {\n  return a + b\n}\nmodule.exports = { add }\n' },
  'pagination-off-by-one': {
    'paginate.js': 'function paginate(items, page, size) {\n  const start = (page - 1) * size\n  return items.slice(start, start + size)\n}\nfunction pageCount(count, size) {\n  return Math.ceil(count / size)\n}\nmodule.exports = { paginate, pageCount }\n',
  },
  'implement-slugify': {
    'slugify.js': "function slugify(title) {\n  return title.normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')\n}\nmodule.exports = { slugify }\n",
  },
  'rename-across-files': {
    'lib/money.js': 'function dollarsToCents(amount) {\n  return Math.round(amount * 100)\n}\nmodule.exports = { dollarsToCents }\n',
    'lib/cart.js': "const { dollarsToCents } = require('./money.js')\n\nfunction total(prices) {\n  return prices.reduce((sum, price) => sum + dollarsToCents(price), 0)\n}\nmodule.exports = { total }\n",
    'index.js': "const { total } = require('./lib/cart.js')\nconst { dollarsToCents } = require('./lib/money.js')\nconsole.log(total([1.1, 2.2]), dollarsToCents(0.5))\n",
  },
  'cli-flag': {
    'greet.js': "const args = process.argv.slice(2)\nconst shout = args.includes('--shout')\nconst name = args.find(arg => arg !== '--shout') ?? 'world'\nconst text = `Hello, ${name}!`\nconsole.log(shout ? text.toUpperCase() : text)\n",
  },
}

/** A stand-in for the CLI: writes the files in FAKE_FILES into its working directory and prints `--json` events. */
const FAKE_CLI = `
const { mkdirSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
for (const [path, content] of Object.entries(JSON.parse(process.env.FAKE_FILES || '{}'))) {
  const target = join(process.cwd(), ...path.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}
const line = event => process.stdout.write(JSON.stringify(event) + '\\n')
line({ type: 'session', sessionId: 'fake', cwd: process.cwd() })
line({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 60 } })
line({ type: 'status', phase: 'step_end', turn: 1, step: 2, usage: { inputTokens: 50, outputTokens: 5 } })
const failure = process.env.FAKE_ERROR ? { kind: 'error', error: { message: process.env.FAKE_ERROR, code: 'PI_AI_ERROR' } } : null
line({ type: 'final', sessionId: 'fake', reason: failure, text: process.argv.at(-1) })
process.exit(Number(process.env.FAKE_EXIT || 0))
`

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 })
})

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hackdev-eval-spec-'))
  roots.push(root)
  return root
}

async function options(files: Record<string, string>, exit = 0, error = ''): Promise<RunOptions> {
  const root = await scratch()
  const cli = join(root, 'fake-cli.cjs')
  await writeFile(cli, FAKE_CLI)
  return { cli: [process.execPath, cli], patches: [], scratch: join(root, 'runs'), timeoutMs: 30_000, env: { FAKE_FILES: JSON.stringify(files), FAKE_EXIT: String(exit), FAKE_ERROR: error } }
}

describe('coding-basic tasks', () => {
  for (const task of codingBasic) {
    it(`${task.id}: fails before the fix and passes with the reference solution`, async () => {
      const dir = await scratch()
      const write = async (files: Record<string, string>) => {
        for (const [path, content] of Object.entries(files)) {
          const target = join(dir, ...path.split('/'))
          await mkdir(dirname(target), { recursive: true })
          await writeFile(target, content)
        }
      }
      const check = () => spawnSync(process.execPath, task.check.slice(1), { cwd: dir, encoding: 'utf8' })
      await write(task.files)
      expect(check().status).not.toBe(0)
      const solution = SOLUTIONS[task.id]
      expect(solution, `no reference solution for ${task.id}`).toBeDefined()
      await write(solution!)
      const after = check()
      expect(after.status, after.stderr).toBe(0)
    })
  }

  it('has unique ids and protects the files its check reads', () => {
    expect(new Set(codingBasic.map(task => task.id)).size).toBe(codingBasic.length)
    for (const task of codingBasic) expect(task.protectedFiles).toContain(task.check.at(-1))
  })
})

describe('runTask', () => {
  const task = codingBasic.find(entry => entry.id === 'fix-add')!

  it('passes a fixed workspace and sums the usage the run reported', async () => {
    const result = await runTask(task, 'single', await options(SOLUTIONS['fix-add']!))
    expect(result).toMatchObject({ task: 'fix-add', mode: 'single', passed: true, reason: 'passed', agentExit: 0 })
    expect(result.usage).toEqual({ inputTokens: 150, outputTokens: 25, cacheReadTokens: 60, steps: 2, unreportedSteps: 0 })
  })

  it('fails an agent that edits the protected test, even though the check then passes', async () => {
    const result = await runTask(task, 'single', await options({ 'add.test.js': "console.log('PASS')\n" }))
    expect(result.passed).toBe(false)
    expect(result.reason).toBe('changed the protected file add.test.js')
  })

  it('fails a run that leaves the bug, saying the check still fails', async () => {
    const result = await runTask(task, 'hackdev', await options({}))
    expect(result.passed).toBe(false)
    expect(result.reason).toMatch(/^the check still fails/)
  })

  it('reports the error a failed run ended with, not the untouched check', async () => {
    const result = await runTask(task, 'single', await options({}, 1, 'No API key for provider: local'))
    expect(result).toMatchObject({ passed: false, agentExit: 1, reason: 'the agent exited with 1: PI_AI_ERROR: No API key for provider: local' })
  })

  it('reports a fixture that already passes as broken instead of passing it', async () => {
    const broken = { ...task, files: { ...task.files, ...SOLUTIONS['fix-add'] } }
    const result = await runTask(broken, 'single', await options({}))
    expect(result).toMatchObject({ passed: false, reason: 'broken fixture: the check passes before the agent runs' })
  })
})

describe('usage and summary', () => {
  it('counts steps without usage separately and skips lines that are not events', () => {
    const stream = ['noise', '{"type":"status","phase":"step_end"}', '{"type":"status","phase":"step_end","usage":{"inputTokens":7,"outputTokens":3}}', '{bad json'].join('\n')
    expect(sumUsage(stream)).toEqual({ inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, steps: 1, unreportedSteps: 1 })
  })

  it('summarizes each mode and renders a table', () => {
    const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, steps: 1, unreportedSteps: 0 }
    const results: EvalResult[] = [
      { task: 'a', mode: 'single', passed: true, reason: 'passed', durationMs: 1000, usage, agentExit: 0 },
      { task: 'b', mode: 'single', passed: false, reason: 'x', durationMs: 2000, usage, agentExit: 0 },
      { task: 'a', mode: 'swarm', passed: true, reason: 'passed', durationMs: 3000, usage, agentExit: 0 },
    ]
    const summary = summarize(results)
    expect(summary).toEqual([
      { mode: 'single', passed: 1, total: 2, passRate: 0.5, durationMs: 3000, inputTokens: 20, outputTokens: 4 },
      { mode: 'swarm', passed: 1, total: 1, passRate: 1, durationMs: 3000, inputTokens: 10, outputTokens: 2 },
    ])
    expect(renderSummary(summary)).toContain('50.0%')
  })
})

describe('SWE-sweep submission', () => {
  it('writes the agent changes, including new files, as the submission diff', async () => {
    const repo = await scratch()
    const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    git('init', '-q')
    git('config', 'user.email', 'eval@example.invalid')
    git('config', 'user.name', 'eval')
    await writeFile(join(repo, 'a.js'), 'module.exports = 1\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    const opts = await options({})
    await mkdir(opts.scratch, { recursive: true })
    const submission = await prepareSubmission(repo, join(await scratch(), 'out.diff'), opts, async (_prompt, cwd) => {
      await writeFile(join(cwd, 'a.js'), 'module.exports = 2\n')
      await writeFile(join(cwd, 'b.js'), 'module.exports = 3\n')
      return { exit: 0, stdout: '{"type":"status","phase":"step_end","usage":{"inputTokens":1,"outputTokens":1}}\n' }
    })
    const diff = await readFile(submission.diffPath, 'utf8')
    expect(diff).toContain('+module.exports = 2')
    expect(diff).toContain('b/b.js')
    expect(submission.usage.steps).toBe(1)
  })

  it('refuses a repository with local changes', async () => {
    const repo = await scratch()
    spawnSync('git', ['-C', repo, 'init', '-q'])
    await writeFile(join(repo, 'dirty.js'), '1\n')
    const opts = await options({})
    await expect(prepareSubmission(repo, join(repo, 'x.diff'), opts, () => Promise.resolve({ exit: 0, stdout: '' }))).rejects.toThrow('local changes')
  })
})
