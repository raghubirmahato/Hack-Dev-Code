/**
 * `tool_search`: exists while a source opted in, finds deferred tools by keyword across that source and the core
 * tool groups, adds the best matches, and records loaded groups so a resumed conversation keeps them.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import ToolRuntime, { defineTool, groupsLoadedIn, rankToolSearch, type ToolSearchEntry } from '@hackdevcode/dsh-tools'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import { createAssistantMessage, createToolResultMessage } from '@hackdevcode/dsh-llm'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import { SessionId } from '@hackdevcode/dsh-session'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function plainTool(name: string, description: string) {
  return defineTool({
    name, description, parameters: {},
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
  const agent = { id: brandString<SessionId>('searcher') } as Agent
  let counter = 0
  const search = async (query: string, limit?: number) => {
    const result = await executeToolFixture(ctx, {
      agent, name: 'tool_search', arguments: { query, ...limit === undefined ? {} : { limit } },
      callId: brandString<ToolCallId>(`search-${String(++counter)}`), signal: new AbortController().signal,
    })
    return { result, text: result.content.map(block => block.type === 'text' ? block.text : '').join('') }
  }
  const names = (): string[] => ctx.tools.getAll(agent).map(tool => tool.name).sort()
  return { ctx, agent, search, names }
}

/** A source of two tools that records which ones each agent loaded and offers that agent only the rest. */
function source(server: string) {
  const loaded = new Set<string>()
  const byAgent = new WeakMap<object, Set<string>>()
  const loadedBy = (agent: object): Set<string> => {
    const set = byAgent.get(agent) ?? new Set<string>()
    byAgent.set(agent, set)
    return set
  }
  const entries: Omit<ToolSearchEntry, 'load'>[] = [
    { name: `mcp__${server}__create_pull_request`, description: 'Open a pull request on GitHub.', source: `MCP server ${server}` },
    { name: `mcp__${server}__list_issues`, description: 'List the issues of a repository.', source: `MCP server ${server}` },
  ]
  const provider = (agent: object): ToolSearchEntry[] => entries.filter(entry => !loadedBy(agent).has(entry.name))
    .map(entry => ({ ...entry, load: (caller) => { loadedBy(caller).add(entry.name); loaded.add(entry.name) } }))
  return { loaded, provider }
}

describe('tool_search', () => {
  it('exists only while an opted-in source does, not for core groups alone', async () => {
    const h = await setup()
    h.ctx.tools.register(plainTool('screen', 'Take a screenshot of the desktop.'), { group: { name: 'desktop', description: 'operate the desktop' } })
    expect(h.names()).toEqual(['load_tools'])
    const github = source('github')
    const remove = h.ctx.tools.searchable(github.provider)
    expect(h.names()).toEqual(['load_tools', 'tool_search'])
    remove()
    expect(h.names()).toEqual(['load_tools'])
  })

  it('adds the best matches across sources and core groups, and says where they come from', async () => {
    const h = await setup()
    h.ctx.tools.register(plainTool('screen', 'Take a screenshot of the desktop.'), { group: { name: 'desktop', description: 'operate the desktop' } })
    const github = source('github')
    h.ctx.tools.searchable(github.provider)

    const pr = await h.search('github pull request')
    expect(pr.result.isError).toBe(false)
    expect(pr.text).toContain('- mcp__github__create_pull_request (MCP server github): Open a pull request on GitHub.')
    expect(github.loaded.has('mcp__github__create_pull_request')).toBe(true)

    const shot = await h.search('screenshot', 1)
    expect(shot.text).toContain('- screen (group desktop): Take a screenshot of the desktop.')
    expect(shot.text).toContain('Loaded tool groups: desktop. Their other tools were added too.')
    expect(h.names()).toContain('screen')
    // A loaded group's tools are no longer offered by the search.
    expect((await h.search('screenshot')).text).toContain('No tool you can add matched "screenshot"')
  })

  it('reports no match with the searchable sources, and refuses a bad limit', async () => {
    const h = await setup()
    h.ctx.tools.searchable(source('github').provider)
    const none = await h.search('spreadsheet')
    expect(none.result.isError).toBe(false)
    expect(none.text).toBe('No tool you can add matched "spreadsheet". Try other keywords; searchable: MCP server github.')
    expect((await h.search('issues', 0)).result.isError).toBe(true)
    expect((await h.search('issues', 21)).result.isError).toBe(true)
  })

  it('lists the searchable sources in a short system prompt section', async () => {
    const h = await setup()
    h.ctx.tools.searchable(source('github').provider)
    h.ctx.tools.searchable(source('linear').provider)
    const prompt = await h.ctx.systemPrompt.assemble({ agent: h.agent, scope: h.agent })
    const text = JSON.stringify(prompt)
    expect(text).toContain('Some tools are not in your tool list yet. Call tool_search with a few keywords')
    expect(text).toContain('Searchable: MCP server github, MCP server linear.')
    // Loading every tool of a source leaves the section unchanged, so the cached prompt prefix survives.
    await h.search('pull request issues github')
    expect(JSON.stringify(await h.ctx.systemPrompt.assemble({ agent: h.agent, scope: h.agent }))).toBe(text)
  })
})

describe('rankToolSearch', () => {
  const entry = (name: string, description: string): ToolSearchEntry => ({ name, description, source: 's', load: () => undefined })

  it('ranks name matches above description matches and keeps ties in name order', () => {
    const entries = [entry('b_files', 'read pull files'), entry('a_files', 'read pull files'), entry('pull_request', 'open one')]
    expect(rankToolSearch(entries, 'pull', 5).map(item => item.name)).toEqual(['pull_request', 'a_files', 'b_files'])
    expect(rankToolSearch(entries, 'x', 5)).toEqual([])
    expect(rankToolSearch(entries, 'pull', 1)).toHaveLength(1)
  })
})

describe('groupsLoadedIn', () => {
  it('restores groups a successful tool_search loaded, and ignores a failed one', () => {
    const call = (id: string) => createAssistantMessage({
      content: [{ type: 'tool-call', id: brandString<ToolCallId>(id), name: 'tool_search', arguments: '{"query":"x"}' }],
      source: { provider: 'test', model: 'test' },
    })
    const result = (callId: string, isError: boolean) => createToolResultMessage({
      callId: brandString<ToolCallId>(callId), isError,
      content: [{ type: 'text', text: 'Added these tools; they are available from your next step:\n- screen (group desktop)\nLoaded tool groups: desktop, browser. Their other tools were added too.' }],
    })
    expect(groupsLoadedIn([call('a'), result('a', false)])).toEqual(['desktop', 'browser'])
    expect(groupsLoadedIn([call('b'), result('b', true)])).toEqual([])
  })
})
