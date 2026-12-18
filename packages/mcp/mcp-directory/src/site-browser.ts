/**
 * One browser per website session, shared by the person and the agents. The browser runs on the session's profile
 * with a local DevTools port, so the sign-in window the person sees and the browser an agent drives are the same
 * browser: the profile is never locked against either of them. Agents reach it through a stable local address that
 * this module serves; asking that address for the browser starts it when it is not running, so a browser the person
 * closed comes back on the agent's next action.
 * @module @hackdevcode/dsh-mcp-directory/site-browser
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { open, mkdir, readFile, readlink, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import type { SiteBrowser } from './sites.ts'
import { McpDirectoryError } from './errors.ts'

/** How a launched browser process ended. */
export interface BrowserExit {
  /** The exit code; null when the process could not start. */
  code: number | null
  /** Why the process could not start, when it could not. */
  error?: string | undefined
}

/** What a launched browser reports back: settles when the process ends. */
export interface LaunchedBrowser {
  /** Resolves when the process exits; never rejects. */
  exited: Promise<BrowserExit>
}

/** Starts a browser detached from Hack Dev Code, its stderr going to a log file; replaceable in tests. */
export type BrowserLauncher = (path: string, args: readonly string[], logFile: string) => LaunchedBrowser | void

/** Sends one DevTools command to the browser at a WebSocket address; replaceable in tests. */
export type DevToolsCall = (webSocketUrl: string, method: string, params?: Record<string, unknown>) => Promise<unknown>

/** A running site browser: where its DevTools listen. */
export interface RunningBrowser {
  /** The DevTools port on 127.0.0.1. */
  port: number
  /** The browser-level DevTools WebSocket address. */
  webSocketDebuggerUrl: string
  /** The browser's own product string, such as `Chrome/142.0.7444.60`. */
  product: string
}

/** Settings of the site browser manager. */
export interface SiteBrowsersOptions {
  /** Finds the installed browser; undefined when there is none. */
  browser: () => SiteBrowser | undefined
  /** The profile folder of a session. */
  profileOf: (id: string) => string
  /** The page a session's browser starts on; undefined for an id that is no session, which is never started. */
  urlOf: (id: string) => string | undefined
  /** Starts a browser; detached and silent by default. */
  launcher?: BrowserLauncher | undefined
  /** Sends a DevTools command; a WebSocket client by default. */
  devTools?: DevToolsCall | undefined
  /** Whether there is no screen to show a window on; on Linux, true without DISPLAY or WAYLAND_DISPLAY. */
  headless?: (() => boolean) | undefined
  /** How long a starting browser has to open its DevTools port. */
  startTimeoutMs?: number | undefined
}

/** File the browser writes into its profile with its DevTools port (first line) and browser path (second line). */
export const DEVTOOLS_PORT_FILE = 'DevToolsActivePort'

/** The browser's stderr, beside its profile folder; replaced each time the browser starts. */
export const BROWSER_LOG_FILE = 'browser.log'

/**
 * Arguments that start a session's browser on its own profile with DevTools on a free local port. The cookie-store
 * flags keep one key store for the profile whoever starts it, so cookies written while the person signs in stay
 * readable when an agent drives it (on macOS and Linux a different key store would make them unreadable).
 * @param profile - the session's profile folder.
 * @param url - the page to open; a blank page when unset.
 * @param headless - run without a window, for machines with no screen.
 * @returns the browser arguments.
 */
export function siteBrowserArgs(profile: string, url: string | undefined, headless = false): string[] {
  return [
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--use-mock-keychain',
    ...headless ? ['--headless=new'] : [],
    url ?? 'about:blank',
  ]
}

/**
 * Default launcher: the browser is its own process and outlives Hack Dev Code. Its stderr goes to a log file, so a
 * browser that cannot start explains why without the Host holding a pipe to it.
 * @param path - the browser executable.
 * @param args - its arguments.
 * @param logFile - where its stderr goes; replaced on each start.
 * @returns when the process ends.
 */
export const launchBrowser: BrowserLauncher = (path, args, logFile) => {
  let log: number | 'ignore' = 'ignore'
  try {
    log = openSync(logFile, 'w')
  } catch (error) {
    // No log file (a read-only folder): the browser still starts, only without its own explanation of a failure.
    void error
  }
  try {
    const child = spawn(path, [...args], { detached: true, stdio: ['ignore', 'ignore', log] })
    child.unref()
    return {
      exited: new Promise((resolve) => {
        // A browser that fails to start must not take the Host down with an unhandled error event.
        child.on('error', (error) => { resolve({ code: null, error: error.message }) })
        child.on('exit', (code) => { resolve({ code }) })
      }),
    }
  } finally {
    // The child holds its own copy of the descriptor.
    if (typeof log === 'number') closeSync(log)
  }
}

