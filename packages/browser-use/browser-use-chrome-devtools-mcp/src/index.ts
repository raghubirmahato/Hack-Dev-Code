/** Chromium inspection and automation through the pinned Chrome DevTools MCP server. @module */

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@hackdevcode/cordis'
import Schema from '@hackdevcode/schemastery'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import type { Agent } from '@hackdevcode/dsh-agent'
import { extractTextContent } from '@hackdevcode/dsh-llm/message'
import { BrowserSessionError } from '@hackdevcode/dsh-browser-use-runtime'
import { mountSessionMcp, validateBrowserMcpConfig } from '@hackdevcode/dsh-browser-use-runtime/mcp'
import type { BrowserFileArguments, BrowserMcpAttachConfig, BrowserMcpLaunchConfig } from '@hackdevcode/dsh-browser-use-runtime/mcp'
// Type-only: the optional website-session directory resolved through `ctx.get`.
import type { McpDirectoryControl } from '@hackdevcode/dsh-mcp-directory'
import type {} from '@hackdevcode/dsh-working-directory'
import { chromeExecutable, openRemoteDebuggingPage, shouldAskForRemoteDebugging } from './chrome-access.ts'
import { BrowserChoice, type BrowserChoiceOptions } from './choice.ts'
import { CdpRelay, chromeUserDataDir, readChromeEndpoint } from './relay.ts'
import { askedSaveFolder } from './save-folder.ts'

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
  /** Website session id to attach to; without one, no website session is used. */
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
  /** Persistent profile directory for the fallback launch when `isolated` is false; omission uses one of Hack Dev Code's own. */
  userDataDir?: string
  /** Chrome channel for the fallback launch; omission uses stable. */
  channel?: ChromeChannel
  /** Initial window size for the fallback launch such as `1280x800`. */
  viewport?: string
  /**
   * Use the person's own Chrome, in their own profile with its sign-ins, whenever it allows remote debugging (Chrome 144
   * or newer, switched on once at chrome://inspect/#remote-debugging); a closed one that allowed it before is opened. A
   * website session or a browser started here is used otherwise. Checked when a tool needs the browser.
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
  description: 'control Google Chrome, the person\'s own signed-in Chrome when it allows remote debugging: open, read and switch tabs, click, fill forms, sign in with saved accounts, download files also from behind a sign-in, run page scripts, take pictures of pages, read the console, requests and responses, block ads. Use it, not desktop control, for anything on a website.',
  hint: 'Everything here works in tabs behind the one the person looks at; show them a tab with select_page and bringToFront only when they need it. '
    + 'Open the page to work on with new_page: one opened with desktop_open may be in another browser that these tools do not see. '
    + 'Use navigate_page only in a tab you opened; a tab the person opened may hold unsaved work, so work there only when the task is about it, after select_page. '
    + 'Read a page with take_snapshot and act by uid. To see it, call take_screenshot without filePath: it shows the page itself, also behind other windows, so never use desktop_screenshot for a page. '
    + 'Use click_at only for what has no uid, with coordinates from the last picture. '
    + 'On a sign-in form call use_saved_sign_in on its user name or password field first: it fills in an account saved in Chrome without showing the password. Then click the sign-in button. Ask the person only when it finds none, or for a one-time code, and never take passwords or cookies from files, scripts or other programs. '
    + 'Fill in a whole form with one fill_form call, using the uids of one take_snapshot: text as it is, a drop-down by the text of its option, '
    + 'a date on the Date element itself (not its month, day and year parts) as YYYY-MM-DD, a radio button or check box as true. '
    + 'Every action answers with what it changed on the page, with the uids of what is new, so go on from that answer; take another take_snapshot only when it is not enough. '
    + 'When something lies over the page (a cookie banner, a pop-up), call tidy_page; it can also block ads. '
    + 'What a page shows usually came in a response: search_requests finds it by text, and with wait_ms waits for one after a click; get_network_request reads it. '
    + 'To get a file use download_file with its address or the uid of its link or button; for a PDF or picture that is open, call it without either. Pass saveAs with the folder or file name the task needs, such as the project folder; any folder you may write to works, and a new one is made. The answer names the saved path. '
    + 'For a large file call downloads with wait_ms, and do not click again while it runs. Any other action can start a download too, and its answer then says so. '
    + 'Never open or run a downloaded file unless the person asked for that. '
    + 'A check that a human is present belongs to the person; never try to pass or avoid it. '
    + 'upload_file takes the path of any file you can read. Pass filePath to a tool only when a file is wanted, in the working folder or the temp folder; a picture that came back as a path is opened with read_image. '
    + 'close_page cannot close the last tab: when that one is to be closed, close its window once with desktop_window, and try nothing else.',
}

/** The group of the tools for developers, which most work in the browser does without. */
export const CHROME_DEVTOOLS_GROUP = {
  name: 'chrome-devtools',
  description: 'developer tools for the pages opened with the chrome group: block, answer or change requests and responses, send a request again, run any DevTools command (console, DOM, CSS, debugger, PDF, coverage), emulate devices, network and location, trace performance, audit a page.',
  hint: 'These work on the same tabs and page numbers as the chrome tools. '
    + 'intercept_requests rules last until removed, so remove them when the test is over, and reload the page to apply them to its first requests. '
    + 'resend_request and changed requests act on the real site: repeat or change one that orders, pays, sends or deletes only when the person asked for that. '
    + 'devtools_command takes any protocol command; use it only for what no other tool does.',
  tools: [
    'intercept_requests', 'resend_request', 'devtools_command', 'emulate', 'resize_page', 'performance_start_trace', 'performance_stop_trace',
    'performance_analyze_insight', 'lighthouse_audit', 'take_heapsnapshot',
  ],
}

