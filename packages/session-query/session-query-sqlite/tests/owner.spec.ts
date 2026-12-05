import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claimIndex } from '../src/owner.ts'

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-index-owner-'))
  cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

/** A live process that is not this one, stopped after the test. */
function otherProcess(): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  cleanups.push(() => { child.kill() })
  return child
}

/** The id of a process that has already exited. */
async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await new Promise(resolve => child.once('exit', resolve))
  return child.pid!
}

describe('claimIndex', () => {
  it('claims a path with an owner file naming this process, and releases only its own claim', async () => {
    const dir = folder()
    const index = join(dir, 'nested', 'session-index.sqlite')
    const claim = await claimIndex(index, () => {})
    expect(claim.path).toBe(index)
    expect(readFileSync(`${index}.owner`, 'utf8').trim()).toBe(String(process.pid))
    await claim.release()
    expect(existsSync(`${index}.owner`)).toBe(false)
    await claim.release()

    // A claim another process took over is left to that process.
    const again = await claimIndex(index, () => {})
    writeFileSync(`${index}.owner`, '424242\n')
    await again.release()
    expect(readFileSync(`${index}.owner`, 'utf8')).toBe('424242\n')
  })

  it('leaves a path another live process owns, and searches in memory instead', async () => {
    const dir = folder()
    const index = join(dir, 'session-index.sqlite')
    const owner = otherProcess()
    writeFileSync(`${index}.owner`, `${String(owner.pid)}\n`)
    const warnings: string[] = []
    const claim = await claimIndex(index, (message) => { warnings.push(message) })
    expect(claim.path).toBe(':memory:')
    expect(warnings).toEqual([`session-search: another process (${String(owner.pid)}) owns the index at ${index}; this one searches an in-memory index`])
    await claim.release()
    expect(readFileSync(`${index}.owner`, 'utf8').trim()).toBe(String(owner.pid))
  })

  it('takes over the claim of a process that has exited, and treats an unreadable owner file as owned', async () => {
    const dir = folder()
    const index = join(dir, 'session-index.sqlite')
    writeFileSync(`${index}.owner`, `${String(await exitedPid())}\n`)
    const claim = await claimIndex(index, () => {})
    expect(claim.path).toBe(index)
    expect(readFileSync(`${index}.owner`, 'utf8').trim()).toBe(String(process.pid))
    await claim.release()

    // A file mid-write by a starting process has no id yet.
    writeFileSync(`${index}.owner`, '')
    expect((await claimIndex(index, () => {})).path).toBe(':memory:')
  })

  it('needs no claim for an in-memory index', async () => {
    const claim = await claimIndex(':memory:', () => { throw new Error('no warning expected') })
    expect(claim.path).toBe(':memory:')
    await claim.release()
  })
})
