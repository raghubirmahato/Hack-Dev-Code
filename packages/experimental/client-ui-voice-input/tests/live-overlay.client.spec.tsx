// @vitest-environment jsdom
/** Overlay sync, Host control feedback, Desktop bridge discovery, and the DOM fallback overlay. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { en as commonEn } from '@hackdevcode/dsh-client-locale/src/locales/en.ts'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type { RemoteResult } from '@hackdevcode/dsh-typert-protocol'
import {
  LiveTalkController,
  type LiveCaptureCallbacks,
  type LiveTalkOverlayControlState,
  type LiveTalkOverlayControlRequest,
  type LiveTalkOverlaySnapshot,
  type LiveTalkOverlayAnnotations,
} from '@hackdevcode/dsh-live-talk/client'
import { en } from '../src/client/locales.ts'
import {
  getDesktopOverlayBridge,
  LiveOverlaySync,
  type DesktopOverlayBridgeState,
  type DesktopOverlayBridgeUpdate,
  type DesktopOverlayControlEvent,
  type LiveOverlayUiState,
} from '../src/client/live-overlay.ts'
import { LiveOverlayFallback } from '../src/client/LiveOverlayFallback.tsx'
import type { VoiceLiveTalkView } from '../src/client/VoiceInput.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const SID = 's-live' as SessionId

function snapshot(
  partial: {
    revision?: number
    statusText?: string
    annotations?: Partial<LiveTalkOverlayAnnotations>
    control?: Partial<LiveTalkOverlayControlState>
  } = {},
): LiveTalkOverlaySnapshot {
  const control: LiveTalkOverlayControlState = {
    sessionId: SID, paused: false, takeover: false, stopped: false, revision: 0, changedAt: 0,
    ...partial.control,
  }
  return {
    sessionId: SID,
    active: true,
    revision: partial.revision ?? 0,
    phase: 'listening',
    ...(partial.statusText === undefined ? {} : { statusText: partial.statusText }),
    control,
    annotations: {
      highlights: [], ripples: [], pointers: [], callouts: [], pills: [], guides: [],
      ...partial.annotations,
    },
    updatedAt: 0,
  }
}

function desktopBridge() {
  let listener: ((event: DesktopOverlayControlEvent) => void) | undefined
  const unsubscribe = vi.fn(() => { listener = undefined })
  const show = vi.fn(async (_state: DesktopOverlayBridgeState) => {})
  const hide = vi.fn(async () => {})
  const update = vi.fn(async (_patch: DesktopOverlayBridgeUpdate) => {})
  const subscribeControl = vi.fn((next: (event: DesktopOverlayControlEvent) => void) => {
    listener = next
    return unsubscribe
  })
  return { show, hide, update, subscribeControl, emit(event: DesktopOverlayControlEvent) { listener?.(event) }, unsubscribe }
}

function liveController() {
  const state = { callbacks: undefined as LiveCaptureCallbacks | undefined, starts: 0, disposed: 0 }
  const setHostActive = vi.fn(async () => {})
  const controller = new LiveTalkController({
    sessionId: SID,
    setHostActive,
    startCapture: async (callbacks) => {
      state.starts += 1
      state.callbacks = callbacks
      return async () => { state.disposed += 1 }
    },
    transcribe: async () => ({ text: 'hello' }),
    sendMessage: async () => {},
    isTurnRunning: () => false,
    speak: async function* () {},
    createPlayer: () => ({ enqueue: () => {}, bufferedSeconds: () => 0, close: () => {} }),
  })
  return { controller, state, setHostActive }
}

type ControlOverlayFn = (request: LiveTalkOverlayControlRequest) => Promise<RemoteResult<LiveTalkOverlaySnapshot>>

function remoteWith(overlayState: () => Promise<RemoteResult<LiveTalkOverlaySnapshot>>, controlOverlay?: ControlOverlayFn) {
  return {
    overlayState: vi.fn(overlayState),
    ...(controlOverlay === undefined ? {} : { controlOverlay: vi.fn(controlOverlay) }),
  }
}

function controlEvent(kind: DesktopOverlayControlEvent['kind'], source: DesktopOverlayControlEvent['source'] = 'control-bar'):
DesktopOverlayControlEvent {
  return {
    kind, source, at: 1,
    paused: kind === 'pause' || kind === 'takeover',
    takeover: kind === 'takeover',
    stopped: kind === 'stop' || kind === 'emergency-stop',
    sessionId: String(SID),
  }
}

describe('LiveOverlaySync', () => {
  it('shows the Desktop overlay, pushes Host annotations and status, and hides on stop', async () => {
    const { controller, state } = liveController()
    const desktop = desktopBridge()
    const views: LiveOverlayUiState[] = []
    const overlayState = vi.fn(async (): Promise<RemoteResult<LiveTalkOverlaySnapshot>> => ({
      ok: true,
      value: snapshot({
        statusText: 'Done: click',
        annotations: {
          highlights: [{ id: 'cua-action-target', rect: { x: 10, y: 20, width: 30, height: 40 }, label: 'click', tone: 'accent' }],
          ripples: [{ id: 'cua-ripple-1', x: 25, y: 40, at: 1, tone: 'info' }],
        },
      }),
    }))
    const remote = remoteWith(overlayState)
    await controller.start()
    const sync = new LiveOverlaySync({
      sessionId: SID,
      controller,
      desktop,
      remote,
      onView: (view) => { views.push(view) },
      pollIntervalMs: 1000,
    })
    await sync.start()
    expect(desktop.show).toHaveBeenCalledTimes(1)
    const shown = desktop.show.mock.calls[0]?.[0]
    expect(shown).toMatchObject({
      visible: true, sessionId: 's-live', phase: 'listening', paused: false, takeover: false, stopped: false,
    })
    expect(shown?.highlights).toBeUndefined()
    await vi.waitFor(() => {
      expect(desktop.update.mock.calls.some(call => call[0].highlights?.length === 1)).toBe(true)
    })
    const updated = desktop.update.mock.calls.at(-1)?.[0]
    expect(updated).toMatchObject({
      sessionId: 's-live', phase: 'listening', statusText: 'Done: click', paused: false, takeover: false, stopped: false,
    })
    expect(updated?.highlights?.[0]).toMatchObject({ id: 'cua-action-target', label: 'click' })
    expect(updated?.ripples?.[0]).toMatchObject({ id: 'cua-ripple-1' })

    // Controller state changes republish immediately to both the DOM view and the Desktop overlay.
    act(() => { state.callbacks?.onPartialTranscript?.('interim words') })
    expect(views.at(-1)).toMatchObject({ active: true, phase: 'listening', interimTranscript: 'interim words' })
    expect(desktop.update.mock.calls.at(-1)?.[0]?.statusText).toBe('Done: click')

    // A Host snapshot without status text falls back to the interim transcript.
    overlayState.mockResolvedValue({ ok: true, value: snapshot() })
    await sync.pollNow()
    expect(views.at(-1)?.statusText).toBe('interim words')
    expect(desktop.update.mock.calls.at(-1)?.[0]?.statusText).toBe('interim words')

    await sync.stop()
    expect(desktop.hide).toHaveBeenCalledTimes(1)
    expect(desktop.unsubscribe).toHaveBeenCalledTimes(1)
    expect(views.at(-1)).toMatchObject({
      active: false, phase: 'idle', paused: false, takeover: false, stopped: false, desktopOverlayAvailable: true,
    })
    await controller.stop()
  })

  it('applies control-bar pause, resume, takeover, and stop actions to the Host and controller', async () => {
    const { controller, state } = liveController()
    const desktop = desktopBridge()
    let revision = 0
    const remote = remoteWith(
      async () => ({ ok: true, value: snapshot() }),
      async (request) => {
        revision += 1
        let control: Partial<LiveTalkOverlayControlState>
        if (request.action === 'resume') {
          control = { paused: false, takeover: false, stopped: false, revision, changedAt: revision }
        } else if (request.action === 'pause') {
          control = { paused: true, takeover: false, stopped: false, reason: 'paused', revision, changedAt: revision }
        } else if (request.action === 'takeover') {
          control = { paused: true, takeover: true, stopped: false, reason: 'takeover', revision, changedAt: revision }
        } else {
          control = { paused: true, takeover: false, stopped: true, reason: 'user-stop', revision, changedAt: revision }
        }
        return { ok: true as const, value: snapshot({ control }) }
      },
    )
    const views: LiveOverlayUiState[] = []
    const syncRef: { current?: LiveOverlaySync } = {}
    const onStopRequested = vi.fn(async () => {
      await syncRef.current?.stop()
      await controller.stop()
    })
    await controller.start()
    const sync = new LiveOverlaySync({
      sessionId: SID,
      controller,
      desktop,
      remote,
      onView: (view) => { views.push(view) },
      onStopRequested,
      pollIntervalMs: 1000,
    })
    syncRef.current = sync
    await sync.start()

    desktop.emit(controlEvent('pause'))
    await vi.waitFor(() => { expect(controller.state.getSnapshot().paused).toBe(true) })
    expect(remote.controlOverlay).toHaveBeenCalledWith({ sessionId: SID, action: 'pause', source: 'control-bar' })
    expect(views.at(-1)).toMatchObject({ paused: true, takeover: false })
    expect(state.disposed).toBe(1)
    expect(desktop.update.mock.calls.at(-1)?.[0]).toMatchObject({ paused: true, takeover: false })

    desktop.emit(controlEvent('resume'))
    await vi.waitFor(() => { expect(controller.state.getSnapshot().paused).toBe(false) })
    expect(remote.controlOverlay).toHaveBeenLastCalledWith({ sessionId: SID, action: 'resume', source: 'control-bar' })
    expect(state.starts).toBe(2)
    expect(views.at(-1)).toMatchObject({ paused: false, takeover: false })

    desktop.emit(controlEvent('takeover'))
    await vi.waitFor(() => { expect(views.at(-1)?.takeover).toBe(true) })
    expect(controller.state.getSnapshot().paused).toBe(true)
    expect(remote.controlOverlay).toHaveBeenLastCalledWith({ sessionId: SID, action: 'takeover', source: 'control-bar' })

    desktop.emit(controlEvent('stop'))
    await vi.waitFor(() => { expect(onStopRequested).toHaveBeenCalledWith('stop', 'control-bar') })
    expect(remote.controlOverlay).toHaveBeenLastCalledWith({ sessionId: SID, action: 'stop', source: 'control-bar' })
    expect(desktop.hide).toHaveBeenCalled()
    expect(controller.state.getSnapshot().active).toBe(false)
  })

  it('reports emergency stop from the double-Escape guard before teardown', async () => {
    const { controller } = liveController()
    const desktop = desktopBridge()
    const remote = remoteWith(
      async () => ({ ok: true, value: snapshot() }),
      async _request => ({
        ok: true,
        value: snapshot({
          control: { paused: true, takeover: false, stopped: true, reason: 'emergency-stop', revision: 1, changedAt: 1 },
        }),
      }),
    )
    const onStopRequested = vi.fn(async (_kind: 'stop' | 'emergency-stop', _source: string) => {})
    await controller.start()
    const sync = new LiveOverlaySync({
      sessionId: SID, controller, desktop, remote, onView: () => {}, onStopRequested, pollIntervalMs: 1000,
    })
    await sync.start()
    desktop.emit(controlEvent('emergency-stop', 'double-escape'))
    await vi.waitFor(() => { expect(onStopRequested).toHaveBeenCalledWith('emergency-stop', 'double-escape') })
    expect(remote.controlOverlay).toHaveBeenLastCalledWith({
      sessionId: SID, action: 'emergency-stop', source: 'double-escape',
    })
    await sync.stop()
    await controller.stop()
  })

  it('polls Host control feedback without reapplying old revisions and stops on remote stop', async () => {
    const { controller } = liveController()
    const remote = remoteWith(async () => ({ ok: true, value: snapshot() }))
    const views: LiveOverlayUiState[] = []
    const pauseSpy = vi.spyOn(controller, 'pause')
    const resumeSpy = vi.spyOn(controller, 'resume')
    const onStopRequested = vi.fn(async () => {})
    await controller.start()
    const sync = new LiveOverlaySync({
      sessionId: SID,
      controller,
      remote,
      onView: (view) => { views.push(view) },
      onStopRequested,
      pollIntervalMs: 1000,
    })
    await sync.start()
    await sync.pollNow()
    expect(pauseSpy).not.toHaveBeenCalled()

    remote.overlayState.mockResolvedValueOnce({
      ok: true,
      value: snapshot({ control: { paused: true, takeover: true, reason: 'takeover', revision: 1, changedAt: 1 } }),
    })
    await sync.pollNow()
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(views.at(-1)).toMatchObject({ paused: true, takeover: true })

    // Polling the same revision again has no additional effect.
    remote.overlayState.mockResolvedValueOnce({
      ok: true,
      value: snapshot({ control: { paused: true, takeover: true, reason: 'takeover', revision: 1, changedAt: 1 } }),
    })
    await sync.pollNow()
    expect(pauseSpy).toHaveBeenCalledTimes(1)

    // Another client resuming through the Host gate resumes local capture.
    remote.overlayState.mockResolvedValueOnce({
      ok: true,
      value: snapshot({ control: { paused: false, takeover: false, stopped: false, revision: 2, changedAt: 2 } }),
    })
    await sync.pollNow()
    expect(resumeSpy).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => { expect(controller.state.getSnapshot().paused).toBe(false) })
    expect(views.at(-1)).toMatchObject({ paused: false, takeover: false })

    // A remote stop request tears down through the plugin callback.
    remote.overlayState.mockResolvedValueOnce({
      ok: true,
      value: snapshot({ control: { paused: true, stopped: true, reason: 'user-stop', revision: 3, changedAt: 3 } }),
    })
    await sync.pollNow()
    await vi.waitFor(() => { expect(onStopRequested).toHaveBeenCalledWith('stop', 'client') })

    // Poll failures are contained and never reject.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    remote.overlayState.mockRejectedValueOnce(new Error('host offline'))
    await expect(sync.pollNow()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
    await sync.stop()
    await controller.stop()
  })

  it('polls on an interval, clears the timer on stop, and works without a Desktop overlay', async () => {
    vi.useFakeTimers()
    const { controller } = liveController()
    const remote = remoteWith(async () => ({ ok: true, value: snapshot() }))
    const views: LiveOverlayUiState[] = []
    await controller.start()
    const sync = new LiveOverlaySync({
      sessionId: SID, controller, remote, onView: (view) => { views.push(view) }, pollIntervalMs: 100,
    })
    await sync.start()
    expect(views.at(-1)?.desktopOverlayAvailable).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.overlayState).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(250)
    expect(remote.overlayState).toHaveBeenCalledTimes(3)
    await sync.stop()
    await vi.advanceTimersByTimeAsync(250)
    expect(remote.overlayState).toHaveBeenCalledTimes(3)
    await controller.stop()
  })

  it('does not republish identical views or Desktop updates on unchanged polls', async () => {
    const { controller } = liveController()
    const desktop = desktopBridge()
    const remote = remoteWith(async () => ({ ok: true, value: snapshot({ statusText: 'Stable status' }) }))
    const views: LiveOverlayUiState[] = []
    await controller.start()
    const sync = new LiveOverlaySync({
      sessionId: SID, controller, desktop, remote, onView: (view) => { views.push(view) }, pollIntervalMs: 1000,
    })
    await sync.start()
    await vi.waitFor(() => {
      expect(desktop.update.mock.calls.some(call => call[0].statusText === 'Stable status')).toBe(true)
    })
    const viewCount = views.length
    const updateCount = desktop.update.mock.calls.length
    await sync.pollNow()
    await sync.pollNow()
    expect(remote.overlayState.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(views).toHaveLength(viewCount)
    expect(desktop.update).toHaveBeenCalledTimes(updateCount)
    await sync.stop()
    await controller.stop()
  })

  it('bounds controller-derived status text pushed to the Desktop overlay', async () => {
    const { controller, state } = liveController()
    const desktop = desktopBridge()
    const remote = remoteWith(async () => ({ ok: true, value: snapshot() }))
    const views: LiveOverlayUiState[] = []
    await controller.start()
    const sync = new LiveOverlaySync({
      sessionId: SID, controller, desktop, remote, onView: (view) => { views.push(view) }, pollIntervalMs: 1000,
    })
    await sync.start()
    state.callbacks?.onPartialTranscript?.('y'.repeat(300))
    await vi.waitFor(() => {
      const update = desktop.update.mock.calls.find(call => call[0].statusText?.startsWith('y'))
      expect(update?.[0].statusText).toHaveLength(240)
    })
    state.callbacks?.onPartialTranscript?.(`${'z'.repeat(239)}\uD83D\uDE00tail`)
    await vi.waitFor(() => {
      const update = desktop.update.mock.calls.find(call => call[0].statusText?.startsWith('z'))
      expect(update?.[0].statusText).toBe('z'.repeat(239))
      expect(update?.[0].statusText?.isWellFormed()).toBe(true)
    })
    state.callbacks?.onError(new Error('x'.repeat(500)))
    await vi.waitFor(() => {
      expect(views.at(-1)?.statusText).toHaveLength(240)
      expect(views.at(-1)?.statusText?.startsWith('Error: ')).toBe(true)
    })
    await sync.stop()
    await controller.stop()
  })

  it('keeps the latest control action when Host control replies arrive out of order', async () => {
    const { controller } = liveController()
    const desktop = desktopBridge()
    const pauseReply = Promise.withResolvers<RemoteResult<LiveTalkOverlaySnapshot>>()
    const resumeReply = Promise.withResolvers<RemoteResult<LiveTalkOverlaySnapshot>>()
    const controlOverlay = vi.fn((request: LiveTalkOverlayControlRequest) =>
      request.action === 'pause' ? pauseReply.promise : resumeReply.promise)
    const remote = remoteWith(async () => ({ ok: true, value: snapshot() }), controlOverlay)
    const views: LiveOverlayUiState[] = []
    await controller.start()
    const sync = new LiveOverlaySync({
      sessionId: SID, controller, desktop, remote, onView: (view) => { views.push(view) }, pollIntervalMs: 1000,
    })
    await sync.start()
    const pauseRun = sync.control('pause', 'fallback')
    const resumeRun = sync.control('resume', 'fallback')

    // The newer resume reply arrives first with revision 2; the older pause reply arrives late with revision 1.
    resumeReply.resolve({ ok: true, value: snapshot({ control: { revision: 2, paused: false } }) })
    await resumeRun
    expect(views.at(-1)?.paused).toBe(false)
    pauseReply.resolve({ ok: true, value: snapshot({ control: { revision: 1, paused: true } }) })
    await pauseRun

    // Stale pause must neither pause the controller nor overwrite the newer paused=false snapshot.
    expect(controller.state.getSnapshot().paused).toBe(false)
    expect(views.at(-1)?.paused).toBe(false)
    await sync.stop()
    await controller.stop()
  })

  it('finds the Desktop overlay bridge only when every bridge method is present', () => {
    expect(getDesktopOverlayBridge()).toBeUndefined()
    const bridge = desktopBridge()
    vi.stubGlobal('dshDesktop', { overlay: bridge })
    expect(getDesktopOverlayBridge()).toBe(bridge)
    vi.stubGlobal('dshDesktop', { overlay: { show: async () => {}, hide: async () => {} } })
    expect(getDesktopOverlayBridge()).toBeUndefined()
  })
})

describe('LiveOverlayFallback', () => {
  const t = makeTranslate(en, commonEn)
  function renderFallback(initial: VoiceLiveTalkView, desktopOverlayAvailable = false) {
    const live = createSnapshotStore<VoiceLiveTalkView>(initial)
    const actions = {
      pauseLiveTalk: vi.fn(async () => {}),
      resumeLiveTalk: vi.fn(async () => {}),
      takeOverLiveTalk: vi.fn(async () => {}),
      stopLiveTalk: vi.fn(async () => {}),
    }
    const props: Parameters<typeof LiveOverlayFallback>[0] = {
      useLiveTalk: bindSnapshotSelector(live),
      desktopOverlayAvailable,
      t,
      ...actions,
    } as never
    render(<LiveOverlayFallback {...props} />)
    return { live, actions }
  }

  it('renders nothing in the Desktop shell or while Live talk is inactive', () => {
    const { live } = renderFallback({ active: true, phase: 'listening' }, true)
    expect(screen.queryByRole('region', { name: en['live.overlay.label'] })).toBeNull()
    act(() => { live.set({ active: false, phase: 'idle' }) })
    cleanup()
    renderFallback({ active: false, phase: 'idle' })
    expect(screen.queryByRole('region', { name: en['live.overlay.label'] })).toBeNull()
  })

  it('shows phase status and wires pause, resume, takeover, and stop controls', () => {
    const { live, actions } = renderFallback({ active: true, phase: 'listening', paused: false })
    const region = screen.getByRole('region', { name: en['live.overlay.label'] })
    expect(region.getAttribute('data-live-overlay')).toBe('fallback')
    expect(screen.getByRole('status').textContent).toBe(en['live.phase.listening'])
    const pause = screen.getByRole('button', { name: en['live.pause'] }) as HTMLButtonElement
    const resume = screen.getByRole('button', { name: en['live.resume'] }) as HTMLButtonElement
    const takeover = screen.getByRole('button', { name: en['live.takeover'] }) as HTMLButtonElement
    const stop = screen.getByRole('button', { name: en['live.stop'] }) as HTMLButtonElement
    expect(pause.disabled).toBe(false)
    expect(resume.disabled).toBe(true)
    expect(takeover.disabled).toBe(false)
    expect(stop.disabled).toBe(false)
    fireEvent.click(pause)
    fireEvent.click(takeover)
    fireEvent.click(stop)
    expect(actions.pauseLiveTalk).toHaveBeenCalledTimes(1)
    expect(actions.takeOverLiveTalk).toHaveBeenCalledTimes(1)
    expect(actions.stopLiveTalk).toHaveBeenCalledTimes(1)

    act(() => { live.set({ active: true, phase: 'listening', paused: true }) })
    expect(screen.getByRole('status').textContent).toBe(en['live.status.paused'])
    expect(screen.getByRole('button', { name: en['live.pause'] }).hasAttribute('disabled')).toBe(true)
    const enabledResume = screen.getByRole('button', { name: en['live.resume'] }) as HTMLButtonElement
    expect((enabledResume).disabled).toBe(false)
    fireEvent.click(enabledResume)
    expect(actions.resumeLiveTalk).toHaveBeenCalledTimes(1)

    act(() => { live.set({ active: true, phase: 'working', paused: true, takeover: true }) })
    expect(screen.getByRole('status').textContent).toBe(en['live.status.takeover'])
    expect(screen.getByRole('button', { name: en['live.takeover'] }).hasAttribute('disabled')).toBe(true)

    act(() => { live.set({ active: true, phase: 'idle', paused: false, speculation: 'running' }) })
    expect(screen.getByRole('status').textContent).toBe(en['live.status.speculating'])
    act(() => { live.set({ active: true, phase: 'listening', statusText: 'Done: click' }) })
    expect(screen.getByRole('status').textContent).toBe('Done: click')
    act(() => { live.set({ active: true, phase: 'listening', stopped: true }) })
    expect(screen.getByRole('status').textContent).toBe(en['live.status.stopped'])
    expect(screen.getByRole('button', { name: en['live.stop'] }).hasAttribute('disabled')).toBe(true)
  })
})
