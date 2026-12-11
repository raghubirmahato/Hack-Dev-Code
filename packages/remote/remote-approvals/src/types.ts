/**
 * Shared types, risk-tier ordering, and configuration contracts for remote approvals.
 * @module @hackdevcode/dsh-remote-approvals/types
 */

/** Ordered risk tiers used to cap which waiting tool calls may be approved remotely. */
export type RiskTier = 'low' | 'medium' | 'high' | 'critical'

/** Ordered risk tiers from lowest to highest risk. */
export const RISK_TIER_ORDER: readonly RiskTier[] = ['low', 'medium', 'high', 'critical'] as const

/**
 * Return the zero-based numeric rank of a {@link RiskTier}.
 * @param tier - risk tier to rank.
 * @returns integer rank where `0` is `low` and `3` is `critical`.
 */
export function riskTierRank(tier: RiskTier): number {
  return RISK_TIER_ORDER.indexOf(tier)
}

/**
 * Check whether a call at `tier` is within the configured `maxTier` cap.
 * @param tier - risk tier of the waiting tool call.
 * @param maxTier - highest risk tier allowed for remote approval.
 * @returns `true` when `tier` is less than or equal to `maxTier`.
 */
export function isRiskTierAllowed(tier: RiskTier, maxTier: RiskTier): boolean {
  const tierRank = riskTierRank(tier)
  const maxRank = riskTierRank(maxTier)
  if (tierRank < 0 || maxRank < 0) return false
  return tierRank <= maxRank
}

/** Browser Web Push encryption keys associated with a subscription. */
export interface PushSubscriptionKeys {
  /** Client ECDH P-256 public key (base64url). */
  readonly p256dh: string
  /** Client authentication secret (base64url). */
  readonly auth: string
}

/** Standard browser PushSubscription descriptor stored per paired device. */
export interface PushSubscription {
  /** Browser push service endpoint URL (called directly without any custom relay). */
  readonly endpoint: string
  /** Browser-provided encryption keys for the subscription. */
  readonly keys: PushSubscriptionKeys
  /** Optional subscription expiration epoch in milliseconds. */
  readonly expirationTime?: number | null
}

/** Persisted P-256 VAPID key pair used to sign Web Push requests (RFC 8292). */
export interface VapidKeyPair {
  /** Base64url-encoded 65-byte uncompressed P-256 public key (`applicationServerKey`). */
  readonly publicKey: string
  /** PKCS#8 PEM-encoded P-256 private key used for ES256 JWT signatures. */
  readonly privateKeyPem: string
}

/** Persisted record of a paired remote device. */
export interface PairedDevice {
  /** Unique identifier assigned when the device completed pairing. */
  readonly deviceId: string
  /** Human-readable device label supplied during pairing. */
  readonly name: string
  /** Lowercase hex SHA-256 hash of the device bearer secret (never stored in plaintext). */
  readonly tokenHash: string
  /** ISO-8601 UTC timestamp when pairing completed. */
  readonly pairedAt: string
  /** Whether this device is currently allowed to submit remote decisions. */
  readonly allowlisted: boolean
  /** Optional browser Web Push subscription for receiving remote notifications. */
  readonly pushSubscription?: PushSubscription
}

/** Safe public view of a paired device omitting its secret token hash. */
export type PairedDeviceSummary = Omit<PairedDevice, 'tokenHash'>

/** Short-lived one-time pairing code issued locally by the Host. */
export interface PairingCode {
  /** High-entropy single-use code to enter on the remote device. */
  readonly code: string
  /** ISO-8601 UTC timestamp after which the code is rejected. */
  readonly expiresAt: string
}

/** Input supplied by a remote device to finish pairing. */
export interface CompletePairingInput {
  /** Single-use pairing code issued by {@link RemoteApprovalsService.createPairingCode}. */
  readonly code: string
  /** Human-readable label for the remote device. */
  readonly deviceName: string
  /** Optional browser Web Push subscription to attach to the device. */
  readonly pushSubscription?: PushSubscription
}

/** Result returned once when a remote device completes pairing. */
export interface CompletePairingResult {
  /** Assigned device identifier. */
  readonly deviceId: string
  /** Bearer token returned once; store securely on the paired device. */
  readonly deviceToken: string
  /** Public summary of the newly paired device. */
  readonly device: PairedDeviceSummary
}

/** Decision submitted by a remote device for a pending approval. */
export type ApprovalDecisionKind = 'allow' | 'deny'

