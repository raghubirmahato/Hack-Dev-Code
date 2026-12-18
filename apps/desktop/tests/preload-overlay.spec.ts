// @vitest-environment jsdom
/** Preload bridges for the product overlay API and the sandboxed control-bar preload. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DESKTOP_IPC, type DshDesktopProductApi } from '../src/ipc.ts'

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), off: vi.fn(), send: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
  sharedTexture: { subtle: { finishTransferSharedTexture: vi.fn() } },
}))
vi.mock('electron', () => electron)
vi.mock('../src/preload-platform.ts', () => ({ markDocumentPlatform: vi.fn(), syncWindowFullscreen: vi.fn() }))
vi.mock('../src/preload-theme.ts', () => ({ syncNativeTheme: vi.fn() }))
vi.mock('../src/preload-windows.ts', () => ({ syncWindowsAppearance: vi.fn() }))
vi.mock('../src/preload-mandatory-overlay.ts', () => ({ installMandatoryUpdateOverlay: vi.fn() }))
vi.mock('../src/preload-browser.ts', () => ({ createDesktopBrowserBridge: () => ({}) }))

beforeEach(() => {
  vi.stubGlobal('process', { ...process, isMainFrame: true })
  vi.stubGlobal('navigation', new EventTarget())
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  electron.ipcRenderer.invoke.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.resetModules()
})

it('forwards validated product overlay show, update, and hide calls through IPC', async () => {
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls
    .find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  await api.overlay.show({ sessionId: 's1', phase: 'listening', highlights: [] })
  await api.overlay.update({ statusText: 'Working' })
  await api.overlay.hide()
  expect(electron.ipcRenderer.invoke.mock.calls).toEqual([
    [DESKTOP_IPC.overlayShow, { sessionId: 's1', phase: 'listening', highlights: [] }],
    [DESKTOP_IPC.overlayUpdate, { statusText: 'Working' }],
    [DESKTOP_IPC.overlayHide],
  ])
})

it('delivers only valid control events to subscribers and unsubscribes on dispose', async () => {
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls
    .find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  const listener = vi.fn()
  const dispose = api.overlay.subscribeControl(listener)
  const handler = electron.ipcRenderer.on.mock.calls
    .find(([channel]) => channel === DESKTOP_IPC.overlayControl)?.[1] as (event: unknown, payload: unknown) => void
  expect(handler).toBeDefined()
  const valid = { kind: 'takeover', source: 'control-bar', at: 10, paused: true, takeover: true, stopped: false, sessionId: 's1' }
  handler({}, valid)
  expect(listener).toHaveBeenCalledExactlyOnceWith(valid)
  handler({}, { kind: 'bogus' })
  handler({}, null)
  expect(listener).toHaveBeenCalledTimes(1)
  dispose()
  expect(electron.ipcRenderer.off).toHaveBeenCalledWith(DESKTOP_IPC.overlayControl, handler)
})

it('forwards only bounded control-bar actions from the sandboxed preload', async () => {
  await import('../src/preload-overlay-control.ts')
  const bridge = electron.contextBridge.exposeInMainWorld.mock.calls
    .find(([name]) => name === 'dshOverlayControl')?.[1] as { send(kind: string): void }
  expect(bridge).toBeDefined()
  bridge.send('pause')
  bridge.send('resume')
  bridge.send('takeover')
  bridge.send('stop')
  bridge.send('emergency-stop')
  bridge.send('unknown')
  expect(electron.ipcRenderer.send.mock.calls).toEqual([
    [DESKTOP_IPC.overlayControlBar, 'pause'],
    [DESKTOP_IPC.overlayControlBar, 'resume'],
    [DESKTOP_IPC.overlayControlBar, 'takeover'],
    [DESKTOP_IPC.overlayControlBar, 'stop'],
  ])
})
