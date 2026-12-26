/**
 * Which browser the shared connection reaches, chosen when a browser is needed and not when a conversation starts: the
 * person's own Chrome whenever it can be used, else a signed-in website browser, else one started here.
 * @module @hackdevcode/dsh-browser-use-chrome-devtools-mcp/choice
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserSessionError } from '@hackdevcode/dsh-browser-use-runtime'
import { chromeExecutable, chromeRunning, remoteDebuggingAllowed, startedBrowserAnswers } from './chrome-access.ts'
import { readChromeEndpoint, type ChromeChannel, type ChromeRefusal } from './relay.ts'

/** The browser that was chosen: the person's own, a signed-in website browser, or one started here. */
export type ChosenBrowser = 'own' | 'site' | 'started'

/** How long a browser started here has to open its debugging port. */
const START_MS = 15_000

/** How long a browser with work in it may take to answer before it counts as hanging. */
const STUCK_MS = 6_000

/** Settings of {@link BrowserChoice}. */
export interface BrowserChoiceOptions {
  /** Chrome's user data folder. */
  readonly userDataDir: string
  readonly channel?: ChromeChannel
  /** The debugging endpoint of a signed-in website browser, or undefined when none is set up. */
  readonly site: () => Promise<string | undefined>
  /** Whether nobody is there to answer Chrome's question. */
  readonly unattended: boolean
  /** The browser started when no other can be used. */
  readonly fallback: {
    readonly headless: boolean
    readonly executablePath?: string
    readonly isolated?: boolean
    readonly userDataDir?: string
    readonly viewport?: string
  }
  /** Starts a program; replaceable in tests. */
  readonly start?: typeof spawn
  readonly startMs?: number
  /** Whether the person's Chrome is open; replaceable in tests. */
  readonly running?: (userDataDir: string) => boolean
}

/**
 * Whether the person switched remote debugging on in this Chrome, which Chrome remembers when it is closed.
 * @param userDataDir - Chrome's user data folder.
 * @returns true when a Chrome started on that folder allows it.
 */
export async function remoteDebuggingRemembered(userDataDir: string): Promise<boolean> {
  try {
    const state = JSON.parse(await readFile(join(userDataDir, 'Local State'), 'utf8')) as {
      devtools?: { remote_debugging?: { 'user-enabled'?: unknown } }
    }
    return state.devtools?.remote_debugging?.['user-enabled'] === true
  } catch (_unreadableState) {
    // Chrome was never started here, or is writing the file: it then counts as not switched on.
    return false
  }
}

/**
 * A browser that can stand in for Google Chrome.
 * @param platform - Node platform name.
 * @param env - environment holding the Windows program folders.
 * @param exists - file check; replaceable in tests.
 * @returns the executable of Chromium or Edge, or undefined.
 */
