import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import {
  changedBehind, findOcrLine, formatOcr, launchScript, ocrScript,
  psQuote, parseOcrLines, parseTesseractTsv, registerDisplayTools, selectWindow,
  waitForText, whatChanged,
} from '../src/displays.ts'
import type { DisplayBackend, ElementPatternAction, OcrLine, WindowInfo } from '../src/displays.ts'
import { opCommand, opScript } from '../src/elevated.ts'

/** A one-pixel PNG. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

/** A Save dialog with a few controls, a canvas window with only on-screen text, and a record of every action. */
function fakeDesktop(options: { find?: string; act?: string } = {}): { backend: DisplayBackend; actions: string[] } {
  const actions: string[] = []
  const windows: WindowInfo[] = [
    { handle: 10, pid: 1, process: 'notepad', title: 'Save As', x: 100, y: 100, width: 800, height: 500, minimized: false, foreground: true },
    { handle: 20, pid: 2, process: 'game', title: 'Canvas', x: 1000, y: 0, width: 600, height: 400, minimized: false, foreground: false },
  ]
  const front = (handle: number): void => { for (const window of windows) window.foreground = window.handle === handle }
  const screenText: OcrLine[] = [{ text: 'Start game', x: 1100, y: 100, width: 120, height: 20 }, { text: 'Options', x: 1100, y: 140, width: 80, height: 20 }]
  const backend: DisplayBackend = {
    list: async () => [{ index: 0, name: 'main', primary: true, x: 0, y: 0, width: 1920, height: 1080 }],
    capture: async (path, area) => {
      actions.push(`capture ${area === undefined ? 'all' : `${String(area.x)},${String(area.y)}`}`)
      await writeFile(path, PIXEL)
      return { width: 960, height: 540, scale: 0.5 }
    },
    pointer: async (x, y, button, count) => { actions.push(`pointer ${String(x)},${String(y)} ${button} x${String(count)}`) },
    drag: async () => {},
    scroll: async () => {},
    keys: async (chords) => { actions.push(`keys ${chords.map(chord => chord.names.join('+')).join(' ')}`) },
    type: async (text) => { actions.push(`type ${text}`) },
    windows: async () => windows.map(window => ({ ...window })),
    window: async (handle, action) => { actions.push(`${action} ${String(handle)}`); if (action === 'focus') front(handle) },
    open: async () => {},
    readText: async handle => handle === 10 ? '[1] Window "Save As"\n  [2] Edit "File name" @(300,400)\n  [3] Button "Save" @(700,560)\n' : '',
    pressButton: async (x, y, which, down) => { actions.push(`${down ? 'press' : 'release'} ${which} ${String(x)},${String(y)}`) },
    holdKeys: async (chord, down) => { actions.push(`${down ? 'hold' : 'release'} ${chord.names.join('+')}`) },
    place: async () => {},
    launch: async app => `Started ${app}`,
    findElements: async (handle, query) => {
      actions.push(`find ${String(handle)} ${JSON.stringify(query)}`)
      if (options.find !== undefined) return options.find
      if (handle !== 10) return ''
      if (query.name === 'Save') return '=[3] Button "Save" @(700,560)\n~[4] Button "Save as type" @(300,450)\n'
      if (query.name === 'File name') return '=[2] Edit "File name" @(300,400)\n'
      return ''
    },
    elementAction: async (handle, index, action: ElementPatternAction, value) => {
      actions.push(`act ${String(handle)} [${String(index)}] ${action}${value === undefined ? '' : ` ${value}`}`)
      return options.act ?? 'Button "Save" @(700,560)'
    },
    elementPoint: async (_handle, index) => index === 3 ? { x: 700, y: 560 } : { x: 300, y: 400 },
    ocr: async (area) => { actions.push(`ocr ${String(area.x)},${String(area.y)}`); return area.x === 1000 ? screenText : [] },
    close: () => {},
  }
  return { backend, actions }
}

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

async function mount(backend: DisplayBackend): Promise<void> {
  await ctx.plugin({ inject: ['tools'], apply: (inner: Context) => { registerDisplayTools(inner, backend) } })
}

async function call(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const result = await executeToolFixture(ctx, { name, callId: ToolCallId('element-test'), arguments: args, signal: new AbortController().signal })
  return { isError: result.isError, text: JSON.stringify(result.content) }
}

describe('desktop_element waiting for a control', () => {
  /** A dialog whose "Continue" button exists only from the given look onwards. */
  function appearing(fromLook: number): { backend: DisplayBackend; looks: () => number; actions: string[] } {
    const { backend, actions } = fakeDesktop()
    let looks = 0
    backend.findElements = async (_handle, query) => {
      looks += 1
      return query.name === 'Continue' && looks >= fromLook ? '=[3] Button "Continue" @(700,560)\n' : ''
    }
    // No text on screen either, so only the control lookup can succeed.
    backend.ocr = async () => []
    return { backend, looks: () => looks, actions }
  }

  it('keeps looking until a control that loads late appears, then acts on it', async () => {
    const { backend, looks, actions } = appearing(3)
    await mount(backend)
    const result = await call('desktop_element', { action: 'click', name: 'Continue' })
    expect(result.isError).toBe(false)
    expect(looks()).toBe(3)
    expect(actions).toContain('pointer 700,560 left x1')
  })

  it('fails at once with timeout_ms 0 and says how long it waited otherwise', async () => {
    const { backend, looks } = appearing(99)
    await mount(backend)
    const now = await call('desktop_element', { action: 'invoke', name: 'Continue', timeout_ms: 0 })
    expect(now.isError).toBe(true)
    expect(looks()).toBe(1)
    expect(now.text).not.toContain('after waiting')
    const waited = await call('desktop_element', { action: 'invoke', name: 'Continue', timeout_ms: 300 })
    expect(waited.isError).toBe(true)
    expect(waited.text).toContain('after waiting 300 ms')
    expect(looks()).toBeGreaterThan(2)
    expect((await call('desktop_element', { action: 'invoke', name: 'Continue', timeout_ms: 60_000 })).text).toContain('timeout_ms must be between 0 and 30000')
  })
})

