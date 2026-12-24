import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { describe, expect, it } from 'vitest'
import { MemorySessionDataService, provideWorkingDirectoryFixture } from '@hackdevcode/dsh-agent-loop-testkit'
import { join, resolve } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime, { defineTool, ToolArgsError } from '@hackdevcode/dsh-tools'
import Lsp, { LspError, type LspDiagnostic, type LspProvider, type LspProviderDiagnosticsRequest, type LspProviderId } from '@hackdevcode/dsh-lsp'
import * as ToolLsp from '@hackdevcode/dsh-tool-lsp'
import { changedFiles, formatDiagnostics } from '@hackdevcode/dsh-tool-lsp'
import { brandString } from '@hackdevcode/dsh-brand'

const workspaceRoot = resolve('/virtual/workspace')
const at = (line: number, character: number) => ({ start: { line, character }, end: { line, character: character + 3 } })
const typeError: LspDiagnostic = { range: at(1, 13), severity: 'error', message: "Type 'number' is not assignable to type 'string'.", source: 'typescript', code: '2322' }
const unused: LspDiagnostic = { range: at(0, 0), severity: 'hint', message: "'x' is declared but never read." }

/** A provider answering diagnostics only, recording each request. */
function diagnosticsProvider(
  respond: (request: LspProviderDiagnosticsRequest, signal?: AbortSignal) => Promise<readonly LspDiagnostic[] | undefined>,
): LspProvider & { seen: LspProviderDiagnosticsRequest[] } {
  const seen: LspProviderDiagnosticsRequest[] = []
  return {
    id: brandString<LspProviderId>('stub'),
    extensionToLanguage: { '.ts': 'typescript' },
    seen,
    query: () => Promise.reject(new Error('not used')),
    diagnostics(request, signal) {
      seen.push(request)
      return respond(request, signal)
    },
  }
}

/** Mount the tool stack with a scripted `edit` tool that reports the path it was given, or fails on `fail: true`. */
async function mount(provider: LspProvider, config: ToolLsp.Config = {}): Promise<Context> {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(Lsp)
  ;(ctx.lsp as Lsp).registerProvider(provider)
  await ctx.plugin(ToolLsp, config)
  ctx.tools.register(defineTool({
    name: 'edit',
    description: 'scripted edit',
    parameters: { file_path: { type: 'string', required: true }, fail: { type: 'boolean' } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { path: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: `Edited ${value.path}` }],
    },
    execute(args) {
      if (args.fail === true) throw new ToolArgsError(['old_string not found'])
      return Promise.resolve({ path: join(workspaceRoot, args.file_path) })
    },
  }))
  return ctx
}

let seq = 0
function edit(ctx: Context, args: Record<string, unknown>, signal = new AbortController().signal) {
  return executeToolFixture(ctx, {
    signal,
    callId: `e-${++seq}` as never,
    name: 'edit',
    arguments: args,
    agent: { session: { header: { cwd: workspaceRoot } } } as never,
  })
}

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('\n---\n')
}

describe('changedFiles', () => {
  it('reads edit/write paths, completed patch changes without deletions, and str_replace_editor mutations', () => {
    expect(changedFiles('edit', {}, { path: '/w/a.ts' })).toEqual(['/w/a.ts'])
    expect(changedFiles('write', {}, { path: '/w/b.ts' })).toEqual(['/w/b.ts'])
    expect(changedFiles('apply_patch', {}, {
      operations: [
        { changes: [{ path: '/w/a.ts', before: 'x', after: 'y' }, { path: '/w/gone.ts', before: 'x', after: null }] },
        { changes: [{ path: '/w/a.ts', before: 'y', after: 'z' }, { path: '/w/new.ts', before: null, after: 'n' }] },
        { status: 'skipped' },
      ],
    })).toEqual(['/w/a.ts', '/w/new.ts'])
    expect(changedFiles('str_replace_editor', { command: 'str_replace', path: '/w/c.ts' }, {})).toEqual(['/w/c.ts'])
    expect(changedFiles('str_replace_editor', { command: 'view', path: '/w/c.ts' }, {})).toEqual([])
    expect(changedFiles('read', {}, { path: '/w/a.ts' })).toEqual([])
  })
})

