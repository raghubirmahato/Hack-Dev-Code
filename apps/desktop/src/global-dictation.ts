/** Global push-to-talk dictation into any focused desktop application with clipboard save/restore and a floating status indicator. */
import { spawn } from 'node:child_process'
import { BrowserWindow, clipboard as electronClipboard, globalShortcut, screen } from 'electron'

/**
 * Default desktop-wide dictation shortcut: press once to start, again to finish. Electron global shortcuts need a
 * non-modifier key, so a modifier-only chord such as Ctrl+Win cannot be registered.
 */
export const DEFAULT_GLOBAL_DICTATION_SHORTCUT = 'Ctrl+Shift+Space'

/** Default delay in milliseconds between synthetic paste and clipboard restoration so target apps finish reading. */
export const DEFAULT_CLIPBOARD_RESTORE_DELAY_MS = 150

/** Snapshot of user clipboard content captured before pasting a dictated transcript. */
export interface ClipboardSnapshot {
  readonly text: string
  readonly html: string
  readonly rtf: string
}

/** Injectable clipboard operations enabling deterministic unit tests without mutating the OS clipboard. */
export interface ClipboardAdapter {
  snapshot(): Promise<ClipboardSnapshot> | ClipboardSnapshot
  writeText(text: string): Promise<void> | void
  restore(snapshot: ClipboardSnapshot): Promise<void> | void
}

/** Injectable global shortcut registration backend (Electron `globalShortcut` in production). */
export interface GlobalShortcutAdapter {
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
}

/** Injectable audio capture session used by global dictation. */
export interface DictationCaptureSession {
  start(): Promise<void>
  stop(): Promise<Uint8Array>
  cancel(): Promise<void>
}

/** Visual phase rendered by the floating always-on-top dictation indicator pill. */
export type DictationIndicatorState = 'idle' | 'listening' | 'transcribing' | 'error'

/** Minimal floating indicator interface driven by {@link GlobalDictationController}. */
export interface DictationIndicator {
  update(state: DictationIndicatorState, detail?: string): void
  dispose(): void
}

/** Dependencies injected into {@link GlobalDictationController}. */
export interface GlobalDictationDependencies {
  readonly shortcuts: GlobalShortcutAdapter
  readonly clipboard: ClipboardAdapter
  readonly sendPaste: () => Promise<void> | void
  readonly capture: DictationCaptureSession
  readonly transcribe: (wav: Uint8Array, signal: AbortSignal) => Promise<string>
  readonly indicator: DictationIndicator
  readonly restoreDelayMs?: number
}

/**
 * Normalize user-facing shortcut syntax (e.g. `Ctrl+Shift+Space`) into an Electron globalShortcut accelerator.
 * @param shortcut - user-configured shortcut string.
 * @returns Electron-compatible accelerator string.
 */
