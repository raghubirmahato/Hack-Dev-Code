/** Session-owned MCP browser processes and provider catalog activation. @module */

import type { Context } from '@hackdevcode/cordis'
import type { Agent } from '@hackdevcode/dsh-agent'
import Schema from '@hackdevcode/schemastery'
import { brandString } from '@hackdevcode/dsh-brand'
import type { BrowserUseProviderName } from '@hackdevcode/dsh-browser-use/types'
import * as McpClient from '@hackdevcode/dsh-mcp-client'
import type { McpConnectionStatusHandle, McpToolGroup } from '@hackdevcode/dsh-mcp-client'
import { createScope } from '@hackdevcode/dsh-scope'
import type { Scope } from '@hackdevcode/dsh-scope'
import { awaitOperation, BrowserSessionError, SessionResources } from './index.ts'
import { SessionFiles } from './session-files.ts'
import type { BrowserFileArguments } from './session-files.ts'
import type {} from '@hackdevcode/dsh-browser-use'
import { ToolContextUnavailableError, ToolRegistryUnavailableError } from '@hackdevcode/dsh-tools'
import type { ToolDefinition } from '@hackdevcode/dsh-tools'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import type { ContextFormed } from '@hackdevcode/dsh-llm'
import type {} from '@hackdevcode/dsh-system-prompt'
import type {} from '@hackdevcode/dsh-working-directory'

export type { BrowserFileArguments } from './session-files.ts'

declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    /** What the model is told about the browser its tools work in. */
    'browser-choice': { kind: 'browser-choice' } & Extract<ContextFormed, { form: 'notice' }>
  }
}

/** Browser launch settings shared by the MCP integrations. */
export interface BrowserMcpLaunchConfig {
  /** Launch a new isolated Chromium browser for each live Session. */
  mode: 'launch'
  /** Whether Chromium runs without a visible window; defaults to true. */
  headless: boolean
  /** Chromium executable; omission uses the upstream server's installation discovery. */
  executablePath?: string
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
}

/** Attachment to an externally owned Chromium browser. */
export interface BrowserMcpAttachConfig {
  /** Exclusively attach one live Session to the configured browser. */
  mode: 'attach'
  /** HTTP(S) debugging URL or WS(S) browser debugging endpoint. */
  endpoint: string
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
}

/** Fixed launch or attachment choice for one MCP browser provider. */
export type BrowserMcpConfig = BrowserMcpLaunchConfig | BrowserMcpAttachConfig

/** Validate the browser mode before the provider reserves browser use. */
export const BrowserMcpConfig: Schema<BrowserMcpAttachConfig | (Omit<BrowserMcpLaunchConfig, 'headless'> & { headless?: boolean }), BrowserMcpConfig> = Schema.union([
  Schema.object({
    mode: Schema.const('launch').required(),
    headless: Schema.boolean().default(true),
    executablePath: Schema.string().pattern(/\S/u),
    toolCallTimeoutMs: Schema.number().min(1),
  }),
  Schema.object({
    mode: Schema.const('attach').required(),
    endpoint: Schema.string().pattern(/^https?:\/\/[^\s/]+|^wss?:\/\/[^\s/]+/u).required(),
    toolCallTimeoutMs: Schema.number().min(1),
  }),
])

/**
 * Reject an invalid debugging endpoint before acquiring provider or browser resources.
 * @param config - schema-validated browser selection.
 */
export function validateBrowserMcpConfig(config: BrowserMcpConfig): void {
  if (config.mode !== 'attach') return
  let endpoint: URL
  try {
    endpoint = new URL(config.endpoint)
  } catch (error) {
    throw new BrowserSessionError(
      'browser endpoint must be a valid HTTP(S) or WS(S) URL',
      'BROWSER_INVALID_CONFIG',
      { cause: error },
    )
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(endpoint.protocol) || /\s/u.test(config.endpoint)) {
    throw new BrowserSessionError(
      'browser endpoint must be a valid HTTP(S) or WS(S) URL without whitespace',
      'BROWSER_INVALID_CONFIG',
    )
  }
}