describe('acting and checking in one call', () => {
  it('returns what the window in front shows after the action when then_read is set', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    const plain = await call('desktop_element', { action: 'click', name: 'Save' })
    expect(plain.text).not.toContain('Now in front')
    const checked = await call('desktop_element', { action: 'click', name: 'Save', then_read: true })
    expect(checked.isError).toBe(false)
    expect(checked.text).toContain('Now in front: handle 10')
    expect(checked.text).toContain('[3] Button \\\"Save\\\" @(700,560)')
    const typed = await call('desktop_type', { text: 'report.txt', paste: false, then_read: true })
    expect(typed.text).toContain('Typed 10 characters into')
    expect(typed.text).toContain('Now in front: handle 10')
    const keys = await call('desktop_keys', { keys: 'enter', then_read: true })
    expect(keys.text).toContain('Now in front: handle 10')
    const click = await call('desktop_pointer', { x: 700, y: 560, then_read: true })
    expect(click.text).toContain('Now in front: handle 10')
    // Moving the pointer without clicking changes nothing, so nothing is read.
    expect((await call('desktop_pointer', { x: 700, y: 560, button: 'none', then_read: true })).text).not.toContain('Now in front')
    expect(actions.filter(action => action.startsWith('pointer 700,560 left'))).toHaveLength(3)
  })

  it('waits for a dialog that takes a moment to open, and says when an action changed nothing', async () => {
    const { backend } = fakeDesktop()
    const plain = backend.windows.bind(backend)
    const dialog: WindowInfo = {
      handle: 30, pid: 1, process: 'notepad', title: 'Replace', x: 0, y: 0, width: 300, height: 200, minimized: false, foreground: true,
    }
    let opensAt = Infinity
    let title = 'Save As'
    backend.windows = async () => Date.now() < opensAt ? (await plain()).map(window => window.handle === 10 ? { ...window, title } : window)
      : [...(await plain()).map(window => ({ ...window, foreground: false })), dialog]
    const readText = backend.readText.bind(backend)
    // The editor marks its title at once, well before the dialog is there.
    backend.keys = async () => { opensAt = Date.now() + 700; title = '*Save As' }
    backend.readText = async handle => handle === 30
      ? '[1] Edit "Search for"\n[2] Edit "Replace with"\n[3] Button "Replace All"'
      : await readText(handle)
    await mount(backend)
    await call('desktop_window', { action: 'read' })
    const nothing = await call('desktop_element', { action: 'click', name: 'Save', then_read: true })
    expect(nothing.text).toContain('Nothing in it has changed since the last look.')
    const opened = await call('desktop_keys', { keys: 'ctrl+h', then_read: true })
    expect(opened.text).toContain('Now in front: handle 30')
    expect(opened.text).toContain('Replace All')
    expect(opened.text).not.toContain('Nothing in it has changed')
  })

  it('reads the text on screen when a window exposes only its frame', async () => {
    const { backend } = fakeDesktop()
    backend.readText = async () => '[1] Text "Canvas"\n  [2] Button "Minimize"\n  [3] Button "Maximize"\n  [4] Button "Close"'
    await mount(backend)
    const read = await call('desktop_window', { action: 'read', handle: 20 })
    expect(read.text).toContain('text recognized on screen')
    expect(read.text).toContain('Start game')
  })

  it('takes the number of a window as handle or window, whichever the tool calls it', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    const picture = await call('desktop_screenshot', { handle: 20, ocr: false, controls: false })
    expect(picture.text).toContain('window handle 20')
    expect((await call('desktop_window', { action: 'read', window: 10 })).text).toContain('Text of handle 10')
    await call('desktop_keys', { keys: 'enter', handle: 20 })
    expect(actions).toContain('focus 20')
  })

  it('answers a close with the question it brings up', async () => {
    const { backend } = fakeDesktop()
    const plain = backend.windows.bind(backend), readText = backend.readText.bind(backend)
    const prompt: WindowInfo = {
      handle: 50, pid: 1, process: 'notepad', title: 'Save changes', x: 0, y: 0, width: 300, height: 100, minimized: false, foreground: true,
    }
    let asked = false
    backend.window = async () => { asked = true }
    backend.windows = async () => asked ? [...await plain(), prompt] : await plain()
    backend.readText = async handle => handle === 50 ? '[1] Button "Save"\n[2] Button "Don\'t save"\n[3] Button "Cancel"' : await readText(handle)
    await mount(backend)
    const closed = await call('desktop_window', { action: 'close', handle: 10 })
    expect(closed.text).toContain('it asks back: handle 50')
    expect(closed.text).toContain('[3] Button')
  })

  it('waits in a sequence for a window that the step before is still opening', async () => {
    const { backend } = fakeDesktop()
    const plain = backend.windows.bind(backend)
    let opensAt = Infinity
    backend.keys = async () => { opensAt = Date.now() + 600 }
    backend.windows = async () => Date.now() < opensAt ? await plain() : [...await plain(), {
      handle: 60, pid: 1, process: 'notepad', title: 'Print', x: 0, y: 0, width: 300, height: 100, minimized: false, foreground: true,
    }]
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [{ action: 'keys', keys: 'ctrl+p' }, { action: 'read', title: 'Print' }] })
    expect(result.text).toContain('text of \\"Print\\"')
    expect((await call('desktop_sequence', { steps: [{ action: 'read', title: 'Never' }] })).text).toContain('no window title contains')
  })

  it('takes a picture as a step of a sequence', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [{ action: 'keys', keys: 'enter' }, { action: 'screenshot', window: 10 }] })
    expect(result.isError).toBe(false)
    expect(actions.filter(action => action.startsWith('capture'))).toHaveLength(1)
    expect(result.text).toContain('To act on a point in this image')
  })

  it('takes no picture of a window that shows keys, and does not list a restored document when an app starts', async () => {
    const { backend, actions } = fakeDesktop()
    const document = `[1] Document "Text editor" = "my keys: xk-${'Zq7Lm2Rt9Wb4'.repeat(3)} ${'and more private text '.repeat(9)}"\n[2] Button "File"\n[3] Button "Edit"`
    backend.readText = async () => document
    await mount(backend)
    await call('desktop_window', { action: 'read', handle: 10 })
    const picture = await call('desktop_screenshot', { window: 10, ocr: false, controls: false })
    expect(picture.isError).toBe(true)
    expect(picture.text).toContain('no picture of it is taken')
    expect(actions.filter(action => action.startsWith('capture'))).toEqual([])
    backend.open = async () => { const windows = await plain(); backend.windows = async () => windows.map(window => ({ ...window, title: `${window.title}.` })) }
    const plain = backend.windows.bind(backend)
    const opened = await call('desktop_open', { target: 'C:/notes.txt' })
    expect(opened.text).toContain('more characters; read the window for them')
    expect(opened.text).not.toContain('private text and more private text and more private text and more')
  })

  it('brings back the new picture of a window that the task follows by pictures', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    const captures = (): number => actions.filter(action => action.startsWith('capture')).length
    await call('desktop_pointer', { x: 10, y: 10 })
    expect(captures()).toBe(0)
    await call('desktop_screenshot', { window: 10, ocr: false, controls: false })
    const click = await call('desktop_pointer', { x: 10, y: 10 })
    expect(captures()).toBe(2)
    expect(click.text).toContain('left click x1')
    expect(click.text).toContain('To act on a point in this image')
    // Hovering changes nothing, and once the task reads the window as text, pictures would only cost.
    await call('desktop_pointer', { x: 10, y: 10, button: 'none' })
    await call('desktop_window', { action: 'read', handle: 10 })
    await call('desktop_keys', { keys: 'enter' })
    expect(captures()).toBe(2)
  })

  it('captures the screen only once an action before it has had time to show', async () => {
    const { backend } = fakeDesktop()
    let clicked = 0
    let captured = 0
    backend.pointer = async () => { clicked = Date.now() }
    const capture = backend.capture.bind(backend)
    backend.capture = async (path, area, size) => { captured = Date.now(); return await capture(path, area, size) }
    await mount(backend)
    await call('desktop_pointer', { x: 10, y: 10 })
    await call('desktop_screenshot', { display: 0 })
    expect(captured - clicked).toBeGreaterThanOrEqual(480)
  })

  it('shows the controls of the window that opening an app or a file brings up', async () => {
    const { backend } = fakeDesktop()
    const plain = backend.windows.bind(backend)
    const editor: WindowInfo = {
      handle: 40, pid: 4, process: 'editor', title: 'notes.txt - Editor', x: 0, y: 0, width: 300, height: 200, minimized: false, foreground: true,
    }
    let open = false
    backend.windows = async () => open ? [...(await plain()).map(window => ({ ...window, foreground: false })), editor] : await plain()
    backend.launch = async (app) => { open = true; return `Started ${app}` }
    backend.open = async () => { open = true }
    backend.readText = async () => '[1] Menu "File"\n[2] Menu "Edit"\n[3] Document "notes"'
    await mount(backend)
    const file = await call('desktop_open', { target: 'C:/notes.txt' })
    expect(file.text).toContain('in handle 40')
    expect(file.text).toContain('[3] Document')
    open = false
    const app = await call('desktop_open', { app: 'Editor' })
    expect(app.text).toContain('New window: handle 40')
    expect(app.text).toContain('It shows:')
  })

  it('does not fail an action that happened because the window could not be read afterwards', async () => {
    const { backend } = fakeDesktop()
    backend.readText = async () => { throw new Error('access denied') }
    delete backend.ocr
    await mount(backend)
    const result = await call('desktop_keys', { keys: 'enter', then_read: true })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('The window in front could not be read: access denied')
  })
})

