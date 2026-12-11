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
import LlmUsageLedger, { computeUsageCostUsd, localDay, roundUsd } from '../src/index.ts'
import type { LlmPricingTable } from '../src/types.ts'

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

async function mount(root: string, pricing?: LlmPricingTable) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmUsageLedger, { home: root, saveDelayMs: 0, ...pricing === undefined ? {} : { pricing } })
  return ctx
}

/** Run one model reply through the runtime's stream hook, as `ctx.llm.stream` does. */
async function reply(
  ctx: Context,
  provider: string,
  model: string,
  usages: TokenUsage[],
  options: { readonly fail?: boolean; readonly sessionId?: string } = {},
): Promise<void> {
  const fail = options.fail === true
  async function * source(): AsyncIterable<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'hi' }
    for (const usage of usages) yield { type: 'usage', usage }
    if (fail) throw new Error('connection lost')
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const request = {
    provider,
    model,
    messages: [],
    ...options.sessionId === undefined ? {} : { sessionId: options.sessionId },
  } as unknown as GenerateOptions
  const stream = ctx.waterfall(ctx.llm, 'llm/stream', request, () => source())
  try {
    for await (const chunk of stream) void chunk
  } catch (error) {
    if (!fail) throw error
  }
}

/** Emit an optional cross-plugin Host event without adding hard package dependencies to the test harness. */
function emitHostEvent(ctx: Context, name: string, ...args: unknown[]): void {
  const bus = ctx as unknown as { emit(event: string, ...params: unknown[]): void }
  bus.emit(name, ...args)
}

const ledgerFile = (root: string) => join(root, 'usage', 'llm-usage.json')

