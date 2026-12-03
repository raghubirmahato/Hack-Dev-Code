/**
 * The person's custom instructions reach every request in the system prompt, exactly as written, and nothing is added
 * to the conversation for them.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime, { createUserMessage } from '@hackdevcode/dsh-llm'
import type { StreamChunk } from '@hackdevcode/dsh-llm'
import SessionStore, { SessionId } from '@hackdevcode/dsh-session'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import * as NativeToolExecutor from '@hackdevcode/dsh-tool-executor-native'
import { defineContentToolFixture } from '@hackdevcode/dsh-tool-testkit'
import AgentRegistry, { type Agent } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

async function harness(script: StreamChunk[][], customInstructions: string): Promise<{ ctx: Context; adapter: MockAdapter; agent: Agent }> {
  const adapter = new MockAdapter(script)
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({
    inject: ['tools'],
    apply(owner: Context) { owner.tools.setExecutor(new NativeToolExecutor.NativeToolExecutor(owner, () => 10)) },
  })
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [], customInstructions })
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.tools.register(defineContentToolFixture({
    name: 'look', description: 'look', parameters: {},
    async execute() { return [{ type: 'text', text: 'seen' }] },
  }))
  const agent = await ctx.agentLoop.create(SessionId('custom-instructions'), { provider: 'mock', model: 'mock' })
  return { ctx, adapter, agent }
}

function runTurn(ctx: Context, agent: Agent, text = 'go'): Promise<void> {
  const idle = new Promise<void>((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') { dispose(); resolve() }
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  return idle
}

describe('custom instructions in requests', () => {
  it('sends the text as written in the system prompt of every step, and nothing in the conversation', async () => {
    const written = 'Answer in British English.\nUse tabs.'
    const { ctx, adapter, agent } = await harness(
      [toolCallResponse('c1', 'look', {}), textResponse('done'), textResponse('again')],
      written,
    )
    await runTurn(ctx, agent)
    await runTurn(ctx, agent, 'next')
    expect(adapter.requests).toHaveLength(3)
    for (const request of adapter.requests) {
      const serialized = JSON.stringify(request)
      expect(serialized).toContain(JSON.stringify(`# Custom instructions\n\n${written}`).slice(1, -1))
      const messages = JSON.stringify(request.messages.filter(message => message.role !== 'system'))
      expect(messages).not.toContain('Answer in British English.')
      expect(messages).not.toContain('Context, not a request')
    }
  })

  it('adds nothing when there are no custom instructions', async () => {
    const { ctx, adapter, agent } = await harness([textResponse('done')], '  ')
    await runTurn(ctx, agent)
    expect(JSON.stringify(adapter.requests[0])).not.toContain('Custom instructions')
  })
})
