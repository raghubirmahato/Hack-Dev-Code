/**
 * Core Cordis service implementing opt-in remote status notifications and tool-call approvals.
 * @module @hackdevcode/dsh-remote-approvals/service
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service, type Events } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-host-webserver'
import type { ApprovalOutcome as UserApprovalOutcome } from '@hackdevcode/dsh-user-approval'
import { DEVICE_PAGE_HTML, DEVICE_PAGE_SCRIPT, DEVICE_SERVICE_WORKER } from './device-page.ts'
import { RemoteApprovalError, type RemoteApprovalErrorCode } from './errors.ts'
import {
  defaultWebPushTransport,
  sendWebPush,
  validatePublicBaseUrl,
  validatePushSubscription,
  validateVapidSubject,
} from './push.ts'
import {
  constantTimeHashEquals,
  defaultRemoteApprovalsDir,
  generateApprovalId,
  generateDeviceId,
  generateDeviceToken,
  generatePairingCode,
  hashDeviceToken,
  RemoteApprovalsStore,
} from './store.ts'
import {
  isRiskTierAllowed,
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
  type PushSubscription,
  type RemoteApprovalsConfig,
  type RiskTier,
  type StatusNotificationInput,
  type VapidKeyPair,
  type WebPushDeliveryResult,
  type WebPushPayload,
  type WebPushTransport,
} from './types.ts'

const DEFAULT_MAX_REMOTE_RISK_TIER: RiskTier = 'medium'
const DEFAULT_MAX_DECISIONS_PER_MINUTE = 20
const DEFAULT_MAX_AUTH_FAILURES_PER_MINUTE = 5
const DEFAULT_APPROVAL_TIMEOUT_MS = 300_000
const DEFAULT_PAIRING_TTL_MS = 300_000
const DEFAULT_VAPID_SUBJECT = 'mailto:remote-approvals@localhost'
const RATE_LIMIT_WINDOW_MS = 60_000
const MAX_HTTP_BODY_BYTES = 65_536

/** Refusal thrown when the sliding-window auth-failure limiter blocks a caller or device. */
function tooManyAuthFailures(): RemoteApprovalError {
  return new RemoteApprovalError(
    'Too many failed remote-approval authentication attempts; try again later.',
    'REMOTE_APPROVAL_RATE_LIMITED',
  )
}

interface PendingApprovalRecord {
  readonly approvalId: string
  readonly callId: string
  readonly tool: string
  readonly summary: string
  readonly riskTier: RiskTier
  readonly sessionId?: string
  readonly createdAt: string
  readonly expiresAt: string
  readonly remoteApproveAllowed: boolean
  readonly resolve: (outcome: ApprovalOutcome) => void
  readonly reject: (error: RemoteApprovalError) => void
  readonly cleanup: () => void
}

interface ActivePairingCode {
  readonly code: string
  readonly expiresAtMs: number
}

/** Sliding-window rate limiter keyed by device or caller source with bounded memory cleanup. */
class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>()
  private lastSweepMs = 0

  constructor(
    private readonly maxEvents: number,
    private readonly windowMs: number,
    private readonly getNow: () => number,
    private readonly maxBuckets = 4096,
  ) {}

  get bucketCount(): number {
    return this.buckets.size
  }

  sweep(now = this.getNow()): void {
    const cutoff = now - this.windowMs
    for (const [key, timestamps] of this.buckets) {
      const kept = timestamps.filter(ts => ts > cutoff)
      if (kept.length === 0) this.buckets.delete(key)
      else this.buckets.set(key, kept)
    }
    this.lastSweepMs = now
  }

  private maybeSweep(now: number): void {
    if (this.buckets.size === 0) return
    if (now - this.lastSweepMs >= this.windowMs || this.buckets.size >= this.maxBuckets) {
      this.sweep(now)
    }
    while (this.buckets.size >= this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value
      if (oldestKey === undefined) break
      this.buckets.delete(oldestKey)
    }
  }

  private prune(key: string, now: number): number[] {
    const cutoff = now - this.windowMs
    const existing = this.buckets.get(key)
    if (existing === undefined) return []
    const kept = existing.filter(timestamp => timestamp > cutoff)
    if (kept.length === 0) this.buckets.delete(key)
    else this.buckets.set(key, kept)
    return kept
  }

  isExceeded(key: string): boolean {
    const now = this.getNow()
    return this.prune(key, now).length >= this.maxEvents
  }

  record(key: string): void {
    const now = this.getNow()
    this.maybeSweep(now)
    const kept = this.prune(key, now)
    kept.push(now)
    this.buckets.set(key, kept)
  }

  consume(key: string): boolean {
    const now = this.getNow()
    this.maybeSweep(now)
    const kept = this.prune(key, now)
    if (kept.length >= this.maxEvents) return false
    kept.push(now)
    this.buckets.set(key, kept)
    return true
  }

  clear(): void {
    this.buckets.clear()
    this.lastSweepMs = 0
  }
}

function toDeviceSummary(device: PairedDevice): PairedDeviceSummary {
  const { tokenHash: _omitted, ...summary } = device
  return summary
}

function toPendingSummary(pending: PendingApprovalRecord): PendingApprovalSummary {
  return {
    approvalId: pending.approvalId,
    callId: pending.callId,
    tool: pending.tool,
    summary: pending.summary,
    riskTier: pending.riskTier,
    ...(pending.sessionId === undefined ? {} : { sessionId: pending.sessionId }),
    createdAt: pending.createdAt,
    expiresAt: pending.expiresAt,
    remoteApproveAllowed: pending.remoteApproveAllowed,
  }
}