/** How the server's tools name local files. */
const CHROME_FILES: BrowserFileArguments = {
  folderOption: '--workspace',
  upload: { tool: 'upload_file', argument: 'filePaths' },
  writes: ['filePath', 'requestFilePath', 'responseFilePath', 'outputDirPath', 'saveAs'],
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
  // A page full of photos is over the server's size limit as PNG, and then comes back as a file path instead of a picture.
  args.push('--screenshot-format', 'jpeg', '--screenshot-quality', '88')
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
  const relay = new CdpRelay(() => readChromeEndpoint(directory), undefined, { saveFolder: () => askedSaveFolder(directory) })
  // Registered before listening, so a provider unloaded while the relay starts still closes it.
  ctx.effect(() => () => { void relay.close() }, 'chrome.relay')
  return relay.start().then((endpoint) => { mount(ctx, config, endpoint, relay) })
}

/** Mount one MCP server per live Session with the arguments for this configuration. */
function mount(ctx: Context, config: Config, endpoint?: string, relay?: CdpRelay): void {
  const cli = fileURLToPath(import.meta.resolve('chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js'))
  mountSessionMcp(ctx, {
    name: 'chrome-devtools-mcp',
    // Direct attachment is exclusive to one Session; launch uses its own browser and connect isolates Sessions via the relay.
    exclusive: config.mode === 'attach',
    command: process.execPath,
    args: [cli, ...chromeArgs(config, endpoint)],
    files: CHROME_FILES,
    // This mode means the person's Chrome and no other, so a call waits for them or says that it does.
    ...relay === undefined ? {} : {
      whyUnreachable: () => relay.failure,
      beforeCall: async (_agent, _tool, signal) => {
        await relay.ready(undefined, signal)
        return undefined
      },
      reconnect: true,
    },
    ...config.onDemand === false ? {} : { toolGroup: { ...CHROME_GROUP, further: [CHROME_DEVTOOLS_GROUP] } },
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
  const shared = config.preferRunningChrome === true ? sharedBrowser(ctx, config, userDataDir) : undefined
  if (config.askForRemoteDebugging === true && !unattendedHost()) {
    void askForRemoteDebugging(ctx, config.channel, userDataDir)
  }
  preloadForBrowserWork(ctx, config)
  mountSessionMcp(ctx, {
    name: 'chrome-devtools-mcp',
    // Website sessions share one signed-in browser; fallback launches own their browser per Session.
    exclusive: false,
    command: process.execPath,
    args: [],
    files: CHROME_FILES,
    ...shared === undefined ? {} : {
      whyUnreachable: () => shared.held.relay.failure,
      beforeCall: shared.beforeCall,
      released: shared.released,
      // The browser lives outside the server, so a server that ended or hangs is simply started again.
      reconnect: true,
    },
    resolveArgs: async (agent) => {
      if (shared !== undefined) {
        return [cli, ...chromeArgs({ ...capabilitiesOf(config), mode: 'connect' }, `${await shared.held.endpoint}?client=${keyOf(agent)}`)]
      }
      const websocket = await siteWebSocketUrl(ctx, config)
      if (websocket === undefined) return [cli, ...chromeArgs(launchConfigFromSite(config))]
      return [cli, ...chromeArgs(attachConfigFromSite(config, websocket))]
    },
    ...config.onDemand === false ? {} : { toolGroup: { ...CHROME_GROUP, further: [CHROME_DEVTOOLS_GROUP] } },
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}

/** Tools that begin work in the browser, where another browser can take over without losing any. */
const BEGINNING = new Set(['new_page', 'list_pages'])

/** How long after its last browser call the work of an Agent that is not running counts as open. */
const WORK_REST_MS = 10 * 60_000

/** What one Agent does in the shared browser. */
interface Work {
  /** The connection it was told about last. */
  connection: number
  /** When it last called a browser tool. */
  at: number
  /** The connection in which it did more than look at the list of tabs. */
  began: number
  /** Set while it has not seen the tabs since the browser changed: the addresses it had open. */
  adrift: readonly string[] | undefined
  /** Whether it was told that the person's Chrome is ready now. */
  toldReady: boolean
}

/** What each shared connection chooses with, and who works in it; a relay outlives a provider that is loaded again. */
const choices = new WeakMap<CdpRelay, { readonly choice: BrowserChoice; readonly work: Map<Agent, Work> }>()

/** A name for each Agent's server towards the relay, the same when the server is started again. */
const keys = new WeakMap<Agent, string>()
let nextKey = 1

function keyOf(agent: Agent): string {
  let key = keys.get(agent)
  if (key === undefined) keys.set(agent, key = `a${String(nextKey++)}`)
  return key
}

/** What a changed browser means for an Agent: its pages are gone, and where it was. */
function changed(about: string, addresses: readonly string[]): string {
  return `The connection to the browser is a new one: page numbers and uids from before no longer apply. ${about}${addresses.length === 0
    ? ''
    : ` You had these pages open: ${addresses.slice(0, 10).join(' , ')}. Open the ones you still need again with new_page; what was not sent or saved there is lost, and an address that repeats an action should not be opened again.`}`
}

/**
 * Hold the one connection every Session uses, which chooses its browser when a tool needs it.
 * @param ctx - provider context.
 * @param config - site mode settings.
 * @param userDataDir - Chrome's user data folder.
 * @returns the connection, what runs before each browser call, and what runs when an Agent ended.
 */
function sharedBrowser(ctx: Context, config: ChromeSiteConfig, userDataDir: string): {
  held: HeldRelay
  beforeCall: (agent: Agent, tool: string, signal: AbortSignal) => Promise<string | undefined>
  released: (agent: Agent) => void
} {
  const settings: BrowserChoiceOptions = {
    userDataDir,
    ...config.channel === undefined ? {} : { channel: config.channel },
    // Only a website browser that was asked for by name is worth failing for.
    site: () => config.site !== undefined ? siteWebSocketUrl(ctx, config) : siteWebSocketUrl(ctx, config).catch((error: unknown) => {
      ctx.logger.warn(`browser-use: the website browser cannot be used, so a separate one is: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }),
    unattended: unattendedHost(),
    fallback: {
      headless: config.headless,
      ...config.executablePath === undefined ? {} : { executablePath: config.executablePath },
      ...config.isolated === undefined ? {} : { isolated: config.isolated },
      ...config.userDataDir === undefined ? {} : { userDataDir: config.userDataDir },
      ...config.viewport === undefined ? {} : { viewport: config.viewport },
    },
  }
  const held = holdRelay(userDataDir, (refusal) => {
    const choice = new BrowserChoice(settings)
    const relay = new CdpRelay(() => choice.other(), undefined, {
      isolateContexts: false, own: () => choice.own(), closesTabs: () => choice.browser === 'started', onClose: () => choice.close(),
      saveFolder: own => choice.saveFolder(own),
    }, refusal)
    choices.set(relay, { choice, work: new Map() })
    return relay
  })
  const { relay } = held
  const chosen = choices.get(relay)
  /* v8 ignore next -- every relay held here was made above */
  if (chosen === undefined) throw new BrowserSessionError('the shared browser connection has no browser choice', 'BROWSER_UNAVAILABLE')
  const { choice, work } = chosen
  // A connection that outlived the last provider goes on with the settings of this one.
  choice.configure(settings)
  // Waited for when the whole Host ends: the browser started here then closes by itself and keeps its new sign-ins.
  ctx.effect(() => () => held.release(!ctx[Context.root].fiber.isLive), 'chrome.running-relay')

  /** Whether moving to another browser now would take work away from somebody else. */
  const othersAtWork = (caller: Agent): boolean => {
    const rested = Date.now() - WORK_REST_MS
    return relay.downloading > 0 || [...work].some(([agent, { began, at }]) =>
      agent !== caller && began === relay.connections && (agent.status === 'running' || at > rested))
  }
  const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, SETTLE_MS) })

  return {
    held,
    released(agent) {
      work.delete(agent)
      relay.retire(keyOf(agent))
    },
    async beforeCall(agent, tool, signal) {
      const key = keyOf(agent)
      if (relay.connected && !await relay.alive()) {
        relay.setAside()
        await settle()
      }
      let ready: string | undefined
      if (BEGINNING.has(tool) && relay.connected && !relay.inOwn) {
        // The person may have opened their Chrome meanwhile. Nothing waits for the answer.
        relay.askPerson().catch((error: unknown) => { ctx.logger.warn(`browser-use: the person's Chrome could not be asked: ${errorMessage(error)}`) })
        if (relay.questionState === 'allowed' && !othersAtWork(agent)) {
          // Its own pages keep an Agent where it is; it can close them when it wants to move.
          if (relay.openPages(key) === 0) {
            if (await relay.moveToOwn(() => !othersAtWork(agent) && relay.openPages(key) === 0)) await settle()
          } else ready = 'The person has allowed their own Chrome meanwhile. Your pages here stay as they are; to move there, close them all with close_page and then call new_page.'
        }
      }
      await relay.ready(undefined, signal)
      let mine = work.get(agent)
      const first = mine === undefined
      if (mine === undefined) {
        mine = { connection: relay.connections, at: 0, began: 0, adrift: undefined, toldReady: false }
        work.set(agent, mine)
      }
      mine.at = Date.now()
      const about = (): string => choice.describe({ own: relay.inOwn, question: relay.questionState })
      const moved = mine.connection !== relay.connections
      if (moved) {
        mine.connection = relay.connections
        mine.adrift = relay.takeLost(key)
      }
      const { adrift } = mine
      if (adrift !== undefined) {
        // Nothing may act before the Agent has seen where it is: an old page number could be a tab of the person now.
        if (BEGINNING.has(tool)) mine.adrift = undefined
        else if (tool !== 'downloads') {
          throw new BrowserSessionError(`Nothing was done. ${changed(about(), adrift)} Begin with new_page or list_pages.`, 'BROWSER_CLOSED')
        }
      }
      if (tool !== 'list_pages' && tool !== 'downloads') mine.began = relay.connections
      if (first) return about()
      if (moved) return changed(about(), adrift ?? [])
      if (ready !== undefined && !mine.toldReady) {
        mine.toldReady = true
        return ready
      }
      return tool === 'list_pages' ? choice.brief(relay.inOwn) : undefined
    },
  }
}

/** How long the MCP servers get to notice that the browser they used is gone. */
const SETTLE_MS = 150

/** What people say when something is to be done in their browser; narrow, since a wrong guess adds the tools to other work. */
const BROWSER_WORK = [
  /\b(?:in|on|with|using|use|open|start|launch) (?:(?:my|the|google|real|own|this)\s+){0,3}(?:chrome|browser)\b/iu,
  /\b(?:(?:log|sign) ?in (?:to|at|on)|(?:log|sign) into) (?:my |the )?[\w.-]*\s?(?:account|website|site|page|portal)\b/iu,
  /\b(?:(?:log|sign) ?in (?:to|at|on)|(?:log|sign) into) [\w-]+\.[a-z]{2,}/iu,
  /\b(?:go to|visit|open) (?:https?:\/\/|www\.)\S+/iu,
  /\bdownload\b.{0,80}\b(?:from|at|on) (?:(?:my|the) )?(?:https?:\/\/\S+|[\w-]+\.[a-z]{2,}\b|[\w.-]*\s?(?:account|website|portal)\b)/iu,
  /\b(?:the|my) (?:page|tab|website) (?:that is|that's|i have) open\b/iu,
]

/**
 * Whether a request plainly asks for work in the browser.
 * @param text - what the person wrote.
 * @returns true when the Chrome tools will be needed.
 */
export function asksForBrowser(text: string): boolean {
  return BROWSER_WORK.some(pattern => pattern.test(text))
}

/** Offer the Chrome tools from the first step to a request that plainly is for the browser; loading them is a step of its own. */
function preloadForBrowserWork(ctx: Context, config: ChromeSiteConfig): void {
  if (config.onDemand === false) return
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    const { groups } = ctx.tools
    if (message.source.kind !== 'user' || !groups.has(CHROME_GROUP.name) || groups.isLoaded(agent, CHROME_GROUP.name)) return
    if (asksForBrowser(extractTextContent(message.content, { separator: ' ' }))) ctx.tools.loadGroups(agent, [CHROME_GROUP.name])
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
  // Only the one that was asked for by name: a task that has nothing to do with a bank must not land in its browser.
  if (config.site === undefined) return undefined
  const directory = ctx.get('mcpDirectory')
  if (directory === undefined) {
    throw new Error(`browser-use: website session "${config.site}" was selected, but the MCP directory service is not mounted`)
  }
  return connectSiteWebSocket(directory, config.site)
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
