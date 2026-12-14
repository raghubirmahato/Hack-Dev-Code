/**
 * Unit + real-load-path coverage for @hackdevcode/dsh-tool-call-timeout-policy. The
 * timeout-wins cases drive the deadline under fake timers (deterministic — no
 * wall-clock race) and use a COOPERATIVE tool that settles only when its
 * `exec.signal` aborts, mirroring how a real capability forwards the signal and
 * reaches quiescence.
 */
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'

import * as NativeRoot from '@hackdevcode/dsh-tool-registry-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import Loader from '@hackdevcode/cordis-plugin-loader'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm/types'
import { HarnessError } from '@hackdevcode/dsh-llm'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime, { TOOL_ABORTED, type ToolExecutionInput, type PostToolDecision } from '@hackdevcode/dsh-tools'
import { NativeToolRegistry } from '@hackdevcode/dsh-tools/pipeline'
import { defineContentToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as timeoutPolicy from '@hackdevcode/dsh-tool-call-timeout-policy'
import { TOOL_TIMEOUT } from '@hackdevcode/dsh-tool-call-timeout-policy'

const testToolSignal = new AbortController().signal

/** Mount the registry, a native root (the plugin's, or the given one), and the timeout-policy enforcer. */
async function setup(root?: NativeToolRegistry, config: Partial<timeoutPolicy.Config> = {}) {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  if (root === undefined) await ctx.plugin(NativeRoot)
  else ctx.tools.setRoot(root)
  await ctx.plugin(timeoutPolicy, config)
  return ctx
}

/** A tool that ignores its signal and settles only when the test releases it. */
function stubbornTool(release: Promise<string>, timeoutMs?: number) {
  return defineContentToolFixture({
    name: 'stubborn', description: 'ignores cancellation', parameters: {}, ...timeoutMs === undefined ? {} : { timeoutMs },
    async execute(): Promise<{ type: 'text'; text: string }[]> { return [{ type: 'text', text: await release }] },
  })
}

/** A cooperative tool that settles ONLY when its exec.signal aborts (returns text). */
const cooperativeTool = defineContentToolFixture({
  name: 'slow', description: 'stops when aborted', parameters: {}, timeoutMs: 100,
  execute(_args, exec): Promise<{ type: 'text'; text: string }[]> {
    const done = [{ type: 'text' as const, text: 'stopped cooperatively' }]
    if (exec.signal.aborted) return Promise.resolve(done)
    return new Promise((resolve) => { exec.signal.addEventListener('abort', () => { resolve(done) }) })
  },
})

/** A cooperative tool that THROWS its own upstream-abort error when aborted (web-provider shape). */
const abortThrowingTool = defineContentToolFixture({
  name: 'aborter', description: 'throws WEB_ABORTED when aborted', parameters: {}, timeoutMs: 100,
  execute(_args, exec): Promise<never> {
    if (exec.signal.aborted) return Promise.reject(new HarnessError('web fetch aborted', 'WEB_ABORTED'))
    return new Promise((_resolve, reject) => { exec.signal.addEventListener('abort', () => { reject(new HarnessError('web fetch aborted', 'WEB_ABORTED')) }) })
  },
})

describe('timeout-policy delegation (unconfigured / fast)', () => {
  it('delegates a tool with NO declared budget unchanged and does not touch exec.signal', async () => {
    const ctx = await setup()
    let seenSignal: AbortSignal | undefined
    ctx.tools.register(defineContentToolFixture({ name: 'probe', description: 'd', parameters: {},
      async execute(_a, exec) { seenSignal = exec.signal; return [{ type: 'text' as const, text: 'ok' }] } }))
    const upstream = new AbortController().signal
    const result = await executeToolFixture(ctx, { callId: brandString<ToolCallId>('c1'), name: 'probe', arguments: {}, signal: upstream })
    expect(result.isError).toBe(false)
    expect(seenSignal).toBe(upstream)
  })

  it('a tool with a budget that returns fast keeps its own result (no timeout)', async () => {
    const ctx = await setup()
    ctx.tools.register(defineContentToolFixture({ name: 'fast', description: 'd', parameters: {}, timeoutMs: 10_000,
      async execute() { return [{ type: 'text' as const, text: 'ok' }] } }))
    const result = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'fast', arguments: {} })
    expect(result).toEqual({
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
      value: [{ type: 'text', text: 'ok' }],
    })
  })

  it('a budgeted tool receives the DERIVED deadline signal (not the caller signal) during dispatch', async () => {
    const ctx = await setup()
    let seenSignal: AbortSignal | undefined
    ctx.tools.register(defineContentToolFixture({ name: 'probe', description: 'd', parameters: {}, timeoutMs: 10_000,
      async execute(_a, exec) { seenSignal = exec.signal; return [{ type: 'text' as const, text: 'ok' }] } }))
    const upstream = new AbortController().signal
    await executeToolFixture(ctx, { callId: brandString<ToolCallId>('c1'), name: 'probe', arguments: {}, signal: upstream })
    expect(seenSignal).toBeDefined()
    expect(seenSignal).not.toBe(upstream)
  })
})

