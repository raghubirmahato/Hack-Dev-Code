/** Index source URL validation shared by `setIndexes` and the per-use check of configured sources. */
import { parseGitMarketIndexSource } from '@hackdevcode/dsh-plugin-market-index/source'
import { RemoteError } from '@hackdevcode/dsh-typert-protocol'

/** Canonical URL of the built-in curated plugin market index shipped in this package. */
export const BUILTIN_CURATED_INDEX_URL = 'builtin://hackdev-curated/index.json'

/** Loopback hosts for which a plain HTTP index URL is accepted. */
function isLoopbackIndexHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/u, '$1')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}
/**
 * Validate and normalize one index source URL.
 * @param text - URL as configured or entered.
 * @returns the URL's serialization.
 * @throws {RemoteError} `plugin-market/invalid-index-url` for an invalid HTTP(S), Git, or built-in index address,
 *   including a plain HTTP address that is not loopback (`localhost`, `127.0.0.1`, `::1`).
 */
export function normalizeIndexUrl(text: string): string {
  const trimmed = text.trim()
  if (trimmed === BUILTIN_CURATED_INDEX_URL) return BUILTIN_CURATED_INDEX_URL
  if (trimmed.startsWith('git+')) {
    try {
      return parseGitMarketIndexSource(trimmed).url
    } catch (error) {
      const message = error instanceof Error && !(error instanceof TypeError) ? error.message : 'Use a valid Git repository address'
      throw new RemoteError('plugin-market/invalid-index-url', message, { url: '', reason: 'git-source' })
    }
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    // Unparseable text: report the rule instead of the parser message.
    throw new RemoteError('plugin-market/invalid-index-url', `Not an absolute URL: ${text}`, { url: text, reason: 'not-absolute' })
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new RemoteError('plugin-market/invalid-index-url', `Index URLs use http or https: ${text}`, { url: text, reason: 'scheme' })
  }
  if (url.protocol === 'http:' && !isLoopbackIndexHost(url.hostname)) {
    throw new RemoteError(
      'plugin-market/invalid-index-url',
      `Remote index URLs use https; plain http is allowed only for localhost, 127.0.0.1, or ::1: ${text}`,
      { url: text, reason: 'scheme' },
    )
  }
  if (url.username !== '' || url.password !== '' || url.href.includes('#')) {
    throw new RemoteError('plugin-market/invalid-index-url', `Index URLs carry no credentials or fragment: ${text}`, { url: text, reason: 'credentials-or-fragment' })
  }
  return url.href
}