/** Parameters describing a waiting tool call that requests remote approval. */
export interface ApprovalRequestInput {
  /** Tool call identifier associated with this approval wait. */
  readonly callId: string
  /** Registered tool name waiting for approval. */
  readonly tool: string
  /** Short, non-secret human-readable summary of the action. */
  readonly summary: string
  /** Assessed risk tier of the waiting tool call. */
  readonly riskTier: RiskTier
  /** Optional Session identifier for grouping notifications. */
  readonly sessionId?: string
  /** Optional timeout in milliseconds before the wait rejects with `REMOTE_APPROVAL_TIMEOUT`. */
  readonly timeoutMs?: number
  /** Optional abort signal cancelling the wait with `REMOTE_APPROVAL_ABORTED`. */
  readonly signal?: AbortSignal
}

/** Read-only snapshot of an approval currently waiting for a decision. */
export interface PendingApprovalSummary {
  /** Unique identifier of this approval request. */
  readonly approvalId: string
  /** Associated tool call identifier. */
  readonly callId: string
  /** Registered tool name. */
  readonly tool: string
  /** Short summary presented to the approver. */
  readonly summary: string
  /** Assessed risk tier of the waiting call. */
  readonly riskTier: RiskTier
  /** Optional Session identifier. */
  readonly sessionId?: string
  /** ISO-8601 UTC timestamp when the wait began. */
  readonly createdAt: string
  /** ISO-8601 UTC timestamp when the wait will time out. */
  readonly expiresAt: string
  /** Whether the configured risk-tier cap allows approving this call remotely. */
  readonly remoteApproveAllowed: boolean
}

/** Decision submission payload authenticated by a paired device bearer token. */
export interface ApprovalDecisionInput {
  /** Identifier of the waiting approval request. */
  readonly approvalId: string
  /** Bearer secret returned to the device when it paired. */
  readonly deviceToken: string
  /** Decision to apply to the waiting tool call. */
  readonly decision: ApprovalDecisionKind
  /** Optional short explanation attached to the decision. */
  readonly reason?: string
}

/** Settled outcome returned when a waiting approval is resolved remotely. */
export interface ApprovalOutcome {
  /** Identifier of the settled approval request. */
  readonly approvalId: string
  /** Associated tool call identifier. */
  readonly callId: string
  /** Decision submitted by the paired device. */
  readonly decision: ApprovalDecisionKind
  /** Identifier of the paired device that made the decision. */
  readonly deviceId: string
  /** Optional reason supplied by the approver. */
  readonly reason?: string
  /** ISO-8601 UTC timestamp when the decision was accepted. */
  readonly decidedAt: string
}

/** Input for sending an informational remote status notification over Web Push. */
export interface StatusNotificationInput {
  /** Notification headline. */
  readonly title: string
  /** Concise non-secret notification body. */
  readonly body: string
  /** Optional Session identifier. */
  readonly sessionId?: string
  /** Optional browser notification deduplication tag. */
  readonly tag?: string
  /** Optional target URL on the user's own tunnel origin. */
  readonly url?: string
}

/** Web Push JSON payload dispatched directly to a browser push endpoint. */
export type WebPushPayload =
  | {
    readonly kind: 'approval_request'
    readonly approvalId: string
    readonly callId: string
    readonly tool: string
    readonly summary: string
    readonly riskTier: RiskTier
    readonly remoteApproveAllowed: boolean
    readonly approvalUrl?: string
    readonly sessionId?: string
    readonly expiresAt: string
  }
  | {
    readonly kind: 'status'
    readonly title: string
    readonly body: string
    readonly sessionId?: string
    readonly tag?: string
    readonly url?: string
    readonly sentAt: string
  }

/** Outbound HTTP request sent directly to a browser Web Push endpoint. */
export interface WebPushRequest {
  /** Browser push service endpoint URL from the device's subscription. */
  readonly endpoint: string
  /** HTTP headers including RFC 8292 `Authorization: vapid t=..., k=...`, `TTL`, and `Urgency`. */
  readonly headers: Readonly<Record<string, string>>
  /** RFC 8291 `aes128gcm`-encrypted body delivered to the transport. */
  readonly body: Uint8Array<ArrayBuffer>
  /** Structured payload mirrored by {@link body}. */
  readonly payload: WebPushPayload
}