function statusCodeForError(code: RemoteApprovalErrorCode): number {
  switch (code) {
    case 'REMOTE_APPROVAL_UNAUTHORIZED':
    case 'REMOTE_APPROVAL_INVALID_PAIRING_CODE':
      return 401
    case 'REMOTE_APPROVAL_FORBIDDEN':
    case 'REMOTE_APPROVAL_RISK_EXCEEDED':
      return 403
    case 'REMOTE_APPROVAL_NOT_FOUND':
      return 404
    case 'REMOTE_APPROVAL_RATE_LIMITED':
      return 429
    case 'REMOTE_APPROVAL_DISABLED':
    case 'REMOTE_APPROVAL_KILL_SWITCH':
      return 503
    case 'REMOTE_APPROVAL_INVALID_CONFIG':
      return 400
    case 'REMOTE_APPROVAL_PAYLOAD_TOO_LARGE':
      return 413
    case 'REMOTE_APPROVAL_TIMEOUT':
      return 408
    case 'REMOTE_APPROVAL_ABORTED':
      return 409
    case 'REMOTE_APPROVAL_PUSH_FAILED':
    case 'REMOTE_APPROVAL_STORAGE_ERROR':
      return 500
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
  })
  res.end(payload)
}

function sendErrorResponse(res: ServerResponse, error: unknown): void {
  if (error instanceof RemoteApprovalError) {
    sendJson(res, statusCodeForError(error.code), {
      error: { code: error.code, message: error.message },
    })
    return
  }
  sendJson(res, 500, {
    error: { code: 'REMOTE_APPROVAL_INTERNAL_ERROR', message: 'Internal remote-approvals error.' },
  })
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const rawLength = req.headers['content-length']
  if (typeof rawLength === 'string') {
    const declared = Number(rawLength)
    if (Number.isFinite(declared) && declared > MAX_HTTP_BODY_BYTES) {
      req.resume()
      throw new RemoteApprovalError('Request body exceeds maximum allowed size.', 'REMOTE_APPROVAL_PAYLOAD_TOO_LARGE')
    }
  }
  const chunks: Buffer[] = []
  let total = 0
  for await (const rawChunk of req) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(String(rawChunk), 'utf8')
    total += chunk.length
    if (total > MAX_HTTP_BODY_BYTES) {
      req.resume()
      throw new RemoteApprovalError('Request body exceeds maximum allowed size.', 'REMOTE_APPROVAL_PAYLOAD_TOO_LARGE')
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new RemoteApprovalError('Request body must be valid JSON.', 'REMOTE_APPROVAL_INVALID_CONFIG', { cause: error })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new RemoteApprovalError('Request body must be a JSON object.', 'REMOTE_APPROVAL_INVALID_CONFIG')
  }
  return parsed as Record<string, unknown>
}

function parseBearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization
  if (typeof header !== 'string') return undefined
  const match = /^Bearer\s+(\S+)$/iu.exec(header.trim())
  return match?.[1]
}

function parseHttpPushSubscription(raw: unknown): PushSubscription | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RemoteApprovalError('pushSubscription must be an object.', 'REMOTE_APPROVAL_INVALID_CONFIG')
  }
  const record = raw as Record<string, unknown>
  const keys = record.keys
  if (typeof record.endpoint !== 'string' || typeof keys !== 'object' || keys === null || Array.isArray(keys)) {
    throw new RemoteApprovalError('pushSubscription requires endpoint and keys.', 'REMOTE_APPROVAL_INVALID_CONFIG')
  }
  const keyRecord = keys as Record<string, unknown>
  if (typeof keyRecord.p256dh !== 'string' || typeof keyRecord.auth !== 'string') {
    throw new RemoteApprovalError('pushSubscription.keys requires p256dh and auth strings.', 'REMOTE_APPROVAL_INVALID_CONFIG')
  }
  const exp = record.expirationTime
  if (exp !== undefined && exp !== null && typeof exp !== 'number') {
    throw new RemoteApprovalError('pushSubscription.expirationTime must be a number or null.', 'REMOTE_APPROVAL_INVALID_CONFIG')
  }
  return {
    endpoint: record.endpoint,
    keys: {
      p256dh: keyRecord.p256dh,
      auth: keyRecord.auth,
    },
    ...(exp === undefined ? {} : { expirationTime: exp }),
  }
}

/**
 * Opt-in Cordis service providing remote status notifications and tool-call approvals
 * over direct RFC 8292 Web Push through the user's own tunnel (never a custom relay).
 */
export class RemoteApprovalsService extends Service {
  /** Plugin configuration schema. */
  static Config: z<RemoteApprovalsConfig> = z.object({
    enabled: z.boolean().default(false).description('Enable remote status notifications and approvals (off by default).'),
    publicBaseUrl: z.string().description('User-managed https:// (or loopback http://) tunnel base URL reaching this Host; no custom relay is used.'),
    vapidPublicKey: z.string().description('Optional base64url uncompressed P-256 VAPID public key override; auto-generated when omitted.'),
    vapidPrivateKeyPem: z.string().description('Optional PKCS#8 PEM P-256 VAPID private key matching vapidPublicKey.'),
    vapidSubject: z.string().default(DEFAULT_VAPID_SUBJECT).description('RFC 8292 VAPID contact URI (mailto: or https:).'),
    allowlist: z.array(z.string()).default([]).description('Explicit allowlist of paired device IDs permitted to submit remote decisions.'),
    maxRemoteRiskTier: z.union([
      z.const('low'),
      z.const('medium'),
      z.const('high'),
      z.const('critical'),
    ]).default(DEFAULT_MAX_REMOTE_RISK_TIER).description('Highest risk tier eligible for remote approval; higher tiers must be approved locally.'),
    requestRiskTier: z.union([
      z.const('low'),
      z.const('medium'),
      z.const('high'),
      z.const('critical'),
    ]).default('high').description('Risk tier given to a call waiting for approval when it is also sent to paired devices.'),
    allowRemoteDenyAboveCap: z.boolean().default(true).description('Allow paired devices to deny calls above maxRemoteRiskTier as a fail-safe.'),
    maxDecisionsPerMinute: z.number().min(1).max(600).default(DEFAULT_MAX_DECISIONS_PER_MINUTE).description('Maximum remote approval decisions accepted per device in a 60-second sliding window.'),
    maxAuthFailuresPerMinute: z.number().min(1).max(120).default(DEFAULT_MAX_AUTH_FAILURES_PER_MINUTE).description('Maximum failed pairing or unauthenticated bearer-token attempts per caller source, and failed authenticated-device checks per device, in a 60-second sliding window.'),
    defaultApprovalTimeoutMs: z.number().min(1_000).max(86_400_000).default(DEFAULT_APPROVAL_TIMEOUT_MS).description('Default timeout in milliseconds for pending remote approval waits.'),
    defaultPairingTtlMs: z.number().min(5_000).max(3_600_000).default(DEFAULT_PAIRING_TTL_MS).description('Default lifetime in milliseconds for single-use device pairing codes.'),
    storageDir: z.string().description('Explicit directory for persisted devices and VAPID keys; defaults to <DSH_HOME>/remote-approvals.'),
    home: z.string().description('Test seam: overrides the Hack Dev Code home directory when storageDir is unset.'),
    mountHttpRoutes: z.boolean().default(true).description('Mount /remote-approvals/* HTTP routes when webServer is available.'),
  })

