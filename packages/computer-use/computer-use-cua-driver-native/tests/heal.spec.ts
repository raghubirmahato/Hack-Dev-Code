import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import { registerDisplayTools } from '../src/displays.ts'
import type { DisplayBackend, ElementPatternAction, WindowInfo } from '../src/displays.ts'
import { elementRoutePlan, reResolveFromRead } from '../src/heal.ts'

describe('self-healing route planning and re-resolution (src/heal.ts)', () => {
  it('plans alternate routes only for repeatable click and invoke actions', () => {
    expect(elementRoutePlan('click', true)).toEqual({
      primary: 'click',
      alternate: 'invoke',
      primaryLabel: 'a real click',
      alternateLabel: 'the accessible action',
    })
    expect(elementRoutePlan('double_click', true)?.alternate).toBe('invoke')
    // Pressing a control is not what a right-click that showed no menu asked for.
    expect(elementRoutePlan('right_click', true)).toBeUndefined()
    expect(elementRoutePlan('invoke', true)).toEqual({
      primary: 'invoke',
      alternate: 'click',
      primaryLabel: 'the accessible action',
      alternateLabel: 'a real click',
    })

    // Non-repeatable and single-route actions must never switch routes.
    expect(elementRoutePlan('toggle', 'toggling again would undo the first toggle')).toBeUndefined()
    expect(elementRoutePlan('click', 'refused')).toBeUndefined()
    expect(elementRoutePlan('set_value', true)).toBeUndefined()
    expect(elementRoutePlan('expand', true)).toBeUndefined()
    expect(elementRoutePlan('collapse', true)).toBeUndefined()
    expect(elementRoutePlan('select', true)).toBeUndefined()
    expect(elementRoutePlan('focus', true)).toBeUndefined()
  })

  it('re-resolves controls from a fresh window read by index or name and reports gone/ambiguous controls', () => {
    const read = '[1] Window "Dialog"\n  [4] Button "Save" @(700,560)\n  [5] Button "Cancel" @(600,560)\n'
    expect(reResolveFromRead(read, { name: 'Save' })).toEqual({
      status: 'found',
      index: 4,
      label: '[4] Button "Save" @(700,560)',
    })
    expect(reResolveFromRead(read, { index: 4 })).toEqual({
      status: 'found',
      index: 4,
      label: '[4] Button "Save" @(700,560)',
    })
    expect(reResolveFromRead(read, { name: 'Delete' })).toMatchObject({ status: 'gone' })
    expect(reResolveFromRead(read, { index: 99 })).toMatchObject({ status: 'gone' })

    const tiedRead = '[1] Window "Dialog"\n  [2] Button "Open" @(10,10)\n  [3] Button "Open recent" @(20,20)\n'
    expect(reResolveFromRead(tiedRead, { name: 'Op' })).toMatchObject({ status: 'ambiguous' })
  })
})

