/**
 * Durable local persistence for paired devices, kill-switch state, and auto-generated VAPID keys.
 * @module @hackdevcode/dsh-remote-approvals/store
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { RemoteApprovalError } from './errors.ts'
import { generateVapidKeyPair } from './push.ts'
import type {
  KillSwitchState,
  PairedDevice,
  PersistedRemoteApprovalsState,
  PushSubscription,
  VapidKeyPair,
} from './types.ts'

/**
 * Resolve the default storage directory for remote-approvals state (`<DSH_HOME>/remote-approvals`).
 * @param home - optional Hack Dev Code home directory override.
 * @returns normalized absolute directory path.
 */
export function defaultRemoteApprovalsDir(home?: string): string {
  return join(resolveDshHome(home), 'remote-approvals')
}

/**
 * Compute the lowercase hex SHA-256 hash of a device bearer token.
 * @param token - plaintext bearer secret issued to a paired device.
 * @returns 64-character lowercase hex digest.
 */
export function hashDeviceToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/**
 * Compare two token hash strings in constant time to avoid timing side channels.
 * @param left - first hash string.
 * @param right - second hash string.
 * @returns `true` only when both strings have identical UTF-8 bytes.
 */
export function constantTimeHashEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Generate a unique identifier for a newly paired device.
 * @returns opaque device identifier prefixed with `dev_`.
 */
export function generateDeviceId(): string {
  return `dev_${randomBytes(12).toString('hex')}`
}

/**
 * Generate a high-entropy bearer secret for a paired device (256 bits).
 * @returns URL-safe base64url token string.
 */
export function generateDeviceToken(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * Generate a high-entropy single-use pairing code (128 bits).
 * @returns URL-safe base64url pairing code.
 */
export function generatePairingCode(): string {
  return randomBytes(16).toString('base64url')
}

/**
 * Generate a unique identifier for a pending remote approval request.
 * @returns opaque approval identifier prefixed with `apr_`.
 */
export function generateApprovalId(): string {
  return `apr_${randomBytes(12).toString('hex')}`
}

function defaultState(): PersistedRemoteApprovalsState {
  return {
    version: 1,
    killSwitch: { active: false },
    devices: [],
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePushSubscription(raw: unknown): PushSubscription | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw) || typeof raw.endpoint !== 'string' || !isRecord(raw.keys)) {
    throw new RemoteApprovalError('Persisted push subscription is malformed.', 'REMOTE_APPROVAL_STORAGE_ERROR')
  }
  if (typeof raw.keys.p256dh !== 'string' || typeof raw.keys.auth !== 'string') {
    throw new RemoteApprovalError('Persisted push subscription keys are malformed.', 'REMOTE_APPROVAL_STORAGE_ERROR')
  }
  const expirationTime = raw.expirationTime
  if (expirationTime !== undefined && expirationTime !== null && typeof expirationTime !== 'number') {
    throw new RemoteApprovalError('Persisted push subscription expirationTime is malformed.', 'REMOTE_APPROVAL_STORAGE_ERROR')
  }
  return {
    endpoint: raw.endpoint,
    keys: {
      p256dh: raw.keys.p256dh,
      auth: raw.keys.auth,
    },
    ...(expirationTime === undefined ? {} : { expirationTime }),
  }
}

function parseDevice(raw: unknown): PairedDevice {
  if (!isRecord(raw)) {
    throw new RemoteApprovalError('Persisted paired device entry is not an object.', 'REMOTE_APPROVAL_STORAGE_ERROR')
  }
  if (
    typeof raw.deviceId !== 'string'
    || typeof raw.name !== 'string'
    || typeof raw.tokenHash !== 'string'
    || typeof raw.pairedAt !== 'string'
    || typeof raw.allowlisted !== 'boolean'
  ) {
    throw new RemoteApprovalError('Persisted paired device entry has invalid fields.', 'REMOTE_APPROVAL_STORAGE_ERROR')
  }
  const pushSubscription = parsePushSubscription(raw.pushSubscription)
  return {
    deviceId: raw.deviceId,
    name: raw.name,
    tokenHash: raw.tokenHash,
    pairedAt: raw.pairedAt,
    allowlisted: raw.allowlisted,
    ...(pushSubscription === undefined ? {} : { pushSubscription }),
  }
}

