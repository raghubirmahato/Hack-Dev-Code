import { describe, expect, it } from 'vitest'
import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai'
import type { StreamChunk } from '@hackdevcode/dsh-llm'
import { toStreamChunks, withoutInlineThinking } from '../src/stream.ts'

function assistant(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'ollama',
    model: 'qwen3:8b',
    usage: {
      input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: 0,
  }
}

async function streamDeltas(deltas: readonly string[], inlineTools?: ReadonlySet<string>): Promise<StreamChunk[]> {
  const full = deltas.join('')
  const done = assistant(full)
  async function* feed(): AsyncGenerator<AssistantMessageEvent> {
    yield { type: 'text_start', contentIndex: 0, partial: done }
    for (const delta of deltas) {
      yield { type: 'text_delta', contentIndex: 0, delta, partial: done }
    }
    yield { type: 'text_end', contentIndex: 0, content: full, partial: done }
    yield { type: 'done', reason: 'stop', message: done }
  }
  const out: StreamChunk[] = []
  for await (const chunk of toStreamChunks(feed(), 32_768, undefined, 'qwen3:8b', undefined, undefined, inlineTools)) out.push(chunk)
  return out
}

describe('reasoning written into the answer', () => {
  it('removes a leading think section and keeps the answer', () => {
    expect(withoutInlineThinking('<think>\nThe user wants a list.\n</think>\n\nHere is the list.')).toBe('Here is the list.')
    expect(withoutInlineThinking('  <think>only thoughts</think>')).toBe('')
  })

  it('leaves text without a leading think section unchanged', () => {
    expect(withoutInlineThinking('Use <think> tags to mark reasoning.')).toBe('Use <think> tags to mark reasoning.')
    expect(withoutInlineThinking('<think>unfinished')).toBe('<think>unfinished')
  })

  it('routes split <think>...</think> tags to the reasoning channel without leaking into text deltas', async () => {
    const out = await streamDeltas(['  <th', 'ink>step ', '1\nstep 2</th', 'ink>\n\nHere is the answer.'])
    const reasoningDeltas = out.filter(c => c.type === 'reasoning-delta').map(c => c.text).join('')
    const textDeltas = out.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    expect(reasoningDeltas).toBe('step 1\nstep 2')
    expect(textDeltas).toBe('Here is the answer.')
    expect(textDeltas).not.toContain('<think>')
    expect(textDeltas).not.toContain('</think>')
    expect(out.find(c => c.type === 'block-end' && c.block.type === 'reasoning')).toEqual({
      type: 'block-end',
      index: 0,
      block: { type: 'reasoning', text: 'step 1\nstep 2' },
    })
    expect(out.find(c => c.type === 'block-end' && c.block.type === 'text')).toEqual({
      type: 'block-end',
      index: 1,
      block: { type: 'text', text: 'Here is the answer.' },
    })
  })

  it('preserves text immediately following </think> in the same chunk and literal tags inside it', async () => {
    const out = await streamDeltas(['<think>plan <think> nested</think>Immediate answer mentioning </think> and <think>.'])
    const reasoningDeltas = out.filter(c => c.type === 'reasoning-delta').map(c => c.text).join('')
    const textDeltas = out.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    expect(reasoningDeltas).toBe('plan <think> nested')
    expect(textDeltas).toBe('Immediate answer mentioning </think> and <think>.')
    expect(out.find(c => c.type === 'block-end' && c.block.type === 'text')).toEqual({
      type: 'block-end',
      index: 1,
      block: { type: 'text', text: 'Immediate answer mentioning </think> and <think>.' },
    })
  })

  it('closes an unclosed leading <think> block on the reasoning channel without leaking tags to text', async () => {
    const out = await streamDeltas(['<thi', 'nk>cut off mid thought'])
    expect(out.filter(c => c.type === 'text-delta')).toEqual([])
    expect(out.filter(c => c.type === 'reasoning-delta').map(c => c.text).join('')).toBe('cut off mid thought')
    expect(out.find(c => c.type === 'block-end' && c.block.type === 'reasoning')).toEqual({
      type: 'block-end',
      index: 0,
      block: { type: 'reasoning', text: 'cut off mid thought' },
    })
    expect(out.some(c => c.type === 'block-end' && c.block.type === 'text')).toBe(false)
  })

  it('filters split <tool_call>...</tool_call> blocks out of streamed text deltas for local models', async () => {
    const tools = new Set(['read_file'])
    const out = await streamDeltas([
      '<th', 'ink>need file</th', 'ink>\nLet me check.\n<tool_', 'call>{"name":"read_file",', '"arguments":{"path":"a.ts"}}</tool_', 'call>',
    ], tools)
    const textDeltas = out.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    expect(textDeltas).toBe('Let me check.\n')
    expect(textDeltas).not.toContain('<tool_call>')
    expect(textDeltas).not.toContain('read_file')
    expect(out.find(c => c.type === 'block-end' && c.block.type === 'reasoning')).toEqual({
      type: 'block-end',
      index: 0,
      block: { type: 'reasoning', text: 'need file' },
    })
    expect(out.find(c => c.type === 'block-end' && c.block.type === 'text')).toEqual({
      type: 'block-end',
      index: 1,
      block: { type: 'text', text: 'Let me check.' },
    })
    expect(out.find(c => c.type === 'block-end' && c.block.type === 'tool-call')).toMatchObject({
      index: 2,
      block: { type: 'tool-call', name: 'read_file', arguments: '{"path":"a.ts"}' },
    })
    expect(out.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
  })

  it('keeps invalid <tool_call> markup visible as text when it is not a valid offered call', async () => {
    const out = await streamDeltas(['Before <tool_', 'call>not json</tool_', 'call> after'], new Set(['read_file']))
    const textDeltas = out.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    expect(textDeltas).toBe('Before <tool_call>not json</tool_call> after')
    expect(out.some(c => c.type === 'block-end' && c.block.type === 'tool-call')).toBe(false)
  })
})
