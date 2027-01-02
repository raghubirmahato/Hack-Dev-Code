/** JSON-safe Remote and client state contracts for two-way Live talk voice control. */
import type { SessionId } from '@hackdevcode/dsh-session/types'

/** Visible composer state while Live talk is active. */
export type LiveTalkPhase = 'idle' | 'listening' | 'thinking' | 'working' | 'speaking'

/** Toggle request activating or deactivating Live talk guidance for one Session. */
export interface LiveTalkToggleRequest {
  readonly sessionId: SessionId
  readonly active: boolean
}

/** Request for the loudest computer output during a span, in milliseconds since the epoch. */
export interface LiveTalkOutputPeakRequest {
  readonly sessionId: SessionId
  readonly from: number
  readonly to: number
}

/** The loudest computer output during a span, from 0 to 1, or null where it cannot be read. */
export interface LiveTalkOutputPeak {
  readonly peak: number | null
}

/** Query request checking whether Live talk is active for one Session. */
export interface LiveTalkQueryRequest {
  readonly sessionId: SessionId
}

/** The newest finished assistant reply of a Live talk Session, for the Client to speak. */
export interface LiveTalkReply {
  readonly sessionId: SessionId
  /** Log position of the reply; the Client speaks each position once. */
  readonly seq: number
  /** Plain text of the reply; the Host summarizes long replies when it speaks them. */
  readonly text: string
}

/**
 * What happened: `reply` is a finished answer, `failed` a turn that ended without one, `approval` a tool call that waits
 * for a click on the screen.
 */
export type LiveTalkAnnouncementKind = 'reply' | 'failed' | 'approval'

/** One thing the person has to hear. */
export interface LiveTalkAnnouncement {
  /** Grows with every announcement, also across Host restarts; the Client speaks each id once. */
  readonly id: number
  readonly kind: LiveTalkAnnouncementKind
  /** The reply; empty for the other kinds, whose wording the Client chooses in the person's language. */
  readonly text: string
  /** Why a turn failed, where the person can do something about it: no credit left, or no connection. */
  readonly reason?: 'credit' | 'connection'
}

/** Ask for the announcements after one the Client has already spoken. */
export interface LiveTalkAnnouncementsRequest {
  readonly sessionId: SessionId
  readonly after: number
}

/** Current Host-side Live talk status for one Session. */
export interface LiveTalkSessionState {
  readonly sessionId: SessionId
  readonly active: boolean
}

/** Categorized Live talk turn outcome reported to the Host for V7 self-improvement learning. */
export type LiveTalkOutcomeKind = 'failed' | 'completed-multi-step'

/** Reason a Live talk turn failed or triggered user correction. */
export type LiveTalkFailureReason = 'tool-error' | 'user-correction' | 'user-stop' | 'repeated-request'

/** Outcome report sent from the Client or Host observer after a Live talk turn settles. */
export interface LiveTalkOutcomeRequest {
  readonly sessionId: SessionId
  readonly kind: LiveTalkOutcomeKind
  readonly utterance: string
  readonly reason?: LiveTalkFailureReason
  readonly detail?: string
  readonly toolNames?: readonly string[]
  readonly stepCount?: number
  readonly language?: string
  /** How the utterance entered the conversation: steered into a running turn or queued while idle. */
  readonly deliveryMode?: 'queue' | 'steer'
  /** True when the utterance interrupted or redirected a turn that was already running. */
  readonly interruptedTurn?: boolean
  /** Additional voice correction and learning signals kept for playbook diagnostics. */
  readonly signals?: readonly string[]
}

/** Request for a safe read-only context summary prepared on speech onset before transcription finishes. */
export interface LiveTalkPrefetchRequest {
  readonly sessionId: SessionId
}

/** Safe read-only context summary returned by speculative preflight; never performs input or side effects. */
export interface LiveTalkPrefetchResult {
  readonly readOnly: true
  readonly summary: string
  readonly active: boolean
  readonly at: number
}

/** Visual color role for a Live talk overlay annotation. */
export type LiveTalkOverlayTone = 'info' | 'accent' | 'success' | 'warning' | 'danger'

/** Bounds in virtual-screen DIP coordinates. */
export interface LiveTalkOverlayRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Point in virtual-screen DIP coordinates. */
export interface LiveTalkOverlayPoint {
  readonly x: number
  readonly y: number
}

/** Highlight rectangle drawn around a Computer Use target. */
export interface LiveTalkHighlightAnnotation {
  readonly id: string
  readonly rect: LiveTalkOverlayRect
  readonly label?: string
  readonly tone?: LiveTalkOverlayTone
}

/** Transient click ripple centered at a pointer location. */
export interface LiveTalkRippleAnnotation {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly at?: number
  readonly tone?: LiveTalkOverlayTone
}

/** Pointer dot, line, or arrow annotation. */
export interface LiveTalkPointerAnnotation {
  readonly id: string
  readonly kind: 'arrow' | 'line' | 'dot'
  readonly from?: LiveTalkOverlayPoint
  readonly to: LiveTalkOverlayPoint
  readonly label?: string
  readonly tone?: LiveTalkOverlayTone
}

/** Numbered step callout anchored to a target rectangle or point. */
export interface LiveTalkCalloutAnnotation {
  readonly id: string
  readonly index: number
  readonly text: string
  readonly rect?: LiveTalkOverlayRect
  readonly at?: LiveTalkOverlayPoint
}

