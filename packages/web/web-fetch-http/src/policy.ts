/**
 * URL validation, content-type classification, and charset resolution for the
 * local HTTP(S) fetch provider — the pure, network-free half. The provider's
 * `fetch()` composes these with transport (redirect following, byte caps,
 * decoding).
 *
 * @module @hackdevcode/dsh-web-fetch-http/policy
 */

import { WebError } from '@hackdevcode/dsh-web'

/** Maximum accepted request URL length enforced by the fetch provider. */
export const WEB_FETCH_MAX_URL_LENGTH = 2048

/** The body kinds this provider decodes. */
export type FetchableKind = 'html' | 'text'

/**
 * Parse a request URL and enforce network-independent transport restrictions:
 * HTTP(S) only and no embedded credentials. The provider applies this before
 * resolving a destination.
 *
 * @param input - the raw URL string from the fetch request.
 * @returns the parsed `URL`.
 */
export function parseFetchUrl(input: string): URL {
  let url: URL
  try {
    url = new URL(input)
  } catch (error: unknown) {
    throw new WebError(`invalid URL: ${input}`, 'WEB_INVALID_URL', { cause: error })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebError(`unsupported URL scheme "${url.protocol}" (only http and https are allowed)`, 'WEB_INVALID_URL')
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new WebError('credentials in URLs are not allowed', 'WEB_BLOCKED_URL')
  }
  return url
}

/**
 * Validate a request URL against the provider's complete pre-network policy:
 * bounded length plus the restrictions enforced by {@link parseFetchUrl}.
 * The optional private-address check (`blockPrivateAddresses`) runs after this, on every hop.
 *
 * @param input - the raw URL string from the fetch request.
 * @returns the parsed `URL`.
 */
export function validateFetchUrl(input: string): URL {
  if (input.length > WEB_FETCH_MAX_URL_LENGTH) {
    throw new WebError(`URL exceeds the maximum length of ${WEB_FETCH_MAX_URL_LENGTH}`, 'WEB_INVALID_URL')
  }
  return parseFetchUrl(input)
}

/**
 * Two URLs are same-origin when scheme, hostname, and port match. A redirect
 * to another site is refused so each new site requires a fresh tool call;
 * {@link isSameSiteRedirect} names the origin changes that are followed.
 *
 * @param a - one of the two URLs to compare.
 * @param b - the other URL to compare.
 * @returns true when `a` and `b` share scheme, hostname, and port.
 */
export function isSameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port
}

/**
 * Whether a redirect to another origin stays on the same site: both URLs use default ports, their hosts are equal or
 * differ only by a leading `www.`, and the scheme stays or becomes https. A redirect from https down to http is refused.
 *
 * @param from - the URL that answered with the redirect.
 * @param target - the validated redirect target.
 * @returns true when the redirect may be followed like a same-origin one.
 */
export function isSameSiteRedirect(from: URL, target: URL): boolean {
  if (from.port !== '' || target.port !== '') return false
  if (from.protocol !== target.protocol && target.protocol !== 'https:') return false
  return from.hostname === target.hostname || from.hostname === `www.${target.hostname}` || target.hostname === `www.${from.hostname}`
}

/**
 * Classify a response `Content-Type` into a decodable body kind, or `undefined`
 * for an unsupported (e.g. binary) type. `text/html` and `application/xhtml+xml`
 * are `html`; other `text/*` plus a few structured text types are `text`.
 *
 * @param contentType - the raw `Content-Type` header, or `null` when the
 *   response carries none ({@link isUndeclaredContentType} covers that case).
 * @returns the decodable kind, or `undefined` for an unsupported type.
 */
export function classifyContentType(contentType: string | null): FetchableKind | undefined {
  const mime = mimeOf(contentType)
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html'
  if (mime.startsWith('text/')) return 'text'
  if (mime === 'application/json' || mime === 'application/xml' || mime.endsWith('+json') || mime.endsWith('+xml')) return 'text'
  return undefined
}

