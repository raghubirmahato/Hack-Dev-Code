import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, {
  createUserMessage,
  LlmAdapter,
  LlmError,
  RouteFailoverPool,
  failoverRouteKey,
  type GenerateOptions,
  type LlmModelReasoningInfo,
  type LlmResolvedModelInfo,
  type ReasoningEffortId,
  type StreamChunk,
} from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

const effort = (id: string) => brandString<ReasoningEffortId>(id)
const HIGH = effort('high')
const LOW = effort('low')
const reasoningWith = (...ids: string[]): LlmModelReasoningInfo => ({
  efforts: ids.map(id => ({ id: effort(id), name: id })),
  ...ids.includes('low') ? { defaultEffort: LOW } : {},
})

const message = () => createUserMessage({
  content: [{ type: 'text', text: 'hello' }],
  source: { kind: 'user' },
})

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

async function* okText(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

class RecordingAdapter extends LlmAdapter {
  readonly calls: GenerateOptions[] = []

  constructor(
    private readonly reasoning: LlmModelReasoningInfo | undefined,
    private readonly handler: (options: GenerateOptions) => AsyncIterable<StreamChunk>,
  ) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...this.reasoning === undefined ? {} : { reasoning: this.reasoning },
    })
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(options)
    return this.handler(options)
  }
}

function failing(code: 'RATE_LIMIT' | 'QUOTA'): (options: GenerateOptions) => AsyncIterable<StreamChunk> {
  return async function* () {
    throw new LlmError(code === 'RATE_LIMIT' ? 'rate limited' : 'quota exhausted', code, {
      ...code === 'RATE_LIMIT' ? { status: 429 } : {},
      providerRetryAfterMs: 30_000,
    })
  }
}

function lastFinish(chunks: readonly StreamChunk[]) {
  const last = chunks.at(-1)
  if (last?.type !== 'finish') throw new Error('expected terminal finish chunk')
  return last
}

function outage(): (options: GenerateOptions) => AsyncIterable<StreamChunk> {
  return async function* () {
    throw new LlmError('service unavailable', 'SERVER', { status: 503 })
  }
}

/** An Ollama route whose server lists the given models. */
class LocalAdapter extends RecordingAdapter {
  constructor(private readonly models: readonly string[], handler: (options: GenerateOptions) => AsyncIterable<StreamChunk>) {
    super(undefined, handler)
  }

  override listModels(provider: string): Promise<readonly { provider: string; id: string; name: string }[]> {
    return Promise.resolve(this.models.map(id => ({ provider, id, name: id })))
  }
}

describe('failover on outages, ending at local Ollama', () => {
  it('fails over to the next route on a server error before any output', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, { failover: [{ provider: 'backup', model: 'backup-1' }] })
    const primary = new RecordingAdapter(undefined, outage())
    const backup = new RecordingAdapter(undefined, () => okText('served by backup'))
    ctx.llm.registerAdapter(['primary'], primary)
    ctx.llm.registerAdapter(['backup'], backup)
    const chunks = await collect(ctx.llm.stream({ provider: 'primary', model: 'p-1', messages: [message()] }))
    expect(lastFinish(chunks).reason).toEqual({ kind: 'stop' })
    expect(backup.calls.map(call => call.model)).toEqual(['backup-1'])
  })

  it('falls back to a local Ollama route with no chain configured, and only after the outage', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, {})
    const primary = new RecordingAdapter(undefined, outage())
    const local = new LocalAdapter(['gemma4', 'qwen3'], () => okText('served locally'))
    ctx.llm.registerAdapter(['primary'], primary)
    ctx.llm.registerAdapter(['ollama'], local)
    const chunks = await collect(ctx.llm.stream({ provider: 'primary', model: 'p-1', messages: [message()] }))
    expect(lastFinish(chunks).reason).toEqual({ kind: 'stop' })
    expect(local.calls.map(call => `${call.provider}/${call.model}`)).toEqual(['ollama/gemma4'])
    expect(primary.calls).toHaveLength(1)
  })

  it('skips embedding models for the local fallback, or uses the pinned localFallbackModel', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, {})
    const primary = new RecordingAdapter(undefined, outage())
    const local = new LocalAdapter(['nomic-embed-text', 'gemma4', 'qwen3'], () => okText('served locally'))
    ctx.llm.registerAdapter(['primary'], primary)
    ctx.llm.registerAdapter(['ollama'], local)
    await collect(ctx.llm.stream({ provider: 'primary', model: 'p-1', messages: [message()] }))
    expect(local.calls.map(call => call.model)).toEqual(['gemma4'])

    const pinnedCtx = new Context()
    contexts.push(pinnedCtx)
    await pinnedCtx.plugin(LlmRuntime, { localFallbackModel: 'ollama/qwen3' })
    const pinnedLocal = new LocalAdapter(['gemma4', 'qwen3'], () => okText('served locally'))
    pinnedCtx.llm.registerAdapter(['primary'], new RecordingAdapter(undefined, outage()))
    pinnedCtx.llm.registerAdapter(['ollama'], pinnedLocal)
    await collect(pinnedCtx.llm.stream({ provider: 'primary', model: 'p-1', messages: [message()] }))
    expect(pinnedLocal.calls.map(call => call.model)).toEqual(['qwen3'])
  })

  it('keeps a failure the provider gives on the merits, and honours localFallback: false', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, { localFallback: false })
    const primary = new RecordingAdapter(undefined, outage())
    const local = new LocalAdapter(['gemma4'], () => okText('served locally'))
    ctx.llm.registerAdapter(['primary'], primary)
    ctx.llm.registerAdapter(['ollama'], local)
    const chunks = await collect(ctx.llm.stream({ provider: 'primary', model: 'p-1', messages: [message()] }))
    expect(lastFinish(chunks).reason).toMatchObject({ kind: 'error', failure: { code: 'SERVER' } })
    expect(local.calls).toEqual([])
  })
})

