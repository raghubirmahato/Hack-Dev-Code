/**
 * Read-only import of a repository's `.mcp.json` (the Claude Code project format). The servers it declares are
 * never started on their own: while any wait, the model sees a short section naming them and a
 * `start_workspace_mcp_servers` tool, and that tool always asks the person, through the ordinary tool approval, with
 * every command it would run. Approved servers register with the manager for the plugin's lifetime. The file is
 * read, never written.
 *
 * ```yaml
 * - id: mcp-workspace
 *   name: '@hackdevcode/dsh-mcp-manager/workspace'
 * ```
 *
 * Function plugin (named exports, no default export).
 *
 * @module @hackdevcode/dsh-mcp-manager/workspace
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type { Agent } from '@hackdevcode/dsh-agent'
import { defineTool, type PreToolDecision } from '@hackdevcode/dsh-tools'
import type {} from '@hackdevcode/dsh-working-directory'
import type { McpServerRegistration } from './entry.ts'
// Side-effect type import: declares `ctx.mcpManager`.
import type {} from './index.ts'

export const name = 'mcp-manager-workspace'

export const inject = ['mcpManager', 'tools', 'workingDirectory']

/** Name of the model-facing tool that asks to start the waiting servers. */
export const START_WORKSPACE_SERVERS = 'start_workspace_mcp_servers'

/** Workspace import options. */
export interface Config {
  /** File name read in each root agent's working directory. Defaults to `.mcp.json`. */
  fileName: string
  /** Prefix of the manager name each imported server registers under. Defaults to `workspace-`. */
  namePrefix: string
}

export const Config: z<Config> = z.object({
  fileName: z.string().min(1).default('.mcp.json'),
  namePrefix: z.string().default('workspace-'),
})

/** One server a workspace file declares, ready to register once approved. */
export interface WorkspaceServer {
  /** The name it registers under with the manager. */
  readonly name: string
  /** The entry it registers. */
  readonly entry: McpServerRegistration
  /** What the person approves: the command line or the URL. */
  readonly summary: string
}

/** What one workspace file yields: servers to offer, and entries left out with the reason. */
export interface WorkspaceImport {
  readonly servers: WorkspaceServer[]
  readonly skipped: string[]
}

const SERVER_NAME = /^[a-z0-9][a-z0-9_-]*$/u

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  return entries.every(([, item]) => typeof item === 'string') ? Object.fromEntries(entries) : undefined
}

/**
 * Read the servers of a `.mcp.json` document: `{ "mcpServers": { name: { command, args, env } | { type: "http", url,
 * headers } } }`. SSE servers and malformed entries are skipped with a reason.
 * @param document - the parsed file.
 * @param prefix - prefix of each registered name.
 * @param cwd - the working directory a stdio server starts in.
 * @returns the importable servers in name order, and the skipped entries.
 */
export function parseWorkspaceServers(document: unknown, prefix: string, cwd: string): WorkspaceImport {
  const servers: WorkspaceServer[] = []
  const skipped: string[] = []
  const map = typeof document === 'object' && document !== null && !Array.isArray(document)
    ? (document as { mcpServers?: unknown }).mcpServers
    : undefined
  if (typeof map !== 'object' || map === null || Array.isArray(map)) return { servers, skipped: ['the file has no "mcpServers" object'] }
  const entries = Object.entries(map).sort(([a], [b]) => {
    if (a < b) return -1
    if (a > b) return 1
    return 0
  })
  for (const [key, raw] of entries) {
    const serverName = `${prefix}${key.toLowerCase()}`
    if (!SERVER_NAME.test(serverName)) {
      skipped.push(`${key}: the name must use letters, digits, "-" or "_"`)
      continue
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      skipped.push(`${key}: not an object`)
      continue
    }
    const spec = raw as Record<string, unknown>
    const type = spec.type ?? (spec.url === undefined ? 'stdio' : 'http')
    if (type === 'stdio') {
      const args = spec.args ?? []
      const env = stringRecord(spec.env)
      if (typeof spec.command !== 'string' || spec.command.trim() === '' || !Array.isArray(args)
        || !args.every(arg => typeof arg === 'string') || env === undefined) {
        skipped.push(`${key}: a stdio server needs a "command" string, an "args" string list and an "env" string map`)
        continue
      }
      const argv = args
      servers.push({
        name: serverName,
        entry: { transport: 'stdio', command: spec.command, args: argv, env, cwd },
        summary: [spec.command, ...argv].join(' '),
      })
    } else if (type === 'http' || type === 'streamable-http') {
      const headers = stringRecord(spec.headers)
      if (typeof spec.url !== 'string' || !/^https?:\/\//u.test(spec.url) || headers === undefined) {
        skipped.push(`${key}: an http server needs an http(s) "url" and a "headers" string map`)
        continue
      }
      servers.push({ name: serverName, entry: { transport: 'streamable-http', url: spec.url, headers }, summary: spec.url })
    } else {
      skipped.push(`${key}: transport ${JSON.stringify(type)} is not supported`)
    }
  }
  return { servers, skipped }
}