  /** Whether remote approvals are enabled by configuration. */
  readonly enabled: boolean
  /** Highest risk tier permitted for remote approval. */
  readonly maxRemoteRiskTier: RiskTier
  /** Risk tier of a tool call that waits for approval and is also sent to paired devices. */
  readonly requestRiskTier: RiskTier
  /** Whether paired devices may deny waiting calls above {@link maxRemoteRiskTier}. */
  readonly allowRemoteDenyAboveCap: boolean
  /** Storage directory used for devices and VAPID keys. */
  readonly storageDir: string

  private readonly config: RemoteApprovalsConfig
  private readonly store: RemoteApprovalsStore
  private readonly maxDecisionsPerMinute: number
  private readonly maxAuthFailuresPerMinute: number
  private readonly defaultApprovalTimeoutMs: number
  private readonly defaultPairingTtlMs: number
  private readonly devices = new Map<string, PairedDevice>()
  private readonly explicitAllowlist: Set<string> | undefined
  private readonly pairingCodes = new Map<string, ActivePairingCode>()
  private readonly pending = new Map<string, PendingApprovalRecord>()
  private readonly decisionLimiter: SlidingWindowLimiter
  private readonly authFailureLimiter: SlidingWindowLimiter

  private publicBaseUrl: string | undefined
  private vapidSubject: string = DEFAULT_VAPID_SUBJECT
  private vapidKeys: VapidKeyPair | undefined
  private killSwitch: KillSwitchState = { active: false }
  private transport: WebPushTransport = defaultWebPushTransport
  private now: () => number = () => Date.now()

  /**
   * Construct the remote-approvals service.
   * @param ctx - Host Cordis context.
   * @param config - remote-approvals plugin configuration.
   */
  constructor(ctx: Context, config: RemoteApprovalsConfig = {}) {
    super(ctx, 'remoteApprovals')
    this.config = config
    this.enabled = config.enabled === true
    this.maxRemoteRiskTier = config.maxRemoteRiskTier ?? DEFAULT_MAX_REMOTE_RISK_TIER
    this.requestRiskTier = config.requestRiskTier ?? 'high'
    this.allowRemoteDenyAboveCap = config.allowRemoteDenyAboveCap ?? true
    this.maxDecisionsPerMinute = config.maxDecisionsPerMinute ?? DEFAULT_MAX_DECISIONS_PER_MINUTE
    this.maxAuthFailuresPerMinute = config.maxAuthFailuresPerMinute ?? DEFAULT_MAX_AUTH_FAILURES_PER_MINUTE
    this.defaultApprovalTimeoutMs = config.defaultApprovalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS
    this.defaultPairingTtlMs = config.defaultPairingTtlMs ?? DEFAULT_PAIRING_TTL_MS
    this.storageDir = config.storageDir !== undefined && config.storageDir.trim() !== ''
      ? config.storageDir
      : defaultRemoteApprovalsDir(config.home)
    this.store = new RemoteApprovalsStore(this.storageDir)

    const configuredAllowlist = config.allowlist?.filter(id => id.trim() !== '') ?? []
    this.explicitAllowlist = configuredAllowlist.length > 0 ? new Set(configuredAllowlist) : undefined

    this.decisionLimiter = new SlidingWindowLimiter(
      this.maxDecisionsPerMinute,
      RATE_LIMIT_WINDOW_MS,
      () => this.now(),
    )
    this.authFailureLimiter = new SlidingWindowLimiter(
      this.maxAuthFailuresPerMinute,
      RATE_LIMIT_WINDOW_MS,
      () => this.now(),
    )
  }

  /**
   * Initialize storage, VAPID keys, and optional HTTP routes when enabled.
   */
  protected async [Service.init](): Promise<void> {
    if (!this.enabled) return

    if (this.config.publicBaseUrl !== undefined && this.config.publicBaseUrl.trim() !== '') {
      this.publicBaseUrl = validatePublicBaseUrl(this.config.publicBaseUrl)
    }
    this.vapidSubject = validateVapidSubject(this.config.vapidSubject ?? DEFAULT_VAPID_SUBJECT)

    const persisted = await this.store.loadState()
    this.killSwitch = persisted.killSwitch
    this.devices.clear()
    for (const device of persisted.devices) {
      this.devices.set(device.deviceId, device)
    }
    this.vapidKeys = await this.store.ensureVapidKeys(
      this.config.vapidPublicKey,
      this.config.vapidPrivateKeyPem,
    )

    if (this.config.mountHttpRoutes !== false) {
      this.mountWebRoutes()
    }
    // Join the approval answerers: a call waiting for the person is also sent to paired devices.
    this.ctx.on('approval/request', (req, next) => this.answerApproval(req, next))

    this.ctx.effect(() => async () => {
      this.pairingCodes.clear()
      this.cancelAllPending('REMOTE_APPROVAL_ABORTED', 'Remote approvals service is shutting down.')
      await this.store.flush()
    }, 'remote-approvals: dispose')
  }