/**
 * The last lines a browser wrote to its log, for a failure report.
 * @param logFile - the log file.
 * @returns up to three non-empty lines joined, or an empty string.
 */
async function logTail(logFile: string): Promise<string> {
  const text = await readFile(logFile, 'utf8').catch(() => '')
  return text.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '').slice(-3).join(' ').slice(-600)
}

/**
 * Send one DevTools command over the browser's WebSocket and wait for its answer.
 * @param webSocketUrl - the browser-level DevTools address.
 * @param method - the DevTools method, such as `Target.createTarget`.
 * @param params - its parameters.
 * @returns the command's result.
 */
export const callDevTools: DevToolsCall = (webSocketUrl, method, params = {}) => new Promise((resolve, reject) => {
  const socket = new WebSocket(webSocketUrl)
  const timer = setTimeout(() => {
    socket.close()
    reject(new McpDirectoryError(`the browser did not answer ${method} within 10 s`, 'MCP_DIRECTORY_TIMEOUT'))
  }, 10_000)
  socket.addEventListener('open', () => { socket.send(JSON.stringify({ id: 1, method, params })) })
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message?: string } }
    if (message.id !== 1) return
    clearTimeout(timer)
    socket.close()
    if (message.error === undefined) resolve(message.result)
    else {
      reject(new McpDirectoryError(
        `the browser refused ${method}: ${message.error.message ?? 'unknown error'}`,
        'MCP_DIRECTORY_BROWSER_FAILED',
      ))
    }
  })
  socket.addEventListener('error', () => {
    clearTimeout(timer)
    reject(new McpDirectoryError('could not reach the browser\'s DevTools', 'MCP_DIRECTORY_BROWSER_FAILED'))
  })
  socket.addEventListener('close', () => {
    clearTimeout(timer)
    reject(new McpDirectoryError(`the browser closed the connection before answering ${method}`, 'MCP_DIRECTORY_BROWSER_FAILED'))
  })
})

/**
 * Whether a browser that is not driveable holds the profile: one started without a DevTools port, such as a sign-in
 * window from an earlier version or one the person opened by hand.
 * @param profile - the profile folder.
 * @param platform - `process.platform`.
 * @returns true when a live browser holds the profile's lock.
 */
