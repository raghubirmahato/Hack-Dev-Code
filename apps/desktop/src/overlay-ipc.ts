/** IPC registration for the desktop visual overlay and its control bar, with sender and payload validation. */
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'
import { parseOverlayStateInput, type DesktopOverlayStateInput } from './overlay-types.ts'

/** Main-process overlay operations used by IPC handlers; satisfied by the overlay window controller. */
export interface DesktopOverlayControllerPort {
  show(input: DesktopOverlayStateInput): void
  update(patch: DesktopOverlayStateInput): void
  hide(): void
  isControlBarSender(sender: unknown): boolean
  handleControlBarInput(value: unknown): void
}

/** Injectable IPC dependencies for {@link installDesktopOverlayIpc}. */
export interface DesktopOverlayIpcOptions {
  /** Electron IPC registry or a test double. */
  readonly ipcMain: Pick<IpcMain, 'handle' | 'removeHandler' | 'on' | 'removeListener'>
  /** Overlay controller owning state and control events, or a lazy provider created on first IPC use. */
  readonly controller: DesktopOverlayControllerPort | (() => DesktopOverlayControllerPort)
  /**
   * Reject untrusted senders. The product handler asserts the `dsh-app://app` origin and owning main window.
   * @param event - IPC invocation or message event.
   */
  readonly assertOwner: (event: IpcMainInvokeEvent | IpcMainEvent) => void
}

/**
 * Register overlay show, update, hide, and control-bar IPC handlers.
 * @param options - IPC registry, controller, and sender assertion.
 * @returns disposer removing every handler and listener registered here.
 */
export function installDesktopOverlayIpc(options: DesktopOverlayIpcOptions): () => void {
  const { ipcMain, assertOwner } = options
  const source = options.controller
  const controller = typeof source === 'function' ? source : (): DesktopOverlayControllerPort => source
  const onShow = (event: IpcMainInvokeEvent, state: unknown): void => {
    assertOwner(event)
    controller().show(parseOverlayStateInput(state, true))
  }
  const onUpdate = (event: IpcMainInvokeEvent, patch: unknown): void => {
    assertOwner(event)
    controller().update(parseOverlayStateInput(patch, false))
  }
  const onHide = (event: IpcMainInvokeEvent): void => {
    assertOwner(event)
    controller().hide()
  }
  const onControlBar = (event: IpcMainEvent, kind: unknown): void => {
    const overlay = controller()
    if (!overlay.isControlBarSender(event.sender)) return
    if (event.senderFrame === null) return
    try {
      overlay.handleControlBarInput(kind)
    } catch (error) {
      console.warn('desktop overlay: rejected control-bar input', error)
    }
  }
  ipcMain.handle(DESKTOP_IPC.overlayShow, onShow)
  ipcMain.handle(DESKTOP_IPC.overlayUpdate, onUpdate)
  ipcMain.handle(DESKTOP_IPC.overlayHide, onHide)
  ipcMain.on(DESKTOP_IPC.overlayControlBar, onControlBar)
  return () => {
    ipcMain.removeHandler(DESKTOP_IPC.overlayShow)
    ipcMain.removeHandler(DESKTOP_IPC.overlayUpdate)
    ipcMain.removeHandler(DESKTOP_IPC.overlayHide)
    ipcMain.removeListener(DESKTOP_IPC.overlayControlBar, onControlBar)
  }
}