export function otherChromium(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  const candidates = platform === 'win32'
    ? [env['ProgramFiles(x86)'], env['ProgramFiles']].flatMap(root =>
      root === undefined || root === '' ? [] : [join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')])
    : platform === 'darwin'
      ? ['/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge']
  return candidates.find(candidate => exists(candidate))
}

/** Chooses the browser for one shared connection and owns the one it started itself. */
export class BrowserChoice {
  /** The browser chosen last; undefined before the first choice. */
  browser: ChosenBrowser | undefined
  private child: ChildProcess | undefined
  private temporary: string | undefined
  /** The folder of the browser that {@link startFallback} named last. */
  private folder: string | undefined
  private closed = false
  private readonly closeOnExit = (): void => { this.close() }

  /** @param options - where the person's Chrome is and what to use without it. */
  constructor(private options: BrowserChoiceOptions) {
    // A browser started here must not outlive this process, however it ends.
    process.once('exit', this.closeOnExit)
  }

  /**
   * Use changed settings from the next choice on.
   * @param options - the settings now.
   */
  configure(options: BrowserChoiceOptions): void {
    this.options = options
  }

  /**
   * Whether the person's own Chrome could be connected to now.
   * @param refusal - what the person answered before.
   * @returns true when it allows remote debugging and the person did not decline.
   */
  async ownReady(refusal: ChromeRefusal): Promise<boolean> {
    // Chrome asks before every connection, and nobody would answer an unattended Host.
    if (this.options.unattended || !await remoteDebuggingAllowed(this.options.userDataDir)) return false
    return await readChromeEndpoint(this.options.userDataDir).catch(() => refusal.by) !== refusal.by
  }

  /**
   * Choose a browser, starting one when needed.
   * @param refusal - what the person answered before.
   * @returns its debugging endpoint.
   */
  async endpoint(refusal: ChromeRefusal): Promise<string> {
    if (await this.ownReady(refusal) || await this.startOwn()) {
      const own = await readChromeEndpoint(this.options.userDataDir)
      if (own !== refusal.by) {
        this.browser = 'own'
        return own
      }
    }
    const site = await this.options.site()
    this.browser = site === undefined ? 'started' : 'site'
    return site ?? await this.startFallback()
  }

  /**
   * What the model should know about the browser it works in.
   * @param refusal - what the person answered.
   * @returns one or two sentences.
   */
  describe(refusal: ChromeRefusal): string {
    if (this.browser === 'own') return 'These tools work in the person\'s own Chrome, with their tabs and sign-ins. Open pages in a tab of your own with new_page.'
    if (this.browser === 'site') return 'These tools work in a separate Chrome window that is signed in to the website set up in Hack Dev Code, not in the person\'s own Chrome.'
    const why = this.options.unattended
      ? 'nobody is there to allow the connection to theirs'
      : refusal.by !== undefined
        ? 'the person did not allow the connection to theirs; do not ask for it again'
        : this.running()
          ? 'theirs does not allow remote debugging. If the task needs their sign-ins, ask them to switch it on at chrome://inspect/#remote-debugging and then call new_page again'
          : 'theirs is not open. If the task needs their sign-ins, ask them to open Chrome and switch on chrome://inspect/#remote-debugging, then call new_page again'
    return `These tools work in a separate browser without the person's sign-ins, because ${why}. Never read passwords, cookies or sign-ins from the browser's files.`
  }

  /**
   * Whether the browser that is connected still works. Only a browser started here can be asked.
   * @returns false when it failed to answer twice, so that one that is merely busy is kept.
   */
  async stillAnswers(): Promise<boolean> {
    const { browser, folder } = this
    if (browser !== 'started' || folder === undefined) return true
    return await startedBrowserAnswers(folder) || await startedBrowserAnswers(folder, STUCK_MS)
  }

  /** Close the browser that was started here, also one that is still starting. */
  close(): void {
    this.closed = true
    process.off('exit', this.closeOnExit)
    this.endStarted()
  }

  private endStarted(): void {
    const { child, temporary } = this
    this.child = undefined
    this.temporary = undefined
    // Not a polite request: this browser may be hanging, and nothing in it is the person's.
    child?.kill('SIGKILL')
    if (temporary !== undefined) {
      const remove = (): void => { void rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}) }
      if (child === undefined || child.exitCode !== null) remove()
      else child.once('exit', remove)
    }
  }

  private isClosed(): boolean {
    return this.closed
  }

  private running(): boolean {
    return (this.options.running ?? chromeRunning)(this.options.userDataDir)
  }

  /** Start the person's Chrome when it is closed and they allowed remote debugging in it before. */
  private async startOwn(): Promise<boolean> {
    const { userDataDir, channel, unattended } = this.options
    if (unattended || this.running() || !hasScreen() || !await remoteDebuggingRemembered(userDataDir)) return false
    const executable = chromeExecutable(channel)
    if (executable === undefined) return false
    this.run(executable, []).unref()
    return this.waitFor(() => remoteDebuggingAllowed(userDataDir))
  }

  private async startFallback(): Promise<string> {
    const { fallback, channel } = this.options
    const executable = fallback.executablePath ?? chromeExecutable(channel) ?? otherChromium()
    if (executable === undefined) {
      throw new BrowserSessionError('no browser was found; install Google Chrome, or set its path in the browser settings', 'BROWSER_UNAVAILABLE')
    }
    const persistent = fallback.isolated === false
      ? fallback.userDataDir ?? join(homedir(), '.cache', 'chrome-devtools-mcp', 'chrome-profile')
      : undefined
    if (persistent !== undefined) {
      // Another Hack Dev Code may have it open already; both then share it.
      if (this.temporary === undefined && await startedBrowserAnswers(persistent)) return this.use(persistent)
    }
    // One browser is enough: the one that is open serves the next connection too.
    if (this.temporary !== undefined && await startedBrowserAnswers(this.temporary)) return this.use(this.temporary)
    // The one started before does not work any more. Ended first, it frees its folder and is not left behind.
    this.endStarted()
    if (persistent !== undefined) {
      await mkdir(persistent, { recursive: true })
      if (await this.launch(executable, persistent)) return this.use(persistent)
    }
    if (this.isClosed()) throw new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED')
    const temporary = await mkdtemp(join(tmpdir(), 'hackdev-chrome-'))
    this.temporary = temporary
    if (await this.launch(executable, temporary)) return this.use(temporary)
    throw new BrowserSessionError(`the browser did not start: ${executable}`, 'BROWSER_UNAVAILABLE')
  }

  /** Name the browser on a folder as the one in use. */
  private use(folder: string): Promise<string> {
    this.folder = folder
    return readChromeEndpoint(folder)
  }

  /** Start a browser on a folder. A port file from before stays: it may belong to a browser that is only slow. */
  private async launch(executable: string, folder: string): Promise<boolean> {
    if (this.isClosed()) {
      this.endStarted()
      return false
    }
    const { headless, viewport } = this.options.fallback
    const child = this.run(executable, [
      '--remote-debugging-port=0', `--user-data-dir=${folder}`, '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble',
      ...headless || !hasScreen() ? ['--headless=new'] : [],
      ...viewport === undefined ? [] : [`--window-size=${viewport.replace('x', ',')}`],
      'about:blank',
    ])
    this.child = child
    const answers = await this.waitFor(() => startedBrowserAnswers(folder), () => child.exitCode !== null || this.isClosed())
    if (answers && !this.isClosed()) return true
    this.endStarted()
    return false
  }

  private run(executable: string, args: string[]): ChildProcess {
    const child = (this.options.start ?? spawn)(executable, args, { detached: true, stdio: 'ignore', windowsHide: false })
    // A program that cannot start never opens its port, which is what is waited for.
    child.on('error', () => {})
    return child
  }

  private async waitFor(test: () => Promise<boolean>, ended: () => boolean = () => false): Promise<boolean> {
    const end = Date.now() + (this.options.startMs ?? START_MS)
    while (Date.now() < end) {
      if (await test()) return true
      if (ended()) return false
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    return false
  }
}

/** Whether a window can be shown at all. */
function hasScreen(): boolean {
  return process.platform !== 'linux' || Boolean(process.env['DISPLAY'] ?? process.env['WAYLAND_DISPLAY'])
}