function parseKillSwitch(raw: unknown): KillSwitchState {
  if (!isRecord(raw) || typeof raw.active !== 'boolean') {
    throw new RemoteApprovalError('Persisted killSwitch field is malformed.', 'REMOTE_APPROVAL_STORAGE_ERROR')
  }
  const reason = typeof raw.reason === 'string' ? raw.reason : undefined
  const activatedAt = typeof raw.activatedAt === 'string' ? raw.activatedAt : undefined
  return {
    active: raw.active,
    ...(reason === undefined ? {} : { reason }),
    ...(activatedAt === undefined ? {} : { activatedAt }),
  }
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = join(filePath, '..')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`
  const text = `${JSON.stringify(data, null, 2)}\n`
  try {
    await writeFile(tempPath, text, { encoding: 'utf8', mode: 0o600 })
    await rename(tempPath, filePath)
  } catch (error) {
    try {
      await unlink(tempPath)
    } catch (_cleanupFailed) {
      // A leftover temporary file holds no state anything reads.
    }
    throw new RemoteApprovalError(
      `Failed to persist remote-approvals file "${filePath}".`,
      'REMOTE_APPROVAL_STORAGE_ERROR',
      { cause: error },
    )
  }
}

/**
 * File-backed store for paired devices, kill-switch status, and P-256 VAPID keys.
 */
export class RemoteApprovalsStore {
  /** Directory storing `devices.json` and `vapid.json`. */
  readonly storageDir: string
  /** Full path to the paired-devices and kill-switch state file. */
  readonly devicesFilePath: string
  /** Full path to the persisted VAPID key-pair file. */
  readonly vapidFilePath: string
  private writeQueue: Promise<void> = Promise.resolve()

  /**
   * Create a store rooted at `storageDir`.
   * @param storageDir - directory for remote-approvals persistence.
   */
  constructor(storageDir: string) {
    this.storageDir = storageDir
    this.devicesFilePath = join(storageDir, 'devices.json')
    this.vapidFilePath = join(storageDir, 'vapid.json')
  }

  /**
   * Load persisted paired devices and kill-switch state, returning defaults when no file exists yet.
   * @returns parsed {@link PersistedRemoteApprovalsState}.
   */
  async loadState(): Promise<PersistedRemoteApprovalsState> {
    let rawText: string
    try {
      rawText = await readFile(this.devicesFilePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultState()
      throw new RemoteApprovalError(
        `Unable to read remote-approvals state from "${this.devicesFilePath}".`,
        'REMOTE_APPROVAL_STORAGE_ERROR',
        { cause: error },
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch (error) {
      throw new RemoteApprovalError(
        `Remote-approvals state file "${this.devicesFilePath}" contains invalid JSON.`,
        'REMOTE_APPROVAL_STORAGE_ERROR',
        { cause: error },
      )
    }
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.devices)) {
      throw new RemoteApprovalError(
        `Remote-approvals state file "${this.devicesFilePath}" has an unsupported schema.`,
        'REMOTE_APPROVAL_STORAGE_ERROR',
      )
    }
    return {
      version: 1,
      killSwitch: parseKillSwitch(parsed.killSwitch),
      devices: parsed.devices.map(parseDevice),
    }
  }

  /**
   * Persist paired devices and kill-switch state atomically through a serialized write queue.
   * @param state - state snapshot to write to `devices.json`.
   */
  saveState(state: PersistedRemoteApprovalsState): Promise<void> {
    const task = this.writeQueue.then(() => atomicWriteJson(this.devicesFilePath, state))
    this.writeQueue = task.catch(() => undefined)
    return task
  }

  /**
   * Load or generate the P-256 VAPID key pair under `vapid.json`.
   * When an explicit key pair is supplied via config, it is validated and returned directly without overwriting disk.
   * @param configuredPublicKey - optional configured base64url VAPID public key.
   * @param configuredPrivateKeyPem - optional configured PKCS#8 PEM VAPID private key.
   * @returns active {@link VapidKeyPair}.
   */
  async ensureVapidKeys(
    configuredPublicKey?: string,
    configuredPrivateKeyPem?: string,
  ): Promise<VapidKeyPair> {
    const hasPublic = configuredPublicKey !== undefined && configuredPublicKey.trim() !== ''
    const hasPrivate = configuredPrivateKeyPem !== undefined && configuredPrivateKeyPem.trim() !== ''
    if (hasPublic !== hasPrivate) {
      throw new RemoteApprovalError(
        'Both vapidPublicKey and vapidPrivateKeyPem must be set together when overriding VAPID keys.',
        'REMOTE_APPROVAL_INVALID_CONFIG',
      )
    }
    if (hasPublic && hasPrivate) {
      const publicKey = configuredPublicKey.trim()
      const keyBytes = Buffer.from(publicKey, 'base64url')
      if (keyBytes.length !== 65 || keyBytes[0] !== 0x04) {
        throw new RemoteApprovalError(
          'Configured vapidPublicKey must be a base64url-encoded 65-byte uncompressed P-256 public key.',
          'REMOTE_APPROVAL_INVALID_CONFIG',
        )
      }
      return {
        publicKey,
        privateKeyPem: configuredPrivateKeyPem.trim(),
      }
    }

    try {
      const rawText = await readFile(this.vapidFilePath, 'utf8')
      const parsed: unknown = JSON.parse(rawText)
      if (
        isRecord(parsed)
        && typeof parsed.publicKey === 'string'
        && parsed.publicKey.length > 0
        && typeof parsed.privateKeyPem === 'string'
        && parsed.privateKeyPem.length > 0
      ) {
        return {
          publicKey: parsed.publicKey,
          privateKeyPem: parsed.privateKeyPem,
        }
      }
      throw new RemoteApprovalError(
        `Persisted VAPID key file "${this.vapidFilePath}" is malformed.`,
        'REMOTE_APPROVAL_STORAGE_ERROR',
      )
    } catch (error) {
      if (error instanceof RemoteApprovalError) throw error
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new RemoteApprovalError(
          `Unable to read VAPID keys from "${this.vapidFilePath}".`,
          'REMOTE_APPROVAL_STORAGE_ERROR',
          { cause: error },
        )
      }
    }

    const generated = generateVapidKeyPair()
    await atomicWriteJson(this.vapidFilePath, generated)
    return generated
  }

  /**
   * Wait until all queued state writes have settled on disk.
   */
  async flush(): Promise<void> {
    await this.writeQueue
  }
}
