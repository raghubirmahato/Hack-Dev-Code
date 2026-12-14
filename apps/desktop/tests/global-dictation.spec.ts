/**
 * Unit tests for Desktop global push-to-talk dictation (`apps/desktop/src/global-dictation.ts`):
 * - default `Ctrl+Shift+Space` registration and runtime shortcut rebinding
 * - hold-to-talk press/release flow pasting into the focused app via a fake clipboard
 * - exact clipboard save & restore (including when paste fails)
 * - floating indicator state transitions (`listening` -> `transcribing` -> `idle` / `error`)
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  clipboard: { readText: () => '', readHTML: () => '', readRTF: () => '', writeText: () => {}, write: () => {} },
  globalShortcut: { register: () => true, unregister: () => {} },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
}))

import {
  DEFAULT_GLOBAL_DICTATION_SHORTCUT,
  GlobalDictationController,
  normalizeGlobalShortcut,
  pasteAndRestoreClipboard,
  type ClipboardAdapter,
  type ClipboardSnapshot,
  type DictationIndicatorState,
} from '../src/global-dictation.ts'

class FakeClipboard implements ClipboardAdapter {
  text: string
  html: string
  rtf: string
  readonly history: string[] = []

  constructor(initial: Partial<ClipboardSnapshot> = {}) {
    this.text = initial.text ?? ''
    this.html = initial.html ?? ''
    this.rtf = initial.rtf ?? ''
  }

  snapshot(): ClipboardSnapshot {
    return { text: this.text, html: this.html, rtf: this.rtf }
  }

  writeText(text: string): void {
    this.text = text
    this.html = ''
    this.rtf = ''
    this.history.push(`write:${text}`)
  }

  restore(saved: ClipboardSnapshot): void {
    this.text = saved.text
    this.html = saved.html
    this.rtf = saved.rtf
    this.history.push(`restore:${saved.text}`)
  }
}

describe('Desktop global push-to-talk dictation', () => {
  it('normalizes shortcuts and supports shortcut registration and rebinding', () => {
    expect(normalizeGlobalShortcut(DEFAULT_GLOBAL_DICTATION_SHORTCUT)).toBe('Control+Shift+Space')
    expect(normalizeGlobalShortcut('Ctrl+Win+D')).toBe('Control+Super+D')
    expect(normalizeGlobalShortcut('CmdOrCtrl+Shift+Space')).toBe('CommandOrControl+Shift+Space')

    const active = new Map<string, () => void>()
    const indicatorStates: DictationIndicatorState[] = []
    const controller = new GlobalDictationController({
      shortcuts: {
        register: (accel, cb) => {
          if (accel === 'Alt+Invalid') return false
          active.set(accel, cb)
          return true
        },
        unregister: (accel) => { active.delete(accel) },
      },
      clipboard: new FakeClipboard(),
      sendPaste: () => {},
      capture: { start: async () => {}, stop: async () => new Uint8Array([1, 2]), cancel: async () => {} },
      transcribe: async () => 'hello',
      indicator: { update: (state) => { indicatorStates.push(state) }, dispose: () => {} },
      restoreDelayMs: 0,
    })

    expect(controller.register()).toBe(true)
    expect(active.has('Control+Shift+Space')).toBe(true)
    expect(controller.shortcut()).toBe('Ctrl+Shift+Space')

    // Failed rebind restores the previous working shortcut.
    expect(controller.setShortcut('Alt+Invalid')).toBe(false)
    expect(active.has('Control+Shift+Space')).toBe(true)

    // Successful rebind replaces the shortcut cleanly.
    expect(controller.setShortcut('Ctrl+Shift+D')).toBe(true)
    expect(active.has('Control+Shift+Space')).toBe(false)
    expect(active.has('Control+Shift+D')).toBe(true)

    controller.dispose()
    expect(active.size).toBe(0)
  })

  it('pastes transcribed speech into the focused app and restores the prior clipboard even on paste errors', async () => {
    const clipboard = new FakeClipboard({ text: 'prior secret note', html: '<b>prior</b>', rtf: '{\\rtf1 prior}' })
    const pastedIntoFocusedApp: string[] = []
    const indicatorStates: DictationIndicatorState[] = []

    const controller = new GlobalDictationController({
      shortcuts: { register: () => true, unregister: () => {} },
      clipboard,
      sendPaste: () => { pastedIntoFocusedApp.push(clipboard.text) },
      capture: {
        start: async () => {},
        stop: async () => new Uint8Array([0x52, 0x49, 0x46, 0x46]),
        cancel: async () => {},
      },
      transcribe: async () => 'Open Notepad and write hello.',
      indicator: { update: (state) => { indicatorStates.push(state) }, dispose: () => {} },
      restoreDelayMs: 0,
    })

    await controller.press()
    expect(controller.state()).toBe('listening')

    const result = await controller.release()
    expect(result).toBe('Open Notepad and write hello.')
    expect(controller.state()).toBe('idle')
    expect(pastedIntoFocusedApp).toEqual(['Open Notepad and write hello.'])
    expect(indicatorStates).toEqual(['listening', 'transcribing', 'idle'])
    expect(clipboard.snapshot()).toEqual({ text: 'prior secret note', html: '<b>prior</b>', rtf: '{\\rtf1 prior}' })

    // Clipboard is still restored if the paste helper throws.
    await expect(pasteAndRestoreClipboard('transient text', clipboard, () => {
      throw new Error('paste helper failed')
    }, 0)).rejects.toThrow('paste helper failed')
    expect(clipboard.snapshot()).toEqual({ text: 'prior secret note', html: '<b>prior</b>', rtf: '{\\rtf1 prior}' })

    // Cancel returns to idle without touching the clipboard.
    await controller.press()
    await controller.cancel()
    expect(controller.state()).toBe('idle')
    expect(clipboard.text).toBe('prior secret note')
  })
})