describe('timeout-policy signal restoration', () => {
  it('restores the caller signal for post-execute after wrapping', async () => {
    const ctx = await setup()
    ctx.tools.register(defineContentToolFixture({ name: 'fast', description: 'd', parameters: {}, timeoutMs: 10_000,
      async execute() { return [{ type: 'text' as const, text: 'ok' }] } }))
    let postSignal: AbortSignal | undefined | 'unset' = 'unset'
    ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => { postSignal = exec.signal; return next() })
    const upstream = new AbortController().signal
    await executeToolFixture(ctx, { callId: brandString<ToolCallId>('c1'), name: 'fast', arguments: {}, signal: upstream })
    expect(postSignal).toBe(upstream)
  })
})

describe('timeout-policy TOOL_TIMEOUT replacement (deadline wins)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('replaces a cooperative tool result with TOOL_TIMEOUT when its own deadline fires', async () => {
    const ctx = await setup()
    ctx.tools.register(cooperativeTool)
    const pending = executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'slow', arguments: {} })
    await vi.advanceTimersByTimeAsync(150)
    const result = await pending
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Error: tool call timed out after 100ms' }],
      isError: true,
      error: {
        message: 'tool call timed out after 100ms',
        info: { name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' },
      },
    })
  })

  it('reads the budget from the definition the root resolves, for a tool no ctx.tools registration offers', async () => {
    const root = new NativeToolRegistry()
    const ctx = await setup(root)
    // Plugins register through ctx.tools; registering in the root here leaves the call's definition as the only source.
    root.register(cooperativeTool)
    const pending = executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'slow', arguments: {} })
    await vi.advanceTimersByTimeAsync(150)
    expect((await pending).error?.info).toEqual({ name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' })
  })

  it('replaces a provider-owned abort ERROR result with TOOL_TIMEOUT when the signal was ours', async () => {
    const ctx = await setup()
    ctx.tools.register(abortThrowingTool)
    const pending = executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'aborter', arguments: {} })
    await vi.advanceTimersByTimeAsync(150)
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.error).toEqual({
      message: 'tool call timed out after 100ms',
      info: { name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' },
    })
    expect(result.content[0]).toMatchObject({ text: 'Error: tool call timed out after 100ms' })
  })

  it('preserves registry ABORTED when the caller aborts first (upstream cancel, not our timeout)', async () => {
    const ctx = await setup()
    const entered = Promise.withResolvers<undefined>()
    ctx.tools.register(defineContentToolFixture({
      name: 'slow', description: 'stops when aborted', parameters: {}, timeoutMs: 100,
      execute(_args, exec) {
        entered.resolve(undefined)
        const done = [{ type: 'text' as const, text: 'stopped cooperatively' }]
        if (exec.signal.aborted) return Promise.resolve(done)
        return new Promise((resolve) => {
          exec.signal.addEventListener('abort', () => { resolve(done) }, { once: true })
        })
      },
    }))
    const upstream = new AbortController()
    const pending = executeToolFixture(ctx, { callId: brandString<ToolCallId>('c1'), name: 'slow', arguments: {}, signal: upstream.signal })
    await entered.promise
    upstream.abort('user cancelled')
    await vi.advanceTimersByTimeAsync(0)
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.error).toEqual({
      message: 'tool call aborted',
      info: { name: 'AbortError', code: TOOL_ABORTED },
    })
    expect(result.content[0]).toMatchObject({ text: 'Error: tool call aborted' })
  })

  it('preserves TOOL_TIMEOUT when the deadline wins before a later caller abort', async () => {
    const ctx = await setup()
    const sawAbort = Promise.withResolvers<undefined>()
    const releaseCleanup = Promise.withResolvers<undefined>()
    ctx.tools.register(defineContentToolFixture({
      name: 'slow-cleanup', description: 'settles after abort cleanup', parameters: {}, timeoutMs: 100,
      async execute(_args, exec) {
        if (!exec.signal.aborted) {
          await new Promise<undefined>((resolve) => {
            exec.signal.addEventListener('abort', () => { resolve(undefined) }, { once: true })
          })
        }
        sawAbort.resolve(undefined)
        await releaseCleanup.promise
        return [{ type: 'text' as const, text: 'cleanup complete' }]
      },
    }))
    const upstream = new AbortController()
    const pending = executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('timeout-first'), name: 'slow-cleanup', arguments: {}, signal: upstream.signal,
    })

    await vi.advanceTimersByTimeAsync(100)
    await sawAbort.promise
    upstream.abort('too late to replace timeout')
    releaseCleanup.resolve(undefined)

    await expect(pending).resolves.toMatchObject({
      isError: true,
      error: {
        message: 'tool call timed out after 100ms',
        info: { name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' },
      },
    })
  })
})