  /**
   * Replace the outbound Web Push transport (for testing or custom HTTP policies).
   * @param transport - transport function invoked with each signed {@link WebPushRequest}.
   */
  setTransport(transport: WebPushTransport): void {
    this.transport = transport
  }

  /**
   * Override the wall-clock function used for pairing expiry, VAPID JWTs, and rate-limit windows.
   * @param clock - function returning current epoch time in milliseconds.
   */
  setClock(clock: () => number): void {
    this.now = clock
  }

  /**
   * Return the active base64url uncompressed P-256 VAPID public key (`applicationServerKey`).
   * @returns base64url VAPID public key string.
   * @throws {RemoteApprovalError} with `REMOTE_APPROVAL_DISABLED` when the service is disabled.
   */
  getVapidPublicKey(): string {
    this.assertEnabled()
    if (this.vapidKeys === undefined) {
      throw new RemoteApprovalError('Remote approvals VAPID keys are not initialized.', 'REMOTE_APPROVAL_DISABLED')
    }
    return this.vapidKeys.publicKey
  }

  /**
   * Return the validated user-managed tunnel base URL, or `undefined` when unset.
   * @returns normalized `publicBaseUrl` or `undefined`.
   */
  getPublicBaseUrl(): string | undefined {
    return this.publicBaseUrl
  }

  /**
   * Check whether the immediate kill switch is currently active.
   * @returns `true` when remote approvals and pushes are halted.
   */
  isKillSwitchActive(): boolean {
    return this.killSwitch.active
  }

  /**
   * Return a copy of the current kill-switch state.
   * @returns {@link KillSwitchState}.
   */
  getKillSwitchState(): KillSwitchState {
    return { ...this.killSwitch }
  }

  /**
   * Immediately activate the kill switch, refusing all remote approvals, pairings, and push
   * notifications and rejecting every currently waiting remote approval.
   * @param reason - optional human-readable reason persisted with the kill-switch state.
   * @returns updated {@link KillSwitchState}.
   */
  async activateKillSwitch(reason?: string): Promise<KillSwitchState> {
    this.assertEnabled()
    this.killSwitch = {
      active: true,
      activatedAt: new Date(this.now()).toISOString(),
      ...(reason !== undefined && reason.trim() !== '' ? { reason: reason.trim() } : {}),
    }
    this.pairingCodes.clear()
    const detail = this.killSwitch.reason === undefined
      ? 'Remote approvals halted by kill switch.'
      : `Remote approvals halted by kill switch: ${this.killSwitch.reason}`
    this.cancelAllPending('REMOTE_APPROVAL_KILL_SWITCH', detail)
    await this.persistState()
    return this.getKillSwitchState()
  }

  /**
   * Deactivate the kill switch so remote approvals and status notifications may resume.
   * @returns updated {@link KillSwitchState}.
   */
  async deactivateKillSwitch(): Promise<KillSwitchState> {
    this.assertEnabled()
    this.killSwitch = { active: false }
    await this.persistState()
    return this.getKillSwitchState()
  }

  /**
   * Issue a short-lived, single-use high-entropy pairing code for attaching a remote device.
   * @param ttlMs - optional lifetime in milliseconds; defaults to `defaultPairingTtlMs`.
   * @returns {@link PairingCode} containing the code and ISO-8601 expiration timestamp.
   */
  createPairingCode(ttlMs?: number): PairingCode {
    this.assertOperational()
    const effectiveTtl = ttlMs ?? this.defaultPairingTtlMs
    if (!Number.isFinite(effectiveTtl) || effectiveTtl <= 0) {
      throw new RemoteApprovalError('Pairing code TTL must be a positive number of milliseconds.', 'REMOTE_APPROVAL_INVALID_CONFIG')
    }
    this.purgeExpiredPairingCodes()
    const code = generatePairingCode()
    const expiresAtMs = this.now() + Math.floor(effectiveTtl)
    this.pairingCodes.set(code, { code, expiresAtMs })
    return {
      code,
      expiresAt: new Date(expiresAtMs).toISOString(),
    }
  }

  /**
   * Validate and consume a one-time pairing code, register the paired device, and return its
   * bearer secret once.
   * @param input - pairing code, device name, and optional browser Web Push subscription.
   * @param sourceKey - optional caller identifier for auth-failure rate limiting.
   * @returns assigned `deviceId`, one-time `deviceToken`, and public device summary.
   */
  async completePairing(input: CompletePairingInput, sourceKey: string = 'pairing'): Promise<CompletePairingResult> {
    this.assertOperational()
    if (this.authFailureLimiter.isExceeded(sourceKey)) {
      throw tooManyAuthFailures()
    }
    this.purgeExpiredPairingCodes()

    const candidate = input.code.trim()
    let matchedKey: string | undefined
    for (const [storedCode, entry] of this.pairingCodes) {
      if (entry.expiresAtMs > this.now() && constantTimeHashEquals(storedCode, candidate)) {
        matchedKey = storedCode
      }
    }
    if (matchedKey === undefined) {
      this.authFailureLimiter.record(sourceKey)
      throw new RemoteApprovalError('Pairing code is invalid, already used, or expired.', 'REMOTE_APPROVAL_INVALID_PAIRING_CODE')
    }

    const deviceName = input.deviceName.trim()
    if (deviceName === '') {
      throw new RemoteApprovalError('Device name must be a non-empty string.', 'REMOTE_APPROVAL_INVALID_CONFIG')
    }
    if (input.pushSubscription !== undefined) {
      validatePushSubscription(input.pushSubscription)
    }

    // Consume code only after validating input so a malformed request cannot silently burn a code,
    // while any valid pairing consumes it immediately before async persistence.
    this.pairingCodes.delete(matchedKey)

    const deviceId = generateDeviceId()
    const deviceToken = generateDeviceToken()
    const tokenHash = hashDeviceToken(deviceToken)
    const allowlisted = this.explicitAllowlist === undefined
      ? true
      : this.explicitAllowlist.has(deviceId)

    const device: PairedDevice = {
      deviceId,
      name: deviceName,
      tokenHash,
      pairedAt: new Date(this.now()).toISOString(),
      allowlisted,
      ...(input.pushSubscription === undefined ? {} : { pushSubscription: input.pushSubscription }),
    }
    this.devices.set(deviceId, device)
    await this.persistState()

    return {
      deviceId,
      deviceToken,
      device: toDeviceSummary(device),
    }
  }

