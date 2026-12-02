import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import Include from '@hackdevcode/cordis-plugin-include'
import Loader from '@hackdevcode/cordis-plugin-loader'
import LlmRuntime from '@hackdevcode/dsh-llm'
import type { GenerateOptions, StreamChunk, TokenUsage } from '@hackdevcode/dsh-llm'
import { remoteMethods } from '@hackdevcode/dsh-typert-protocol'
import LlmUsageLedger, { localDay } from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.useRealTimers()
})

async function home(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-usage-ledger-'))
  roots.push(root)
  return root
}

async function mount(root: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmUsageLedger, { home: root, saveDelayMs: 0 })
  return ctx
}

/** Run one model reply through the runtime's stream hook, as `ctx.llm.stream` does. */
async function reply(ctx: Context, provider: string, model: string, usages: TokenUsage[], fail = false): Promise<void> {
  async function * source(): AsyncIterable<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'hi' }
    for (const usage of usages) yield { type: 'usage', usage }
    if (fail) throw new Error('connection lost')
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const options = { provider, model, messages: [] } as unknown as GenerateOptions
  const stream = ctx.waterfall(ctx.llm, 'llm/stream', options, () => source())
  try {
    for await (const chunk of stream) void chunk
  } catch (error) {
    if (!fail) throw error
  }
}

const ledgerFile = (root: string) => join(root, 'usage', 'llm-usage.json')

