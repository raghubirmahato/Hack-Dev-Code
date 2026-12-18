/** Sandboxed preload for the floating live-control bar: forwards only its bounded control actions to main. */
import { contextBridge, ipcRenderer } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'
import type { DesktopOverlayBarControlKind } from './overlay-types.ts'

const BAR_KINDS: readonly string[] = ['pause', 'resume', 'takeover', 'stop']

function isBarKind(value: unknown): value is DesktopOverlayBarControlKind {
  return typeof value === 'string' && BAR_KINDS.includes(value)
}

contextBridge.exposeInMainWorld('dshOverlayControl', {
  /**
   * Send one control-bar button action to the main process.
   * @param kind - pause, resume, takeover, or stop.
   */
  send(kind: DesktopOverlayBarControlKind): void {
    if (!isBarKind(kind)) return
    ipcRenderer.send(DESKTOP_IPC.overlayControlBar, kind)
  },
})
