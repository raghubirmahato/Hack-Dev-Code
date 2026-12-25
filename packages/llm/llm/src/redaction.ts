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

/** A backslash that starts an escape, and what follows it in one that ends in a letter or digit. */
const ESCAPE_START = String.raw`(?<!\\)(?:\\\\)*\\`
const ESCAPE_END = '(?:[bfnrt]|u[0-9A-Fa-f]{4})'
/**
 * A short prefix and a long word behind it, the shape of most services' keys. In JSON text a word can follow an escape
 * such as `\n` directly; the letter of the escape is no part of it, or replacing the word would leave a lone backslash.
 */
const KEY_SHAPE = new RegExp(
  `(?:(?<=${ESCAPE_START}${ESCAPE_END})[a-z][a-z0-9]{0,9}`
  + `|\\b(?!(?<=${ESCAPE_START})${ESCAPE_END})[a-z][a-z0-9]{1,9})[_-][A-Za-z0-9_-]{24,}`, 'gu',
)
/** Prefixes of identifiers and checksums, which look as random as keys but are none. */
const IDENTIFIERS = new RegExp(`^(?:${[
  String.raw`sha\d*`, 'md5', 'hash', 'blob', 'commit', 'tree', 'rev', 'call', 'toolu', 'tool', 'chatcmpl', 'msg', 'resp', 'fc', 'rs', 'session', 'run',
  'job', 'req', 'trace', 'span', 'uuid', 'guid', 'id', 'build', String.raw`v\d*`,
].join('|')})[_-]`, 'u')

/** A name with a checksum of a usual length or a UUID behind it, and perhaps a few more plain words. */
const NAMED_DIGEST = new RegExp(`^(.+)([_-])(?:${[
  ...[32, 40, 56, 64, 96, 128].flatMap(length => [`[0-9a-f]{${String(length)}}`, `[0-9A-F]{${String(length)}}`]),
  '[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}',
].join('|')})(?:[_-](?:[a-z]{1,12}|[0-9]{1,4}))*$`, 'u')
/** Words that say a key follows, also as a part of a name such as `MY_API_KEY`, `x-auth-token` or `accessToken`. */
const SAYS_KEY = new RegExp([
  '(?<![A-Za-z])(?:[Aa][Pp][Ii]|[Aa]uth|AUTH)?(?:[Kk]eys?|KEYS?|[Tt]okens?|TOKENS?|[Ss]ecrets?|SECRETS?'
  + '|[Pp]ass(?:word|wd|phrase)s?|PASS(?:WORD|WD|PHRASE)S?'
  + '|[Pp]wd|PWD|[Cc]redentials?|CREDENTIALS?|[Aa]uth(?:orization)?|AUTH(?:ORIZATION)?|[Bb]earer|BEARER)(?![a-z])',
  '[a-z](?:Key|Token|Secret|Password|Credential)s?(?![a-z])',
].join('|'), 'u')
/** Marks that services put into their keys, although they are ordinary words. */
const KEY_MARK = /^shp|_(?:live|test|prod|sandbox)$/u
/** Characters before a word in which its context is looked for. */
const CONTEXT_CHARS = 80

/**
 * Whether a word is a name with a checksum or UUID behind it, as file names and page links have them, rather than a
 * key: the name is an ordinary word and neither it nor what introduces it speaks of a key.
 */
function isNamedDigest(word: string, before: string, after: string): boolean {
  const [, name = '', separator] = NAMED_DIGEST.exec(word) ?? []
  if (name === '' || SAYS_KEY.test(name) || KEY_MARK.test(name)) return false
  if (/^\.[a-z][a-z0-9]{1,5}(?![A-Za-z0-9])/u.test(after)) return true
  // An underscore is what most keys have behind their prefix, so there the word must be a longer one.
  const least = separator === '-' ? 3 : 4
  if (!name.split(/[_-]/u).some(part => part.length >= least && /^[a-z]*[aeiouy][a-z]*$/iu.test(part))) return false
  // The rest of the path or link that the word stands in introduces nothing, nor does the clause or argument before it.
  const introduction = before.replace(/[^\s"'`=:]*$/u, '').split(/[,;{}&?]/u).at(-1) ?? ''
  return !SAYS_KEY.test(introduction)
}

/**
 * Whether a word reads as random: letters and digits in one long run, or upper and lower case and digits mixed without
 * a longer stretch of ordinary letters.
 */
function isRandom(word: string): boolean {
  const count = (pattern: RegExp): number => word.match(pattern)?.length ?? 0
  if (count(/\d/gu) < 3 || count(/[A-Za-z]/gu) < 3) return false
  if (/[A-Za-z0-9]{24,}/u.test(word)) return !/[a-z]{7}/u.test(word)
  return count(/[A-Z]/gu) >= 3 && count(/[a-z]/gu) >= 3 && !/[a-z]{5}/u.test(word)
}

/**
 * Replace words that look like a key of a service whose format is not known. Only for text a person or program wrote:
 * identifiers and signatures of a protocol can look the same and must stay as they are. A checksum behind an ordinary
 * word, as in a file name, counts only when the text before it speaks of a key.
 * @param text - the text.
 * @param replace - gives the replacement of one key.
 * @param context - what stood before the text, such as the name of the field that holds it.
 * @returns the text, unchanged when it holds none.
 */
export function replaceUnknownKeys(text: string, replace: (key: string) => string, context: string = ''): string {
  return text.replace(KEY_SHAPE, (match, at: number) => {
    if (IDENTIFIERS.test(match) || !isRandom(match.replace(/^[a-z][a-z0-9]{0,9}[_-]/u, ''))) return match
    const before = `${at < CONTEXT_CHARS ? context : ''}${text.slice(Math.max(0, at - CONTEXT_CHARS), at)}`.slice(-CONTEXT_CHARS)
    const end = at + match.length
    return isNamedDigest(match, before, text.slice(end, end + 8)) ? match : replace(match)
  })
}

/**
 * Whether a text holds something that looks like a key, token or private key.
 * @param text - the text.
 * @returns true when it does.
 */
export function holdsKey(text: string): boolean {
  if (SECRET_PATTERNS.some(({ pattern }) => new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text))) return true
  let found = false
  replaceUnknownKeys(text, (key) => { found = true; return key })
  return found
}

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
