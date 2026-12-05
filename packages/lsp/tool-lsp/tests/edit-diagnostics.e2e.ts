/**
 * Keyless real-server e2e for after-edit diagnostics: a scripted edit tool writes a TypeScript file to disk, and the
 * real `typescript-language-server` (a dev dependency of `dsh-lsp-stdio`) reports the type error it introduced, which
 * must appear in that edit's result; fixing the file must leave the next result clean.
 */

import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { provideWorkingDirectoryFixture } from '@hackdevcode/dsh-agent-loop-testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@hackdevcode/dsh-tools'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import LocalSubprocessRuntime from '@hackdevcode/dsh-subprocess-local'
import Lsp from '@hackdevcode/dsh-lsp'
import * as LspLocal from '@hackdevcode/dsh-lsp-stdio'
import * as ToolLsp from '@hackdevcode/dsh-tool-lsp'

// The server is installed beside the stdio provider; Windows runs the `.cmd` shim npm writes next to the script.
const stdioPackage = dirname(createRequire(import.meta.url).resolve('@hackdevcode/dsh-lsp-stdio/package.json'))
const serverBin = join(stdioPackage, 'node_modules', '.bin', process.platform === 'win32' ? 'typescript-language-server.cmd' : 'typescript-language-server')

let root: string
let ws: string
let ctx: Context

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lsp-edit-e2e-')))
  ws = join(root, 'proj')
  await mkdir(ws)
  await writeFile(join(ws, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'nodenext' } }))
  await writeFile(join(ws, 'shapes.ts'), 'export function area(r: number): number { return Math.PI * r * r }\n')

  ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(Lsp)
  await ctx.plugin(LocalFileSystem, { cwd: process.cwd() })
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LspLocal, {
    servers: { typescript: { command: serverBin, args: ['--stdio'], extensionToLanguage: { '.ts': 'typescript' } } },
  })
  await ctx.plugin(ToolLsp)
  ctx.tools.register(defineTool({
    name: 'write',
    description: 'scripted write',
    parameters: { file_path: { type: 'string', required: true }, content: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { path: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: `Wrote ${value.path}` }],
    },
    async execute(args) {
      const path = join(ws, args.file_path)
      await writeFile(path, args.content)
      return { path }
    },
  }))
}, 60_000)

afterAll(async () => {
  if (ctx) await ctx.fiber.dispose()
  if (root) await rm(root, { recursive: true, force: true })
})

let seq = 0
async function write(content: string): Promise<string> {
  const result = await executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: `w-${++seq}` as never,
    name: 'write',
    arguments: { file_path: 'use.ts', content },
    agent: { session: { header: { cwd: ws } } } as never,
  })
  expect(result.isError).toBe(false)
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

describe('diagnostics after an edit, real typescript-language-server', () => {
  it('shows the type error an edit introduced in that edit result, and nothing once it is fixed', async () => {
    const broken = await write("import { area } from './shapes.js'\nexport const label: string = area(2)\n")
    expect(broken).toContain('Language server diagnostics after this change (error and above):')
    expect(broken).toMatch(/use\.ts:2:14 error typescript 2322: Type 'number' is not assignable to type 'string'\./u)

    const fixed = await write("import { area } from './shapes.js'\nexport const label: string = String(area(2))\n")
    expect(fixed).toBe(`Wrote ${join(ws, 'use.ts')}`)
  }, 60_000)
})
