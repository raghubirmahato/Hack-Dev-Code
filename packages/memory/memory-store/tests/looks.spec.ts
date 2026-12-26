import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, {
  createUserMessage, LlmAdapter, LlmError, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk,
} from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { createLiveSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import MemoryStoreService from '../src/index.ts'
import { lookStore, type KeptLook, type LookStore } from '../src/looks.ts'
import { Reflector } from '../src/reflection.ts'
import { MEMORY_SCHEMA_SQL } from '../src/schema.ts'

const MINUTE = 60_000
const look = (said: string): KeptLook => ({
  sessionId: 's1', folder: '/work', provider: 'fixture', model: 'small', at: Date.UTC(2026, 11, 25, 12), tasks: [], said: [said], lasting: true,
})

describe('look backs that wait', () => {
  function database(): { db: DatabaseSync; clock: { now: number }; looks: LookStore } {
    const db = new DatabaseSync(':memory:'), clock = { now: Date.UTC(2026, 11, 26) }
    onTestFinished(() => { db.close() })
    db.exec(MEMORY_SCHEMA_SQL)
    return { db, clock, looks: lookStore(async (_operation, step) => step(db), () => clock.now) }
  }

  it('are taken up once they are left behind, by one program only, and gone when done', async () => {
    const { clock, looks } = database()
    await looks.keep('a', look('first'))
    await looks.keep('a', look('first and second'))
    // The conversation may still be running.
    expect(await looks.claim(3)).toEqual([])
    clock.now += 11 * MINUTE
    expect(await looks.claim(3)).toEqual([{ id: 'a', look: look('first and second'), tries: 0 }])
    expect(await looks.claim(3)).toEqual([])
    await looks.drop('a')
    clock.now += 11 * MINUTE
    expect(await looks.claim(3)).toEqual([])
  })

  it('outlast two days without a connection, and are given up after a week', async () => {
    const { db, clock, looks } = database()
    const said = clock.now
    await looks.keep('offline', { ...look('one'), at: said })
    const tries: number[] = []
    const until = async (end: number): Promise<void> => {
      for (; clock.now < end; clock.now += 10 * MINUTE) {
        if ((await looks.claim(3)).length > 0) tries.push((clock.now - said) / (60 * MINUTE))
      }
    }
    await until(said + 48 * 60 * MINUTE)
    // Soon, then after an hour, six hours and every day.
    expect(tries.map(Math.floor)).toEqual([0, 1, 7, 31])
    expect(db.prepare('SELECT count(*) AS n FROM pending_looks').get()?.['n']).toBe(1)
    await until(said + 8 * 24 * 60 * MINUTE)
    expect(tries.length).toBeLessThanOrEqual(8)
    expect(db.prepare('SELECT count(*) AS n FROM pending_looks').get()?.['n']).toBe(0)
  })
})

class Provider extends LlmAdapter {
  down = true
  readonly requests: GenerateOptions[] = []
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.down) throw new LlmError('no connection', 'TRANSPORT')
    yield { type: 'text-delta', index: 0, text: '{"remember": [{"fact": "The person does not eat meat.", "topic": "food"}]}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('a look back that failed', () => {
  it('is kept without passwords, and done later with the day it was said', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const provider = new Provider()
    ctx.llm.registerAdapter(['fixture'], provider)
    await ctx.plugin(MemoryStoreService, { dbPath: ':memory:', tidyIntervalHours: 0, reflectAfterSeconds: 0 })
    const kept = new Map<string, KeptLook>()
    const looks: LookStore = {
      keep: async (id, one) => { kept.set(id, one) },
      drop: async (id) => { kept.delete(id) },
      claim: async () => [...kept].map(([id, one]) => ({ id, look: { ...one, at: Date.UTC(2026, 11, 20, 12) }, tries: 0 })),
    }
    const reflector = new Reflector(ctx, ctx.memoryStore, { lessons: true, preferences: true, minCalls: 3, restMs: 0 }, looks)
    onTestFinished(() => { reflector.close() })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('said-1') })
    ctx.on('session/event', (from, event) => { if (from === session) reflector.observe(from, event) })
    const say = (turn: number, text: string): void => {
      session.append('turn/start', { turn })
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      if (turn === 1) session.append('request/header', { reason: 'initial', header: { config: { provider: 'fixture', model: 'small' } } })
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
    }
    say(1, 'I never eat meat, always remember that')
    say(2, 'From now on my router password is Tiger-Lake-4471')
    await reflector.settle(5_000)
    expect([...kept.values()].flatMap(one => one.said)).toEqual(['I never eat meat, always remember that'])

    provider.down = false
    provider.requests.length = 0
    await reflector.takeUpLeftBehind()
    expect(JSON.stringify(provider.requests[0]?.messages)).toContain('Sun Dec 20 2026')
    expect((await ctx.memoryStore.preferences()).map(({ content }) => content)).toContain('The person does not eat meat.')
    expect(kept.size).toBe(0)
  })
})
