/** Lifecycle, click-through, Escape guard, control feedback, and cleanup of the native Desktop overlay windows. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void

  class Emitter {
    private readonly listeners = new Map<string, Set<Handler>>()

    on(event: string, handler: Handler): void {
      let set = this.listeners.get(event)
      if (set === undefined) {
        set = new Set<Handler>()
        this.listeners.set(event, set)
      }
      set.add(handler)
    }

    removeListener(event: string, handler: Handler): void {
      this.listeners.get(event)?.delete(handler)
    }

    emit(event: string, ...args: unknown[]): void {
      for (const handler of [...(this.listeners.get(event) ?? [])]) handler(...args)
    }

    count(event: string): number {
      return this.listeners.get(event)?.size ?? 0
    }

    clear(): void {
      this.listeners.clear()
    }
  }

  class FakeWebContents extends Emitter {
    readonly setWindowOpenHandler = vi.fn()
    readonly executeJavaScript = vi.fn(async (_source: string): Promise<unknown> => undefined)
  }

  class FakeWindow extends Emitter {
    static created: FakeWindow[] = []
    static throwOnForward = false
    readonly options: Record<string, unknown>
    readonly webContents = new FakeWebContents()
    readonly setAlwaysOnTop = vi.fn()
    readonly setIgnoreMouseEvents = vi.fn((...args: unknown[]) => {
      if (FakeWindow.throwOnForward && args.length > 1) throw new Error('forward unsupported')
    })
    readonly showInactive = vi.fn(() => { this.visible = true })
    readonly hide = vi.fn(() => { this.visible = false })
    readonly focus = vi.fn()
    readonly loadURL = vi.fn(async (_url: string): Promise<void> => undefined)
    readonly setBounds = vi.fn((bounds: { x: number; y: number; width: number; height: number }) => {
      this.bounds = bounds
    })
    readonly destroy = vi.fn(() => {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    })
    destroyed = false
    visible = false
    bounds = { x: 0, y: 0, width: 0, height: 0 }

    constructor(options: Record<string, unknown>) {
      super()
      this.options = options
      FakeWindow.created.push(this)
    }

    isDestroyed(): boolean {
      return this.destroyed
    }

    isVisible(): boolean {
      return this.visible
    }
  }

  const displays: {
    list: { bounds: { x: number; y: number; width: number; height: number } }[]
    workArea: { x: number; y: number; width: number; height: number }
  } = {
    list: [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  }
  const screenEmitter = new Emitter()
  const screen = {
    displays,
    on: (event: string, handler: Handler): void => { screenEmitter.on(event, handler) },
    removeListener: (event: string, handler: Handler): void => { screenEmitter.removeListener(event, handler) },
    emit: (event: string): void => { screenEmitter.emit(event) },
    listenerCount: (event: string): number => screenEmitter.count(event),
    getAllDisplays: () => displays.list,
    getPrimaryDisplay: () => ({
      bounds: displays.list[0]?.bounds ?? { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: displays.workArea,
    }),
  }
  const registered = new Map<string, () => void>()
  const shortcuts = {
    registered,
    failRegister: false,
    register: vi.fn((accelerator: string, callback: () => void) => {
      if (shortcuts.failRegister) return false
      registered.set(accelerator, callback)
      return true
    }),
    unregister: vi.fn((accelerator: string) => { registered.delete(accelerator) }),
  }
  const reset = (): void => {
    FakeWindow.created.length = 0
    FakeWindow.throwOnForward = false
    displays.list = [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }]
    displays.workArea = { x: 0, y: 0, width: 1920, height: 1040 }
    screenEmitter.clear()
    registered.clear()
    shortcuts.failRegister = false
    shortcuts.register.mockClear()
    shortcuts.unregister.mockClear()
  }
  return { FakeWindow, screen, shortcuts, reset }
})

vi.mock('electron', () => ({
  BrowserWindow: mocks.FakeWindow,
  screen: mocks.screen,
  globalShortcut: mocks.shortcuts,
}))

import {
  computeOverlayBounds,
  CuaOverlayController,
  DoubleEscapeDetector,
  OVERLAY_DOUBLE_ESCAPE_MS,
} from '../src/cua-overlay-window.ts'
import type { DesktopOverlayControlEvent } from '../src/overlay-types.ts'

function controllerWith(now: () => number = () => 1000, fallbackWindow?: () => InstanceType<typeof mocks.FakeWindow>):
InstanceType<typeof CuaOverlayController> {
  return new CuaOverlayController({
    controlPreload: 'C:/app/lib/preload-overlay-control.cjs',
    now,
    ...(fallbackWindow === undefined ? {} : { fallbackWindow: fallbackWindow as never }),
  })
}

beforeEach(() => { mocks.reset() })
afterEach(() => { vi.restoreAllMocks() })

describe('Desktop overlay controller', () => {
  it('unions display rectangles and detects double Escape within the window only', () => {
    expect(computeOverlayBounds([
      { x: -1920, y: 0, width: 1920, height: 1080 },
      { x: 0, y: 0, width: 2560, height: 1440 },
    ], { x: 0, y: 0, width: 1, height: 1 })).toEqual({ x: -1920, y: 0, width: 4480, height: 1440 })
    expect(computeOverlayBounds([], { x: 0, y: 0, width: 640, height: 480 })).toEqual({ x: 0, y: 0, width: 640, height: 480 })

    const detector = new DoubleEscapeDetector(OVERLAY_DOUBLE_ESCAPE_MS, () => 0)
    expect(detector.press(1000)).toBe(false)
    expect(detector.press(1600)).toBe(true)
    expect(detector.press(1700)).toBe(false)
    expect(detector.press(2301)).toBe(false)
    detector.reset()
    expect(detector.press(2400)).toBe(false)
    expect(detector.press(2401)).toBe(true)
  })

  it('shows a transparent click-through canvas and separate control bar without stealing focus', async () => {
    const controller = controllerWith()
    controller.show({
      sessionId: 's1',
      phase: 'listening',
      statusText: 'Ready',
      highlights: [{ id: 'h1', rect: { x: 10, y: 20, width: 100, height: 40 }, label: 'Target' }],
    })
    expect(mocks.FakeWindow.created).toHaveLength(2)
    const canvas = mocks.FakeWindow.created[0]!
    const bar = mocks.FakeWindow.created[1]!
    expect(canvas.options).toMatchObject({
      x: 0, y: 0, width: 1920, height: 1080, show: false, frame: false, transparent: true,
      focusable: false, skipTaskbar: true, alwaysOnTop: true, resizable: false, movable: false,
    })
    const canvasPreferences = canvas.options.webPreferences as Record<string, unknown>
    expect(canvasPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true })
    expect(canvasPreferences.preload).toBeUndefined()
    const barPreferences = bar.options.webPreferences as Record<string, unknown>
    expect(barPreferences).toMatchObject({
      preload: 'C:/app/lib/preload-overlay-control.cjs', contextIsolation: true, nodeIntegration: false, sandbox: true,
    })
    expect(canvas.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    expect(bar.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    expect(canvas.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true })
    expect(bar.setIgnoreMouseEvents).not.toHaveBeenCalled()
    expect(canvas.showInactive).toHaveBeenCalledTimes(1)
    expect(bar.showInactive).toHaveBeenCalledTimes(1)
    expect(canvas.focus).not.toHaveBeenCalled()
    expect(bar.focus).not.toHaveBeenCalled()
    expect(controller.getState().visible).toBe(true)
    expect(controller.getState().highlights).toHaveLength(1)

    const canvasUrl = canvas.loadURL.mock.calls[0]?.[0] ?? ''
    const canvasHtml = decodeURIComponent(canvasUrl.slice(canvasUrl.indexOf(',') + 1))
    expect(canvasHtml).toContain('"sessionId":"s1"')
    expect(canvasHtml).toContain('window.__dshOverlay.render')
    expect(canvasHtml).toContain("default-src 'none'")
    const barUrl = bar.loadURL.mock.calls[0]?.[0] ?? ''
    const barHtml = decodeURIComponent(barUrl.slice(barUrl.indexOf(',') + 1))
    expect(barHtml).toContain('window.__dshOverlayBar')
    expect(barHtml).toContain('window.dshOverlayControl')

    expect(mocks.shortcuts.register).toHaveBeenCalledWith('Escape', expect.any(Function))
    expect(mocks.screen.listenerCount('display-added')).toBe(1)
    expect(mocks.screen.listenerCount('display-removed')).toBe(1)
    expect(mocks.screen.listenerCount('display-metrics-changed')).toBe(1)
    controller.dispose()
  })

  it('pushes updates once windows finish loading, remembers patches while hidden, and releases Escape on hide', () => {
    const controller = controllerWith()
    controller.show({ sessionId: 's1', phase: 'listening' })
    const canvas = mocks.FakeWindow.created[0]!
    const bar = mocks.FakeWindow.created[1]!
    canvas.webContents.emit('did-finish-load')
    bar.webContents.emit('did-finish-load')
    canvas.webContents.executeJavaScript.mockClear()
    bar.webContents.executeJavaScript.mockClear()

    controller.update({ statusText: 'Clicking', highlights: [{ id: 'h1', rect: { x: 1, y: 2, width: 3, height: 4 } }] })
    expect(canvas.webContents.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(bar.webContents.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(String(canvas.webContents.executeJavaScript.mock.calls[0]?.[0])).toContain('"statusText":"Clicking"')

    controller.hide()
    expect(controller.getState().visible).toBe(false)
    expect(canvas.hide).toHaveBeenCalled()
    expect(bar.hide).toHaveBeenCalled()
    expect(mocks.shortcuts.unregister).toHaveBeenCalledWith('Escape')
    expect(mocks.shortcuts.registered.size).toBe(0)

    canvas.webContents.executeJavaScript.mockClear()
    controller.update({ statusText: 'Remembered' })
    expect(controller.getState().statusText).toBe('Remembered')
    expect(controller.getState().visible).toBe(false)
    expect(canvas.webContents.executeJavaScript).not.toHaveBeenCalled()

    controller.show({})
    expect(mocks.FakeWindow.created).toHaveLength(2)
    expect(canvas.showInactive).toHaveBeenCalledTimes(2)
    expect(mocks.shortcuts.registered.has('Escape')).toBe(true)
    expect(canvas.webContents.executeJavaScript).toHaveBeenCalled()
    controller.dispose()
  })

  it('accepts only control-bar messages from its own bar window and clears annotations on stop', () => {
    const controller = controllerWith()
    const events: DesktopOverlayControlEvent[] = []
    controller.onControl((event) => { events.push(event) })
    controller.onControl(() => { throw new Error('broken listener') })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    controller.show({
      sessionId: 's1',
      highlights: [{ id: 'h1', rect: { x: 0, y: 0, width: 5, height: 5 } }],
      ripples: [{ id: 'r1', x: 1, y: 2 }],
    })
    const canvas = mocks.FakeWindow.created[0]!
    const bar = mocks.FakeWindow.created[1]!
    expect(controller.isControlBarSender(bar.webContents)).toBe(true)
    expect(controller.isControlBarSender(canvas.webContents)).toBe(false)
    expect(controller.isControlBarSender({})).toBe(false)

    controller.handleControlBarInput('pause')
    expect(controller.getState()).toMatchObject({ paused: true, takeover: false, stopped: false, visible: true })
    expect(events.at(-1)).toMatchObject({ kind: 'pause', source: 'control-bar', paused: true, sessionId: 's1' })

    controller.dispatchControl('takeover', 'control-bar')
    expect(controller.getState()).toMatchObject({ paused: true, takeover: true, stopped: false })
    expect(events.at(-1)).toMatchObject({ kind: 'takeover', takeover: true })

    controller.dispatchControl('resume', 'control-bar')
    expect(controller.getState()).toMatchObject({ paused: false, takeover: false, stopped: false })

    controller.handleControlBarInput('stop')
    expect(controller.getState()).toMatchObject({
      visible: false, paused: true, takeover: false, stopped: true, statusText: 'Stopped',
      highlights: [], ripples: [], pills: [], pointers: [], callouts: [], guides: [],
    })
    expect(events.at(-1)).toMatchObject({ kind: 'stop', stopped: true })
    expect(bar.hide).toHaveBeenCalled()

    expect(() => { controller.handleControlBarInput('emergency-stop') }).toThrow('overlay: rejected unknown control-bar action')
    expect(controller.getState().stopped).toBe(true)
    expect(warn).toHaveBeenCalled()
    controller.dispose()
    controller.dispatchControl('pause', 'control-bar')
    expect(events).toHaveLength(4)
  })

  it('triggers emergency stop on global double Escape within the timing window', () => {
    let now = 1000
    const controller = controllerWith(() => now)
    const events: DesktopOverlayControlEvent[] = []
    controller.onControl((event) => { events.push(event) })
    controller.show({ sessionId: 's1' })
    const press = mocks.shortcuts.registered.get('Escape')
    expect(press).toBeDefined()
    press?.()
    now = 1601
    press?.()
    expect(events).toHaveLength(0)
    expect(controller.getState().visible).toBe(true)
    press?.()
    now = 2201
    press?.()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'emergency-stop', source: 'double-escape', stopped: true, sessionId: 's1' })
    expect(controller.getState().visible).toBe(false)
    // After the stop the guard is released; a later press has no effect.
    press?.()
    press?.()
    expect(events).toHaveLength(1)
    controller.dispose()
  })

  it('falls back to main-window Escape events when the global shortcut is unavailable', () => {
    mocks.shortcuts.failRegister = true
    let now = 500
    const fallback = new mocks.FakeWindow({})
    const controller = controllerWith(() => now, () => fallback)
    const events: DesktopOverlayControlEvent[] = []
    controller.onControl((event) => { events.push(event) })
    controller.show({ sessionId: 's1' })
    expect(mocks.shortcuts.failRegister).toBe(true)
    expect(fallback.webContents.count('before-input-event')).toBe(1)

    fallback.webContents.emit('before-input-event', {}, { type: 'keyDown', key: 'a', isAutoRepeat: false })
    fallback.webContents.emit('before-input-event', {}, { type: 'keyDown', key: 'Escape', isAutoRepeat: true })
    fallback.webContents.emit('before-input-event', {}, { type: 'keyDown', key: 'Escape', isAutoRepeat: true })
    expect(events).toHaveLength(0)

    fallback.webContents.emit('before-input-event', {}, { type: 'keyDown', key: 'Escape', isAutoRepeat: false })
    now = 900
    fallback.webContents.emit('before-input-event', {}, { type: 'keyUp', key: 'Escape', isAutoRepeat: false })
    fallback.webContents.emit('before-input-event', {}, { type: 'keyDown', key: 'Escape', isAutoRepeat: false })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'emergency-stop', source: 'double-escape', stopped: true })
    expect(fallback.webContents.count('before-input-event')).toBe(0)
    controller.dispose()
  })

  it('repositions both windows on display changes and falls back to plain click-through', () => {
    mocks.FakeWindow.throwOnForward = true
    const controller = controllerWith()
    controller.show({ sessionId: 's1' })
    const canvas = mocks.FakeWindow.created[0]!
    const bar = mocks.FakeWindow.created[1]!
    expect(canvas.setIgnoreMouseEvents.mock.calls).toEqual([[true, { forward: true }], [true]])

    canvas.setBounds.mockClear()
    bar.setBounds.mockClear()
    mocks.screen.displays.list = [
      { bounds: { x: -1280, y: 0, width: 1280, height: 1024 } },
      { bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    ]
    mocks.screen.displays.workArea = { x: 0, y: 0, width: 1920, height: 1040 }
    mocks.screen.emit('display-added')
    expect(canvas.setBounds).toHaveBeenCalledWith({ x: -1280, y: 0, width: 3200, height: 1080 })
    expect(bar.setBounds).toHaveBeenCalledWith({ x: 700, y: 968, width: 520, height: 56 })

    mocks.screen.emit('display-metrics-changed')
    expect(canvas.setBounds).toHaveBeenCalledTimes(2)

    controller.hide()
    canvas.setBounds.mockClear()
    mocks.screen.emit('display-removed')
    expect(canvas.setBounds).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('destroys windows, detaches display listeners, and ignores calls after disposal', () => {
    const controller = controllerWith()
    controller.show({ sessionId: 's1' })
    const canvas = mocks.FakeWindow.created[0]!
    const bar = mocks.FakeWindow.created[1]!
    controller.dispose()
    controller.dispose()
    expect(canvas.destroy).toHaveBeenCalledTimes(1)
    expect(bar.destroy).toHaveBeenCalledTimes(1)
    expect(mocks.screen.listenerCount('display-added')).toBe(0)
    expect(mocks.screen.listenerCount('display-removed')).toBe(0)
    expect(mocks.screen.listenerCount('display-metrics-changed')).toBe(0)
    expect(mocks.shortcuts.unregister).toHaveBeenCalledWith('Escape')

    controller.show({ sessionId: 's2' })
    controller.update({ statusText: 'Ignored' })
    controller.dispatchControl('pause', 'control-bar')
    expect(mocks.FakeWindow.created).toHaveLength(2)
    expect(controller.getState().statusText).not.toBe('Ignored')
    expect(controller.getState().paused).toBe(false)
  })
})
