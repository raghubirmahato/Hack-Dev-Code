/**
 * On-demand tool groups: a grouped tool stays out of an Agent's tools until that Agent loads its group with
 * `load_tools`, several groups load in one call, a resumed conversation keeps its loads, and an early call says
 * which group to load.
 */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import ToolRuntime, { defineTool } from '@hackdevcode/dsh-tools'
import type { ToolExecutionInput, ToolExecutionResult } from '@hackdevcode/dsh-tools'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { executeModelToolFixture, executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import { createAssistantMessage, createToolResultMessage } from '@hackdevcode/dsh-llm'
import type { Message, ToolCallId } from '@hackdevcode/dsh-llm'
import { SessionId } from '@hackdevcode/dsh-session'
import { createScope, type Scope } from '@hackdevcode/dsh-scope'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function plainTool(name: string) {
  return defineTool({
    name, description: `The ${name} operation.`, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute() { return Promise.resolve(`ran ${name}`) },
  })
}

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const agent = { id: brandString<SessionId>('groups') } as Agent
  const execute = (overrides: Partial<ToolExecutionInput>): Promise<ToolExecutionResult> => executeToolFixture(ctx, {
    agent, name: 'screen', arguments: {}, callId: brandString<ToolCallId>('call'), signal: new AbortController().signal,
    ...overrides,
  })
  // A model call goes through ctx.tools.execute(), whose refusals name the group to load or the tool meant.
  const call = (overrides: Partial<ToolExecutionInput>): Promise<ToolExecutionResult> => executeModelToolFixture(ctx, {
    agent, name: 'screen', arguments: {}, callId: brandString<ToolCallId>('call'), signal: new AbortController().signal,
    ...overrides,
  })
  const names = (): string[] => ctx.tools.getAll(agent).map(tool => tool.name).sort()
  return { ctx, agent, execute, call, names }
}

it('tells how to use a group well when it is loaded, not before', async () => {
  const h = await setup()
  h.ctx.tools.register(plainTool('screen'), { group: { name: 'desktop', description: 'operate the desktop', hint: 'Look first.' } })
  expect(h.ctx.tools.groups.describe(h.agent)).not.toContain('Look first.')
  expect(JSON.stringify((await h.execute({ name: 'load_tools', arguments: { group: 'desktop' } })).content)).toContain('next step.\\nLook first.')
})

it('keeps a grouped tool out until the agent loads its group, and removes the group with its last tool', async () => {
  const h = await setup()
  const remove = h.ctx.tools.register(plainTool('screen'), { group: { name: 'desktop', description: 'operate the desktop' } })
  expect(h.names()).toEqual(['load_tools'])
  expect(h.ctx.tools.groups.describe(h.agent)).toBe('- desktop: operate the desktop')

  expect((await h.execute({ name: 'load_tools', arguments: { group: 'nope' } })).isError).toBe(true)
  expect((await h.execute({ name: 'load_tools', arguments: { group: 'desktop' } })).isError).toBe(false)
  expect(h.ctx.tools.groups.describe(h.agent)).toBe('- desktop (loaded): operate the desktop')
  expect(h.names()).toEqual(['load_tools', 'screen'])
  expect((await h.execute({})).isError).toBe(false)

  const other = { id: SessionId('other') } as Agent
  expect(h.ctx.tools.groups.isLoaded(other, 'desktop')).toBe(false)
  expect(h.ctx.tools.getAll(other).map(tool => tool.name)).toEqual(['load_tools'])

  remove()
  expect(h.ctx.tools.groups.size).toBe(0)
  expect(h.names()).toEqual([])
})

