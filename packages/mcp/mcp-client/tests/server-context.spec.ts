import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import SystemPrompt, { renderPrompt } from '@hackdevcode/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@hackdevcode/dsh-tools'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm/types'
import McpResources from '@hackdevcode/dsh-mcp-resources'
import { createScope } from '@hackdevcode/dsh-scope'
import { registerServerContext } from '../src/server-context.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function setup() {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(McpResources)
  return ctx
}

describe('MCP server context', () => {
  it('publishes literal instructions and withdraws the prompt and resource provider together', async () => {
    const ctx = await setup()
    let instructions = 'MCP server: docs\nKeep {{server.template}} literal.'
    const fiber = await ctx.plugin({ apply(inner: Context) {
      registerServerContext(inner, 'docs', {
        resources: { request: async () => ({ resources: [] }) },
        instructions: () => instructions,
      })
    } })
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain(instructions)
    instructions = 'MCP server: docs\nUpdated instructions.'
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain(instructions)
    await fiber.dispose()
    expect(renderPrompt(await ctx.systemPrompt.assemble())).not.toContain('MCP server: docs')
    const result = await executeToolFixture(ctx, {
      name: 'list_mcp_resources', arguments: { server: 'docs' },
      callId: brandString<ToolCallId>('disposed-resource'), signal: new AbortController().signal,
    })
    expect(result.isError).toBe(true)
  })

  it('shows a grouped server\'s instructions only to an agent that loaded the group, a resumed one included', async () => {
    const ctx = await setup()
    await ctx.plugin(Object.assign((inner: Context) => {
      inner.tools.register(defineTool({
        name: 'mcp__docs__find', description: 'Find a page.', parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: () => Promise.resolve('found'),
      }), { group: { name: 'mcp-docs', description: 'read docs' } })
      registerServerContext(inner, 'docs', {
        resources: { request: async () => ({ resources: [] }) },
        instructions: () => 'Search before reading.',
      }, 'mcp-docs')
    }, { inject: ['tools'] }))
    const prompt = async (scope?: object) => renderPrompt(await ctx.systemPrompt.assemble(scope === undefined ? {} : { scope }))
    const agent = {}
    expect(await prompt(agent)).not.toContain('Search before reading.')
    ctx.tools.loadGroups(agent, ['mcp-docs'])
    expect(await prompt(agent)).toContain('Search before reading.')
    const resumed = { session: { deriveMessages: () => [], requestHeader: () => ({ tools: [{ name: 'mcp__docs__find' }] }) } }
    expect(await prompt(resumed)).toContain('Search before reading.')
    // A view of no particular agent lists every grouped tool, so it keeps the instructions too.
    expect(await prompt()).toContain('Search before reading.')
  })

  it('shows scoped server instructions only to the owning scope', async () => {
    const ctx = await setup()
    const scopeKey = {}
    await ctx.plugin({ apply(inner: Context) {
      const scoped = createScope(inner, scopeKey)
      registerServerContext(scoped.ctx, 'private', {
        resources: { request: async () => ({ resources: [] }) },
        instructions: () => 'Private server instructions.',
      })
    } })
    expect(renderPrompt(await ctx.systemPrompt.assemble({ scope: scopeKey }))).toContain('Private server instructions.')
    expect(renderPrompt(await ctx.systemPrompt.assemble())).not.toContain('Private server instructions.')
  })
})
