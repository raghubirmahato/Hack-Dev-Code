/** Client exports for two-way Live talk voice control. */
export {
  classifyLiveCorrection,
  FIRST_AUDIO_TIMEOUT_MS,
  speakableText,
  isStopPhrase,
  LiveTalkController,
  type LiveAudioFrame,
  type LiveCaptureCallbacks,
  type LivePcmPlayer,
  type LiveTalkPorts,
  type LiveTalkState,
} from './controller.ts'
export type {
  LiveTalkFailureReason,
  LiveTalkOutcomeKind,
  LiveTalkOutcomeRequest,
  LiveTalkPhase,
  LiveTalkQueryRequest,
  LiveTalkSessionState,
  LiveTalkToggleRequest,
} from '../types.ts'
