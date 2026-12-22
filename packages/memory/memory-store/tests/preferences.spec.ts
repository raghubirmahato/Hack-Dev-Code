import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { createLiveSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import MemoryStoreService from '../src/index.ts'
import { mayHoldPreference, parsePreferences } from '../src/preferences.ts'

class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  reply = '{"remember": []}'
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'text-delta', index: 0, text: this.reply }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

let sessions = 0
async function host(): Promise<{ ctx: Context; adapter: ScriptedAdapter; say: (text: string) => Promise<void> }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const adapter = new ScriptedAdapter()
  ctx.llm.registerAdapter(['fixture'], adapter)
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:', tidyIntervalHours: 0 })
  const say = async (text: string): Promise<void> => {
    const session = await createLiveSession(ctx, { id: brandString<SessionId>(`said-${String(++sessions)}`) })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'fixture', model: 'small' } } })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await ctx.memoryStore.finishLessons()
  }
  return { ctx, adapter, say }
}

describe('preferences from what a person says', () => {
  it('remembers one, then replaces it when the person changes their mind', async () => {
    const { ctx, adapter, say } = await host()
    adapter.reply = '{"remember": [{"fact": "The person prefers Firefox for browsing.", "topic": "Browser"}], "outdated": []}'
    await say('No, use Firefox from now on')
    const [first] = await ctx.memoryStore.preferences()
    expect(first).toMatchObject({ content: 'The person prefers Firefox for browsing.', tags: ['browser', 'preference'], importance: 0.9 })
    adapter.reply = JSON.stringify({ remember: [{ fact: 'The person prefers Chrome for browsing.', topic: 'browser' }], outdated: [first?.id.slice(0, 8), 'unknown1'] })
    await say('Actually I like Chrome better, always use that')
    expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('prefers Firefox')
    expect((await ctx.memoryStore.preferences()).map(one => one.content)).toEqual(['The person prefers Chrome for browsing.'])
    expect(await ctx.memoryStore.getSessionDigest('next')).toContain('prefers Chrome')
  })

  it('asks the model only about messages that sound like one', async () => {
    const { adapter, say } = await host()
    await say('build the installer and publish it')
    await say('what is the capital of France?')
    expect(adapter.requests).toHaveLength(0)
    expect(mayHoldPreference('call me Raghu')).toBe(true)
    expect(mayHoldPreference("I'm a teacher in Pokhara")).toBe(true)
  })

  it('keeps no credentials and nothing malformed', () => {
    const reply = (fact: unknown): string => JSON.stringify({ remember: [{ fact, topic: 'x' }] })
    expect(parsePreferences(reply('The person uses the password: hunter2'), new Set()).remember).toEqual([])
    expect(parsePreferences(reply(7), new Set()).remember).toEqual([])
    expect(parsePreferences('nothing to remember', new Set()).remember).toEqual([])
    expect(parsePreferences(`Sure: ${reply('The person lives in Kathmandu.')}`, new Set()).remember).toEqual([{ fact: 'The person lives in Kathmandu.', topic: 'x' }])
  })
})
