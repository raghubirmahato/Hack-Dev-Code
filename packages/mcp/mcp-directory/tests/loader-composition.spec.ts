/**
 * Real-composition proof for App Control: a cordis.yml loaded by the vendored Loader mounts the directory with a
 * connected app, the directory starts that app's generated MCP server through mcp-client, and the server's tools
 * run through the tool runtime.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import Loader from '@hackdevcode/cordis-plugin-loader'
import Include from '@hackdevcode/cordis-plugin-include'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import type { SessionId } from '@hackdevcode/dsh-session'
import * as Directory from '@hackdevcode/dsh-mcp-directory'
import type { AppProfile } from '@hackdevcode/dsh-mcp-directory'
import { moduleTableLoader } from '@hackdevcode/dsh-agent-loop-testkit'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  root = undefined
})

describe('App Control through a real Loader composition', () => {
  it('starts a connected app\'s generated server and runs its command line as a tool', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-app-control-loader-'))
    const home = join(root, 'home')
    // The app was connected earlier: its profile is on disk. Its server file is written again when it starts.
    const profile: AppProfile = {
      format: 1, id: 'node-test', name: 'Node Test', platform: process.platform, probedAt: '2026-11-23T00:00:00.000Z',
      app: { key: 'node-test', name: 'Node Test', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test' },
      clis: [{ command: [process.execPath], label: 'node', helpFlag: '--help', help: '', commands: [], options: [] }],
      fileTypes: [], protocols: [], com: [], dbus: [], dataDirs: [], accessibility: { api: 'none', ready: false, note: '' },
      running: [], checks: [], notes: [],
    }
    await Directory.writeAppServer(join(home, 'app-control', 'node-test'), profile)
    await writeFile(join(home, 'app-control', 'node-test', 'server.mjs'), '// an older server, replaced at start\n')

    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@hackdevcode/dsh-mcp-directory'",
      '  config:',
      `    home: ${JSON.stringify(home)}`,
      '    apps:',
      '      node-test:',
      '        key: node-test',
      '      kept-out:',
      '        key: kept-out',
      // As versions before sign-ins were recorded saved it.
      '    sites:',
      '      forum:',
      '        url: https://forum.example.com/',
      '    blockedApps:',
      '      kept-out:',
      '        name: Kept Out',
      '',
    ].join('\n'))

    context = new Context()
    await context.plugin(MemorySessionDataService)
    await context.plugin(SessionProjectionRegistry)
    await context.plugin(SystemPrompt)
    await context.plugin(ToolRuntime)
    await context.plugin(NativeToolRegistry)
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    context.loader.internal = moduleTableLoader(new Map<string, unknown>([['@hackdevcode/dsh-mcp-directory', Directory]]))
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()

    // mcp-client connects in the background; the app's tools appear once its server answers.
    const ctx = context
    const deadline = Date.now() + 30_000
    while (ctx.tools.get('mcp__node-test__cli') === undefined && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100))
    expect(ctx.tools.get('mcp__node-test__cli')).toBeDefined()
    expect(await readFile(join(home, 'app-control', 'node-test', 'server.mjs'), 'utf8')).toContain('App Control MCP server')
    const [site] = await ctx.mcpDirectory.sites()
    expect(site).toMatchObject({ id: 'forum', enabled: true })
    expect(site).not.toHaveProperty('signIn')
    expect(ctx.mcpDirectory.blockedApps()).toEqual([{ name: 'Kept Out', programs: [] }])

    // An agent loads the app's group, as load_tools does, before it calls the app's tools.
    const agent = { id: brandString<SessionId>('app-control') } as Agent
    ctx.tools.groups.load(agent, 'mcp-node-test')
    const signal = new AbortController().signal
    const result = await executeToolFixture(ctx, {
      agent, name: 'mcp__node-test__cli', callId: ToolCallId('loader-1'), arguments: { args: ['-e', 'console.log("from the app")'] }, signal,
    })
    const text = result.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(result.isError, text).not.toBe(true)
    expect(text).toContain('from the app')
  }, 60_000)
})
