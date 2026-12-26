import { describe, expect, it } from 'vitest'
import Schema from '@hackdevcode/schemastery'
import {
  LLM_FAILURE_CODES,
  resolveRetryPolicy,
  retryBudget,
  RETRY_CODE_CHOICES,
  RetryPolicySchema,
} from '@hackdevcode/dsh-llm'
import type { RetryPolicyConfig } from '@hackdevcode/dsh-llm'
import { MAX_TIMER_DELAY_MS } from '@hackdevcode/dsh-timeout'

describe('provider retry policy', () => {
  it('resolves immutable normal defaults', () => {
    const policy = resolveRetryPolicy(undefined, 'provider.retryPolicy')

    expect(policy).toEqual({
      mode: 'normal',
      maxRetries: 5,
      networkRetries: 130,
      outageRetries: 15,
      retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE', 'RATE_LIMIT', 'STREAM_CLOSED', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
      initialDelayMs: 500,
      maxDelayMs: 60_000,
      jitterRatio: 0.1,
    })
    expect(Object.isFrozen(policy)).toBe(true)
    if (policy.mode !== 'normal') throw new Error('expected normal policy')
    expect(Object.isFrozen(policy.retryableCodes)).toBe(true)
  })

  it('resolves and detaches a configured normal policy', () => {
    const retryableCodes = ['BUSY']
    const config: RetryPolicyConfig = {
      mode: 'normal',
      maxRetries: 4,
      retryableCodes,
      backoff: {
        initialDelayMs: 25,
        maxDelayMs: 100,
        jitterRatio: 0,
      },
    }

    const policy = resolveRetryPolicy(config, 'provider.retryPolicy')
    retryableCodes.push('LATE')

    expect(policy).toEqual({
      mode: 'normal',
      maxRetries: 4,
      networkRetries: 130,
      outageRetries: 4,
      retryableCodes: ['BUSY'],
      initialDelayMs: 25,
      maxDelayMs: 100,
      jitterRatio: 0,
    })
  })

  it('resolves always mode with default backoff', () => {
    expect(resolveRetryPolicy({ mode: 'always' }, 'provider.retryPolicy')).toEqual({
      mode: 'always',
      initialDelayMs: 500,
      maxDelayMs: 60_000,
      jitterRatio: 0.1,
    })
    expect(RetryPolicySchema).toBeDefined()
  })

  it('ignores normal-only fields retained after switching to always mode', () => {
    const layered = {
      mode: 'always',
      maxRetries: 5,
      retryableCodes: ['SERVER'],
    } as unknown as RetryPolicyConfig

    expect(resolveRetryPolicy(layered, 'provider.retryPolicy')).toEqual({
      mode: 'always',
      initialDelayMs: 500,
      maxDelayMs: 60_000,
      jitterRatio: 0.1,
    })
  })

  it.each([
    [{ mode: 'normal', maxRetries: -1 }, /maxRetries/],
    [{ mode: 'normal', maxRetries: 1.5 }, /maxRetries/],
    [{ mode: 'normal', maxRetries: Number.MAX_SAFE_INTEGER + 1 }, /maxRetries/],
    [{ mode: 'always', backoff: { initialDelayMs: 0 } }, /initialDelayMs/],
    [{ mode: 'normal', backoff: { maxDelayMs: Number.POSITIVE_INFINITY } }, /maxDelayMs/],
    [{ mode: 'normal', backoff: { initialDelayMs: MAX_TIMER_DELAY_MS + 1 } }, /initialDelayMs/],
    [{ mode: 'always', backoff: { maxDelayMs: MAX_TIMER_DELAY_MS + 1 } }, /maxDelayMs/],
    [{ mode: 'normal', backoff: { initialDelayMs: 20, maxDelayMs: 10 } }, /less than or equal/],
    [{ mode: 'always', backoff: { jitterRatio: 1.1 } }, /jitterRatio/],
    [{ mode: 'normal', retryableCodes: [] }, /must not be empty/],
    [{ mode: 'normal', retryableCodes: ['SERVER', 'SERVER'] }, /duplicates/],
    [{ mode: 'normal', retryableCodes: [''] }, /non-empty strings/],
    [{ mode: 'normal', retryableCodes: [429] }, /non-empty strings/],
    [{ mode: 'normal', maxRetires: 1 }, /unknown key "maxRetires"/],
    [{ mode: 'always', backoff: { initialDelay: 1 } }, /unknown key "initialDelay"/],
    [{ mode: 'sometimes' }, /mode must be "normal" or "always"/],
  ] as const)('rejects invalid policy %#', (config, message) => {
    expect(() => {
      resolveRetryPolicy(config as unknown as RetryPolicyConfig, 'provider.retryPolicy')
    }).toThrow(message)
  })

  it.each<[string, RetryPolicyConfig]>([
    ['a zero delay', { mode: 'always', backoff: { initialDelayMs: 0 } }],
    ['an empty code list', { mode: 'normal', retryableCodes: [] }],
    ['a blank code', { mode: 'normal', retryableCodes: [''] }],
  ])('declares the resolver bound on %s in the schema', (_name, config) => {
    expect(() => RetryPolicySchema(config)).toThrow()
  })

  it('accepts the smallest values inside the schema bounds and still defaults the codes', () => {
    expect(RetryPolicySchema({ mode: 'normal', retryableCodes: ['X'], backoff: { initialDelayMs: Number.MIN_VALUE } }))
      .toMatchObject({ retryableCodes: ['X'], backoff: { initialDelayMs: Number.MIN_VALUE } })
    expect(RetryPolicySchema({ mode: 'normal' })).toMatchObject({
      retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE', 'RATE_LIMIT', 'STREAM_CLOSED', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
    })
  })

  it('publishes the retry choices through the serialized schema and still admits other codes', () => {
    const restored = new Schema(JSON.parse(JSON.stringify(RetryPolicySchema.toJSON())) as Schema<RetryPolicyConfig>)
    const normal = restored.list?.find(branch => branch.dict?.['mode']?.value === 'normal')
    const item = normal?.dict?.['retryableCodes']?.inner
    const choices = item?.list?.flatMap((branch): unknown[] => {
      const value: unknown = branch.value
      return branch.type === 'const' ? [value] : []
    })
    expect(choices).toEqual([...RETRY_CODE_CHOICES])
    expect(RETRY_CODE_CHOICES).toEqual(
      Object.keys(LLM_FAILURE_CODES).filter(code => 'retryChoice' in LLM_FAILURE_CODES[code as keyof typeof LLM_FAILURE_CODES]),
    )
    expect(restored({ mode: 'normal', retryableCodes: ['SERVER', 'Overloaded_529'] }))
      .toMatchObject({ retryableCodes: ['SERVER', 'Overloaded_529'] })
    expect(() => restored({ mode: 'normal', retryableCodes: [''] })).toThrow()
    // A stream the provider dropped mid-reply is retried by default, like a transport failure.
    expect(RETRY_CODE_CHOICES).toContain('STREAM_CLOSED')
    const defaults = resolveRetryPolicy(undefined, 'provider.retryPolicy')
    expect(defaults.mode === 'normal' ? defaults.retryableCodes : []).toContain('STREAM_CLOSED')
  })
})

