/** Native SDK lifecycle and catalog behavior without desktop access. */
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'

import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { asksForDesktop, sessionEnded } from '../src/index.ts'
import ComputerUseRegistry from '@hackdevcode/dsh-computer-use'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ComputerUseProviderName } from '@hackdevcode/dsh-computer-use/types'
import SystemPrompt, { renderPrompt } from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import * as NativeProvider from '../src/index.ts'
import { DISPLAY_GUIDANCE } from '../src/displays.ts'
import { catalog, fixture, resetFixture } from './fixtures/cua-driver.ts'

vi.mock('@trycua/cua-driver', async () => import('./fixtures/cua-driver.ts'))

let ctx: Context

beforeEach(async () => {
  resetFixture()
  ctx = new Context()
  await ctx.use(ComputerUseRegistry)
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
})

afterEach(async () => {
  await ctx.fiber.dispose()
})

function execute(rawName: string, args: Record<string, unknown> = {}) {
  return executeToolFixture(ctx, {
    name: `cua_driver_native__${rawName}`,
    callId: brandString<ToolCallId>('native-test'),
    arguments: args,
    signal: new AbortController().signal,
  })
}

describe('Cua Driver native provider', () => {
  it('keeps the catalog behind the desktop group by default', async () => {
    const fiber = ctx.use(NativeProvider)
    await fiber
    expect(ctx.tools.groups.describe()).toContain('- desktop:')
    // Rarely needed driver tools wait in a second group so loading `desktop` stays cheap.
    expect(ctx.tools.groups.describe()).toContain('- desktop-more:')
    expect(ctx.tools.getAll().map(tool => tool.name)).toContain('load_tools')
    await fiber.dispose()
    expect(ctx.tools.groups.size).toBe(0)
  })

  it.runIf(process.platform === 'win32' || process.platform === 'linux')('loads the desktop group with a message that asks for the screen', async () => {
    const fiber = ctx.use(NativeProvider, {})
    await fiber
    const claim = (text: string): object => {
      const agent = {}
      const message = { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
      ctx.emit('agent/inbox/claimed', { agent, message, turn: 1 } as never)
      return agent
    }
    expect(ctx.tools.groups.isLoaded(claim('Open the Calculator app'), 'desktop')).toBe(true)
    expect(ctx.tools.groups.isLoaded(claim('Fix the failing test'), 'desktop')).toBe(false)
    await fiber.dispose()
  })

  describe('guidance', () => {
    const displays = process.platform === 'win32' || process.platform === 'linux'
    /** Which of the two guidance sections an agent's prompt holds. */
    const guidance = async (scope?: object): Promise<{ driver: boolean; displays: boolean }> => {
      const assembly = await ctx.systemPrompt.assemble(scope === undefined ? {} : { scope })
      const prompt = renderPrompt(assembly)
      // Both the usual and the Wayland text of the driver section name its tools this way.
      return { driver: prompt.includes('The cua_driver_native__* tools'), displays: prompt.includes(DISPLAY_GUIDANCE.trim()) }
    }

    it('stays out until an agent loads a desktop group, and then comes with the tools', async () => {
      await ctx.use(NativeProvider)
      const agent = {}
      expect(await guidance(agent)).toEqual({ driver: false, displays: false })
      ctx.tools.loadGroups(agent, ['desktop'])
      expect(await guidance(agent)).toEqual({ driver: true, displays })
    })

    it('explains the driver tools to an agent that loaded only desktop-more', async () => {
      await ctx.use(NativeProvider)
      const agent = {}
      ctx.tools.loadGroups(agent, ['desktop-more'])
      expect(await guidance(agent)).toEqual({ driver: true, displays: false })
    })

    it('is kept by a resumed session whose last request held a desktop tool', async () => {
      await ctx.use(NativeProvider)
      const tool = ctx.tools.getAll().find(entry => ctx.tools.groups.groupOf(entry.name) === 'desktop')
      const resumed = { session: { deriveMessages: () => [], requestHeader: () => ({ tools: [{ name: tool?.name }] }) } }
      expect(await guidance(resumed)).toEqual({ driver: true, displays })
    })

    it('is always there when the tools are not on demand, or for no particular agent', async () => {
      const eager = ctx.use(NativeProvider, { onDemand: false })
      await eager
      expect(await guidance({})).toEqual({ driver: true, displays })
      await eager.dispose()
      await ctx.use(NativeProvider)
      expect(await guidance()).toEqual({ driver: true, displays })
    })

    it.runIf(displays)('is in the first step of a request that asks for the screen', async () => {
      await ctx.use(NativeProvider)
      const agent = {}
      const message = { role: 'user', content: [{ type: 'text', text: 'Open the Calculator app' }], source: { kind: 'user' } }
      ctx.emit('agent/inbox/claimed', { agent, message, turn: 1 } as never)
      expect(await guidance(agent)).toEqual({ driver: true, displays: true })
    })
  })

  it('registers the upstream catalog and calls its raw names', async () => {
    const fiber = ctx.use(NativeProvider, { onDemand: false })
    await fiber
    expect(ctx.computerUse.providerName).toBe('cua-driver-native')
    const displayTools = process.platform === 'win32' || process.platform === 'linux'
      ? [
        'desktop_setup', 'desktop_list_displays', 'desktop_screenshot', 'desktop_pointer', 'desktop_drag', 'desktop_scroll',
        'desktop_keys', 'desktop_type', 'desktop_window', 'desktop_open', 'desktop_element', 'desktop_fill', 'desktop_ocr',
        'desktop_sequence', 'desktop_playbook',
      ]
      : []
    expect(ctx.tools.getAll().map(tool => tool.name)).toEqual([...catalog.tools.map(tool => `cua_driver_native__${tool.name}`), ...displayTools])
    const result = await execute('click', { pid: 9, window_id: 7 })
    expect(result.isError).toBe(false)
    expect(fixture.calls).toMatchObject([{ name: 'click', args: { pid: 9, window_id: 7 } }])
    await fiber.dispose()
    expect(ctx.tools.getAll()).toEqual([])
    expect(ctx.computerUse.providerName).toBeUndefined()
    expect(fixture.shutdowns).toBe(1)
    expect(fixture.destroys).toBe(1)
  })

  it('rejects another provider before importing or creating a native runtime', async () => {
    const release = ctx.computerUse.register(brandString<ComputerUseProviderName>('another-driver'))
    await expect(ctx.use(NativeProvider, { onDemand: false })).rejects.toThrow('already registered')
    expect(fixture.creates).toBe(0)
    expect(ctx.computerUse.providerName).toBe('another-driver')
    await release()
  })

  it('rolls back a failed native constructor', async () => {
    fixture.createError = new Error('native library initialization failed')
    await expect(ctx.use(NativeProvider, { onDemand: false })).rejects.toThrow('native library initialization failed')
    expect(ctx.computerUse.providerName).toBeUndefined()
    expect(ctx.tools.getAll()).toEqual([])
    expect(fixture.shutdowns).toBe(0)
  })

  it('accepts upstream tools whose optional description is absent', async () => {
    fixture.list = async () => JSON.stringify({ tools: [{ name: 'check_permissions', inputSchema: { type: 'object', properties: {} } }] })
    await ctx.use(NativeProvider, { onDemand: false })
    expect(ctx.tools.getAll()[0]?.description).toBe('')
  })

  it.each([
    ['invalid JSON', '{'],
    ['missing catalog', '{}'],
    ['duplicate names', JSON.stringify({ tools: [catalog.tools[0], catalog.tools[0]] })],
    ['invalid function name', JSON.stringify({ tools: [{ ...catalog.tools[0], name: 'x'.repeat(70) }] })],
  ])('rolls back the native runtime after %s', async (_label, response) => {
    fixture.list = async () => response
    await expect(ctx.use(NativeProvider, { onDemand: false })).rejects.toThrow()
    expect(ctx.computerUse.providerName).toBeUndefined()
    expect(ctx.tools.getAll()).toEqual([])
    expect(fixture.shutdowns).toBe(1)
    expect(fixture.destroys).toBe(1)
  })

  it('preserves native tool refusals as model-visible errors', async () => {
    fixture.call = async () => ({ isError: true, content: [{ type: 'text', text: 'background_unavailable' }] })
    await ctx.use(NativeProvider, { onDemand: false })
    const result = await execute('click', { pid: 9, window_id: 7 })
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: 'Error: background_unavailable' }])
  })

  it.each([new Error('native helper unavailable'), 'native helper unavailable'])('classifies a native SDK call failure: %s', async (failure) => {
    fixture.call = async () => { throw failure }
    await ctx.use(NativeProvider, { onDemand: false })
    const result = await execute('click', { pid: 9, window_id: 7 })
    expect(result.error?.info).toEqual({ name: 'CuaDriverError', code: 'CUA_DRIVER_FAILED' })
    expect(result.content).toEqual([{ type: 'text', text: 'Error: native helper unavailable' }])
  })

  it('reports cancellation instead of a native failure once the caller cancels', async () => {
    const called: PromiseWithResolvers<void> = Promise.withResolvers()
    fixture.call = async (_name, _args, signal) => {
      called.resolve()
      await new Promise(resolve => signal?.addEventListener('abort', resolve, { once: true }))
      throw new Error('native call interrupted')
    }
    await ctx.use(NativeProvider, { onDemand: false })
    const controller = new AbortController()
    const result = executeToolFixture(ctx, {
      name: 'cua_driver_native__click', callId: brandString<ToolCallId>('native-cancel'), arguments: { pid: 9, window_id: 7 }, signal: controller.signal,
    })
    await called.promise
    controller.abort(new Error('Stop clicking'))
    expect((await result).error).toEqual({ message: 'Stop clicking', info: { name: 'AbortError', code: 'ABORTED' } })
  })

  it('classifies a native result that is not JSON', async () => {
    fixture.rawJson = '{not json'
    await ctx.use(NativeProvider, { onDemand: false })
    const result = await execute('click', { pid: 9, window_id: 7 })
    expect(result.error?.info).toEqual({ name: 'CuaDriverError', code: 'CUA_DRIVER_INVALID_RESULT' })
    expect(result.content).toEqual([{ type: 'text', text: 'Error: Cua Driver tool "click" returned a result that is not JSON' }])
  })

  it('leaves an unrelated tool running when the native provider unloads', async () => {
    const started = Promise.withResolvers<AbortSignal>()
    const settled = Promise.withResolvers<boolean>()
    const controller = new AbortController()
    const fiber = ctx.use(NativeProvider, { onDemand: false })
    await fiber
    ctx.tools.register({
      name: 'unrelated', description: 'Independent tool.', parameters: { type: 'object' },
      output: { schema: { type: 'boolean' }, render: () => [{ type: 'text', text: 'Done.' }] },
      execute(_args, exec) {
        started.resolve(exec.signal)
        return settled.promise
      },
    })
    const result = executeToolFixture(ctx, {
      name: 'unrelated', callId: brandString<ToolCallId>('unrelated'), arguments: {}, signal: controller.signal,
    })
    try {
      const signal = await started.promise
      await fiber.dispose()
      expect(signal).toBe(controller.signal)
      expect(signal.aborted).toBe(false)
      expect(fixture.shutdowns).toBe(1)
      expect(fixture.destroys).toBe(1)
      expect(ctx.tools.getAll().map(tool => tool.name)).toEqual(['unrelated'])
    } finally {
      settled.resolve(true)
      await result
    }
    expect((await result).isError).toBe(false)
  })

  it('retains the reservation until aborted calls and native shutdown settle', async () => {
    const called: PromiseWithResolvers<void> = Promise.withResolvers()
    const callSettled = Promise.withResolvers<unknown>()
    const shutdownStarted: PromiseWithResolvers<void> = Promise.withResolvers()
    const shutdownSettled: PromiseWithResolvers<void> = Promise.withResolvers()
    fixture.call = async () => {
      called.resolve()
      return callSettled.promise
    }
    fixture.shutdown = async () => {
      shutdownStarted.resolve()
      await shutdownSettled.promise
    }
    const fiber = ctx.use(NativeProvider, { onDemand: false })
    await fiber
    const result = execute('click', { pid: 9, window_id: 7 })
    await called.promise
    const disposal = fiber.dispose()
    try {
      await vi.waitFor(() => {
        expect(fixture.calls[0]?.signal?.aborted).toBe(true)
        expect(ctx.tools.getAll()).toEqual([])
      })
      expect(ctx.computerUse.providerName).toBe('cua-driver-native')
      expect(() => ctx.computerUse.register(brandString<ComputerUseProviderName>('replacement'))).toThrow('already registered')
      callSettled.resolve({ content: [{ type: 'text', text: 'late native completion' }] })
      await shutdownStarted.promise
      expect(ctx.computerUse.providerName).toBe('cua-driver-native')
      expect(fixture.destroys).toBe(0)
    } finally {
      callSettled.resolve({ content: [] })
      shutdownSettled.resolve()
      await disposal
    }
    expect((await result).isError).toBe(true)
    expect(ctx.computerUse.providerName).toBeUndefined()
    expect(fixture.destroys).toBe(1)
  })

  it.each([['tools', ToolRuntime], ['systemPrompt', SystemPrompt]] as const)('closes the old native runtime before %s restarts it', async (_name, service) => {
    const shutdownStarted: PromiseWithResolvers<void> = Promise.withResolvers()
    const shutdownSettled: PromiseWithResolvers<void> = Promise.withResolvers()
    fixture.shutdown = async () => {
      shutdownStarted.resolve()
      await shutdownSettled.promise
    }
    const fiber = ctx.use(NativeProvider, { onDemand: false })
    await fiber
    const dependency = [...ctx[Context.components].get(service)!.fibers][0]!
    const restart = dependency.restart()
    try {
      await shutdownStarted.promise
      expect(fixture.creates).toBe(1)
      expect(fixture.destroys).toBe(0)
      expect(ctx.computerUse.providerName).toBe('cua-driver-native')
    } finally {
      shutdownSettled.resolve()
      await restart
      await fiber
    }
    await vi.waitFor(() => { expect(fixture.creates).toBe(2) })
    expect(fixture.shutdowns).toBe(1)
    expect(fixture.destroys).toBe(1)
    expect((await execute('check_permissions')).isError).toBe(false)
    await fiber.dispose()
    expect(fixture.shutdowns).toBe(2)
    expect(fixture.destroys).toBe(2)
  })

  it('finishes discovery and then unloads when disposed during startup', async () => {
    const started: PromiseWithResolvers<void> = Promise.withResolvers()
    const discovered = Promise.withResolvers<string>()
    fixture.list = () => {
      started.resolve()
      return discovered.promise
    }
    const fiber = ctx.use(NativeProvider, { onDemand: false })
    const readiness = fiber.settle()
    await started.promise
    const disposing = fiber.dispose()
    // Disposal waits for the in-flight discovery; the fiber signal aborts when unloading starts.
    discovered.resolve(JSON.stringify(catalog))
    await disposing
    await readiness
    expect(ctx.computerUse.providerName).toBeUndefined()
    expect(ctx.tools.getAll()).toEqual([])
    expect(fixture.shutdowns).toBe(1)
    expect(fixture.destroys).toBe(1)
  })

  it('keeps the reservation when native shutdown cannot prove completion', async () => {
    fixture.shutdown = async () => { throw new Error('Native shutdown failed') }
    const fiber = ctx.use(NativeProvider, { onDemand: false })
    await fiber
    await fiber.dispose()
    expect(ctx.tools.getAll()).toEqual([])
    expect(ctx.computerUse.providerName).toBe('cua-driver-native')
    expect(fixture.destroys).toBe(0)
    expect(() => ctx.computerUse.register(brandString<ComputerUseProviderName>('replacement'))).toThrow('already registered')
  })

  it('publishes start and finish events for native driver tools', async () => {
    const events: {
      tool: string
      phase: string
      action?: string | undefined
      ok?: boolean | undefined
      target?: unknown
    }[] = []
    ctx.on('cua/action', (event) => { events.push(event) })
    const fiber = ctx.use(NativeProvider, { onDemand: false })
    await fiber
    const result = await execute('click', { x: 15, y: 25 })
    expect(result.isError).toBe(false)
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ tool: 'cua_driver_native__click', phase: 'start', action: 'click', target: { x: 15, y: 25 } })
    expect(events[1]).toMatchObject({ tool: 'cua_driver_native__click', phase: 'finish', ok: true, target: { x: 15, y: 25 } })
    await fiber.dispose()
  })
})