describe('timeout-policy default deadline and stop grace', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('arms the configured default for a tool that declares no budget, and keeps a declared budget', async () => {
    const ctx = await setup(undefined, { defaultTimeoutMs: 200 })
    ctx.tools.register(defineContentToolFixture({
      name: 'undeclared', description: 'stops when aborted', parameters: {},
      execute(_args, exec): Promise<{ type: 'text'; text: string }[]> {
        return new Promise((resolve) => { exec.signal.addEventListener('abort', () => { resolve([{ type: 'text', text: 'stopped' }]) }) })
      },
    }))
    ctx.tools.register(cooperativeTool)
    const undeclared = executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'undeclared', arguments: {} })
    const declared = executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c2'), name: 'slow', arguments: {} })
    await vi.advanceTimersByTimeAsync(150)
    expect((await declared).error?.message).toBe('tool call timed out after 100ms')
    await vi.advanceTimersByTimeAsync(100)
    expect((await undeclared).error?.message).toBe('tool call timed out after 200ms')
  })

  it('returns without a tool that has not stopped when the grace period after its timeout ends', async () => {
    const ctx = await setup(undefined, { stopGraceMs: 1_000 })
    const warnings: unknown[][] = []
    ctx.logger.warn = ((...args: unknown[]) => { warnings.push(args) }) as typeof ctx.logger.warn
    const release = Promise.withResolvers<string>()
    ctx.tools.register(stubbornTool(release.promise, 100))
    let settled = false
    const pending = executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'stubborn', arguments: {} })
      .finally(() => { settled = true })
    await vi.advanceTimersByTimeAsync(100 + 999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toEqual({
      content: [{ type: 'text', text: 'Error: tool call timed out after 100ms and did not stop when cancelled; its work may still be running' }],
      isError: true,
      error: {
        message: 'tool call timed out after 100ms and did not stop when cancelled; its work may still be running',
        info: { name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' },
      },
    })
    const ours = (): string[] => warnings.map(args => String(args[0])).filter(text => text.startsWith('timeout-policy:'))
    expect(ours()).toEqual(['timeout-policy: stubborn did not stop within 1000ms of its 100ms timeout; the call returns without it'])
    // The left-behind tool may still finish; nothing is reported for a success.
    release.resolve('late')
    await vi.advanceTimersByTimeAsync(0)
    expect(ours()).toHaveLength(1)
  })

  it('waits for a tool that ignores its signal when the grace period is 0', async () => {
    const ctx = await setup(undefined, { stopGraceMs: 0 })
    const release = Promise.withResolvers<string>()
    ctx.tools.register(stubbornTool(release.promise, 100))
    let settled = false
    const pending = executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'stubborn', arguments: {} })
      .finally(() => { settled = true })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(settled).toBe(false)
    release.resolve('finally')
    expect((await pending).error?.message).toBe('tool call timed out after 100ms')
  })

  it('reports a caller cancellation as such, not as a timeout, even when the tool ignores it', async () => {
    const ctx = await setup(undefined, { stopGraceMs: 10 })
    const release = Promise.withResolvers<string>()
    ctx.tools.register(stubbornTool(release.promise, 10_000))
    const caller = new AbortController()
    const pending = executeToolFixture(ctx, { signal: caller.signal, callId: brandString<ToolCallId>('c1'), name: 'stubborn', arguments: {} })
    caller.abort()
    await vi.advanceTimersByTimeAsync(1_000)
    release.resolve('done')
    expect((await pending).error?.info).not.toMatchObject({ code: TOOL_TIMEOUT })
  })

  it('validates its configuration', () => {
    expect(timeoutPolicy.Config({})).toEqual({ defaultTimeoutMs: 0, stopGraceMs: 30_000 })
    for (const bad of [{ defaultTimeoutMs: -1 }, { stopGraceMs: 1.5 }, { defaultTimeoutMs: 2 ** 31 }]) {
      expect(() => timeoutPolicy.Config(bad)).toThrow()
    }
  })
})

