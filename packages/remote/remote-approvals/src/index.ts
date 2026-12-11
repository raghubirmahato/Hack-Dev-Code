/**
 * Opt-in remote status notifications and tool-call approvals over Web Push through the user's own tunnel.
 * @module @hackdevcode/dsh-remote-approvals
 */

import { RemoteApprovalsService } from './service.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    remoteApprovals: RemoteApprovalsService
  }
}

export { RemoteApprovalsService } from './service.ts'
export { RemoteApprovalError, type RemoteApprovalErrorCode } from './errors.ts'
export {
  createVapidAuthorizationHeader,
  DEFAULT_VAPID_EXPIRATION_SECONDS,
  defaultWebPushTransport,
  encryptWebPushPayload,
  generateVapidKeyPair,
  MAX_VAPID_EXPIRATION_SECONDS,
  sendWebPush,
  validatePublicBaseUrl,
  validatePushEndpoint,
  validatePushSubscription,
  validateVapidSubject,
  verifyVapidJwt,
  type SendWebPushOptions,
  type VapidHeaderOptions,
  type VapidVerificationResult,
  type VerifiedVapidClaims,
} from './push.ts'
export {
  constantTimeHashEquals,
  defaultRemoteApprovalsDir,
  generateApprovalId,
  generateDeviceId,
  generateDeviceToken,
  generatePairingCode,
  hashDeviceToken,
  RemoteApprovalsStore,
} from './store.ts'
export {
  isRiskTierAllowed,
  RISK_TIER_ORDER,
  riskTierRank,
  type ApprovalDecisionInput,
  type ApprovalDecisionKind,
  type ApprovalOutcome,
  type ApprovalRequestInput,
  type CompletePairingInput,
  type CompletePairingResult,
  type KillSwitchState,
  type PairedDevice,
  type PairedDeviceSummary,
  type PairingCode,
  type PendingApprovalSummary,
  type PersistedRemoteApprovalsState,
  type PushSubscription,
  type PushSubscriptionKeys,
  type RemoteApprovalsConfig,
  type RiskTier,
  type StatusNotificationInput,
  type VapidKeyPair,
  type WebPushDeliveryResult,
  type WebPushPayload,
  type WebPushRequest,
  type WebPushTransport,
  type WebPushTransportResponse,
} from './types.ts'

export default RemoteApprovalsService
