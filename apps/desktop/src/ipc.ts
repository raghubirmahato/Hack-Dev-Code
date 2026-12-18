import type { DesktopFileActions } from '@hackdevcode/dsh-client-ui-file-actions/types'
/** Typed preload operations exposed only by the Electron shell. */

export type { DesktopChannelState, DesktopChannelChangeResult } from '@hackdevcode/dsh-client-ui-settings-general/types'
import type { DesktopChannelBridge, DesktopChannelState } from '@hackdevcode/dsh-client-ui-settings-general/types'
import type { DesktopKeyboardApi, DesktopShortcutsApi } from '@hackdevcode/dsh-client-shortcuts/protocol'
import type { IpcMainInvokeEvent } from 'electron'
import type { DesktopBrowserBridge } from '@hackdevcode/dsh-client-ui-sidebar-browser/types'
import type { DesktopFileDrag } from '@hackdevcode/dsh-util-file-drag'
import type { SharedTextureClientExport } from '@hackdevcode/dsh-shared-texture/types'

/** Visual color role for one annotation. */
export type OverlayTone = 'info' | 'accent' | 'success' | 'warning' | 'danger'

/** Color scheme preference of the overlay renderer. */
export type OverlayTheme = 'light' | 'dark' | 'system'

/** One point in virtual-screen display coordinates. */
export interface OverlayPoint {
  readonly x: number
  readonly y: number
}

/** One rectangle in virtual-screen display coordinates. */
export interface OverlayRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Highlight rectangle drawn around a target window region. */
export interface OverlayHighlight {
  readonly id: string
  readonly rect: OverlayRect
  readonly label?: string
  readonly tone?: OverlayTone
}

/** Transient click ripple at a pointer location. */
export interface OverlayRipple {
  readonly id: string
  readonly x: number
  readonly y: number
  /** Epoch milliseconds when the ripple started; omitted ripples render as static rings. */
  readonly at?: number
  readonly tone?: OverlayTone
}

/** Floating status pill with a short status line. */
export interface OverlayStatusPill {
  readonly id: string
  readonly text: string
  readonly tone?: OverlayTone
  readonly x?: number
  readonly y?: number
}

/** Pointer dot, line, or arrow annotation. */
export interface OverlayPointer {
  readonly id: string
  readonly kind: 'arrow' | 'line' | 'dot'
  readonly from?: OverlayPoint
  readonly to: OverlayPoint
  readonly label?: string
  readonly tone?: OverlayTone
}

/** Numbered step callout anchored to a rectangle or point. */
export interface OverlayCallout {
  readonly id: string
  readonly index: number
  readonly text: string
  readonly rect?: OverlayRect
  readonly at?: OverlayPoint
}

/** One freeform visual guide step. */
export interface OverlayGuideStep {
  readonly id: string
  readonly text: string
  readonly detail?: string
  readonly rect?: OverlayRect
  readonly done?: boolean
}

/** Overlay state accepted by `show` and merged by `update`. */
export interface DesktopOverlayStateInput {
  readonly visible?: boolean
  readonly sessionId?: string
  readonly phase?: string
  readonly statusText?: string
  readonly theme?: OverlayTheme
  readonly paused?: boolean
  readonly takeover?: boolean
  readonly stopped?: boolean
  readonly highlights?: readonly OverlayHighlight[]
  readonly ripples?: readonly OverlayRipple[]
  readonly pills?: readonly OverlayStatusPill[]
  readonly pointers?: readonly OverlayPointer[]
  readonly callouts?: readonly OverlayCallout[]
  readonly guides?: readonly OverlayGuideStep[]
}

/** Merge patch accepted by `update`; visibility is owned by `show` and `hide`. */
export type DesktopOverlayUpdate = Omit<DesktopOverlayStateInput, 'visible'>

/** Complete normalized overlay state kept by main and serialized to both renderer windows. */
export interface DesktopOverlayState {
  readonly visible: boolean
  readonly sessionId?: string
  readonly phase: string
  readonly statusText: string
  readonly theme: OverlayTheme
  readonly paused: boolean
  readonly takeover: boolean
  readonly stopped: boolean
  readonly highlights: readonly OverlayHighlight[]
  readonly ripples: readonly OverlayRipple[]
  readonly pills: readonly OverlayStatusPill[]
  readonly pointers: readonly OverlayPointer[]
  readonly callouts: readonly OverlayCallout[]
  readonly guides: readonly OverlayGuideStep[]
}

