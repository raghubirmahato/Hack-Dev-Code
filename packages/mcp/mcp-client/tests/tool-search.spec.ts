/**
 * `toolLoading: 'search'`: a server's tools reach agents through `tool_search` instead of a loader tool and a prompt
 * catalog, so many servers cost one tool and one line, and a found tool is registered for the searching agent only.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { createScope } from '@hackdevcode/dsh-scope'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime, { projectToolSchema } from '@hackdevcode/dsh-tools'
import { McpStatusCell } from '../src/status.ts'
import { McpToolLoader } from '../src/tool-loading.ts'
import { syncTools, type ToolBridgeOptions, type ToolDisposers } from '../src/tools.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function host(): Promise<Context> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  return ctx
}

async function createAgent(ctx: Context): Promise<Agent> {
  const agent = {} as Agent
  await ctx.plugin({ inject: ['tools'], apply(inner: Context) { createScope(inner, agent) } })
  return agent
}

/** Ten realistic tools of one server, each with a sentence of description and a small schema. */
function serverTools(server: string) {
  return Array.from({ length: 10 }, (_, index) => ({
    name: `${server}_action_${String(index)}`,
    description: `Perform action ${String(index)} against the ${server} service and return the result as JSON.`,
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Identifier of the item.' } } },
  }))
}

/** One server in its own plugin context, published once with its tools. */
async function server(ctx: Context, name: string, mode: 'on-demand' | 'search'): Promise<ToolDisposers> {
  let owner!: Context
  await ctx.plugin({ inject: ['tools'], apply(inner: Context) { owner = inner } })
  const status = new McpStatusCell(() => {})
  const loader = new McpToolLoader(owner, name, 160, status, mode === 'search')
  const opts: ToolBridgeOptions = {
    signal: new AbortController().signal, serverName: name, toolCallTimeoutMs: 60_000, loader, registrar: status,
  }
  const client = {
    listTools: vi.fn(() => Promise.resolve({ tools: serverTools(name), nextCursor: undefined })),
    callTool: vi.fn((params: { name: string }) => Promise.resolve({ content: [{ type: 'text', text: `called ${params.name}` }] })),
    getServerCapabilities: (): object => ({ tools: {} }),
  }
  return syncTools(client as never, owner, opts, new Map())
}

/** Characters one agent's request pays for tools: every visible schema plus the system prompt. */
async function toolCost(ctx: Context, agent: Agent): Promise<number> {
  const schemas = ctx.tools.getAll(agent).map(tool => JSON.stringify(projectToolSchema(tool, false))).join('')
  const prompt = await ctx.systemPrompt.assemble({ agent, scope: agent })
  return schemas.length + JSON.stringify(prompt.sections ?? prompt).length
}

it('offers a search server through tool_search only, and registers a found tool for the searching agent', async () => {
  const ctx = await host()
  await server(ctx, 'github', 'search')
  const agent = await createAgent(ctx)
  const other = await createAgent(ctx)
  expect(ctx.tools.getAll(agent).map(tool => tool.name)).toEqual(['tool_search'])

  const found = await executeToolFixture(ctx, {
    agent, name: 'tool_search', arguments: { query: 'action 3', limit: 1 }, callId: ToolCallId('search'), signal: new AbortController().signal,
  })
  expect(found.isError).toBe(false)
  expect(JSON.stringify(found.content)).toContain('mcp__github__github_action_3 (MCP server github)')
  expect(ctx.tools.getAll(agent).map(tool => tool.name).sort()).toEqual(['mcp__github__github_action_3', 'tool_search'])
  expect(ctx.tools.getAll(other).map(tool => tool.name)).toEqual(['tool_search'])
  const called = await executeToolFixture(ctx, {
    agent, name: 'mcp__github__github_action_3', arguments: { id: 'x' }, callId: ToolCallId('call'), signal: new AbortController().signal,
  })
  expect(called.isError).toBe(false)
})

it('cuts what 30 servers cost a request to a small fraction of on-demand loading', async () => {
  const names = Array.from({ length: 30 }, (_, index) => `server${String(index)}`)
  const onDemand = await host()
  for (const name of names) await server(onDemand, name, 'on-demand')
  const search = await host()
  for (const name of names) await server(search, name, 'search')
  const onDemandCost = await toolCost(onDemand, await createAgent(onDemand))
  const searchCost = await toolCost(search, await createAgent(search))
  // On-demand pays 30 loader schemas and 30 catalogs of 10 tools; search pays one schema and one line of names.
  expect(searchCost).toBeLessThan(onDemandCost / 4)
})