describe('an ended Cua Driver session', () => {
  it('is recognized from the refusal the driver returns, by its code or its text', () => {
    const refusal = {
      content: [{ type: 'text', text: 'this session has ended; call start_session explicitly to reuse its label' }],
      isError: true,
      structuredContent: { refusal: { code: 'session_ended', message: 'this session has ended' } },
    }
    expect(sessionEnded(refusal)).toBe(true)
    expect(sessionEnded({ ...refusal, structuredContent: undefined })).toBe(true)
    expect(sessionEnded({ ...refusal, isError: false })).toBe(false)
    expect(sessionEnded({ content: [{ type: 'text', text: 'window not found' }], isError: true })).toBe(false)
  })
})

describe('a request for the screen', () => {
  it('is told from requests for code, which must not pay for the desktop tools', () => {
    for (const text of ['Open the Calculator app and work out 348 times 27.', 'The window "Shop ledger" is open on this desktop.', 'open notepad and write a poem',
      'What is on my screen?', 'Use the Settings app to turn on dark mode', 'close Spotify', 'Open /tmp/draft.txt in Mousepad and add a line']) expect(asksForDesktop(text), text).toBe(true)
    for (const text of ['Add a click handler to the button in window.ts', 'Build a calculator app in React', 'Open the file src/app.ts and fix the window size bug',
      'Start the dev server', 'Use the sliding window algorithm', 'Write a desktop entry file for the package']) expect(asksForDesktop(text), text).toBe(false)
  })
})