describe('desktop_element self-healing actions', () => {
  let ctx: Context

  beforeEach(async () => {
    ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  interface FakeState {
    readText: string
    find: string
    onPointer?: (x: number, y: number) => void
    onInvoke?: (index: number, action: ElementPatternAction) => string | undefined
    onRead?: () => string
  }

  function desktop(initial: Partial<FakeState> = {}): {
    backend: DisplayBackend
    actions: string[]
    state: FakeState
  } {
    const actions: string[] = []
    const state: FakeState = {
      readText: initial.readText ?? '[1] Window "Dialog"\n  [3] Button "Save" @(700,560)\n  [4] CheckBox "Wrap" @(200,200)\n',
      find: initial.find ?? '=[3] Button "Save" @(700,560)\n',
      ...(initial.onPointer === undefined ? {} : { onPointer: initial.onPointer }),
      ...(initial.onInvoke === undefined ? {} : { onInvoke: initial.onInvoke }),
      ...(initial.onRead === undefined ? {} : { onRead: initial.onRead }),
    }
    const windows: WindowInfo[] = [
      { handle: 10, pid: 1, process: 'app', title: 'Dialog', x: 0, y: 0, width: 800, height: 600, minimized: false, foreground: true },
    ]
    const backend: DisplayBackend = {
      list: async () => [{ index: 0, name: 'main', primary: true, x: 0, y: 0, width: 1920, height: 1080 }],
      capture: async () => ({ width: 800, height: 600, scale: 1 }),
      pointer: async (x, y, button, count) => {
        actions.push(`pointer ${String(x)},${String(y)} ${button} x${String(count)}`)
        state.onPointer?.(x, y)
      },
      drag: async () => {},
      scroll: async () => {},
      keys: async () => {},
      type: async () => {},
      windows: async () => windows.map(w => ({ ...w })),
      window: async () => {},
      open: async () => {},
      readText: async () => {
        const text = state.onRead !== undefined ? state.onRead() : state.readText
        return text
      },
      pressButton: async () => {},
      holdKeys: async () => {},
      place: async () => {},
      launch: async app => `Started ${app}`,
      findElements: async () => state.find,
      elementAction: async (_handle, index, action: ElementPatternAction) => {
        actions.push(`act [${String(index)}] ${action}`)
        const custom = state.onInvoke?.(index, action)
        return custom ?? `Button "Save" [${String(index)}]`
      },
      elementPoint: async (_handle, index) => ({ x: index * 100, y: 560 }),
      close: () => {},
    }
    return { backend, actions, state }
  }

  async function runTool(
    backend: DisplayBackend,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; text: string }> {
    await ctx.plugin({ inject: ['tools'], apply: (inner: Context) => { registerDisplayTools(inner, backend) } })
    const result = await executeToolFixture(ctx, {
      name,
      callId: ToolCallId('heal-test'),
      arguments: args,
      signal: new AbortController().signal,
    })
    return { isError: result.isError, text: JSON.stringify(result.content) }
  }

  it('(a) switches from a missed real click to accessible invoke after re-reading and succeeds', async () => {
    const { backend, actions, state } = desktop({
      // After re-reading, "Save" moved from [3] to [5]; invoke on the fresh index [5] makes "Saved" appear.
      readText: '[1] Window "Dialog"\n  [5] Button "Save" @(700,560)\n',
      find: '=[3] Button "Save" @(700,560)\n',
      onInvoke: (index, action) => {
        if (action === 'invoke' && index === 5) {
          state.readText = '[1] Window "Dialog"\n  [5] Button "Save" @(700,560)\n  [6] Text "Saved"\n'
        }
        return 'Button "Save" @(700,560)'
      },
    })
    const res = await runTool(backend, 'desktop_element', {
      action: 'click',
      name: 'Save',
      expect: { text: 'Saved', timeout_ms: 500 },
    })
    expect(res.isError).toBe(false)
    expect(actions).toEqual(['pointer 300,560 left x1', 'act [5] invoke'])
    expect(res.text).toContain('Verified after switching to the accessible action')
    expect(res.text).toContain('Saved')
  })

  it('(b) switches from a missed accessible invoke to a real click after re-reading and succeeds', async () => {
    const { backend, actions, state } = desktop({
      readText: '[1] Window "Dialog"\n  [3] Button "Save" @(300,560)\n',
      find: '=[3] Button "Save" @(300,560)\n',
      onPointer: () => {
        state.readText = '[1] Window "Dialog"\n  [3] Button "Save" @(300,560)\n  [4] Text "Saved"\n'
      },
    })
    const res = await runTool(backend, 'desktop_element', {
      action: 'invoke',
      name: 'Save',
      expect: { text: 'Saved', timeout_ms: 500 },
    })
    expect(res.isError).toBe(false)
    expect(actions).toEqual(['act [3] invoke', 'pointer 300,560 left x1'])
    expect(res.text).toContain('Verified after switching to a real click')
    expect(res.text).toContain('Saved')
  })

  it('lists both routes tried when both the primary route and alternate route miss', async () => {
    const { backend, actions } = desktop({
      readText: '[1] Window "Dialog"\n  [3] Button "Save" @(300,560)\n',
      find: '=[3] Button "Save" @(300,560)\n',
    })
    const res = await runTool(backend, 'desktop_element', {
      action: 'click',
      name: 'Save',
      expect: { text: 'Saved', timeout_ms: 500 },
    })
    expect(res.isError).toBe(true)
    expect(actions).toEqual(['pointer 300,560 left x1', 'act [3] invoke'])
    expect(res.text).toContain('a real click')
    expect(res.text).toContain('the accessible action')
    expect(res.text).toContain('trying both')
  })

  it('(c) does not switch routes for non-repeatable or single-route actions (toggle, set_value, expand)', async () => {
    const toggleCase = desktop({ find: '=[4] CheckBox "Wrap" @(200,200)\n' })
    const toggleRes = await runTool(toggleCase.backend, 'desktop_element', {
      action: 'toggle',
      name: 'Wrap',
      expect: { text: 'Wrapped', timeout_ms: 500 },
    })
    expect(toggleRes.isError).toBe(true)
    expect(toggleCase.actions).toEqual(['act [4] toggle'])
    expect(toggleRes.text).not.toContain('switching')

    await ctx.fiber.dispose()
    ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)

    const setValueCase = desktop({ find: '=[2] Edit "File name" @(200,200)\n' })
    const setRes = await runTool(setValueCase.backend, 'desktop_element', {
      action: 'set_value',
      name: 'File name',
      value: 'notes.txt',
      expect: { text: 'notes.txt', timeout_ms: 500 },
    })
    expect(setRes.isError).toBe(true)
    expect(setValueCase.actions).toEqual(['act [2] set_value'])
    expect(setRes.text).not.toContain('switching')
  })

  it('(d) reports that the element is gone after re-reading instead of clicking or invoking', async () => {
    const { backend, actions, state } = desktop({
      readText: '[1] Window "Dialog"\n  [3] Button "Save" @(300,560)\n',
      find: '=[3] Button "Save" @(300,560)\n',
      onPointer: () => {
        // After the click, the Save button is gone even though "Saved" never appeared.
        state.readText = '[1] Window "Dialog"\n  [2] Button "Close" @(100,50)\n'
      },
    })
    const res = await runTool(backend, 'desktop_element', {
      action: 'click',
      name: 'Save',
      expect: { text: 'Saved', timeout_ms: 500 },
    })
    expect(res.isError).toBe(true)
    expect(actions).toEqual(['pointer 300,560 left x1'])
    expect(res.text).toContain('could not switch to the accessible action')
    expect(res.text).toContain('no longer present after re-reading')
  })

  it('(e) leaves behavior unchanged when no expect is passed', async () => {
    const { backend, actions } = desktop()
    const res = await runTool(backend, 'desktop_element', {
      action: 'click',
      name: 'Save',
    })
    expect(res.isError).toBe(false)
    expect(actions).toEqual(['pointer 300,560 left x1'])
    expect(res.text).toContain('click on [3] at (300, 560) in \\"Dialog\\"')
    expect(res.text).not.toContain('Verified')
    expect(res.text).not.toContain('switching')
  })

  it('also self-heals desktop_sequence element steps with expect', async () => {
    const { backend, actions, state } = desktop({
      readText: '[1] Window "Dialog"\n  [3] Button "Save" @(300,560)\n',
      find: '=[3] Button "Save" @(300,560)\n',
      onInvoke: () => {
        state.readText = '[1] Window "Dialog"\n  [3] Button "Save" @(300,560)\n  [4] Text "Saved"\n'
        return 'Button "Save" @(300,560)'
      },
    })
    const res = await runTool(backend, 'desktop_sequence', {
      steps: [{ action: 'element', element_action: 'click', name: 'Save', expect: { text: 'Saved', timeout_ms: 500 } }],
    })
    expect(res.isError).toBe(false)
    expect(actions).toEqual(['pointer 300,560 left x1', 'act [3] invoke'])
    expect(res.text).toContain('Verified after switching to the accessible action')
  })
})
