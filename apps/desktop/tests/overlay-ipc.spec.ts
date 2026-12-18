/** Sender assertions, payload validation, control-bar authorization, and disposal for overlay IPC. */
import { describe, expect, it, vi } from 'vitest'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { installDesktopOverlayIpc } from '../src/overlay-ipc.ts'
import { DESKTOP_IPC } from '../src/ipc.ts'
import { OverlayValidationError } from '../src/overlay-types.ts'

function fixture() {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, payload: unknown) => void>()
  const listeners = new Map<string, (event: IpcMainEvent, payload: unknown) => void>()
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (event: IpcMainInvokeEvent, payload: unknown) => void) => {
      handlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => { handlers.delete(channel) }),
    on: vi.fn((channel: string, listener: (event: IpcMainEvent, payload: unknown) => void) => {
      listeners.set(channel, listener)
    }),
    removeListener: vi.fn((channel: string) => { listeners.delete(channel) }),
  }
  const controller = {
    show: vi.fn(),
    update: vi.fn(),
    hide: vi.fn(),
    isControlBarSender: vi.fn(() => true),
    handleControlBarInput: vi.fn(),
  }
  const assertOwner = vi.fn()
  const dispose = installDesktopOverlayIpc({ ipcMain: ipcMain as never, controller, assertOwner })
  return { handlers, listeners, ipcMain, controller, assertOwner, dispose }
}

const invokeEvent = { sender: { id: 1 } } as never
const controlEvent = { sender: { id: 2 }, senderFrame: {} } as never

describe('Desktop overlay IPC', () => {
  it('registers validated show, update, hide, and control-bar channels and removes them on dispose', () => {
    const b = fixture()
    expect([...b.handlers.keys()].sort()).toEqual([
      DESKTOP_IPC.overlayHide, DESKTOP_IPC.overlayShow, DESKTOP_IPC.overlayUpdate,
    ].sort())
    expect(b.listeners.has(DESKTOP_IPC.overlayControlBar)).toBe(true)

    b.handlers.get(DESKTOP_IPC.overlayShow)?.(invokeEvent, {
      sessionId: 's1', phase: 'listening', highlights: [{ id: 'h1', rect: { x: 1, y: 2, width: 3, height: 4 } }],
    })
    expect(b.assertOwner).toHaveBeenCalledWith(invokeEvent)
    expect(b.controller.show).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1', phase: 'listening', highlights: [{ id: 'h1', rect: { x: 1, y: 2, width: 3, height: 4 } }],
    }))

    b.handlers.get(DESKTOP_IPC.overlayUpdate)?.(invokeEvent, { statusText: 'Updated', ripples: [] })
    expect(b.controller.update).toHaveBeenCalledWith(expect.objectContaining({ statusText: 'Updated', ripples: [] }))

    b.handlers.get(DESKTOP_IPC.overlayHide)?.(invokeEvent, undefined)
    expect(b.controller.hide).toHaveBeenCalledTimes(1)

    b.dispose()
    expect(b.handlers.size).toBe(0)
    expect(b.listeners.size).toBe(0)
    expect(b.ipcMain.removeHandler).toHaveBeenCalledWith(DESKTOP_IPC.overlayShow)
    expect(b.ipcMain.removeListener).toHaveBeenCalledWith(DESKTOP_IPC.overlayControlBar, expect.any(Function))
  })

  it('rejects malformed payloads and sends nothing to the controller', () => {
    const b = fixture()
    expect(() => b.handlers.get(DESKTOP_IPC.overlayShow)?.(invokeEvent, { unknown: true }))
      .toThrow(OverlayValidationError)
    expect(() => b.handlers.get(DESKTOP_IPC.overlayShow)?.(invokeEvent, null)).toThrow(OverlayValidationError)
    expect(() => b.handlers.get(DESKTOP_IPC.overlayUpdate)?.(invokeEvent, { visible: true }))
      .toThrow(OverlayValidationError)
    expect(() => b.handlers.get(DESKTOP_IPC.overlayShow)?.(invokeEvent, {
      highlights: Array.from({ length: 33 }, (_, index) => ({
        id: `h${String(index)}`, rect: { x: 0, y: 0, width: 1, height: 1 },
      })),
    })).toThrow(OverlayValidationError)
    expect(b.controller.show).not.toHaveBeenCalled()
    expect(b.controller.update).not.toHaveBeenCalled()
    expect(b.assertOwner).toHaveBeenCalledTimes(4)
  })

  it('accepts control-bar actions only from the controller bar sender and contains validation rejections', () => {
    const b = fixture()
    const listener = b.listeners.get(DESKTOP_IPC.overlayControlBar)!
    b.controller.isControlBarSender = vi.fn(() => false)
    listener(controlEvent, 'pause')
    expect(b.controller.handleControlBarInput).not.toHaveBeenCalled()

    b.controller.isControlBarSender = vi.fn(() => true)
    listener({ sender: { id: 2 }, senderFrame: null } as never, 'pause')
    expect(b.controller.handleControlBarInput).not.toHaveBeenCalled()

    listener(controlEvent, 'pause')
    expect(b.controller.handleControlBarInput).toHaveBeenCalledWith('pause')

    b.controller.handleControlBarInput = vi.fn(() => { throw new OverlayValidationError('overlay/invalid-control', 'rejected') })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => { listener(controlEvent, 'emergency-stop') }).not.toThrow()
    expect(warn).toHaveBeenCalled()
    expect(b.assertOwner).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('resolves a lazy controller only when a handler runs', () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, payload: unknown) => void>()
    const ipcMain = {
      handle: (channel: string, handler: (event: IpcMainInvokeEvent, payload: unknown) => void) => { handlers.set(channel, handler) },
      removeHandler: () => {},
      on: () => {},
      removeListener: () => {},
    }
    const controller = {
      show: vi.fn(), update: vi.fn(), hide: vi.fn(), isControlBarSender: vi.fn(() => false), handleControlBarInput: vi.fn(),
    }
    const provider = vi.fn(() => controller)
    const dispose = installDesktopOverlayIpc({ ipcMain: ipcMain as never, controller: provider, assertOwner: () => {} })
    expect(provider).not.toHaveBeenCalled()
    handlers.get(DESKTOP_IPC.overlayHide)?.({ sender: {} } as never, undefined)
    expect(provider).toHaveBeenCalledTimes(1)
    expect(controller.hide).toHaveBeenCalledTimes(1)
    dispose()
  })
})
