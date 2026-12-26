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
import { closeSync, existsSync, openSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { assertSafeChromeProfileDirectory, directoryLocked, discoverChromeProfiles } from './chrome-profiles.ts'
import type { ChromeProfilesListing } from './chrome-profiles.ts'
import type { SiteBrowser, SiteProfileBinding } from './sites.ts'
import { McpDirectoryError } from './errors.ts'
import { SiteError } from './site-errors.ts'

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
  /** Browser profile binding of a session; absent means the dedicated isolated profile. */
  profileBindingOf?: ((id: string) => SiteProfileBinding | undefined) | undefined
  /** Lists Chrome profiles and their user-data directory; Local State discovery when unset. */
  chromeProfiles?: ((refresh?: boolean) => Promise<ChromeProfilesListing>) | undefined
  /** Probes whether a profile or user-data directory is locked; `profileLocked` when unset. */
  locked?: ((directory: string) => Promise<boolean>) | undefined
  /** Starts a browser; detached and silent by default. */
  launcher?: BrowserLauncher | undefined
  /** Sends a DevTools command; a WebSocket client by default. */
  devTools?: DevToolsCall | undefined
  /** Whether there is no screen to show a window on; on Linux, true without DISPLAY or WAYLAND_DISPLAY. */
  headless?: (() => boolean) | undefined
  /** How long a starting browser has to open its DevTools port. */
  startTimeoutMs?: number | undefined
  /**
   * Whether the browser lets other programs drive the person's own profile folder. Chrome refuses it since version 136,
   * whoever asks, so the default is no and nothing is started that could only fail.
   */
  ownProfileDriveable?: (() => boolean) | undefined
  /** Called when a session's browser failed to start, and when it works again. */
  onProblemChanged?: ((id: string) => void) | undefined
}

/** File the browser writes into its profile with its DevTools port (first line) and browser path (second line). */
export const DEVTOOLS_PORT_FILE = 'DevToolsActivePort'

/** The browser's stderr, beside its profile folder; replaced each time the browser starts. */
export const BROWSER_LOG_FILE = 'browser.log'

/**
 * A clean exit can be Chrome restarting itself on Windows, for example to drop the Host process's elevated token.
 * Keep waiting briefly for the new browser process to publish its DevTools port instead of reporting a failed start.
 */
const CLEAN_EXIT_GRACE_MS = 2_000

/** Page cache of one site's own browser profile: 50 MB; Chrome's own limit grows with the free disk space. */
const SITE_CACHE_BYTES = 50 * 1024 * 1024

/**
 * Arguments that start a session's browser on its own profile with DevTools on a free local port. The cookie-store
 * flags keep one key store for the profile whoever starts it, so cookies written while the person signs in stay
 * readable when an agent drives it (on macOS and Linux a different key store would make them unreadable). Every site
 * has a profile of its own, so each keeps a small page cache and downloads no on-device models. The last session is
 * restored: many banks, schools and offices keep a sign-in only until the browser closes, and such cookies come back
 * only together with their tabs.
 * @param profile - the session's profile folder.
 * @param url - the page to open; none when unset, for a profile whose tabs come back.
 * @param headless - run without a window, for machines with no screen.
 * @returns the browser arguments.
 */
export function siteBrowserArgs(profile: string, url: string | undefined, headless = false): string[] {
  return [
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--use-mock-keychain',
    `--disk-cache-size=${SITE_CACHE_BYTES}`, '--disable-features=OptimizationGuideModelDownloading',
    '--restore-last-session', '--hide-crash-restore-bubble',
    ...headless ? ['--headless=new'] : [],
    ...url === undefined ? [] : [url],
  ]
}

/**
 * Arguments that start the installed Chromium-family browser on the person's real Chrome profile. No cookie-store
 * override is passed: the real profile keeps its own key store, so cookies written while the person signs in stay
 * readable. Cookies are never copied, and the browser writes the selected profile through `--profile-directory`.
 * @param userDataDir - the real Chrome user-data directory resolved from platform discovery.
 * @param directory - the safe Chrome profile directory key, such as `Default` or `Profile 1`.
 * @param url - the page to open; a blank page when unset.
 * @param headless - run without a window, for machines with no screen.
 * @returns the browser arguments.
 */
