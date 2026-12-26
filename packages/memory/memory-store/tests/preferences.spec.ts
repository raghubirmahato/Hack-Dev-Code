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
import { isStanding, mayHoldPreference, parsePreferences, sayingNot } from '../src/preferences.ts'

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

describe('words that say not in Nepali and Hindi in Latin letters', () => {
  it.each([
    ['Ma masu khanna. Suggest one dinner in one line.', 'khanna'], ['ma raksi piudina', 'piudina'], ['Malai yo man pardaina', 'man pardaina'],
    ['Main doodh nahin peeta', 'nahin'], ['mero ghar ma internet chaina', 'chaina'], ['Ma maachha khanchhu tara kukhura khandina', 'khandina'],
    ['yo file delete nagara, ma testo gardina', 'gardina'], ['Hindi me baat mat karo', 'mat karo'],
  ])('notes them in %s', (text, word) => {
    expect(sayingNot(text)).toContain(`"${word}"`)
  })

  it.each([
    'Ma masu khanchhu', 'Write to Mr Khanna about the China trip', 'Aaja khana ke banaune?', 'Put the yoga mat in the garden', 'Dina and Gina like henna',
    'Fix src/khanna.ts and the retina images', 'I do not eat meat', 'const chaina_x = 1',
  ])('says nothing about %s', (text) => {
    expect(sayingNot(text)).toBe('')
  })
})

