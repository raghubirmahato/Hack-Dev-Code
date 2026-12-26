/**
 * Provider-owned request-retry policy configuration and resolution.
 *
 * Adapters expose one resolved policy per registered provider route; the
 * optional dsh-llm-retry plugin executes it on the agent's failed-step extension point.
 *
 * @module @hackdevcode/dsh-llm/retry-policy
 */

import z from '@hackdevcode/schemastery'
import { MAX_TIMER_DELAY_MS } from '@hackdevcode/dsh-timeout'
import { EMPTY_RESPONSE_CODE, RETRY_CODE_CHOICES } from './error.ts'
import type { BuiltinLlmFailureCode } from './error.ts'

const DEFAULT_MAX_RETRIES = 5
// A dropped connection is waited out: with at most 15 s between tries, 130 retries cover about half an hour offline,
// after which the failed step runs again from where it stopped.
const DEFAULT_NETWORK_RETRIES = 130
/** Failure codes that mean the connection itself failed, which {@link retryBudget} gives the longer network budget. */
export const NETWORK_FAILURE_CODES: readonly string[] = Object.freeze(['TRANSPORT', 'STREAM_CLOSED'])
// A provider outage often lasts minutes: with the same delay cap, 15 retries cover about nine of them.
const DEFAULT_OUTAGE_RETRIES = 15
const DEFAULT_INITIAL_DELAY_MS = 500
// Free tiers (Gemini, OpenRouter, Groq) often ask for 20 to 60 s after a rate limit; a shorter cap gave up at once.
const DEFAULT_MAX_DELAY_MS = 60_000
const DEFAULT_JITTER_RATIO = 0.1
const DEFAULT_RETRYABLE_CODES: readonly BuiltinLlmFailureCode[] = Object.freeze([
  EMPTY_RESPONSE_CODE,
  'INVALID_TOOL_ARGUMENTS',
  // A gateway's error page or a broken event in place of a reply; the next attempt usually gets a real one.
  'MALFORMED_RESPONSE',
  'RATE_LIMIT',
  // A stream the provider dropped mid-reply is as transient as a transport failure.
  'STREAM_CLOSED',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
])

/** Bounded exponential backoff with symmetric jitter around each local delay. */
export interface BackoffConfig {
  /** Initial local exponential-backoff delay in milliseconds (default 500). */
  initialDelayMs?: number
  /** Maximum locally scheduled or accepted provider delay in milliseconds (default 60000). */
  maxDelayMs?: number
  /** Symmetric random multiplier range around one (default 0.1). */
  jitterRatio?: number
}

/** Current bounded transient retry behavior for one provider route. */
export interface NormalRetryPolicyConfig {
  /** Retry only configured transient failure codes. */
  mode: 'normal'
  /**
   * Maximum eligible retries after the first request (default 5). A configured value also bounds the retries of a
   * provider outage (`SERVER`), which otherwise get 15.
   */
  maxRetries?: number
  /**
   * Retries for a failed connection (`TRANSPORT`, `STREAM_CLOSED`), so a task waits out a network outage and
   * resumes at the same step (default 130; never fewer than `maxRetries`).
   */
  networkRetries?: number
  /** Stable failure codes eligible for this policy. */
  retryableCodes?: string[]
  /** Local exponential-backoff and jitter configuration. */
  backoff?: BackoffConfig
}

/** Unbounded retry behavior for every model-request failure on one provider route. */
export interface AlwaysRetryPolicyConfig {
  /** Retry every model-request failure until success, cancellation, or disposal. */
  mode: 'always'
  /** Local exponential-backoff and jitter configuration. */
  backoff?: BackoffConfig
}

/** Provider-owned model-request retry policy configuration. */
export type RetryPolicyConfig = NormalRetryPolicyConfig | AlwaysRetryPolicyConfig

