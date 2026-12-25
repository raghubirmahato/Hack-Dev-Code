/** Which directory a local search runs ripgrep in, and with which glob; integration.spec.ts runs the plans. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RipgrepRun } from '../src/search-core.ts'
import { attemptPath, planLocalSearch, runAttempts, withoutDotPrefix } from '../src/search-root.ts'

let workdir: string
beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'dsh-search-root-'))
  await mkdir(join(workdir, 'pkg', 'src'), { recursive: true })
  await mkdir(join(workdir, '.git', 'hooks'), { recursive: true })
  await writeFile(join(workdir, 'pkg', 'a.txt'), '')
})
afterAll(async () => { await rm(workdir, { recursive: true, force: true }) })

describe('withoutDotPrefix', () => {
  it.each([
    ['./src/*.ts', 'src/*.ts'], ['././src/*.ts', 'src/*.ts'], ['./*.ts', '/*.ts'],
    ['*.ts', '*.ts'], ['!./src/*.ts', '!./src/*.ts'], ['../src/*.ts', '../src/*.ts'], ['./', './'],
    ['./!old/*.ts', '/!old/*.ts'],
  ])('turns %s into %s', (glob, expected) => {
    expect(withoutDotPrefix(glob)).toBe(expected)
  })
})

describe('planLocalSearch', () => {
  it.each([
    [{ glob: '*.ts', path: 'pkg' }],
    [{ glob: 'src/*.ts' }],
    [{ glob: 'src/*.ts', path: '.' }],
    [{ glob: '!src/*.ts', path: 'pkg' }],
    [{ glob: 'src/*.ts', path: 'missing' }],
    [{ glob: 'pkg/*.txt', path: 'pkg/a.txt' }],
    [{ path: 'pkg' }],
    [{}],
  ])('leaves %j as the model gave it', async (scope) => {
    expect(await planLocalSearch(scope, workdir)).toEqual([scope])
  })

  it('runs in the given directory when the glob names a folder', async () => {
    expect(await planLocalSearch({ glob: 'src/*.ts', path: 'pkg' }, workdir)).toEqual([{ glob: 'src/*.ts', cwd: join(workdir, 'pkg') }])
    expect(await planLocalSearch({ glob: 'src/*.ts', path: workdir }, workdir)).toEqual([{ glob: 'src/*.ts', cwd: workdir }])
  })

  it('adds a run against the session directory for a glob that repeats the path', async () => {
    const scope = { glob: 'pkg/src/*.ts', path: 'pkg' }
    expect(await planLocalSearch(scope, workdir)).toEqual([{ glob: scope.glob, cwd: join(workdir, 'pkg') }, scope])
  })

  it('stays in the session directory below a name whose contents must stay hidden', async () => {
    const scope = { glob: 'hooks/*', path: '.git' }
    expect(await planLocalSearch(scope, workdir, ['.git'])).toEqual([scope])
    expect(await planLocalSearch(scope, workdir)).toEqual([{ glob: 'hooks/*', cwd: join(workdir, '.git') }])
  })

  it('splits an absolute glob at its first segment with glob syntax', async () => {
    const base = workdir.replaceAll('\\', '/')
    expect(await planLocalSearch({ glob: `${base}/pkg/*.ts` }, workdir)).toEqual([{ glob: '/*.ts', cwd: join(workdir, 'pkg') }])
    expect(await planLocalSearch({ glob: `${base}/p*/src/*.ts` }, workdir)).toEqual([{ glob: 'p*/src/*.ts', cwd: workdir }])
    expect(await planLocalSearch({ glob: `${base}/pkg/a.txt` }, workdir)).toEqual([{ glob: '/a.txt', cwd: join(workdir, 'pkg') }])
    expect(await planLocalSearch({ glob: `${base}/missing/*.ts` }, workdir)).toEqual([{ glob: `${base}/missing/*.ts` }])
  })

  it('reads a ! at the start of a folder name as part of the name', async () => {
    const base = workdir.replaceAll('\\', '/')
    await mkdir(join(workdir, '!old'))
    expect(await planLocalSearch({ glob: `${base}/!old/*.ts` }, workdir)).toEqual([{ glob: '/*.ts', cwd: join(workdir, '!old') }])
    expect(await planLocalSearch({ glob: `${base}/!o*/a.ts` }, workdir)).toEqual([{ glob: '/!o*/a.ts', cwd: workdir }])
  })

  it('keeps a leading / anchored to the session directory when it names no existing folder', async () => {
    for (const glob of ['/*.ts', '/dsh-no-such-folder/*.ts']) expect(await planLocalSearch({ glob }, workdir)).toEqual([{ glob }])
  })

  it('expands a leading ~ of the path and the glob', async () => {
    expect(await planLocalSearch({ glob: '*.pdf', path: '~/Documents' }, workdir)).toEqual([{ glob: '*.pdf', path: join(homedir(), 'Documents') }])
    expect(await planLocalSearch({ glob: '~/*.pdf' }, workdir)).toEqual([{ glob: '/*.pdf', cwd: homedir() }])
    expect(await planLocalSearch({ path: '~user/x' }, workdir)).toEqual([{ path: '~user/x' }])
    expect(await planLocalSearch({ path: '~\\x' }, workdir)).toEqual([{ path: process.platform === 'win32' ? `${homedir()}\\x` : '~\\x' }])
  })
})

describe('runAttempts', () => {
  const run = (stdout: string, exitCode: number): RipgrepRun => ({ stdout, exitCode, stderr: '', workdir })
  const parse = (stdout: string) => stdout.split('\n').filter(line => line.length > 0)
  const attempts = [{ glob: 'a', cwd: 'elsewhere' }, { glob: 'b' }] as const

  it('makes the next run only after one that completed and found nothing', async () => {
    const start = vi.fn().mockResolvedValueOnce(run('', 1)).mockResolvedValueOnce(run('b.ts\n', 0))
    expect(await runAttempts(attempts, start, parse)).toMatchObject({ attempt: { glob: 'b' }, found: ['b.ts'] })
    expect(start).toHaveBeenCalledTimes(2)
  })

  it.each([['a.ts\n', 0], ['', 2]])('stops after a run that printed %j with exit %i', async (stdout, exitCode) => {
    const start = vi.fn().mockResolvedValue(run(stdout, exitCode))
    expect(await runAttempts(attempts, start, parse)).toMatchObject({ attempt: { glob: 'a' }, run: { exitCode } })
    expect(start).toHaveBeenCalledTimes(1)
  })
})

it('joins a printed path to the directory of its run', () => {
  expect(attemptPath({ cwd: join('base', 'dir') }, 'a.ts')).toBe(join('base', 'dir', 'a.ts'))
  expect(attemptPath({ path: 'dir' }, 'dir/a.ts')).toBe('dir/a.ts')
})
