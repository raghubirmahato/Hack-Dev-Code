import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, { createToolResultMessage, createUserMessage, type ToolCallId, type ReasoningEffortId } from '@hackdevcode/dsh-llm'
import type { Message, ToolSchema } from '@hackdevcode/dsh-llm'
import * as LlmPiAi from '@hackdevcode/dsh-llm-pi-ai'
import type { PiAiProviderProfile } from '@hackdevcode/dsh-llm-pi-ai'
import { assemble, type AssembledResult } from './assemble.ts'

/**
 * Key-gated live e2e for OpenCode Go: `deepseek-v4.1-flash` text,
 * reasoning, tool-call and replayed tool-result turns through the production
 * streaming adapter. The key is supplied by the environment and never logged.
 */

const PROVIDER = 'opencode-go'
const MODEL = 'deepseek-v4.1-flash'
const contexts: Context[] = []

async function harness(config: Partial<PiAiProviderProfile> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmPiAi, {
    providers: {
      [PROVIDER]: {
        ...process.env.OPENCODE_API_KEY === undefined ? {} : { apiKey: process.env.OPENCODE_API_KEY },
        ...config,
      },
    },
  })
  return ctx
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function ask(text: string): Message[] {
  return [createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'model', provider: PROVIDER, model: MODEL },
  })]
}

function textOf(result: AssembledResult): string {
  return result.message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
}

const weatherTool: ToolSchema = {
  name: 'get_weather',
  description: 'Get the current weather for a city.',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', description: 'City name' } },
    required: ['city'],
  },
}

describe.skipIf(!process.env.OPENCODE_API_KEY)('llm-pi-ai e2e (live OpenCode Go)', () => {
  it('generates plain text for deepseek-v4.1-flash', async () => {
    const ctx = await harness()
    const result = await assemble(ctx, {
      provider: PROVIDER,
      model: MODEL,
      messages: ask('Reply with exactly the word: pong'),
      maxTokens: 256,
    })
    expect(result.finish.kind).toBe('stop')
    expect(textOf(result).toLowerCase()).toContain('pong')
    expect(result.usage?.inputTokens ?? 0).toBeGreaterThan(0)
    expect(result.usage?.outputTokens ?? 0).toBeGreaterThan(0)
  }, 60_000)

  it('streams visible reasoning at high effort and answers correctly', async () => {
    const ctx = await harness()
    const result = await assemble(ctx, {
      provider: PROVIDER,
      model: MODEL,
      reasoningEffort: brandString<ReasoningEffortId>('high'),
      messages: ask('Which is larger, 9.11 or 9.8? Answer with just the number.'),
      maxTokens: 2000,
    })
    expect(result.finish.kind).toBe('stop')
    expect(result.message.content.some(block => block.type === 'reasoning')).toBe(true)
    expect(textOf(result)).toContain('9.8')
  }, 120_000)

  it('completes a tool-call round trip with max reasoning', async () => {
    const ctx = await harness()
    const first = await assemble(ctx, {
      provider: PROVIDER,
      model: MODEL,
      reasoningEffort: brandString<ReasoningEffortId>('max'),
      messages: ask('What is the weather in Paris right now? Use the get_weather tool.'),
      tools: [weatherTool],
      maxTokens: 2000,
    })
    expect(first.finish.kind, `tool turn finished as ${JSON.stringify(first.finish)}`).toBe('tool-calls')
    const call = first.message.content.find(block => block.type === 'tool-call')
    expect(call).toBeDefined()
    expect(call!.name).toBe('get_weather')
    expect(JSON.parse(call!.arguments)).toMatchObject({ city: expect.stringMatching(/paris/i) as string })

    const second = await assemble(ctx, {
      provider: PROVIDER,
      model: MODEL,
      reasoningEffort: brandString<ReasoningEffortId>('max'),
      messages: [
        ...ask('What is the weather in Paris right now? Use the get_weather tool.'),
        first.message,
        createToolResultMessage({
          callId: brandString<ToolCallId>(call!.id),
          content: [{ type: 'text', text: 'Sunny, 22 degrees Celsius' }],
          isError: false,
        }),
      ],
      tools: [weatherTool],
      maxTokens: 2000,
    })
    expect(second.finish.kind, `tool-result turn finished as ${JSON.stringify(second.finish)}`).toBe('stop')
    expect(textOf(second).toLowerCase()).toMatch(/sunny|22/)
  }, 180_000)
})
