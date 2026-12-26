/** Chromium inspection and automation through the pinned Chrome DevTools MCP server. @module */

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@hackdevcode/cordis'
import Schema from '@hackdevcode/schemastery'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { mountSessionMcp, validateBrowserMcpConfig } from '@hackdevcode/dsh-browser-use-runtime/mcp'
import type { BrowserFileArguments, BrowserMcpAttachConfig, BrowserMcpLaunchConfig } from '@hackdevcode/dsh-browser-use-runtime/mcp'
// Type-only: the optional website-session directory resolved through `ctx.get`.
import type { McpDirectoryControl, SiteStatus } from '@hackdevcode/dsh-mcp-directory'
import type {} from '@hackdevcode/dsh-working-directory'
import { chromeExecutable, openRemoteDebuggingPage, remoteDebuggingAllowed, shouldAskForRemoteDebugging } from './chrome-access.ts'
import { CdpRelay, chromeUserDataDir, readChromeEndpoint } from './relay.ts'

/** Cordis identity for the Chrome DevTools MCP browser provider. */
export const name = 'browser-use-chrome-devtools-mcp'

/** Services required for scoped MCP startup and prompt readiness checks. */
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory']

/** Chrome release channel whose installation and profile are used. */
export type { ChromeChannel } from './relay.ts'
import type { ChromeChannel } from './relay.ts'
import { holdRelay, type HeldRelay } from './shared-relay.ts'

/** Capabilities shared by every Chrome connection mode. */
export interface ChromeCapabilities {
  /** Add coordinate tools such as click_at(x, y) for screenshot-driven control; defaults to false. */
  vision?: boolean
  /** Downscale screenshots wider than this many pixels, which keeps image tokens bounded. */
  screenshotMaxWidth?: number
  /** Expose performance tracing, Lighthouse and memory tools; defaults to false, which keeps every request smaller. */
  performanceTools?: boolean
  /** Expose device and network emulation tools; defaults to false. */
  emulationTools?: boolean
  /** Keep the Chrome tools out of every request until the agent loads the `chrome` group; defaults to true. */
  onDemand?: boolean
}

/** Launch Chrome for each live Session. */
export interface ChromeLaunchConfig extends BrowserMcpLaunchConfig, ChromeCapabilities {
  /**
   * Use a throwaway profile that is deleted when the browser closes; defaults to true. With false the
   * browser keeps one persistent profile, so sign-ins and cookies survive between sessions.
   */
  isolated?: boolean
  /** Persistent profile directory used when `isolated` is false; omission uses the upstream default. */
  userDataDir?: string
  /** Chrome channel to launch; omission uses stable. */
  channel?: ChromeChannel
  /** Initial window size such as `1280x800`. */
  viewport?: string
}

/** Attach to a browser through its debugging endpoint. */
export interface ChromeAttachConfig extends BrowserMcpAttachConfig, ChromeCapabilities {}

/**
 * Connect to the person's own running Chrome (version 144 or newer) with its tabs and sign-ins. Chrome must
 * have remote debugging switched on once from chrome://inspect/#remote-debugging.
 */
export interface ChromeConnectConfig extends ChromeCapabilities {
  /** Connect to the running Chrome profile of this channel. */
  mode: 'connect'
  /** Chrome channel whose running browser is used; omission uses stable. */
  channel?: ChromeChannel
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
}

/**
 * Attach to an enabled website session's signed-in browser, falling back to launching Chrome when no website
 * session with a Chrome profile is configured. The session endpoint is resolved when each live Session opens.
 */
export interface ChromeSiteConfig extends ChromeCapabilities {
  /** Attach to a signed-in website session when one exists; otherwise launch with the fallback options below. */
  mode: 'site'
  /** Website session id to attach to; omission selects the first enabled session with a Chrome profile binding. */
  site?: string
  /** Whether the fallback launched browser runs without a visible window; defaults to true. */
  headless: boolean
  /** Chromium executable for the fallback launch; omission uses the upstream server's installation discovery. */
  executablePath?: string
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
  /**
   * Fallback launch profile: a throwaway profile by default, or a persistent profile when false. Never used
   * when attaching to a website session.
   */
  isolated?: boolean
  /** Persistent profile directory for the fallback launch when `isolated` is false. */
  userDataDir?: string
  /** Chrome channel for the fallback launch; omission uses stable. */
  channel?: ChromeChannel
  /** Initial window size for the fallback launch such as `1280x800`. */
  viewport?: string
  /**
   * Use the person's own running Chrome, in their own profile with its sign-ins, whenever it allows remote debugging
   * (Chrome 144 or newer, switched on once at chrome://inspect/#remote-debugging); a website session or the fallback
   * launch is used otherwise. Checked when each Session opens.
   */
  preferRunningChrome?: boolean
  /**
   * When Hack Dev Code starts and Chrome is installed but does not allow remote debugging, open that settings page in
   * Chrome once so the person can allow it. Never done for unattended (daemon) runs.
   */
  askForRemoteDebugging?: boolean
}