describe('network retry budget', () => {
  it('gives a failed connection the longer network budget and every other failure the general one', () => {
    const policy = resolveRetryPolicy({ mode: 'normal', maxRetries: 3, networkRetries: 30 }, 'provider.retryPolicy')
    if (policy.mode !== 'normal') throw new Error('expected normal policy')
    expect(retryBudget(policy, 'TRANSPORT')).toBe(30)
    expect(retryBudget(policy, 'STREAM_CLOSED')).toBe(30)
    expect(retryBudget(policy, 'RATE_LIMIT')).toBe(3)
    // A network budget below the general one never shortens it.
    const short = resolveRetryPolicy({ mode: 'normal', maxRetries: 6, networkRetries: 2 }, 'provider.retryPolicy')
    if (short.mode !== 'normal') throw new Error('expected normal policy')
    expect(retryBudget(short, 'TRANSPORT')).toBe(6)
    expect(() => resolveRetryPolicy({ mode: 'normal', networkRetries: -1 }, 'p')).toThrow('networkRetries')
  })

  it('waits out a provider outage longer unless maxRetries is configured', () => {
    const budgets = (config: RetryPolicyConfig | undefined): number[] => {
      const policy = resolveRetryPolicy(config, 'provider.retryPolicy')
      if (policy.mode !== 'normal') throw new Error('expected normal policy')
      return ['SERVER', 'TIMEOUT', 'RATE_LIMIT'].map(code => retryBudget(policy, code))
    }
    expect(budgets(undefined)).toEqual([15, 5, 5])
    // A policy that passed the config schema without a retry count still counts as unconfigured.
    expect(budgets(RetryPolicySchema({ mode: 'normal' }))).toEqual([15, 5, 5])
    expect(budgets(RetryPolicySchema({ mode: 'normal', maxRetries: 5 }))).toEqual([5, 5, 5])
    expect(budgets({ mode: 'normal', maxRetries: 0 })).toEqual([0, 0, 0])
  })
})
