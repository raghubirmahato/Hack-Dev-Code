import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@hackdevcode/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@hackdevcode/dsh-llm'
import type { SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { createLiveSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import MemoryStoreService from '../src/index.ts'
import type { Config } from '../src/types.ts'
import { isStanding, mayHoldPreference, parsePreferences } from '../src/preferences.ts'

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
async function host(config: Config = {}): Promise<{ ctx: Context; adapter: ScriptedAdapter; say: (text: string) => Promise<void> }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const adapter = new ScriptedAdapter()
  ctx.llm.registerAdapter(['fixture'], adapter)
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:', tidyIntervalHours: 0, reflectAfterSeconds: 0, ...config })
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

  it('keeps a fact that is remembered again and called outdated in the same answer', async () => {
    const { ctx, adapter, say } = await host()
    const again = { fact: 'The person prefers Firefox for browsing.', topic: 'browser' }
    adapter.reply = JSON.stringify({ remember: [again], outdated: [] })
    await say('No, use Firefox from now on')
    const [first] = await ctx.memoryStore.preferences()
    adapter.reply = JSON.stringify({ remember: [again], outdated: [first?.id.slice(0, 8)] })
    await say('I told you, always use Firefox')
    expect((await ctx.memoryStore.preferences()).map(one => one.content)).toEqual([again.fact])
  })

  it('asks the model only about messages that sound like one', async () => {
    const { adapter, say } = await host()
    await say('build the installer and publish it')
    await say('what is the capital of France?')
    expect(adapter.requests).toHaveLength(0)
    expect(mayHoldPreference('call me Raghu')).toBe(true)
    expect(mayHoldPreference("I'm a teacher in Pokhara")).toBe(true)
    // What is theirs and has a day.
    for (const said of [
      'By the way, my chemistry exam is on 5 March 2027. Wish me luck.', 'They moved my dentist appointment to Friday',
      'my flight leaves at 7 pm from Pokhara', 'our rent is due on 1.2.2027',
    ]) expect(mayHoldPreference(said), said).toBe(true)
    // Wishes for the task at hand cost nothing.
    for (const wish of ['make sure it works on linux too', "don't push it yet", 'I want a landing page', 'why is it slow, I need it faster', 'the button is wrong, fix it', 'fix my page and show it to me']) {
      expect(mayHoldPreference(wish)).toBe(false)
    }
  })

  it('keeps no credentials and nothing malformed', () => {
    const reply = (fact: unknown) => ({ remember: [{ fact, topic: 'x' }] })
    expect(parsePreferences(reply('The person uses the password: hunter2'), new Set()).remember).toEqual([])
    expect(parsePreferences(reply(7), new Set()).remember).toEqual([])
    expect(parsePreferences(undefined, new Set()).remember).toEqual([])
    expect(parsePreferences(reply('The person lives in Kathmandu.'), new Set()).remember).toEqual([{ fact: 'The person lives in Kathmandu.', topic: 'x' }])
  })

  it('looks back once on a whole conversation when it rests, not after every message', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { ctx, adapter } = await host({ reflectAfterSeconds: 45 })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('long') })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'fixture', model: 'small' } } })
    for (const [i, text] of ['I use Firefox', 'fix the menu', 'I prefer dark themes', 'and the footer', 'thanks'].entries()) {
      session.append('turn/start', { turn: i + 1 })
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      session.append('turn/end', { turn: i + 1, reason: { kind: 'completed' } })
      await vi.advanceTimersByTimeAsync(20_000)
    }
    expect(adapter.requests).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(adapter.requests).toHaveLength(1)
    const sent = JSON.stringify(adapter.requests[0]?.messages)
    expect(sent).toContain('I use Firefox')
    expect(sent).toContain('dark themes')
  })
})

describe('isStanding', () => {
  it('tells what always holds for the person from notes on others', () => {
    const fact = (content: string, tags: string[] = []): boolean => isStanding({ content, tags })
    for (const content of ['The user cannot eat gluten.', 'User wants dates written as day.month.year.', 'For invoices the user rounds amounts to 5 rupees.',
      'The user is allergic to peanuts.', 'The user usually speaks Nepali.', 'Always save reports as plain text.']) expect(fact(content), content).toBe(true)
    for (const content of ['The user\'s sister is called Sunita.', 'Kiran prefers tea without sugar.', 'Backups run on Karnali at 02:30.',
      'The user is called Raj.']) expect(fact(content), content).toBe(false)
    expect(fact('Two spaces of indentation', ['preference'])).toBe(true)
  })
})
