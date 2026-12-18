/** Main-process controller for the click-through visual overlay canvas, floating control bar, and double-Escape guard. */
import { BrowserWindow, globalShortcut, screen, type Display } from 'electron'
import { buildControlBarDocument, buildOverlayDocument, controlBarRenderExpression, overlayRenderExpression } from './overlay-documents.ts'
import {
  applyOverlayInput,
  createOverlayState,
  parseOverlayBarControl,
  type DesktopOverlayControlEvent,
  type DesktopOverlayControlKind,
  type DesktopOverlayControlSource,
  type DesktopOverlayState,
  type DesktopOverlayStateInput,
} from './overlay-types.ts'

/** Default interval in milliseconds within which two Escape presses trigger emergency stop. */
export const OVERLAY_DOUBLE_ESCAPE_MS = 600

/** Width in DIP pixels of the floating live-control bar window. */
export const CONTROL_BAR_WIDTH = 520

/** Height in DIP pixels of the floating live-control bar window. */
export const CONTROL_BAR_HEIGHT = 56

/** Rectangular bounds in Electron DIP virtual-screen coordinates. */
export interface OverlayBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Injectable dependencies of {@link CuaOverlayController}. */
export interface CuaOverlayControllerOptions {
  /** Absolute path of the sandboxed control-bar preload script. */
  readonly controlPreload: string
  /** Main application window used for window-level Escape fallback when the global shortcut is unavailable. */
  readonly fallbackWindow?: () => BrowserWindow | undefined
  /** Clock used for control timestamps and double-Escape timing; defaults to `Date.now`. */
  readonly now?: () => number
  /** Maximum gap in milliseconds between two Escape presses; defaults to {@link OVERLAY_DOUBLE_ESCAPE_MS}. */
  readonly escapeWindowMs?: number
}

/** Detects two Escape presses within one short window without relying on timers. */
export class DoubleEscapeDetector {
  private lastPressAt: number | undefined

  /**
   * @param windowMs - maximum milliseconds between the first and second press.
   * @param now - injectable clock.
   */
  constructor(private readonly windowMs: number = OVERLAY_DOUBLE_ESCAPE_MS, private readonly now: () => number = () => Date.now()) {}

  /**
   * Record one Escape press.
   * @param at - press time in milliseconds; defaults to the injected clock.
   * @returns true when this press completes a double Escape within the window.
   */
  press(at: number = this.now()): boolean {
    const previous = this.lastPressAt
    if (previous !== undefined && at >= previous && at - previous <= this.windowMs) {
      this.lastPressAt = undefined
      return true
    }
    this.lastPressAt = at
    return false
  }

  /** Forget any unmatched first press. */
  reset(): void {
    this.lastPressAt = undefined
  }
}

/**
 * Compute the bounding rectangle spanning every display.
 * @param displays - display bounds in DIP coordinates.
 * @param fallback - bounds used when no usable display is reported.
 * @returns union bounds covering all displays, or the fallback.
 */
export function computeOverlayBounds(displays: readonly OverlayBounds[], fallback: OverlayBounds): OverlayBounds {
  const usable = displays.filter(bounds => bounds.width > 0 && bounds.height > 0)
  if (usable.length === 0) return fallback
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const bounds of usable) {
    minX = Math.min(minX, bounds.x)
    minY = Math.min(minY, bounds.y)
    maxX = Math.max(maxX, bounds.x + bounds.width)
    maxY = Math.max(maxY, bounds.y + bounds.height)
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) }
}

/**
 * Owns the transparent annotation canvas, the clickable live-control bar, display-change repositioning, and the
 * active-only double-Escape emergency stop guard.
 */
export class CuaOverlayController {
  private state: DesktopOverlayState = createOverlayState()
  private canvasWindow: BrowserWindow | undefined
  private barWindow: BrowserWindow | undefined
  private canvasLoaded = false
  private barLoaded = false
  private readonly listeners = new Set<(event: DesktopOverlayControlEvent) => void>()
  private readonly escapeDetector: DoubleEscapeDetector
  private escapeMode: 'none' | 'global' | 'window' = 'none'
  private fallbackWindow: BrowserWindow | undefined
  private fallbackHandler: ((event: Electron.Event, input: Electron.Input) => void) | undefined
  private disposed = false
  private readonly now: () => number
  private readonly onDisplayChange = (): void => { this.reposition() }
  private readonly onGlobalEscape = (): void => { this.handleEscapePress() }