export async function profileLocked(profile: string, platform: string = process.platform): Promise<boolean> {
  if (platform === 'win32') {
    // Chrome keeps `lockfile` open without sharing while it runs; a stale one left by a crash opens normally.
    let handle
    try {
      handle = await open(join(profile, 'lockfile'), 'r+')
      return false
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
    } finally {
      await handle?.close()
    }
  }
  let target: string
  try {
    target = await readlink(join(profile, 'SingletonLock'))
  } catch (error) {
    // No lock: no browser holds the profile.
    void error
    return false
  }
  // The lock names `<host>-<pid>`; a lock from another host or a dead process is stale and the browser replaces it.
  const match = /^(.*)-(\d+)$/u.exec(target)
  if (match === null || match[1] !== hostname()) return false
  try {
    process.kill(Number(match[2]), 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The message for a profile a browser holds without DevTools. */
const LOCKED = 'a browser window on this session\'s profile is open but cannot be driven (a sign-in window from before this update, '
  + 'or one opened by hand). Ask the person to close every window of that browser profile, then try again'

/**
 * Browsers of the website sessions, and the local address agents reach them through.
 */
export class SiteBrowsers {
  readonly #options: SiteBrowsersOptions
  readonly #token = randomBytes(16).toString('hex')
  readonly #starting = new Map<string, Promise<RunningBrowser>>()
  readonly #problems = new Map<string, string>()
  #server: Promise<{ server: Server; origin: string }> | undefined
  #disposed = false

  constructor(options: SiteBrowsersOptions) {
    this.#options = options
  }

  /** Whether windows cannot be shown here. */
  #headless(): boolean {
    if (this.#options.headless !== undefined) return this.#options.headless()
    return process.platform === 'linux' && (process.env['DISPLAY'] ?? '') === '' && (process.env['WAYLAND_DISPLAY'] ?? '') === ''
  }

  /**
   * The browser of a session when it is running with DevTools.
   * @param id - the session id.
   * @returns where its DevTools listen, or undefined when it is not running.
   */
  async running(id: string): Promise<RunningBrowser | undefined> {
    let port: number
    try {
      port = Number.parseInt((await readFile(join(this.#options.profileOf(id), DEVTOOLS_PORT_FILE), 'utf8')).split('\n')[0] ?? '', 10)
    } catch (error) {
      // The browser has not written its port: it is not running with DevTools.
      void error
      return undefined
    }
    if (!Number.isInteger(port) || port <= 0) return undefined
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/json/version`, { signal: AbortSignal.timeout(3_000) })
      if (!response.ok) return undefined
      const version = await response.json() as { webSocketDebuggerUrl?: unknown; Browser?: unknown }
      if (typeof version.webSocketDebuggerUrl !== 'string') return undefined
      return { port, webSocketDebuggerUrl: version.webSocketDebuggerUrl, product: typeof version.Browser === 'string' ? version.Browser : '' }
    } catch (error) {
      // A port file left by a browser that crashed or quit: nothing answers there.
      void error
      return undefined
    }
  }

  /**
   * Make sure a session's browser runs, starting it when it does not.
   * @param id - the session id.
   * @param url - the page a newly started browser opens.
   * @returns the running browser.
   */
  ensure(id: string, url?: string): Promise<RunningBrowser> {
    const pending = this.#starting.get(id)
    if (pending !== undefined) return pending
    const started = this.#start(id, url).then((running) => {
      this.#problems.delete(id)
      return running
    }, (error: unknown) => {
      this.#problems.set(id, error instanceof Error ? error.message : String(error))
      throw error
    }).finally(() => { this.#starting.delete(id) })
    this.#starting.set(id, started)
    return started
  }

  async #start(id: string, url: string | undefined): Promise<RunningBrowser> {
    const current = await this.running(id)
    if (current !== undefined) return current
    const profile = this.#options.profileOf(id)
    if (await profileLocked(profile)) throw new McpDirectoryError(LOCKED, 'MCP_DIRECTORY_CONFLICT')
    const browser = this.#options.browser()
    if (browser === undefined) {
      throw new McpDirectoryError(
        'no Chrome, Edge or Chromium browser was found on this machine; install one to use website sessions',
        'MCP_DIRECTORY_UNAVAILABLE',
      )
    }
    await mkdir(profile, { recursive: true })
    // A port file from a browser that crashed would point at a dead port until the new browser replaces it.
    await rm(join(profile, DEVTOOLS_PORT_FILE), { force: true })
    const logFile = join(dirname(profile), BROWSER_LOG_FILE)
    const launched = (this.#options.launcher ?? launchBrowser)(browser.path, siteBrowserArgs(profile, url, this.#headless()), logFile)
    let exit: BrowserExit | undefined
    void launched?.exited.then((result) => { exit = result })
    const deadline = Date.now() + (this.#options.startTimeoutMs ?? 30_000)
    while (Date.now() < deadline && !this.#disposed) {
      const running = await this.running(id)
      if (running !== undefined) return running
      // A browser that handed its window to another instance, or failed, exits at once without a port file.
      if (exit !== undefined) break
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    if (this.#disposed) {
      throw new McpDirectoryError('website sessions stopped while the browser was starting', 'MCP_DIRECTORY_CANCELLED')
    }
    const late = await this.running(id)
    if (late !== undefined) return late
    if (await profileLocked(profile)) throw new McpDirectoryError(LOCKED, 'MCP_DIRECTORY_CONFLICT')
    const detail = exit?.error ?? await logTail(logFile)
    const said = detail === '' ? '' : `: ${detail}`
    if (exit === undefined) {
      const timeoutSeconds = String(Math.round((this.#options.startTimeoutMs ?? 30_000) / 1_000))
      throw new McpDirectoryError(
        `${browser.path} did not open its DevTools port within ${timeoutSeconds} s${said}`,
        'MCP_DIRECTORY_TIMEOUT',
      )
    }
    throw new McpDirectoryError(
      `${browser.path} exited (code ${String(exit.code)}) before opening its DevTools port${said}`,
      'MCP_DIRECTORY_BROWSER_FAILED',
    )
  }

  /**
   * Show a session's page to the person: a new window in its running browser, or the browser started on that page.
   * @param id - the session id.
   * @param url - the page to show.
   */
  async open(id: string, url: string): Promise<void> {
    if (this.#headless()) {
      throw new McpDirectoryError(
        'there is no screen to show the sign-in window on (no DISPLAY or WAYLAND_DISPLAY); sign in from a desktop session',
        'MCP_DIRECTORY_UNAVAILABLE',
      )
    }
    const current = await this.running(id)
    if (current === undefined) {
      // The browser starts on the page; how that went shows in the session's status.
      void this.ensure(id, url).catch(() => undefined)
      return
    }
    const devTools = this.#options.devTools ?? callDevTools
    const created = await devTools(current.webSocketDebuggerUrl, 'Target.createTarget', { url, newWindow: true }) as { targetId?: string }
    if (typeof created.targetId === 'string') {
      await devTools(current.webSocketDebuggerUrl, 'Target.activateTarget', { targetId: created.targetId }).catch(() => undefined)
    }
  }

  /**
   * Close a session's browser when it runs; nothing happens when it does not.
   * @param id - the session id.
   */
  async close(id: string): Promise<void> {
    const current = await this.running(id)
    if (current === undefined) return
    await (this.#options.devTools ?? callDevTools)(current.webSocketDebuggerUrl, 'Browser.close').catch((error: unknown) => {
      // The browser closes its socket while it shuts down, which can cut the answer off.
      void error
    })
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && await this.running(id) !== undefined) await new Promise(resolve => setTimeout(resolve, 150))
  }

  /**
   * Why a session's browser last failed to start; undefined once it started.
   * @param id - the session id.
   * @returns the reason, or undefined.
   */
  problem(id: string): string | undefined {
    return this.#problems.get(id)
  }

  /**
   * Forget a removed session's last failure.
   * @param id - the session id.
   */
  forget(id: string): void {
    this.#problems.delete(id)
  }

  /**
   * The local DevTools address agents connect to for a session. Asking it for the browser's version starts the
   * browser when it is not running and answers with that browser's own WebSocket address.
   * @param id - the session id.
   * @returns an http address on 127.0.0.1 that stays the same while this Host runs.
   */
  async endpoint(id: string): Promise<string> {
    if (this.#disposed) throw new McpDirectoryError('website sessions have stopped', 'MCP_DIRECTORY_UNAVAILABLE')
    this.#server ??= this.#listen()
    const { origin } = await this.#server
    return `${origin}/${this.#token}/${id}`
  }

  #listen(): Promise<{ server: Server; origin: string }> {
    const server = createServer((req, res) => { void this.#handle(req, res) })
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        server.unref()
        const address = server.address()
        if (address === null || typeof address === 'string') {
          reject(new McpDirectoryError('the website session address did not get a port', 'MCP_DIRECTORY_BROWSER_FAILED'))
          return
        }
        resolve({ server, origin: `http://127.0.0.1:${String(address.port)}` })
      })
    })
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, body: string, type = 'text/plain; charset=utf-8'): void => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
      res.end(body)
    }
    // Only this machine's loopback name is answered, so a web page cannot reach it under a rebound host name.
    const host = req.headers.host ?? ''
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const match = /^\/([0-9a-f]{32})\/([a-z][a-z0-9-]{0,31})\/json\/version\/?$/u.exec(path)
    if (req.method !== 'GET' || !/^127\.0\.0\.1:\d+$/u.test(host) || match === null || match[1] !== this.#token) {
      reply(404, 'not found')
      return
    }
    const id = match[2] ?? ''
    const url = this.#options.urlOf(id)
    if (url === undefined) {
      reply(404, `no website session has the id "${id}"`)
      return
    }
    try {
      const running = await this.ensure(id, url)
      const version = { 'Browser': running.product, 'Protocol-Version': '1.3', 'webSocketDebuggerUrl': running.webSocketDebuggerUrl }
      reply(200, JSON.stringify(version), 'application/json')
    } catch (error) {
      reply(503, error instanceof Error ? error.message : String(error))
    }
  }

  /** Stop answering the local address and stop waiting for starting browsers; running browsers stay open for the person. */
  async dispose(): Promise<void> {
    this.#disposed = true
    const pending = this.#server
    this.#server = undefined
    await Promise.allSettled(this.#starting.values())
    if (pending === undefined) return
    const { server } = await pending.catch(() => ({ server: undefined }))
    if (server === undefined) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
}