/** Fixed Chromium launch, debugging-endpoint attachment, connection to the running Chrome, or signed-in site attachment. */
export type Config = ChromeLaunchConfig | ChromeAttachConfig | ChromeConnectConfig | ChromeSiteConfig

const channel = Schema.union(['stable', 'beta', 'dev', 'canary'] as const)

/** The on-demand group holding the Chrome tools. */
export const CHROME_GROUP = {
  name: 'chrome',
  description: 'control Google Chrome, the person\'s own signed-in Chrome when it allows remote debugging: open, read and switch tabs, click, fill forms, run page scripts, take screenshots, read console and network. Prefer it to desktop control for anything on a website.',
  hint: 'Open the page to work on with new_page or navigate_page: one opened with desktop_open may be in another browser that these tools do not see. '
    + 'Fill in a whole form with one fill_form call, using the uids of one take_snapshot: text as it is, a drop-down by the text of its option, '
    + 'a date on the Date element itself (not its month, day and year parts) as YYYY-MM-DD, a radio button or check box as true. '
    + 'Pass includeSnapshot to see the outcome of an action in the same call. '
    + 'upload_file takes the path of any file you can read. Save screenshots and other output in the working folder or the temp folder. '
    + 'close_page cannot close the last tab: when that one is to be closed, close its window once with desktop_window, and try nothing else.',
}

/** How the server's tools name local files. */
const CHROME_FILES: BrowserFileArguments = {
  folderOption: '--workspace',
  upload: { tool: 'upload_file', argument: 'filePaths' },
  writes: ['filePath', 'requestFilePath', 'responseFilePath', 'outputDirPath'],
}

/** Accepted input: a launch may leave `headless` out, which means true. */
export type ConfigInput =
  | (Omit<ChromeLaunchConfig, 'headless'> & { headless?: boolean })
  | ChromeAttachConfig
  | ChromeConnectConfig
  | (Omit<ChromeSiteConfig, 'headless'> & { headless?: boolean })

/** Validate the launch, attachment or connection configuration before activation. */
export const Config: Schema<ConfigInput, Config> = Schema.union([
  Schema.object({
    mode: Schema.const('launch').required(),
    headless: Schema.boolean().default(true),
    executablePath: Schema.string().pattern(/\S/u),
    toolCallTimeoutMs: Schema.number().min(1),
    isolated: Schema.boolean(),
    userDataDir: Schema.string().pattern(/\S/u),
    channel,
    viewport: Schema.string().pattern(/^\d+x\d+$/u),
    vision: Schema.boolean(),
    screenshotMaxWidth: Schema.natural().min(320),
    performanceTools: Schema.boolean(),
    emulationTools: Schema.boolean(),
    onDemand: Schema.boolean(),
  }),
  Schema.object({
    mode: Schema.const('attach').required(),
    endpoint: Schema.string().pattern(/^https?:\/\/[^\s/]+|^wss?:\/\/[^\s/]+/u).required(),
    toolCallTimeoutMs: Schema.number().min(1),
    vision: Schema.boolean(),
    screenshotMaxWidth: Schema.natural().min(320),
    performanceTools: Schema.boolean(),
    emulationTools: Schema.boolean(),
    onDemand: Schema.boolean(),
  }),
  Schema.object({
    mode: Schema.const('connect').required(),
    channel,
    toolCallTimeoutMs: Schema.number().min(1),
    vision: Schema.boolean(),
    screenshotMaxWidth: Schema.natural().min(320),
    performanceTools: Schema.boolean(),
    emulationTools: Schema.boolean(),
    onDemand: Schema.boolean(),
  }),
  Schema.object({
    mode: Schema.const('site').required(),
    site: Schema.string().pattern(/^[a-z][a-z0-9-]{0,31}$/u),
    preferRunningChrome: Schema.boolean(),
    askForRemoteDebugging: Schema.boolean(),
    headless: Schema.boolean().default(true),
    executablePath: Schema.string().pattern(/\S/u),
    toolCallTimeoutMs: Schema.number().min(1),
    isolated: Schema.boolean(),
    userDataDir: Schema.string().pattern(/\S/u),
    channel,
    viewport: Schema.string().pattern(/^\d+x\d+$/u),
    vision: Schema.boolean(),
    screenshotMaxWidth: Schema.natural().min(320),
    performanceTools: Schema.boolean(),
    emulationTools: Schema.boolean(),
    onDemand: Schema.boolean(),
  }),
])

