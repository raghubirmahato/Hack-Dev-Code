/**
 * Bounded HTTP(S) retrieval for `ctx.web`: validates URLs, follows only redirects
 * within one site, enforces time and size limits, classifies and decodes text, and leaves presentation to
 * `@hackdevcode/dsh-tool-web`. Requests carry no browser cookies
 * or ambient credentials.
 * @module @hackdevcode/dsh-web-fetch-http/provider
 */

import { WebError } from '@hackdevcode/dsh-web'
import type { WebFetchBody, WebFetchProvider, WebFetchRequest, WebFetchResult } from '@hackdevcode/dsh-web'
import { deadline, timeoutOf } from '@hackdevcode/dsh-timeout'
import type { Response } from 'undici'
import { classifyTransportFailure } from './transport-failure.ts'
import {
  classifyContentType, classifyUndeclaredText, decoderForCharset, isNonPublicAddress, isSameOrigin, isSameSiteRedirect,
  isUndeclaredContentType, parseCharset, unsupportedContentTypeMessage, validateFetchUrl,
} from './policy.ts'

/** Resolved provider limits (the plugin's schemastery Config supplies defaults). */
export interface HttpFetchLimits {
  /** Maximum response body size in bytes (read is aborted past this). */
  maxResponseBytes: number
  /** Maximum decoded body length in characters (truncated past this). */
  maxBodyChars: number
  /** Default fetch timeout in milliseconds. */
  timeoutMs: number
  /** Maximum number of redirect hops to follow within one site. */
  maxRedirects: number
  /** `User-Agent` header sent on every request. */
  userAgent: string
  /** Refuse every hop whose host is, or resolves to, a loopback, private, link-local or other non-public address. */
  blockPrivateAddresses?: boolean | undefined
}

/** Stable id this provider registers under. */
export const LOCAL_FETCH_PROVIDER_ID = 'http'

/** The anonymous HTTP(S) fetch provider. */
export class HttpFetchProvider implements WebFetchProvider {
  readonly id = LOCAL_FETCH_PROVIDER_ID
  /** Picker description: what this provider suits and what it costs or cannot do. */
  readonly description: NonNullable<WebFetchProvider['description']> = {
    en: 'Free, and can reach intranet and local addresses. Does not support pages that need JavaScript or sign-in, or PDFs.',
  }

  /** @param limits - resolved transport and response limits. */
  constructor(private readonly limits: HttpFetchLimits) {}

  /** No credentials to check — an anonymous fetcher is always usable. */
  available(): boolean {
    return true
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    if (signal?.aborted) throw new WebError('web fetch aborted', 'WEB_ABORTED')

    // One signal stops both the request and body read. The deadline's TimeoutReason later
    // distinguishes this provider's timeout from caller or outer-deadline cancellation.
    using d = deadline(signal, this.limits.timeoutMs, 'WEB_FETCH_TIMEOUT')
    return await this.followAndRead(request.url, d.signal)
  }

  /** Follow redirects within one site up to the hop cap, then read the final response. */
  private async followAndRead(initialUrl: string, signal: AbortSignal): Promise<WebFetchResult> {
    let currentUrl = validateFetchUrl(initialUrl)
    let redirectsFollowed = 0

    for (;;) {
      if (this.limits.blockPrivateAddresses === true) await assertPublicDestination(currentUrl, signal)
      const response = await this.requestOnce(currentUrl, signal)
      if (isRedirectStatus(response.status)) {
        // Enforce the redirect budget before validating the next hop.
        if (redirectsFollowed >= this.limits.maxRedirects) {
          await response.body?.cancel()
          throw new WebError(`exceeded the maximum of ${this.limits.maxRedirects} redirects`, 'WEB_REDIRECT_BLOCKED')
        }
        const location = response.headers.get('location')
        if (location === null) {
          // A redirect status with no Location is not a usable resource. Cancel
          // the (possibly streaming) body before throwing so no socket leaks.
          await response.body?.cancel()
          throw new WebError(`redirect response (HTTP ${response.status}) without a Location header`, 'WEB_PROVIDER_ERROR')
        }
        const target = resolveRedirect(location, currentUrl)
        // Re-validate the target against the same transport hygiene a direct request gets: a
        // redirect must not be a back door to a credentialed, non-http(s), or over-long URL
        // that validateFetchUrl would reject.
        let validatedTarget: URL
        try {
          validatedTarget = validateFetchUrl(target.toString())
          if (!isSameOrigin(validatedTarget, currentUrl) && !isSameSiteRedirect(currentUrl, validatedTarget)) {
            throw new WebError(
              `${currentUrl.origin} redirects to ${validatedTarget.href} on another site, which is not followed automatically; `
              + 'fetch that URL if it is what you want',
              'WEB_REDIRECT_BLOCKED',
            )
          }
        } catch (error: unknown) {
          await response.body?.cancel()
          throw error
        }
        await response.body?.cancel()
        currentUrl = validatedTarget
        redirectsFollowed++
        continue
      }

      return await this.readBody(response, currentUrl, signal)
    }
  }