export function normalizeGlobalShortcut(shortcut: string): string {
  const parts = shortcut
    .split('+')
    .map(part => part.trim())
    .filter(part => part.length > 0)
  if (parts.length === 0) return 'Control+Super'
  return parts.map((part) => {
    const lower = part.toLowerCase()
    if (lower === 'ctrl' || lower === 'control') return 'Control'
    if (lower === 'win' || lower === 'windows' || lower === 'meta' || lower === 'super') return 'Super'
    if (lower === 'cmd' || lower === 'command') return 'Command'
    if (lower === 'cmdorctrl' || lower === 'commandorcontrol') return 'CommandOrControl'
    if (lower === 'alt' || lower === 'option') return 'Alt'
    if (lower === 'shift') return 'Shift'
    return part.length === 1 ? part.toUpperCase() : part
  }).join('+')
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/**
 * Paste `text` into the currently focused application through the clipboard, always restoring the prior clipboard afterward.
 * @param text - dictated text to paste.
 * @param clipboard - clipboard adapter supporting snapshot/write/restore.
 * @param sendPaste - platform paste keystroke emitter (`Ctrl+V` / `Cmd+V`).
 * @param restoreDelayMs - delay in ms before restoring clipboard so the target app reads the paste.
 */
export async function pasteAndRestoreClipboard(
  text: string,
  clipboard: ClipboardAdapter,
  sendPaste: () => Promise<void> | void,
  restoreDelayMs = DEFAULT_CLIPBOARD_RESTORE_DELAY_MS,
): Promise<void> {
  const trimmed = text.trim()
  if (trimmed.length === 0) return
  const saved = await clipboard.snapshot()
  try {
    await clipboard.writeText(trimmed)
    await sendPaste()
    await sleep(restoreDelayMs)
  } finally {
    await clipboard.restore(saved)
  }
}

/**
 * State machine coordinating global push-to-talk shortcut registration, audio capture, transcription,
 * clipboard paste-and-restore into any focused desktop application, and floating status display.
 */
export class GlobalDictationController {
  private phase: 'idle' | 'listening' | 'transcribing' = 'idle'
  private registeredShortcut: string | undefined
  private registeredAccelerator: string | undefined
  private activeAbort: AbortController | undefined
  private disposed = false

  /** @param deps - injected shortcut, clipboard, paste, capture, transcribe, and indicator seams. */
  constructor(private readonly deps: GlobalDictationDependencies) {}

  /** Current dictation lifecycle state. */
  state(): 'idle' | 'listening' | 'transcribing' {
    return this.phase
  }

  /** Currently registered user-facing shortcut string, if any. */
  shortcut(): string | undefined {
    return this.registeredShortcut
  }

  /**
   * Register a global shortcut for push-to-talk dictation.
   * @param shortcut - human-readable shortcut (default: `Ctrl+Shift+Space`).
   * @returns whether the OS accepted the shortcut registration.
   */
  register(shortcut = DEFAULT_GLOBAL_DICTATION_SHORTCUT): boolean {
    if (this.disposed) return false
    const accelerator = normalizeGlobalShortcut(shortcut)
    if (this.registeredAccelerator === accelerator) return true
    const previousAccelerator = this.registeredAccelerator
    const previousShortcut = this.registeredShortcut
    if (previousAccelerator !== undefined) this.deps.shortcuts.unregister(previousAccelerator)
    const ok = this.deps.shortcuts.register(accelerator, () => { void this.toggle() })
    if (ok) {
      this.registeredAccelerator = accelerator
      this.registeredShortcut = shortcut
      return true
    }
    this.registeredAccelerator = undefined
    this.registeredShortcut = undefined
    if (previousAccelerator !== undefined && previousShortcut !== undefined) {
      if (this.deps.shortcuts.register(previousAccelerator, () => { void this.toggle() })) {
        this.registeredAccelerator = previousAccelerator
        this.registeredShortcut = previousShortcut
      }
    }
    return false
  }

  /**
   * Update the configured global dictation shortcut at runtime.
   * @param shortcut - new shortcut string.
   * @returns whether the new shortcut registered cleanly.
   */
  setShortcut(shortcut: string): boolean {
    return this.register(shortcut)
  }

  /** Begin push-to-talk capture and show the floating `listening` indicator. */
  async press(): Promise<void> {
    if (this.disposed || this.phase !== 'idle') return
    this.phase = 'listening'
    this.deps.indicator.update('listening')
    try {
      await this.deps.capture.start()
    } catch (error) {
      this.phase = 'idle'
      this.deps.indicator.update('error', error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  private isStopped(abort: AbortController): boolean {
    return abort.signal.aborted || this.disposed
  }

  /**
   * Release push-to-talk: stop capture, transcribe, paste into the focused app, restore clipboard, and return to idle.
   * @returns the pasted transcript text, or undefined if nothing was recognized or cancelled.
   */
  async release(): Promise<string | undefined> {
    if (this.disposed || this.phase !== 'listening') return undefined
    this.phase = 'transcribing'
    const abort = new AbortController()
    this.activeAbort = abort
    this.deps.indicator.update('transcribing')
    try {
      const wav = await this.deps.capture.stop()
      if (this.isStopped(abort)) return undefined
      const transcript = (await this.deps.transcribe(wav, abort.signal)).trim()
      if (this.isStopped(abort) || transcript.length === 0) {
        this.deps.indicator.update('idle')
        return undefined
      }
      await pasteAndRestoreClipboard(
        transcript,
        this.deps.clipboard,
        this.deps.sendPaste,
        this.deps.restoreDelayMs ?? DEFAULT_CLIPBOARD_RESTORE_DELAY_MS,
      )
      this.deps.indicator.update('idle')
      return transcript
    } catch (error) {
      if (!abort.signal.aborted) {
        this.deps.indicator.update('error', error instanceof Error ? error.message : String(error))
      }
      throw error
    } finally {
      if (this.activeAbort === abort) this.activeAbort = undefined
      this.phase = 'idle'
    }
  }

  /** Toggle listening on press-only shortcut backends: idle -> press(), listening -> release(). */
  async toggle(): Promise<void> {
    if (this.phase === 'idle') {
      try { await this.press() } catch (_pressError) {
        // Error state has already been displayed on the floating indicator.
      }
      return
    }
    if (this.phase === 'listening') {
      try { await this.release() } catch (_releaseError) {
        // Error state has already been displayed on the floating indicator.
      }
    }
  }

  /** Abort active capture or transcription without touching the user's clipboard. */
  async cancel(): Promise<void> {
    this.activeAbort?.abort(
      /* plain-error: AbortController cancellation reason for global dictation cancel. */ new Error('Global dictation cancelled'),
    )
    this.activeAbort = undefined
    if (this.phase === 'listening') {
      try { await this.deps.capture.cancel() } catch (_cancelError) {
        // Capture cancellation errors must not block returning the indicator to idle.
      }
    }
    this.phase = 'idle'
    this.deps.indicator.update('idle')
  }

  /** Unregister global shortcuts, cancel active work, and dispose the floating indicator window. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.registeredAccelerator !== undefined) {
      this.deps.shortcuts.unregister(this.registeredAccelerator)
      this.registeredAccelerator = undefined
      this.registeredShortcut = undefined
    }
    this.activeAbort?.abort(
      /* plain-error: AbortController cancellation reason for global dictation dispose. */ new Error('Global dictation disposed'),
    )
    this.activeAbort = undefined
    this.phase = 'idle'
    this.deps.indicator.dispose()
  }
}

/** Electron clipboard adapter preserving clipboard text across pastes. */
export function createElectronClipboardAdapter(): ClipboardAdapter {
  return {
    snapshot: async () => ({
      text: await electronClipboard.readText(),
      html: '',
      rtf: '',
    }),
    writeText: async (text) => { await electronClipboard.writeText(text) },
    restore: async (saved) => { await electronClipboard.writeText(saved.text) },
  }
}

/** Electron `globalShortcut` adapter for main-process registration. */
export function createElectronGlobalShortcutAdapter(): GlobalShortcutAdapter {
  return {
    register: (accelerator, callback) => {
      try { return globalShortcut.register(accelerator, callback) } catch (_registerError) {
        // Invalid or platform-reserved accelerators report false instead of crashing startup.
        return false
      }
    },
    unregister: (accelerator) => {
      try { globalShortcut.unregister(accelerator) } catch (_unregisterError) {
        // Unregistering an already removed accelerator is a safe no-op during shutdown.
      }
    },
  }
}

/** Send a synthetic paste shortcut (`Ctrl+V` on Windows/Linux, `Cmd+V` on macOS) into the focused app. */
export function sendPlatformPasteKeystroke(platform: NodeJS.Platform = process.platform): Promise<void> {
  return new Promise((resolve, reject) => {
    let command: string
    let args: string[]
    if (platform === 'win32') {
      command = 'powershell.exe'
      args = ['-NoProfile', '-NonInteractive', '-Command', "$ws = New-Object -ComObject WScript.Shell; $ws.SendKeys('^v')"]
    } else if (platform === 'darwin') {
      command = 'osascript'
      args = ['-e', 'tell application "System Events" to keystroke "v" using command down']
    } else {
      command = 'xdotool'
      args = ['key', '--clearmodifiers', 'ctrl+v']
    }
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0 || code === null) resolve()
      else {
        reject(
          /* plain-error: Electron paste helper child exit error at OS boundary. */ new Error(
            `Paste helper ${command} exited with status ${code}`,
          ),
        )
      }
    })
  })
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Non-focusable always-on-top floating pill showing global dictation status (`Listening` / `Transcribing`). */
export function createFloatingDictationIndicator(): DictationIndicator {
  let win: BrowserWindow | undefined
  let hideTimer: ReturnType<typeof setTimeout> | undefined

  const ensureWindow = (): BrowserWindow => {
    if (win !== undefined && !win.isDestroyed()) return win
    const workArea = screen.getPrimaryDisplay().workArea
    const width = 220
    const height = 44
    const x = Math.round(workArea.x + (workArea.width - width) / 2)
    const y = Math.round(workArea.y + workArea.height - height - 32)
    win = new BrowserWindow({
      width,
      height,
      x,
      y,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      focusable: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    })
    win.setIgnoreMouseEvents(true)
    return win
  }

  return {
    update(state, detail) {
      if (hideTimer !== undefined) { clearTimeout(hideTimer); hideTimer = undefined }
      if (state === 'idle') {
        if (win !== undefined && !win.isDestroyed()) win.hide()
        return
      }
      let label: string
      let dotColor: string
      if (state === 'listening') {
        label = 'Listening...'
        dotColor = '#ef4444'
      } else if (state === 'transcribing') {
        label = 'Transcribing...'
        dotColor = '#3b82f6'
      } else {
        label = detail ? `Dictation error: ${detail}` : 'Dictation failed'
        dotColor = '#f59e0b'
      }
      const html = `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;height:100vh;background:transparent;font:600 13px/1 system-ui,sans-serif;color:#f8fafc"><div style="display:flex;align-items:center;gap:8px;padding:8px 14px;border-radius:999px;background:rgba(15,23,42,0.92);box-shadow:0 6px 20px rgba(0,0,0,0.35)"><span style="width:8px;height:8px;border-radius:50%;background:${dotColor};display:inline-block"></span><span>${escapeHtml(label)}</span></div></body></html>`
      const target = ensureWindow()
      void target.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      target.showInactive()
      if (state === 'error') {
        hideTimer = setTimeout(() => { if (win !== undefined && !win.isDestroyed()) win.hide() }, 2500)
      }
    },
    dispose() {
      if (hideTimer !== undefined) { clearTimeout(hideTimer); hideTimer = undefined }
      if (win !== undefined && !win.isDestroyed()) win.destroy()
      win = undefined
    },
  }
}