/**
 * Upstream server arguments for one configuration.
 * @param config - validated browser choice.
 * @param relay - for `connect`, the local relay endpoint that holds the one Chrome connection.
 * @returns arguments after the server entry point.
 */
export function chromeArgs(config: Config, relay?: string): string[] {
  const args = ['--no-usage-statistics']
  if (config.mode === 'attach') {
    args.push(/^wss?:/u.test(config.endpoint) ? '--ws-endpoint' : '--browser-url', config.endpoint)
  } else if (config.mode === 'connect') {
    if (relay !== undefined) args.push('--ws-endpoint', relay)
    else {
      args.push('--auto-connect')
      if (config.channel !== undefined) args.push('--channel', config.channel)
    }
  } else {
    if (config.isolated !== false) args.push('--isolated')
    args.push(`--headless=${String(config.headless)}`)
    if (config.executablePath !== undefined) args.push('--executable-path', config.executablePath)
    if (config.isolated === false && config.userDataDir !== undefined) args.push('--user-data-dir', config.userDataDir)
    if (config.channel !== undefined) args.push('--channel', config.channel)
    if (config.viewport !== undefined) args.push('--viewport', config.viewport)
  }
  if (config.vision === true) args.push('--experimental-vision')
  if (config.screenshotMaxWidth !== undefined) args.push('--screenshot-max-width', String(config.screenshotMaxWidth))
  if (config.performanceTools !== true) args.push('--category-performance=false')
  if (config.emulationTools !== true) args.push('--category-emulation=false')
  return args
}

/**
 * Expose Chrome DevTools' upstream catalog through one MCP process per live Session.
 * Attached and connected browsers remain externally owned; the server disables usage statistics. A connected Chrome
 * is reached through one relay connection shared by every Session, with each Session isolated in its own browser
 * context, so Chrome asks for permission once.
 * @param ctx - provider context supplying browser use, Agents, and tools.
 * @param config - validated browser choice and optional tool timeout.
 * @returns resolves when the relay is listening in `connect` mode, or void for `launch` and `attach`.
 */
export function apply(ctx: Context, config: Config): void | Promise<void> {
  if (config.mode === 'attach') validateBrowserMcpConfig(config)
  if (config.mode === 'site') {
    mountSite(ctx, config)
    return
  }
  if (config.mode !== 'connect') {
    mount(ctx, config)
    return
  }
  // Chrome asks the person to allow every new remote-debugging connection, so all Sessions share one through a
  // local relay that connects on first use and stays connected while this provider is loaded.
  const directory = chromeUserDataDir(config.channel)
  const relay = new CdpRelay(() => readChromeEndpoint(directory))
  // Registered before listening, so a provider unloaded while the relay starts still closes it.
  ctx.effect(() => () => { void relay.close() }, 'chrome.relay')
  return relay.start().then((endpoint) => { mount(ctx, config, endpoint) })
}