/** Control action emitted by the overlay bar or the double-Escape guard. */
export type DesktopOverlayControlKind = 'pause' | 'resume' | 'takeover' | 'stop' | 'emergency-stop'

/** Control actions a control-bar button may send; emergency stop is reserved for the shortcut guard. */
export type DesktopOverlayBarControlKind = Exclude<DesktopOverlayControlKind, 'emergency-stop'>

/** Origin of one overlay control event. */
export type DesktopOverlayControlSource = 'control-bar' | 'double-escape'

/** Typed control feedback delivered to the renderer. */
export interface DesktopOverlayControlEvent {
  readonly kind: DesktopOverlayControlKind
  readonly source: DesktopOverlayControlSource
  readonly at: number
  readonly paused: boolean
  readonly takeover: boolean
  readonly stopped: boolean
  readonly sessionId?: string
}

/** IPC channel names kept private to the desktop application bundle. */
export const DESKTOP_IPC = {
  fileSave: 'dsh-desktop:file-save',
  clipboardImageRead: 'dsh-desktop:clipboard-image-read',
  shortcutsInput: 'dsh-desktop:shortcuts-input',
  shortcutsCloseWindow: 'dsh-desktop:shortcuts-close-window',
  shortcutsGet: 'dsh-desktop:shortcuts-get',
  shortcutsEdit: 'dsh-desktop:shortcuts-edit',
  shortcutsChanged: 'dsh-desktop:shortcuts-changed',
  shortcutsRecording: 'dsh-desktop:shortcuts-recording',
  boot: 'dsh-desktop:boot',
  enterWorkspace: 'dsh-desktop:enter-workspace',
  /** The main window was just shown after being hidden: the page plays its launch intro from the start. */
  playIntro: 'dsh-desktop:play-intro',
  onboardingActive: 'dsh-desktop:onboarding-active',
  onboardingApiKey: 'dsh-desktop:onboarding-api-key',
  bootFailed: 'dsh-desktop:boot-failed',
  browserAcquire: 'dsh-desktop:browser-acquire',
  browserRelease: 'dsh-desktop:browser-release',
  browserOpenRequested: 'dsh-desktop:browser-open-requested',
  directoryPick: 'dsh-desktop:directory-pick',
  fileDragPrepare: 'dsh-desktop:file-drag-prepare',
  fileDragCancel: 'dsh-desktop:file-drag-cancel',
  fileDragStart: 'dsh-desktop:file-drag-start',
  fileDragRelease: 'dsh-desktop:file-drag-release',
  deviceInfo: 'dsh-desktop:device-info',
  localeBootstrap: 'dsh-desktop:locale-bootstrap',
  localeChanged: 'dsh-desktop:locale-changed',
  updatesChannelGet: 'dsh-desktop:updates-channel-get',
  updatesChannelSet: 'dsh-desktop:updates-channel-set',
  updatesChannelUnlock: 'dsh-desktop:updates-channel-unlock',
  updatesChannelChanged: 'dsh-desktop:updates-channel-changed',
  updatesStatus: 'dsh-desktop:updates-status',
  updatesOpen: 'dsh-desktop:updates-open',
  updatesPresentation: 'dsh-desktop:updates-presentation',
  nativeThemeSet: 'dsh-desktop:native-theme-set',
  windowFullscreen: 'dsh-desktop:window-fullscreen',
  windowsAppearance: 'dsh-desktop:windows-appearance',
  linuxMaximized: 'dsh-desktop:linux-maximized',
  linuxCaption: 'dsh-desktop:linux-caption',
  windowsMenu: 'dsh-desktop:windows-menu',
  terminalSelectAll: 'dsh-desktop:terminal-select-all',
  sharedTexture: 'dsh-desktop:shared-texture',
  sharedTextureImported: 'dsh-desktop:shared-texture-imported',
  sharedTextureReleased: 'dsh-desktop:shared-texture-released',
  globalDictationToggle: 'dsh-desktop:global-dictation-toggle',
  globalDictationStatus: 'dsh-desktop:global-dictation-status',
  globalDictationPaste: 'dsh-desktop:global-dictation-paste',
  globalDictationSetShortcut: 'dsh-desktop:global-dictation-set-shortcut',
  overlayShow: 'dsh-desktop:overlay-show',
  overlayUpdate: 'dsh-desktop:overlay-update',
  overlayHide: 'dsh-desktop:overlay-hide',
  overlayControl: 'dsh-desktop:overlay-control',
  overlayControlBar: 'dsh-desktop:overlay-control-bar',
} as const