describe('the token usage ledger', () => {
  it('counts the last usage each reply reported, per model, and sums every window', async () => {
    const ctx = await mount(await home())
    await reply(ctx, 'deepseek-official', 'deepseek-flash', [
      { inputTokens: 10, outputTokens: 1 },
      { inputTokens: 100, outputTokens: 40, cacheReadTokens: 900, cacheWriteTokens: 5, reasoningTokens: 12 },
    ])
    await reply(ctx, 'deepseek-official', 'deepseek-flash', [{ inputTokens: 50, outputTokens: 10 }])
    await reply(ctx, 'openrouter', 'anthropic/claude-sonnet', [{ inputTokens: 7, outputTokens: 3 }])
    // A reply that reported no usage is not counted.
    await reply(ctx, 'openrouter', 'anthropic/claude-sonnet', [])
    const summary = await ctx.llmUsage.summary()
    expect(summary.since).toBe(localDay(new Date()))
    expect(summary.today).toEqual({
      requests: 3, inputTokens: 157, outputTokens: 53, cacheReadTokens: 900, cacheWriteTokens: 5, reasoningTokens: 12, totalTokens: 1_115,
    })
    expect(summary.last7Days).toEqual(summary.today)
    expect(summary.last30Days).toEqual(summary.today)
    expect(summary.allTime).toEqual(summary.today)
    expect(summary.models.map(row => [row.provider, row.model, row.requests, row.totalTokens])).toEqual([
      ['deepseek-official', 'deepseek-flash', 2, 1_105],
      ['openrouter', 'anthropic/claude-sonnet', 1, 10],
    ])
    expect(summary.days).toHaveLength(30)
    expect(summary.days.at(-1)).toMatchObject({ date: localDay(new Date()), totalTokens: 1_115 })
  })

  it('counts the tokens of a reply that failed after the provider reported them', async () => {
    const ctx = await mount(await home())
    await reply(ctx, 'p', 'm', [{ inputTokens: 20, outputTokens: 2 }], true)
    expect((await ctx.llmUsage.summary()).today).toMatchObject({ requests: 1, totalTokens: 22 })
  })

  it('splits days into today, the last 7 and the last 30, and keeps older days in the all-time total', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 2, 12))
    const ctx = await mount(await home())
    const day = (back: number) => new Date(2026, 11, 2 - back, 9)
    ctx.llmUsage.record('p', 'm', { inputTokens: 1, outputTokens: 0 }, day(0))
    ctx.llmUsage.record('p', 'm', { inputTokens: 10, outputTokens: 0 }, day(6))
    ctx.llmUsage.record('p', 'm', { inputTokens: 100, outputTokens: 0 }, day(7))
    ctx.llmUsage.record('p', 'm', { inputTokens: 1_000, outputTokens: 0 }, day(29))
    ctx.llmUsage.record('p', 'm', { inputTokens: 10_000, outputTokens: 0 }, day(30))
    const summary = await ctx.llmUsage.summary()
    expect(summary.today.totalTokens).toBe(1)
    expect(summary.last7Days.totalTokens).toBe(11)
    expect(summary.last30Days.totalTokens).toBe(1_111)
    expect(summary.allTime.totalTokens).toBe(11_111)
    expect(summary.since).toBe('2026-11-02')
    expect(summary.days[0]).toMatchObject({ date: '2026-11-03', totalTokens: 1_000 })
    expect(summary.days.at(-1)).toMatchObject({ date: '2026-12-02', totalTokens: 1 })
  })

  it('saves the ledger and reads it back after a restart', async () => {
    const root = await home()
    const first = await mount(root)
    await reply(first, 'p', 'm', [{ inputTokens: 5, outputTokens: 5 }])
    await vi.waitFor(async () => { await stat(ledgerFile(root)) })
    contexts.splice(contexts.indexOf(first), 1)
    await first.fiber.dispose()
    const second = await mount(root)
    await reply(second, 'p', 'm', [{ inputTokens: 1, outputTokens: 1 }])
    expect((await second.llmUsage.summary()).allTime).toMatchObject({ requests: 2, totalTokens: 12 })
  })

  it('saves a pending count when it is disposed', async () => {
    const root = await home()
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmUsageLedger, { home: root, saveDelayMs: 60_000 })
    await reply(ctx, 'p', 'm', [{ inputTokens: 3, outputTokens: 4 }])
    await ctx.fiber.dispose()
    const saved = JSON.parse(await readFile(ledgerFile(root), 'utf8')) as { days: Record<string, Record<string, { inputTokens: number }>> }
    expect(Object.values(saved.days)[0]?.['p/m']?.inputTokens).toBe(3)
  })

  it('keeps a damaged ledger aside and starts a new one', async () => {
    const root = await home()
    await mkdir(join(root, 'usage'), { recursive: true })
    await writeFile(ledgerFile(root), '{ not json')
    const ctx = await mount(root)
    expect((await ctx.llmUsage.summary()).allTime.requests).toBe(0)
    expect(await readFile(`${ledgerFile(root)}.bad`, 'utf8')).toBe('{ not json')
    await reply(ctx, 'p', 'm', [{ inputTokens: 1, outputTokens: 1 }])
    expect((await ctx.llmUsage.summary()).allTime.requests).toBe(1)
  })

  it('stops counting once the plugin is disposed', async () => {
    const root = await home()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    const fiber = ctx.plugin(LlmUsageLedger, { home: root, saveDelayMs: 0 })
    await fiber
    const ledger = ctx.llmUsage
    await fiber.dispose()
    await reply(ctx, 'p', 'm', [{ inputTokens: 1, outputTokens: 1 }])
    expect((await ledger.summary()).allTime.requests).toBe(0)
  })

  it('serves its summary through the Loader and the remote service', async () => {
    const root = await home()
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@hackdevcode/dsh-llm'",
      "- name: '@hackdevcode/dsh-llm-usage-ledger'",
      '  config:',
      `    home: ${JSON.stringify(root)}`,
      '    saveDelayMs: 0',
      '',
    ].join('\n'))
    const ctx = new Context()
    contexts.push(ctx)
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@hackdevcode/dsh-llm', LlmRuntime],
      ['@hackdevcode/dsh-llm-usage-ledger', LlmUsageLedger],
    ])
    ctx.loader.internal = {
      version: 'v2',
      import(specifier: string) {
        if (!modules.has(specifier)) return Promise.reject(new Error(`unexpected Loader import: ${specifier}`))
        return Promise.resolve(modules.get(specifier))
      },
    } as unknown as NonNullable<typeof ctx.loader.internal>
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
    await reply(ctx, 'deepseek-official', 'deepseek-flash', [{ inputTokens: 2, outputTokens: 2 }])
    expect(remoteMethods(ctx.llmUsage).map(method => method.method)).toContain('summary')
    expect((await ctx.llmUsage.summary()).today.totalTokens).toBe(4)
    await vi.waitFor(async () => { expect(JSON.parse(await readFile(ledgerFile(root), 'utf8'))).toMatchObject({ version: 1 }) })
  })
})
