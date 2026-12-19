/**
 * Round-robin rotation over several API keys stored under one credential reference,
 * plus ordered provider/model failover routing for rate limits, quota exhaustion, server errors and timeouts.
 *
 * @module @hackdevcode/dsh-llm/key-pool
 */

import type { LlmFailure } from './types.ts'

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
 * Keys are separated by commas, semicolons, spaces or line breaks, so a list pasted one key per line works; no API key
 * contains whitespace. Blanks and duplicates are dropped.
 * @param raw - the credential exactly as stored.
 * @returns the distinct non-empty keys in stored order.
 */
export function splitApiKeys(raw: string): string[] {
  const seen = new Set<string>()
  for (const part of raw.split(/[,;\s]+/u)) {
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
    let rest: number
    if (retryAfterMs !== undefined && retryAfterMs > 0) rest = retryAfterMs
    else if (refusal === 'key') rest = Math.max(this.cooldownMs, KEY_REFUSED_REST_MS)
    else rest = this.cooldownMs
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

/** One provider and exact model route in an ordered failover chain. */
export interface FailoverRoute {
  /** Registered provider route id (for example `deepseek-api-key` or `ollama`). */
  readonly provider: string
  /** Exact model id served by {@link provider}. */
  readonly model: string
}

/** Failure category that triggers failover to the next configured route. */
export type FailoverReason = 'rate-limit' | 'quota' | 'outage'

/** Options for {@link RouteFailoverPool}. */
export interface RouteFailoverOptions {
  /** Clock in milliseconds; injectable for deterministic tests. */
  readonly now?: () => number
  /** Rest duration after a 429 or `RATE_LIMIT` without a provider hint. */
  readonly rateLimitCooldownMs?: number
  /** Rest duration after `QUOTA` or `ACCOUNT_QUOTA` without a provider hint. */
  readonly quotaCooldownMs?: number
  /** Rest duration after a server error, network failure or timeout without a provider hint. */
  readonly outageCooldownMs?: number
}

/** Default rest after an outage: long enough to stop hammering a down provider, short enough to come back soon. */
const OUTAGE_REST_MS = 30_000

/** Failure codes of a provider that is down or unreachable rather than refusing the request itself. */
const OUTAGE_CODES = new Set(['SERVER', 'TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'OVERLOADED'])

/**
 * Classify whether a normalized LLM failure should move the request to the next failover route: HTTP 429 /
 * `RATE_LIMIT`, `QUOTA` / `ACCOUNT_QUOTA`, or an outage (an HTTP 5xx status, `SERVER`, a network failure or a
 * timeout). A request the provider rejects on its merits (bad key, invalid request, refusal) does not fail over.
 * @param failure - failure code and optional HTTP status from the terminal stream chunk.
 * @returns `'rate-limit'`, `'quota'`, `'outage'`, or `undefined` when failover does not apply.
 */
export function isFailoverFailure(failure: Pick<LlmFailure, 'code' | 'status'>): FailoverReason | undefined {
  if (failure.code === 'QUOTA' || failure.code === 'ACCOUNT_QUOTA') return 'quota'
  if (failure.code === 'RATE_LIMIT' || failure.status === 429) return 'rate-limit'
  if (OUTAGE_CODES.has(failure.code) || /^HTTP_5\d\d$/u.test(failure.code)) return 'outage'
  if (failure.status !== undefined && failure.status >= 500 && failure.status <= 599) return 'outage'
  return undefined
}

/**
 * Canonical map key for one provider/model route.
 * @param route - provider and model pair.
 * @returns deterministic composite key for {@link RouteFailoverPool} maps.
 */
export function failoverRouteKey(route: FailoverRoute): string {
  return `${route.provider}\u0000${route.model}`
}

/**
 * Tracks an ordered failover chain of provider/model routes (for example cloud
 * providers ending at local Ollama) and rests routes hit by HTTP 429 or quota
 * exhaustion until their cooldown or provider reset time elapses.
 */
export class RouteFailoverPool {
  private chain: readonly FailoverRoute[] = Object.freeze([])
  private readonly now: () => number
  private readonly rateLimitCooldownMs: number
  private readonly quotaCooldownMs: number
  private readonly outageCooldownMs: number
  private readonly restingUntil = new Map<string, number>()
  private readonly explicitResetUntil = new Map<string, number>()

  /**
   * @param routes - ordered fallback routes (place local Ollama last when configured).
   * @param options - clock and default cooldown overrides.
   */
  constructor(routes: readonly FailoverRoute[] = [], options: RouteFailoverOptions = {}) {
    this.now = options.now ?? Date.now
    this.rateLimitCooldownMs = options.rateLimitCooldownMs ?? DEFAULT_COOLDOWN_MS
    this.quotaCooldownMs = options.quotaCooldownMs ?? KEY_REFUSED_REST_MS
    this.outageCooldownMs = options.outageCooldownMs ?? OUTAGE_REST_MS
    this.setRoutes(routes)
  }

  /**
   * Replace the configured failover chain, dropping blank or duplicate routes.
   * @param routes - ordered failover routes.
   */
  setRoutes(routes: readonly FailoverRoute[]): void {
    const seen = new Set<string>()
    const normalized: FailoverRoute[] = []
    for (const route of routes) {
      const provider = route.provider.trim()
      const model = route.model.trim()
      if (provider.length === 0 || model.length === 0) continue
      const entry: FailoverRoute = Object.freeze({ provider, model })
      const key = failoverRouteKey(entry)
      if (seen.has(key)) continue
      seen.add(key)
      normalized.push(entry)
    }
    this.chain = Object.freeze(normalized)
  }

  /**
   * Return the configured failover chain in order.
   * @returns frozen list of failover routes.
   */
  routes(): readonly FailoverRoute[] {
    return this.chain
  }

  /**
   * Pick the initial route for a request starting at `primary`. Returns the
   * first healthy registered route in `[primary, ...failover]` not in
   * `exclude`; if every available route is currently resting and none have been
   * attempted yet, returns the one whose rest ends soonest so the caller still
   * attempts one provider or surfaces its reset time. An unregistered primary
   * has no route: failover never substitutes another provider for the route the
   * caller requested, so the caller reports `NO_ADAPTER` instead.
   * @param primary - caller's requested provider/model route.
   * @param isRegistered - predicate reporting whether a provider adapter is mounted.
   * @param exclude - route keys already tried in this request.
   * @returns the chosen route, or `undefined` if the primary is unregistered or every candidate was excluded.
   */
  nextRoute(
    primary: FailoverRoute,
    isRegistered: (provider: string) => boolean = () => true,
    exclude: ReadonlySet<string> = new Set(),
  ): FailoverRoute | undefined {
    const healthy = this.nextHealthyRoute(primary, isRegistered, exclude)
    if (healthy !== undefined) return healthy
    const candidates = this.availableChain(primary, isRegistered, exclude)
    const [first, ...rest] = candidates
    if (first === undefined) return undefined
    let soonest = first
    let soonestUntil = this.restingUntil.get(failoverRouteKey(first)) ?? Number.POSITIVE_INFINITY
    for (const candidate of rest) {
      const until = this.restingUntil.get(failoverRouteKey(candidate)) ?? Number.POSITIVE_INFINITY
      if (until < soonestUntil) {
        soonest = candidate
        soonestUntil = until
      }
    }
    return soonest
  }

  /**
   * Return the next unattempted, registered, non-resting route in
   * `[primary, ...failover]`, or `undefined` when none remain healthy or the
   * primary provider is unregistered.
   * @param primary - caller's requested provider/model route.
   * @param isRegistered - predicate reporting whether a provider adapter is mounted.
   * @param exclude - route keys already tried in this request.
   * @returns the next healthy route, or `undefined`.
   */
  nextHealthyRoute(
    primary: FailoverRoute,
    isRegistered: (provider: string) => boolean = () => true,
    exclude: ReadonlySet<string> = new Set(),
  ): FailoverRoute | undefined {
    const at = this.now()
    for (const candidate of this.availableChain(primary, isRegistered, exclude)) {
      if ((this.restingUntil.get(failoverRouteKey(candidate)) ?? 0) <= at) return candidate
    }
    return undefined
  }

  /**
   * Mark a route as resting after a 429, quota failure or outage.
   * @param route - route that failed.
   * @param reason - whether the provider rate-limited, exhausted quota, or was down.
   * @param retryAfterMs - optional provider reset hint in milliseconds.
   */
  report(route: FailoverRoute, reason: FailoverReason, retryAfterMs?: number): void {
    const key = failoverRouteKey(route)
    const at = this.now()
    const hasHint = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
    let rest: number
    if (hasHint) rest = retryAfterMs
    else if (reason === 'quota') rest = this.quotaCooldownMs
    else if (reason === 'outage') rest = this.outageCooldownMs
    else rest = this.rateLimitCooldownMs
    this.restingUntil.set(key, at + rest)
    if (hasHint) this.explicitResetUntil.set(key, at + retryAfterMs)
    else this.explicitResetUntil.delete(key)
  }

  /**
   * Clear any recorded rest for a route that just succeeded.
   * @param route - route that completed normally.
   */
  clearRest(route: FailoverRoute): void {
    const key = failoverRouteKey(route)
    this.restingUntil.delete(key)
    this.explicitResetUntil.delete(key)
  }

  /**
   * Remaining rest time in milliseconds for a route, or zero if healthy.
   * @param route - route to inspect.
   * @returns remaining cooldown in milliseconds.
   */
  readyInMs(route: FailoverRoute): number {
    return Math.max(0, (this.restingUntil.get(failoverRouteKey(route)) ?? 0) - this.now())
  }

  /**
   * Earliest positive provider-reported reset delay across `routes`, or
   * `undefined` when no route in `routes` reported a future reset time.
   * @param routes - routes attempted or considered for a request.
   * @returns soonest reset delay in milliseconds, or `undefined`.
   */
  earliestResetInMs(routes: readonly FailoverRoute[]): number | undefined {
    const at = this.now()
    let soonest: number | undefined
    for (const route of routes) {
      const until = this.explicitResetUntil.get(failoverRouteKey(route))
      if (until === undefined) continue
      const remaining = until - at
      if (remaining > 0 && (soonest === undefined || remaining < soonest)) soonest = remaining
    }
    return soonest
  }

  private availableChain(
    primary: FailoverRoute,
    isRegistered: (provider: string) => boolean,
    exclude: ReadonlySet<string>,
  ): FailoverRoute[] {
    // An unregistered primary is a configuration failure, not a failover trigger:
    // substituting a chain route would silently change providers.
    if (!isRegistered(primary.provider)) return []
    const ordered: FailoverRoute[] = []
    const seen = new Set<string>()
    const pushIf = (route: FailoverRoute): void => {
      const key = failoverRouteKey(route)
      if (seen.has(key) || exclude.has(key) || !isRegistered(route.provider)) return
      seen.add(key)
      ordered.push(route)
    }
    pushIf(primary)
    for (const route of this.chain) pushIf(route)
    return ordered
  }
}
