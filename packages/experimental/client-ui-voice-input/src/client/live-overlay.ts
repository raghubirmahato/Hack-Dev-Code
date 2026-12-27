/** Client bridge between Live talk, the Host overlay contract, and the native Desktop overlay or DOM fallback. */
import type { RemoteResult } from '@hackdevcode/dsh-typert-protocol'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type {
  LiveTalkOverlayControlAction,
  LiveTalkOverlayControlRequest,
  LiveTalkOverlaySnapshot,
  LiveTalkQueryRequest,
} from '@hackdevcode/dsh-live-talk/types'
import type { LiveTalkController, LiveTalkState } from '@hackdevcode/dsh-live-talk/client'

/** Control feedback kinds emitted by the Desktop overlay bar or double-Escape guard. */
export type DesktopOverlayControlKind = 'pause' | 'resume' | 'takeover' | 'stop' | 'emergency-stop'

/** Origin of a Desktop overlay control event. */
export type DesktopOverlayControlSource = 'control-bar' | 'double-escape'

/** Control action origins accepted by the overlay coordinator (Desktop events, DOM fallback, or Host feedback). */
export type LiveOverlayControlSource = DesktopOverlayControlSource | 'fallback' | 'client'

/** Control event delivered by the Desktop overlay preload bridge. */
export interface DesktopOverlayControlEvent {
  readonly kind: DesktopOverlayControlKind
  readonly source: DesktopOverlayControlSource
  readonly at: number
  readonly paused: boolean
  readonly takeover: boolean
  readonly stopped: boolean
  readonly sessionId?: string
}

/** Bounded overlay state sent to the Desktop overlay bridge; structurally matches its IPC contract. */
export interface DesktopOverlayBridgeState {
  readonly visible?: boolean
  readonly sessionId?: string
  readonly phase?: string
  readonly statusText?: string
  readonly paused?: boolean
  readonly takeover?: boolean
  readonly stopped?: boolean
  readonly highlights?: LiveTalkOverlaySnapshot['annotations']['highlights']
  readonly ripples?: LiveTalkOverlaySnapshot['annotations']['ripples']
  readonly pills?: LiveTalkOverlaySnapshot['annotations']['pills']
  readonly pointers?: LiveTalkOverlaySnapshot['annotations']['pointers']
  readonly callouts?: LiveTalkOverlaySnapshot['annotations']['callouts']
  readonly guides?: LiveTalkOverlaySnapshot['annotations']['guides']
}

/** Update patch accepted by the Desktop overlay bridge; visibility stays with show and hide. */
export type DesktopOverlayBridgeUpdate = Omit<DesktopOverlayBridgeState, 'visible'>

/** Structural view of `window.dshDesktop.overlay` exposed by the Desktop preload. */
export interface DesktopOverlayBridge {
  show(state: DesktopOverlayBridgeState): Promise<void>
  hide(): Promise<void>
  update(patch: DesktopOverlayBridgeUpdate): Promise<void>
  subscribeControl(listener: (event: DesktopOverlayControlEvent) => void): () => void
}

/** Minimal Live talk Host Remote methods used for overlay sync and control feedback. */
export interface LiveOverlayRemote {
  overlayState?(request: LiveTalkQueryRequest): Promise<RemoteResult<LiveTalkOverlaySnapshot>>
  controlOverlay?(request: LiveTalkOverlayControlRequest): Promise<RemoteResult<LiveTalkOverlaySnapshot>>
}

/** Observable snapshot rendered by the composer Live button and the DOM fallback overlay. */
export interface LiveOverlayUiState {
  readonly active: boolean
  readonly phase: LiveTalkState['phase']
  readonly paused: boolean
  readonly takeover: boolean
  readonly stopped: boolean
  readonly speculation: LiveTalkState['speculation']
  readonly desktopOverlayAvailable: boolean
  readonly statusText?: string
  readonly error?: string
  readonly interimTranscript?: string
  readonly prefetchSummary?: string
}

/** How often the client polls the Host overlay snapshot while Live talk is active. */
export const LIVE_OVERLAY_POLL_MS = 250

