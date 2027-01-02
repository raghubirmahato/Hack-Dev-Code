/**
 * The person's custom instructions reach every request in the system prompt, exactly as written and in place of the
 * built-in identity of the agent they talk to, and nothing is added to the conversation for them.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import LlmRuntime, { createUserMessage } from '@hackdevcode/dsh-llm'
import type { StreamChunk } from '@hackdevcode/dsh-llm'
import { SessionId } from '@hackdevcode/dsh-session'
import SessionStore from '@hackdevcode/dsh-session-store'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { defineContentToolFixture } from '@hackdevcode/dsh-tool-testkit'
import AgentRegistry, { type Agent } from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

async function harness(script: StreamChunk[][], customInstructions: string): Promise<{ ctx: Context; adapter: MockAdapter; agent: Agent }> {
  const adapter = new MockAdapter(script)
  const ctx = new Context()
  await ctx.use(LlmRuntime)
  await ctx.use(SessionStore)
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt, { personaPrefix: '' })
  await ctx.use(ToolRuntime)
  await ctx.use({
    inject: ['tools'],
    apply(owner: Context) { owner.tools.setRoot(new NativeToolRegistry.NativeToolRegistry()) },
  })
  await ctx.use(AgentRegistry)
  await ctx.use(AgentLoop, { agents: [], customInstructions })
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.tools.register(defineContentToolFixture({
    name: 'look', description: 'look', parameters: {},
    async execute() { return [{ type: 'text', text: 'seen' }] },
  }))
  const agent = (await ctx.agents.create({ sessionId: SessionId('custom-instructions'), agentOptions: { provider: 'mock', model: 'mock' } })).agent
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
      // The top-level agent's prompt opens with the text as its identity, in place of the built-in introduction.
      expect(serialized).toContain(JSON.stringify(written).slice(1, -1))
      expect(serialized).not.toContain('# Custom instructions')
      expect(serialized).not.toContain('You are an AI agent powered by Hack Dev Code.')
      const messages = JSON.stringify(request.messages.filter(message => message.role !== 'system'))
      expect(messages).not.toContain('Answer in British English.')
      expect(messages).not.toContain('Context, not a request')
    }
  })

  it('adds nothing when there are no custom instructions', async () => {
    const { ctx, adapter, agent } = await harness([textResponse('done')], '  ')
    await runTurn(ctx, agent)
    expect(JSON.stringify(adapter.requests[0])).not.toContain('Custom instructions')
    // The built-in identity stays when the person wrote nothing.
    expect(JSON.stringify(adapter.requests[0])).toContain('You are an AI agent powered by Hack Dev Code.')
  })
})