/**
 * Whether a response says nothing about its content: no `Content-Type`, or the generic `application/octet-stream`.
 * Such a body is judged by its bytes.
 *
 * @param contentType - the raw header, or `null` when absent.
 * @returns true when the bytes decide whether the body is text.
 */
export function isUndeclaredContentType(contentType: string | null): boolean {
  const mime = mimeOf(contentType)
  return mime === '' || mime === 'application/octet-stream'
}

/**
 * Classify the text of a body without a declared type.
 *
 * @param text - the decoded body.
 * @returns `html` when the text starts with a doctype or html tag, otherwise `text`.
 */
export function classifyUndeclaredText(text: string): FetchableKind {
  return /^\s*<(?:!doctype\s+html|html)\b/i.test(text) ? 'html' : 'text'
}

/** Media types of PDF and office documents, whose text needs a document reader. */
const DOCUMENT_TYPE
  = /^application\/(?:pdf$|msword|vnd\.ms-(?:excel|powerpoint|word)|vnd\.(?:openxmlformats-officedocument|oasis\.opendocument)\.)/

/**
 * Describe an unsupported content type, with the next step for a PDF or office document.
 *
 * @param contentType - the raw header, or `null` when absent.
 * @returns the failure message.
 */
export function unsupportedContentTypeMessage(contentType: string | null): string {
  const message = `unsupported content type "${contentType ?? 'unknown'}"`
  if (DOCUMENT_TYPE.test(mimeOf(contentType))) return `${message}; download the file, then read it with a document tool if you have one`
  return isUndeclaredContentType(contentType) ? `${message}; the body is not UTF-8 text` : message
}

/** The lower-cased media type without its parameters; empty when none is declared. */
function mimeOf(contentType: string | null): string {
  return (contentType ?? '').replace(/;.*$/s, '').trim().toLowerCase()
}

/**
 * Extract the lower-cased `charset` parameter from a response `Content-Type`.
 *
 * @param contentType - the raw header, or `null` when absent.
 * @returns the charset parameter, or `undefined` when none is declared.
 */
export function parseCharset(contentType: string | null): string | undefined {
  const match = /;\s*charset\s*=\s*"?([^";]+)"?/i.exec(contentType ?? '')
  return match?.[1]?.trim().toLowerCase()
}

/**
 * Resolve the declared charset, defaulting to UTF-8 when absent. A malformed
 * comma- or whitespace-joined declaration containing a UTF-8 label uses a fatal
 * UTF-8 decoder; other unsupported declarations throw `WEB_UNSUPPORTED_CONTENT_TYPE`.
 * UTF-8 recovery is a preference, not proof of the original encoding.
 *
 * @param charset - the declared charset parameter, or `undefined` to default.
 * @returns a decoder; callers must report fatal decoding failures and flush at
 *   EOF unless they deliberately truncated the bytes.
 */
export function decoderForCharset(charset: string | undefined): TextDecoder {
  const declared = charset ?? 'utf-8'
  try {
    return new TextDecoder(declared)
  } catch (error: unknown) {
    if (declared.split(/[\s,]+/).some(isUtf8Label)) return new TextDecoder('utf-8', { fatal: true })
    throw new WebError(`unsupported charset "${declared}"`, 'WEB_UNSUPPORTED_CONTENT_TYPE', { cause: error })
  }
}

/** Whether a label names UTF-8, including its standard aliases. */
function isUtf8Label(label: string): boolean {
  try {
    return new TextDecoder(label).encoding === 'utf-8'
  } catch (_error: unknown) {
    // An unsupported label does not authorize UTF-8 recovery.
    return false
  }
}