/** Response returned by a {@link WebPushTransport}. */
export interface WebPushTransportResponse {
  /** Whether the browser push service accepted the message (2xx). */
  readonly ok: boolean
  /** HTTP status code returned by the push endpoint. */
  readonly status: number
  /** Optional HTTP status reason text. */
  readonly statusText?: string
}

/** Injectable transport that delivers a signed Web Push request directly to the push service. */
export type WebPushTransport = (request: WebPushRequest) => Promise<WebPushTransportResponse>

/** Outcome of attempting Web Push delivery to one paired device. */
export interface WebPushDeliveryResult {
  /** Identifier of the target paired device. */
  readonly deviceId: string
  /** Push endpoint URL called for this device. */
  readonly endpoint: string
  /** Whether the push endpoint accepted the notification. */
  readonly ok: boolean
  /** HTTP status code returned by the push endpoint when a response was received. */
  readonly status?: number
  /** Error message when delivery failed. */
  readonly error?: string
}

/** Current state of the immediate remote-approvals kill switch. */
export interface KillSwitchState {
  /** When `true`, all remote approvals, pairings, and push dispatches are refused immediately. */
  readonly active: boolean
  /** Optional reason recorded when the kill switch was activated. */
  readonly reason?: string
  /** ISO-8601 UTC timestamp when the kill switch was activated. */
  readonly activatedAt?: string
}

/** Persisted state file stored under `<DSH_HOME>/remote-approvals/devices.json`. */
export interface PersistedRemoteApprovalsState {
  /** Schema version for forward-compatible persistence. */
  readonly version: 1
  /** Current kill switch status persisted across restarts. */
  readonly killSwitch: KillSwitchState
  /** Registered paired devices. */
  readonly devices: readonly PairedDevice[]
}

/** Configuration for `@hackdevcode/dsh-remote-approvals`. */
export interface RemoteApprovalsConfig {
  /** Enable remote status notifications and approvals. Defaults to `false` (off by default). */
  readonly enabled?: boolean
  /**
   * User-managed public tunnel base URL reaching this Host (for example Tailscale Funnel,
   * Cloudflare Tunnel, or a reverse proxy). Must be `https://` or loopback `http://`.
   * Hack Dev Code never uses a custom relay.
   */
  readonly publicBaseUrl?: string
  /** Optional override for the base64url uncompressed P-256 VAPID public key. */
  readonly vapidPublicKey?: string
  /** Optional PKCS#8 PEM P-256 private key matching `vapidPublicKey`. */
  readonly vapidPrivateKeyPem?: string
  /** RFC 8292 VAPID contact URI (`mailto:` or `https:`). Defaults to `mailto:remote-approvals@localhost`. */
  readonly vapidSubject?: string
  /**
   * Explicit sender allowlist of paired device IDs. When non-empty, only listed devices may
   * submit decisions; newly paired devices remain disallowed until explicitly added.
   */
  readonly allowlist?: string[]
  /** Highest risk tier that may be approved remotely. Defaults to `'medium'`. */
  readonly maxRemoteRiskTier?: RiskTier
  /**
   * Risk tier given to a tool call that waits for the person's approval and is also sent to paired devices, since an
   * approval request carries no tier of its own. Defaults to `'high'`, which with the default `maxRemoteRiskTier`
   * lets a device deny such a call but not allow it.
   */
  readonly requestRiskTier?: RiskTier
  /** Allow paired devices to submit `'deny'` above `maxRemoteRiskTier` as a fail-safe. Defaults to `true`. */
  readonly allowRemoteDenyAboveCap?: boolean
  /** Maximum remote decisions accepted per device in a 60-second sliding window. Defaults to `20`. */
  readonly maxDecisionsPerMinute?: number
  /** Maximum failed authentication or pairing attempts per source in a 60-second window. Defaults to `5`. */
  readonly maxAuthFailuresPerMinute?: number
  /** Default timeout in milliseconds for waiting approvals. Defaults to `300000` (5 minutes). */
  readonly defaultApprovalTimeoutMs?: number
  /** Default lifetime in milliseconds for single-use pairing codes. Defaults to `300000` (5 minutes). */
  readonly defaultPairingTtlMs?: number
  /** Explicit directory for persisted devices and VAPID keys; defaults to `<DSH_HOME>/remote-approvals`. */
  readonly storageDir?: string
  /** Test seam: overrides the Hack Dev Code home directory when `storageDir` is unset. */
  readonly home?: string
  /** Mount HTTP routes on `webServer` when available. Defaults to `true`. */
  readonly mountHttpRoutes?: boolean
}