describe('the token usage ledger', () => {
  it('counts the last usage each reply reported, per model, and leaves unpriced models without a cost', async () => {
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
      requests: 3,
      inputTokens: 157,
      outputTokens: 53,
      cacheReadTokens: 900,
      cacheWriteTokens: 5,
      reasoningTokens: 12,
      totalTokens: 1_115,
      unpricedRequests: 3,
    })
    expect(summary.today.costUsd).toBeUndefined()
    expect(Object.hasOwn(summary.today, 'costUsd')).toBe(false)
    expect(summary.last7Days).toEqual(summary.today)
    expect(summary.last30Days).toEqual(summary.today)
    expect(summary.allTime).toEqual(summary.today)
    expect(summary.models.map(row => [row.provider, row.model, row.requests, row.totalTokens, row.costUsd])).toEqual([
      ['deepseek-official', 'deepseek-flash', 2, 1_105, undefined],
      ['openrouter', 'anthropic/claude-sonnet', 1, 10, undefined],
    ])
    expect(summary.days).toHaveLength(30)
    expect(summary.days.at(-1)).toMatchObject({ date: localDay(new Date()), totalTokens: 1_115, unpricedRequests: 3 })
    expect(summary.days.at(-1)?.costUsd).toBeUndefined()
  })

  it('ships an empty pricing table by default and treats unpriced models as undefined, never 0', () => {
    expect(LlmUsageLedger.Config({})).toMatchObject({ pricing: {} })
    expect(() => LlmUsageLedger.Config({
      pricing: { p: { m: { inputPerMillionUsd: -0.5, outputPerMillionUsd: 1 } } },
    })).toThrow()
    expect(computeUsageCostUsd({ inputTokens: 1_000, outputTokens: 500 }, undefined)).toBeUndefined()
    // Explicitly configured $0 rates are priced at 0 (distinct from unpriced).
    expect(computeUsageCostUsd(
      { inputTokens: 1_000, outputTokens: 500, cacheReadTokens: 100, cacheWriteTokens: 50 },
      { inputPerMillionUsd: 0, outputPerMillionUsd: 0, cacheReadPerMillionUsd: 0, cacheWritePerMillionUsd: 0 },
    )).toBe(0)
    // Omitting cache rates still prices replies with no cache tokens, but never invents a rate when cache tokens appear.
    const noCachePrice = { inputPerMillionUsd: 2, outputPerMillionUsd: 8 }
    expect(computeUsageCostUsd({ inputTokens: 500_000, outputTokens: 250_000 }, noCachePrice)).toBe(3)
    expect(computeUsageCostUsd({ inputTokens: 500_000, outputTokens: 250_000, cacheReadTokens: 1 }, noCachePrice)).toBeUndefined()
    expect(computeUsageCostUsd({ inputTokens: 500_000, outputTokens: 250_000, cacheWriteTokens: 1 }, noCachePrice)).toBeUndefined()
  })

  it('falls back to the live agent initiator and sessions store when GenerateOptions omits sessionId', async () => {
    const pricing: LlmPricingTable = { p: { m: { inputPerMillionUsd: 1, outputPerMillionUsd: 2 } } }
    const ctx = await mount(await home(), pricing)
    const provider = ctx as unknown as { provide(name: string, value: unknown): void }
    provider.provide('agents', { currentInitiator: () => ({ id: 'agent-child', session: { id: 'child-live' } }) })
    provider.provide('sessions', {
      get: (id: string) => id === 'child-live'
        ? { id: 'child-live', header: { id: 'child-live', origin: 'subagent', parentSession: 'parent-live' } }
        : undefined,
    })
    // Stream call omits sessionId; ledger derives child-live from initiator and parent-live from sessions.
    await reply(ctx, 'p', 'm', [{ inputTokens: 1_000_000, outputTokens: 0 }])
    const parent = await ctx.llmUsage.sessionUsage('parent-live')
    expect(parent.children).toEqual(['child-live'])
    expect(parent.total.costUsd).toBe(1)
  })

  it('computes USD cost for a cache-read/write mix without double-counting reasoning tokens', async () => {
    const pricing: LlmPricingTable = {
      openrouter: {
        'anthropic/claude-sonnet': {
          inputPerMillionUsd: 3,
          outputPerMillionUsd: 15,
          cacheReadPerMillionUsd: 0.3,
          cacheWritePerMillionUsd: 3.75,
        },
      },
    }
    const ctx = await mount(await home(), pricing)
    // 1,000 * $3 + 500 * $15 + 10,000 * $0.30 + 2,000 * $3.75 = (3000 + 7500 + 3000 + 7500) / 1e6 = $0.021
    // Reasoning tokens (200) are already part of outputTokens (500) and must not be billed twice.
    const entry = ctx.llmUsage.record('openrouter', 'anthropic/claude-sonnet', {
      inputTokens: 1_000,
      outputTokens: 500,
      reasoningTokens: 200,
      cacheReadTokens: 10_000,
      cacheWriteTokens: 2_000,
    })
    expect(entry.costUsd).toBe(0.021)
    expect(entry.unpricedRequests).toBeUndefined()

    // An unpriced model recorded alongside it keeps the priced cost and reports unpricedRequests.
    const unpriced = ctx.llmUsage.record('local', 'unlisted-model', { inputTokens: 500, outputTokens: 250 })
    expect(unpriced.costUsd).toBeUndefined()
    expect(Object.hasOwn(unpriced, 'costUsd')).toBe(false)
    expect(unpriced.unpricedRequests).toBe(1)

    const summary = await ctx.llmUsage.summary()
    expect(summary.today.costUsd).toBe(0.021)
    expect(summary.today.unpricedRequests).toBe(1)
    expect(summary.models).toEqual([
      expect.objectContaining({
        provider: 'openrouter',
        model: 'anthropic/claude-sonnet',
        totalTokens: 13_500,
        costUsd: 0.021,
      }),
      expect.objectContaining({
        provider: 'local',
        model: 'unlisted-model',
        totalTokens: 750,
        unpricedRequests: 1,
      }),
    ])
    expect(summary.models[1]?.costUsd).toBeUndefined()
  })

  it('rounds USD costs to micro-dollars without floating-point drift or cumulative rounding error', async () => {
    expect(roundUsd(0.1 + 0.2)).toBe(0.3)
    expect(roundUsd(0.0000015)).toBe(0.000002)
    expect(roundUsd(0.0000014)).toBe(0.000001)
    expect(Object.is(roundUsd(-0), 0)).toBe(true)

    const pricing: LlmPricingTable = {
      p: {
        tenth: { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0 },
        fifth: { inputPerMillionUsd: 0.2, outputPerMillionUsd: 0 },
        micro: { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0 },
        tiny: { inputPerMillionUsd: 0.4, outputPerMillionUsd: 0 },
      },
    }
    const ctx = await mount(await home(), pricing)

    // 0.1 + 0.2 across two replies must equal 0.3 exactly, not 0.30000000000000004.
    const first = ctx.llmUsage.record('p', 'tenth', { inputTokens: 1_000_000, outputTokens: 0 }, new Date(), { sessionId: 's-drift' })
    const second = ctx.llmUsage.record('p', 'fifth', { inputTokens: 1_000_000, outputTokens: 0 }, new Date(), { sessionId: 's-drift' })
    expect(first.costUsd).toBe(0.1)
    expect(second.costUsd).toBe(0.2)
    expect((await ctx.llmUsage.sessionUsage('s-drift')).total.costUsd).toBe(0.3)

    // 10 replies of 10 tokens at $0.15/1M = $0.0000015 each (individually rounds to $0.000002),
    // but accumulated in nanodollars the 10-call total is exact: $0.000015 (not $0.000020).
    for (let index = 0; index < 10; index += 1) {
      const recorded = ctx.llmUsage.record('p', 'micro', { inputTokens: 10, outputTokens: 0 }, new Date(), { sessionId: 's-accum' })
      expect(recorded.costUsd).toBe(0.000002)
    }
    expect((await ctx.llmUsage.sessionUsage('s-accum')).total.costUsd).toBe(0.000015)

    // 3 sub-micro-dollar replies of 1 token at $0.40/1M ($0.0000004 each) sum to $0.0000012 -> $0.000001.
    for (let index = 0; index < 3; index += 1) {
      const recorded = ctx.llmUsage.record('p', 'tiny', { inputTokens: 1, outputTokens: 0 }, new Date(), { sessionId: 's-tiny' })
      expect(recorded.costUsd).toBe(0)
    }
    expect((await ctx.llmUsage.sessionUsage('s-tiny')).total.costUsd).toBe(0.000001)
  })

  it('attributes cost to sessions, rolls up multi-level subagent trees, and ignores non-subagent forks', async () => {
    const pricing: LlmPricingTable = {
      acme: {
        pro: { inputPerMillionUsd: 2, outputPerMillionUsd: 10, cacheReadPerMillionUsd: 0.5, cacheWritePerMillionUsd: 2.5 },
        fast: { inputPerMillionUsd: 0.5, outputPerMillionUsd: 1 },
      },
    }
    const rootDir = await home()
    const ctx = await mount(rootDir, pricing)

    // Live Host events establish subagent lineage: root -> child-a -> grandchild, and root -> child-b.
    emitHostEvent(ctx, 'session/created', { id: 'child-a', header: { id: 'child-a', origin: 'subagent', parentSession: 'root' } })
    emitHostEvent(ctx, 'session/created', { id: 'grandchild', header: { id: 'grandchild', origin: 'subagent', parentSession: 'child-a' } })
    emitHostEvent(ctx, 'subagent/start', { id: 'child-b', parentSessionId: 'root' })
    // An ordinary fork carries parentSession without origin: 'subagent' and must NOT roll into root.
    emitHostEvent(ctx, 'session/created', { id: 'ordinary-fork', header: { id: 'ordinary-fork', parentSession: 'root' } })

    // root spends $0.012 (1,000 * $2 + 1,000 * $10) / 1e6
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 1_000, outputTokens: 1_000 }], { sessionId: 'root' })
    // child-a makes 0 direct calls; grandchild spends $0.0025 (1,000 * $0.5 + 2,000 * $1) / 1e6
    await reply(ctx, 'acme', 'fast', [{ inputTokens: 1_000, outputTokens: 2_000 }], { sessionId: 'grandchild' })
    // child-b makes one priced call ($0.001) and one unpriced call
    await reply(ctx, 'acme', 'fast', [{ inputTokens: 2_000, outputTokens: 0 }], { sessionId: 'child-b' })
    await reply(ctx, 'other', 'unpriced', [{ inputTokens: 500, outputTokens: 500 }], { sessionId: 'child-b' })
    // ordinary-fork spends $0.010 on its own and stays separate from root
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 0, outputTokens: 1_000 }], { sessionId: 'ordinary-fork' })

    const rootUsage = await ctx.llmUsage.sessionUsage('root')
    expect(rootUsage.parentSessionId).toBeUndefined()
    expect(rootUsage.children).toEqual(['child-a', 'child-b'])
    expect(rootUsage.descendantCount).toBe(3)
    expect(rootUsage.own).toMatchObject({ requests: 1, totalTokens: 2_000, costUsd: 0.012 })
    expect(rootUsage.own.unpricedRequests).toBeUndefined()
    // 0.012 + 0.0025 + 0.001 = 0.0155, plus 1 unpriced request in child-b
    expect(rootUsage.total).toMatchObject({ requests: 4, totalTokens: 8_000, costUsd: 0.0155, unpricedRequests: 1 })
    expect(rootUsage.models.map(row => [row.provider, row.model, row.totalTokens, row.costUsd])).toEqual([
      ['acme', 'fast', 5_000, 0.0035],
      ['acme', 'pro', 2_000, 0.012],
      ['other', 'unpriced', 1_000, undefined],
    ])

    const childAUsage = await ctx.llmUsage.sessionUsage('child-a')
    expect(childAUsage.parentSessionId).toBe('root')
    expect(childAUsage.children).toEqual(['grandchild'])
    expect(childAUsage.descendantCount).toBe(1)
    expect(childAUsage.own).toMatchObject({ requests: 0, totalTokens: 0 })
    expect(childAUsage.own.costUsd).toBeUndefined()
    expect(childAUsage.total).toMatchObject({ requests: 1, totalTokens: 3_000, costUsd: 0.0025 })

    const forkUsage = await ctx.llmUsage.sessionUsage('ordinary-fork')
    expect(forkUsage.parentSessionId).toBeUndefined()
    expect(forkUsage.total).toMatchObject({ requests: 1, totalTokens: 1_000, costUsd: 0.01 })

    // Unknown session returns zero counts with costUsd omitted.
    const unknownUsage = await ctx.llmUsage.sessionUsage('does-not-exist')
    expect(unknownUsage).toEqual({
      sessionId: 'does-not-exist',
      own: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 0 },
      total: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 0 },
      models: [],
      children: [],
      descendantCount: 0,
    })

    // Persisted session spend and multi-level subagent parent links survive a restart (even with 0-call child-a).
    await vi.waitFor(async () => { await stat(ledgerFile(rootDir)) })
    contexts.splice(contexts.indexOf(ctx), 1)
    await ctx.fiber.dispose()

    const restarted = await mount(rootDir, pricing)
    const afterRestart = await restarted.llmUsage.sessionUsage('root')
    expect(afterRestart.children).toEqual(['child-a', 'child-b'])
    expect(afterRestart.descendantCount).toBe(3)
    expect(afterRestart.own.costUsd).toBe(0.012)
    expect(afterRestart.total.costUsd).toBe(0.0155)
    expect(afterRestart.total.unpricedRequests).toBe(1)
  })

  it('guards against cyclic parent links on disk and loads legacy v1 ledgers as unpriced', async () => {
    const rootDir = await home()
    await mkdir(join(rootDir, 'usage'), { recursive: true })
    // Legacy v1 file without costNanoUsd, pricedRequests, or sessions — historical counts stay unpriced, never 0.
    await writeFile(ledgerFile(rootDir), JSON.stringify({
      version: 1,
      since: '2026-11-01',
      days: { '2026-11-01': { 'p/m': { requests: 2, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 } } },
      archived: {},
      sessions: {
        a: { parentSessionId: 'b', lastDay: '2026-11-01', routes: { 'p/m': { requests: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, costNanoUsd: 1_000_000, pricedRequests: 1 } } },
        b: { parentSessionId: 'a', lastDay: '2026-11-01', routes: { 'p/m': { requests: 1, inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, costNanoUsd: 2_000_000, pricedRequests: 1 } } },
      },
    }))
    const ctx = await mount(rootDir)
    const summary = await ctx.llmUsage.summary()
    expect(summary.allTime.costUsd).toBeUndefined()
    expect(summary.allTime.unpricedRequests).toBe(2)

    const cycle = await ctx.llmUsage.sessionUsage('a')
    expect(cycle.descendantCount).toBe(1)
    expect(cycle.total.requests).toBe(2)
    expect(cycle.total.costUsd).toBe(0.003)
  })

  it('counts the tokens of a reply that failed after the provider reported them', async () => {
    const ctx = await mount(await home())
    await reply(ctx, 'p', 'm', [{ inputTokens: 20, outputTokens: 2 }], { fail: true })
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

  it('serves priced summaries and subagent-tree roll-ups through a real Loader cordis.yml composition', async () => {
    const root = await home()
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@hackdevcode/dsh-llm'",
      "- name: '@hackdevcode/dsh-llm-usage-ledger'",
      '  config:',
      `    home: ${JSON.stringify(root)}`,
      '    saveDelayMs: 0',
      '    pricing:',
      '      deepseek-official:',
      '        deepseek-flash:',
      '          inputPerMillionUsd: 0.5',
      '          outputPerMillionUsd: 2',
      '          cacheReadPerMillionUsd: 0.05',
      '          cacheWritePerMillionUsd: 0.6',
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

    emitHostEvent(ctx, 'session/created', { id: 'sub-1', header: { id: 'sub-1', origin: 'subagent', parentSession: 'main-1' } })
    // main-1: (100,000 * 0.5 + 50,000 * 2 + 200,000 * 0.05 + 10,000 * 0.6) / 1e6 = (50000 + 100000 + 10000 + 6000) / 1e6 = $0.166
    await reply(ctx, 'deepseek-official', 'deepseek-flash', [
      { inputTokens: 100_000, outputTokens: 50_000, cacheReadTokens: 200_000, cacheWriteTokens: 10_000, reasoningTokens: 20_000 },
    ], { sessionId: 'main-1' })
    // sub-1: (20,000 * 0.5 + 10,000 * 2) / 1e6 = $0.03
    await reply(ctx, 'deepseek-official', 'deepseek-flash', [
      { inputTokens: 20_000, outputTokens: 10_000 },
    ], { sessionId: 'sub-1' })
    // unpriced reply on main-1 stays unpriced
    await reply(ctx, 'ollama', 'local-model', [{ inputTokens: 1_000, outputTokens: 500 }], { sessionId: 'main-1' })

    expect(remoteMethods(ctx.llmUsage).map(method => method.method)).toEqual(
      expect.arrayContaining(['summary', 'sessionUsage', 'goalUsage', 'scheduleUsage']),
    )
    const summary = await ctx.llmUsage.summary()
    expect(summary.today.totalTokens).toBe(391_500)
    expect(summary.today.costUsd).toBe(0.196)
    expect(summary.today.unpricedRequests).toBe(1)

    const session = await ctx.llmUsage.sessionUsage('main-1')
    expect(session.own.costUsd).toBe(0.166)
    expect(session.own.unpricedRequests).toBe(1)
    expect(session.total.costUsd).toBe(0.196)
    expect(session.total.unpricedRequests).toBe(1)
    expect(session.children).toEqual(['sub-1'])
    expect(session.descendantCount).toBe(1)

    await vi.waitFor(async () => {
      const saved = JSON.parse(await readFile(ledgerFile(root), 'utf8')) as {
        version: number
        sessions: Record<string, { parentSessionId?: string }>
      }
      expect(saved.version).toBe(1)
      expect(saved.sessions['sub-1']?.parentSessionId).toBe('main-1')
    })
  })

  it('records goalId and scheduleId from Host events and explicit attribution, rolls subagents in, and persists totals', async () => {
    const pricing: LlmPricingTable = {
      acme: {
        pro: { inputPerMillionUsd: 2, outputPerMillionUsd: 10 },
      },
    }
    const rootDir = await home()
    const ctx = await mount(rootDir, pricing)

    // Subagent (and grandchild) under a goal-running session inherit the active goalId from real GoalChanged (`change.goal`).
    emitHostEvent(ctx, 'session/created', { id: 'goal-child', header: { id: 'goal-child', origin: 'subagent', parentSession: 'goal-main' } })
    emitHostEvent(ctx, 'session/created', { id: 'goal-grandchild', header: { id: 'goal-grandchild', origin: 'subagent', parentSession: 'goal-child' } })
    emitHostEvent(ctx, 'goal/changed', {
      agent: { id: 'goal-main', session: { id: 'goal-main' } },
      change: { operation: 'create', goal: { id: 'goal-42', phase: 'active' } },
    })
    // goal-main spends $0.012, goal-child spends $0.002, goal-grandchild spends $0.002 -> goal-42 total = $0.016 (no double-counting).
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 1_000, outputTokens: 1_000 }], { sessionId: 'goal-main' })
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 1_000, outputTokens: 0 }], { sessionId: 'goal-child' })
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 1_000, outputTokens: 0 }], { sessionId: 'goal-grandchild' })
    // Stopping the goal stops further replies from being attributed to goal-42.
    emitHostEvent(ctx, 'goal/changed', {
      agent: { id: 'goal-main', session: { id: 'goal-main' } },
      change: { operation: 'complete', goal: { id: 'goal-42', phase: 'completed' } },
    })
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 5_000, outputTokens: 0 }], { sessionId: 'goal-main' })

    // Scheduled delivery attaches scheduleId from the reminder payload; [SCHEDULE CHANGE] leaves it intact;
    // multi-schedule batch and human user turns clear it so stale schedules are never billed.
    emitHostEvent(ctx, 'session/created', { id: 'sched-child', header: { id: 'sched-child', origin: 'subagent', parentSession: 'sched-main' } })
    emitHostEvent(ctx, 'session/event', { id: 'sched-main' }, {
      type: 'user/message',
      data: {
        source: { kind: 'schedule' },
        content: [{ type: 'text', text: '[SCHEDULE REMINDER]\nschedule_id_json: "nightly-audit"\noccurrence_at: 2026-09-16T01:00:00.000Z' }],
      },
    })
    // Change notice does not clear active schedule attribution.
    emitHostEvent(ctx, 'session/event', { id: 'sched-main' }, {
      type: 'user/message',
      data: {
        source: { kind: 'schedule' },
        content: [{ type: 'text', text: '[SCHEDULE CHANGE]\nschedule_id_json: "other-task"' }],
      },
    })
    // sched-main spends $0.002, sched-child spends $0.010 -> nightly-audit total = $0.012.
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 1_000, outputTokens: 0 }], { sessionId: 'sched-main' })
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 0, outputTokens: 1_000 }], { sessionId: 'sched-child' })
    // A multi-schedule batch clears the stale single-schedule attribution instead of billing nightly-audit.
    emitHostEvent(ctx, 'session/event', { id: 'sched-main' }, {
      type: 'user/message',
      data: {
        source: { kind: 'schedule' },
        content: [{ type: 'text', text: '[SCHEDULE REMINDERS]\nreminders_json: [{"schedule_id":"a"},{"schedule_id":"b"}]' }],
      },
    })
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 3_000, outputTokens: 0 }], { sessionId: 'sched-main' })
    // A subsequent human user turn also keeps schedule attribution cleared.
    emitHostEvent(ctx, 'session/event', { id: 'sched-main' }, {
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'manual follow-up' }] },
    })
    await reply(ctx, 'acme', 'pro', [{ inputTokens: 4_000, outputTokens: 0 }], { sessionId: 'sched-main' })

    // Explicit attribution via record() returns both ids on LlmUsageEntry.
    const explicit = ctx.llmUsage.record('acme', 'pro', { inputTokens: 500, outputTokens: 0 }, new Date(), {
      goalId: 'goal-42',
      scheduleId: 'nightly-audit',
    })
    expect(explicit.goalId).toBe('goal-42')
    expect(explicit.scheduleId).toBe('nightly-audit')
    expect(explicit.costUsd).toBe(0.001)

    const goal = await ctx.llmUsage.goalUsage('goal-42')
    expect(goal.goalId).toBe('goal-42')
    expect(goal.total).toMatchObject({ requests: 4, totalTokens: 4_500, costUsd: 0.017 })
    expect(goal.models).toEqual([expect.objectContaining({ provider: 'acme', model: 'pro', totalTokens: 4_500, costUsd: 0.017 })])

    const schedule = await ctx.llmUsage.scheduleUsage('nightly-audit')
    expect(schedule.scheduleId).toBe('nightly-audit')
    expect(schedule.total).toMatchObject({ requests: 3, totalTokens: 2_500, costUsd: 0.013 })

    // Unpriced goal/schedule stays unpriced (never $0).
    const unpriced = ctx.llmUsage.record('local', 'unlisted', { inputTokens: 200, outputTokens: 50 }, new Date(), {
      goalId: 'goal-unpriced',
      scheduleId: 'sched-unpriced',
    })
    expect(unpriced.costUsd).toBeUndefined()
    expect((await ctx.llmUsage.goalUsage('goal-unpriced')).total.costUsd).toBeUndefined()
    expect((await ctx.llmUsage.scheduleUsage('sched-unpriced')).total.costUsd).toBeUndefined()

    // Goal and schedule totals survive a Host restart.
    await vi.waitFor(async () => { await stat(ledgerFile(rootDir)) })
    contexts.splice(contexts.indexOf(ctx), 1)
    await ctx.fiber.dispose()

    const restarted = await mount(rootDir, pricing)
    expect((await restarted.llmUsage.goalUsage('goal-42')).total).toMatchObject({ requests: 4, totalTokens: 4_500, costUsd: 0.017 })
    expect((await restarted.llmUsage.scheduleUsage('nightly-audit')).total).toMatchObject({ requests: 3, totalTokens: 2_500, costUsd: 0.013 })
    expect((await restarted.llmUsage.goalUsage('unknown-goal')).total).toMatchObject({ requests: 0, totalTokens: 0 })
    expect((await restarted.llmUsage.goalUsage('unknown-goal')).total.costUsd).toBeUndefined()
  })
})