/** IPv4 ranges that are not public internet destinations: `[first octets as a 32-bit base, prefix length]`. */
const NON_PUBLIC_IPV4: readonly (readonly [number, number])[] = [
  [0x00000000, 8], // "this network"
  [0x0a000000, 8], // private
  [0x64400000, 10], // carrier-grade NAT
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local, including the 169.254.169.254 cloud metadata service
  [0xac100000, 12], // private
  [0xc0000000, 24], // IETF protocol assignments
  [0xc0a80000, 16], // private
  [0xc6120000, 15], // benchmarking
  [0xe0000000, 4], // multicast
  [0xf0000000, 4], // reserved and broadcast
]

/** Parse a dotted-quad IPv4 address into an unsigned 32-bit number, or `undefined` when it is not one. */
function parseIpv4(address: string): number | undefined {
  const parts = address.split('.')
  if (parts.length !== 4) return undefined
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined
    const octet = Number(part)
    if (octet > 255) return undefined
    value = value * 256 + octet
  }
  return value
}

/** Whether an unsigned 32-bit IPv4 value falls in a non-public range. */
function isNonPublicIpv4(value: number): boolean {
  return NON_PUBLIC_IPV4.some(([base, prefix]) => Math.floor(value / 2 ** (32 - prefix)) === Math.floor(base / 2 ** (32 - prefix)))
}

/** Expand an IPv6 address (optionally ending in a dotted quad) into eight 16-bit groups, or `undefined`. */
function parseIpv6(address: string): number[] | undefined {
  let text = address.replace(/%.*$/s, '')
  const tail: number[] = []
  const quad = /:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text)
  if (quad !== null) {
    const v4 = parseIpv4(quad[1] ?? '')
    if (v4 === undefined) return undefined
    tail.push(Math.floor(v4 / 0x10000), v4 % 0x10000)
    // The colon before the quad belongs to the match, so a preceding "::" is left as ":"; restore it.
    text = text.slice(0, quad.index)
    if (text.endsWith(':')) text = `${text}:`
  }
  const halves = text.split('::')
  if (halves.length > 2) return undefined
  const read = (part: string): number[] | undefined => {
    if (part === '') return []
    const groups: number[] = []
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return undefined
      groups.push(Number.parseInt(group, 16))
    }
    return groups
  }
  const head = read(halves[0] ?? '')
  const rest = halves.length === 2 ? read(halves[1] ?? '') : []
  if (head === undefined || rest === undefined) return undefined
  const known = head.length + rest.length + tail.length
  if (halves.length === 1 ? known !== 8 : known > 7) return undefined
  return [...head, ...Array.from({ length: 8 - known }, () => 0), ...rest, ...tail]
}

/**
 * Whether an IP address literal is not a public internet destination: loopback,
 * private, carrier-grade NAT, link-local (which holds the cloud metadata
 * service), multicast, reserved, unspecified, or an IPv6 form that embeds such
 * an IPv4 address (mapped, compatible, NAT64 and 6to4). A string that is not an
 * IP address returns `false`; resolve names before asking.
 *
 * @param address - an IPv4 or IPv6 literal, with or without IPv6 brackets.
 * @returns true when the address must not be fetched under the private-address policy.
 */
export function isNonPublicAddress(address: string): boolean {
  const bare = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address
  const v4 = parseIpv4(bare)
  if (v4 !== undefined) return isNonPublicIpv4(v4)
  const groups = parseIpv6(bare)
  if (groups === undefined) return false
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups
  const embedded = (high: number, low: number): boolean => isNonPublicIpv4(high * 0x10000 + low)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    // Unspecified, loopback, IPv4-compatible and IPv4-mapped addresses.
    if (g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true
    if (g5 === 0 || g5 === 0xffff) return embedded(g6, g7)
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return embedded(g6, g7)
  if (g0 === 0x2002) return embedded(g1, g2)
  return (g0 & 0xfe00) === 0xfc00 // unique local
    || (g0 & 0xffc0) === 0xfe80 // link-local
    || (g0 & 0xff00) === 0xff00 // multicast
}