/**
 * Read the Desktop overlay bridge when running inside the Electron shell.
 * @returns the native overlay bridge, or undefined in an ordinary browser.
 */
export function getDesktopOverlayBridge(): DesktopOverlayBridge | undefined {
  const desktop = (globalThis as { dshDesktop?: { overlay?: DesktopOverlayBridge } }).dshDesktop
  const overlay = desktop?.overlay
  if (overlay === undefined) return undefined
  if (typeof overlay.show !== 'function' || typeof overlay.hide !== 'function'
    || typeof overlay.update !== 'function' || typeof overlay.subscribeControl !== 'function') return undefined
  return overlay
}

/** Injectable dependencies of {@link LiveOverlaySync}. */
export interface LiveOverlaySyncOptions {
  readonly sessionId: SessionId
  readonly controller: LiveTalkController
  readonly desktop?: DesktopOverlayBridge
  readonly remote?: LiveOverlayRemote
  readonly onView: (view: LiveOverlayUiState) => void
  /** Called on stop or emergency stop; the plugin awaits its own Live talk cleanup here. */
  readonly onStopRequested?: (kind: 'stop' | 'emergency-stop', source: LiveOverlayControlSource) => void | Promise<void>
  readonly pollIntervalMs?: number
  /** Called with every Host snapshot, for replies that are ready and a Host that restarted. */
  readonly onHostState?: (snapshot: LiveTalkOverlaySnapshot) => void
}

/**
 * Pushes Live talk phase, annotations, and control state to the Desktop overlay, polls the Host overlay contract,
 * applies Host control feedback, and applies control events from the native bar or double-Escape guard.
 */
export class LiveOverlaySync {
  private readonly sessionId: SessionId
  private readonly controller: LiveTalkController
  private readonly desktop: DesktopOverlayBridge | undefined
  private readonly remote: LiveOverlayRemote | undefined
  private readonly onView: (view: LiveOverlayUiState) => void
  private readonly onStopRequested: LiveOverlaySyncOptions['onStopRequested']
  private readonly pollIntervalMs: number
  private readonly onHostState: LiveOverlaySyncOptions['onHostState']
  private started = false
  private disposed = false
  private desktopVisible = false
  private snapshot: LiveTalkOverlaySnapshot | undefined
  private unsubscribeController: (() => void) | undefined
  private unsubscribeDesktop: (() => void) | undefined
  private pollTimer: ReturnType<typeof setInterval> | undefined
  private polling = false
  private lastControlRevision: number | undefined
  private lastViewSignature: string | undefined
  private lastDesktopSignature: string | undefined
  private controlToken = 0
  private controlsInFlight = 0
  private takeover = false
  private stopped = false

  /** @param options - Session, controller, optional Desktop bridge and Host Remote, and view callback. */
  constructor(options: LiveOverlaySyncOptions) {
    this.sessionId = options.sessionId
    this.controller = options.controller
    this.desktop = options.desktop
    this.remote = options.remote
    this.onView = options.onView
    this.onStopRequested = options.onStopRequested
    this.pollIntervalMs = options.pollIntervalMs ?? LIVE_OVERLAY_POLL_MS
    this.onHostState = options.onHostState
  }

  /** Subscribe to controller and Desktop control events, show the overlay, and begin Host polling. */
  async start(): Promise<void> {
    if (this.disposed || this.started) return
    this.started = true
    this.unsubscribeController = this.controller.state.subscribe(() => { this.sync() })
    if (this.desktop !== undefined) {
      this.unsubscribeDesktop = this.desktop.subscribeControl((event) => {
        void this.control(event.kind, event.source)
      })
      this.desktopVisible = true
      try {
        await this.desktop.show({ ...this.desktopState(), visible: true })
        this.lastDesktopSignature = JSON.stringify(this.desktopState())
      } catch (error) {
        console.warn('live overlay: desktop overlay show failed', error)
        this.desktopVisible = false
      }
    }
    if (this.remote !== undefined && typeof this.remote.overlayState === 'function') {
      this.pollTimer = setInterval(() => { void this.pollNow() }, this.pollIntervalMs)
      void this.pollNow()
    }
    this.sync()
  }