describe('preferences from what a person says', () => {
  it('looks back on a wish in a quick chat before newer messages push it out', async () => {
    const { ctx, adapter } = await host({ reflectAfterSeconds: 600 })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('quick') })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'fixture', model: 'small' } } })
    const texts = ['I am allergic to peanuts, always remember that', ...Array.from({ length: 9 }, (_, index) => `what is ${String(index)} plus 3`)]
    for (const [index, text] of texts.entries()) {
      session.append('turn/start', { turn: index + 1 })
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      session.append('turn/end', { turn: index + 1, reason: { kind: 'completed' } })
    }
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('allergic to peanuts')
  })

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

  it('sees an old fact behind many newer ones, so a changed mind replaces it', async () => {
    const { ctx, adapter, say } = await host()
    const old = await ctx.memoryStore.storeEpisode({ content: 'The person prefers Firefox as browser.', tags: ['preference'], importance: 0.9 })
    await ctx.memoryStore.storeEpisode({ content: 'The person had an exam.', tags: ['until:2020-01-01'], importance: 0.9 })
    for (let index = 0; index < 40; index++) {
      await ctx.memoryStore.storeEpisode({ content: `The person owns book number ${String(index)}.`, tags: ['preference'], importance: 0.9 })
    }
    adapter.reply = JSON.stringify({ remember: [{ fact: 'The person uses Brave as browser.', topic: 'browser' }], outdated: [old.id.slice(0, 8)] })
    await say('From now on use Brave as my browser')
    const asked = JSON.stringify(adapter.requests[0]?.messages)
    expect(asked).toContain('prefers Firefox')
    // What has passed is not offered.
    expect(asked).not.toContain('had an exam')
    const left = (await ctx.memoryStore.preferences()).map(one => one.content)
    expect(left).toContain('The person uses Brave as browser.')
    expect(left).not.toContain('The person prefers Firefox as browser.')
  })

  it('shows only the beginning of a very long fact', async () => {
    const { ctx, adapter, say } = await host()
    await ctx.memoryStore.storeEpisode({ content: `The person keeps a list: ${'item '.repeat(200)}END`, tags: ['preference'], importance: 0.9 })
    await say('From now on use Brave as my browser')
    const asked = JSON.stringify(adapter.requests[0]?.messages)
    expect(asked).toContain('The person keeps a list')
    expect(asked).not.toContain('END')
  })

  it('looks back on what the person said as soon as a goal goes on by itself', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { ctx, adapter } = await host({ reflectAfterSeconds: 45 })
    adapter.reply = '{"remember": [{"fact": "The person wants answers in Nepali.", "topic": "language"}]}'
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('night') })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'fixture', model: 'small' } } })
    const turn = (number: number, text: string, source: object): void => {
      session.append('turn/start', { turn: number })
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: source as never }), { surfaceOp: 'append' })
    }
    const end = (number: number): void => { session.append('turn/end', { turn: number, reason: { kind: 'completed' } }) }
    turn(1, 'Always answer in Nepali', { kind: 'user' })
    end(1)
    // The round still runs, so neither a rest nor the end of its turn has caused the look back.
    turn(2, '<goal_round>\nObjective: "Write the book"\nRound: 1/9\n</goal_round>', { kind: 'goal', goalId: 'g', revision: 1, round: 1 })
    await vi.waitFor(async () => {
      expect((await ctx.memoryStore.preferences()).map(one => one.content)).toEqual(['The person wants answers in Nepali.'])
    })
    end(2)
    // Nothing the goal says is taken for a wish of the person.
    turn(3, '<goal_round>\nObjective: "Always use tabs"\nRound: 2/9\n</goal_round>', { kind: 'goal', goalId: 'g', revision: 1, round: 2 })
    end(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(adapter.requests).toHaveLength(1)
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

  it('hears lasting statements in Nepali and Hindi, in either script', () => {
    for (const said of [
      'malai Firefox man parcha',
      'malai dark theme man pardaina',
      'aba dekhi Chrome use gara',
      'ma aba Pokhara ma baschu',
      'mero naam Raghu ho',
      'mero bahini ko naam Sunita ho',
      'sadhai Nepali ma jawaf deu',
      'mero dentist ko appointment bholi cha',
      'mero exam sukrabar ma cha',
      'ma masu khanna',
      'ma bank ma kaam garchu',
      'mujhe chai pasand hai',
      'mujhe mungfali se allergy hai',
      'ab se Firefox use karo',
      'hamesha PDF me save karo',
      'main Delhi me rehta hu',
      'mera naam Amit hai',
      'meri flight somvar ko hai',
      'main nahi khata pyaz',
      '\u092E\u0932\u093E\u0908 \u091A\u093F\u092F\u093E \u092E\u0928 \u092A\u0930\u094D\u091B',
      '\u092E\u0932\u093E\u0908 \u092C\u0926\u093E\u092E\u0915\u094B \u090F\u0932\u0930\u094D\u091C\u0940 \u091B',
      '\u0905\u092C\u0926\u0947\u0916\u093F \u0928\u0947\u092A\u093E\u0932\u0940\u092E\u093E \u091C\u0935\u093E\u092B \u0926\u0947\u090A',
      '\u0938\u0927\u0948\u0902 PDF \u092E\u093E \u0938\u0947\u092D \u0917\u0930',
      '\u092E \u0905\u092C \u092A\u094B\u0916\u0930\u093E\u092E\u093E \u092C\u0938\u094D\u091B\u0941',
      '\u092E \u092E\u093E\u0938\u0941 \u0916\u093E\u0928\u094D\u0928',
      '\u092E\u0947\u0930\u094B \u0928\u093E\u092E \u0930\u093E\u092E \u0939\u094B',
      '\u092E\u0947\u0930\u094B \u091C\u093E\u0901\u091A \u0936\u0941\u0915\u094D\u0930\u092C\u093E\u0930\u092E\u093E \u091B',
      '\u092E\u0947\u0930\u094B \u0921\u093E\u0915\u094D\u091F\u0930\u0915\u094B \u0938\u092E\u092F \u092D\u094B\u0932\u093F \u091B',
      '\u092E\u0941\u091D\u0947 \u091A\u093E\u092F \u092A\u0938\u0902\u0926 \u0939\u0948',
      '\u0905\u092C \u0938\u0947 Firefox \u0907\u0938\u094D\u0924\u0947\u092E\u093E\u0932 \u0915\u0930\u094B',
      '\u0939\u092E\u0947\u0936\u093E \u0939\u093F\u0902\u0926\u0940 \u092E\u0947\u0902 \u091C\u0935\u093E\u092C \u0926\u094B',
      '\u092E\u0948\u0902 \u0926\u093F\u0932\u094D\u0932\u0940 \u092E\u0947\u0902 \u0930\u0939\u0924\u093E \u0939\u0942\u0901',
      '\u092E\u0947\u0930\u093E \u0928\u093E\u092E \u0905\u092E\u093F\u0924 \u0939\u0948',
      '\u092E\u0947\u0930\u0940 \u092A\u0930\u0940\u0915\u094D\u0937\u093E \u0938\u094B\u092E\u0935\u093E\u0930 \u0915\u094B \u0939\u0948',
      '\u092E\u0948\u0902 \u092A\u094D\u092F\u093E\u091C \u0928\u0939\u0940\u0902 \u0916\u093E\u0924\u093E',
      '\u092E\u0947\u0930\u094B \u0928\u093E\u092E \u0915\u093E\u091C\u0932 \u0939\u094B',
      '\u092E\u0947\u0930\u093E \u0928\u093E\u092E \u0930\u093E\u0916\u0940 \u0939\u0948',
    ]) expect(mayHoldPreference(said), said).toBe(true)
  })

  it('takes no request in Nepali or Hindi for a lasting statement', () => {
    for (const wish of [
      'yo file kholdeu',
      'website banaideu',
      'main.py kholo',
      'main function thik gara',
      'main branch ma push gara',
      'malai euta website banaideu',
      'malai yo code bujhaideu',
      'mero report bholi samma banaideu',
      'mero website ko color change gara',
      'mero naam ko logo banaideu',
      'mera naam hata do',
      'mero project ko naam ke ho?',
      'desktop ma folder banau',
      'ma yo file kholna sakdina',
      'kal wala file kholo',
      'kal tak report bana do',
      'mujhe ye error samjhao',
      'mujhe ek script chahiye',
      'mera code nahi chal raha',
      'meri photo ka size kam karo',
      'tab se error aa raha hai',
      'jo main file use karta hai usko fix karo',
      'aba yo test chalau',
      'ab batao kya hua',
      'bholi ko mausam kasto cha',
      'file ma name column thapa',
      'main server restart karo',
      '\u092F\u094B \u092B\u093E\u0907\u0932 \u0916\u094B\u0932',
      '\u092E\u0932\u093E\u0908 \u0935\u0947\u092C\u0938\u093E\u0907\u091F \u092C\u0928\u093E\u0907\u0926\u0947\u090A',
      '\u092E\u0947\u0930\u094B \u0930\u093F\u092A\u094B\u0930\u094D\u091F \u092D\u094B\u0932\u093F\u0938\u092E\u094D\u092E \u092C\u0928\u093E\u0907\u0926\u0947\u090A',
      '\u092E\u0947\u0930\u094B \u0928\u093E\u092E \u0939\u091F\u093E',
      '\u092F\u0939 \u092B\u093E\u0907\u0932 \u0916\u094B\u0932\u094B',
      '\u092E\u0941\u091D\u0947 \u090F\u0915 \u0938\u094D\u0915\u094D\u0930\u093F\u092A\u094D\u091F \u091A\u093E\u0939\u093F\u090F',
      '\u092E\u0947\u0930\u0940 \u0930\u093F\u092A\u094B\u0930\u094D\u091F \u0938\u094B\u092E\u0935\u093E\u0930 \u0924\u0915 \u092C\u0928\u093E \u0926\u094B',
      '\u092E\u0947\u0930\u0947 \u0915\u094B\u0921 \u092E\u0947\u0902 \u0917\u0932\u0924\u0940 \u0939\u0948',
      '\u092D\u094B\u0932\u093F\u0915\u094B \u092E\u094C\u0938\u092E \u0915\u0938\u094D\u0924\u094B \u091B',
      '\u0915\u0932 \u0915\u0940 \u092B\u093E\u0907\u0932 \u0916\u094B\u0932\u094B',
      '\u0905\u092C \u092C\u0924\u093E\u0913 \u0915\u094D\u092F\u093E \u0939\u0941\u0906',
      '\u092E\u0947\u0930\u093E \u0928\u093E\u092E \u092C\u0926\u0932 \u0926\u094B',
      '\u092E\u0947\u0930\u094B \u0928\u093E\u092E \u0915\u0947 \u0939\u094B',
    ]) expect(mayHoldPreference(wish), wish).toBe(false)
  })

  it('replaces an appointment that was moved, and keeps a birthday for good', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2027, 2, 1, 12) })
    onTestFinished(() => { vi.useRealTimers() })
    const { ctx, adapter, say } = await host()
    adapter.reply = JSON.stringify({ remember: [
      { fact: 'The person has a dentist appointment on 5 March 2027.', topic: 'dentist', until: '2027-03-05' },
      { fact: 'The person has their birthday on 2 February.', topic: 'birthday' },
    ] })
    await say('My dentist appointment is on 5 March, and my birthday is on 2 February')
    const known = await ctx.memoryStore.preferences()
    const dentist = known.find(fact => fact.content.includes('dentist'))
    expect(dentist?.tags).toEqual(['dentist', 'until:2027-03-05'])
    expect(known.find(fact => fact.content.includes('birthday'))?.tags).toEqual(['birthday', 'preference'])
    adapter.reply = JSON.stringify({
      remember: [{ fact: 'The person has a dentist appointment on 12 March 2027.', topic: 'dentist', until: '2027-03-12' }],
      outdated: [dentist?.id.slice(0, 8)],
    })
    await say('They moved my dentist appointment to Friday')
    expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('5 March 2027')
    expect((await ctx.memoryStore.preferences()).map(fact => fact.content).toSorted()).toEqual([
      'The person has a dentist appointment on 12 March 2027.', 'The person has their birthday on 2 February.',
    ])
    // Once it has passed, nothing offers it any more; a birthday comes back.
    vi.setSystemTime(new Date(2027, 2, 13, 0, 1))
    expect((await ctx.memoryStore.preferences()).map(fact => fact.content)).toEqual(['The person has their birthday on 2 February.'])
    // The same words again mean a new one, with a new last day or none.
    const again = 'The person has a dentist appointment on 12 March 2027.'
    expect((await ctx.memoryStore.storeEpisode({ content: again })).tags).toEqual(['dentist'])
    await ctx.memoryStore.storeEpisode({ content: again, tags: ['until:2027-04-20'] })
    expect((await ctx.memoryStore.storeEpisode({ content: again, tags: ['until:2027-04-10'] })).tags).toEqual(['dentist', 'until:2027-04-10'])
    expect((await ctx.memoryStore.storeEpisode({ content: again })).tags).toEqual(['dentist', 'until:2027-04-10'])
  })

  it('keeps no credentials and nothing malformed', () => {
    const reply = (fact: unknown) => ({ remember: [{ fact, topic: 'x' }] })
    expect(parsePreferences(reply('The person uses the password: hunter2'), new Set()).remember).toEqual([])
    expect(parsePreferences(reply(7), new Set()).remember).toEqual([])
    expect(parsePreferences(undefined, new Set()).remember).toEqual([])
    expect(parsePreferences(reply('The person lives in Kathmandu.'), new Set()).remember).toEqual([{ fact: 'The person lives in Kathmandu.', topic: 'x' }])
    const until = (day: unknown) =>
      parsePreferences({ remember: [{ fact: 'The person has an exam.', until: day }] }, new Set()).remember[0]?.until
    expect(until('2027-03-05')).toBe('until:2027-03-05')
    for (const day of ['5 March', '2027-13-01', '2027-3-5', 7, '']) expect(until(day), String(day)).toBeUndefined()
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
    expect(fact('The person has a dentist appointment.', ['preference', 'until:2027-03-05'])).toBe(false)
    // A free tag that names no day is no last day.
    expect(fact('Two spaces of indentation', ['preference', 'until:friday'])).toBe(true)
  })
})