it('names the group to load when a grouped tool is called early, and loads several groups in one call', async () => {
  const h = await setup()
  h.ctx.tools.register(plainTool('screen'), { group: { name: 'desktop', description: 'operate the desktop' } })
  h.ctx.tools.register(plainTool('browse'), { group: { name: 'browser', description: 'drive a browser' } })
  expect(h.ctx.tools.groups.groupOf('screen')).toBe('desktop')

  const early = await h.call({})
  expect(early.error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(early.error?.message).toContain('belongs to the "desktop" tool group')
  expect(early.error?.message).toContain('call load_tools with group "desktop"')

  expect((await h.execute({ name: 'load_tools', arguments: { group: 'desktop, nope' } })).isError).toBe(true)
  expect(h.ctx.tools.groups.isLoaded(h.agent, 'desktop')).toBe(false)
  expect((await h.execute({ name: 'load_tools', arguments: { group: 'desktop, browser' } })).isError).toBe(false)
  expect(h.names()).toEqual(['browse', 'load_tools', 'screen'])
})

it('points a misspelled tool name at the callable one', async () => {
  const h = await setup()
  h.ctx.tools.register(plainTool('read_file'))
  const missed = await h.call({ name: 'readFile' })
  expect(missed.error?.message).toContain('did you mean "read_file"')
})

/** An agent whose Session holds these messages and whose last request offered these tools. */
function agentOf(id: string, messages: readonly Message[], lastTools?: readonly string[]): Agent {
  const header = lastTools === undefined ? undefined : { tools: lastTools.map(name => ({ name, description: '', parameters: {} })) }
  return { id: SessionId(id), session: { deriveMessages: () => messages, requestHeader: () => header } } as never
}

it('gives the agent of a resumed session the groups its conversation loaded', async () => {
  const h = await setup()
  h.ctx.tools.register(plainTool('screen'), { group: { name: 'desktop', description: 'operate the desktop' } })
  const call = (id: string, args: string) => ({ type: 'tool-call' as const, id: brandString<ToolCallId>(id), name: 'load_tools', arguments: args })
  const result = (id: string, isError: boolean) => createToolResultMessage({ callId: brandString<ToolCallId>(id), isError, content: [] })
  const resumed = agentOf('resumed', [
    createAssistantMessage({
      content: [call('a', '{"group":"browser"}'), call('b', '{"group":" desktop "}'), call('c', 'not json')],
      source: { provider: 'test', model: 'test' },
    }),
    // The browser load was refused, so only the desktop group counts.
    result('a', true), result('b', false), result('c', false),
  ])
  expect(h.ctx.tools.groups.isLoaded(resumed, 'desktop')).toBe(true)
  expect(h.ctx.tools.groups.isLoaded(resumed, 'browser')).toBe(false)
  expect(h.ctx.tools.groups.isLoaded(agentOf('fresh', []), 'desktop')).toBe(false)
})

it('restores a group from the last request when no message records its load, also when its tools register later', async () => {
  const h = await setup()
  h.ctx.tools.register(plainTool('read_file'))
  h.ctx.tools.register(plainTool('screen'), { group: { name: 'desktop', description: 'operate the desktop' } })
  const resumed = agentOf('compacted', [], ['load_tools', 'mcp__docs__find', 'read_file', 'screen'])
  const offered = () => h.ctx.tools.getAll(resumed).map(tool => tool.name).sort()
  expect(offered()).toEqual(['load_tools', 'read_file', 'screen'])
  // The MCP server connects after the agent was first asked about.
  h.ctx.tools.register(plainTool('mcp__docs__find'), { group: { name: 'mcp-docs', description: 'read docs' } })
  h.ctx.tools.register(plainTool('mcp__mail__send'), { group: { name: 'mcp-mail', description: 'send mail' } })
  expect(offered()).toEqual(['load_tools', 'mcp__docs__find', 'read_file', 'screen'])
  expect(h.ctx.tools.groups.isLoaded(resumed, 'mcp-mail')).toBe(false)
})

it('adds a loaded group after the always-offered tools and leaves the system prompt unchanged', async () => {
  const h = await setup()
  for (const name of ['a', 'm', 'z']) h.ctx.tools.register(plainTool(name))
  h.ctx.tools.register(plainTool('c'), { group: { name: 'extra', description: 'more operations' } })
  const before = await h.ctx.systemPrompt.assemble({ scope: h.agent })
  expect(before.tools.map(tool => tool.name)).toEqual(['a', 'load_tools', 'm', 'z'])
  h.ctx.tools.loadGroups(h.agent, ['extra'])
  const after = await h.ctx.systemPrompt.assemble({ scope: h.agent })
  expect(after.tools.map(tool => tool.name)).toEqual(['a', 'load_tools', 'm', 'z', 'c'])
  expect(after.sections).toEqual(before.sections)
  expect(Object.keys(after.tools.at(-1)!).sort()).toEqual(['description', 'name', 'parameters'])
})

it('keeps each Agent\'s grouped tools in its own scope, so two Agents can register the same names', async () => {
  const h = await setup()
  // A per-Session browser registers the same tool names for every Agent that opens it.
  const firstAgent = { id: SessionId('first') } as Agent
  const secondAgent = { id: SessionId('second') } as Agent
  const scopes: Scope[] = []
  await h.ctx.plugin(Object.assign((inner: Context) => {
    scopes.push(createScope(inner, firstAgent), createScope(inner, secondAgent))
  }, { inject: ['tools'] }))
  const [first, second] = scopes as [Scope, Scope]
  const browse = plainTool('browse')
  first.ctx.tools.register(browse, { group: { name: 'browser', description: 'drive a browser' } })
  second.ctx.tools.register(plainTool('browse'), { group: { name: 'browser', description: 'drive a browser' } })
  h.ctx.tools.groups.load(firstAgent, 'browser')
  h.ctx.tools.groups.load(secondAgent, 'browser')
  // Each Agent resolves its own registration, and the unscoped view sees neither Agent's tools.
  expect(h.ctx.tools.get('browse', firstAgent)).toBe(browse)
  expect(h.ctx.tools.get('browse', secondAgent)).not.toBe(browse)
  expect(h.ctx.tools.get('browse', secondAgent)?.name).toBe('browse')
  expect(h.ctx.tools.get('browse')).toBeUndefined()
  // Closing one Agent's scope leaves the other's tool and the group in place.
  await first.dispose()
  expect(h.ctx.tools.get('browse', secondAgent)?.name).toBe('browse')
  expect(h.ctx.tools.groups.has('browser')).toBe(true)
  await second.dispose()
  expect(h.ctx.tools.groups.has('browser')).toBe(false)
})
