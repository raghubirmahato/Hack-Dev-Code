/**
 * RFC 8292 VAPID signing, URL validation, and direct Web Push delivery (zero custom relay).
 * @module @hackdevcode/dsh-remote-approvals/push
 */

import {
  createCipheriv, createECDH, createPublicKey, createSign, createVerify, generateKeyPairSync, hkdfSync, randomBytes,
} from 'node:crypto'
import { RemoteApprovalError } from './errors.ts'
import type {
  PushSubscription,
  VapidKeyPair,
  WebPushPayload,
  WebPushRequest,
  WebPushTransport,
  WebPushTransportResponse,
} from './types.ts'

/** Default RFC 8292 VAPID JWT expiration lifetime in seconds (12 hours). */
export const DEFAULT_VAPID_EXPIRATION_SECONDS = 43_200

/** Maximum RFC 8292 VAPID JWT expiration lifetime in seconds (24 hours). */
export const MAX_VAPID_EXPIRATION_SECONDS = 86_400

/** Verified claims decoded from a VAPID JWT token. */
export interface VerifiedVapidClaims {
  /** Target push service origin (`aud`). */
  readonly aud: string
  /** Expiration UNIX timestamp in seconds (`exp`). */
  readonly exp: number
  /** Contact URI (`sub`). */
  readonly sub: string
}

/** Result returned by {@link verifyVapidJwt}. */
export interface VapidVerificationResult {
  /** `true` when header syntax, ES256 signature, audience, public key, and expiry all pass. */
  readonly valid: boolean
  /** Decoded JWT claims when valid. */
  readonly payload?: VerifiedVapidClaims
  /** Base64url uncompressed P-256 public key carried in the `k=` parameter. */
  readonly publicKey?: string
  /** Human-readable reason when verification fails. */
  readonly reason?: string
}

/** Options for building an RFC 8292 VAPID `Authorization` header. */
export interface VapidHeaderOptions {
  /** Target browser Web Push endpoint URL. */
  readonly endpoint: string
  /** RFC 8292 contact URI (`mailto:` or `https:`). */
  readonly subject: string
  /** P-256 VAPID key pair. */
  readonly vapidKeys: VapidKeyPair
  /** Optional JWT lifetime in seconds (clamped to `[60, 86400]`). Defaults to 43200. */
  readonly expirationSeconds?: number
  /** Optional current epoch time in milliseconds; defaults to `Date.now()`. */
  readonly nowMs?: number
}

/** Options for dispatching one Web Push notification through a transport. */
export interface SendWebPushOptions {
  /** Target device's browser push subscription. */
  readonly subscription: PushSubscription
  /** Notification payload to serialize as JSON. */
  readonly payload: WebPushPayload
  /** P-256 VAPID key pair used to sign the request. */
  readonly vapidKeys: VapidKeyPair
  /** RFC 8292 contact URI (`mailto:` or `https:`). */
  readonly subject: string
  /** Push transport function; defaults to {@link defaultWebPushTransport}. */
  readonly transport?: WebPushTransport
  /** Time-to-live header in seconds for the push service. Defaults to `300`. */
  readonly ttlSeconds?: number
  /** Optional urgency header (`very-low`, `low`, `normal`, `high`). */
  readonly urgency?: 'very-low' | 'low' | 'normal' | 'high'
  /** Optional push deduplication topic (ASCII token up to 32 chars). */
  readonly topic?: string
  /** Optional current epoch time in milliseconds; defaults to `Date.now()`. */
  readonly nowMs?: number
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  if (lower === 'localhost' || lower === '::1' || lower === '[::1]') return true
  const ipv4Match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(lower)
  if (ipv4Match === null) return false
  return ipv4Match.slice(1).every((part) => {
    const octet = Number(part)
    return Number.isInteger(octet) && octet >= 0 && octet <= 255
  })
}