describe('desktop_element', () => {
  it('clicks the exact name match among partial ones, at the point the app reports', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    const result = await call('desktop_element', { action: 'click', name: 'Save' })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('click on [3] at (700, 560) in \\"Save As\\"')
    expect(actions).toEqual(['find 10 {"name":"Save"}', 'pointer 700,560 left x1'])
  })

  it('lists matches for find without the match markers', async () => {
    const { backend } = fakeDesktop()
    await mount(backend)
    const result = await call('desktop_element', { action: 'find', name: 'Save', title: 'Save As' })
    expect(result.text).toContain('[3] Button \\"Save\\" @(700,560)\\n[4] Button \\"Save as type\\"')
    expect(result.text).not.toContain('=[3]')
  })

  it('asks for an index when several controls match equally', async () => {
    const { backend } = fakeDesktop({ find: '~[5] Button "Open" @(1,1)\n~[6] Button "Open recent" @(2,2)\n' })
    await mount(backend)
    const result = await call('desktop_element', { action: 'invoke', name: 'Op' })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('2 controls match; pass index')
  })

  it('operates a control through its pattern and reports its state afterwards', async () => {
    const { backend, actions } = fakeDesktop({ act: 'Edit "File name" = "report.txt" @(300,400) (focused)' })
    await mount(backend)
    const result = await call('desktop_element', { action: 'set_value', name: 'File name', value: 'report.txt' })
    expect(result.text).toContain('set_value [2] done; now Edit \\"File name\\" = \\"report.txt\\"')
    expect(actions).toContain('act 10 [2] set_value report.txt')
  })

  it('falls back to a real click, or to click, select all and type, when the control has no such pattern', async () => {
    const click = fakeDesktop({ act: 'CLICK 700 560' })
    await mount(click.backend)
    expect((await call('desktop_element', { action: 'toggle', index: 3 })).text).toContain('does not support toggle, so it was clicked at (700, 560)')
    expect(click.actions).toEqual(['act 10 [3] toggle', 'pointer 700,560 left x1'])
    await ctx.fiber.dispose()
    ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    const type = fakeDesktop({ act: 'TYPE 300 400' })
    await mount(type.backend)
    expect((await call('desktop_element', { action: 'set_value', index: 2, value: 'a.txt' })).isError).toBe(false)
    // Focusing through accessibility did not take here, so the field is clicked.
    expect(type.actions).toEqual(['act 10 [2] set_value a.txt', 'act 10 [2] focus', 'pointer 300,400 left x1', 'keys ctrl+a', 'type a.txt'])
  })

  it('focuses a field through accessibility instead of clicking it when it takes no direct value', async () => {
    const field = fakeDesktop({ act: 'TYPE 300 400' })
    field.backend.elementAction = async (handle, index, action, value) => {
      field.actions.push(`act ${String(handle)} [${String(index)}] ${action}${value === undefined ? '' : ` ${value}`}`)
      return action === 'focus' ? 'Edit "Your name" @(300,400) (focused)' : 'TYPE 300 400'
    }
    await mount(field.backend)
    const result = await call('desktop_element', { action: 'set_value', index: 2, value: 'Ada' })
    expect(result.text).toContain('so it was focused, its text selected and \\"Ada\\" typed')
    expect(field.actions).toEqual(['act 10 [2] set_value Ada', 'act 10 [2] focus', 'keys ctrl+a', 'type Ada'])
  })

  it('empties a box that takes only typed input with a key, since typing nothing sends none', async () => {
    const { backend, actions } = fakeDesktop({ act: 'TYPE 10 10' })
    await mount(backend)
    const result = await call('desktop_element', { action: 'set_value', index: 2, value: '' })
    expect(result.text).toContain('and its text was deleted')
    // Backspace: the delete key would delete the files of a list that got the focus instead.
    expect(actions.slice(-2)).toEqual(['keys ctrl+a', 'keys backspace'])
    expect(actions.filter(action => action.startsWith('type'))).toEqual([])
  })

  it('clicks text recognized on screen when a window exposes no matching control', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    const result = await call('desktop_element', { action: 'click', name: 'start game', title: 'Canvas' })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('the text \\"Start game\\" recognized on screen was clicked at (1160, 110)')
    // The window comes to the front before its screen text is read and clicked.
    expect(actions).toEqual(['find 20 {"name":"start game"}', 'focus 20', 'ocr 1000,0', 'pointer 1160,110 left x1'])
  })

  it('needs an index or a query, and value for set_value', async () => {
    const { backend } = fakeDesktop()
    await mount(backend)
    expect((await call('desktop_element', { action: 'click' })).text).toContain('pass index')
    expect((await call('desktop_element', { action: 'set_value', index: 2 })).text).toContain('set_value needs value')
    expect((await call('desktop_element', { action: 'teleport', index: 2 })).text).toContain('action must be one of')
  })
})

describe('reading the screen', () => {
  it('adds text recognized on screen when a window exposes few controls', async () => {
    const { backend } = fakeDesktop()
    await mount(backend)
    const result = await call('desktop_window', { action: 'read', title: 'Canvas' })
    expect(result.text).toContain('text recognized on screen')
    expect(result.text).toContain('[1] \\"Start game\\" @(1160,110)')
  })

  it('reads one window with desktop_ocr and maps screenshot points to the desktop', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    expect((await call('desktop_ocr', { title: 'Canvas' })).text).toContain('[2] \\"Options\\" @(1140,150)')
    await call('desktop_screenshot', { title: 'Save As' })
    expect((await call('desktop_pointer', { image_x: 100, image_y: 50 })).text).toContain('(300, 200)')
    expect((await call('desktop_pointer', { image_x: 5000, image_y: 50 })).text).toContain('outside the latest screenshot')
    expect((await call('desktop_pointer', {})).text).toContain('pass x and y')
    expect(actions).toContain('pointer 300,200 left x1')
  })

  it('takes the points of a drag and of a sequence step from the latest screenshot', async () => {
    const { backend, actions } = fakeDesktop()
    backend.drag = async (fromX, fromY, toX, toY) => { actions.push(`drag ${[fromX, fromY, toX, toY].join(',')}`) }
    await mount(backend)
    await call('desktop_screenshot', { title: 'Save As' })
    expect((await call('desktop_drag', { from_x: 100, from_y: 50, to_x: 110, to_y: 50, image: true })).isError).toBe(false)
    expect((await call('desktop_sequence', { steps: [{ action: 'click', x: 100, y: 50, image: true }] })).isError).toBe(false)
    expect((await call('desktop_drag', { from_x: 300, from_y: 200, to_x: 310, to_y: 200 })).isError).toBe(false)
    const [first, click, last] = actions.filter(action => /^(?:drag|pointer)/u.test(action))
    expect(first).toMatch(/^drag 300,200,/u)
    expect(click).toBe('pointer 300,200 left x1')
    expect(last).toBe('drag 300,200,310,200')
  })

  it('waits until a window shows a text', async () => {
    let calls = 0
    const outcome = await waitForText(async () => { calls++; return calls < 3 ? 'Loading...' : 'Download   complete' }, 'download complete', false, 2000, undefined, 10)
    expect(outcome).toContain('Found the text')
    await expect(waitForText(async () => 'Loading...', 'Done', false, 500, undefined, 50)).rejects.toThrow('did not appear within 500 ms')
    expect(await waitForText(async () => 'idle', 'Loading', true, 500)).toContain('The text is gone')
    expect(await waitForText(async () => '[1] Edit = "first version \u21B5 test only"', 'version\ntest', false, 500)).toContain('Found the text')
  })

  it('formats, bounds and matches recognized lines', () => {
    const lines = [{ text: 'File', x: 0, y: 0, width: 20, height: 10 }, { text: 'File name:', x: 0, y: 50, width: 60, height: 10 }]
    expect(formatOcr(lines)).toBe('[1] "File" @(10,5)\n[2] "File name:" @(30,55)')
    expect(findOcrLine(lines, 'file')?.y).toBe(0)
    expect(findOcrLine(lines, 'name')?.y).toBe(50)
    expect(findOcrLine(lines, 'missing')).toBeUndefined()
    const many = Array.from({ length: 300 }, (_, index) => ({ text: `line ${String(index)}`, x: 0, y: index, width: 10, height: 1 }))
    expect(formatOcr(many)).toContain('... 50 more lines')
  })

  it('lists the words of a short line and finds one word of it by its own box', () => {
    const menu = {
      text: 'File Edit View', x: 0, y: 0, width: 120, height: 20,
      words: [
        { text: 'File', x: 0, y: 0, width: 30, height: 20 },
        { text: 'Edit', x: 45, y: 0, width: 30, height: 20 },
        { text: 'View', x: 90, y: 0, width: 30, height: 20 },
      ],
    }
    const sentence = {
      text: 'one two three four five six seven eight nine', x: 0, y: 40, width: 400, height: 20,
      words: 'one two three four five six seven eight nine'.split(' ').map((text, index) => ({ text, x: index * 44, y: 40, width: 40, height: 20 })),
    }
    expect(formatOcr([menu, sentence])).toBe(
      '[1] "File Edit View" @(60,10) words: File@(15,10) Edit@(60,10) View@(105,10)\n'
      + '[2] "one two three four five six seven eight nine" @(200,50)',
    )
    expect(findOcrLine([menu, sentence], 'edit')).toEqual({ text: 'Edit', x: 45, y: 0, width: 30, height: 20 })
    // A whole line that matches still wins over a word.
    expect(findOcrLine([{ text: 'Edit', x: 300, y: 300, width: 10, height: 10 }, menu], 'Edit')?.x).toBe(300)
    // A part of a word is not a word match; the line containing it is.
    expect(findOcrLine([menu], 'Edi')?.text).toBe('File Edit View')
  })

  it('parses Windows OCR output and tesseract TSV into desktop lines', () => {
    expect(parseOcrLines('10\t20\t30\t8\tHello world\nbad line\n1\t2\t3\t4\t\n')).toEqual([{ text: 'Hello world', x: 10, y: 20, width: 30, height: 8 }])
    // Windows OCR appends each word's box after U+001E, records split by U+001F; a broken record is skipped.
    expect(parseOcrLines('10\t20\t60\t8\tHello world\u001e10,20,25,8,Hello\u001f40,20,30,8,world\u001fx,1,2,3,bad')).toEqual([{
      text: 'Hello world', x: 10, y: 20, width: 60, height: 8,
      words: [{ text: 'Hello', x: 10, y: 20, width: 25, height: 8 }, { text: 'world', x: 40, y: 20, width: 30, height: 8 }],
    }])
    const tsv = [
      'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
      '5\t1\t1\t1\t1\t1\t10\t5\t30\t12\t96\tSave',
      '5\t1\t1\t1\t1\t2\t45\t6\t20\t11\t95\tfile',
      '5\t1\t1\t1\t2\t1\t10\t30\t40\t12\t90\tCancel',
      '4\t1\t1\t1\t2\t0\t10\t30\t40\t12\t-1\t',
    ].join('\n')
    expect(parseTesseractTsv(tsv, 100, 200)).toEqual([
      {
        text: 'Save file', x: 110, y: 205, width: 55, height: 12,
        words: [{ text: 'Save', x: 110, y: 205, width: 30, height: 12 }, { text: 'file', x: 145, y: 206, width: 20, height: 11 }],
      },
      { text: 'Cancel', x: 110, y: 230, width: 40, height: 12, words: [{ text: 'Cancel', x: 110, y: 230, width: 40, height: 12 }] },
    ])
  })

  it('doubles every quote PowerShell ends a single-quoted string at, curly ones included', () => {
    expect(psQuote("it's")).toBe("'it''s'")
    expect(psQuote('don’t ‘x’')).toBe("'don’’t ‘‘x’’'")
    expect(psQuote('a‚b‛')).toBe("'a‚‚b‛‛'")
  })

  it('builds the OCR and launch scripts', () => {
    expect(ocrScript({ x: -10, y: 5, width: 800, height: 600 })).toContain('$s = 2; $bx = -10; $by = 5; $bw = 800; $bh = 600')
    expect(ocrScript({ x: 0, y: 0, width: 3840, height: 2160 })).toContain('$s = 1;')
    expect(ocrScript({ x: 0, y: 0, width: 10, height: 10 })).toContain("-replace '\\s+', ' '")
    const launch = launchScript(" Bob's App ")
    expect(launch).toContain("$q = 'Bob''s App'")
    expect(launch).toContain("Start-Process -FilePath ('shell:AppsFolder\\' + $m[0].AppID)")
  })
})

