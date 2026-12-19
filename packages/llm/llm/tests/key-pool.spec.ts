import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime, {
  ApiKeyPool,
  createUserMessage,
  isFailoverFailure,
  LlmAdapter,
  LlmError,
  RouteFailoverPool,
  splitApiKeys,
  waitForKey,
  type GenerateOptions,
  type StreamChunk,
} from '../src/index.ts'

describe('splitApiKeys', () => {
  it('splits on commas and semicolons and drops blanks and duplicates', () => {
    expect(splitApiKeys(' a,b;c ,, a, d ')).toEqual(['a', 'b', 'c', 'd'])
  })

  it('splits a list pasted one key per line or separated by spaces', () => {
    expect(splitApiKeys('sk-one\nsk-two\r\nsk-three')).toEqual(['sk-one', 'sk-two', 'sk-three'])
    expect(splitApiKeys('sk-one sk-two\tsk-one')).toEqual(['sk-one', 'sk-two'])
    expect(splitApiKeys('  \n ')).toEqual([])
  })
})

describe('ApiKeyPool', () => {
  it('returns a single key unchanged', () => {
    expect(new ApiKeyPool().next('REF', 'only')).toBe('only')
  })

  it('rotates through the keys in order', () => {
    const pool = new ApiKeyPool()
    const seen = Array.from({ length: 5 }, () => pool.next('REF', 'a,b,c'))
    expect(seen).toEqual(['a', 'b', 'c', 'a', 'b'])
  })

  it('keeps a session on its key so the provider\'s prompt cache stays warm, and shares keys out across sessions', () => {
    const pool = new ApiKeyPool()
    const first = Array.from({ length: 3 }, () => pool.next('REF', 'a,b,c', 'session-1'))
    expect(first).toEqual(['a', 'a', 'a'])
    expect(pool.next('REF', 'a,b,c', 'session-2')).toBe('b')
    expect(pool.next('REF', 'a,b,c', 'session-3')).toBe('c')
    expect(pool.next('REF', 'a,b,c', 'session-1')).toBe('a')
    // Without an affinity each request still takes the next key in turn.
    expect(pool.next('REF', 'a,b,c')).toBe('a')
    // The same session under another reference has its own key.
    expect(pool.next('OTHER', 'x,y', 'session-1')).toBe('x')
  })

  it('moves a session off a resting key and keeps it on the new one', () => {
    let now = 0
    const pool = new ApiKeyPool(() => now, 1000)
    expect(pool.next('REF', 'a,b,c', 's')).toBe('a')
    pool.report('a')
    expect(pool.next('REF', 'a,b,c', 's')).toBe('b')
    now = 2000
    // The old key rested its time out, but the session stays where it moved.
    expect(pool.next('REF', 'a,b,c', 's')).toBe('b')
    // A key removed from the credential is not kept.
    expect(pool.next('REF', 'a,c', 's')).not.toBe('b')
  })

  it('forgets the least recently used session once it holds too many', () => {
    const pool = new ApiKeyPool()
    expect(pool.next('REF', 'a,b', 'oldest')).toBe('a')
    for (let index = 0; index < 2_048; index++) pool.next('REF', 'a,b', `s${String(index)}`)
    // 2,048 newer sessions pushed the first one out, so it rotates like a new session.
    const cursorKey = pool.next('REF', 'a,b')
    expect(pool.next('REF', 'a,b', 'oldest')).not.toBe(cursorKey)
  })

  it('keeps a separate position per reference', () => {
    const pool = new ApiKeyPool()
    expect(pool.next('ONE', 'a,b')).toBe('a')
    expect(pool.next('TWO', 'x,y')).toBe('x')
    expect(pool.next('ONE', 'a,b')).toBe('b')
  })

  it('skips a resting key until its cooldown ends', () => {
    let now = 0
    const pool = new ApiKeyPool(() => now, 1000)
    pool.report('b')
    expect(Array.from({ length: 4 }, () => pool.next('REF', 'a,b,c'))).toEqual(['a', 'c', 'a', 'c'])
    now = 1000
    expect(pool.next('REF', 'a,b,c')).toBe('a')
    expect(pool.next('REF', 'a,b,c')).toBe('b')
  })

  it('offers the soonest-resting key when every key is resting', () => {
    const pool = new ApiKeyPool(() => 0, 1000)
    pool.report('a', 500)
    pool.report('b', 100)
    expect(pool.next('REF', 'a,b')).toBe('b')
  })

  it('rests a refused key far longer than a throttled one, and never makes a request wait for it', () => {
    let now = 0
    const pool = new ApiKeyPool(() => now, 1000)
    pool.report('a', undefined, 'key')
    pool.report('b')
    expect(pool.readyInMs('a')).toBe(0)
    expect(pool.readyInMs('b')).toBe(1000)
    now = 1000
    // The throttled key is back; the refused one stays out for its 15 minutes.
    expect(Array.from({ length: 3 }, () => pool.next('REF', 'a,b'))).toEqual(['b', 'b', 'b'])
    now = 15 * 60_000
    expect(pool.next('REF', 'a,b')).toBe('a')
  })

  it('keeps the provider wait hint for a refused key and clears the refusal on a later throttle', () => {
    const pool = new ApiKeyPool(() => 0, 1000)
    pool.report('a', 5000, 'key')
    pool.report('b', undefined, 'key')
    expect(pool.next('REF', 'a,b')).toBe('a')
    pool.report('a', 2000)
    expect(pool.readyInMs('a')).toBe(2000)
  })

  it('counts distinct keys', () => {
    expect(ApiKeyPool.count('a,b,a')).toBe(2)
  })
})