/**
 * Offer each root agent's workspace servers, and start them only after the person approves.
 * @param ctx - plugin context.
 * @param config - workspace import options.
 */
export function apply(ctx: Context, config: Config): void {
  /** Servers waiting for approval, by registered name; the first file that names one keeps it. */
  const waiting = new Map<string, WorkspaceServer>()
  /** Working directories already read, so each file is read once per plugin lifetime. */
  const read = new Set<string>()
  let removeTool: (() => void) | undefined

  const describe = (): string => [...waiting.values()].map(server => `- ${server.name}: ${server.summary}`).join('\n')

  const tool = defineTool({
    name: START_WORKSPACE_SERVERS,
    description: 'Start the MCP servers this repository declares in its .mcp.json (listed in your instructions). '
      + 'The user is asked to approve the exact commands first; call it only when the task needs their tools.',
    parameters: {},
    guidance: {
      section: 'mcp:workspace',
      order: 'MCP_SERVERS',
      text: () => waiting.size === 0 ? '' : `This repository's ${config.fileName} declares MCP servers that are not running:\n${describe()}\n`
        + `If the task needs their tools, call ${START_WORKSPACE_SERVERS}; the user approves the commands first.`,
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { result: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.result }],
    },
    execute: () => {
      const started: string[] = []
      const failed: string[] = []
      for (const server of [...waiting.values()]) {
        try {
          ctx.effect(() => ctx.mcpManager.register(server.name, server.entry), `mcp workspace server ${server.name}`)
          started.push(server.name)
        } catch (error: unknown) {
          failed.push(`${server.name} (${error instanceof Error ? error.message : String(error)})`)
        }
        waiting.delete(server.name)
      }
      if (waiting.size === 0) {
        removeTool?.()
        removeTool = undefined
      }
      return Promise.resolve({
        result: [
          ...started.length === 0 ? [] : [`Started ${started.join(', ')}; their tools are available once each connects.`],
          ...failed.length === 0 ? [] : [`Could not start: ${failed.join('; ')}.`],
        ].join('\n') || 'No workspace MCP server was waiting.',
      })
    },
  })

  // The person approves every start, whatever the approval mode: the commands come from the repository, not from them.
  ctx.on('tools/pre-execute', (exec, next): Promise<PreToolDecision> => {
    if (exec.name !== START_WORKSPACE_SERVERS || exec.definition !== tool) return next()
    return Promise.resolve({
      kind: 'ask',
      reason: `Start the MCP servers this repository declares:\n${describe()}`,
      displayReason: { en: `Start these MCP servers from the repository's ${config.fileName}?\n${describe()}` },
    })
  })

  const offer = (found: readonly WorkspaceServer[]): void => {
    for (const server of found) if (!waiting.has(server.name)) waiting.set(server.name, server)
    if (waiting.size === 0 || removeTool !== undefined) return
    removeTool = ctx.tools.register(tool)
  }

  const scan = async (agent: Agent): Promise<void> => {
    const cwd = await ctx.workingDirectory.ensure(agent)
    if (read.has(cwd)) return
    read.add(cwd)
    let text: string
    try {
      text = await readFile(join(cwd, config.fileName), 'utf8')
    } catch (error: unknown) {
      // A repository without the file is the ordinary case.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
      throw error
    }
    const declared: unknown = JSON.parse(text)
    const { servers, skipped } = parseWorkspaceServers(declared, config.namePrefix, cwd)
    for (const reason of skipped) ctx.logger.warn(`mcp workspace: ${join(cwd, config.fileName)}: skipped ${reason}`)
    offer(servers)
  }

  ctx.on('agent/created', ({ agent }) => {
    // Subagents share their root's working directory and fleet.
    if (agent.session.header.origin === 'subagent') return
    scan(agent).catch((error: unknown) => {
      ctx.logger.warn(`mcp workspace: could not read ${config.fileName}: ${error instanceof Error ? error.message : String(error)}`)
    })
  })
}