function leftPad32(bytes: Buffer): Buffer {
  if (bytes.length === 32) return bytes
  if (bytes.length > 32) {
    throw new RemoteApprovalError('P-256 EC coordinate exceeds 32 bytes.', 'REMOTE_APPROVAL_INVALID_CONFIG')
  }
  return Buffer.concat([Buffer.alloc(32 - bytes.length), bytes])
}

/**
 * Validate the user-managed tunnel base URL reaching the Host.
 * Accepts `https://` URLs and loopback `http://` URLs (`localhost`, `127.x.x.x`, `[::1]`).
 * Rejects embedded credentials, queries, fragments, and non-HTTPS remote origins.
 * @param raw - configured `publicBaseUrl` string.
 * @returns normalized base URL without trailing slashes.
 * @throws {RemoteApprovalError} with code `REMOTE_APPROVAL_INVALID_CONFIG` when invalid.
 */
export function validatePublicBaseUrl(raw: string): string {
  const trimmed = raw.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    throw new RemoteApprovalError(
      `Invalid publicBaseUrl "${raw}": must be a valid https:// or loopback http:// URL.`,
      'REMOTE_APPROVAL_INVALID_CONFIG',
      { cause: error },
    )
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new RemoteApprovalError(
      'Invalid publicBaseUrl: embedded credentials are not allowed.',
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new RemoteApprovalError(
      'Invalid publicBaseUrl: query strings and fragments are not allowed.',
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  const isHttps = parsed.protocol === 'https:'
  const isLoopbackHttp = parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)
  if (!isHttps && !isLoopbackHttp) {
    throw new RemoteApprovalError(
      `Invalid publicBaseUrl "${raw}": remote tunnel URLs must use https:// (plain http:// is allowed only for loopback).`,
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/u, '')
  return `${parsed.origin}${normalizedPath}`
}

/**
 * Validate a browser Web Push subscription endpoint URL.
 * @param raw - subscription endpoint URL from the browser PushManager.
 * @returns parsed {@link URL} guaranteed to use `https:` or loopback `http:`.
 * @throws {RemoteApprovalError} with code `REMOTE_APPROVAL_INVALID_CONFIG` when invalid.
 */
export function validatePushEndpoint(raw: string): URL {
  const trimmed = raw.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    throw new RemoteApprovalError(
      `Invalid Web Push subscription endpoint "${raw}".`,
      'REMOTE_APPROVAL_INVALID_CONFIG',
      { cause: error },
    )
  }
  const isHttps = parsed.protocol === 'https:'
  const isLoopbackHttp = parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)
  if (!isHttps && !isLoopbackHttp) {
    throw new RemoteApprovalError(
      `Invalid Web Push subscription endpoint "${raw}": must use https:// (or loopback http:// for local tests).`,
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new RemoteApprovalError(
      'Invalid Web Push subscription endpoint: embedded credentials are not allowed.',
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  return parsed
}

/**
 * Validate a browser {@link PushSubscription} object before storing or sending.
 * @param subscription - browser PushSubscription payload.
 * @throws {RemoteApprovalError} with code `REMOTE_APPROVAL_INVALID_CONFIG` when malformed.
 */
export function validatePushSubscription(subscription: PushSubscription): void {
  validatePushEndpoint(subscription.endpoint)
  if (subscription.keys.p256dh.trim() === '') {
    throw new RemoteApprovalError(
      'Invalid Web Push subscription: keys.p256dh must be a non-empty string.',
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  if (subscription.keys.auth.trim() === '') {
    throw new RemoteApprovalError(
      'Invalid Web Push subscription: keys.auth must be a non-empty string.',
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
}

/**
 * Validate an RFC 8292 VAPID subject URI (`mailto:` or `https:`).
 * @param subject - configured VAPID subject string.
 * @returns trimmed subject URI.
 * @throws {RemoteApprovalError} with code `REMOTE_APPROVAL_INVALID_CONFIG` when invalid.
 */
export function validateVapidSubject(subject: string): string {
  const trimmed = subject.trim()
  if (/\s/u.test(trimmed)) {
    throw new RemoteApprovalError(
      `Invalid vapidSubject "${subject}": must not contain whitespace or control characters.`,
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  if (trimmed.startsWith('mailto:') && trimmed.length > 'mailto:'.length) return trimmed
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    throw new RemoteApprovalError(
      `Invalid vapidSubject "${subject}": must be a mailto: or https:// URI.`,
      'REMOTE_APPROVAL_INVALID_CONFIG',
      { cause: error },
    )
  }
  if (parsed.protocol !== 'https:') {
    throw new RemoteApprovalError(
      `Invalid vapidSubject "${subject}": must be a mailto: or https:// URI.`,
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  return trimmed
}

/**
 * Generate a fresh P-256 (`prime256v1`) VAPID key pair using `node:crypto`.
 * @returns a {@link VapidKeyPair} with an uncompressed base64url public key and PKCS#8 PEM private key.
 */
export function generateVapidKeyPair(): VapidKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new RemoteApprovalError(
      'Failed to export generated P-256 VAPID public key coordinates.',
      'REMOTE_APPROVAL_INVALID_CONFIG',
    )
  }
  const x = leftPad32(Buffer.from(jwk.x, 'base64url'))
  const y = leftPad32(Buffer.from(jwk.y, 'base64url'))
  const uncompressed = Buffer.concat([Buffer.from([0x04]), x, y])
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  return {
    publicKey: uncompressed.toString('base64url'),
    privateKeyPem,
  }
}

/**
 * Build an RFC 8292 `Authorization: vapid t=..., k=...` header signed with P-256 ES256.
 * @param options - endpoint, subject, VAPID key pair, and optional expiry/clock overrides.
 * @returns formatted `Authorization` header value.
 */
export function createVapidAuthorizationHeader(options: VapidHeaderOptions): string {
  const endpointUrl = validatePushEndpoint(options.endpoint)
  const subject = validateVapidSubject(options.subject)
  const nowMs = options.nowMs ?? Date.now()
  const rawExpiry = options.expirationSeconds ?? DEFAULT_VAPID_EXPIRATION_SECONDS
  const clampedExpiry = Math.min(Math.max(Math.floor(rawExpiry), 60), MAX_VAPID_EXPIRATION_SECONDS)
  const exp = Math.floor(nowMs / 1000) + clampedExpiry

  const encodedHeader = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8').toString('base64url')
  const encodedPayload = Buffer.from(
    JSON.stringify({ aud: endpointUrl.origin, exp, sub: subject }),
    'utf8',
  ).toString('base64url')
  const signingInput = `${encodedHeader}.${encodedPayload}`

  const signer = createSign('SHA256')
  signer.update(signingInput)
  signer.end()
  const signature = signer.sign({
    key: options.vapidKeys.privateKeyPem,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')

  return `vapid t=${signingInput}.${signature}, k=${options.vapidKeys.publicKey}`
}

/**
 * Verify an RFC 8292 `Authorization: vapid t=..., k=...` header, checking its ES256 signature,
 * audience origin, expiration timestamp, and optional expected public key.
 * @param authorizationHeader - full `Authorization` header value.
 * @param expectedAudience - expected push service origin (e.g. `https://push.example.com`).
 * @param expectedPublicKey - optional expected base64url VAPID public key.
 * @param nowMs - optional epoch timestamp in milliseconds; defaults to `Date.now()`.
 * @returns structured {@link VapidVerificationResult}.
 */
export function verifyVapidJwt(
  authorizationHeader: string,
  expectedAudience: string,
  expectedPublicKey?: string,
  nowMs: number = Date.now(),
): VapidVerificationResult {
  const match = /^vapid\s+t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+),\s*k=([A-Za-z0-9_-]+)$/u.exec(
    authorizationHeader.trim(),
  )
  if (match === null) {
    return { valid: false, reason: 'Malformed VAPID Authorization header.' }
  }
  const token = match[1] ?? ''
  const publicKey = match[2] ?? ''
  if (expectedPublicKey !== undefined && publicKey !== expectedPublicKey) {
    return { valid: false, publicKey, reason: 'VAPID public key does not match expected key.' }
  }

  const keyBytes = Buffer.from(publicKey, 'base64url')
  if (keyBytes.length !== 65 || keyBytes[0] !== 0x04) {
    return { valid: false, publicKey, reason: 'VAPID public key must be a 65-byte uncompressed P-256 point.' }
  }

  const segments = token.split('.')
  if (segments.length !== 3) {
    return { valid: false, publicKey, reason: 'VAPID JWT must contain three dot-separated segments.' }
  }
  const [encodedHeader, encodedPayload, encodedSignature] = segments as [string, string, string]

  let parsedHeader: { readonly alg?: unknown; readonly typ?: unknown }
  let parsedPayload: { readonly aud?: unknown; readonly exp?: unknown; readonly sub?: unknown }
  try {
    parsedHeader = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as {
      readonly alg?: unknown
      readonly typ?: unknown
    }
    parsedPayload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
      readonly aud?: unknown
      readonly exp?: unknown
      readonly sub?: unknown
    }
  } catch (error) {
    return {
      valid: false,
      publicKey,
      reason: `Unable to decode VAPID JWT JSON: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (parsedHeader.alg !== 'ES256') {
    return { valid: false, publicKey, reason: 'VAPID JWT algorithm must be ES256.' }
  }
  if (
    typeof parsedPayload.aud !== 'string'
    || typeof parsedPayload.exp !== 'number'
    || typeof parsedPayload.sub !== 'string'
  ) {
    return { valid: false, publicKey, reason: 'VAPID JWT payload is missing required aud, exp, or sub claims.' }
  }
  if (parsedPayload.aud !== expectedAudience) {
    return { valid: false, publicKey, reason: `VAPID JWT audience mismatch: expected ${expectedAudience}.` }
  }
  const nowSec = Math.floor(nowMs / 1000)
  if (parsedPayload.exp <= nowSec) {
    return { valid: false, publicKey, reason: 'VAPID JWT has expired.' }
  }
  if (parsedPayload.exp > nowSec + MAX_VAPID_EXPIRATION_SECONDS) {
    return { valid: false, publicKey, reason: 'VAPID JWT expiration exceeds RFC 8292 24-hour maximum.' }
  }

  const sigBytes = Buffer.from(encodedSignature, 'base64url')
  if (sigBytes.length !== 64) {
    return { valid: false, publicKey, reason: 'VAPID JWT ES256 signature must be 64 raw IEEE P1363 bytes.' }
  }

  const x = keyBytes.subarray(1, 33).toString('base64url')
  const y = keyBytes.subarray(33, 65).toString('base64url')
  let verified = false
  try {
    const verifierKey = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x, y },
      format: 'jwk',
    })
    const verifier = createVerify('SHA256')
    verifier.update(`${encodedHeader}.${encodedPayload}`)
    verifier.end()
    verified = verifier.verify({ key: verifierKey, dsaEncoding: 'ieee-p1363' }, sigBytes)
  } catch (error) {
    return {
      valid: false,
      publicKey,
      reason: `VAPID JWT ES256 key or signature is invalid: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (!verified) {
    return { valid: false, publicKey, reason: 'VAPID JWT ES256 signature verification failed.' }
  }

  return {
    valid: true,
    publicKey,
    payload: {
      aud: parsedPayload.aud,
      exp: parsedPayload.exp,
      sub: parsedPayload.sub,
    },
  }
}

/**
 * Default Web Push transport using global `fetch` directly to the browser push service endpoint.
 * No custom relay server is ever contacted.
 * @param request - signed Web Push request targeting the browser push endpoint.
 * @returns simplified HTTP status result from the push endpoint.
 */
export async function defaultWebPushTransport(request: WebPushRequest): Promise<WebPushTransportResponse> {
  const response = await fetch(request.endpoint, {
    method: 'POST',
    headers: request.headers,
    body: request.body,
  })
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
  }
}

/** Record size written in the `aes128gcm` header; one record always holds a notification payload. */
const AES128GCM_RECORD_SIZE = 4096

function decodeBase64Url(value: string, what: string, length: number): Buffer {
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length !== length) {
    throw new RemoteApprovalError(`Push subscription ${what} must decode to ${String(length)} bytes.`, 'REMOTE_APPROVAL_INVALID_CONFIG')
  }
  return bytes
}

/**
 * Encrypt one Web Push payload with RFC 8291 message encryption in the RFC 8188 `aes128gcm` content coding, which
 * browser push services require before they accept a body.
 * @param plaintext - payload bytes.
 * @param keys - the subscription's `p256dh` public key and `auth` secret (base64url).
 * @param salt - 16 random bytes; a test seam.
 * @returns the encrypted body: the `aes128gcm` header followed by one record.
 */
export function encryptWebPushPayload(
  plaintext: Uint8Array,
  keys: { readonly p256dh: string; readonly auth: string },
  salt: Uint8Array = randomBytes(16),
): Uint8Array<ArrayBuffer> {
  const receiverPublic = decodeBase64Url(keys.p256dh, 'p256dh', 65)
  const authSecret = decodeBase64Url(keys.auth, 'auth', 16)
  if (salt.length !== 16) throw new RemoteApprovalError('Web Push salt must be 16 bytes.', 'REMOTE_APPROVAL_INVALID_CONFIG')
  if (plaintext.length + 1 + 16 > AES128GCM_RECORD_SIZE) {
    throw new RemoteApprovalError('Web Push payload is too large for one record.', 'REMOTE_APPROVAL_PAYLOAD_TOO_LARGE')
  }
  const ecdh = createECDH('prime256v1')
  const senderPublic = ecdh.generateKeys()
  const sharedSecret = ecdh.computeSecret(receiverPublic)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), receiverPublic, senderPublic])
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'latin1'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'latin1'), 12))
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  // 0x02 marks the last (and only) record; no further padding.
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()])
  const header = Buffer.alloc(16 + 4 + 1)
  Buffer.from(salt).copy(header, 0)
  header.writeUInt32BE(AES128GCM_RECORD_SIZE, 16)
  header.writeUInt8(senderPublic.length, 20)
  return new Uint8Array(Buffer.concat([header, senderPublic, ciphertext]))
}