  /** @param options - preload path, fallback window provider, and injectable timing. */
  constructor(private readonly options: CuaOverlayControllerOptions) {
    this.now = options.now ?? (() => Date.now())
    this.escapeDetector = new DoubleEscapeDetector(options.escapeWindowMs ?? OVERLAY_DOUBLE_ESCAPE_MS, this.now)
    screen.on('display-added', this.onDisplayChange)
    screen.on('display-removed', this.onDisplayChange)
    screen.on('display-metrics-changed', this.onDisplayChange)
  }

  /**
   * Show the overlay with a validated state patch and bring the control bar up without stealing focus.
   * @param input - validated overlay state input.
   */
  show(input: DesktopOverlayStateInput): void {
    if (this.disposed) return
    this.state = applyOverlayInput(this.state, input, true)
    const canvas = this.ensureCanvasWindow()
    const bar = this.ensureBarWindow()
    this.positionWindows()
    this.pushCanvasState()
    this.pushBarState()
    if (!canvas.isVisible()) canvas.showInactive()
    if (!bar.isVisible()) bar.showInactive()
    this.activateEscapeGuard()
  }

  /**
   * Merge a validated state patch; hidden overlays remember the patch for the next show.
   * @param patch - validated overlay update without a visibility field.
   */
  update(patch: DesktopOverlayStateInput): void {
    if (this.disposed) return
    this.state = applyOverlayInput(this.state, patch)
    if (!this.state.visible) return
    this.ensureCanvasWindow()
    this.ensureBarWindow()
    this.pushCanvasState()
    this.pushBarState()
    this.activateEscapeGuard()
  }

  /** Hide both overlay windows and release the active Escape guard. */
  hide(): void {
    this.state = { ...this.state, visible: false }
    this.releaseEscapeGuard()
    this.hideWindows()
  }

  /**
   * Apply one control action, update observable state, and notify listeners.
   * Stop and emergency stop also clear annotations and hide the overlay immediately.
   * @param kind - control action.
   * @param source - where the action originated.
   */
  dispatchControl(kind: DesktopOverlayControlKind, source: DesktopOverlayControlSource): void {
    if (this.disposed) return
    const previous = this.state
    let paused = previous.paused
    let takeover = previous.takeover
    let stopped = previous.stopped
    switch (kind) {
      case 'pause':
        paused = true
        break
      case 'resume':
        paused = false
        takeover = false
        stopped = false
        break
      case 'takeover':
        paused = true
        takeover = true
        stopped = false
        break
      case 'stop':
      case 'emergency-stop':
        paused = true
        takeover = false
        stopped = true
        break
    }
    if (stopped) {
      this.state = {
        ...previous, visible: false, paused, takeover, stopped, statusText: 'Stopped',
        highlights: [], ripples: [], pills: [], pointers: [], callouts: [], guides: [],
      }
      this.releaseEscapeGuard()
      this.hideWindows()
    } else {
      this.state = { ...previous, paused, takeover, stopped }
      if (this.state.visible) {
        this.pushCanvasState()
        this.pushBarState()
      }
    }
    const event: DesktopOverlayControlEvent = {
      kind,
      source,
      at: this.now(),
      paused,
      takeover,
      stopped,
      ...(this.state.sessionId === undefined ? {} : { sessionId: this.state.sessionId }),
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch (error) {
        console.warn('desktop overlay: control listener failed', error)
      }
    }
  }

  /**
   * Validate and dispatch one control-bar button message.
   * @param value - untrusted control-bar payload.
   */
  handleControlBarInput(value: unknown): void {
    const kind = parseOverlayBarControl(value)
    this.dispatchControl(kind, 'control-bar')
  }

  /**
   * @param sender - IPC sender web contents.
   * @returns whether the sender is this controller's control-bar window.
   */
  isControlBarSender(sender: unknown): boolean {
    const bar = this.barWindow
    return bar !== undefined && !bar.isDestroyed() && bar.webContents === sender
  }