  /** Republish the current controller state to the fallback view and the Desktop overlay. */
  sync(): void {
    if (this.disposed) return
    const snap = this.controller.state.getSnapshot()
    const view = this.viewFor(snap)
    const viewSignature = JSON.stringify(view)
    if (viewSignature !== this.lastViewSignature) {
      this.lastViewSignature = viewSignature
      this.onView(view)
    }
    if (this.desktop === undefined || !this.desktopVisible) return
    if (!view.active) {
      void this.hideDesktop()
      return
    }
    const update = this.desktopState()
    const desktopSignature = JSON.stringify(update)
    if (desktopSignature === this.lastDesktopSignature) return
    this.lastDesktopSignature = desktopSignature
    void this.desktop.update(update).catch((error: unknown) => {
      if (this.lastDesktopSignature === desktopSignature) this.lastDesktopSignature = undefined
      console.warn('live overlay: desktop overlay update failed', error)
    })
  }

  /**
   * Apply one control action from the native bar, double-Escape guard, or DOM fallback.
   * Stop and emergency stop persist Host gate state, then request plugin-level Live talk teardown.
   * @param kind - control action.
   * @param source - where the action came from.
   */
  async control(kind: DesktopOverlayControlKind, source: LiveOverlayControlSource): Promise<void> {
    if (this.disposed) return
    const token = ++this.controlToken
    if (kind === 'stop' || kind === 'emergency-stop') {
      this.controlsInFlight += 1
      try {
        await this.sendHostControl(kind, source)
      } finally {
        this.controlsInFlight -= 1
      }
      this.takeover = false
      this.stopped = true
      this.sync()
      if (this.onStopRequested !== undefined) {
        await this.onStopRequested(kind, source)
      } else {
        await this.hideDesktop()
        await this.controller.stop()
      }
      return
    }
    if (kind === 'resume') {
      this.takeover = false
      this.stopped = false
    } else if (kind === 'takeover') {
      this.takeover = true
      this.stopped = false
    }
    this.controlsInFlight += 1
    try {
      await this.sendHostControl(kind, source)
      // A newer control action supersedes this one; never apply stale local pause/resume state.
      if (token === this.controlToken) {
        if (kind === 'resume') await this.controller.resume()
        else await this.controller.pause()
      }
    } finally {
      this.controlsInFlight -= 1
    }
    if (token === this.controlToken) this.sync()
  }