describe('launching apps and moving windows', () => {
  it('starts an app by name and reports the window it opened', async () => {
    const actions: string[] = []
    const windows: WindowInfo[] = []
    const { backend } = fakeDesktop()
    backend.windows = async () => windows.map(window => ({ ...window }))
    backend.launch = async (app) => {
      actions.push(`launch ${app}`)
      setTimeout(() => { windows.push({ handle: 4, pid: 4, process: 'CalculatorApp', title: 'Calculator', x: 0, y: 0, width: 400, height: 600, minimized: false, foreground: true }) }, 20)
      return `Started ${app} from the Start menu`
    }
    await mount(backend)
    const result = await call('desktop_open', { app: 'Calculator' })
    expect(result.text).toContain('Started Calculator from the Start menu. New window: handle 4 pid 4 CalculatorApp')
    expect(actions).toEqual(['launch Calculator'])
    expect((await call('desktop_open', {})).text).toContain('pass app')
  })

  it('moves a window, keeping what is not given, and says when the app kept another size', async () => {
    const { backend } = fakeDesktop()
    const placed: string[] = []
    backend.place = async (handle, x, y, width, height) => { placed.push(`${String(handle)} ${String(x)},${String(y)} ${String(width)}x${String(height)}`) }
    await mount(backend)
    const result = await call('desktop_window', { action: 'move', title: 'Save', x: 0, y: 0, width: 1200 })
    expect(placed).toEqual(['10 0,0 1200x500'])
    // The fake window keeps its size, as an app with a fixed size does.
    expect(result.text).toContain('The app kept 800x500 instead of 1200x500')
    expect((await call('desktop_window', { action: 'move', title: 'Save' })).text).toContain('move needs')
  })

  it('finds a window by process name and keeps errors short on a crowded desktop', () => {
    const many: WindowInfo[] = Array.from({ length: 20 }, (_, index) => ({
      handle: index + 1, pid: index, process: index === 7 ? 'Code.exe' : 'app', title: `Window ${String(index)}`, x: 0, y: 0, width: 10, height: 10, minimized: false, foreground: false,
    }))
    expect(selectWindow(many, undefined, 'code').handle).toBe(8)
    expect(() => selectWindow(many, undefined, 'nothing')).toThrow('... and 5 more; call desktop_window with action list')
  })

  it('moves windows through both input routes', () => {
    const op = { op: 'place', handle: 42, x: -10, y: 20, width: 800, height: 600 } as const
    expect(opScript(op)).toBe('[HackDev.Desk]::Place([IntPtr]42, -10, 20, 800, 600)')
    expect(opCommand(op)).toBe('place 42 -10 20 800 600')
  })
})

describe('what changed in a window', () => {
  const window = (paid: string, extra: string[] = []): string => [
    ...Array.from({ length: 14 }, (_, at) => `[${String(at + 1)}] Button "Key ${String(at)}" @(10,${String(at)})`), `[15] CheckBox "Paid" (${paid})`, ...extra,
  ].join('\n')

  it('names only the new and changed lines and those that are gone', () => {
    const changed = whatChanged(window('unchecked', ['[16] Text "Not saved"', '[17] Text "Tip"']), window('checked', ['[16] Text "Saved"']))
    expect(changed).toBe('Changed since the last look (the other 14 lines are as before, with the same numbers):\n'
      + '[15] CheckBox "Paid" (checked)\n[16] Text "Saved"\nNo longer there:\n[17] Text "Tip"')
  })

  it('names the entry that is gone when the ones after it move up', () => {
    const list = (names: readonly string[]): string => [...Array.from({ length: 20 }, (_, i) => `[${String(i + 1)}] Button "B${String(i)}" @(1,${String(i)})`),
      ...names.map((name, i) => `[${String(21 + i)}] ListItem "${name}" @(5,${String(100 + i * 20)})`)].join('\n')
    const changed = whatChanged(list(['A', 'B', 'C']), list(['B', 'C'])) ?? ''
    const gone = changed.slice(changed.indexOf('No longer there'))
    expect(gone).toContain('ListItem "A"')
    expect(gone).not.toContain('ListItem "C"')
  })

  it('leaves a small or mostly new window whole', () => {
    expect(whatChanged('[1] Edit "a"', '[1] Edit "b"')).toBeUndefined()
    expect(whatChanged(window('checked'), window('checked').replaceAll('Button', 'Link'))).toBeUndefined()
  })
})