describe('failover route selection contract', () => {
  it.each(['stream', 'prepareCall'] as const)(
    'never substitutes a chain route for an unregistered primary through %s',
    async (mode) => {
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(LlmRuntime, { failover: [{ provider: 'backup', model: 'backup-1' }] })
      const backup = new RecordingAdapter(undefined, () => okText('backup'))
      ctx.llm.registerAdapter(['backup'], backup)

      if (mode === 'prepareCall') {
        await expect(ctx.llm.prepareCall({ provider: 'missing', model: 'primary-1' }))
          .rejects.toMatchObject({ name: 'LlmError', code: 'NO_ADAPTER' })
      } else {
        const chunks = await collect(ctx.llm.stream({ provider: 'missing', model: 'primary-1', messages: [message()] }))
        expect(lastFinish(chunks).reason).toMatchObject({
          kind: 'error',
          failure: { code: 'NO_ADAPTER' },
        })
      }
      expect(backup.calls).toEqual([])
    },
  )

  it.each(['stream', 'prepareCall'] as const)(
    'uses a registered primary and fails over on a pre-output 429 through %s',
    async (mode) => {
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(LlmRuntime, { failover: [{ provider: 'backup', model: 'backup-1' }] })
      const primary = new RecordingAdapter(reasoningWith('high'), failing('RATE_LIMIT'))
      const backup = new RecordingAdapter(reasoningWith('high'), () => okText('served by backup'))
      ctx.llm.registerAdapter(['primary'], primary)
      ctx.llm.registerAdapter(['backup'], backup)

      const request = { provider: 'primary', model: 'primary-1', reasoningEffort: HIGH, messages: [message()] }
      const chunks = mode === 'prepareCall'
        ? await (async () => {
          const prepared = await ctx.llm.prepareCall({
            provider: request.provider, model: request.model, reasoningEffort: request.reasoningEffort,
          })
          return collect(prepared.stream({ ...prepared.config, messages: request.messages }))
        })()
        : await collect(ctx.llm.stream(request))

      expect(lastFinish(chunks).reason).toEqual({ kind: 'stop' })
      expect(primary.calls.map(call => `${call.provider}/${call.model}`)).toEqual(['primary/primary-1'])
      expect(backup.calls.map(call => `${call.provider}/${call.model}`)).toEqual(['backup/backup-1'])
      expect(backup.calls[0]?.reasoningEffort).toBe(HIGH)
    },
  )

  it.each(['stream', 'prepareCall'] as const)(
    'skips a resting registered primary through %s and stops after each route is excluded',
    async (mode) => {
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(LlmRuntime, { failover: [{ provider: 'backup', model: 'backup-1' }] })
      const primary = new RecordingAdapter(undefined, failing('RATE_LIMIT'))
      const backup = new RecordingAdapter(undefined, () => okText('backup'))
      ctx.llm.registerAdapter(['primary'], primary)
      ctx.llm.registerAdapter(['backup'], backup)

      const first = await collect(ctx.llm.stream({ provider: 'primary', model: 'primary-1', messages: [message()] }))
      expect(lastFinish(first).reason).toEqual({ kind: 'stop' })
      expect(primary.calls).toHaveLength(1)
      expect(backup.calls).toHaveLength(1)

      // The primary is resting now. A prepared call still prepares against the
      // registered primary but dispatches straight to the healthy backup.
      const call = async (): Promise<readonly StreamChunk[]> => {
        if (mode === 'stream') return collect(ctx.llm.stream({ provider: 'primary', model: 'primary-1', messages: [message()] }))
        const prepared = await ctx.llm.prepareCall({ provider: 'primary', model: 'primary-1' })
        return collect(prepared.stream({ ...prepared.config, messages: [message()] }))
      }
      const second = await call()
      expect(lastFinish(second).reason).toEqual({ kind: 'stop' })
      expect(primary.calls).toHaveLength(1)
      expect(backup.calls).toHaveLength(2)
    },
  )

  it('surfaces the last route failure without retrying excluded routes and skips unregistered chain entries', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, {
      failover: [
        { provider: 'backup', model: 'backup-1' },
        { provider: 'missing-backup', model: 'missing-1' },
      ],
    })
    const primary = new RecordingAdapter(undefined, failing('RATE_LIMIT'))
    const backup = new RecordingAdapter(undefined, failing('QUOTA'))
    ctx.llm.registerAdapter(['primary'], primary)
    ctx.llm.registerAdapter(['backup'], backup)

    const chunks = await collect(ctx.llm.stream({ provider: 'primary', model: 'primary-1', messages: [message()] }))
    expect(lastFinish(chunks).reason).toMatchObject({
      kind: 'error',
      failure: { code: 'QUOTA' },
    })
    expect(primary.calls).toHaveLength(1)
    expect(backup.calls).toHaveLength(1)
  })

  it('fails over only from a registered primary in RouteFailoverPool', () => {
    const pool = new RouteFailoverPool([{ provider: 'backup', model: 'backup-1' }])
    const primary = { provider: 'primary', model: 'primary-1' }
    expect(pool.nextRoute(primary, provider => provider === 'backup')).toBeUndefined()
    expect(pool.nextHealthyRoute(primary, provider => provider === 'backup', new Set())).toBeUndefined()
    expect(pool.nextRoute(primary, provider => provider === 'primary' || provider === 'backup')).toEqual(primary)
    expect(pool.nextRoute(primary, provider => provider === 'primary' || provider === 'backup',
      new Set([failoverRouteKey(primary)]))).toEqual({ provider: 'backup', model: 'backup-1' })
    expect(pool.nextRoute(primary, provider => provider === 'primary' || provider === 'backup',
      new Set([failoverRouteKey(primary), failoverRouteKey({ provider: 'backup', model: 'backup-1' })]))).toBeUndefined()
  })

  it('fails over without leaving an unregistered chain route as a hidden success path', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, { failover: [{ provider: 'missing-backup', model: 'missing-1' }] })
    const primary = new RecordingAdapter(undefined, failing('RATE_LIMIT'))
    ctx.llm.registerAdapter(['primary'], primary)
    const chunks = await collect(ctx.llm.stream({ provider: 'primary', model: 'primary-1', messages: [message()] }))
    expect(lastFinish(chunks).reason).toMatchObject({
      kind: 'error',
      failure: { code: 'RATE_LIMIT' },
    })
  })
})

