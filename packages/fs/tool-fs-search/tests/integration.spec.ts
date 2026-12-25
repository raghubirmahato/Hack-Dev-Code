/**
 * Integration tests: the REAL local subprocess service plus the PACKAGED
 * ripgrep binary (`@vscode/ripgrep`), exercised through `executeToolFixture()`.
 * These verify the WORLD — actual files on disk are discovered and grepped,
 * hostile patterns stay inert (they are plain argv elements; there is no
 * shell layer to escape), and real `rg` stderr classifies into the
 * `SEARCH_*` vocabulary. The binary ships inside the npm dependency, so the
 * suite runs on every platform without a system `rg` install; the
 * fake-service suite (tools.spec.ts) carries the coverage gate.
 */
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { executeModelToolFixture, executeToolFixture } from '@hackdevcode/dsh-tool-testkit'

import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { provideWorkingDirectoryFixture } from '@hackdevcode/dsh-agent-loop-testkit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime, { TOOL_ABORTED_BEFORE_DISPATCH } from '@hackdevcode/dsh-tools'
import LocalSubprocessRuntime from '@hackdevcode/dsh-subprocess-local'
import * as ToolFsSearch from '@hackdevcode/dsh-tool-fs-search'

const testToolSignal = new AbortController().signal

let dir: string
let ctx: Context

let callCounter = 0
function call(name: string, args: unknown, agentObj?: object) {
  return executeToolFixture(ctx, {
    signal: testToolSignal,
    callId: brandString<ToolCallId>(`it-${++callCounter}`),
    name,
    arguments: args,
    ...agentObj ? { agent: agentObj as never } : {},
  })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(b => b.type === 'text').map(b => b.text).join('')
}

/** The fixture workspace as a session cwd, so relative paths resolve inside `dir`. */
const agent = () => ({ session: { header: { id: 'session-int', cwd: dir } } })

/** Compose the search tools over the real subprocess service as `ctx`. */
async function startSearch(config: ToolFsSearch.Config): Promise<void> {
  ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(ToolFsSearch, config)
}