describe('desktop_fill', () => {
  /** A dialog that keeps what is done to it. */
  function form(options: { deaf?: string } = {}): { backend: DisplayBackend; state: Record<string, string>; actions: string[] } {
    const { backend, actions } = fakeDesktop()
    const state: Record<string, string> = { Item: '', Kind: 'Sale', Paid: 'unchecked', open: 'collapsed' }
    backend.readText = async () => `[1] Window "Save As"
[2] Text "Item" @(110,200)
[3] Edit "Item" = "${state['Item'] ?? ''}" @(300,200)
[4] ComboBox "Kind" = "${state['Kind'] ?? ''}" @(300,240) (${state['open'] ?? ''})
[5] ListItem "Sale"
[6] ListItem "Refund"
[7] CheckBox "Paid" @(300,280) (${state['Paid'] ?? ''})
[8] Button "Save" @(700,560)`
    backend.elementPoint = async (_handle, index) => ({ x: 300, y: 100 + index * 40 })
    backend.elementAction = async (_handle, index, action, value) => {
      actions.push(`${action} [${String(index)}]${value === undefined ? '' : ` ${value}`}`)
      if (options.deaf === `[${String(index)}]`) return 'done'
      if (action === 'set_value' && index === 4) return 'TYPE 300 240'
      if (action === 'set_value') state['Item'] = value ?? ''
      if (action === 'expand' || action === 'collapse') state['open'] = `${action}ed`.replace('eed', 'ed')
      if (action === 'select') state['Kind'] = index === 6 ? 'Refund' : 'Sale'
      if (action === 'toggle') state['Paid'] = 'checked'
      return 'done'
    }
    return { backend, state, actions }
  }
  const fields = [{ field: 'item', value: 'Glue sticks' }, { field: 'Kind', value: 'refund' }, { field: 'Paid', value: 'yes' }]

  it('operates every kind of field, reads the form back and presses the button', async () => {
    const { backend, state, actions } = form()
    await mount(backend)
    const result = await call('desktop_fill', { fields, submit: 'Save' })
    expect(result.isError).toBe(false)
    expect(state).toEqual({ Item: 'Glue sticks', Kind: 'Refund', Paid: 'checked', open: 'collapsed' })
    expect(result.text).toContain('Filled 3 of 3 fields')
    expect(result.text).toContain('Now in front')
    expect(actions.some(action => action.startsWith('pointer'))).toBe(true)
    // What is right already stays as it is.
    actions.length = 0
    await call('desktop_fill', { fields: [{ field: 'Paid', value: 'yes' }] })
    expect(actions.filter(action => action.startsWith('toggle'))).toEqual([])
  })

  it('fills a form as a step of a sequence, which stops when a field did not take its value', async () => {
    const good = form()
    await mount(good.backend)
    const steps = [{ action: 'fill', fields, submit: 'Save' }, { action: 'read' }]
    const result = await call('desktop_sequence', { steps })
    expect(result.isError).toBe(false)
    expect(good.state).toMatchObject({ Item: 'Glue sticks', Kind: 'Refund', Paid: 'checked' })
    expect(result.text).toContain('Filled 3 of 3 fields')
  })

  it('fills a dialog that the window in front draws inside itself', async () => {
    const { backend, state } = form()
    const read = backend.readText.bind(backend)
    backend.readText = async handle => `${await read(handle)}\n[9] Text "Add Custom Shortcut" @(300,80)`
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [{ action: 'fill', title: 'Add Custom Shortcut', fields }] })
    expect(result.isError).toBe(false)
    expect(state['Item']).toBe('Glue sticks')
  })

  it('holds keys while it clicks a control by name', async () => {
    const { backend, actions } = fakeDesktop({ find: '[8] ListItem "b.txt" @(700,560)' })
    const pointer = backend.pointer.bind(backend)
    backend.pointer = async (x, y, button, count, held, signal) => {
      actions.push(`held ${held?.names.join('+') ?? 'nothing'}`)
      await pointer(x, y, button, count, held, signal)
    }
    await mount(backend)
    await call('desktop_sequence', { steps: [{ action: 'click', name: 'b.txt', modifiers: 'ctrl' }] })
    expect(actions).toContain('held ctrl')
  })

  it('never sends input meant for a missing window to one that only lists its name', async () => {
    const { backend, actions } = form()
    const read = backend.readText.bind(backend)
    backend.readText = async handle => `${await read(handle)}\n[9] ListItem "report.docx" @(300,80)`
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [{ action: 'type', title: 'report.docx', text: 'hello' }] })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('no window title contains')
    expect(actions.filter(action => action.startsWith('type'))).toEqual([])
  }, 30_000)

  it('checks the points of every step before it does the first', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [{ action: 'keys', keys: 'ctrl+s' }, { action: 'click', image: true, x: 5, y: 5 }] })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('step 2 (click)')
    expect(actions).toEqual([])
  })

  it('does not press the close button of a tab that the person has open', async () => {
    const line = '[8] Button "Close tab" @(700,560)'
    const { backend, actions } = fakeDesktop({ find: line })
    backend.windows = async () => [{
      handle: 9, pid: 9, process: 'chrome', title: 'My mail - Google Chrome', x: 0, y: 0, width: 800, height: 600, minimized: false, foreground: true,
    }]
    backend.readText = async () => line
    await mount(backend)
    const press = (): ReturnType<typeof call> => call('desktop_element', { action: 'click', name: 'Close tab' })
    expect((await press()).text).toContain('would close a page the person has open')
    expect(actions.filter(action => action.startsWith('pointer'))).toEqual([])
    // Asked for once more, as when the person wants exactly this tab closed.
    expect((await press()).isError).toBe(false)
  })

  it('keeps the number of a control it found in a browser, where a read would number the window anew', async () => {
    const { backend, actions } = fakeDesktop()
    let numbered = ['Window "Shop - Google Chrome"']
    const places: Record<string, { x: number; y: number }> = { 'Window "Shop - Google Chrome"': { x: 400, y: 300 }, 'Button "Submit"': { x: 700, y: 560 } }
    backend.windows = async () => [{
      handle: 9, pid: 9, process: 'chrome', title: 'Shop - Google Chrome', x: 0, y: 0, width: 800, height: 600, minimized: false, foreground: true,
    }]
    backend.findElements = async () => {
      numbered = ['Button "Submit"']
      return '=[1] Button "Submit" @(700,560)'
    }
    backend.readText = async () => {
      numbered = ['Window "Shop - Google Chrome"', 'Button "Submit"']
      return '[1] Window "Shop - Google Chrome" @(400,300)\n[2] Button "Submit" @(700,560)'
    }
    backend.elementLine = async (_handle, index) => numbered[index - 1] ?? ''
    backend.elementPoint = async (_handle, index) => places[numbered[index - 1] ?? ''] ?? { x: 0, y: 0 }
    await mount(backend)
    expect((await call('desktop_element', { action: 'click', name: 'Submit' })).text).toContain('(700, 560)')
    expect(actions.filter(action => action.startsWith('pointer'))).toEqual([expect.stringContaining('700,560')])
  })

  it('presses keys several times in one step', async () => {
    const { backend } = fakeDesktop()
    const pressed: string[][] = []
    backend.keys = async (chords) => { pressed.push(chords.map(chord => chord.names.join('+'))) }
    await mount(backend)
    const done = await call('desktop_sequence', { steps: [{ action: 'keys', keys: 'shift+down', repeat: 3 }] })
    expect(done.text).toContain('pressed shift+down x3 into')
    expect(pressed).toEqual([['shift+down', 'shift+down', 'shift+down']])
    expect((await call('desktop_sequence', { steps: [{ action: 'keys', keys: 'down', repeat: 90 }] })).text).toContain('repeat must be between 1 and 50')
  })

  it('scrolls to a control below the visible part of an area, where another button is at its place', async () => {
    const { backend, actions } = fakeDesktop({ find: '=[8] CheckBox "Option 8" @(300,400)' })
    const view = { left: 100, top: 50, right: 500, bottom: 250 }
    let y = 400
    const turned: number[] = []
    backend.windows = async () => [{
      handle: 5, pid: 5, process: 'settings', title: 'Options', x: 0, y: 0, width: 800, height: 600, minimized: false, foreground: true,
    }]
    backend.readText = async () => `[8] CheckBox "Option 8" @(300,${String(y)})${y > 250 ? ' (scrolled out of view)' : ''} (unchecked)`
    backend.elementLine = async () => (await backend.readText(5)).replace('[8] ', '')
    backend.elementPoint = async () => ({ x: 300, y, ...y > 250 ? { view } : {} })
    backend.scroll = async (_x, at, notches) => { turned.push(at); y += notches * 60 }
    await mount(backend)
    expect((await call('desktop_element', { action: 'click', name: 'Option 8' })).isError).toBe(false)
    expect(turned.length).toBeGreaterThan(0)
    // The wheel turns over the area itself, and the click lands inside it.
    expect(turned.every(at => at === 150)).toBe(true)
    const [, clicked] = /pointer \D*300,(\d+)/u.exec(actions.find(action => action.startsWith('pointer')) ?? '') ?? []
    expect(Number(clicked)).toBeGreaterThan(50)
    expect(Number(clicked)).toBeLessThan(250)
  })

  it('tells that the window behind a dialog changed, which the dialog itself does not say', async () => {
    const { backend } = fakeDesktop({ find: '[4] Button "Replace All" @(300,300)' })
    const frame = { x: 0, y: 0, width: 800, height: 600, minimized: false }
    let title = 'story.txt - Editor', matches = 40
    backend.windows = async () => [
      { ...frame, handle: 5, pid: 5, process: 'editor', title: 'Replace', foreground: true },
      { ...frame, handle: 6, pid: 5, process: 'editor', title, foreground: false },
      { ...frame, handle: 7, pid: 7, process: 'player', title: `Song ${String(matches)}`, foreground: false },
    ]
    backend.readText = async () => `[3] Text "${String(matches)} matches" @(200,300)\n[4] Button "Replace All" @(300,300)`
    await mount(backend)
    expect((await call('desktop_element', { action: 'click', name: 'Replace All', then_read: true })).text).not.toContain('Behind it')
    backend.pointer = async () => { [title, matches] = ['*story.txt - Editor', 0] }
    const done = await call('desktop_element', { action: 'click', name: 'Replace All', then_read: true })
    expect(done.text).toContain('0 matches')
    expect(done.text).toContain('the title \\"story.txt - Editor\\" is now \\"*story.txt - Editor\\"')
    // Another program is none of its business, and a change is told once.
    expect(done.text).not.toContain('Song')
    expect((await call('desktop_element', { action: 'click', name: 'Replace All', then_read: true })).text).not.toContain('Behind it')
  }, 30_000)

  it('shows a dialog that the last step of a sequence opened, once', async () => {
    const { backend } = fakeDesktop({ find: '[8] Button "Save As..." @(700,560)' })
    const frame = { x: 0, y: 0, width: 800, height: 600, minimized: false }
    let open = false
    backend.windows = async () => [
      { ...frame, handle: 6, pid: 5, process: 'editor', title: 'Untitled - Editor', foreground: !open },
      ...open ? [{ ...frame, handle: 9, pid: 5, process: 'editor', title: 'Save As', foreground: true }] : [],
    ]
    backend.pointer = async () => { setTimeout(() => { open = true }, 200) }
    backend.readText = async handle => handle === 9 ? '[4] Edit @(300,40) (focused)' : '[8] Button "Save As..." @(700,560)'
    await mount(backend)
    const steps = [{ action: 'element', element_action: 'click', name: 'Save As...' }]
    const first = await call('desktop_sequence', { steps })
    expect(first.text).toContain('Foreground now: handle 9')
    expect(first.text).toContain('[4] Edit @(300,40) (focused)')
    // It is there already, so nothing new has to be shown.
    expect((await call('desktop_sequence', { steps: [{ action: 'sleep', ms: 1 }] })).text).not.toContain('It shows')
  }, 30_000)

  it('goes by the name when a number that came with it is another control', async () => {
    const { backend, actions } = fakeDesktop({ find: '=[31] Button "Replace All" @(700,560)' })
    backend.readText = async () => '[1] Button "Close" @(790,10)\n[31] Button "Replace All" @(700,560)'
    backend.elementPoint = async (_handle, index) => index === 31 ? { x: 700, y: 560 } : { x: 790, y: 10 }
    await mount(backend)
    const wrong = await call('desktop_element', { action: 'click', name: 'Replace All', index: 1 })
    expect(wrong.text).toContain('click on [31]')
    expect(wrong.text).toContain('[1] is not \\"Replace All\\", so it went by the name')
    const right = await call('desktop_element', { action: 'click', name: 'Replace All', index: 31 })
    expect(right.text).not.toContain('went by the name')
    expect(actions.filter(action => action.startsWith('pointer'))).toEqual([expect.stringContaining('700,560'), expect.stringContaining('700,560')])
  }, 30_000)

  it('presses an entry of a closed menu through its menu, also when asked to invoke it', async () => {
    const { backend, actions } = fakeDesktop({ find: '=[55] MenuItem "Find and Replace..."' })
    const menu = '[51] MenuItem "Search" @(722,260)', entry = '[55] MenuItem "Find and Replace..."'
    let open = false
    backend.elementAction = async () => { throw new Error('element [55] is off screen or hidden; open its menu or scroll to it first (in the closed menu Search)') }
    backend.elementPoint = async (_handle, index) => {
      if (index === 51) return { x: 722, y: 260 }
      if (open) return { x: 740, y: 330 }
      throw new Error('element [55] is off screen or hidden; scroll it into view or expand its parent first (in the closed menu Search)')
    }
    backend.findElements = async (_handle, query) => query.name === 'Search' ? `=${menu}` : `=${entry}${open ? ' @(740,330)' : ''}`
    backend.readText = async () => `${menu}\n  ${entry}${open ? ' @(740,330)' : ''}`
    const pointer = backend.pointer.bind(backend)
    backend.pointer = async (...given) => {
      await pointer(...given)
      if (given[0] === 722) open = true
    }
    await mount(backend)
    const result = await call('desktop_element', { action: 'invoke', name: 'Find and Replace...' })
    expect(result.isError).toBe(false)
    expect(actions.filter(action => action.startsWith('pointer')).at(-1)).toContain('740,330')
  }, 30_000)

  it('never presses a control whose right-click showed nothing', async () => {
    const { backend, actions } = fakeDesktop({ find: '[8] Button "Delete all" @(700,560)' })
    await mount(backend)
    const result = await call('desktop_element', { action: 'right_click', name: 'Delete all', expect: { text: 'Rename', timeout_ms: 300 } })
    expect(result.isError).toBe(true)
    expect(actions.filter(action => action.startsWith('invoke'))).toEqual([])
  }, 30_000)

  it('scrolls on until an entry of a long list shows', async () => {
    const { backend } = fakeDesktop()
    let top = 0
    const zones = Array.from({ length: 60 }, (_, i) => `Zone ${String(i)}`)
    backend.findElements = async (_handle, query) => zones.slice(top, top + 8)
      .flatMap((zone, i) => zone === query.name ? [`=[${String(4 + i)}] ListItem "${zone}" @(300,${String(220 + i * 10)})`] : []).join('\n')
    // What a capture of the window looks like depends on where the list stands.
    backend.capture = async (path) => {
      await writeFile(path, `list at ${String(top)}`)
      return { width: 10, height: 10, scale: 1 }
    }
    backend.readText = async () => ['[1] Window "Save As"', '[2] List "Zones"', '[3] Button "OK" @(300,300)',
      ...zones.slice(top, top + 8).map((zone, i) => `[${String(4 + i)}] ListItem "${zone}" @(300,${String(220 + i * 10)})`)].join('\n')
    backend.scroll = async (_x, _y, notches) => { top = Math.min(52, Math.max(0, top - notches * 2)) }
    await mount(backend)
    expect((await call('desktop_scroll', { x: 300, y: 250, direction: 'down', until: 'Zone 41' })).text).toContain('ListItem \\"Zone 41\\"')
    const missing = await call('desktop_sequence', { steps: [{ action: 'scroll', x: 300, y: 250, direction: 'down', until: 'Zone 99' }] })
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('at its end now')
    // "Zone 1" is not "Zone 19", which comes into view first on the way up.
    top = 12
    expect((await call('desktop_scroll', { x: 300, y: 250, direction: 'up', until: 'Zone 1' })).text).toContain('ListItem \\"Zone 1\\"')
  }, 30_000)

  it('jumps to an entry whose distance the list tells, back as well when it went too far', async () => {
    const { backend } = fakeDesktop()
    let top = 0
    const scrolled: number[] = []
    backend.readText = async () => `[1] Window "Save As"\n[2] List "Parts" @(300,250)\n[3] ListItem "Part ${String(top)}" @(300,220)\n`
      + '... entries of a long list that are out of view were not read'
    backend.findElements = async (_handle, query) => {
      const wanted = Number(/\d+/u.exec(query.name ?? '')?.[0])
      const line = wanted >= top && wanted < top + 8 ? `=[9] ListItem "${String(query.name)}" @(300,${String(220 + (wanted - top) * 10)})\n` : ''
      return query.distance === true ? `${line}AWAY ${String(wanted - top - 4)}` : line
    }
    // Seven rows a notch, more than it takes for granted, so the first jump goes too far.
    backend.scroll = async (_x, _y, notches) => {
      scrolled.push(notches)
      top = Math.min(1992, Math.max(0, top - notches * 7))
    }
    await mount(backend)
    expect((await call('desktop_scroll', { x: 300, y: 250, direction: 'down', until: 'Part 400' })).text).toContain('ListItem \\"Part 400\\"')
    expect(scrolled.length).toBeLessThan(5)
    expect(scrolled[0]).toBeLessThan(-50)
    expect(scrolled.some(notches => notches > 0)).toBe(true)
  }, 30_000)

  it('finds an entry the controls leave out of a long list on the screen while scrolling past it', async () => {
    const { backend } = fakeDesktop()
    let top = 0
    const scrolled: number[] = []
    backend.findElements = async () => ''
    backend.readText = async () => ['[1] Window "Save As"', '[2] List "Zones" @(300,250)', '[3] Button "OK" @(300,300)',
      '... entries of a long list that are out of view were not read'].join('\n')
    backend.ocr = async () => Array.from({ length: 8 }, (_, i) => ({ text: `Zone ${String(top + i)}`, x: 280, y: 215 + i * 10, width: 40, height: 10 }))
    backend.capture = async (path) => {
      await writeFile(path, `list at ${String(top)}`)
      return { width: 10, height: 10, scale: 1 }
    }
    backend.scroll = async (_x, _y, notches) => { scrolled.push(notches); top = Math.min(592, Math.max(0, top - notches * 2)) }
    await mount(backend)
    const result = await call('desktop_scroll', { x: 300, y: 250, direction: 'down', until: 'Zone 41' })
    expect(result.text).toContain('until it showed: \\"Zone 41\\" @(300,')
    expect(result.text).toContain('read from the screen')
    expect(new Set(scrolled)).toEqual(new Set([-3]))
  }, 30_000)

  it('does not take the numbers of a shortened list for its rows', async () => {
    const { backend } = fakeDesktop()
    let top = 0
    const scrolled: number[] = []
    // The list knows the entry but gives it a number that says nothing about its row.
    backend.findElements = async () => `=[900] ListItem "Zone 41"${top <= 41 && top + 8 > 41 ? ' @(300,250)' : ''}`
    backend.elementPoint = async () => { throw new Error('off screen') }
    backend.readText = async () => ['[1] Window "Save As"', '[2] List "Zones" @(300,250)',
      ...Array.from({ length: 8 }, (_, i) => `[${String(3 + i)}] ListItem "Zone ${String(top + i)}" @(300,${String(220 + i * 10)})`),
      '... entries of a long list that are out of view were not read'].join('\n')
    backend.ocr = async () => []
    backend.capture = async (path) => {
      await writeFile(path, `list at ${String(top)}`)
      return { width: 10, height: 10, scale: 1 }
    }
    backend.scroll = async (_x, _y, notches) => { scrolled.push(notches); top = Math.min(592, Math.max(0, top - notches * 2)) }
    await mount(backend)
    expect((await call('desktop_scroll', { x: 300, y: 250, direction: 'down', until: 'Zone 41' })).text).toContain('[900] ListItem \\"Zone 41\\"')
    expect(new Set(scrolled)).toEqual(new Set([-3]))
  }, 30_000)

  it('brings a slider that ignores its new value there with the arrow keys', async () => {
    const { backend, actions } = fakeDesktop({ find: '[8] Slider "Volume" = "30% volume" @(300,560)' })
    let volume = 30
    backend.readText = async () => `[1] Window "Save As"\n[8] Slider "Volume" = "${String(volume)}% volume" @(300,560)`
    backend.elementAction = async () => `Slider "Volume" = "${String(volume)}% volume" (focused)`
    backend.keys = async (chords) => {
      // The player seeks with left and right; up and down change the volume by five.
      for (const chord of chords) volume += chord.names[0] === 'up' ? 5 : chord.names[0] === 'down' ? -5 : 0
      actions.push(chords.map(chord => chord.names.join('+')).join(' '))
    }
    await mount(backend)
    expect((await call('desktop_element', { action: 'set_value', name: 'Volume', value: '50' })).text).toContain('50% volume')
    expect(actions.filter(action => /^(?:right|up)/u.test(action))).toEqual(['up', 'up up up'])
  })

  it('leaves a slider at the step nearest to a value between two', async () => {
    const { backend, actions } = fakeDesktop({ find: '[8] Slider "Size" = "30" @(300,560)' })
    let size = 30
    backend.readText = async () => `[8] Slider "Size" = "${String(size)}" @(300,560)`
    backend.elementAction = async () => `Slider "Size" = "${String(size)}"`
    backend.keys = async (chords) => {
      for (const chord of chords) size += chord.names[0] === 'up' ? 10 : chord.names[0] === 'down' ? -10 : 0
      actions.push(...chords.map(chord => chord.names.join('+')))
    }
    await mount(backend)
    expect((await call('desktop_element', { action: 'set_value', name: 'Size', value: '33' })).text).toContain('= \\"30\\"')
    expect(size).toBe(30)
    await call('desktop_element', { action: 'set_value', name: 'Size', value: '38' })
    expect(size).toBe(40)
  })

  it('takes a click on a name as a click on that control', async () => {
    const { backend, actions } = fakeDesktop({ find: '[8] Button "Save" @(700,560)' })
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [{ action: 'click', name: 'Save' }] })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('click on [8]')
    expect(actions.some(action => action.startsWith('pointer'))).toBe(true)
  })

  it('stops a sequence at a form that is not filled', async () => {
    const { backend, actions } = form({ deaf: '[3]' })
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [{ action: 'fill', fields, submit: 'Save' }, { action: 'keys', keys: 'enter' }] })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('item: NOT set')
    expect(actions.filter(action => action.startsWith('pointer') || action.startsWith('keys'))).toEqual([])
  })

  it('does not press the button when a field did not take its value or is not there', async () => {
    const { backend, actions } = form({ deaf: '[3]' })
    await mount(backend)
    const result = await call('desktop_fill', { fields: [...fields, { field: 'Phone', value: '1' }], submit: 'Save' })
    expect(result.text).toContain('Filled 2 of 4 fields')
    expect(result.text).toContain('- item: NOT set')
    expect(result.text).toContain('- Phone: NOT set (no single field has this label)')
    expect(result.text).toContain('was not pressed')
    expect(actions.filter(action => action.startsWith('pointer'))).toEqual([])
  })
})

