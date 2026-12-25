/** A model that drafts its answer in its thinking is asked to act on its notes. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime, { createUserMessage, ReasoningEffortId } from '@hackdevcode/dsh-llm'
import type { StreamChunk } from '@hackdevcode/dsh-llm'
import { PiAiAdapter } from '@hackdevcode/dsh-llm-pi-ai'
import { DEFAULT_THINKING_LIMIT, resolveProfiles } from '../src/config.ts'
import { isDraft, limitThinking, nextLimit, thinkingLimitOf, withoutThinking } from '../src/thinking-limit.ts'
import { memoryAuth } from './auth-double.ts'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

afterEach(async () => { await closeMockServers() })

const thought = (text: string): string =>
  JSON.stringify({ choices: [{ delta: { reasoning_content: text }, index: 0, finish_reason: null }] })
const drafts = ['<div> #A1B2C3 12px; padding: 4px;', '<p> #FFFFFF 2rem; margin: 0 auto;', '<h1> x=3 color: #000000; 14pt all.']
const thinking = drafts.map(thought)
const tools = [{ name: 'write', description: 'Write a file.', parameters: { type: 'object', properties: {} } }]
const messages = [createUserMessage({ content: [{ type: 'text', text: 'make a page' }], source: { kind: 'user' } })]

async function contextWith(url: string, thinkingLimit: number, streamIdleTimeoutMs = 60_000): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['deepseek'], new PiAiAdapter({
    profiles: () => resolveProfiles({ deepseek: { apiKeyEnv: 'PI_TEST_KEY', baseURL: url, thinkingLimit, streamIdleTimeoutMs } }),
    resolveApiKey: () => Promise.resolve('key'),
    auth: memoryAuth(),
  }))
  return ctx
}

describe('pi-ai thinking limit', () => {
  it('sends the notes back with thinking off and joins both replies', async () => {
    const server = await mockServer([{ events: [...thinking, ...textEvents] }, { events: textEvents }])
    const ctx = await contextWith(server.url, 50)

    const result = await assemble(ctx, { model: 'deepseek-flash', messages, tools, reasoningEffort: ReasoningEffortId('high') })

    const notes = drafts.slice(0, 2).join('')
    expect(result.message.content).toEqual([{ type: 'reasoning', text: notes }, { type: 'text', text: 'hello' }])
    expect(result.finish).toEqual({ kind: 'stop' })
    expect(result.message).not.toHaveProperty('replayState')
    expect(server.requests).toHaveLength(2)
    const [first, second] = server.requests as { messages: { content: unknown }[]; tools: unknown; thinking: unknown }[]
    expect(first?.thinking).toEqual({ type: 'enabled' })
    expect(second?.thinking).toEqual({ type: 'disabled' })
    expect(second).not.toHaveProperty('reasoning_effort')
    expect(second?.tools).toEqual(first?.tools)
    // The start of the request stays as it was, so the provider's prompt cache still serves it.
    expect(second?.messages.slice(0, -1)).toEqual(first?.messages)
    expect(JSON.stringify(second?.messages.at(-1))).toContain(JSON.stringify(notes).slice(1, -1))
  })

  it.each([
    ['the limit is off', 0, 'high', tools],
    ['the person chose the highest level', 50, 'max', tools],
    ['the model has no tools to act with', 50, 'high', []],
    ['the thinking stays below the limit', 200, 'high', tools],
  ])('lets the model think when %s', async (_case, limit, effort, offered) => {
    const server = await mockServer([{ events: [...thinking, ...textEvents] }])
    const ctx = await contextWith(server.url, limit)

    const result = await assemble(ctx, { model: 'deepseek-flash', messages, tools: offered, reasoningEffort: ReasoningEffortId(effort) })

    expect(result.message.content).toEqual([{ type: 'reasoning', text: drafts.join('') }, { type: 'text', text: 'hello' }])
    expect(server.requests).toHaveLength(1)
  })

  it.each([
    ['while it plans', [{ holdOpen: true }], 1],
    ['after the limit', [{ events: thinking }, { holdOpen: true }], 2],
  ])('still reports a silent provider as a timeout %s', async (_when, script, requests) => {
    const server = await mockServer(script)
    const ctx = await contextWith(server.url, 50, 400)

    const result = await assemble(ctx, { model: 'deepseek-flash', messages, tools, reasoningEffort: ReasoningEffortId('high') })

    expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'TIMEOUT' } })
    expect(server.requests).toHaveLength(requests)
  })

  it('limits thinking by default', () => {
    expect(resolveProfiles({ deepseek: {} }).get('deepseek')?.thinkingLimit).toBe(DEFAULT_THINKING_LIMIT)
  })
})

describe('limitThinking', () => {
  const read = async (chunks: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> => {
    const all: StreamChunk[] = []
    for await (const chunk of chunks) all.push(chunk)
    return all
  }
  async function* reply(...chunks: StreamChunk[]): AsyncGenerator<StreamChunk> { yield* chunks }

  it('counts the stopped thinking and moves later blocks behind it', async () => {
    const chunks = await read(limitThinking(
      reply({ type: 'block-start', index: 0, blockType: 'reasoning' }, { type: 'reasoning-delta', index: 0, text: 'padding: 4px; #AABBCC <div> 12px 14pt ok' }),
      40,
      () => reply(
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: 'ok' },
        { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } },
        { type: 'usage', usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } },
        { type: 'finish', reason: { kind: 'stop' } },
      ),
    ))
    expect(chunks.slice(2)).toEqual([
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'padding: 4px; #AABBCC <div> 12px 14pt ok' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'ok' },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'ok' } },
      { type: 'usage', usage: { inputTokens: 5, outputTokens: 12, reasoningTokens: 10, totalTokens: 17 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('also covers a model that thinks without being asked and is listed as unable to stop', () => {
    const model = { api: 'openai-completions', provider: 'opencode-go', baseUrl: 'https://x.example', reasoning: true,
      thinkingLevelMap: { off: null }, compat: { thinkingFormat: 'deepseek' } } as unknown as Parameters<typeof thinkingLimitOf>[0]
    expect(thinkingLimitOf(model, undefined, 50, true)).toBe(50)
    expect(thinkingLimitOf(model, 'off', 50, true)).toBeUndefined()
    expect(thinkingLimitOf({ ...model, reasoning: false }, undefined, 50, true)).toBeUndefined()
  })

  it.each([
    'Cards h .62, gap .09; y 1.55 end 6.43. Note y 6.6 h .45, centred. Sun at (6.6, 6.5), r=1.85, label x 8.9,w 3.75.',
    '.hero { padding: 24px; color: #A1B2C3; } <section class="hero"><h1>Warm bread</h1></section>',
  ])('recognises a draft: %s', (text) => {
    expect(isDraft(text)).toBe(true)
  })

  it('knows a spreadsheet that is laid out cell by cell from a problem with short names', () => {
    expect(isDraft('Row 5: headers. K6 is =SUM(E6:J6), L6 =IF(COUNT(D6:J6)=0,"",D6-K6). Freeze panes D6, column N wide, fill from $C$5.')).toBe(true)
    expect(isDraft('Let P1 and P2 be the pieces, S2 the state after T1. If A1 holds then B2 follows, since G(n) counts rows of length k. '.repeat(3)))
      .toBe(false)
  })

  it('gives a plan that was stopped once a quarter of the room the next time', () => {
    const replied = (thinking: string) => ({ messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking }] }] }) as unknown as Parameters<typeof nextLimit>[0]
    const draft = 'K6 is =SUM(E6:J6), fill from $C$5, column N wide. '.repeat(40)
    expect(nextLimit(replied(draft), 1_000)).toBe(250)
    expect(nextLimit(replied(draft.slice(0, 900)), 1_000)).toBe(1_000)
    expect(nextLimit(replied('If the queue is empty the loop ends. '.repeat(60)), 1_000)).toBe(1_000)
  })

  it('turns thinking off in a body whatever level it asked for', () => {
    expect(withoutThinking({ model: 'm', reasoning_effort: 'high', thinking: { type: 'enabled' } }))
      .toEqual({ model: 'm', thinking: { type: 'disabled' } })
    expect(withoutThinking(undefined)).toBeUndefined()
  })

  it('lets a model think about program logic for as long as it needs', async () => {
    const logic = 'const next: number = queue.length; if (left < right) return merge(left, right); // O(n log n) '
    expect(isDraft(logic)).toBe(false)
    const given: StreamChunk[] = [
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      ...Array.from({ length: 100 }, (): StreamChunk => ({ type: 'reasoning-delta', index: 0, text: logic })),
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    expect(await read(limitThinking(reply(...given), 1_000, () => { throw new Error('must not be asked') }))).toEqual(given)
  })

  it('never interrupts a model that has begun to act', async () => {
    const given: StreamChunk[] = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'block-start', index: 1, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 1, text: 'y'.repeat(90) },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    expect(await read(limitThinking(reply(...given), 40, () => { throw new Error('must not be asked') }))).toEqual(given)
  })
})
