/**
 * Measure Hack Dev Code on a task set and write a scorecard.
 *
 *   pnpm run eval -- [--set coding-basic] [--mode single,hackdev,swarm] [--patch model.yml]... [--label name]
 *                    [--tasks id,id] [--timeout-min 15] [--out docs/evals/<label>.json] [--keep-failed]
 *   pnpm run eval -- --swesweep <task-repo> --diff submission.diff [--patch model.yml]...
 *
 * The agent runs through the built CLI (`apps/cli/lib/bin.js`, from `pnpm run build:artifacts`) in its headless
 * profile. `--patch` overlays choose the model: without one, the headless profile's default model is used. Provider
 * API keys come from the environment, as for any headless run. See docs/evals.md.
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { renderSummary, summarize } from './eval/scorecard.ts'
import { prepareSubmission } from './eval/swesweep.ts'
import { codingBasic } from './eval/tasks/coding-basic.ts'
import { codingHard } from './eval/tasks/coding-hard.ts'
import { deep } from './eval/tasks/deep.ts'
import { localModel } from './eval/tasks/local-model.ts'
import { toolUse } from './eval/tasks/tool-use.ts'
import { runAgent, runTask, type RunOptions } from './eval/runner.ts'
import { EVAL_MODES, type EvalMode, type EvalResult, type EvalScorecard, type EvalTask } from './eval/types.ts'

const root = resolve(import.meta.dirname, '..')

/** Task sets by name. */
export const TASK_SETS: Readonly<Record<string, readonly EvalTask[]>> = {
  'coding-basic': codingBasic,
  'coding-hard': codingHard,
  'deep': deep,
  'local-model': localModel,
  'tool-use': toolUse,
}

function parseModes(value: string): EvalMode[] {
  // Commas or spaces: PowerShell passes an unquoted `a,b` as the array `a b`.
  const modes = value.split(/[,\s]+/u).filter(mode => mode !== '')
  for (const mode of modes) if (!(EVAL_MODES as readonly string[]).includes(mode)) throw new Error(`unknown mode "${mode}"; use ${EVAL_MODES.join(', ')}`)
  return modes as EvalMode[]
}

function commitOf(): string | undefined {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    // Outside a git checkout the scorecard simply records no commit.
    return undefined
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      set: { type: 'string', default: 'coding-basic' },
      mode: { type: 'string', default: 'single' },
      patch: { type: 'string', multiple: true, default: [] },
      label: { type: 'string' },
      tasks: { type: 'string' },
      'timeout-min': { type: 'string', default: '15' },
      out: { type: 'string' },
      'keep-failed': { type: 'boolean', default: false },
      parallel: { type: 'string', default: '1' },
      swesweep: { type: 'string' },
      diff: { type: 'string' },
    },
  })
  const cliPath = join(root, 'apps', 'cli', 'lib', 'bin.js')
  if (!existsSync(cliPath)) throw new Error('apps/cli/lib/bin.js is missing; run `pnpm run build:artifacts` first')
  const patches = values.patch.map(patch => resolve(patch))
  const options: RunOptions = {
    cli: [process.execPath, cliPath],
    patches,
    scratch: join(tmpdir(), 'hackdev-eval'),
    timeoutMs: Number(values['timeout-min']) * 60_000,
    keepFailed: values['keep-failed'],
  }
  await mkdir(options.scratch, { recursive: true })

  if (values.swesweep !== undefined) {
    if (values.diff === undefined) throw new Error('--swesweep needs --diff <path> for the submission')
    const start = (prompt: string, cwd: string, home: string) => runAgent(prompt, cwd, home, options)
    const submission = await prepareSubmission(resolve(values.swesweep), resolve(values.diff), options, start)
    console.log(JSON.stringify(submission, null, 2))
    console.log(`Grade it with the SWE-sweep CLI: sweep eval <task> ${submission.diffPath}`)
    return
  }

  const set = TASK_SETS[values.set]
  if (set === undefined) throw new Error(`unknown task set "${values.set}"; known sets: ${Object.keys(TASK_SETS).join(', ')}`)
  const wanted = values.tasks?.split(',').map(id => id.trim())
  const tasks = wanted === undefined ? set : set.filter(task => wanted.includes(task.id))
  const modes = parseModes(values.mode)
  const startedAt = new Date().toISOString()
  const label = values.label ?? `${values.set}-${startedAt.slice(0, 10)}`
  const results: EvalResult[] = []
  for (const mode of modes) {
    const waiting = [...tasks]
    const work = async (): Promise<void> => {
      for (let task = waiting.shift(); task !== undefined; task = waiting.shift()) {
        const result = await runTask(task, mode, options)
        results.push(result)
        const tools = result.tools === undefined ? '' : `, ${result.usage.steps} steps, ${result.tools.calls} calls, ${result.tools.failed} failed, ${result.tools.repeated} repeated`
        console.log(`${result.passed ? 'PASS' : 'FAIL'} ${mode} ${task.id} (${Math.round(result.durationMs / 1000)}s${tools}) ${result.passed ? '' : result.reason}`)
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Number(values.parallel)) }, work))
  }
  const commit = commitOf()
  const scorecard: EvalScorecard = {
    version: 1, label, set: values.set, startedAt, ...commit === undefined ? {} : { commit },
    patches: values.patch, summary: summarize(results), results,
  }
  const out = resolve(values.out ?? join(root, 'docs', 'evals', `${label}.json`))
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, `${JSON.stringify(scorecard, null, 2)}\n`)
  console.log(`\n${renderSummary(scorecard.summary)}\n\nScorecard: ${out}`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main().catch((error: unknown) => {
    console.error(`eval: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