  /**
   * Attach or refresh the Web Push subscription for an already paired device.
   * @param deviceId - paired device identifier.
   * @param subscription - browser PushSubscription payload.
   * @returns updated public device summary.
   */
  async updatePushSubscription(deviceId: string, subscription: PushSubscription): Promise<PairedDeviceSummary> {
    this.assertEnabled()
    validatePushSubscription(subscription)
    const existing = this.devices.get(deviceId)
    if (existing === undefined) {
      throw new RemoteApprovalError(`Paired device "${deviceId}" was not found.`, 'REMOTE_APPROVAL_NOT_FOUND')
    }
    const updated: PairedDevice = { ...existing, pushSubscription: subscription }
    this.devices.set(deviceId, updated)
    await this.persistState()
    return toDeviceSummary(updated)
  }

  /**
   * Revoke a paired device so its bearer token is immediately rejected.
   * @param deviceId - identifier of the device to remove.
   * @returns `true` if a device was removed, or `false` if no matching device existed.
   */
  async revokeDevice(deviceId: string): Promise<boolean> {
    this.assertEnabled()
    const deleted = this.devices.delete(deviceId)
    this.explicitAllowlist?.delete(deviceId)
    if (deleted) {
      await this.persistState()
    }
    return deleted
  }

  /**
   * Add a paired device to the active sender allowlist.
   * @param deviceId - paired device identifier to allow.
   */
  async allowDevice(deviceId: string): Promise<void> {
    this.assertEnabled()
    const existing = this.devices.get(deviceId)
    if (existing === undefined) {
      throw new RemoteApprovalError(`Paired device "${deviceId}" was not found.`, 'REMOTE_APPROVAL_NOT_FOUND')
    }
    this.explicitAllowlist?.add(deviceId)
    this.devices.set(deviceId, { ...existing, allowlisted: true })
    await this.persistState()
  }

  /**
   * Remove a paired device from the active sender allowlist without deleting its pairing record.
   * @param deviceId - paired device identifier to disallow.
   */
  async disallowDevice(deviceId: string): Promise<void> {
    this.assertEnabled()
    const existing = this.devices.get(deviceId)
    if (existing === undefined) {
      throw new RemoteApprovalError(`Paired device "${deviceId}" was not found.`, 'REMOTE_APPROVAL_NOT_FOUND')
    }
    this.explicitAllowlist?.delete(deviceId)
    this.devices.set(deviceId, { ...existing, allowlisted: false })
    await this.persistState()
  }

  /**
   * Determine whether a paired device is currently allowed to submit remote approval decisions.
   * @param deviceId - device identifier to check.
   * @returns `true` when paired and permitted by the sender allowlist.
   */
  isDeviceAllowed(deviceId: string): boolean {
    const device = this.devices.get(deviceId)
    if (device === undefined) return false
    if (this.explicitAllowlist !== undefined) {
      return this.explicitAllowlist.has(deviceId) && device.allowlisted
    }
    return device.allowlisted
  }

  /**
   * List all paired devices without exposing token hashes.
   * @returns array of {@link PairedDeviceSummary}.
   */
  listDevices(): PairedDeviceSummary[] {
    return [...this.devices.values()].map(toDeviceSummary)
  }

  /**
   * List all currently waiting approval requests.
   * @returns array of {@link PendingApprovalSummary}.
   */
  listPendingApprovals(): PendingApprovalSummary[] {
    return [...this.pending.values()].map(toPendingSummary)
  }

  /**
   * Register a waiting tool-call approval, dispatch Web Push notifications to allowlisted paired
   * devices, and wait until a valid remote decision arrives, the timeout elapses, the signal
   * aborts, or the kill switch activates.
   * @param input - tool call metadata, risk tier, and optional timeout or abort signal.
   * @returns promise resolving with the accepted {@link ApprovalOutcome}.
   */
  requestApproval(input: ApprovalRequestInput): Promise<ApprovalOutcome> {
    const operationalError = this.getOperationalError()
    if (operationalError !== undefined) {
      return Promise.reject(operationalError)
    }
    if (input.signal?.aborted) {
      return Promise.reject(
        new RemoteApprovalError('Approval request was aborted before dispatch.', 'REMOTE_APPROVAL_ABORTED'),
      )
    }
    const timeoutMs = input.timeoutMs ?? this.defaultApprovalTimeoutMs
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return Promise.reject(
        new RemoteApprovalError('Approval timeoutMs must be a positive number.', 'REMOTE_APPROVAL_INVALID_CONFIG'),
      )
    }

    const approvalId = generateApprovalId()
    const createdMs = this.now()
    const createdAt = new Date(createdMs).toISOString()
    const expiresAt = new Date(createdMs + Math.floor(timeoutMs)).toISOString()
    const remoteApproveAllowed = isRiskTierAllowed(input.riskTier, this.maxRemoteRiskTier)