/** Provider-owned connection options for one live Session. */
export interface SessionMcpOptions {
  /** Provider identity and MCP tool namespace. */
  name: string
  /** Whether another live Session must wait for the attached browser to be released. */
  exclusive: boolean
  /** Executable used to start the installed MCP server. */
  command: string
  /** Arguments passed directly without a shell. */
  args: string[]
  /**
   * Optional per-Session argument resolver called each time a Session's server is opened, replacing `args`. Use when
   * arguments depend on current state such as which signed-in website browser is available.
   */
  resolveArgs?: (agent: Agent) => Promise<string[]> | string[]
  /** Why the browser could not be reached last, when the provider knows more than its MCP server can tell. */
  whyUnreachable?: () => string | undefined
  /**
   * Runs before each browser call: makes sure the browser can be reached, and may return a sentence about it that the
   * model reads with the result. A failure is what the call then reports; the tool does not run.
   */
  beforeCall?: (agent: Agent, tool: string, signal: AbortSignal) => Promise<string | undefined>
  /** Runs when an Agent ended and its server was closed; not when the provider is unloaded. */
  released?: (agent: Agent) => void
  /**
   * Start a server that ended or hangs again, and one that did not start when its Session began; for a browser that
   * lives outside it. The default leaves both as they are.
   */
  reconnect?: boolean
  /** Test seam: the pauses before a server that did not start is tried again, in milliseconds; the last one repeats. */
  retryMs?: readonly number[]
  /** Explicit overrides merged into the MCP client's scrubbed child environment. */
  env?: Record<string, string>
  /** Per-call timeout override; omission retains the MCP client default. */
  toolCallTimeoutMs?: number
  /** On-demand tool group the browser tools belong to; omission keeps them always available. */
  toolGroup?: McpToolGroup
  /**
   * How the server names local files. The server is then started with access to the Session's folder, uploads of other
   * files the agent may read are copied for it, and files it writes follow the Session's sandbox mode.
   */
  files?: BrowserFileArguments
}

interface ClientState {
  /** `blocked`: a busy attachment skipped startup; `unavailable`: startup failed and the Session runs without the browser. */
  status: 'ready' | 'blocked' | 'unavailable'
  mask?: Scope
  /** The Agent's own MCP client, which records the browser tools it registered; absent unless ready. */
  client?: McpConnectionStatusHandle
  /** The files this Agent's browser calls may name; absent unless ready and the provider describes its file arguments. */
  files?: SessionFiles
  /** A new attempt to start a server that did not start, while it runs. */
  retrying?: Promise<boolean>
}

/** The pauses before a server that did not start is tried again; the last one repeats. */
const RETRY_MS: readonly number[] = [5_000, 30_000, 3 * 60_000]

/** One Agent's browser scope and the MCP client mounted in it. */
interface SessionClient {
  readonly scope: Scope
  readonly client: McpConnectionStatusHandle
  readonly files?: SessionFiles
}

/**
 * List the entries an Agent's root offers; without a selected root it offers none.
 * Under a PTC root these exclude the browser tools, which programs bind instead.
 * @param ctx - context reading the tool registry.
 * @param agent - viewing Agent.
 * @returns the root's entries for the Agent.
 */
function rootEntries(ctx: Context, agent: Agent): readonly ToolDefinition[] {
  try {
    return ctx.tools.getAll(agent)
  } catch (error: unknown) {
    if (error instanceof ToolRegistryUnavailableError) return []
    throw error
  }
}

/**
 * Await one MCP client during each future Agent's creation.
 * A busy attachment, or a browser that fails to start, leaves that activation without browser tools; its other
 * turns continue. Cancellation and provider unload still reject the creation.
 * Calls are serialized per Session; unload closes every server before releasing registration.
 * @param ctx - provider context supplying browser use, Agents, tools, prompt assembly, and working directories.
 * @param options - provider identity, attachment exclusivity, and executable configuration.
 * @throws when the working-directory provider is absent, before browser resources are registered.
 */