export function chromeSiteBrowserArgs(userDataDir: string, directory: string, url: string | undefined, headless = false): string[] {
  const key = assertSafeChromeProfileDirectory(directory)
  return [
    `--user-data-dir=${userDataDir}`,
    `--profile-directory=${key}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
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
  return directoryLocked(profile, platform)
}

/** The message for a profile a browser holds without DevTools. */
const LOCKED = 'a browser window on this session\'s profile is open but cannot be driven (a sign-in window from before this update, '
  + 'or one opened by hand). Ask the person to close every window of that browser profile, then try again'

/** The message for a session bound to the person's own Chrome profile, which Chrome does not let anybody drive. */
function ownProfileMessage(name: string): string {
  return `Chrome does not let other programs drive your own profile ("${name}"). Change this website to its own profile and sign in there once; `
    + 'for websites you are signed in to in your normal Chrome, an agent can use its Chrome tools instead.'
}

/** Tabs a browser may bring back from its last session; older ones are closed, their cookies stay. */
const RESTORED_TABS = 3

/** The message when Chrome already holds the selected profile without an attachable DevTools port. */
function chromeLockedMessage(name: string): string {
  return `Chrome is open on profile "${name}" without remote debugging enabled. `
    + 'Close every Chrome window on that profile and try again, or give the website a profile of its own.'
}

type SessionTarget =
  | { kind: 'dedicated'; portDir: string; profileDir: string }
  | {
    kind: 'chrome'
    portDir: string
    userDataDir: string
    directory: string
    profileName: string
    /** Identity of this Chrome profile: its user-data directory plus its profile directory key. */
    instanceKey: string
  }

/**
 * Browsers of the website sessions, and the local address agents reach them through. Chrome-bound instances are keyed
 * by user-data directory and profile directory: a shared DevTools endpoint is claimed by one profile so another profile
 * never attaches to or closes it, and an instance this Host launched closes only after its last session lets go.
 */
export class SiteBrowsers {
  readonly #options: SiteBrowsersOptions
  readonly #token = randomBytes(16).toString('hex')
  readonly #starting = new Map<string, Promise<RunningBrowser>>()
  readonly #problems = new Map<string, string>()
  readonly #targets = new Map<string, { signature: string; promise: Promise<SessionTarget> }>()
  /**
   * Chrome instances this Host launched, keyed by user-data directory and profile directory, with every session that
   * uses them. Attached user Chrome is never in here, so it is never closed.
   */
  readonly #ownedChrome = new Map<string, { webSocketDebuggerUrl: string; owners: Set<string> }>()
  /**
   * The Chrome profile key that claimed a DevTools endpoint. Chrome writes one DevToolsActivePort per user-data
   * directory, not per profile, so two profiles sharing a user-data directory see the same endpoint; the first
   * profile that launches or attaches to it claims it, and another profile never attaches to or closes it.
   */
  readonly #claimed = new Map<string, string>()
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

  #bindingOf(id: string): SiteProfileBinding {
    const binding = this.#options.profileBindingOf?.(id)
    return binding?.kind === 'chrome' ? binding : { kind: 'dedicated' }
  }

  async #resolveChromeTarget(binding: Extract<SiteProfileBinding, { kind: 'chrome' }>): Promise<SessionTarget> {
    const directory = assertSafeChromeProfileDirectory(binding.directory)
    const listing = await (this.#options.chromeProfiles?.(false) ?? discoverChromeProfiles())
    if (listing.browser === 'none' || listing.userDataDir === '') {
      const detail = listing.note === ''
        ? 'Google Chrome was not found on this machine. Install Chrome or choose the dedicated isolated profile.'
        : listing.note
      throw new SiteError(`no Chrome profile can be used: ${detail}`, 'SITE_BROWSER_UNAVAILABLE')
    }
    const profile = listing.profiles.find(candidate => candidate.directory === directory)
    if (profile === undefined) {
      const detail = listing.note === '' ? '' : ` ${listing.note}`
      throw new SiteError(
        `Chrome profile "${binding.name}" (${directory}) was not found. Refresh the Chrome profiles and choose one, `
        + `or choose the dedicated isolated profile.${detail}`,
        'SITE_PROFILE_NOT_FOUND',
      )
    }
    return {
      kind: 'chrome',
      portDir: listing.userDataDir,
      userDataDir: listing.userDataDir,
      directory,
      profileName: profile.name,
      instanceKey: `chrome:${listing.userDataDir}\u0000${directory}`,
    }
  }

  #targetOf(id: string): Promise<SessionTarget> {
    const binding = this.#bindingOf(id)
    const profile = this.#options.profileOf(id)
    if (binding.kind === 'dedicated') {
      return Promise.resolve({ kind: 'dedicated', portDir: profile, profileDir: profile })
    }
    const signature = `chrome:${binding.directory}`
    const cached = this.#targets.get(id)
    if (cached !== undefined && cached.signature === signature) return cached.promise
    const promise = this.#resolveChromeTarget(binding).catch((error: unknown) => {
      if (this.#targets.get(id)?.promise === promise) this.#targets.delete(id)
      throw error
    })
    this.#targets.set(id, { signature, promise })
    return promise
  }

  #locked(directory: string): Promise<boolean> {
    return (this.#options.locked ?? profileLocked)(directory)
  }

  /**
   * Claim a Chrome DevTools endpoint for one profile. A browser instance serves one claimed profile at a time.
   * @param instanceKey - the profile key (user-data directory and profile directory).
   * @param webSocketDebuggerUrl - the running browser's DevTools endpoint.
   * @returns true when this profile owns or already claimed the endpoint; false when another profile did.
   */
  #claim(instanceKey: string, webSocketDebuggerUrl: string): boolean {
    const claimedBy = this.#claimed.get(webSocketDebuggerUrl)
    if (claimedBy === undefined) {
      this.#claimed.set(webSocketDebuggerUrl, instanceKey)
      return true
    }
    return claimedBy === instanceKey
  }

  /** Record that a session uses a Host-launched Chrome instance, so closing another session keeps it alive. */
  #noteUse(id: string, target: SessionTarget, running: RunningBrowser): void {
    if (target.kind !== 'chrome') return
    const owned = this.#ownedChrome.get(target.instanceKey)
    if (owned !== undefined && owned.webSocketDebuggerUrl === running.webSocketDebuggerUrl) owned.owners.add(id)
  }

  /** Record that this Host launched one Chrome instance for a session. */
  #ownInstance(target: Extract<SessionTarget, { kind: 'chrome' }>, running: RunningBrowser, id: string): void {
    const existing = this.#ownedChrome.get(target.instanceKey)
    const owners = existing !== undefined && existing.webSocketDebuggerUrl === running.webSocketDebuggerUrl
      ? existing.owners
      : new Set<string>()
    owners.add(id)
    this.#ownedChrome.set(target.instanceKey, { webSocketDebuggerUrl: running.webSocketDebuggerUrl, owners })
    this.#claimed.set(running.webSocketDebuggerUrl, target.instanceKey)
  }

  /** Drop one session from every Host-launched instance's users, forgetting instances left without any. */
  #releaseOwner(id: string): void {
    for (const [key, owned] of this.#ownedChrome) {
      owned.owners.delete(id)
      if (owned.owners.size > 0) continue
      this.#ownedChrome.delete(key)
      if (this.#claimed.get(owned.webSocketDebuggerUrl) === key) this.#claimed.delete(owned.webSocketDebuggerUrl)
    }
  }

  async #runningAt(target: SessionTarget): Promise<RunningBrowser | undefined> {
    let port: number
    try {
      port = Number.parseInt((await readFile(join(target.portDir, DEVTOOLS_PORT_FILE), 'utf8')).split('\n')[0] ?? '', 10)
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
      const running: RunningBrowser = {
        port, webSocketDebuggerUrl: version.webSocketDebuggerUrl, product: typeof version.Browser === 'string' ? version.Browser : '',
      }
      if (target.kind === 'chrome') {
        const claimedBy = this.#claimed.get(running.webSocketDebuggerUrl)
        if (claimedBy !== undefined && claimedBy !== target.instanceKey) return undefined
      }
      return running
    } catch (error) {
      // A port file left by a browser that crashed or quit: nothing answers there.
      void error
      return undefined
    }
  }

  /**
   * The browser of a session when it is running with DevTools.
   * @param id - the session id.
   * @returns where its DevTools listen, or undefined when it is not running.
   */
  async running(id: string): Promise<RunningBrowser | undefined> {
    let target: SessionTarget
    try {
      target = await this.#targetOf(id)
    } catch (error) {
      // A missing profile or unsafe binding has no running browser; ensure() reports the actionable reason.
      void error
      return undefined
    }
    return this.#runningAt(target)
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
      if (this.#problems.delete(id)) this.#options.onProblemChanged?.(id)
      return running
    }, (error: unknown) => {
      const problem = error instanceof Error ? error.message : String(error)
      const news = this.#problems.get(id) !== problem
      this.#problems.set(id, problem)
      if (news) this.#options.onProblemChanged?.(id)
      throw error
    }).finally(() => { this.#starting.delete(id) })
    this.#starting.set(id, started)
    return started
  }

  async #start(id: string, url: string | undefined): Promise<RunningBrowser> {
    const binding = this.#bindingOf(id)
    if (binding.kind === 'chrome') {
      const target = await this.#targetOf(id)
      if (target.kind !== 'chrome') throw new SiteError('the browser profile binding changed while starting', 'SITE_PROFILE_BINDING_INVALID')
      const current = await this.#runningAt(target)
      if (current !== undefined) {
        if (!this.#claim(target.instanceKey, current.webSocketDebuggerUrl)) throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
        this.#noteUse(id, target, current)
        return current
      }
      return this.#startChrome(id, url)
    }
    const current = await this.running(id)
    if (current !== undefined) return current
    return this.#startDedicated(id, url)
  }

  async #startDedicated(id: string, url: string | undefined): Promise<RunningBrowser> {
    const profile = this.#options.profileOf(id)
    if (await this.#locked(profile)) throw new SiteError(LOCKED, 'SITE_BROWSER_LOCKED')
    const browser = this.#options.browser()
    if (browser === undefined) {
      throw new SiteError(
        'no Chrome, Edge or Chromium browser was found on this machine; install one to use website sessions',
        'SITE_BROWSER_UNAVAILABLE',
      )
    }
    await mkdir(profile, { recursive: true })
    // Used before, its tabs come back; the start page would be one more on every start.
    const used = existsSync(join(profile, 'Default', 'Preferences'))
    // A port file from a browser that crashed would point at a dead port until the new browser replaces it.
    await rm(join(profile, DEVTOOLS_PORT_FILE), { force: true })
    const logFile = join(dirname(profile), BROWSER_LOG_FILE)
    const args = siteBrowserArgs(profile, used ? undefined : url, this.#headless())
    const launched = (this.#options.launcher ?? launchBrowser)(browser.path, args, logFile)
    let exit: BrowserExit | undefined
    let exitDeadline: number | undefined
    void launched?.exited.then((result) => {
      exit = result
      if (result.error === undefined && result.code === 0) exitDeadline = Date.now() + CLEAN_EXIT_GRACE_MS
    })
    const deadline = Date.now() + (this.#options.startTimeoutMs ?? 30_000)
    while (Date.now() < deadline && !this.#disposed) {
      const running = await this.running(id)
      if (running !== undefined) {
        if (used) await this.#tidyTabs(running)
        return running
      }
      // A browser that handed its window to another instance, or failed, exits at once without a port file.
      if (exit !== undefined && (exit.error !== undefined || exit.code !== 0)) break
      if (exitDeadline !== undefined && Date.now() >= exitDeadline) break
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    if (this.#disposed) throw new SiteError('website sessions stopped while the browser was starting', 'SITE_BROWSER_START_FAILED')
    const late = await this.running(id)
    if (late !== undefined) return late
    if (await this.#locked(profile)) throw new SiteError(LOCKED, 'SITE_BROWSER_LOCKED')
    const detail = exit?.error ?? await logTail(logFile)
    const said = detail === '' ? '' : `: ${detail}`
    throw new SiteError(exit === undefined
      ? `${browser.path} did not open its DevTools port within ${String(Math.round((this.#options.startTimeoutMs ?? 30_000) / 1_000))} s${said}`
      : `${browser.path} exited (code ${String(exit.code)}) before opening its DevTools port${said}`, 'SITE_BROWSER_START_FAILED')
  }

  async #startChrome(id: string, url: string | undefined): Promise<RunningBrowser> {
    const target = await this.#targetOf(id)
    if (target.kind !== 'chrome') throw new SiteError('the browser profile binding changed while starting', 'SITE_PROFILE_BINDING_INVALID')
    const current = await this.#runningAt(target)
    if (current !== undefined) {
      if (!this.#claim(target.instanceKey, current.webSocketDebuggerUrl)) throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
      this.#noteUse(id, target, current)
      return current
    }
    if (this.#options.ownProfileDriveable?.() !== true) throw new SiteError(ownProfileMessage(target.profileName), 'SITE_PROFILE_NOT_DRIVEABLE')
    const browser = this.#options.browser()
    if (browser === undefined) {
      throw new SiteError(
        'no Chrome, Edge or Chromium browser was found on this machine; install one to use website sessions',
        'SITE_BROWSER_UNAVAILABLE',
      )
    }
    if (await this.#locked(target.userDataDir)) {
      const attached = await this.#runningAt(target)
      if (attached !== undefined) {
        if (!this.#claim(target.instanceKey, attached.webSocketDebuggerUrl)) throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
        this.#noteUse(id, target, attached)
        return attached
      }
      throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
    }
    const sessionDir = dirname(this.#options.profileOf(id))
    await mkdir(sessionDir, { recursive: true })
    const logFile = join(sessionDir, BROWSER_LOG_FILE)
    this.#releaseOwner(id)
    // Never delete or rewrite the user's DevToolsActivePort: Chrome replaces its own stale file when it starts.
    const args = chromeSiteBrowserArgs(target.userDataDir, target.directory, url, this.#headless())
    const launched = (this.#options.launcher ?? launchBrowser)(browser.path, args, logFile)
    let exit: BrowserExit | undefined
    let exitDeadline: number | undefined
    void launched?.exited.then((result) => {
      exit = result
      if (result.error === undefined && result.code === 0) exitDeadline = Date.now() + CLEAN_EXIT_GRACE_MS
    })
    const deadline = Date.now() + (this.#options.startTimeoutMs ?? 30_000)
    while (Date.now() < deadline && !this.#disposed) {
      const running = await this.#runningAt(target)
      if (running !== undefined) {
        if (!this.#claim(target.instanceKey, running.webSocketDebuggerUrl)) throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
        if (exit === undefined || exit.code === 0) this.#ownInstance(target, running, id)
        else this.#noteUse(id, target, running)
        return running
      }
      // A browser that handed its window to another instance, or failed, exits at once without a port file.
      if (exit !== undefined && (exit.error !== undefined || exit.code !== 0)) break
      if (exitDeadline !== undefined && Date.now() >= exitDeadline) break
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    if (this.#disposed) throw new SiteError('website sessions stopped while the browser was starting', 'SITE_BROWSER_START_FAILED')
    const late = await this.#runningAt(target)
    if (late !== undefined) {
      if (!this.#claim(target.instanceKey, late.webSocketDebuggerUrl)) throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
      if (exit === undefined || exit.code === 0) this.#ownInstance(target, late, id)
      else this.#noteUse(id, target, late)
      return late
    }
    if (await this.#locked(target.userDataDir)) throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
    const detail = exit?.error ?? await logTail(logFile)
    const said = detail === '' ? '' : `: ${detail}`
    const timeoutSeconds = String(Math.round((this.#options.startTimeoutMs ?? 30_000) / 1_000))
    throw new SiteError(exit === undefined
      ? `${browser.path} did not open its DevTools port within ${timeoutSeconds} s on Chrome profile "${target.profileName}"${said}`
      : `${browser.path} exited (code ${String(exit.code)}) before opening its DevTools port `
        + `on Chrome profile "${target.profileName}"${said}`, 'SITE_BROWSER_START_FAILED')
  }

  async #createTarget(running: RunningBrowser, url: string): Promise<void> {
    const devTools = this.#options.devTools ?? callDevTools
    const created = await devTools(running.webSocketDebuggerUrl, 'Target.createTarget', { url, newWindow: true }) as { targetId?: string }
    if (typeof created.targetId === 'string') {
      await devTools(running.webSocketDebuggerUrl, 'Target.activateTarget', { targetId: created.targetId }).catch(() => undefined)
    }
  }

  /** Close tabs that came back twice, and all but the latest few, so that they do not pile up from start to start. */
  async #tidyTabs(running: RunningBrowser): Promise<void> {
    const devTools = this.#options.devTools ?? callDevTools
    try {
      const { targetInfos = [] } = await devTools(running.webSocketDebuggerUrl, 'Target.getTargets') as {
        targetInfos?: { targetId: string; type: string; url: string }[]
      }
      const seen = new Set<string>()
      // Chrome lists the tab used last first.
      for (const { targetId, url } of targetInfos.filter(({ type }) => type === 'page')) {
        if (!seen.has(url) && seen.size < RESTORED_TABS) seen.add(url)
        else await devTools(running.webSocketDebuggerUrl, 'Target.closeTarget', { targetId })
      }
    } catch (error) {
      // Only a few tabs too many: the browser works.
      void error
    }
  }

  /**
   * Show a session's page to the person: a new window in its running browser, or the browser started on that page.
   * @param id - the session id.
   * @param url - the page to show.
   * @throws when no window can be shown, with the reason.
   */
  async open(id: string, url: string): Promise<void> {
    if (this.#headless()) {
      throw new SiteError(
        'there is no screen to show the sign-in window on (no DISPLAY or WAYLAND_DISPLAY); sign in from a desktop session',
        'SITE_BROWSER_UNAVAILABLE',
      )
    }
    if (this.#bindingOf(id).kind === 'chrome') {
      const target = await this.#targetOf(id)
      if (target.kind !== 'chrome') throw new SiteError('the browser profile binding changed', 'SITE_PROFILE_BINDING_INVALID')
      const current = await this.#runningAt(target)
      if (current !== undefined) {
        if (!this.#claim(target.instanceKey, current.webSocketDebuggerUrl)) throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
        this.#noteUse(id, target, current)
        await this.#createTarget(current, url)
        return
      }
      // Closing Chrome would not help, so that is not what the person is told to do.
      if (this.#options.ownProfileDriveable?.() !== true) throw new SiteError(ownProfileMessage(target.profileName), 'SITE_PROFILE_NOT_DRIVEABLE')
      if (await this.#locked(target.userDataDir)) {
        const attached = await this.#runningAt(target)
        if (attached !== undefined) {
          if (!this.#claim(target.instanceKey, attached.webSocketDebuggerUrl)) throw new SiteError(chromeLockedMessage(target.profileName), 'SITE_BROWSER_LOCKED')
          this.#noteUse(id, target, attached)
          await this.#createTarget(attached, url)
          return
        }
        const message = chromeLockedMessage(target.profileName)
        this.#problems.set(id, message)
        throw new SiteError(message, 'SITE_BROWSER_LOCKED')
      }
      await this.ensure(id, url)
      return
    }
    const current = await this.running(id)
    if (current === undefined) {
      const used = existsSync(join(this.#options.profileOf(id), 'Default', 'Preferences'))
      const started = await this.ensure(id, url)
      // A profile used before starts with its old tabs instead of the page.
      if (used) await this.#createTarget(started, url)
      return
    }
    await this.#createTarget(current, url)
  }

  /**
   * Close a session's browser when it runs; nothing happens when it does not.
   * @param id - the session id.
   */
  async close(id: string): Promise<void> {
    // A launch still in progress may be about to open or record ownership of the browser that must close now.
    const pending = this.#starting.get(id)
    if (pending !== undefined) {
      try {
        await pending
      } catch (error) {
        // A failed start records its problem and owns no browser.
        void error
      }
    }
    if (this.#bindingOf(id).kind === 'chrome') {
      let target: SessionTarget
      try {
        target = await this.#targetOf(id)
      } catch (error) {
        void error
        return
      }
      if (target.kind !== 'chrome') return
      const current = await this.#runningAt(target)
      const owned = this.#ownedChrome.get(target.instanceKey)
      if (owned === undefined || current === undefined || owned.webSocketDebuggerUrl !== current.webSocketDebuggerUrl) {
        // Not a Host-launched browser (a user's own Chrome is only attached to), or it already stopped.
        if (owned !== undefined) {
          owned.owners.delete(id)
          if (owned.owners.size === 0) {
            this.#ownedChrome.delete(target.instanceKey)
            if (this.#claimed.get(owned.webSocketDebuggerUrl) === target.instanceKey) this.#claimed.delete(owned.webSocketDebuggerUrl)
          }
        }
        return
      }
      owned.owners.delete(id)
      // Other sessions still use this Host-launched browser: closing one session must not quit it.
      if (owned.owners.size > 0) return
      this.#ownedChrome.delete(target.instanceKey)
      if (this.#claimed.get(current.webSocketDebuggerUrl) === target.instanceKey) this.#claimed.delete(current.webSocketDebuggerUrl)
      await this.#shutdown(target, current)
      return
    }
    const current = await this.running(id)
    if (current === undefined) return
    const target = await this.#targetOf(id)
    await this.#shutdown(target, current)
  }

  async #shutdown(target: SessionTarget, current: RunningBrowser): Promise<void> {
    await (this.#options.devTools ?? callDevTools)(current.webSocketDebuggerUrl, 'Browser.close').catch((error: unknown) => {
      // The browser closes its socket while it shuts down, which can cut the answer off.
      void error
    })
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && await this.#runningAt(target) !== undefined) await new Promise(resolve => setTimeout(resolve, 150))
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
    this.#targets.delete(id)
    this.#releaseOwner(id)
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