    const promise = new Promise<ApprovalOutcome>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(approvalId)) return
        cleanupListeners()
        reject(new RemoteApprovalError(
          `Remote approval request "${approvalId}" timed out after ${String(Math.floor(timeoutMs))}ms.`,
          'REMOTE_APPROVAL_TIMEOUT',
        ))
      }, Math.floor(timeoutMs))

      const onAbort = (): void => {
        if (!this.pending.delete(approvalId)) return
        cleanupListeners()
        reject(new RemoteApprovalError(
          `Remote approval request "${approvalId}" was aborted.`,
          'REMOTE_APPROVAL_ABORTED',
        ))
      }

      const cleanupListeners = (): void => {
        clearTimeout(timer)
        input.signal?.removeEventListener('abort', onAbort)
      }

      input.signal?.addEventListener('abort', onAbort, { once: true })

      this.pending.set(approvalId, {
        approvalId,
        callId: input.callId,
        tool: input.tool,
        summary: input.summary,
        riskTier: input.riskTier,
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        createdAt,
        expiresAt,
        remoteApproveAllowed,
        resolve,
        reject,
        cleanup: cleanupListeners,
      })
    })

    const approvalUrl = this.publicBaseUrl === undefined
      ? undefined
      : `${this.publicBaseUrl}/remote-approvals/app#${encodeURIComponent(approvalId)}`

    const payload: WebPushPayload = {
      kind: 'approval_request',
      approvalId,
      callId: input.callId,
      tool: input.tool,
      summary: input.summary,
      riskTier: input.riskTier,
      remoteApproveAllowed,
      ...(approvalUrl === undefined ? {} : { approvalUrl }),
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      expiresAt,
    }

    // Dispatch starts synchronously so the transport receives the push before yielding, while
    // individual push delivery failures never cancel a valid waiting approval.
    void this.dispatchPushToAllowlistedDevices(payload, Math.ceil(timeoutMs / 1000), approvalId).catch((error: unknown) => {
      this.ctx.logger.warn('remote-approvals: push dispatch failed for %s: %s', approvalId, error)
    })

    return promise
  }

  /**
   * Authenticate a paired device bearer token, enforce the allowlist, rate limit, kill switch,
   * and risk-tier cap, and resume the matching waiting approval request.
   * @param input - approval identifier, bearer device token, decision, and optional reason.
   * @param sourceKey - optional caller source key for auth-failure rate limiting.
   * @returns settled {@link ApprovalOutcome}.
   */
  submitDecision(input: ApprovalDecisionInput, sourceKey: string = 'default'): ApprovalOutcome {
    const matched = this.authenticateAuthorizedDevice(input.deviceToken, sourceKey)
    return this.applyDecision(matched, input)
  }

  private authenticateAuthorizedDevice(rawToken: string, sourceKey: string): PairedDevice {
    this.assertOperational()

    const token = rawToken.trim()
    if (token === '') {
      if (this.authFailureLimiter.isExceeded(sourceKey)) throw tooManyAuthFailures()
      this.authFailureLimiter.record(sourceKey)
      throw new RemoteApprovalError('Device bearer token is required.', 'REMOTE_APPROVAL_UNAUTHORIZED')
    }

    const matched = this.authenticateDeviceToken(token)
    if (matched === undefined) {
      // Unauthenticated attempts share the caller source bucket, so an unknown client flood stays limited.
      if (this.authFailureLimiter.isExceeded(sourceKey)) throw tooManyAuthFailures()
      this.authFailureLimiter.record(sourceKey)
      throw new RemoteApprovalError('Device token is unpaired or has been revoked.', 'REMOTE_APPROVAL_UNAUTHORIZED')
    }

    // Once a device token matches, failures belong to that device rather than sharing a tunnel address.
    const deviceKey = `device:${matched.deviceId}`
    if (this.authFailureLimiter.isExceeded(deviceKey)) {
      throw tooManyAuthFailures()
    }

    if (!this.isDeviceAllowed(matched.deviceId)) {
      this.authFailureLimiter.record(deviceKey)
      throw new RemoteApprovalError(
        `Device "${matched.deviceId}" is not on the remote approval allowlist.`,
        'REMOTE_APPROVAL_FORBIDDEN',
      )
    }

    return matched
  }

  private applyDecision(matched: PairedDevice, input: Omit<ApprovalDecisionInput, 'deviceToken'>): ApprovalOutcome {
    if (!this.decisionLimiter.consume(matched.deviceId)) {
      throw new RemoteApprovalError(
        `Device "${matched.deviceId}" exceeded the rate limit of ${String(this.maxDecisionsPerMinute)} decisions per minute.`,
        'REMOTE_APPROVAL_RATE_LIMITED',
      )
    }

    const pending = this.pending.get(input.approvalId)
    if (pending === undefined) {
      throw new RemoteApprovalError(
        `Approval request "${input.approvalId}" was not found or has already settled.`,
        'REMOTE_APPROVAL_NOT_FOUND',
      )
    }

    const withinCap = isRiskTierAllowed(pending.riskTier, this.maxRemoteRiskTier)
    if (!withinCap && (input.decision === 'allow' || !this.allowRemoteDenyAboveCap)) {
      throw new RemoteApprovalError(
        `Risk tier "${pending.riskTier}" exceeds maximum remote approval tier "${this.maxRemoteRiskTier}"; approve this call locally.`,
        'REMOTE_APPROVAL_RISK_EXCEEDED',
      )
    }

    this.pending.delete(input.approvalId)
    pending.cleanup()

    const outcome: ApprovalOutcome = {
      approvalId: pending.approvalId,
      callId: pending.callId,
      decision: input.decision,
      deviceId: matched.deviceId,
      ...(input.reason !== undefined && input.reason.trim() !== '' ? { reason: input.reason.trim() } : {}),
      decidedAt: new Date(this.now()).toISOString(),
    }
    pending.resolve(outcome)
    return outcome
  }

  /**
   * Send a signed Web Push status notification directly to every allowlisted paired device that
   * has a registered push subscription.
   * @param input - status title, body, and optional session/tag/url metadata.
   * @returns per-device {@link WebPushDeliveryResult} outcomes.
   */
  async sendStatusNotification(input: StatusNotificationInput): Promise<WebPushDeliveryResult[]> {
    this.assertOperational()
    const payload: WebPushPayload = {
      kind: 'status',
      title: input.title,
      body: input.body,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      ...(input.tag === undefined ? {} : { tag: input.tag }),
      ...(input.url === undefined ? {} : { url: input.url }),
      sentAt: new Date(this.now()).toISOString(),
    }
    return this.dispatchPushToAllowlistedDevices(payload, 300, input.tag)
  }

  /**
   * Wait until all queued storage writes have flushed to disk.
   */
  async flush(): Promise<void> {
    await this.store.flush()
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw new RemoteApprovalError(
        'Remote approvals are disabled by default; enable the plugin in configuration first.',
        'REMOTE_APPROVAL_DISABLED',
      )
    }
  }

  /**
   * Answer one approval request with whichever comes first: the person's answer in the app or a paired device's.
   * A device that times out or is cut off by the kill switch leaves the local answer in charge; when no local answerer
   * is attached (a background Host with no window open), the device's answer is the only one.
   */
  private async answerApproval(
    req: Parameters<Events['approval/request']>[0],
    next: () => Promise<UserApprovalOutcome>,
  ): Promise<UserApprovalOutcome> {
    const reachable = [...this.devices.values()].some(device => this.isDeviceAllowed(device.deviceId))
    if (this.getOperationalError() !== undefined || !reachable) return await next()
    const stop = new AbortController()
    const signal = req.signal === undefined ? stop.signal : AbortSignal.any([req.signal, stop.signal])
    const reason = req.reason ?? `${req.toolName} is waiting for approval`
    const remote: Promise<UserApprovalOutcome | undefined> = this.requestApproval({
      callId: req.callId ?? `approval-${generateApprovalId()}`,
      tool: req.toolName,
      summary: reason.length > 240 ? `${reason.slice(0, 239)}…` : reason,
      riskTier: this.requestRiskTier,
      ...(typeof req.agent.session.id === 'string' ? { sessionId: req.agent.session.id } : {}),
      signal,
    }).then(
      outcome => outcome.decision === 'allow' ? 'allowed-once' : 'rejected',
      // Timeout, abort or kill switch: the device gave no answer.
      () => undefined,
    )
    try {
      const local = next()
      const first = await Promise.race([
        local.then(outcome => ({ remote: false as const, outcome })),
        remote.then(outcome => ({ remote: true as const, outcome })),
      ])
      if (first.remote) return first.outcome ?? await local
      if (first.outcome !== 'unavailable') return first.outcome
      return await remote ?? 'unavailable'
    } finally {
      stop.abort()
    }
  }

  private getOperationalError(): RemoteApprovalError | undefined {
    if (!this.enabled) {
      return new RemoteApprovalError(
        'Remote approvals are disabled by default; enable the plugin in configuration first.',
        'REMOTE_APPROVAL_DISABLED',
      )
    }
    if (this.killSwitch.active) {
      const suffix = this.killSwitch.reason === undefined ? '' : ` (${this.killSwitch.reason})`
      return new RemoteApprovalError(
        `Remote approvals are blocked because the kill switch is active${suffix}.`,
        'REMOTE_APPROVAL_KILL_SWITCH',
      )
    }
    return undefined
  }

  private assertOperational(): void {
    const error = this.getOperationalError()
    if (error !== undefined) throw error
  }

  private authenticateDeviceToken(token: string): PairedDevice | undefined {
    const candidateHash = hashDeviceToken(token)
    let matched: PairedDevice | undefined
    for (const device of this.devices.values()) {
      if (constantTimeHashEquals(device.tokenHash, candidateHash)) {
        matched = device
      }
    }
    return matched
  }

  private purgeExpiredPairingCodes(): void {
    const now = this.now()
    for (const [code, entry] of this.pairingCodes) {
      if (entry.expiresAtMs <= now) {
        this.pairingCodes.delete(code)
      }
    }
  }

  private cancelAllPending(code: RemoteApprovalErrorCode, message: string): void {
    for (const [approvalId, pending] of this.pending) {
      this.pending.delete(approvalId)
      pending.cleanup()
      pending.reject(new RemoteApprovalError(message, code))
    }
  }

  private async persistState(): Promise<void> {
    await this.store.saveState({
      version: 1,
      killSwitch: this.killSwitch,
      devices: [...this.devices.values()],
    })
  }

  private async dispatchPushToAllowlistedDevices(
    payload: WebPushPayload,
    ttlSeconds: number,
    topic?: string,
  ): Promise<WebPushDeliveryResult[]> {
    if (this.vapidKeys === undefined) return []
    const vapidKeys = this.vapidKeys
    const targets = [...this.devices.values()].filter(
      device => this.isDeviceAllowed(device.deviceId) && device.pushSubscription !== undefined,
    )
    if (targets.length === 0) return []

    const deliveries = targets.map(async (device): Promise<WebPushDeliveryResult> => {
      const subscription = device.pushSubscription
      if (subscription === undefined) {
        return { deviceId: device.deviceId, endpoint: '', ok: false, error: 'Missing push subscription.' }
      }
      try {
        const response = await sendWebPush({
          subscription,
          payload,
          vapidKeys,
          subject: this.vapidSubject,
          transport: this.transport,
          ttlSeconds,
          ...(topic === undefined ? {} : { topic }),
          nowMs: this.now(),
        })
        return {
          deviceId: device.deviceId,
          endpoint: subscription.endpoint,
          ok: response.ok,
          status: response.status,
          ...(response.ok ? {} : { error: response.statusText ?? `HTTP ${String(response.status)}` }),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          deviceId: device.deviceId,
          endpoint: subscription.endpoint,
          ok: false,
          error: message,
        }
      }
    })
    return Promise.all(deliveries)
  }

  private mountWebRoutes(): void {
    this.ctx.inject(['webServer'], (scope) => {
      const disposers = [
        scope.webServer.register({
          kind: 'exact',
          path: '/remote-approvals/vapid-public-key',
          auth: 'anonymous',
          handler: (req, res) => {
            if (req.method !== 'GET') {
              sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } })
              return
            }
            try {
              sendJson(res, 200, {
                vapidPublicKey: this.getVapidPublicKey(),
                maxRemoteRiskTier: this.maxRemoteRiskTier,
                killSwitch: { active: this.killSwitch.active },
                ...(this.publicBaseUrl === undefined ? {} : { publicBaseUrl: this.publicBaseUrl }),
              })
            } catch (error) {
              sendErrorResponse(res, error)
            }
          },
        }),
        scope.webServer.register({
          kind: 'exact',
          path: '/remote-approvals/status',
          auth: 'required',
          handler: (req, res) => {
            if (req.method !== 'GET') {
              sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } })
              return
            }
            sendJson(res, 200, {
              enabled: this.enabled,
              killSwitch: this.getKillSwitchState(),
              maxRemoteRiskTier: this.maxRemoteRiskTier,
              pairedDevices: this.devices.size,
              pendingApprovals: this.listPendingApprovals(),
            })
          },
        }),
        scope.webServer.register({
          kind: 'exact',
          path: '/remote-approvals/pair',
          auth: 'anonymous',
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } })
              return
            }
            try {
              const body = await readJsonBody(req)
              const code = typeof body.code === 'string' ? body.code : ''
              const deviceName = typeof body.deviceName === 'string' ? body.deviceName : ''
              const pushSubscription = parseHttpPushSubscription(body.pushSubscription)
              const sourceKey = req.socket.remoteAddress ?? 'http-pair'
              const result = await this.completePairing(
                {
                  code,
                  deviceName,
                  ...(pushSubscription === undefined ? {} : { pushSubscription }),
                },
                sourceKey,
              )
              sendJson(res, 200, result)
            } catch (error) {
              sendErrorResponse(res, error)
            }
          },
        }),
        scope.webServer.register({
          kind: 'exact',
          path: '/remote-approvals/decision',
          auth: 'anonymous',
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } })
              return
            }
            try {
              const sourceKey = req.socket.remoteAddress ?? 'http-decision'
              const deviceToken = parseBearerToken(req) ?? ''
              const body = await readJsonBody(req)
              const matched = this.authenticateAuthorizedDevice(deviceToken, sourceKey)
              const approvalId = typeof body.approvalId === 'string' ? body.approvalId : ''
              const rawDecision = body.decision
              if (rawDecision !== 'allow' && rawDecision !== 'deny') {
                throw new RemoteApprovalError('decision must be "allow" or "deny".', 'REMOTE_APPROVAL_INVALID_CONFIG')
              }
              const decision: ApprovalDecisionKind = rawDecision
              const reason = typeof body.reason === 'string' ? body.reason : undefined
              const outcome = this.applyDecision(matched, {
                approvalId,
                decision,
                ...(reason === undefined ? {} : { reason }),
              })
              sendJson(res, 200, outcome)
            } catch (error) {
              sendErrorResponse(res, error)
            }
          },
        }),
        ...[
          { path: '/remote-approvals/app', type: 'text/html; charset=utf-8', body: DEVICE_PAGE_HTML },
          { path: '/remote-approvals/app.js', type: 'text/javascript; charset=utf-8', body: DEVICE_PAGE_SCRIPT },
          { path: '/remote-approvals/sw.js', type: 'text/javascript; charset=utf-8', body: DEVICE_SERVICE_WORKER },
        ].map(file => scope.webServer.register({
          kind: 'exact',
          path: file.path,
          auth: 'anonymous',
          handler: (req, res) => {
            if (req.method !== 'GET') {
              sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } })
              return
            }
            res.writeHead(200, {
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
              'Content-Type': file.type,
              'Content-Length': String(Buffer.byteLength(file.body)),
            })
            res.end(file.body)
          },
        })),
        // The person signed in to the Host creates a single-use code for a new device.
        scope.webServer.register({
          kind: 'exact',
          path: '/remote-approvals/pairing-code',
          auth: 'required',
          handler: (req, res) => {
            if (req.method !== 'POST') {
              sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } })
              return
            }
            try {
              this.assertOperational()
              sendJson(res, 200, this.createPairingCode())
            } catch (error) {
              sendErrorResponse(res, error)
            }
          },
        }),
        // A paired device lists the calls waiting for a decision.
        scope.webServer.register({
          kind: 'exact',
          path: '/remote-approvals/pending',
          auth: 'anonymous',
          handler: (req, res) => {
            if (req.method !== 'GET') {
              sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } })
              return
            }
            try {
              this.authenticateAuthorizedDevice(parseBearerToken(req) ?? '', req.socket.remoteAddress ?? 'http-pending')
              sendJson(res, 200, { pending: this.listPendingApprovals() })
            } catch (error) {
              sendErrorResponse(res, error)
            }
          },
        }),
        // A paired device registers or replaces its push subscription.
        scope.webServer.register({
          kind: 'exact',
          path: '/remote-approvals/subscription',
          auth: 'anonymous',
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } })
              return
            }
            try {
              const device = this.authenticateAuthorizedDevice(
                parseBearerToken(req) ?? '', req.socket.remoteAddress ?? 'http-subscription',
              )
              const body = await readJsonBody(req)
              const subscription = parseHttpPushSubscription(body.pushSubscription)
              if (subscription === undefined) {
                throw new RemoteApprovalError('pushSubscription is required.', 'REMOTE_APPROVAL_INVALID_CONFIG')
              }
              sendJson(res, 200, await this.updatePushSubscription(device.deviceId, subscription))
            } catch (error) {
              sendErrorResponse(res, error)
            }
          },
        }),
      ]
      scope.effect(() => () => {
        for (const dispose of disposers) dispose()
      }, 'remote-approvals: unmount web routes')
    })
  }
}

export default RemoteApprovalsService
