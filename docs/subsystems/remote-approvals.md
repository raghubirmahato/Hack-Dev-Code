# Remote approvals

The services and events this area of Hack Dev Code adds to the Cordis context, generated from the source by `pnpm run gen-cordis-catalog`. The packages themselves are described in their own READMEs under `packages/`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxremoteapprovals--remoteapprovalsservice"></a>

### `ctx.remoteApprovals` — `RemoteApprovalsService`

Opt-in Cordis service providing remote status notifications and tool-call approvals over direct RFC 8292 Web Push through the user's own tunnel (never a custom relay).

```ts cordis-catalog
/**
 * Replace the outbound Web Push transport (for testing or custom HTTP policies).
 * @param transport - transport function invoked with each signed {@link WebPushRequest}.
 */
setTransport(transport: WebPushTransport): void

/**
 * Override the wall-clock function used for pairing expiry, VAPID JWTs, and rate-limit windows.
 * @param clock - function returning current epoch time in milliseconds.
 */
setClock(clock: () => number): void

/**
 * Return the active base64url uncompressed P-256 VAPID public key (`applicationServerKey`).
 * @returns base64url VAPID public key string.
 * @throws {RemoteApprovalError} with `REMOTE_APPROVAL_DISABLED` when the service is disabled.
 */
getVapidPublicKey(): string

/**
 * Return the validated user-managed tunnel base URL, or `undefined` when unset.
 * @returns normalized `publicBaseUrl` or `undefined`.
 */
getPublicBaseUrl(): string | undefined

/**
 * Check whether the immediate kill switch is currently active.
 * @returns `true` when remote approvals and pushes are halted.
 */
isKillSwitchActive(): boolean

/**
 * Return a copy of the current kill-switch state.
 * @returns {@link KillSwitchState}.
 */
getKillSwitchState(): KillSwitchState

/**
 * Immediately activate the kill switch, refusing all remote approvals, pairings, and push
 * notifications and rejecting every currently waiting remote approval.
 * @param reason - optional human-readable reason persisted with the kill-switch state.
 * @returns updated {@link KillSwitchState}.
 */
async activateKillSwitch(reason?: string): Promise<KillSwitchState>

/**
 * Deactivate the kill switch so remote approvals and status notifications may resume.
 * @returns updated {@link KillSwitchState}.
 */
async deactivateKillSwitch(): Promise<KillSwitchState>

/**
 * Issue a short-lived, single-use high-entropy pairing code for attaching a remote device.
 * @param ttlMs - optional lifetime in milliseconds; defaults to `defaultPairingTtlMs`.
 * @returns {@link PairingCode} containing the code and ISO-8601 expiration timestamp.
 */
createPairingCode(ttlMs?: number): PairingCode

/**
 * Validate and consume a one-time pairing code, register the paired device, and return its
 * bearer secret once.
 * @param input - pairing code, device name, and optional browser Web Push subscription.
 * @param sourceKey - optional caller identifier for auth-failure rate limiting.
 * @returns assigned `deviceId`, one-time `deviceToken`, and public device summary.
 */
async completePairing(input: CompletePairingInput, sourceKey: string = 'pairing'): Promise<CompletePairingResult>

/**
 * Attach or refresh the Web Push subscription for an already paired device.
 * @param deviceId - paired device identifier.
 * @param subscription - browser PushSubscription payload.
 * @returns updated public device summary.
 */
async updatePushSubscription(deviceId: string, subscription: PushSubscription): Promise<PairedDeviceSummary>

/**
 * Revoke a paired device so its bearer token is immediately rejected.
 * @param deviceId - identifier of the device to remove.
 * @returns `true` if a device was removed, or `false` if no matching device existed.
 */
async revokeDevice(deviceId: string): Promise<boolean>

/**
 * Add a paired device to the active sender allowlist.
 * @param deviceId - paired device identifier to allow.
 */
async allowDevice(deviceId: string): Promise<void>

/**
 * Remove a paired device from the active sender allowlist without deleting its pairing record.
 * @param deviceId - paired device identifier to disallow.
 */
async disallowDevice(deviceId: string): Promise<void>

/**
 * Determine whether a paired device is currently allowed to submit remote approval decisions.
 * @param deviceId - device identifier to check.
 * @returns `true` when paired and permitted by the sender allowlist.
 */
isDeviceAllowed(deviceId: string): boolean

/**
 * List all paired devices without exposing token hashes.
 * @returns array of {@link PairedDeviceSummary}.
 */
listDevices(): PairedDeviceSummary[]

/**
 * List all currently waiting approval requests.
 * @returns array of {@link PendingApprovalSummary}.
 */
listPendingApprovals(): PendingApprovalSummary[]

/**
 * Register a waiting tool-call approval, dispatch Web Push notifications to allowlisted paired
 * devices, and wait until a valid remote decision arrives, the timeout elapses, the signal
 * aborts, or the kill switch activates.
 * @param input - tool call metadata, risk tier, and optional timeout or abort signal.
 * @returns promise resolving with the accepted {@link ApprovalOutcome}.
 */
requestApproval(input: ApprovalRequestInput): Promise<ApprovalOutcome>

/**
 * Authenticate a paired device bearer token, enforce the allowlist, rate limit, kill switch,
 * and risk-tier cap, and resume the matching waiting approval request.
 * @param input - approval identifier, bearer device token, decision, and optional reason.
 * @param sourceKey - optional caller source key for auth-failure rate limiting.
 * @returns settled {@link ApprovalOutcome}.
 */
submitDecision(input: ApprovalDecisionInput, sourceKey: string = 'default'): ApprovalOutcome

/**
 * Send a signed Web Push status notification directly to every allowlisted paired device that
 * has a registered push subscription.
 * @param input - status title, body, and optional session/tag/url metadata.
 * @returns per-device {@link WebPushDeliveryResult} outcomes.
 */
async sendStatusNotification(input: StatusNotificationInput): Promise<WebPushDeliveryResult[]>

/**
 * Wait until all queued storage writes have flushed to disk.
 */
async flush(): Promise<void>
```

Types: [ApprovalOutcome](approval.md)

Source: [`packages/remote/remote-approvals/src/service.ts`](../../packages/remote/remote-approvals/src/service.ts)
<!-- END GENERATED cordis-surface -->
