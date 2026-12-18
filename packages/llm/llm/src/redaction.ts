/**
 * Secret-shape recognition and best-effort redaction for diagnostic text such
 * as provider failures, discovery errors, and rendered cause chains.
 *
 * @module @hackdevcode/dsh-llm/redaction
 */

/** One recognized secret shape and the label its placeholders use. */
export interface SecretTextPattern {
  /** Stable placeholder label for this kind of secret. */
  readonly label: string
  /** Global Unicode expression matching one secret occurrence. */
  readonly pattern: RegExp
}

/**
 * Secret shapes recognized in outbound model requests and diagnostics.
 * Keep the labels and expressions stable: outbound placeholders include the
 * label and a hash of the matched value.
 */
export const SECRET_PATTERNS: readonly SecretTextPattern[] = Object.freeze([
  { label: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu },
  { label: 'api-key', pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/gu },
  { label: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/gu },
  { label: 'gitlab-token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}/gu },
  { label: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu },
  { label: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/gu },
  { label: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}/gu },
])

/** Additional credential shapes recognized in diagnostics, where broad safety matters more than exact outbound parity. */
const DIAGNOSTIC_PATTERNS: readonly { readonly pattern: RegExp; readonly replacement: string }[] = [
  { pattern: /(\bBearer\s+)[a-z0-9._~+/=-]{8,}/giu, replacement: '$1[redacted]' },
  { pattern: /([?&](?:api[_-]?key|apikey|key|token|access[_-]?token|secret|password)=)[^&#\s"'<>]+/giu, replacement: '$1[redacted]' },
  { pattern: /(\bhttps?:\/\/)[^/\s?#@]+(@)/giu, replacement: '$1[redacted]$2' },
  {
    pattern: /(\b(?:api[_-]?key|x-api-key|access[_-]?token|client[_-]?secret|password)\s*["']?\s*[:=]\s*["']?)([a-z0-9._~+/=-]{8,})/giu,
    replacement: '$1[redacted]',
  },
]

/** Marker substituted for every redacted value in diagnostic text. */
export const REDACTED_SECRET = '[redacted]'

/** Escape literal text for use inside a RegExp. */
function escapeRegExp(text: string): string {
  return text.replace(/[|\\{}()[\]^$+*?.]/gu, String.raw`\$&`)
}

/**
 * Replace secrets in diagnostic text with {@link REDACTED_SECRET}. Recognized
 * token shapes, bearer credentials, URL userinfo, and credential-bearing query
 * parameters are always replaced. Callers that know exact secret values (for
 * example a route's resolved API key) may pass them as literals; values
 * shorter than eight characters are ignored so ordinary prose is not mangled.
 * @param text - diagnostic text that may contain a credential.
 * @param secrets - exact secret values to remove wherever they appear.
 * @returns the redacted text, unchanged when it holds no recognized secret.
 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let result = text
  const literals = [...new Set(secrets.filter(secret => secret.length >= 8))]
    .sort((a, b) => b.length - a.length)
  for (const secret of literals) {
    if (result.includes(secret)) result = result.replace(new RegExp(escapeRegExp(secret), 'gu'), REDACTED_SECRET)
  }
  for (const { pattern } of SECRET_PATTERNS) {
    result = result.replace(pattern, REDACTED_SECRET)
  }
  for (const { pattern, replacement } of DIAGNOSTIC_PATTERNS) {
    result = result.replace(pattern, replacement)
  }
  return result
}

/** Header names whose value carries a request credential. */
const SECRET_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'x-auth-token',
  'x-dsh-auth-token',
])

/**
 * Extract credential values from request headers so error messages can redact
 * them even when a provider echoes back an opaque key.
 * @param headers - authentication headers for one request.
 * @returns non-empty credential values, with any Bearer scheme removed.
 */
export function secretHeaderValues(headers: Readonly<Record<string, string>>): string[] {
  const values: string[] = []
  for (const [name, value] of Object.entries(headers)) {
    if (!SECRET_HEADERS.has(name.toLowerCase())) continue
    const credential = name.toLowerCase() === 'authorization'
      ? value.replace(/^Bearer\s+/iu, '')
      : value
    if (credential.length > 0) values.push(credential)
  }
  return values
}

/**
 * Copy an error with a redacted message when its message contains a secret,
 * preserving its name, optional foreign `code`, and sanitized cause chain.
 * Returns the original value when redaction changes nothing.
 * @param error - thrown value or cause to sanitize.
 * @param secrets - exact secret values to remove wherever they appear.
 * @returns the original value, a redacted copy, or a redacted string.
 */
export function redactErrorCause(error: unknown, secrets: readonly string[] = []): unknown {
  if (typeof error === 'string') return redactSecrets(error, secrets)
  if (!(error instanceof Error)) return error
  const message = redactSecrets(error.message, secrets)
  const cause = error.cause === undefined ? undefined : redactErrorCause(error.cause, secrets)
  if (message === error.message && cause === error.cause) return error
  const options = error.cause === undefined ? undefined : { cause }
  const copy = error instanceof SyntaxError
    ? new SyntaxError(message, options)
    : error instanceof TypeError
      ? new TypeError(message, options)
      : error instanceof RangeError
        ? new RangeError(message, options)
        : new Error(message, options)
  copy.name = error.name
  const code = Object.getOwnPropertyDescriptor(error, 'code')
  if (code !== undefined && 'value' in code) Object.defineProperty(copy, 'code', code)
  return copy
}