/** Desktop release update state rendered by desktop-owned UI. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable' | 'fullscreen-timeout'

export interface DesktopUpdateState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials; hidden until expanded. */
  readonly technicalDetails?: string
  readonly percent?: number
  readonly failedOperation?: 'check' | 'download' | 'install' | 'configuration'
  /** Main-owned preparation cause; UI wording is selected by the active locale. */
  readonly preparationFailure?: DesktopUpdatePreparationFailureKind
  /** Current filesystem failure, independent of previous cache cleanup attempts. */
  readonly downloadFailure?: 'space' | 'permission' | 'busy'
}

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'configuration'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** Semantic status content; actions open main-process confirmation dialogs only. */
export interface DesktopUpdatePresentation {
  readonly phase: DesktopUpdateState['phase']
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
  readonly configurationError?: DesktopChannelState['error']
}

/** Product documents cannot supply update versions, package URLs, or installation authorization. */
/** What the main process asks the app window to do for desktop-wide dictation. */
export type DesktopDictationCommand = 'start' | 'stop' | 'cancel'

/** Dictation into whatever app has focus: the window records and transcribes, the main process pastes. */
export interface DesktopGlobalDictationApi {
  /**
   * Follow the shortcut's start, stop and cancel commands.
   * @param listener - called with each command.
   * @returns unsubscribe.
   */
  subscribe(listener: (command: DesktopDictationCommand) => void): () => void
  /**
   * Paste a finished transcript into the app that has focus, restoring the clipboard afterwards.
   * @param text - the transcript.
   * @returns whether anything was pasted.
   */
  paste(text: string): Promise<boolean>
  /**
   * Show the floating dictation indicator's state.
   * @param state - the phase to show.
   * @param detail - optional short text, such as an error.
   */
  status(state: 'idle' | 'listening' | 'transcribing' | 'error', detail?: string): void
}

/** Click-through native visual overlay driven by the Web UI and Live talk collaboration. */
export interface DesktopOverlayApi {
  /**
   * Show the overlay with the given bounded state.
   * @param state - initial overlay state and annotations.
   * @returns after main accepted and applied the state.
   */
  show(state: DesktopOverlayStateInput): Promise<void>
  /** Hide both overlay windows without discarding annotations. */
  hide(): Promise<void>
  /**
   * Merge a bounded state patch into the visible overlay.
   * @param patch - fields to replace; visibility is owned by `show` and `hide`.
   * @returns after main accepted and applied the patch.
   */
  update(patch: DesktopOverlayUpdate): Promise<void>
  /**
   * Subscribe to control-bar and double-Escape feedback (pause, resume, takeover, stop, emergency-stop).
   * @param listener - receives each validated control event.
   * @returns unsubscribe.
   */
  subscribeControl(listener: (event: DesktopOverlayControlEvent) => void): () => void
}

export interface DshDesktopProductApi {
  readonly globalDictation: DesktopGlobalDictationApi
  readonly overlay: DesktopOverlayApi
  readonly fileActions: DesktopFileActions
  readonly protocolVersion: 1
  readonly browser: DesktopBrowserBridge
  readonly fileDrag: DesktopFileDrag
  readonly keyboard: DesktopKeyboardApi
  readonly shortcuts: DesktopShortcutsApi
  /**
   * Local machine description for the feedback questionnaire.
   * @returns `name=value` fields separated by `; `, with no hostname, user name, or serial number.
   */
  deviceInfo(): Promise<string>
  /**
   * Textures the Desktop Host presents in this window; see {@link SharedTextureClientExport}. Desktop-internal: frame
   * forwarding consumes it for the document's whole life, so plugins use frame forwarding instead.
   */
  readonly textures: SharedTextureClientExport
  readonly updates: {
    readonly channels: DesktopChannelBridge
    status(): Promise<DesktopUpdatePresentation>
    open(): Promise<void>
    subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
  }
}

/** Scheme of Desktop-owned application documents. */
export const SCHEME = 'dsh-app'

/**
 * Reject IPC outside the allowed Desktop document origins.
 * @param event - IPC caller whose frame URL supplies the origin.
 * @param hostnames - Desktop document hosts allowed for this operation.
 */
export function assertDesktopSender(event: IpcMainInvokeEvent, hostnames: readonly string[]): void {
  const senderFrame = event.senderFrame
  if (senderFrame === null) throw new Error('dsh desktop: rejected IPC without a sender frame')
  const url = new URL(senderFrame.url)
  if (url.protocol !== `${SCHEME}:` || !hostnames.includes(url.hostname)) {
    throw new Error('dsh desktop: rejected IPC from an unowned renderer')
  }
}
