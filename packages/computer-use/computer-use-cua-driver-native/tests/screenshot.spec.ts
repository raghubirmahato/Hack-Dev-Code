import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import LlmRuntime, { LlmAdapter, ToolCallId } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import { capScreenshotExtra, registerDisplayTools, SCREENSHOT_EXTRA_TEXT_LIMIT } from '../src/displays.ts'
import type { DisplayBackend, OcrLine, WindowInfo } from '../src/displays.ts'

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

/** Minimal catalog adapter exposing one vision model and one text-only model. */
class RouteModalityAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    if (model === 'unknown') return Promise.reject(new Error('unknown model'))
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      inputModalities: model === 'vision' ? ['text', 'image'] : ['text'],
    })
  }

  stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    throw new Error('screenshot tests never stream')
  }
}

function fakeAgent(options: {
  optionModel?: string
  headerModel?: string
}): object {
  return {
    options: options.optionModel === undefined ? {} : { provider: 'mock', model: options.optionModel },
    session: {
      requestHeader: () => options.headerModel === undefined
        ? undefined
        : { config: { provider: 'mock', model: options.headerModel } },
    },
  }
}

function fakeDesktop(options: { controls?: string; ocr?: OcrLine[] } = {}): { backend: DisplayBackend; calls: string[] } {
  const calls: string[] = []
  const windows: WindowInfo[] = [
    { handle: 10, pid: 1, process: 'notepad', title: 'Notes', x: 100, y: 100, width: 800, height: 600, minimized: false, foreground: true },
  ]
  const backend: DisplayBackend = {
    list: async () => [{ index: 0, name: 'main', primary: true, x: 0, y: 0, width: 1920, height: 1080 }],
    capture: async (path, area) => {
      calls.push(`capture ${area === undefined ? 'all' : `${String(area.x)},${String(area.y)}`}`)
      await writeFile(path, PIXEL)
      return { width: 800, height: 600, scale: 1 }
    },
    pointer: async () => {},
    drag: async () => {},
    scroll: async () => {},
    keys: async () => {},
    type: async () => {},
    windows: async () => windows.map(w => ({ ...w })),
    window: async () => {},
    open: async () => {},
    readText: async (handle) => {
      calls.push(`readText ${String(handle)}`)
      return options.controls ?? '[1] Window "Notes"\n  [2] Button "Save" @(700,560)\n'
    },
    pressButton: async () => {},
    holdKeys: async () => {},
    place: async () => {},
    launch: async app => `Started ${app}`,
    ocr: async (area) => {
      calls.push(`ocr ${String(area.x)},${String(area.y)}`)
      return options.ocr ?? [{ text: 'Hello world', x: 120, y: 140, width: 100, height: 20 }]
    },
    close: () => {},
  }
  return { backend, calls }
}

function textOf(result: Awaited<ReturnType<typeof executeToolFixture>>): string {
  const first = result.content.find((block): block is { type: 'text'; text: string } => block.type === 'text')
  return first?.text ?? ''
}

describe('capScreenshotExtra', () => {
  it('returns text unchanged within the limit and truncates with a notice beyond it', () => {
    const short = '\nWindow controls:\n[1] Button "OK"'
    expect(capScreenshotExtra(short, 100)).toBe(short)

    const long = Array.from({ length: 400 }, (_, i) => `[${String(i + 1)}] Button "Item ${String(i + 1)}" @(100,200)`).join('\n')
    const capped = capScreenshotExtra(long, SCREENSHOT_EXTRA_TEXT_LIMIT)
    expect(capped.length).toBeLessThanOrEqual(SCREENSHOT_EXTRA_TEXT_LIMIT)
    expect(capped).toContain('truncated at 8000 characters')
  })
})

