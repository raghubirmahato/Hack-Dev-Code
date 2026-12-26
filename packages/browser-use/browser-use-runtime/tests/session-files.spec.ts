import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import type { ToolExecution } from '@hackdevcode/dsh-tools'
import { SessionFiles } from '../src/session-files.ts'

const REFUSED = { name: 'BrowserSessionError', code: 'BROWSER_FILE_REFUSED' }
const agent = { session: { id: 'session' } } as unknown as Agent

let root: string
let work: string
let temp: string
let documents: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-session-files-')))
  ;[work, temp, documents] = [join(root, 'work'), join(root, 'temp'), join(root, 'documents')]
  for (const folder of [work, temp, documents]) await mkdir(folder)
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, temp)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
})

interface World {
  /** Whether the agent has the `read` tool; true when omitted. */
  read?: boolean
  /** The machine the `read` tool reads on; this one when omitted. */
  host?: string
  mode?: string
}

async function sessionFiles(world: World = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalFileSystem, {})
  ctx.provide('workingDirectory', { ensure: () => Promise.resolve(work) } as never)
  const read = world.host === undefined ? {} : { resolveHost: () => ({ id: world.host }) }
  ctx.provide('tools', { get: (name: string) => name === 'read' && world.read !== false ? read : undefined } as never)
  if (world.mode !== undefined) {
    ctx.provide('sandboxPolicy' as never, { resolve: () => ({ mode: world.mode, workspaceRoot: work }) } as never)
  }
  return new SessionFiles(ctx, 'browser', work, {
    folderOption: '--workspace', upload: { tool: 'upload', argument: 'paths' }, writes: ['filePath'],
  })
}

function call(extra: Partial<ToolExecution> = {}): ToolExecution {
  return { agent, signal: new AbortController().signal, ...extra } as ToolExecution
}

it('leaves files in the working folder and the temp folder alone and resolves a relative path', async () => {
  const files = await sessionFiles()
  await writeFile(join(work, 'a.txt'), 'a')
  await writeFile(join(temp, 'b.txt'), 'b')
  expect(await files.admit('upload', { paths: [join(work, 'a.txt'), join(temp, 'b.txt')] }, call())).toBeUndefined()
  expect(await files.admit('upload', { paths: ['a.txt'], uid: '1' }, call())).toEqual({ paths: [join(work, 'a.txt')], uid: '1' })
  expect(await files.admit('upload', { paths: 'a.txt' }, call())).toBeUndefined()
})

it('copies outside files that share a name separately and deletes the copies on close', async () => {
  const files = await sessionFiles()
  await mkdir(join(documents, 'old'))
  await writeFile(join(documents, 'cv.pdf'), 'new cv')
  await writeFile(join(documents, 'old', 'cv.pdf'), 'old cv')
  const admitted = await files.admit('upload', { paths: [join(documents, 'cv.pdf'), join(documents, 'old', 'cv.pdf')] }, call())
  const copies = admitted?.['paths'] as string[]
  expect(await Promise.all(copies.map(path => readFile(path, 'utf8')))).toEqual(['new cv', 'old cv'])
  expect(new Set(copies.map(path => dirname(path))).size).toBe(2)
  expect(copies.every(path => path.startsWith(temp) && path.endsWith('cv.pdf'))).toBe(true)
  await files.close()
  expect(await readdir(temp)).toEqual([])
  await expect(files.admit('upload', { paths: [join(documents, 'cv.pdf')] }, call())).rejects.toMatchObject({ code: 'BROWSER_CLOSED' })
  expect(await readdir(temp)).toEqual([])
})

it('starts no copy once the browser closed while a file was being checked', async () => {
  const cv = join(documents, 'cv.pdf')
  await writeFile(cv, 'cv')
  const files = await sessionFiles()
  const pending = files.admit('upload', { paths: [cv] }, call())
  const refusal = expect(pending).rejects.toThrow()
  await files.close()
  await refusal
  expect(await readdir(temp)).toEqual([])
})

it('refuses a file the read tool could not open: no read tool, a program call, a missing file and a folder', async () => {
  const cv = join(documents, 'cv.pdf')
  await writeFile(cv, 'cv')
  await expect((await sessionFiles({ read: false })).admit('upload', { paths: [cv] }, call())).rejects.toMatchObject(REFUSED)
  const files = await sessionFiles()
  await expect(files.admit('upload', { paths: [cv] }, call({ parent: {} as never }))).rejects.toThrow('a program can upload only')
  await expect((await sessionFiles({ host: 'server' })).admit('upload', { paths: [cv] }, call())).rejects.toMatchObject(REFUSED)
  await expect(files.admit('upload', { paths: [join(documents, 'none.pdf')] }, call())).rejects.toThrow('not found')
  await expect(files.admit('upload', { paths: [documents] }, call())).rejects.toThrow('not a regular file')
  expect(await readdir(temp)).toEqual([])
})

it('lets a call write only where the sandbox mode allows it, and always in the temp folder', async () => {
  const save = async (world: World, path: string) => (await sessionFiles(world)).admit('shot', { filePath: path }, call())
  await expect(save({ mode: 'read-only' }, join(work, 'new', 'page.png'))).rejects.toMatchObject(REFUSED)
  await expect(save({ mode: 'read-only' }, 'page.png')).rejects.toThrow('denied under read-only mode')
  await expect(save({ mode: 'read-only' }, join(temp, 'page.png'))).resolves.toBeUndefined()
  await expect(save({ mode: 'workspace-write' }, join(work, 'page.png'))).resolves.toBeUndefined()
  await expect(save({ mode: 'workspace-write' }, join(documents, 'page.png'))).rejects.toMatchObject(REFUSED)
  await expect(save({ mode: 'danger-full-access' }, join(documents, 'page.png'))).resolves.toBeUndefined()
  await expect(save({}, join(documents, 'page.png'))).resolves.toBeUndefined()
})