describe('resting keys', () => {
  it('reports the remaining rest of a key and zero once it recovers', () => {
    let now = 0
    const pool = new ApiKeyPool(() => now, 1000)
    expect(pool.readyInMs('a')).toBe(0)
    pool.report('a')
    now = 400
    expect(pool.readyInMs('a')).toBe(600)
    now = 1000
    expect(pool.readyInMs('a')).toBe(0)
  })

  it('waits for a resting key and stops early on abort', async () => {
    const started = Date.now()
    await waitForKey(30)
    expect(Date.now() - started).toBeGreaterThanOrEqual(25)
    const controller = new AbortController()
    const waiting = waitForKey(60_000, controller.signal)
    controller.abort()
    await waiting
    await waitForKey(-5)
  })
})

describe('RouteFailoverPool', () => {
  it('classifies HTTP 429, RATE_LIMIT, QUOTA, and ACCOUNT_QUOTA for failover', () => {
    expect(isFailoverFailure({ code: 'RATE_LIMIT' })).toBe('rate-limit')
    expect(isFailoverFailure({ code: 'HTTP_429', status: 429 })).toBe('rate-limit')
    expect(isFailoverFailure({ code: 'QUOTA' })).toBe('quota')
    expect(isFailoverFailure({ code: 'ACCOUNT_QUOTA' })).toBe('quota')
    expect(isFailoverFailure({ code: 'AUTH', status: 401 })).toBeUndefined()
  })

  it('classifies server errors, network failures and timeouts as an outage, but not bad requests', () => {
    for (const failure of [{ code: 'SERVER', status: 500 }, { code: 'HTTP_503', status: 503 }, { code: 'TRANSPORT' },
      { code: 'TIMEOUT' }, { code: 'STREAM_CLOSED' }, { code: 'OVERLOADED' }, { code: 'X', status: 502 }]) {
      expect(isFailoverFailure(failure)).toBe('outage')
    }
    for (const failure of [{ code: 'INVALID_REQUEST', status: 400 }, { code: 'CONTENT_REFUSED' }, { code: 'MISSING_CREDENTIAL' }]) {
      expect(isFailoverFailure(failure)).toBeUndefined()
    }
  })

  it('orders primary then configured failover routes ending at Ollama and skips resting routes', () => {
    let now = 1_000
    const pool = new RouteFailoverPool([
      { provider: 'backup', model: 'backup-1' },
      { provider: 'ollama', model: 'gemma4' },
    ], { now: () => now, rateLimitCooldownMs: 10_000, quotaCooldownMs: 60_000 })

    const primary = { provider: 'primary', model: 'p-1' }
    expect(pool.nextRoute(primary)).toEqual(primary)

    pool.report(primary, 'rate-limit', 5_000)
    expect(pool.nextRoute(primary)).toEqual({ provider: 'backup', model: 'backup-1' })

    pool.report({ provider: 'backup', model: 'backup-1' }, 'quota', 20_000)
    expect(pool.nextRoute(primary)).toEqual({ provider: 'ollama', model: 'gemma4' })
    expect(pool.earliestResetInMs([primary, { provider: 'backup', model: 'backup-1' }])).toBe(5_000)

    now = 6_000
    expect(pool.nextRoute(primary)).toEqual(primary)
  })
})