/** Fully resolved backoff shared by both retry modes. */
export interface ResolvedRetryBackoff {
  readonly initialDelayMs: number
  readonly maxDelayMs: number
  readonly jitterRatio: number
}

/** Fully resolved bounded transient retry policy. */
export interface ResolvedNormalRetryPolicy extends ResolvedRetryBackoff {
  readonly mode: 'normal'
  readonly maxRetries: number
  readonly networkRetries: number
  /** Retries for a provider outage (`SERVER`): the configured `maxRetries`, or a longer default without one. */
  readonly outageRetries: number
  readonly retryableCodes: readonly string[]
}

/** Fully resolved unbounded retry policy. */
export interface ResolvedAlwaysRetryPolicy extends ResolvedRetryBackoff {
  readonly mode: 'always'
}

/** Immutable provider policy captured when its adapter route is registered. */
export type ResolvedRetryPolicy = ResolvedNormalRetryPolicy | ResolvedAlwaysRetryPolicy

// Field bounds live in the schema so settings forms can read them; resolveRetryPolicy
// additionally enforces the cross-field rules no field bound expresses.
const backoffSchema: z<BackoffConfig> = z.object({
  initialDelayMs: z.number().min(Number.MIN_VALUE).max(MAX_TIMER_DELAY_MS).default(DEFAULT_INITIAL_DELAY_MS),
  maxDelayMs: z.number().min(Number.MIN_VALUE).max(MAX_TIMER_DELAY_MS).default(DEFAULT_MAX_DELAY_MS),
  jitterRatio: z.number().min(0).max(1).default(DEFAULT_JITTER_RATIO),
})

const normalPolicySchema: z<NormalRetryPolicyConfig> = z.object({
  mode: z.const('normal').required(),
  // No schema default: the resolver has to tell a configured count, which also bounds outage retries, from none.
  maxRetries: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER),
  networkRetries: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_NETWORK_RETRIES),
  // The constant branches publish the built-in choices to settings forms; the
  // string branch admits codes that other providers raise.
  retryableCodes: z.array(z.union([...RETRY_CODE_CHOICES.map(code => z.const(code)), z.string().min(1)]))
    .min(1).default([...DEFAULT_RETRYABLE_CODES]),
  backoff: backoffSchema,
})

const alwaysPolicySchema: z<AlwaysRetryPolicyConfig> = z.object({
  mode: z.const('always').required(),
  backoff: backoffSchema,
})

/** Cordis schema embedded by each concrete provider configuration. */
export const RetryPolicySchema: z<RetryPolicyConfig> = z.union([
  normalPolicySchema,
  alwaysPolicySchema,
])

const NORMAL_POLICY_KEYS: ReadonlySet<string> = new Set([
  'mode', 'maxRetries', 'networkRetries', 'retryableCodes', 'backoff',
])
// Layered configuration can retain normal-only fields after switching modes;
// always mode ignores those inactive values while still rejecting unknown keys.
const ALWAYS_POLICY_KEYS: ReadonlySet<string> = new Set([
  'mode', 'maxRetries', 'networkRetries', 'retryableCodes', 'backoff',
])
const BACKOFF_KEYS: ReadonlySet<string> = new Set(['initialDelayMs', 'maxDelayMs', 'jitterRatio'])

