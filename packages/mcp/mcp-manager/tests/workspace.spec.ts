/**
 * Workspace `.mcp.json` import: the file is read, its servers are offered through one tool, and none starts until
 * the person approves the exact commands through the ordinary tool approval.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SessionStore from '@hackdevcode/dsh-session-store'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import ToolRuntime from '@hackdevcode/dsh-tools'
import { NativeToolRegistry } from '@hackdevcode/dsh-tools/pipeline'
import * as Workspace from '../src/workspace.ts'
import { parseWorkspaceServers, START_WORKSPACE_SERVERS } from '../src/workspace.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

describe('parseWorkspaceServers', () => {
  it('reads stdio and http servers in name order, and skips what it cannot run', () => {
    const parsed = parseWorkspaceServers({
      mcpServers: {
        zeta: { command: 'npx', args: ['-y', 'zeta-mcp'], env: { TOKEN: 'x' } },
        alpha: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer y' } },
        events: { type: 'sse', url: 'https://mcp.example.com/sse' },
        broken: { command: 7 },
        'Bad Name': { command: 'x' },
      },
    }, 'workspace-', '/repo')
    expect(parsed.servers).toEqual([
      {
        name: 'workspace-alpha',
        entry: { transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer y' } },
        summary: 'https://mcp.example.com/mcp',
      },
      {
        name: 'workspace-zeta',
        entry: { transport: 'stdio', command: 'npx', args: ['-y', 'zeta-mcp'], env: { TOKEN: 'x' }, cwd: '/repo' },
        summary: 'npx -y zeta-mcp',
      },
    ])
    expect(parsed.skipped).toHaveLength(3)
    expect(parsed.skipped.join('\n')).toContain('events: transport "sse" is not supported')
    expect(parseWorkspaceServers([], 'w-', '/repo')).toEqual({ servers: [], skipped: ['the file has no "mcpServers" object'] })
  })
})

async function setup(file: unknown, answer: 'allowed-once' | 'rejected') {
  const cwd = await mkdtemp(join(tmpdir(), 'mcp-workspace-'))
  cleanup.push(() => rm(cwd, { recursive: true, force: true }))
  if (file !== undefined) await writeFile(join(cwd, '.mcp.json'), JSON.stringify(file))
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.tools.setRoot(new NativeToolRegistry())
  const register = vi.fn(() => () => undefined)
  const approvals: { reason?: string }[] = []
  ctx.provide('mcpManager', { register } as never)
  ctx.provide('workingDirectory', { ensure: () => Promise.resolve(cwd) } as never)
  ctx.provide('approval', {
    request: (request: { reason?: string }) => {
      approvals.push(request)
      return Promise.resolve(answer)
    },
  } as never)
  await ctx.plugin(Workspace, { fileName: '.mcp.json', namePrefix: 'workspace-' })
  const agent = { session: { header: { origin: 'user' } } } as never as Agent
  await ctx.parallel('agent/created', { agent, source: 'startup' } as never)
  const tools = (): string[] => ctx.tools.getAll(agent).map(tool => tool.name)
  return { ctx, agent, register, approvals, tools, cwd }
}

const FILE = { mcpServers: { docs: { command: 'node', args: ['docs-server.js'] } } }

function start(ctx: Context, agent: Agent) {
  return executeToolFixture(ctx, {
    agent, name: START_WORKSPACE_SERVERS, arguments: {}, callId: brandString<ToolCallId>('start'), signal: new AbortController().signal,
  })
}

describe('workspace MCP servers', () => {
  it('offers the servers, and starts them only after the person approves the commands', async () => {
    const h = await setup(FILE, 'allowed-once')
    await vi.waitFor(() => { expect(h.tools()).toContain(START_WORKSPACE_SERVERS) })
    const prompt = JSON.stringify(await h.ctx.systemPrompt.assemble({ agent: h.agent, scope: h.agent }))
    expect(prompt).toContain('declares MCP servers that are not running:\\n- workspace-docs: node docs-server.js')
    expect(h.register).not.toHaveBeenCalled()

    const result = await start(h.ctx, h.agent)
    expect(result.isError).toBe(false)
    expect(h.approvals[0]?.reason).toContain('- workspace-docs: node docs-server.js')
    expect(h.register).toHaveBeenCalledWith('workspace-docs', {
      transport: 'stdio', command: 'node', args: ['docs-server.js'], env: {}, cwd: h.cwd,
    })
    // Nothing is left waiting, so the offer goes away.
    expect(h.tools()).not.toContain(START_WORKSPACE_SERVERS)
  })

  it('starts nothing when the person declines', async () => {
    const h = await setup(FILE, 'rejected')
    await vi.waitFor(() => { expect(h.tools()).toContain(START_WORKSPACE_SERVERS) })
    const result = await start(h.ctx, h.agent)
    expect(result.isError).toBe(true)
    expect(h.register).not.toHaveBeenCalled()
    expect(h.tools()).toContain(START_WORKSPACE_SERVERS)
  })

  it('offers nothing for a repository without the file', async () => {
    const h = await setup(undefined, 'allowed-once')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(h.tools()).not.toContain(START_WORKSPACE_SERVERS)
  })
})
