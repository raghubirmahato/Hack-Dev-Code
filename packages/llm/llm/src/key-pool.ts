/**
 * Round-robin rotation over several API keys stored under one credential reference.
 *
 * @module @hackdevcode/dsh-llm/key-pool
 */

/** Milliseconds a key rests after the provider rejected it for rate limiting. */
const DEFAULT_COOLDOWN_MS = 60_000

/**
 * Milliseconds a key rests after the provider refused the key itself (invalid, revoked, or out of balance): such a key
 * does not recover within a rate-limit window, so it stays out of the rotation far longer.
 */
const KEY_REFUSED_REST_MS = 15 * 60_000

/**
 * Why a provider refused a key: `rate-limit` is a throttle that lifts by itself; `key` means the key itself was
 * refused (invalid, revoked, or out of balance), which waiting does not fix.
 */
export type KeyRefusal = 'rate-limit' | 'key'

/** Longest a request waits for a resting key before it is sent anyway. */
export const MAX_KEY_WAIT_MS = 60_000

/**
 * Wait until a resting key may be used again, so a request does not spend itself on a key that is
 * certain to be refused. Resolves early when the signal aborts.
 * @param ms - remaining rest, capped at {@link MAX_KEY_WAIT_MS}.
 * @param signal - the request's abort signal.
 */
export async function waitForKey(ms: number, signal?: AbortSignal): Promise<void> {
  const wait = Math.min(Math.max(0, ms), MAX_KEY_WAIT_MS)
  if (wait === 0 || signal?.aborted === true) return
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, wait)
    signal?.addEventListener('abort', done, { once: true })
  })
}

/**
 * Split one stored credential into its individual keys.
 * Keys are separated by commas or semicolons; a space or line break inside one key is left for key
 * validation to refuse. Blanks and duplicates are dropped.
 * @param raw - the credential exactly as stored.
 * @returns the distinct non-empty keys in stored order.
 */
export function splitApiKeys(raw: string): string[] {
  const seen = new Set<string>()
  for (const part of raw.split(/[,;]+/)) {
    const key = part.trim()
    if (key.length > 0) seen.add(key)
  }
  return [...seen]
}

/** Most sessions whose key the pool remembers per process; the oldest is forgotten first. */
const MAX_AFFINITIES = 2_048

/**
 * Rotates through the keys of each credential reference, resting a key that the provider throttled.
 *
 * A request may name an affinity, normally its session: that session keeps the key it was given while the key is
 * usable, because providers cache a prompt prefix per account and a key change would send the whole conversation
 * uncached again. New sessions still take the keys in turn, so several sessions share the keys out, and a session
 * whose key rests moves to the next usable one and stays there.
 */
export class ApiKeyPool {
  private readonly cursor = new Map<string, number>()
  private readonly restingUntil = new Map<string, number>()
  /** Keys resting because the provider refused the key itself; waiting for them is pointless. */
  private readonly refusedKeys = new Set<string>()
  /** The key each affinity was last given, by credential reference and affinity; insertion order is recency. */
  private readonly affinities = new Map<string, string>()

  /**
   * @param now - clock in milliseconds; injectable for deterministic tests.
   * @param cooldownMs - how long a reported key rests before it is offered again.
   */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly cooldownMs: number = DEFAULT_COOLDOWN_MS,
  ) {}

  /**
   * Choose the key for the next request.
   * @param ref - credential reference the keys were stored under.
   * @param raw - the stored credential, one key or several.
   * @param affinity - what should keep one key while it is usable, normally the session id; unset rotates each request.
   * @returns the affinity's key while it is usable, otherwise the next rested key; when every key is resting, the one
   * that rests the shortest.
   */
  next(ref: string, raw: string, affinity?: string): string {
    const keys = splitApiKeys(raw)
    const [only] = keys
    if (keys.length <= 1) return only ?? raw
    const at = this.now()
    const slot = affinity === undefined || affinity === '' ? undefined : `${ref}\u0000${affinity}`
    if (slot !== undefined) {
      const kept = this.affinities.get(slot)
      if (kept !== undefined && keys.includes(kept) && (this.restingUntil.get(kept) ?? 0) <= at) {
        // Refresh its recency so an active session is the last to be forgotten.
        this.affinities.delete(slot)
        this.affinities.set(slot, kept)
        return kept
      }
    }
    const chosen = this.rotate(ref, keys, at)
    if (slot !== undefined) {
      this.affinities.delete(slot)
      this.affinities.set(slot, chosen)
      if (this.affinities.size > MAX_AFFINITIES) this.affinities.delete(this.affinities.keys().next().value ?? '')
    }
    return chosen
  }

  /**
   * Take the next key in turn, skipping resting ones.
   * @param ref - credential reference.
   * @param keys - its keys, at least two.
   * @param at - the current time.
   * @returns the chosen key.
   */
  private rotate(ref: string, keys: readonly string[], at: number): string {
    const start = (this.cursor.get(ref) ?? 0) % keys.length
    let chosen = start
    let soonestUntil = Number.POSITIVE_INFINITY
    for (let step = 0; step < keys.length; step++) {
      const index = (start + step) % keys.length
      const until = this.restingUntil.get(keys[index] ?? '') ?? 0
      if (until <= at) {
        chosen = index
        break
      }
      if (until < soonestUntil) {
        soonestUntil = until
        chosen = index
      }
    }
    this.cursor.set(ref, chosen + 1)
    return keys[chosen] ?? keys[0] ?? ''
  }

  /**
   * Rest a key the provider throttled or rejected so the next requests use another one.
   * @param key - the key that failed.
   * @param retryAfterMs - the provider's own wait hint, when it gave one.
   * @param refusal - why it failed; a refused key rests far longer than a throttled one unless the provider named a wait.
   */
  report(key: string, retryAfterMs?: number, refusal: KeyRefusal = 'rate-limit'): void {
    const rest = retryAfterMs !== undefined && retryAfterMs > 0 ? retryAfterMs
      : refusal === 'key' ? Math.max(this.cooldownMs, KEY_REFUSED_REST_MS) : this.cooldownMs
    this.restingUntil.set(key, this.now() + rest)
    if (refusal === 'key') this.refusedKeys.add(key)
    else this.refusedKeys.delete(key)
  }

  /**
   * How long a request should wait before using a key: its remaining rest after a throttle, and zero once it may be
   * used again or when the provider refused the key itself, since waiting cannot fix that key and the request should
   * fail at once with the provider's own reason.
   * @param key - a key previously returned by {@link next}.
   * @returns the remaining rest in milliseconds.
   */
  readyInMs(key: string): number {
    if (this.refusedKeys.has(key)) return 0
    return Math.max(0, (this.restingUntil.get(key) ?? 0) - this.now())
  }

  /**
   * Number of keys stored under a credential, for diagnostics.
   * @param raw - the stored credential.
   * @returns how many distinct keys it holds.
   */
  static count(raw: string): number {
    return splitApiKeys(raw).length
  }
}