function validateKeys(value: object, allowed: ReadonlySet<string>, path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${path}: unknown key "${key}"`)
  }
}

function resolveBackoff(config: BackoffConfig | undefined, path: string): ResolvedRetryBackoff {
  if (config !== undefined) validateKeys(config, BACKOFF_KEYS, path)
  const initialDelayMs = config?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS
  const maxDelayMs = config?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS
  const jitterRatio = config?.jitterRatio ?? DEFAULT_JITTER_RATIO

  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0 || initialDelayMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`${path}.initialDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0 || maxDelayMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`${path}.maxDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (initialDelayMs > maxDelayMs) {
    throw new Error(`${path}.initialDelayMs must be less than or equal to maxDelayMs`)
  }
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
    throw new Error(`${path}.jitterRatio must be between 0 and 1`)
  }

  return Object.freeze({ initialDelayMs, maxDelayMs, jitterRatio })
}

/**
 * Validate, default, and detach one provider-owned retry policy.
 * @param config - optional provider configuration; omission selects normal defaults.
 * @param path - diagnostic path naming the provider config that owns the value.
 * @returns an immutable policy safe to capture in provider registration state.
 */
export function resolveRetryPolicy(
  config: RetryPolicyConfig | undefined,
  path: string,
): ResolvedRetryPolicy {
  if (config === undefined) {
    return Object.freeze({
      mode: 'normal',
      maxRetries: DEFAULT_MAX_RETRIES,
      networkRetries: DEFAULT_NETWORK_RETRIES,
      outageRetries: DEFAULT_OUTAGE_RETRIES,
      retryableCodes: DEFAULT_RETRYABLE_CODES,
      ...resolveBackoff(undefined, `${path}.backoff`),
    })
  }

  switch (config.mode) {
    case 'normal': {
      validateKeys(config, NORMAL_POLICY_KEYS, path)
      const maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES
      const networkRetries = config.networkRetries ?? DEFAULT_NETWORK_RETRIES
      if (!Number.isSafeInteger(networkRetries) || networkRetries < 0) {
        throw /* plain-error: Provider retry-policy config validation invariant matching sibling checks. */ new Error(
          `${path}.networkRetries must be a non-negative safe integer`,
        )
      }
      const retryableCodes = config.retryableCodes ?? [...DEFAULT_RETRYABLE_CODES]
      if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) {
        throw new Error(`${path}.maxRetries must be a non-negative safe integer`)
      }
      if (retryableCodes.length === 0) {
        throw new Error(`${path}.retryableCodes must not be empty`)
      }
      if (retryableCodes.some(code => typeof code !== 'string' || code.length === 0)) {
        throw new Error(`${path}.retryableCodes must contain only non-empty strings`)
      }
      if (new Set(retryableCodes).size !== retryableCodes.length) {
        throw new Error(`${path}.retryableCodes must not contain duplicates`)
      }
      return Object.freeze({
        mode: 'normal',
        maxRetries,
        networkRetries,
        outageRetries: config.maxRetries ?? DEFAULT_OUTAGE_RETRIES,
        retryableCodes: Object.freeze([...retryableCodes]),
        ...resolveBackoff(config.backoff, `${path}.backoff`),
      })
    }
    case 'always':
      validateKeys(config, ALWAYS_POLICY_KEYS, path)
      return Object.freeze({
        mode: 'always',
        ...resolveBackoff(config.backoff, `${path}.backoff`),
      })
    default:
      throw new Error(`${path}.mode must be "normal" or "always"`)
  }
}

/** The retry budget a failure draws on, counted separately from the others. */
export type RetryFailureClass = 'network' | 'outage' | 'other'

/**
 * Classify a failure by the retry budget it draws on.
 * @param code - the failure code.
 * @returns `network` for a failed connection, `outage` for a provider server error, `other` for the rest.
 */
export function retryFailureClass(code: string): RetryFailureClass {
  if (NETWORK_FAILURE_CODES.includes(code)) return 'network'
  return code === 'SERVER' ? 'outage' : 'other'
}

/**
 * How many retries a normal policy allows for one failure: the network budget for a failed connection, the outage
 * budget for a provider server error, the general one otherwise.
 * @param policy - the resolved normal policy.
 * @param code - the failure code.
 * @returns the retry budget.
 */
export function retryBudget(policy: ResolvedNormalRetryPolicy, code: string): number {
  switch (retryFailureClass(code)) {
    case 'network': return Math.max(policy.maxRetries, policy.networkRetries)
    case 'outage': return policy.outageRetries
    case 'other': return policy.maxRetries
  }
}