/**
 * Construct and send one RFC 8292 VAPID-signed Web Push message directly to a browser endpoint.
 * @param options - subscription, payload, VAPID keys, subject, and optional transport override.
 * @returns response returned by the transport.
 */
export async function sendWebPush(options: SendWebPushOptions): Promise<WebPushTransportResponse> {
  validatePushSubscription(options.subscription)
  const authorization = createVapidAuthorizationHeader({
    endpoint: options.subscription.endpoint,
    subject: options.subject,
    vapidKeys: options.vapidKeys,
    ...(options.nowMs === undefined ? {} : { nowMs: options.nowMs }),
  })
  const ttlSeconds = Math.max(0, Math.floor(options.ttlSeconds ?? 300))
  const urgency = options.urgency ?? (options.payload.kind === 'approval_request' ? 'high' : 'normal')
  const sanitizedTopic = options.topic?.replace(/[^A-Za-z0-9_-]/gu, '').slice(0, 32)
  const headers: Record<string, string> = {
    Authorization: authorization,
    'Content-Type': 'application/octet-stream',
    'Content-Encoding': 'aes128gcm',
    TTL: String(ttlSeconds),
    Urgency: urgency,
    ...(sanitizedTopic !== undefined && sanitizedTopic.length > 0 ? { Topic: sanitizedTopic } : {}),
  }
  const body = encryptWebPushPayload(Buffer.from(JSON.stringify(options.payload), 'utf8'), options.subscription.keys)
  const transport = options.transport ?? defaultWebPushTransport
  return transport({
    endpoint: options.subscription.endpoint,
    headers,
    body,
    payload: options.payload,
  })
}