describe('dialogs and closes in one call', () => {
  const frame = { x: 0, y: 0, width: 800, height: 600, minimized: false }
  const window = (handle: number, title: string, foreground: boolean, pid = 5): WindowInfo => ({ ...frame, handle, pid, process: 'editor', title, foreground })
  const SAVE_DIALOG = '[1] Button "Save" @(700,40)\n[2] Text "Name" @(200,40)\n[3] Edit @(300,40) (focused)\n[4] FileChooser "File Chooser Widget" @(400,300)'

  /** An editor whose "Save As..." button opens a dialog after a while. */
  function editor(opensAfter: number): { backend: DisplayBackend; actions: string[]; state: { started: boolean; dialog: boolean } } {
    const { backend, actions } = fakeDesktop({ find: '=[8] Button "Save As..." @(700,560)' })
    const state = { started: true, dialog: false }
    backend.windows = async () => [
      ...state.started ? [window(6, 'Untitled - Editor', !state.dialog)] : [],
      ...state.dialog ? [window(9, 'Save As', true)] : [],
    ]
    backend.launch = async () => { state.started = true; return 'Started Editor' }
    backend.pointer = async () => { setTimeout(() => { state.dialog = true }, opensAfter) }
    backend.readText = async handle => handle === 9 ? SAVE_DIALOG : '[7] Edit = "text" @(300,300)\n[8] Button "Save As..." @(700,560)'
    return { backend, actions, state }
  }

  it('waits for the dialog that a name with three dots announces, and shows it', async () => {
    const single = editor(900)
    await mount(single.backend)
    const click = await call('desktop_element', { action: 'click', name: 'Save As...' })
    expect(click.text).toContain('It opened handle 9')
    expect(click.text).toContain('[3] Edit @(300,40) (focused)')
  }, 30_000)

  it('waits for it as well when the main window opened in the same sequence', async () => {
    const { backend, state } = editor(900)
    state.started = false
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [
      { action: 'launch', app: 'Editor' }, { action: 'element', element_action: 'click', name: 'Save As...', title: 'Editor' },
    ] })
    expect(result.text).toContain('Foreground now: handle 9')
    expect(result.text).toContain('[3] Edit @(300,40) (focused)')
  }, 30_000)

  it('ends the wait when the window draws the dialog inside itself, and adds nothing when none came', async () => {
    const { backend } = editor(60_000)
    let drawn = false
    const read = backend.readText.bind(backend)
    backend.pointer = async () => { setTimeout(() => { drawn = true }, 500) }
    backend.readText = async handle => `${await read(handle)}${drawn ? '\n[9] Edit "Shortcut" @(300,400)' : ''}`
    await mount(backend)
    const started = Date.now()
    const click = await call('desktop_element', { action: 'click', name: 'Save As...' })
    expect(Date.now() - started).toBeLessThan(2_500)
    expect(click.isError).toBe(false)
    expect(click.text).not.toContain('It opened')
  }, 30_000)

  it('does not read a window to wait where a read numbers its controls anew', async () => {
    const { backend } = editor(400)
    const reads: number[] = []
    const read = backend.readText.bind(backend)
    backend.readText = async (handle) => { reads.push(handle); return await read(handle) }
    backend.elementLine = async () => 'Button "Save As..." @(700,560)'
    await mount(backend)
    expect((await call('desktop_element', { action: 'click', name: 'Save As...' })).text).toContain('It opened handle 9')
    expect(new Set(reads)).toEqual(new Set([9]))
  }, 30_000)

  it('does not wait where the dots end a hint or a title that is cut short', async () => {
    const { backend } = fakeDesktop({ find: '=[2] Edit "Search..." @(300,40)' })
    let lists = 0
    const list = backend.windows.bind(backend)
    backend.windows = async () => { lists++; return await list() }
    await mount(backend)
    expect((await call('desktop_element', { action: 'click', name: 'Search...' })).isError).toBe(false)
    const once = lists
    expect((await call('desktop_element', { action: 'click', index: 2 })).isError).toBe(false)
    // The click by a number whose name is not known never waits: both ask for the windows as often.
    expect(lists - once).toBe(once)
  }, 30_000)

  it('fills the path into a file dialog and shows the question that follows, unanswered', async () => {
    const { backend, actions } = fakeDesktop()
    let path = '', asks = false
    backend.windows = async () => [window(6, 'Untitled - Editor', false), window(9, 'Save As', !asks), ...asks ? [window(12, 'Question', true)] : []]
    backend.readText = async handle => handle === 12 ? '[1] Text "Replace it?"\n[2] Button "Replace" @(5,5)'
      : handle === 9 ? SAVE_DIALOG.replace('Edit @', `Edit${path === '' ? '' : ` = "${path}"`} @`) : ''
    backend.findElements = async (_handle, query) => query.name === 'Save' ? '=[1] Button "Save" @(700,40)' : ''
    backend.elementPoint = async () => ({ x: 700, y: 40 })
    backend.elementAction = async (_handle, index, action, value) => {
      actions.push(`${action} [${String(index)}]`)
      if (action === 'set_value') path = value ?? ''
      return 'done'
    }
    backend.pointer = async () => { actions.push('press'); setTimeout(() => { asks = true }, 800) }
    await mount(backend)
    const steps = [{ action: 'fill', title: 'Save As', fields: [{ field: 'File name', value: '/tmp/a.txt' }], submit: 'Save' }]
    const result = await call('desktop_sequence', { steps })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('- File name: \\"/tmp/a.txt\\"')
    expect(result.text).toContain('Foreground now: handle 12')
    expect(result.text).toContain('Replace it?')
    expect(actions).toEqual(['set_value [3]', 'press'])
  }, 30_000)

  it('sets the path box of a file dialog by a name that only its label has', async () => {
    const { backend, actions } = fakeDesktop({ find: '=[2] Text "Name" @(200,40)', act: 'Edit = "/tmp/a.txt" @(300,40)' })
    backend.windows = async () => [window(9, 'Save As', true)]
    backend.readText = async () => SAVE_DIALOG
    await mount(backend)
    expect((await call('desktop_element', { action: 'set_value', name: 'Name', value: '/tmp/a.txt' })).isError).toBe(false)
    expect(actions).toContain('act 9 [3] set_value /tmp/a.txt')
  })

  it('does not read for the path box where that would number the controls anew', async () => {
    const { backend, actions } = fakeDesktop({ find: '=[2] Text "Name" @(200,40)', act: 'Text "Name" @(200,40)' })
    const reads: number[] = []
    backend.windows = async () => [window(9, 'Save As', true)]
    backend.readText = async (handle) => { reads.push(handle); return SAVE_DIALOG }
    backend.elementLine = async () => 'Text "Name" @(200,40)'
    await mount(backend)
    await call('desktop_element', { action: 'set_value', name: 'Name', value: '/tmp/a.txt' })
    expect(reads).toEqual([])
    expect(actions).toContain('act 9 [2] set_value /tmp/a.txt')
  })

  it('says which windows are left once an action closed its window', async () => {
    const { backend } = fakeDesktop({ find: '=[2] Button "Close" @(700,40)' })
    let open = [window(6, 'Editor', true), window(7, 'Ledger', false, 7)]
    const closeFront = (): void => { open = open.filter(one => !one.foreground).map(one => ({ ...one, foreground: true })) }
    backend.windows = async () => open
    backend.readText = async () => '[2] Button "Close" @(700,40)\n[3] Edit @(300,300)'
    backend.pointer = async () => { closeFront() }
    backend.keys = async () => { closeFront() }
    await mount(backend)
    const click = await call('desktop_element', { action: 'click', name: 'Close' })
    expect(click.text).toContain('\\"Editor\\" closed. Still open: handle 7 editor \\"Ledger\\".')
    const keys = await call('desktop_keys', { keys: 'alt+f4', then_read: true })
    expect(keys.text).toContain('\\"Ledger\\" closed. No visible windows are left.')
    expect(keys.text).not.toContain('no window has focus')
    // Nothing is open: a plain answer without a target, an error for a window that was named.
    const read = await call('desktop_window', { action: 'read' })
    expect(read).toMatchObject({ isError: false })
    expect(read.text).toContain('No visible windows are open.')
    expect((await call('desktop_sequence', { steps: [{ action: 'read' }] })).text).toContain('1. No visible windows are open.')
    expect((await call('desktop_window', { action: 'read', title: 'Ledger' })).isError).toBe(true)
    backend.windows = async () => { throw new Error('no window list') }
    expect(await call('desktop_window', { action: 'read' })).toMatchObject({ isError: true })
  }, 30_000)

  it('says it once at the end of a sequence that closed several', async () => {
    const { backend } = fakeDesktop()
    let open = [window(6, 'Editor', true), window(7, 'Ledger', false, 7), window(8, 'Mail', false, 8)]
    backend.windows = async () => open
    backend.window = async (handle) => { open = open.filter(one => one.handle !== handle) }
    await mount(backend)
    const result = await call('desktop_sequence', { steps: [{ action: 'close', handle: 6 }, { action: 'close', handle: 7 }] })
    expect(result.text.split('Still open')).toHaveLength(2)
    expect(result.text).toContain('Foreground now: the desktop or shell. Still open: handle 8 editor \\"Mail\\".')
    expect((await call('desktop_sequence', { steps: [{ action: 'sleep', ms: 50 }] })).text).not.toContain('Still open')
  }, 30_000)
})