  /** Poll the Host overlay snapshot once; errors are contained so voice flow stays uninterrupted. */
  async pollNow(): Promise<void> {
    if (this.isDisposed() || this.polling || this.controlsInFlight > 0) return
    const remote = this.remote
    if (remote === undefined || typeof remote.overlayState !== 'function') return
    this.polling = true
    try {
      const result = await remote.overlayState({ sessionId: this.sessionId })
      if (this.isDisposed() || !result.ok) return
      this.snapshot = result.value
      this.applyRemoteControl(result.value)
      this.sync()
      this.onHostState?.(result.value)
    } catch (error) {
      console.warn('live overlay: host overlay poll failed', error)
    } finally {
      this.polling = false
    }
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  /** Stop polling, unsubscribe every listener, hide the Desktop overlay, and publish an inactive view. */
  async stop(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer)
      this.pollTimer = undefined
    }
    this.unsubscribeController?.()
    this.unsubscribeController = undefined
    this.unsubscribeDesktop?.()
    this.unsubscribeDesktop = undefined
    await this.hideDesktop()
    const inactive: LiveOverlayUiState = {
      active: false,
      phase: 'idle',
      paused: false,
      takeover: false,
      stopped: false,
      speculation: 'idle',
      desktopOverlayAvailable: this.desktop !== undefined,
    }
    this.lastViewSignature = JSON.stringify(inactive)
    this.onView(inactive)
  }

  private viewFor(snap: LiveTalkState): LiveOverlayUiState {
    const control = this.snapshot?.control
    const paused = snap.paused || control?.paused === true
    const takeover = this.takeover || control?.takeover === true
    const stopped = this.stopped || control?.stopped === true
    let statusText = this.snapshot?.statusText
    if (statusText === undefined || statusText.length === 0) {
      if (snap.error !== undefined) statusText = `Error: ${snap.error}`
      else if (snap.interimTranscript !== undefined && snap.interimTranscript.length > 0) statusText = snap.interimTranscript
    }
    if (statusText !== undefined && statusText.length > 240) {
      const cut = statusText.slice(0, 240)
      const tail = cut.charCodeAt(cut.length - 1)
      // Keep the overlay status well-formed when an emoji or other astral character straddles the cap.
      statusText = tail >= 0xd800 && tail <= 0xdbff ? cut.slice(0, -1) : cut
    }
    return {
      active: snap.active,
      phase: snap.phase,
      paused,
      takeover,
      stopped,
      speculation: snap.speculation,
      desktopOverlayAvailable: this.desktop !== undefined,
      ...(statusText === undefined || statusText.length === 0 ? {} : { statusText }),
      ...(snap.error === undefined ? {} : { error: snap.error }),
      ...(snap.interimTranscript === undefined ? {} : { interimTranscript: snap.interimTranscript }),
      ...(snap.prefetchSummary === undefined ? {} : { prefetchSummary: snap.prefetchSummary }),
    }
  }

  private desktopState(): DesktopOverlayBridgeUpdate {
    const snap = this.controller.state.getSnapshot()
    const view = this.viewFor(snap)
    const annotations = this.snapshot?.annotations
    return {
      sessionId: String(this.sessionId),
      phase: snap.phase,
      paused: view.paused,
      takeover: view.takeover,
      stopped: view.stopped,
      ...(view.statusText === undefined ? {} : { statusText: view.statusText }),
      ...(annotations === undefined ? {} : {
        highlights: annotations.highlights,
        ripples: annotations.ripples,
        pointers: annotations.pointers,
        callouts: annotations.callouts,
        pills: annotations.pills,
        guides: annotations.guides,
      }),
    }
  }

  private async hideDesktop(): Promise<void> {
    if (this.desktop === undefined || !this.desktopVisible) return
    this.desktopVisible = false
    this.lastDesktopSignature = undefined
    try {
      await this.desktop.hide()
    } catch (error) {
      console.warn('live overlay: desktop overlay hide failed', error)
    }
  }

  private async sendHostControl(action: LiveTalkOverlayControlAction, source: LiveOverlayControlSource): Promise<void> {
    const remote = this.remote
    if (remote === undefined || typeof remote.controlOverlay !== 'function') return
    try {
      const result = await remote.controlOverlay({ sessionId: this.sessionId, action, source })
      if (!result.ok) return
      if (this.lastControlRevision !== undefined && result.value.control.revision < this.lastControlRevision) return
      this.snapshot = result.value
      this.lastControlRevision = result.value.control.revision
    } catch (error) {
      console.warn('live overlay: host control update failed', error)
    }
  }

  private applyRemoteControl(snapshot: LiveTalkOverlaySnapshot): void {
    const control = snapshot.control
    // A Host that restarted counts its controls from the start again and knows nothing of this window's state.
    if (!snapshot.active && this.lastControlRevision !== undefined && control.revision < this.lastControlRevision) {
      this.lastControlRevision = control.revision
      return
    }
    if (this.lastControlRevision !== undefined && control.revision <= this.lastControlRevision) return
    this.lastControlRevision = control.revision
    this.takeover = control.takeover
    this.stopped = control.stopped
    const snap = this.controller.state.getSnapshot()
    if (!snap.active) return
    if (control.stopped) {
      void this.requestRemoteStop()
      return
    }
    if (control.paused) {
      if (!snap.paused) {
        void this.controller.pause().catch((error: unknown) => {
          console.warn('live overlay: host pause could not pause capture', error)
        })
      }
      return
    }
    if (snap.paused) {
      void this.controller.resume().catch((error: unknown) => {
        console.warn('live overlay: host resume could not restart capture', error)
      })
    }
  }

  private async requestRemoteStop(): Promise<void> {
    if (this.disposed) return
    if (this.onStopRequested !== undefined) {
      await this.onStopRequested('stop', 'client')
      return
    }
    await this.hideDesktop()
    await this.controller.stop()
  }
}