describe('desktop_screenshot text-only route defaults and controls option', () => {
  let ctx: Context

  beforeEach(async () => {
    ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['mock'], new RouteModalityAdapter())
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  async function runShot(
    backend: DisplayBackend,
    args: Record<string, unknown>,
    agent?: object,
  ): Promise<{ isError: boolean; text: string }> {
    await ctx.plugin({ inject: ['tools'], apply: (inner: Context) => { registerDisplayTools(inner, backend) } })
    const result = await executeToolFixture(ctx, {
      name: 'desktop_screenshot',
      callId: ToolCallId('shot-test'),
      arguments: args,
      signal: new AbortController().signal,
      ...(agent === undefined ? {} : { agent: agent as never }),
    })
    return { isError: result.isError, text: textOf(result) }
  }

  it('defaults ocr and controls to true for window captures on a text-only route, even with a vision describer', async () => {
    ctx.llm.registerImageDescriber({ describe: () => Promise.resolve('A screenshot description') })
    expect(ctx.llm.describesImages()).toBe(true)

    const { backend, calls } = fakeDesktop()
    const res = await runShot(backend, { title: 'Notes' }, fakeAgent({ optionModel: 'text-only' }))
    expect(res.isError).toBe(false)
    expect(calls).toEqual(['capture 100,100', 'readText 10', 'ocr 100,100'])
    expect(res.text).toContain('Window controls (numbered for desktop_element):')
    expect(res.text).toContain('[2] Button "Save" @(700,560)')
    expect(res.text).toContain('Text on screen (desktop centre points):')
    expect(res.text).toContain('Hello world')
  })

  it('resolves the route from the session request header before agent options', async () => {
    const { backend, calls } = fakeDesktop()
    // Agent option says vision, but latest session request header routed to text-only.
    const res = await runShot(backend, { title: 'Notes' }, fakeAgent({ optionModel: 'vision', headerModel: 'text-only' }))
    expect(res.isError).toBe(false)
    expect(calls).toEqual(['capture 100,100', 'readText 10', 'ocr 100,100'])
    expect(res.text).toContain('[2] Button "Save"')
  })

  it('keeps ocr and controls off by default for image-capable routes, and honors explicit controls: true', async () => {
    const first = fakeDesktop()
    const plain = await runShot(first.backend, { title: 'Notes' }, fakeAgent({ optionModel: 'vision' }))
    expect(plain.isError).toBe(false)
    expect(first.calls).toEqual(['capture 100,100'])
    expect(plain.text).not.toContain('Window controls')
    expect(plain.text).not.toContain('Text on screen')

    await ctx.fiber.dispose()
    ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['mock'], new RouteModalityAdapter())

    const second = fakeDesktop()
    const explicit = await runShot(second.backend, { title: 'Notes', controls: true }, fakeAgent({ optionModel: 'vision' }))
    expect(explicit.isError).toBe(false)
    expect(second.calls).toEqual(['capture 100,100', 'readText 10'])
    expect(explicit.text).toContain('[2] Button "Save" @(700,560)')
    expect(explicit.text).not.toContain('Text on screen')
  })

  it('lets explicit ocr: false and controls: false override text-only defaults', async () => {
    const { backend, calls } = fakeDesktop()
    const res = await runShot(
      backend,
      { title: 'Notes', ocr: false, controls: false },
      fakeAgent({ optionModel: 'text-only' }),
    )
    expect(res.isError).toBe(false)
    expect(calls).toEqual(['capture 100,100'])
    expect(res.text).not.toContain('Window controls')
    expect(res.text).not.toContain('Text on screen')
  })

  it('keeps defaults unchanged when the model route cannot be resolved', async () => {
    const { backend, calls } = fakeDesktop()
    const res = await runShot(backend, { title: 'Notes' }, fakeAgent({ optionModel: 'unknown' }))
    expect(res.isError).toBe(false)
    expect(calls).toEqual(['capture 100,100'])
    expect(res.text).not.toContain('Window controls')
    expect(res.text).not.toContain('Text on screen')
  })

  it('caps combined extra controls and OCR text at 8000 characters and reports truncation', async () => {
    const hugeControls = Array.from(
      { length: 260 },
      (_, i) => `  [${String(i + 1)}] Button "Control item number ${String(i + 1)} with a long label" @(100,200)`,
    ).join('\n')
    const { backend } = fakeDesktop({ controls: hugeControls })
    const res = await runShot(backend, { title: 'Notes' }, fakeAgent({ optionModel: 'text-only' }))
    expect(res.isError).toBe(false)
    const controlsIndex = res.text.indexOf('\nWindow controls')
    expect(controlsIndex).toBeGreaterThan(0)
    const extra = res.text.slice(controlsIndex)
    expect(extra.length).toBeLessThanOrEqual(SCREENSHOT_EXTRA_TEXT_LIMIT)
    expect(extra).toContain('truncated at 8000 characters')
  })
})