describe('what changed behind a dialog', () => {
  const text = (value: string, extra = ''): string => `[1] Text "a.txt - Editor" @(5,5)\n[2] Button "Save" @(9,9)\n[3] Edit = "${value}" @(300,300)${extra}`

  it('shows the first place where a text differs, with a little around it', () => {
    const line = 'The colour of the harbour is a good colour. '
    const told = changedBehind(text(line.repeat(20)), text(line.repeat(20).replaceAll('colour', 'color'), ' (focused)'), ['a.txt - Editor'])
    expect(told).toContain('Edit: "The colour of the harbour')
    expect(told).toContain('is now "The color of the harbour')
    expect(told.length).toBeLessThan(320)
  })

  it('finds a change at the end of a text that is shown cut, and says when it is in the part left out', () => {
    const cut = (end: string): string => `${'a'.repeat(1000)} ... ${end}`
    const told = changedBehind(text(cut(`${'b'.repeat(993)}old end`)), text(cut(`${'b'.repeat(993)}new end`)), [])
    expect(told).toContain('bold end" is now "')
    expect(told).toContain('bnew end"')
    const same = text(cut('b'.repeat(1000)))
    expect(changedBehind(same, same, [])).toBe('What changed there is outside the part that a read shows.')
  })

  it('names changed controls when no text differs, not what only moved or lost the focus', () => {
    const before = '[1] CheckBox "Done" @(5,5) (unchecked)\n[2] Edit "Name" @(5,30) (focused)\n[3] Text "One" @(5,60)'
    const after = '[1] CheckBox "Done" @(5,5) (checked)\n[2] Edit "Name" @(5,90)'
    expect(changedBehind(before, after, []))
      .toBe('Changed there: [1] CheckBox "Done" @(5,5) (checked)\nNo longer there: [3] Text "One" @(5,60)')
    expect(changedBehind(before, `[1] Button "New" @(1,1)\n${before.replace('[1]', '[4]')}`, [])).toContain('may have new numbers')
  })

  it('hides a key and keeps to its limit', () => {
    const key = `xk-${'Zq7Lm2Rt9Wb4'.repeat(3)}`
    const told = changedBehind(text('note'), text(`note ${key}`), [])
    expect(told).toContain('[key hidden]')
    expect(told).not.toContain('Zq7Lm2')
    const rows = Array.from({ length: 60 }, (_, at) => `[${String(at + 1)}] Text "Row number ${String(at)}" @(5,5)`).join('\n')
    expect(changedBehind('', rows, []).length).toBeLessThanOrEqual(601)
  })

  it('is read once and told with the new title, without bringing the window forward', async () => {
    const { backend, actions } = fakeDesktop({ find: '=[4] Button "Replace All" @(300,300)' })
    let title = 'a.txt - Editor', content = 'the colour', dialog = false
    const reads: number[] = []
    const frame = { x: 0, y: 0, width: 800, height: 600, minimized: false, pid: 5, process: 'editor' }
    backend.windows = async () => [
      { ...frame, handle: 6, title, foreground: !dialog }, ...dialog ? [{ ...frame, handle: 5, title: 'Replace', foreground: true }] : [],
    ]
    backend.readText = async (handle) => {
      reads.push(handle)
      return handle === 6 ? text(content) : '[3] Text "0 matches" @(200,300)\n[4] Button "Replace All" @(300,300)'
    }
    backend.open = async () => { title = 'a.txt - Editor ' }
    await mount(backend)
    await call('desktop_open', { target: 'C:/a.txt' })
    dialog = true
    reads.length = 0
    await call('desktop_element', { action: 'click', name: 'Replace All', then_read: true })
    expect(reads).not.toContain(6)
    backend.pointer = async () => { [title, content] = ['*a.txt - Editor', 'the color'] }
    const done = await call('desktop_element', { action: 'click', name: 'Replace All', then_read: true })
    expect(done.text).toContain('Changed there: Edit: \\"the colour\\" is now \\"the color\\"')
    expect(reads.filter(handle => handle === 6)).toHaveLength(1)
    expect(actions.filter(action => action.startsWith('focus 6') || action.startsWith('ocr'))).toEqual([])
  }, 30_000)
})