  /** Send one GET through the process-wide dispatcher, which applies the installed proxy policy. */
  private async requestOnce(url: URL, signal: AbortSignal): Promise<Response> {
    const headers = {
      'user-agent': this.limits.userAgent,
      'accept': 'text/html,application/xhtml+xml,text/*;q=0.9,application/json;q=0.8',
    }
    try {
      // Keep the Node-only transport out of browser-worker startup; a real request loads it here.
      const { fetch } = await import('undici')
      return await fetch(url, { method: 'GET', redirect: 'manual', headers, signal })
    } catch (error: unknown) {
      throw translateAbortOrNetwork(error, signal)
    }
  }

  /** Read, byte-cap, classify, and decode the final response body. */
  private async readBody(response: Response, finalUrl: URL, signal: AbortSignal): Promise<WebFetchResult> {
    const contentType = response.headers.get('content-type')
    const declaredKind = classifyContentType(contentType)
    const undeclared = isUndeclaredContentType(contentType)
    if (declaredKind === undefined && !undeclared) {
      await response.body?.cancel()
      throw new WebError(unsupportedContentTypeMessage(contentType), 'WEB_UNSUPPORTED_CONTENT_TYPE')
    }

    // Reject unsupported declarations before reading, releasing the response stream.
    let decoder: TextDecoder
    try {
      // Without a declared type only strict UTF-8 shows that the body is text.
      decoder = undeclared ? new TextDecoder('utf-8', { fatal: true }) : decoderForCharset(parseCharset(contentType))
    } catch (error: unknown) {
      await response.body?.cancel()
      throw error
    }
    const { bytes, truncatedByBytes } = await this.readCapped(response, signal)
    if (undeclared && bytes.includes(0)) {
      throw new WebError(unsupportedContentTypeMessage(contentType), 'WEB_UNSUPPORTED_CONTENT_TYPE')
    }
    let decoded: string
    try {
      // Only a real byte-cap truncation permits an incomplete UTF-8 suffix.
      decoded = decoder.decode(bytes, { stream: decoder.fatal && truncatedByBytes })
    } catch (error: unknown) {
      throw new WebError(
        undeclared
          ? unsupportedContentTypeMessage(contentType)
          : 'response body is not valid UTF-8 for the malformed charset declaration',
        'WEB_UNSUPPORTED_CONTENT_TYPE',
        { cause: error },
      )
    }
    const truncatedByChars = decoded.length > this.limits.maxBodyChars
    const content = truncatedByChars ? decoded.slice(0, this.limits.maxBodyChars) : decoded
    const kind = declaredKind ?? classifyUndeclaredText(content)
    const body: WebFetchBody = kind === 'html' ? { kind: 'html', content } : { kind: 'text', content }

    return {
      url: finalUrl.toString(),
      statusCode: response.status,
      body,
      truncated: truncatedByBytes || truncatedByChars,
    }
  }