  /**
   * Follow control events emitted by the bar and the double-Escape guard.
   * @param listener - receives each typed control event.
   * @returns unsubscribe.
   */
  onControl(listener: (event: DesktopOverlayControlEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * @returns the current normalized overlay state.
   */
  getState(): DesktopOverlayState {
    return this.state
  }

  /** Destroy both windows, release the shortcut, and detach display listeners. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.releaseEscapeGuard()
    screen.removeListener('display-added', this.onDisplayChange)
    screen.removeListener('display-removed', this.onDisplayChange)
    screen.removeListener('display-metrics-changed', this.onDisplayChange)
    this.destroyWindows()
    this.listeners.clear()
  }

  private displayBounds(): readonly OverlayBounds[] {
    const displays = this.queryDisplays()
    if (displays !== undefined && displays.length > 0) return displays.map(display => display.bounds)
    const primary = this.queryPrimaryDisplay()
    return primary === undefined ? [{ x: 0, y: 0, width: 1280, height: 720 }] : [primary.bounds]
  }

  private queryDisplays(): Display[] | undefined {
    try {
      return screen.getAllDisplays()
    } catch (_displayError) {
      // Display enumeration can fail during shutdown; the caller falls back to the primary display.
      return undefined
    }
  }

  private queryPrimaryDisplay(): Display | undefined {
    try {
      return screen.getPrimaryDisplay()
    } catch (_primaryDisplayError) {
      // Without any display query, the caller covers the conventional primary desktop.
      return undefined
    }
  }

  private overlayBounds(): OverlayBounds {
    return computeOverlayBounds(this.displayBounds(), { x: 0, y: 0, width: 1280, height: 720 })
  }

  private controlBarBounds(): OverlayBounds {
    const area: OverlayBounds = this.queryPrimaryDisplay()?.workArea ?? { x: 0, y: 0, width: 1280, height: 720 }
    const width = Math.min(CONTROL_BAR_WIDTH, Math.max(320, area.width - 24))
    const x = Math.round(area.x + (area.width - width) / 2)
    const y = Math.round(area.y + area.height - CONTROL_BAR_HEIGHT - 16)
    return { x, y, width, height: CONTROL_BAR_HEIGHT }
  }

  private ensureCanvasWindow(): BrowserWindow {
    const existing = this.canvasWindow
    if (existing !== undefined && !existing.isDestroyed()) return existing
    const bounds = this.overlayBounds()
    const window = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        devTools: false,
        spellcheck: false,
      },
    })
    this.canvasWindow = window
    this.canvasLoaded = false
    window.setAlwaysOnTop(true, 'screen-saver')
    this.makeCanvasClickThrough(window)
    window.on('closed', () => {
      if (this.canvasWindow === window) {
        this.canvasWindow = undefined
        this.canvasLoaded = false
      }
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('did-finish-load', () => {
      if (this.canvasWindow !== window) return
      this.canvasLoaded = true
      this.pushCanvasState()
    })
    void Promise.resolve(window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildOverlayDocument(this.state, bounds))}`))
      .catch((error: unknown) => { console.warn('desktop overlay: canvas failed to load', error) })
    return window
  }

  private makeCanvasClickThrough(window: BrowserWindow): void {
    try {
      window.setIgnoreMouseEvents(true, { forward: true })
    } catch (_forwardError) {
      // Platforms without forwarded mouse moves still accept plain click-through.
      window.setIgnoreMouseEvents(true)
    }
  }

  private ensureBarWindow(): BrowserWindow {
    const existing = this.barWindow
    if (existing !== undefined && !existing.isDestroyed()) return existing
    const bounds = this.controlBarBounds()
    const window = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      webPreferences: {
        preload: this.options.controlPreload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        devTools: false,
        spellcheck: false,
      },
    })
    this.barWindow = window
    this.barLoaded = false
    window.setAlwaysOnTop(true, 'screen-saver')
    window.on('closed', () => {
      if (this.barWindow === window) {
        this.barWindow = undefined
        this.barLoaded = false
      }
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('did-finish-load', () => {
      if (this.barWindow !== window) return
      this.barLoaded = true
      this.pushBarState()
    })
    void Promise.resolve(window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildControlBarDocument(this.state))}`))
      .catch((error: unknown) => { console.warn('desktop overlay: control bar failed to load', error) })
    return window
  }

  private positionWindows(): void {
    const canvas = this.canvasWindow
    if (canvas !== undefined && !canvas.isDestroyed()) canvas.setBounds(this.overlayBounds())
    const bar = this.barWindow
    if (bar !== undefined && !bar.isDestroyed()) bar.setBounds(this.controlBarBounds())
  }

  private reposition(): void {
    if (this.disposed || !this.state.visible) return
    this.positionWindows()
    this.pushCanvasState()
    this.pushBarState()
  }

  private pushCanvasState(): void {
    const window = this.canvasWindow
    if (window === undefined || window.isDestroyed() || !this.canvasLoaded) return
    const bounds = this.overlayBounds()
    const expression = overlayRenderExpression(this.state, bounds)
    void Promise.resolve(window.webContents.executeJavaScript(expression))
      .catch((error: unknown) => { console.warn('desktop overlay: canvas update failed', error) })
  }

  private pushBarState(): void {
    const window = this.barWindow
    if (window === undefined || window.isDestroyed() || !this.barLoaded) return
    const expression = controlBarRenderExpression(this.state)
    void Promise.resolve(window.webContents.executeJavaScript(expression))
      .catch((error: unknown) => { console.warn('desktop overlay: control bar update failed', error) })
  }

  private hideWindows(): void {
    const canvas = this.canvasWindow
    if (canvas !== undefined && !canvas.isDestroyed() && canvas.isVisible()) canvas.hide()
    const bar = this.barWindow
    if (bar !== undefined && !bar.isDestroyed() && bar.isVisible()) bar.hide()
  }

  private destroyWindows(): void {
    const canvas = this.canvasWindow
    this.canvasWindow = undefined
    this.canvasLoaded = false
    if (canvas !== undefined && !canvas.isDestroyed()) canvas.destroy()
    const bar = this.barWindow
    this.barWindow = undefined
    this.barLoaded = false
    if (bar !== undefined && !bar.isDestroyed()) bar.destroy()
  }

  private activateEscapeGuard(): void {
    if (this.escapeMode !== 'none' || this.disposed) return
    let registered = false
    try {
      registered = globalShortcut.register('Escape', this.onGlobalEscape)
    } catch (error) {
      console.warn('desktop overlay: Escape shortcut registration failed', error)
      registered = false
    }
    if (registered) {
      this.escapeMode = 'global'
      return
    }
    this.attachFallbackWindow()
  }

  private attachFallbackWindow(): void {
    const target = this.options.fallbackWindow?.()
    if (target === undefined || target.isDestroyed()) return
    const handler = (_event: Electron.Event, input: Electron.Input): void => {
      if (input.type !== 'keyDown' || input.key !== 'Escape' || input.isAutoRepeat) return
      this.handleEscapePress()
    }
    target.webContents.on('before-input-event', handler)
    this.fallbackWindow = target
    this.fallbackHandler = handler
    this.escapeMode = 'window'
  }

  private handleEscapePress(): void {
    if (!this.state.visible) return
    if (!this.escapeDetector.press(this.now())) return
    this.dispatchControl('emergency-stop', 'double-escape')
  }

  private releaseEscapeGuard(): void {
    if (this.escapeMode === 'global') {
      try {
        globalShortcut.unregister('Escape')
      } catch (error) {
        console.warn('desktop overlay: Escape shortcut release failed', error)
      }
    }
    if (this.escapeMode === 'window' && this.fallbackWindow !== undefined && this.fallbackHandler !== undefined) {
      if (!this.fallbackWindow.isDestroyed()) {
        this.fallbackWindow.webContents.removeListener('before-input-event', this.fallbackHandler)
      }
    }
    this.escapeMode = 'none'
    this.fallbackWindow = undefined
    this.fallbackHandler = undefined
    this.escapeDetector.reset()
  }
}