describe('LlmRuntime failover chain', () => {
  const contexts: Context[] = []
  afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

  function scriptedAdapter(
    handler: (options: GenerateOptions) => AsyncIterable<StreamChunk>,
  ): LlmAdapter {
    return new (class extends LlmAdapter {
      override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        return handler(options)
      }
    })()
  }

  async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
    const out: StreamChunk[] = []
    for await (const chunk of stream) out.push(chunk)
    return out
  }

  it('moves to the next route on a simulated 429 and falls through to local Ollama on quota exhaustion', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, {
      failover: [
        { provider: 'backup', model: 'backup-chat' },
        { provider: 'ollama', model: 'gemma4:e2b' },
      ],
    })

    const calls: string[] = []
    ctx.llm.registerAdapter(['primary'], scriptedAdapter(async function* (options) {
      calls.push(`${options.provider}/${options.model}`)
      throw new LlmError('rate limited', 'RATE_LIMIT', { status: 429, providerRetryAfterMs: 30_000 })
    }))
    ctx.llm.registerAdapter(['backup'], scriptedAdapter(async function* (options) {
      calls.push(`${options.provider}/${options.model}`)
      throw new LlmError('quota exceeded', 'QUOTA', { providerRetryAfterMs: 120_000 })
    }))
    ctx.llm.registerAdapter(['ollama'], scriptedAdapter(async function* (options) {
      calls.push(`${options.provider}/${options.model}`)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'served by ollama' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'served by ollama' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }))

    const chunks = await collect(ctx.llm.stream({
      provider: 'primary',
      model: 'primary-chat',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } })],
    }))

    expect(calls).toEqual(['primary/primary-chat', 'backup/backup-chat', 'ollama/gemma4:e2b'])
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })

    // Next call while primary & backup rest goes straight to healthy ollama.
    calls.length = 0
    const second = await collect(ctx.llm.stream({
      provider: 'primary',
      model: 'primary-chat',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hello again' }], source: { kind: 'user' } })],
    }))
    expect(calls).toEqual(['ollama/gemma4:e2b'])
    expect(second.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('surfaces the soonest provider reset delay when every route in the failover chain is out of quota', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, {
      failover: [{ provider: 'backup', model: 'backup-chat' }],
    })

    ctx.llm.registerAdapter(['primary'], scriptedAdapter(async function* () {
      throw new LlmError('primary quota exhausted', 'QUOTA', { providerRetryAfterMs: 45_000 })
    }))
    ctx.llm.registerAdapter(['backup'], scriptedAdapter(async function* () {
      throw new LlmError('backup quota exhausted', 'QUOTA', { providerRetryAfterMs: 90_000 })
    }))

    const chunks = await collect(ctx.llm.stream({
      provider: 'primary',
      model: 'primary-chat',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } })],
    }))
    const finish = chunks.at(-1)
    expect(finish?.type).toBe('finish')
    if (finish?.type === 'finish' && finish.reason.kind === 'error') {
      expect(finish.reason.failure.code).toBe('QUOTA')
      expect(finish.reason.failure.providerRetryAfterMs).toBeLessThanOrEqual(45_000)
      expect(finish.reason.failure.providerRetryAfterMs).toBeGreaterThan(40_000)
    } else {
      throw new Error('expected error finish chunk')
    }
  })

  it('never fails over after partial streamed output has already been emitted', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, {
      failover: [{ provider: 'backup', model: 'backup-chat' }],
    })

    const calls: string[] = []
    ctx.llm.registerAdapter(['primary'], scriptedAdapter(async function* (options) {
      calls.push(`${options.provider}/${options.model}`)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'partial' }
      throw new LlmError('429 mid-stream', 'RATE_LIMIT', { status: 429, providerRetryAfterMs: 10_000 })
    }))
    ctx.llm.registerAdapter(['backup'], scriptedAdapter(async function* (options) {
      calls.push(`${options.provider}/${options.model}`)
      yield { type: 'finish', reason: { kind: 'stop' } }
    }))

    const chunks = await collect(ctx.llm.stream({
      provider: 'primary',
      model: 'primary-chat',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } })],
    }))
    expect(calls).toEqual(['primary/primary-chat'])
    const finish = chunks.at(-1)
    expect(finish?.type === 'finish' && finish.reason.kind === 'error' && finish.reason.failure.code === 'RATE_LIMIT').toBe(true)
  })

  it('surfaces an already-resting primary route reset time when the remaining route exhausts with a longer or absent reset', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, {
      failover: [{ provider: 'backup', model: 'backup-chat' }],
    })

    let backupAttempt = 0
    ctx.llm.registerAdapter(['primary'], scriptedAdapter(async function* () {
      throw new LlmError('primary quota', 'QUOTA', { providerRetryAfterMs: 12_000 })
    }))
    ctx.llm.registerAdapter(['backup'], scriptedAdapter(async function* () {
      backupAttempt += 1
      if (backupAttempt === 1) {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'ok on backup' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok on backup' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      throw new LlmError('backup quota without hint', 'QUOTA')
    }))

    // First call rests primary (12s) and succeeds on backup.
    const first = await collect(ctx.llm.stream({
      provider: 'primary',
      model: 'primary-chat',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'one' }], source: { kind: 'user' } })],
    }))
    expect(first.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })

    // Second call skips resting primary, hits backup quota (no reset hint), and still surfaces primary's ~12s reset.
    const second = await collect(ctx.llm.stream({
      provider: 'primary',
      model: 'primary-chat',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'two' }], source: { kind: 'user' } })],
    }))
    const finish = second.at(-1)
    if (finish?.type === 'finish' && finish.reason.kind === 'error') {
      expect(finish.reason.failure.providerRetryAfterMs).toBeLessThanOrEqual(12_000)
      expect(finish.reason.failure.providerRetryAfterMs).toBeGreaterThan(8_000)
    } else {
      throw new Error('expected error finish chunk with primary reset time')
    }
  })
})