export function mountSessionMcp(ctx: Context, options: SessionMcpOptions): void {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory === undefined) {
    throw new BrowserSessionError(
      `${options.name}: browser MCP requires a working-directory provider`,
      'BROWSER_UNAVAILABLE',
    )
  }
  let resources!: SessionResources<SessionClient>
  const clients = new Map<Agent, ClientState>()
  const toolPrefix = `mcp__${options.name}__`
  const resourceTools = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])
  let stopping = false
  let refreshingMasks = false

  const refreshBlockedMasks = (): void => {
    if (stopping || refreshingMasks) return
    refreshingMasks = true
    try {
      for (const [agent, state] of clients) {
        if (state.status === 'ready') continue
        const inherited = rootEntries(ctx, agent).filter(tool => tool.name.startsWith(toolPrefix))
        if (inherited.length === 0) continue
        state.mask ??= createScope(ctx, agent)
        state.mask.ctx.tools.restrict({ deny: inherited.map(tool => tool.name) })
      }
    } finally {
      refreshingMasks = false
    }
  }

  ctx.effect(function* () {
    yield ctx.browserUse.register(brandString<BrowserUseProviderName>(options.name))
    resources = new SessionResources(ctx, {
      label: options.name,
      exclusive: options.exclusive,
      async open(agent, signal) {
        const scope = createScope(ctx, agent)
        let cancellation: Promise<void> | undefined
        const cancel = (): void => { cancellation = scope.dispose() }
        signal.addEventListener('abort', cancel, { once: true })
        try {
          signal.throwIfAborted()
          // A descendant Agent runs only the browser tools its own client registered, never this Session's browser.
          scope.ctx.on('tools/execute', async (exec, next) => {
            if (!exec.name.startsWith(toolPrefix) || exec.agent === agent) return next()
            // A call that resolved no definition runs no browser tool; dispatch fails it as an unknown tool.
            if (exec.definition === undefined) return next()
            const caller = exec.agent
            /* v8 ignore next -- a scope-tagged listener receives only calls that name an Agent */
            const own = caller === undefined ? undefined : clients.get(caller)?.client
            if (own?.registers(exec.definition) === true) return next()
            throw new BrowserSessionError(`${options.name}: browser tool belongs to another Session`, 'BROWSER_FOREIGN_SESSION')
          })
          // A host per Agent mounts the client in the Agent's scope and reports the tools that client registered.
          const host = new McpClient.McpClientHost(scope.ctx.isolate('mcpClientHost'))
          const args = options.resolveArgs === undefined ? options.args : await options.resolveArgs(agent)
          const folder = await workingDirectory.ensure(agent, signal)
          signal.throwIfAborted()
          const client = await host.mount(McpClient.Config({
            transport: 'stdio',
            serverName: options.name,
            command: options.command,
            args: options.files === undefined ? args : [...args, options.files.folderOption, folder],
            ...options.env === undefined ? {} : { env: options.env },
            cwd: folder,
            ...options.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: options.toolCallTimeoutMs },
            ...options.toolGroup === undefined ? {} : { toolGroup: options.toolGroup },
            failOnStartupError: true,
            reconnect: { enabled: options.reconnect === true },
          })).ready
          signal.throwIfAborted()
          const files = options.files === undefined ? undefined : new SessionFiles(ctx, options.name, folder, options.files)
          return {
            value: { scope, client, ...files === undefined ? {} : { files } },
            async close() {
              clients.delete(agent)
              // The copies go last: until the browser closes, a page may still read them.
              try {
                await scope.dispose()
              } finally {
                await files?.close()
              }
              if (!stopping) options.released?.(agent)
            },
          }
        } catch (error) {
          await (cancellation ?? scope.dispose())
          throw error
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      },
    })
    yield async () => {
      stopping = true
      await resources.dispose()
      clients.clear()
    }
  }, `${options.name}.sessions`)
  const activate = async (agent: Agent, signal?: AbortSignal): Promise<void> => {
    const state: ClientState = { status: resources.available(agent) ? 'ready' : 'blocked' }
    agent.ctx.effect(() => async () => {
      clients.delete(agent)
      await state.mask?.dispose()
    }, `${options.name}.activation`)
    if (state.status === 'blocked') {
      clients.set(agent, state)
      refreshBlockedMasks()
      return
    }
    try {
      const session = await resources.get(agent, signal)
      state.client = session.client
      if (session.files !== undefined) state.files = session.files
    } catch (error) {
      // A canceled creation or an unloading provider still rolls the creation back.
      if (stopping || signal?.aborted === true) throw error
      ctx.logger.warn(`${options.name}: the browser did not start, so this Session runs without browser tools: ${String(error)}`)
      state.status = 'unavailable'
      clients.set(agent, state)
      refreshBlockedMasks()
      if (options.reconnect === true) retryLater(agent, state, 0)
      return
    }
    clients.set(agent, state)
  }
  /** Start a server that did not start once more; a Session may run for days, and the computer was perhaps only busy. */
  const retry = (agent: Agent, state: ClientState): Promise<boolean> => state.retrying ??= resources.get(agent).then(async (session) => {
    if (clients.get(agent) !== state) return false
    state.client = session.client
    if (session.files !== undefined) state.files = session.files
    state.status = 'ready'
    const { mask } = state
    delete state.mask
    await mask?.dispose()
    return true
  }).catch((error: unknown) => {
    if (!stopping) ctx.logger.warn(`${options.name}: the browser tools still did not start: ${String(error)}`)
    return false
  }).finally(() => { delete state.retrying })
  const retryLater = (agent: Agent, state: ClientState, round: number): void => {
    const pauses = options.retryMs ?? RETRY_MS
    const timer = setTimeout(() => {
      if (stopping || clients.get(agent) !== state || state.status === 'ready') return
      void retry(agent, state).then((done) => { if (!done) retryLater(agent, state, round + 1) })
    }, pauses[Math.min(round, pauses.length - 1)])
    timer.unref()
  }
  ctx.on('agent/created', async ({ agent, signal }) => { await activate(agent, signal) }, { prepend: true })
  // A provider that is loaded again, as after a change of settings, serves the conversations that are open already.
  const joining = new Map<Agent, Promise<void>>()
  if (!options.exclusive) for (const agent of ctx.agents.list()) {
    const joined = activate(agent).catch((error: unknown) => {
      ctx.logger.warn(`${options.name}: the browser tools did not come back for a running Session: ${String(error)}`)
    }).finally(() => { joining.delete(agent) })
    joining.set(agent, joined)
  }
  ctx.on('tools/change', refreshBlockedMasks)
  // Outermost, so that every other policy judges the files the model named and not their copies.
  if (options.files !== undefined) ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    if ((decision.kind !== 'allow' && decision.kind !== 'ask') || !exec.name.startsWith(toolPrefix)) return decision
    const files = exec.agent === undefined ? undefined : clients.get(exec.agent)?.files
    const updatedArguments = await files?.admit(exec.name.slice(toolPrefix.length), decision.updatedArguments ?? exec.arguments, exec)
    return updatedArguments === undefined ? decision : { ...decision, updatedArguments }
  }, { prepend: true })
  ctx.on('tools/execute', async (exec, next) => {
    const ownResource = resourceTools.has(exec.name)
      && typeof exec.arguments === 'object' && exec.arguments !== null
      && (exec.arguments as { server?: unknown }).server === options.name
    if (!exec.name.startsWith(toolPrefix) && !ownResource) return next()
    const agent = exec.agent
    if (agent === undefined) throw new ToolContextUnavailableError(`${options.name}: browser tools require a calling Agent`)
    await joining.get(agent)
    const state = clients.get(agent)
    if (state?.status === 'unavailable' && options.reconnect === true) await awaitOperation(retry(agent, state), exec.signal)
    const status = clients.get(agent)?.status
    if (status === 'unavailable') {
      throw new BrowserSessionError(`${options.name}: the browser did not start for this Session; ${options.reconnect === true ? 'it is tried again by itself, so go on with other work and call this again later' : 'start a new Session to try again'}`, 'BROWSER_UNAVAILABLE')
    }
    if (status !== 'ready') {
      throw new BrowserSessionError(`${options.name}: browser tool belongs to another Session`, 'BROWSER_FOREIGN_SESSION')
    }
    return resources.run(agent, exec.signal, async (_scope, combined) => {
      const original = exec.signal
      exec.signal = combined
      try {
        const about = ownResource ? undefined : await options.beforeCall?.(agent, exec.name.slice(toolPrefix.length), combined)
        const result = await next()
        const cut = result.isError && /could not connect to|target closed/iu.test(JSON.stringify(result.content))
        const why = cut ? options.whyUnreachable?.() : undefined
        if (why !== undefined) throw new BrowserSessionError(`${options.name}: ${why}`, 'BROWSER_UNAVAILABLE')
        if (about === undefined) return result
        const told = createUserMessage({
          content: [{ type: 'text', text: about }], source: { kind: 'browser-choice', form: 'notice', summary: 'Which browser the tools work in' },
        })
        return { ...result, additionalContexts: [...result.additionalContexts ?? [], told] }
      } finally {
        exec.signal = original
      }
    })
  })
  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const assembly = await next()
    if (agent === undefined || clients.get(agent)?.status === 'ready') return assembly
    return { ...assembly, sections: assembly.sections.filter(section => section.name !== `mcp:${options.name}`) }
  })
}
