/** The completion check ends on time whatever processes its command leaves behind. */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCompletionCheck } from '../src/completion-check.ts'

/** Starts a 60 s grandchild on the inherited output pipes, records its pid, then runs the `ending` statement. */
function parentScript(ending: string, detached: boolean): string {
  return `
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
  stdio: 'inherit', windowsHide: true, detached: ${String(detached)},
})
writeFileSync('pid', String(child.pid))
console.log('started')
${ending}
`
}

let dir: string

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'dsh-completion-check-')) })

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

/** The pid the parent recorded, once it is there. */
async function grandchildPid(): Promise<number> {
  return vi.waitFor(async () => {
    const pid = Number(await readFile(join(dir, 'pid'), 'utf8'))
    expect(pid).toBeGreaterThan(0)
    return pid
  }, { timeout: 15_000 })
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (_gone: unknown) {
    return false
  }
}

async function expectGone(pid: number): Promise<void> {
  await vi.waitFor(() => { expect(isRunning(pid)).toBe(false) }, { timeout: 10_000 })
}

describe('runCompletionCheck', () => {
  it('stops the whole process tree at the time limit', async () => {
    await writeFile(join(dir, 'parent.mjs'), parentScript('setTimeout(() => {}, 60000)', false))
    const started = Date.now()

    const result = await runCompletionCheck('node parent.mjs', dir, 3_000)

    expect(result).toMatchObject({ exitCode: null, timedOut: true })
    expect(result.output).toContain('started')
    expect(Date.now() - started).toBeLessThan(20_000)
    await expectGone(await grandchildPid())
  }, 40_000)

  it('does not wait for a background process that outlives a passing check', async () => {
    await writeFile(join(dir, 'parent.mjs'), parentScript('process.exit(0)', true))
    const started = Date.now()

    const result = await runCompletionCheck('node parent.mjs', dir, 50_000)

    const pid = await grandchildPid()
    try {
      expect(result).toMatchObject({ exitCode: 0, timedOut: false })
      expect(Date.now() - started).toBeLessThan(20_000)
      expect(isRunning(pid)).toBe(true)
    } finally {
      process.kill(pid, 'SIGKILL')
    }
    await expectGone(pid)
  }, 40_000)

  it('rejects at once and stops the process tree when cancelled', async () => {
    await writeFile(join(dir, 'parent.mjs'), parentScript('setTimeout(() => {}, 60000)', false))
    const controller = new AbortController()
    const reason = new Error('cancelled by the test')
    const check = runCompletionCheck('node parent.mjs', dir, 50_000, controller.signal)
    const rejected = expect(check).rejects.toBe(reason)
    const pid = await grandchildPid()

    controller.abort(reason)

    await rejected
    await expectGone(pid)
    await expect(runCompletionCheck('node parent.mjs', dir, 50_000, controller.signal)).rejects.toBe(reason)
  }, 40_000)

  it('returns the exit code and output of a failing command', async () => {
    await writeFile(join(dir, 'fail.mjs'), 'console.log("one test failed")\nprocess.exitCode = 3\n')

    const result = await runCompletionCheck('node fail.mjs', dir, 30_000)

    expect(result).toMatchObject({ exitCode: 3, timedOut: false })
    expect(result.output).toContain('one test failed')
  }, 40_000)
})