describe('pictures of a window without controls', () => {
  const captures = (actions: readonly string[]): number => actions.filter(action => action.startsWith('capture')).length

  it('come with the first read of it, and then after each action', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    await backend.window(20, 'focus')
    const read = await call('desktop_window', { action: 'read', handle: 20 })
    expect(read.text).toContain('text recognized on screen')
    expect(read.text).toContain('To act on a point in this image')
    await call('desktop_window', { action: 'read', handle: 20 })
    await call('desktop_window', { action: 'list' })
    expect(captures(actions)).toBe(1)
    // A look at a part of the window goes on following it.
    await call('desktop_screenshot', { x: 1000, y: 0, width: 100, height: 100 })
    await call('desktop_pointer', { x: 1100, y: 100 })
    expect(captures(actions)).toBe(3)
    await call('desktop_screenshot', { x: 0, y: 0, width: 100, height: 100 })
    await call('desktop_pointer', { x: 1100, y: 100 })
    expect(captures(actions)).toBe(4)
  }, 30_000)

  it('come with a read at the end of a sequence, and a failing one does not fail the read', async () => {
    const { backend, actions } = fakeDesktop()
    await mount(backend)
    backend.capture = async () => { throw new Error('no capture') }
    const failed = await call('desktop_window', { action: 'read', handle: 20 })
    expect(failed.isError).toBe(false)
    expect(failed.text).toContain('Start game')
    backend.capture = async (path) => {
      actions.push('capture')
      await writeFile(path, PIXEL)
      return { width: 1, height: 1, scale: 1 }
    }
    const middle = await call('desktop_sequence', { steps: [{ action: 'read', handle: 20 }, { action: 'sleep', ms: 50 }] })
    expect(middle.text).not.toContain('To act on a point in this image')
    const last = await call('desktop_sequence', { steps: [{ action: 'read', handle: 20 }] })
    expect(last.text).toContain('To act on a point in this image')
    expect(captures(actions)).toBe(1)
  }, 30_000)
})