describe('search tools over the real subprocess service + the packaged rg', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dsh-search-int-'))
    await mkdir(join(dir, 'src'), { recursive: true })
    await mkdir(join(dir, '.git'), { recursive: true })
    await mkdir(join(dir, 'spaced dir'), { recursive: true })
    await writeFile(join(dir, 'src', 'alpha.ts'), 'export const alpha = 1\n// TODO: refit alpha\n')
    await writeFile(join(dir, 'src', 'beta.ts'), 'export const beta = 2\n')
    await writeFile(join(dir, 'notes.md'), 'alpha appears here too\n')
    await writeFile(join(dir, '.hidden.ts'), 'export const hidden = 3\n')
    await writeFile(join(dir, '.git', 'config.ts'), 'never listed\n')
    await writeFile(join(dir, 'spaced dir', "wei'rd name.ts"), 'const inside = true\n')
    // Fixed times for the newest-first order: alpha oldest, beta newest.
    await utimes(join(dir, 'src', 'alpha.ts'), new Date(2000, 0, 1), new Date(2000, 0, 1))
    await utimes(join(dir, 'src', 'beta.ts'), new Date(2020, 0, 1), new Date(2020, 0, 1))

    await startSearch({ sampleOverCapGlobResults: true })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  describe('glob', () => {
    it('prunes unrelated directories and preserves workspace-relative results', async () => {
      await mkdir(join(dir, 'packages', 'core', 'src', 'nested'), { recursive: true })
      await writeFile(join(dir, 'packages', 'core', 'src', 'old.ts'), '')
      await writeFile(join(dir, 'packages', 'core', 'src', '.hidden.ts'), '')
      await writeFile(join(dir, 'packages', 'core', 'src', 'nested', 'other.ts'), '')
      await mkdir(join(dir, 'packages', 'src', 'core'), { recursive: true })
      await writeFile(join(dir, 'packages', 'src', 'core', 'other.ts'), '')
      await utimes(join(dir, 'packages', 'core', 'src', 'old.ts'), new Date(2000, 0, 1), new Date(2000, 0, 1))
      const spawn = vi.spyOn(ctx.subprocess, 'spawn')
      const ensure = vi.spyOn(ctx.workingDirectory, 'ensure')
      const result = await call('glob', { pattern: 'packages/core/src/*.ts' }, agent())
      expect(ensure).toHaveBeenCalledTimes(1)
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected glob success')
      expect(result.value).toEqual({ root: '.', paths: [
        join('packages', 'core', 'src', '.hidden.ts'),
        join('packages', 'core', 'src', 'old.ts'),
      ] })
      expect(spawn.mock.calls[0]?.[0].argv.slice(3, 6)).toEqual([
        '--glob=!**', '--glob={packages,core,src}/', '--glob=packages/core/src/*.ts',
      ])
      expect(spawn.mock.calls[0]?.[0].argv).not.toContain('--')
    })

    it.each(['*.ts', '**/*.ts', 'src/**/*.ts', '!src/*.ts', 'src/../src/*.ts', '.git/*.ts'])(
      'keeps the original traversal for %s', async (pattern) => {
        const spawn = vi.spyOn(ctx.subprocess, 'spawn')
        const result = await call('glob', { pattern }, agent())
        expect(result.isError).toBe(false)
        expect(spawn.mock.calls[0]?.[0].argv).not.toContain('--glob=!**')
      },
    )

    it.each(['missing/*.ts', 'notes.md/*.ts', 'src/alpha.ts/*.ts'])('reports no matches when a literal prefix names a missing directory or file: %s', async (pattern) => {
      const result = await call('glob', { pattern }, agent())
      expect(result.isError).toBe(false)
      expect(text(result)).toBe('No files found')
    })

    it.each([[1, 8170, 8192], [1, 8171, 0], [1500, 1, 23], [16, 240, 262]])('keeps %i directories of length %i searchable through Native execution', async (depth, length, pruningBytes) => {
      const pattern = `${Array.from({ length: depth }, () => 'a'.repeat(length)).join('/')}/*.ts`
      const spawn = vi.spyOn(ctx.subprocess, 'spawn')
      const result = await executeModelToolFixture(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>(`deep-glob-${++callCounter}`),
        name: 'glob',
        arguments: { pattern },
        agent: agent() as never,
      })
      expect(result.isError).toBe(false)
      expect(text(result)).toBe('No files found')
      const argv = spawn.mock.calls[0]?.[0].argv ?? []
      const pruning = argv.slice(3, argv.indexOf(`--glob=${pattern}`))
      expect(pruning.reduce((bytes, arg) => bytes + Buffer.byteLength(arg) + 1, 0)).toBe(pruningBytes)
    })

    it('preserves case-sensitive matching while pruning directories', async () => {
      const spawn = vi.spyOn(ctx.subprocess, 'spawn')
      expect(text(await call('glob', { pattern: 'SRC/*.ts' }, agent()))).toBe('No files found')
      expect(spawn.mock.calls[0]?.[0].argv).toContain('--glob={SRC}/')
    })

    it('prunes without adding a search root or following a directory link', async () => {
      await mkdir(join(dir, 'src', 'nested'))
      await writeFile(join(dir, 'src', 'nested', 'file.ts'), '')
      await symlink(join(dir, 'src'), join(dir, 'linked'), 'junction')
      const spawn = vi.spyOn(ctx.subprocess, 'spawn')
      expect(text(await call('glob', { pattern: 'linked/nested/*.ts' }, agent()))).toBe('No files found')
      expect(spawn.mock.calls[0]?.[0].argv).not.toContain('--')
    })

    it('discovers files by pattern, newest first, hidden included, .git excluded', async () => {
      const result = await call('glob', { pattern: '**/*.ts' }, agent())
      expect(result.isError).toBe(false)
      const paths = text(result).split('\n')
      expect(paths.indexOf(join('src', 'beta.ts'))).toBeLessThan(paths.indexOf(join('src', 'alpha.ts')))
      expect(paths).toContain('.hidden.ts')
      expect(paths).toContain(join('spaced dir', "wei'rd name.ts"))
      expect(paths).not.toContain(join('.git', 'config.ts'))
      expect(paths).not.toContain('notes.md')
    })

    it('skips node_modules, build outputs and gitignored files by default, and finds them with include_ignored', async () => {
      await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true })
      await mkdir(join(dir, 'dist'), { recursive: true })
      await mkdir(join(dir, 'build'), { recursive: true })
      await mkdir(join(dir, 'coverage'), { recursive: true })
      await mkdir(join(dir, 'ignored-dir'), { recursive: true })
      await writeFile(join(dir, '.gitignore'), 'ignored-dir/\nsecret.ts\n')
      await writeFile(join(dir, 'node_modules', 'pkg', 'dep.ts'), '')
      await writeFile(join(dir, 'dist', 'bundle.ts'), '')
      await writeFile(join(dir, 'build', 'gen.ts'), '')
      await writeFile(join(dir, 'coverage', 'report.ts'), '')
      await writeFile(join(dir, 'ignored-dir', 'skip.ts'), '')
      await writeFile(join(dir, 'secret.ts'), '')

      const defaultResult = await call('glob', { pattern: '**/*.ts' }, agent())
      expect(defaultResult.isError).toBe(false)
      const defaultPaths = text(defaultResult).split('\n')
      expect(defaultPaths).toContain(join('src', 'alpha.ts'))
      expect(defaultPaths).toContain('.hidden.ts')
      expect(defaultPaths).not.toContain(join('node_modules', 'pkg', 'dep.ts'))
      expect(defaultPaths).not.toContain(join('dist', 'bundle.ts'))
      expect(defaultPaths).not.toContain(join('build', 'gen.ts'))
      expect(defaultPaths).not.toContain(join('coverage', 'report.ts'))
      expect(defaultPaths).not.toContain(join('ignored-dir', 'skip.ts'))
      expect(defaultPaths).not.toContain('secret.ts')

      const includedResult = await call('glob', { pattern: '**/*.ts', include_ignored: true }, agent())
      expect(includedResult.isError).toBe(false)
      const includedPaths = text(includedResult).split('\n')
      expect(includedPaths).toContain(join('node_modules', 'pkg', 'dep.ts'))
      expect(includedPaths).toContain(join('dist', 'bundle.ts'))
      expect(includedPaths).toContain(join('build', 'gen.ts'))
      expect(includedPaths).toContain(join('coverage', 'report.ts'))
      expect(includedPaths).toContain(join('ignored-dir', 'skip.ts'))
      expect(includedPaths).toContain('secret.ts')
      expect(includedPaths).not.toContain(join('.git', 'config.ts'))
    })

    it('normalizes Windows backslash separators in glob patterns', async () => {
      const result = await call('glob', { pattern: 'src\\*.ts' }, agent())
      expect(result.isError).toBe(false)
      expect(text(result).split('\n').sort()).toEqual([join('src', 'alpha.ts'), join('src', 'beta.ts')])
    })

    it('scopes to a directory search root (path arg)', async () => {
      const result = await call('glob', { pattern: '*.ts', path: 'src' }, agent())
      expect(text(result).split('\n').sort()).toEqual([join('src', 'alpha.ts'), join('src', 'beta.ts')])
    })

    it('keeps an explicit path as the only search root when the pattern has a literal prefix', async () => {
      const spawn = vi.spyOn(ctx.subprocess, 'spawn')
      const result = await call('glob', { pattern: 'src/*.ts', path: '.' }, agent())
      expect(result.isError).toBe(false)
      expect(text(result).split('\n')).toEqual(['beta.ts', 'alpha.ts'].map(name => `.${sep}${join('src', name)}`))
      const argv = spawn.mock.calls[0]?.[0].argv
      expect(argv?.filter(part => part === '--')).toHaveLength(1)
      expect(argv?.slice(-2)).toEqual(['--', '.'])
      expect(argv).not.toContain('--glob=!**')
    })

    it('discovers files in a directory named dash without treating it as stdin', async () => {
      await mkdir(join(dir, '-'))
      await writeFile(join(dir, '-', 'file.ts'), '')
      const spawn = vi.spyOn(ctx.subprocess, 'spawn')
      const result = await call('glob', { pattern: '-/*.ts' }, agent())
      expect(result.isError).toBe(false)
      expect(text(result)).toBe(join('-', 'file.ts'))
      expect(spawn.mock.calls[0]?.[0].argv).not.toContain('--')
    })

    it('puts the newest files on the page of an over-cap result and leaves out the oldest', async () => {
      await ctx.fiber.dispose()
      await startSearch({ sampleOverCapGlobResults: false })
      await mkdir(join(dir, 'invoices'))
      for (let day = 1; day <= 101; day += 1) {
        const file = join(dir, 'invoices', `${day}.pdf`)
        await writeFile(file, '')
        await utimes(file, new Date(2024, 0, day), new Date(2024, 0, day))
      }
      const result = await call('glob', { pattern: '*.pdf', path: 'invoices' }, agent())
      const lines = text(result).split('\n')
      expect(lines.slice(0, 2)).toEqual([join('invoices', '101.pdf'), join('invoices', '100.pdf')])
      expect(lines).not.toContain(join('invoices', '1.pdf'))
      expect(text(result)).toContain('(Showing the newest 100 of 101 paths.')
    })

    it('finds personal files whose extension is in capitals without excluding more folders', async () => {
      await mkdir(join(dir, 'scans', 'Photo Build'), { recursive: true })
      for (const name of ['a.jpg', 'b.JPG', 'c.jpeg', 'd.JPEG', 'e.png', join('Photo Build', 'f.JPG')]) await writeFile(join(dir, 'scans', name), '')
      const names = async (pattern: string) =>
        text(await call('glob', { pattern, path: 'scans' }, agent())).split('\n').map(path => path.slice('scans/'.length)).sort()
      expect(await names('*.jpg')).toEqual([join('Photo Build', 'f.JPG'), 'a.jpg', 'b.JPG'])
      expect(await names('*.{jpg,jpeg}')).toEqual([join('Photo Build', 'f.JPG'), 'a.jpg', 'b.JPG', 'c.jpeg', 'd.JPEG'])
    })

    it.runIf(process.platform === 'linux')('keeps a folder named Build, which is not the excluded build', async () => {
      await mkdir(join(dir, 'Build'))
      await writeFile(join(dir, 'Build', 'x.jpg'), '')
      expect(text(await call('glob', { pattern: '*.jpg' }, agent()))).toBe(join('Build', 'x.jpg'))
    })

    it('reports zero discoveries as No files found', async () => {
      expect(text(await call('glob', { pattern: '*.nomatch' }, agent()))).toBe('No files found')
    })

    it('excludes VCS internals even when the search root IS the VCS directory', async () => {
      // The prune glob alone never matches root-prefixed paths when rg is
      // rooted at .git; the paired contents glob keeps the exclusion airtight.
      expect(text(await call('glob', { pattern: '*', path: '.git' }, agent()))).toBe('No files found')
    })

    it('classifies an invalid glob as SEARCH_INVALID_PATTERN', async () => {
      const result = await call('glob', { pattern: '[' }, agent())
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { name: 'SearchError', code: 'SEARCH_INVALID_PATTERN' } })
    })
  })

  describe('grep', () => {
    it.each([undefined, ''])('greps without a file filter when include is %j', async (include) => {
      const result = await call('grep', { pattern: 'alpha', ...include !== undefined ? { include } : {} }, agent())
      expect(result.isError).toBe(false)
      const output = text(result)
      expect(output).toContain('Found 3 matches')
      expect(output).toContain(`${join('src', 'alpha.ts')}\nLine 1: export const alpha = 1\nLine 2: // TODO: refit alpha`)
      expect(output).toContain('notes.md\nLine 1: alpha appears here too')
    })

    it('greps a single FILE target', async () => {
      const result = await call('grep', { pattern: 'alpha', path: 'notes.md' }, agent())
      expect(text(result)).toBe('Found 1 match\n\nnotes.md\nLine 1: alpha appears here too')
    })

    it('greps a directory target with an include filter', async () => {
      const result = await call('grep', { pattern: 'alpha', path: '.', include: '*.ts' }, agent())
      const output = text(result)
      expect(output).toContain('alpha.ts')
      expect(output).not.toContain('notes.md')
    })

    it('a hostile pattern stays inert (a plain argv element, the world untouched)', async () => {
      // There is no shell layer between the argv vector and rg, so the pattern
      // is a literal regex — but the world-untouched guarantee is the shipped
      // contract, and a future shell-wrapping change must not reintroduce it.
      // The canary name carries no path so the regex stays valid on every
      // platform (a Windows path's backslashes would be regex escapes).
      const canary = join(dir, 'pwned')
      const result = await call('grep', { pattern: '$(touch pwned)' }, agent())
      expect(result.isError).toBe(false) // exit 1: found nothing, executed nothing
      expect(text(result)).toBe('No matches found')
      expect(existsSync(canary)).toBe(false)
    })

    it('a leading-dash pattern is a pattern, not a flag', async () => {
      await writeFile(join(dir, 'dashes.txt'), 'value --flag value\n')
      const result = await call('grep', { pattern: '--flag', path: 'dashes.txt' }, agent())
      expect(text(result)).toBe('Found 1 match\n\ndashes.txt\nLine 1: value --flag value')
    })

    it('classifies a real rg regex error as SEARCH_INVALID_PATTERN', async () => {
      const result = await call('grep', { pattern: '(unclosed' })
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { code: 'SEARCH_INVALID_PATTERN' } })
    })

    it('classifies a missing target as SEARCH_FAILED', async () => {
      const result = await call('grep', { pattern: 'x', path: 'no-such-dir' })
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { code: 'SEARCH_FAILED' } })
    })

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'keeps the matches ripgrep found when an unreadable file makes it exit 2',
      async () => {
        await writeFile(join(dir, 'readable.txt'), 'needle in the readable file\n')
        const unreadable = join(dir, 'unreadable.txt')
        await writeFile(unreadable, 'needle in the unreadable file\n')
        await chmod(unreadable, 0o000)
        try {
          const result = await call('grep', { pattern: 'needle' }, agent())
          expect(result.isError).toBe(false)
          if (result.isError) throw new Error('expected a partial grep success')
          expect(result.value).toMatchObject({ matches: [{ path: 'readable.txt', lineNumber: 1 }] })
          const output = text(result)
          expect(output).toContain('readable.txt\nLine 1: needle in the readable file')
          expect(output.endsWith('(Incomplete result: ripgrep reported an error for part of this search, so some results are missing.)')).toBe(true)
          expect(output).toContain('Permission denied')
        } finally {
          await chmod(unreadable, 0o644)
        }
      },
    )
  })

  describe('folders in patterns', () => {
    let outside: string
    let photo: string

    beforeEach(async () => {
      outside = await mkdtemp(join(tmpdir(), 'dsh-search-outside-'))
      photo = join(outside, 'Photos', '2025', 'x.jpg')
      await mkdir(join(outside, 'Photos', '2025', 'raw'), { recursive: true })
      await writeFile(photo, '')
      await writeFile(join(outside, 'Photos', '2025', 'raw', 'deep.jpg'), '')
      await mkdir(join(outside, 'package', 'src'), { recursive: true })
      await writeFile(join(outside, 'package', 'src', 'index.ts'), 'needle\n')
      await writeFile(join(outside, 'package', 'index.ts'), 'needle\n')
      vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', outside)
    })

    afterEach(async () => {
      vi.unstubAllEnvs()
      await rm(outside, { recursive: true, force: true })
    })

    it('matches a pattern with a folder below the given path, inside and outside the workspace', async () => {
      expect(await call('glob', { pattern: '2025/*.jpg', path: join(outside, 'Photos') }, agent()))
        .toMatchObject({ value: { root: join(outside, 'Photos'), paths: [photo] } })
      await mkdir(join(dir, 'lib', 'src'), { recursive: true })
      await writeFile(join(dir, 'lib', 'src', 'c.ts'), '')
      expect(await call('glob', { pattern: 'src/*.ts', path: 'lib' }, agent()))
        .toMatchObject({ value: { root: 'lib', paths: [join('lib', 'src', 'c.ts')] } })
      expect(await call('glob', { pattern: 'src/*.ts', path: dir }, agent()))
        .toMatchObject({ value: { root: '.', paths: [join('src', 'beta.ts'), join('src', 'alpha.ts')] } })
    })

    it('searches the folder of an absolute pattern, and only that folder without **', async () => {
      const root = join(outside, 'Photos').replaceAll('\\', '/')
      expect(text(await call('glob', { pattern: `${root}/2025/*.jpg` }, agent()))).toBe(photo)
      expect(text(await call('glob', { pattern: `${root}/20*/*.jpg` }, agent()))).toBe(photo)
      expect(text(await call('glob', { pattern: `${root}/2025/x.jpg` }, agent()))).toBe(photo)
      expect(text(await call('glob', { pattern: `${root}/**/*.jpg` }, agent())).split('\n')).toHaveLength(2)
      expect(text(await call('glob', { pattern: `${root}/missing/*.jpg` }, agent()))).toBe('No files found')
    })

    it.runIf(process.platform === 'win32')('accepts an absolute pattern with backslashes', async () => {
      expect(text(await call('glob', { pattern: `${outside}\\Photos\\2025\\*.jpg` }, agent()))).toBe(photo)
    })

    it('drops a leading ./, and keeps a pattern without a folder anchored', async () => {
      expect(text(await call('glob', { pattern: './src/*.ts' }, agent())).split('\n')).toEqual([join('src', 'beta.ts'), join('src', 'alpha.ts')])
      expect(text(await call('glob', { pattern: './*.ts' }, agent()))).toBe('.hidden.ts')
    })

    it('expands ~ in the path and the pattern', async () => {
      expect(text(await call('glob', { pattern: '2025/*.jpg', path: '~/Photos' }, agent()))).toBe(photo)
      expect(text(await call('glob', { pattern: 'x.jpg', path: '~/Photos' }, agent()))).toBe(photo)
      expect(text(await call('glob', { pattern: '~/Photos/2025/*.jpg' }, agent()))).toBe(photo)
      expect(text(await call('grep', { pattern: 'needle', path: '~/package/src' }, agent()))).toContain(join(outside, 'package', 'src', 'index.ts'))
    })

    it('greps with an include that names a folder below the given path', async () => {
      const found = { matches: [{ path: join(outside, 'package', 'src', 'index.ts'), lineNumber: 1, line: 'needle' }] }
      expect(await call('grep', { pattern: 'needle', include: 'src/*.ts', path: join(outside, 'package') }, agent())).toMatchObject({ value: found })
      expect(await call('grep', { pattern: 'needle', include: './src/*.ts', path: '~/package' }, agent())).toMatchObject({ value: found })
      expect(await call('grep', { pattern: 'needle', include: `${outside.replaceAll('\\', '/')}/package/src/*.ts` }, agent())).toMatchObject({ value: found })
    })

    it('still finds files for a pattern that repeats the path', async () => {
      await mkdir(join(dir, 'packages', 'x', 'src'), { recursive: true })
      await writeFile(join(dir, 'packages', 'x', 'src', 'a.ts'), 'needle\n')
      const listed = await call('glob', { pattern: 'packages/x/src/*.ts', path: 'packages/x' }, agent())
      expect(text(listed).replaceAll('\\', '/')).toBe('packages/x/src/a.ts')
      expect(text(await call('grep', { pattern: 'needle', include: 'packages/x/src/*.ts', path: 'packages/x' }, agent()))).toContain('Found 1 match')
    })

    it('keeps VCS internals excluded for a pattern with a folder', async () => {
      await mkdir(join(dir, '.git', 'hooks'))
      await writeFile(join(dir, '.git', 'hooks', 'a.ts'), '')
      expect(text(await call('glob', { pattern: 'hooks/*.ts', path: '.git' }, agent()))).toBe('No files found')
      expect(text(await call('glob', { pattern: `${dir.replaceAll('\\', '/')}/.git/hooks/*.ts` }, agent()))).toBe('No files found')
    })
  })

  describe('per-session cwd', () => {
    it('resolves the search in the SESSION workspace, not the process cwd', async () => {
      const sessionDir = await mkdtemp(join(tmpdir(), 'dsh-search-session-'))
      try {
        await writeFile(join(sessionDir, 'only-here.ts'), 'const sessionFile = true\n')
        const agentObj = { session: { header: { id: 'session-int', cwd: sessionDir } } }
        const globbed = await call('glob', { pattern: '*.ts' }, agentObj)
        expect(text(globbed)).toBe('only-here.ts')
        const grepped = await call('grep', { pattern: 'sessionFile' }, agentObj)
        expect(text(grepped)).toContain('only-here.ts\nLine 1: const sessionFile = true')
      } finally {
        await rm(sessionDir, { recursive: true, force: true })
      }
    })
  })

  describe('pre-dispatch cancellation and spawn failures', () => {
    it('a pre-aborted registry call is ABORTED_BEFORE_DISPATCH', async () => {
      const controller = new AbortController()
      controller.abort()
      const result = await executeToolFixture(ctx, {
        callId: brandString<ToolCallId>(`it-${++callCounter}`),
        name: 'grep',
        arguments: { pattern: 'x' },
        signal: controller.signal,
      })
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH } })
    })

    it.each(['*', 'src/*.ts'])('an unusable session cwd provider rejection is SEARCH_FAILED for %s', async (pattern) => {
      const gone = join(dir, 'deleted-session-dir')
      const result = await call('glob', { pattern }, { session: { header: { id: 'session-int', cwd: gone } } })
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { name: 'SearchError', code: 'SEARCH_FAILED' } })
      expect(text(result)).toContain('subprocess failed before reporting an outcome')
      expect(text(result)).not.toContain('could not start')
    })
  })
})
