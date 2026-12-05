import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import type { Agent } from '@hackdevcode/dsh-agent'
import { mountAgentLoopTestDependencies } from '@hackdevcode/dsh-agent-loop-testkit'
import SubagentRuntime, { SubagentError } from '@hackdevcode/dsh-subagent'
import type { SessionId } from '@hackdevcode/dsh-session'
import { brandString } from '@hackdevcode/dsh-brand'
import * as tool from '../src/index.ts'
import SubagentModelSelectionConfig from '../src/model-selection-settings.ts'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import { ownContext, testToolSignal, text } from './harness.ts'

const ROUTES = [{ provider: 'alpha', model: 'fast' }, { provider: 'alpha', model: 'plain' }]

async function mount(options: { hostSetting: boolean; selection?: boolean; discovery?: boolean }) {
  const ctx = ownContext(new Context())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentModelSelectionConfig, { enabled: options.hostSetting, allowedModels: ROUTES })
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(tool, {
    provider: 'unused', modelDiscovery: options.discovery ?? true, modelSelection: options.selection ?? true,
  })
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>('selecting-parent'),
    agentOptions: { provider: 'alpha', model: 'fast' },
  })
  return { ctx, agent }
}

let counter = 0
function select(ctx: Context, agent: Agent, args: unknown) {
  return executeToolFixture(ctx, {
    signal: testToolSignal, callId: brandString<ToolCallId>(`select-model-${++counter}`), name: 'select_agent_model', arguments: args, agent,
  })
}

describe('select_agent_model', () => {
  it('exists only where discovery and model selection are both on', async () => {
    expect((await mount({ hostSetting: true })).ctx.tools.get('select_agent_model')).toBeDefined()
    expect((await mount({ hostSetting: true, discovery: false })).ctx.tools.get('select_agent_model')).toBeUndefined()
    expect((await mount({ hostSetting: true, selection: false })).ctx.tools.get('select_agent_model')).toBeUndefined()
  })

  it('selects the route for a descendant as its ancestor, and reports the recorded choice', async () => {
    const { ctx, agent } = await mount({ hostSetting: true })
    const resolve = vi.spyOn(ctx.subagents, 'resolveName').mockResolvedValue(brandString<SessionId>('child-1'))
    const choose = vi.spyOn(ctx.subagents, 'selectModel').mockImplementation((_id, selection) => Promise.resolve({ ...selection }))
    const result = await select(ctx, agent, { agent: 'reviewer', provider: 'alpha', model: 'plain', reasoning_effort: 'low' })
    expect(result.isError).toBe(false)
    expect(text(result)).toBe('reviewer will use alpha/plain (reasoning effort low) from its next model step.')
    expect(resolve).toHaveBeenCalledWith(agent, 'reviewer', expect.anything())
    expect(choose).toHaveBeenCalledWith('child-1', { provider: 'alpha', model: 'plain', reasoningEffort: 'low' }, { kind: 'ancestor', agent }, expect.anything())
    // An omitted effort stays omitted, so the model's default applies.
    await select(ctx, agent, { agent: 'reviewer', provider: 'alpha', model: 'fast', reasoning_effort: '' })
    expect(choose).toHaveBeenLastCalledWith('child-1', { provider: 'alpha', model: 'fast' }, { kind: 'ancestor', agent }, expect.anything())
  })

  it('refuses a route the Host setting does not authorize, before touching the agent', async () => {
    const { ctx, agent } = await mount({ hostSetting: true })
    const resolve = vi.spyOn(ctx.subagents, 'resolveName')
    const choose = vi.spyOn(ctx.subagents, 'selectModel')
    const refused = await select(ctx, agent, { agent: 'reviewer', provider: 'beta', model: 'huge' })
    expect(refused.isError).toBe(true)
    expect(refused.error?.info).toEqual({ name: 'SubagentError', code: 'MODEL_ROUTE_NOT_ALLOWED' })
    expect(text(refused)).toContain('list_subagent_models')
    expect(resolve).not.toHaveBeenCalled()
    expect(choose).not.toHaveBeenCalled()
  })

  it('limits the choice to the caller\'s own route while the Host setting is off', async () => {
    const { ctx, agent } = await mount({ hostSetting: false })
    vi.spyOn(ctx.subagents, 'resolveName').mockResolvedValue(brandString<SessionId>('child-1'))
    const choose = vi.spyOn(ctx.subagents, 'selectModel').mockImplementation((_id, selection) => Promise.resolve({ ...selection }))
    expect((await select(ctx, agent, { agent: 'reviewer', provider: 'alpha', model: 'fast' })).isError).toBe(false)
    const other = await select(ctx, agent, { agent: 'reviewer', provider: 'alpha', model: 'plain' })
    expect(other.error?.info).toEqual({ name: 'SubagentError', code: 'MODEL_ROUTE_NOT_ALLOWED' })
    expect(choose).toHaveBeenCalledTimes(1)
  })

  it('keeps the service\'s refusal of an agent that is not below the caller', async () => {
    const { ctx, agent } = await mount({ hostSetting: true })
    vi.spyOn(ctx.subagents, 'resolveName').mockResolvedValue(brandString<SessionId>('elsewhere'))
    vi.spyOn(ctx.subagents, 'selectModel').mockRejectedValue(new SubagentError('subagent "elsewhere" is not a descendant of the selecting agent', 'UNAUTHORIZED'))
    const result = await select(ctx, agent, { agent: 'elsewhere', provider: 'alpha', model: 'fast' })
    expect(result.isError).toBe(true)
    expect(result.error?.info).toEqual({ name: 'SubagentError', code: 'UNAUTHORIZED' })
  })

  it('requires a calling agent', async () => {
    const { ctx } = await mount({ hostSetting: true })
    const result = await executeToolFixture(ctx, {
      signal: testToolSignal, callId: brandString<ToolCallId>('select-model-none'), name: 'select_agent_model',
      arguments: { agent: 'x', provider: 'alpha', model: 'fast' },
    })
    expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  })
})