describe('formatDiagnostics', () => {
  const options = { minSeverity: 'error' as const, maxDiagnostics: 20 }

  it('lists one-based positions with workspace-relative paths and keeps only the minimum severity and above', () => {
    const block = formatDiagnostics([{ path: join(workspaceRoot, 'src', 'a.ts'), kind: 'diagnostics', diagnostics: [unused, typeError] }], workspaceRoot, options)
    expect(block).toBe([
      'Language server diagnostics after this change (error and above):',
      "src/a.ts:2:14 error typescript 2322: Type 'number' is not assignable to type 'string'.",
    ].join('\n'))
  })

  it('says nothing for a clean file, indents multi-line messages, and counts what the cap left out', () => {
    expect(formatDiagnostics([{ path: join(workspaceRoot, 'a.ts'), kind: 'diagnostics', diagnostics: [unused] }], workspaceRoot, options)).toBeUndefined()
    const many = Array.from({ length: 3 }, (_, line): LspDiagnostic => ({ range: at(line, 0), severity: 'warning', message: `first\nsecond ${line}` }))
    expect(formatDiagnostics([{ path: '/elsewhere/b.py', kind: 'diagnostics', diagnostics: many }], workspaceRoot, { minSeverity: 'hint', maxDiagnostics: 2 })).toBe([
      'Language server diagnostics after this change (hint and above):',
      '/elsewhere/b.py:1:1 warning: first\n    second 0',
      '/elsewhere/b.py:2:1 warning: first\n    second 1',
      '... 1 more not shown',
    ].join('\n'))
  })

  it('adds a note for a file whose diagnostics could not be read', () => {
    expect(formatDiagnostics([{ path: join(workspaceRoot, 'a.ts'), kind: 'unavailable', reason: 'server crashed' }], workspaceRoot, options))
      .toBe('Diagnostics for a.ts are unavailable: server crashed')
  })
})

describe('diagnostics after an edit', () => {
  it('appends a type error the edit introduced to the edit result', async () => {
    const provider = diagnosticsProvider(() => Promise.resolve([unused, typeError]))
    const ctx = await mount(provider)
    const result = await edit(ctx, { file_path: 'a.ts' })
    expect(result.isError).toBe(false)
    expect(provider.seen).toEqual([{ filePath: join(workspaceRoot, 'a.ts'), workspaceRoot, languageId: 'typescript' }])
    expect(text(result)).toBe([
      `Edited ${join(workspaceRoot, 'a.ts')}`,
      '---',
      'Language server diagnostics after this change (error and above):',
      "a.ts:2:14 error typescript 2322: Type 'number' is not assignable to type 'string'.",
    ].join('\n'))
  })

  it('honors a lower minimum severity', async () => {
    const ctx = await mount(diagnosticsProvider(() => Promise.resolve([unused])), { diagnosticsMinSeverity: 'hint' })
    expect(text(await edit(ctx, { file_path: 'a.ts' }))).toContain("a.ts:1:1 hint: 'x' is declared but never read.")
  })

  it('leaves the result alone for a clean file, a file no provider handles, a failed edit, and when turned off', async () => {
    const provider = diagnosticsProvider(() => Promise.resolve([]))
    const ctx = await mount(provider)
    expect(text(await edit(ctx, { file_path: 'a.ts' }))).toBe(`Edited ${join(workspaceRoot, 'a.ts')}`)
    expect(text(await edit(ctx, { file_path: 'notes.md' }))).toBe(`Edited ${join(workspaceRoot, 'notes.md')}`)
    const failed = await edit(ctx, { file_path: 'a.ts', fail: true })
    expect(failed.isError).toBe(true)
    expect(text(failed)).not.toContain('diagnostics')
    expect(provider.seen).toHaveLength(1)

    const off = diagnosticsProvider(() => Promise.resolve([typeError]))
    const quiet = await mount(off, { diagnosticsAfterEdit: false })
    expect(text(await edit(quiet, { file_path: 'a.ts' }))).toBe(`Edited ${join(workspaceRoot, 'a.ts')}`)
    expect(off.seen).toHaveLength(0)
  })

  it('keeps the edit successful and says why when the server fails or runs out of time', async () => {
    const failing = await mount(diagnosticsProvider(() => Promise.reject(new LspError('server exited', 'LSP_SERVER_EXITED'))))
    const failed = await edit(failing, { file_path: 'a.ts' })
    expect(failed.isError).toBe(false)
    expect(text(failed)).toContain('Diagnostics for a.ts are unavailable: server exited')

    const hanging = await mount(diagnosticsProvider((_request, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        reject(signal.reason as Error)
      }, { once: true })
    })), { diagnosticsTimeoutMs: 50 })
    const slow = await edit(hanging, { file_path: 'a.ts' })
    expect(slow.isError).toBe(false)
    expect(text(slow)).toContain('Diagnostics for a.ts are unavailable: the language server did not answer within 50 ms')
  })

  it('passes a cancelled call through without a note', async () => {
    const controller = new AbortController()
    const ctx = await mount(diagnosticsProvider((_request, signal) => {
      controller.abort()
      return Promise.reject(signal?.reason as Error)
    }))
    const result = await edit(ctx, { file_path: 'a.ts' }, controller.signal)
    expect(text(result)).not.toContain('Diagnostics')
  })
})