describe('timeout-policy contract', () => {
  it('exposes the owned code constant', () => {
    expect(TOOL_TIMEOUT).toBe('TOOL_TIMEOUT')
  })
})

describe('timeout-policy disposal (HMR safety)', () => {
  it('removes its tools/execute listener when the plugin fiber disposes', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeRoot)
    let seenSignal: AbortSignal | undefined
    ctx.tools.register(defineContentToolFixture({ name: 'probe', description: 'd', parameters: {}, timeoutMs: 10_000,
      async execute(_a, exec) { seenSignal = exec.signal; return [{ type: 'text' as const, text: 'ok' }] } }))
    const fiber = await ctx.plugin(timeoutPolicy)
    const upstream = new AbortController().signal
    await executeToolFixture(ctx, { callId: brandString<ToolCallId>('c1'), name: 'probe', arguments: {}, signal: upstream })
    expect(seenSignal).not.toBe(upstream)
    await fiber.dispose()
    await executeToolFixture(ctx, { callId: brandString<ToolCallId>('c2'), name: 'probe', arguments: {}, signal: upstream })
    expect(seenSignal).toBe(upstream)
  })
})

describe('dsh-tool-call-timeout-policy real-load-path guard', () => {
  it('has no default export and keeps name/inject through unwrapExports', () => {
    expect('default' in timeoutPolicy).toBe(false)
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(timeoutPolicy) as Record<string, unknown>
    expect(unwrapped).toBe(timeoutPolicy)
    expect(unwrapped.name).toBe('timeout-policy')
    expect(unwrapped.inject).toEqual(['tools'])
    expect(typeof unwrapped.apply).toBe('function')
  })

  it('boots over ctx.tools through the unwrapped module and wraps a budgeted tool', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeRoot)
    ctx.tools.register(defineContentToolFixture({ name: 'fast', description: 'd', parameters: {}, timeoutMs: 5_000,
      async execute() { return [{ type: 'text' as const, text: 'ok' }] } }))
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(timeoutPolicy) as Parameters<Context['plugin']>[0]
    const fiber = await ctx.plugin(unwrapped)
    const result = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'fast', arguments: {} } satisfies ToolExecutionInput)
    expect(result.isError).toBe(false)
    await fiber.dispose()
  })
})