describe('failover reasoning effort', () => {
  it.each(['stream', 'prepareCall'] as const)(
    'lets a target that does not support the requested effort apply its own default through %s',
    async (mode) => {
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(LlmRuntime, { failover: [{ provider: 'backup', model: 'backup-1' }] })
      const primary = new RecordingAdapter(reasoningWith('high'), failing('RATE_LIMIT'))
      const backup = new RecordingAdapter(reasoningWith('low'), () => okText('backup'))
      ctx.llm.registerAdapter(['primary'], primary)
      ctx.llm.registerAdapter(['backup'], backup)

      const request = { provider: 'primary', model: 'primary-1', reasoningEffort: HIGH, messages: [message()] }
      const chunks = mode === 'prepareCall'
        ? await (async () => {
          const prepared = await ctx.llm.prepareCall({
            provider: request.provider, model: request.model, reasoningEffort: request.reasoningEffort,
          })
          return collect(prepared.stream({ ...prepared.config, messages: request.messages }))
        })()
        : await collect(ctx.llm.stream(request))

      expect(lastFinish(chunks).reason).toEqual({ kind: 'stop' })
      expect(primary.calls[0]?.reasoningEffort).toBe(HIGH)
      expect(backup.calls[0]?.reasoningEffort).toBe(LOW)
    },
  )

  it('omits the reasoning effort when the target advertises no reasoning metadata', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime, { failover: [{ provider: 'backup', model: 'backup-1' }] })
    const primary = new RecordingAdapter(reasoningWith('high'), failing('QUOTA'))
    const backup = new RecordingAdapter(undefined, () => okText('backup'))
    ctx.llm.registerAdapter(['primary'], primary)
    ctx.llm.registerAdapter(['backup'], backup)

    const chunks = await collect(ctx.llm.stream({
      provider: 'primary', model: 'primary-1', reasoningEffort: HIGH, messages: [message()],
    }))
    expect(lastFinish(chunks).reason).toEqual({ kind: 'stop' })
    expect(backup.calls).toHaveLength(1)
    expect(backup.calls[0]?.reasoningEffort).toBeUndefined()
  })
})