/** Floating status pill annotation. */
export interface LiveTalkStatusPillAnnotation {
  readonly id: string
  readonly text: string
  readonly tone?: LiveTalkOverlayTone
  readonly x?: number
  readonly y?: number
}

/** One freeform visual guide step. */
export interface LiveTalkGuideStepAnnotation {
  readonly id: string
  readonly text: string
  readonly detail?: string
  readonly rect?: LiveTalkOverlayRect
  readonly done?: boolean
}

/** Complete bounded annotation set rendered by the desktop overlay. */
export interface LiveTalkOverlayAnnotations {
  readonly highlights: readonly LiveTalkHighlightAnnotation[]
  readonly ripples: readonly LiveTalkRippleAnnotation[]
  readonly pointers: readonly LiveTalkPointerAnnotation[]
  readonly callouts: readonly LiveTalkCalloutAnnotation[]
  readonly pills: readonly LiveTalkStatusPillAnnotation[]
  readonly guides: readonly LiveTalkGuideStepAnnotation[]
}

/** Annotation list names accepted by clear requests. */
export type LiveTalkOverlayAnnotationKind = keyof LiveTalkOverlayAnnotations

/** Partial annotation replacement; omitted lists keep their current entries. */
export interface LiveTalkOverlayAnnotationsPatch {
  readonly highlights?: readonly LiveTalkHighlightAnnotation[]
  readonly ripples?: readonly LiveTalkRippleAnnotation[]
  readonly pointers?: readonly LiveTalkPointerAnnotation[]
  readonly callouts?: readonly LiveTalkCalloutAnnotation[]
  readonly pills?: readonly LiveTalkStatusPillAnnotation[]
  readonly guides?: readonly LiveTalkGuideStepAnnotation[]
}

/** Request replacing any supplied annotation lists and optionally the overlay status line or phase. */
export interface LiveTalkOverlaySetRequest extends LiveTalkOverlayAnnotationsPatch {
  readonly sessionId: SessionId
  /** Status line shown by the desktop overlay; an empty string clears it. */
  readonly statusText?: string
  /** Live talk phase label forwarded for display. */
  readonly phase?: string
}

/** Request clearing selected annotation kinds, or every annotation list when `kinds` is omitted. */
export interface LiveTalkOverlayClearRequest {
  readonly sessionId: SessionId
  readonly kinds?: readonly LiveTalkOverlayAnnotationKind[]
}

/** Overlay control actions accepted from the control bar, double-Escape guard, or Computer Use observers. */
export type LiveTalkOverlayControlAction = 'pause' | 'resume' | 'takeover' | 'stop' | 'emergency-stop'

/** Origin of one overlay control action. */
export type LiveTalkOverlayControlSource = 'control-bar' | 'double-escape' | 'client' | 'fallback' | 'host'

/** Request flipping the observable pause, takeover, or stop gate for one Session. */
export interface LiveTalkOverlayControlRequest {
  readonly sessionId: SessionId
  readonly action: LiveTalkOverlayControlAction
  readonly source?: LiveTalkOverlayControlSource
}

/** Observable control gate consumed by Computer Use before dispatching desktop actions. */
export interface LiveTalkOverlayControlState {
  readonly sessionId: SessionId
  readonly paused: boolean
  readonly takeover: boolean
  readonly stopped: boolean
  readonly reason?: string
  readonly revision: number
  readonly changedAt: number
}

/** Complete synced overlay view polled by the voice-input client and rendered on the desktop. */
export interface LiveTalkOverlaySnapshot {
  readonly sessionId: SessionId
  readonly active: boolean
  readonly revision: number
  readonly phase: string
  readonly statusText?: string
  readonly control: LiveTalkOverlayControlState
  readonly annotations: LiveTalkOverlayAnnotations
  readonly updatedAt: number
  /** Id of the newest announcement, or 0; a larger one than last spoken means there is something to say. */
  readonly announced: number
}

/** Emitted when a Session's overlay control gate changes. */
export interface LiveTalkOverlayControlEvent {
  readonly sessionId: SessionId
  readonly action: LiveTalkOverlayControlAction
  readonly source: LiveTalkOverlayControlSource
  readonly control: LiveTalkOverlayControlState
  readonly at: number
}

/** Bounds or identity of one Computer Use target, matched to the Computer Use observer event shape. */
export interface LiveTalkCuaActionTarget {
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
  readonly windowHandle?: number
  readonly windowTitle?: string
}

/** Computer Use action start or finish event observed by Live talk without importing Computer Use. */
export interface LiveTalkCuaActionEvent {
  readonly tool: string
  readonly phase: 'start' | 'finish'
  readonly at: number
  readonly sessionId?: string
  readonly durationMs?: number
  readonly ok?: boolean
  readonly error?: string
  readonly action?: string
  readonly target?: LiveTalkCuaActionTarget
}

/** Pre-action gate payload checked against the Live talk control gate before a Computer Use action runs. */
export interface LiveTalkCuaBeforeActionEvent {
  readonly tool: string
  readonly action: string
  readonly at: number
  readonly sessionId?: string
  readonly target?: LiveTalkCuaActionTarget
}
