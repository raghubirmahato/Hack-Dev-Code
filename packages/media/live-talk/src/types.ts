/** JSON-safe Remote and client state contracts for two-way Live talk voice control. */
import type { SessionId } from '@hackdevcode/dsh-session/types'

/** Visible composer state while Live talk is active. */
export type LiveTalkPhase = 'idle' | 'listening' | 'thinking' | 'working' | 'speaking'

/** Toggle request activating or deactivating Live talk guidance for one Session. */
export interface LiveTalkToggleRequest {
  readonly sessionId: SessionId
  readonly active: boolean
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
}