/** Mount one MCP server per live Session with the arguments for this configuration. */
function mount(ctx: Context, config: Config, relay?: string): void {
  const cli = fileURLToPath(import.meta.resolve('chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js'))
  mountSessionMcp(ctx, {
    name: 'chrome-devtools-mcp',
    // Direct attachment is exclusive to one Session; launch uses its own browser and connect isolates Sessions via the relay.
    exclusive: config.mode === 'attach',
    command: process.execPath,
    args: [cli, ...chromeArgs(config, relay)],
    files: CHROME_FILES,
    ...config.onDemand === false ? {} : { toolGroup: CHROME_GROUP },
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}

/**
 * Mount the Chrome server with arguments resolved for each new Session. A configured or automatically selected
 * signed-in website session supplies its browser WebSocket endpoint; without one, the fallback launch is used.
 * @param ctx - provider context supplying browser use, Agents, and tools.
 * @param config - website-session mode and fallback launch settings.
 */
function mountSite(ctx: Context, config: ChromeSiteConfig): void {
  const cli = fileURLToPath(import.meta.resolve('chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js'))
  const userDataDir = chromeUserDataDir(config.channel)
  // One relay for every Session, so Chrome asks the person to allow the connection once.
  let held: HeldRelay | undefined
  const runningChrome = (): HeldRelay => {
    if (held !== undefined) return held
    const opened = holdRelay(
      userDataDir, refusal => new CdpRelay(() => readChromeEndpoint(userDataDir), undefined, { isolateContexts: false }, refusal),
    )
    ctx.effect(() => () => { opened.release() }, 'chrome.running-relay')
    held = opened
    opened.endpoint.catch(() => { if (held === opened) held = undefined })
    return opened
  }
  if (config.askForRemoteDebugging === true && !unattendedHost()) {
    void askForRemoteDebugging(ctx, config.channel, userDataDir)
  }
  mountSessionMcp(ctx, {
    name: 'chrome-devtools-mcp',
    // Website sessions share one signed-in browser; fallback launches own their browser per Session.
    exclusive: false,
    command: process.execPath,
    args: [],
    files: CHROME_FILES,
    whyUnreachable: () => held?.relay.failure,
    resolveArgs: async () => {
      if (config.preferRunningChrome === true && await remoteDebuggingAllowed(userDataDir)) {
        const chrome = runningChrome()
        const endpoint = await chrome.endpoint
        if (!await chrome.relay.refused()) return [cli, ...chromeArgs({ ...capabilitiesOf(config), mode: 'connect' }, endpoint)]
      }
      const websocket = await siteWebSocketUrl(ctx, config)
      if (websocket === undefined) return [cli, ...chromeArgs(launchConfigFromSite(config))]
      return [cli, ...chromeArgs(attachConfigFromSite(config, websocket))]
    },
    ...config.onDemand === false ? {} : { toolGroup: CHROME_GROUP },
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}

/**
 * Whether this Host runs unattended (the background daemon starts it with `--unattended-preset`), where nobody is
 * there to answer a Chrome settings page.
 * @returns true for an unattended Host.
 */
function unattendedHost(): boolean {
  return process.argv.includes('--unattended-preset')
}

/** Whether this process already considered asking, so a settings reload that applies the plugin again does not ask. */
let askedThisProcess = false

/**
 * Ask the person to allow remote debugging in their running Chrome when it does not allow it yet: at most once a week,
 * and never by starting Chrome (see {@link shouldAskForRemoteDebugging}).
 * @param ctx - provider context for logging.
 * @param channel - Chrome release channel.
 * @param userDataDir - Chrome's user data folder.
 */
async function askForRemoteDebugging(ctx: Context, channel: ChromeChannel | undefined, userDataDir: string): Promise<void> {
  if (askedThisProcess) return
  askedThisProcess = true
  const executable = chromeExecutable(channel)
  if (executable === undefined) return
  const markerPath = join(resolveDshHome(), 'browser', 'chrome-remote-debugging-asked.json')
  if (!await shouldAskForRemoteDebugging({ userDataDir, markerPath }).catch(() => false)) return
  ctx.logger.info('browser-use: Chrome does not allow remote debugging; opening chrome://inspect/#remote-debugging so the person can allow it')
  openRemoteDebuggingPage(executable)
}

/**
 * Resolve the browser WebSocket URL of the selected signed-in website session, starting its browser if needed.
 * @param ctx - provider context whose optional `mcpDirectory` owns website sessions.
 * @param config - site mode configuration with an optional explicit site id.
 * @returns a browser WebSocket URL, or undefined when no website session should be used.
 */
async function siteWebSocketUrl(ctx: Context, config: ChromeSiteConfig): Promise<string | undefined> {
  const directory = ctx.get('mcpDirectory')
  if (config.site !== undefined) {
    if (directory === undefined) {
      throw new Error(`browser-use: website session "${config.site}" was selected, but the MCP directory service is not mounted`)
    }
    return connectSiteWebSocket(directory, config.site)
  }
  if (directory === undefined) return undefined
  let sites: SiteStatus[]
  try {
    sites = await directory.sites()
  } catch (error) {
    throw new Error(`browser-use: could not read website sessions: ${errorMessage(error)}`, { cause: error })
  }
  const selected = sites.find(site => site.enabled && site.profile !== undefined)
  if (selected === undefined) return undefined
  return connectSiteWebSocket(directory, selected.id)
}

/**
 * Get the signed-in website browser's DevTools WebSocket URL from its loopback relay.
 * @param directory - website-session control service.
 * @param siteId - enabled website session id.
 * @returns the browser WebSocket URL.
 */
async function connectSiteWebSocket(directory: McpDirectoryControl, siteId: string): Promise<string> {
  let endpoint: string
  try {
    endpoint = await directory.siteEndpoint(siteId)
  } catch (error) {
    throw new Error(`browser-use: could not attach to website session "${siteId}": ${errorMessage(error)}`, { cause: error })
  }
  let response: Response
  try {
    response = await fetch(`${endpoint.replace(/\/$/u, '')}/json/version`, { signal: AbortSignal.timeout(90_000) })
  } catch (error) {
    throw new Error(`browser-use: website session "${siteId}" browser endpoint did not answer: ${errorMessage(error)}`, { cause: error })
  }
  if (!response.ok) {
    const text = (await response.text()).trim().slice(0, 300)
    const detail = text.length > 0 ? text : 'no detail'
    throw new Error(`browser-use: website session "${siteId}" browser did not start (HTTP ${String(response.status)}): ${detail}`)
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    throw new Error(`browser-use: website session "${siteId}" returned an unreadable browser version: ${errorMessage(error)}`, { cause: error })
  }
  const websocket = websocketUrlFromVersion(body)
  if (websocket === undefined) {
    throw new Error(`browser-use: website session "${siteId}" did not return a valid browser WebSocket URL`)
  }
  return websocket
}

/**
 * Read a valid DevTools WebSocket URL from a `/json/version` response body.
 * @param body - decoded response body.
 * @returns the browser WebSocket URL, or undefined when missing or malformed.
 */
function websocketUrlFromVersion(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const value = (body as { webSocketDebuggerUrl?: unknown }).webSocketDebuggerUrl
  if (typeof value !== 'string' || value.length > 2048 || /\s/u.test(value) || !/^wss?:\/\//u.test(value)) return undefined
  return value
}

/**
 * Extract the capability flags shared by every Chrome mode.
 * @param config - any Chrome provider configuration.
 * @returns only the defined capability flags.
 */
function capabilitiesOf(config: ChromeCapabilities): ChromeCapabilities {
  return {
    ...config.vision === undefined ? {} : { vision: config.vision },
    ...config.screenshotMaxWidth === undefined ? {} : { screenshotMaxWidth: config.screenshotMaxWidth },
    ...config.performanceTools === undefined ? {} : { performanceTools: config.performanceTools },
    ...config.emulationTools === undefined ? {} : { emulationTools: config.emulationTools },
    ...config.onDemand === undefined ? {} : { onDemand: config.onDemand },
  }
}

/**
 * Build the fallback launch configuration from site mode settings.
 * @param config - valid site mode configuration.
 * @returns an equivalent launch configuration.
 */
function launchConfigFromSite(config: ChromeSiteConfig): ChromeLaunchConfig {
  return {
    mode: 'launch',
    headless: config.headless,
    ...config.executablePath === undefined ? {} : { executablePath: config.executablePath },
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
    ...config.isolated === undefined ? {} : { isolated: config.isolated },
    ...config.userDataDir === undefined ? {} : { userDataDir: config.userDataDir },
    ...config.channel === undefined ? {} : { channel: config.channel },
    ...config.viewport === undefined ? {} : { viewport: config.viewport },
    ...capabilitiesOf(config),
  }
}

/**
 * Build an attach configuration for a signed-in website browser's WebSocket endpoint.
 * @param config - valid site mode configuration.
 * @param websocket - browser WebSocket URL from the site's DevTools relay.
 * @returns an equivalent attach configuration.
 */
function attachConfigFromSite(config: ChromeSiteConfig, websocket: string): ChromeAttachConfig {
  return {
    mode: 'attach',
    endpoint: websocket,
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
    ...capabilitiesOf(config),
  }
}

/**
 * Format an unknown failure cause for a provider error message.
 * @param error - thrown value.
 * @returns message text.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