  /**
   * Read the response stream up to `maxResponseBytes`. A `Content-Length` over
   * the cap rejects immediately with `WEB_FETCH_TOO_LARGE`; a stream that grows
   * past the cap is cut short (`truncatedByBytes`) rather than rejected, so a
   * server that under-reports still yields a bounded usable body.
   */
  private async readCapped(response: Response, signal: AbortSignal): Promise<{ bytes: Uint8Array; truncatedByBytes: boolean }> {
    const declared = response.headers.get('content-length')
    if (declared !== null) {
      const length = Number(declared)
      if (Number.isFinite(length) && length > this.limits.maxResponseBytes) {
        await response.body?.cancel()
        throw new WebError(`response exceeds the maximum of ${this.limits.maxResponseBytes} bytes`, 'WEB_FETCH_TOO_LARGE')
      }
    }

    /* v8 ignore next -- a 2xx Response from fetch always exposes a body stream; the null guard is defensive. */
    if (response.body === null) return { bytes: new Uint8Array(0), truncatedByBytes: false }

    const chunks: Uint8Array[] = []
    let total = 0
    let truncatedByBytes = false
    // Undici exposes response chunks as `any`; Fetch guarantees body chunks are Uint8Array.
    const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const remaining = this.limits.maxResponseBytes - total
        // Only DROPPED bytes count as truncation: a chunk that exactly fills the
        // remaining capacity keeps all its bytes and we read on to observe EOF,
        // so an exactly-at-cap body is not falsely flagged truncated.
        if (value.byteLength > remaining) {
          chunks.push(value.subarray(0, remaining))
          total += remaining
          truncatedByBytes = true
          break
        }
        chunks.push(value)
        total += value.byteLength
      }
    } catch (error: unknown) {
      /* v8 ignore next -- mid-stream read fault needs a network drop after headers; translate path covered by request-phase tests. */
      throw translateAbortOrNetwork(error, signal)
    } finally {
      /* v8 ignore next 4 -- cancel() after a completed/broken read settles without rejecting; unobserved best-effort cleanup. */
      await reader.cancel().catch(() => {
        // Cancel after a successful read (or after we broke past the cap) is
        // best-effort cleanup; the bytes we need are already collected.
      })
    }

    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { bytes, truncatedByBytes }
  }
}

/** HTTP redirect status codes that carry a `Location`. */
function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

/**
 * Refuse a destination whose host is, or resolves to, a non-public address. Every hop is
 * checked, so a followed redirect cannot reach one either. The name is resolved here and
 * again by the connection, so a host that changes its answer between the two (DNS rebinding)
 * or a proxy that resolves names itself can still reach an internal address: this guards
 * against internal URLs in model input, it does not confine the network.
 */
async function assertPublicDestination(url: URL, signal: AbortSignal): Promise<void> {
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname
  const { isIP } = await import('node:net')
  let addresses: string[]
  if (isIP(host) !== 0) {
    addresses = [host]
  } else {
    try {
      const { lookup } = await import('node:dns/promises')
      addresses = (await lookup(host, { all: true })).map(entry => entry.address)
    } catch (error: unknown) {
      throw translateAbortOrNetwork(error, signal)
    }
  }
  const blocked = addresses.find(isNonPublicAddress)
  if (blocked !== undefined) {
    const via = blocked === host ? '' : ` (${host} resolves to ${blocked})`
    throw new WebError(
      `${url.origin} is a loopback, private or link-local address${via}; fetching non-public addresses is turned off here`,
      'WEB_BLOCKED_URL',
    )
  }
}

/** Resolve a (possibly relative) `Location` against the current URL. */
function resolveRedirect(location: string, base: URL): URL {
  try {
    return new URL(location, base)
  } catch (error: unknown) {
    /* v8 ignore next 2 -- URL resolution against a valid absolute base effectively never throws; defensive guard. */
    throw new WebError(`invalid redirect Location "${location}"`, 'WEB_PROVIDER_ERROR', { cause: error })
  }
}

/**
 * Translate a thrown fetch/stream error into a `WebError`, classified by the
 * deadline signal rather than the thrown value (which differs by phase: the
 * request-phase `fetch` rejects with the abort reason, while the read-phase
 * reader surfaces a bare `AbortError`). `timeoutOf(signal, 'WEB_FETCH_TIMEOUT')`
 * recovering OUR reason means our timeout fired (`WEB_FETCH_TIMEOUT`); any other
 * abort — an upstream cancel, or a foreign/outer deadline's timeout under
 * nesting — is `WEB_ABORTED`; a throw with the signal NOT aborted is a
 * transport failure, classified by {@link classifyTransportFailure}.
 */
function translateAbortOrNetwork(error: unknown, signal: AbortSignal): WebError {
  const timeout = timeoutOf(signal, 'WEB_FETCH_TIMEOUT')
  if (timeout !== undefined) return new WebError('web fetch timed out', 'WEB_FETCH_TIMEOUT', { cause: timeout })
  if (signal.aborted) return new WebError('web fetch aborted', 'WEB_ABORTED', { cause: error })
  const failure = classifyTransportFailure(error)
  return new WebError(`web fetch failed: ${failure.message}`, failure.code, { cause: error })
}
