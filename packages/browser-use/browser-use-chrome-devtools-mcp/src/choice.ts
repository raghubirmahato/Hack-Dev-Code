/**
 * Which browsers the shared connection can reach, looked up when one is needed and not when a conversation starts: the
 * person's own Chrome, and beside it a signed-in website browser or one started here, which needs nobody's permission.
 * @module @hackdevcode/dsh-browser-use-chrome-devtools-mcp/choice
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { BrowserSessionError } from '@hackdevcode/dsh-browser-use-runtime'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { chromeExecutable, chromeRunning, remoteDebuggingAllowed, startedBrowserAnswers } from './chrome-access.ts'
import { readChromeEndpoint, type ChromeChannel, type QuestionState } from './relay.ts'
import { askedSaveFolder } from './save-folder.ts'

/** A browser beside the person's own: a signed-in website browser, or one started here. */
export type OtherBrowser = 'site' | 'started'

/** How long a browser started here has to open its debugging port. */
const START_MS = 15_000

/** How long work waits for the person's Chrome to open. */
const OWN_START_MS = 10_000

/** How long a browser started here has to close politely. */
const CLOSE_MS = 5_000

/** How long a browser that is on the folder already may take to answer before another one is used. */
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
  /** The program of the person's Chrome; replaceable in tests. */
  readonly ownExecutable?: string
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

/** The browser the work goes on in, and why, for {@link BrowserChoice.describe}. */
export interface BrowserSituation {
  /** Whether it is the person's own Chrome. */
  readonly own: boolean
  /** What became of the question to the person's Chrome; undefined when none was put. */
  readonly question: QuestionState | undefined
}

/** Browsers of the person that were open, or were opened here, while this process runs: one they closed stays closed. */
const seenOpen = new Set<string>()

/** A browser started here. */
interface Started {
  readonly folder: string
  readonly child: ChildProcess
}

/** Names the browser for one shared connection and owns the one it started itself. */
export class BrowserChoice {
  /** The browser used beside the person's own, as chosen last; undefined before the first choice. */
  browser: OtherBrowser | undefined
  /** Whether sign-ins made in a browser started here stay. */
  keepsSignIns = true
  private persistent: Started | undefined
  private temporary: Started | undefined
  /** The profile folder of the browser started here that is in use. */
  private startedFolder: string | undefined
  private opening: Promise<boolean> | undefined
  private closed = false
  private readonly closeOnExit = (): void => {
    for (const started of [this.persistent, this.temporary]) started?.child.kill('SIGKILL')
  }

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
   * The person's own Chrome, when it allows remote debugging. One that is closed and allowed it before is opened, once
   * in the life of this process and never after they closed it.
   * @returns its debugging endpoint, or undefined when it cannot be asked now.
   */
  async own(): Promise<string | undefined> {
    const { userDataDir, unattended } = this.options
    // Chrome asks before every connection, and nobody would answer an unattended Host.
    if (unattended) return undefined
    if (!await remoteDebuggingAllowed(userDataDir)) {
      this.opening ??= this.startOwn().finally(() => { this.opening = undefined })
      if (!await this.opening) return undefined
    }
    seenOpen.add(userDataDir)
    // The file is gone when Chrome quit this moment.
    return readChromeEndpoint(userDataDir).catch(() => undefined)
  }

  /**
   * The browser to use beside the person's own, started when needed.
   * @returns its debugging endpoint.
   */
  async other(): Promise<string> {
    const site = await this.options.site()
    this.browser = site === undefined ? 'started' : 'site'
    return site ?? await this.startFallback()
  }

  /**
   * What the model should know about the browser it works in.
   * @param situation - which browser that is, and what the person answered.
   * @returns a few sentences.
   */
  describe({ own, question }: BrowserSituation): string {
    if (own) return 'These tools work in the person\'s own Chrome, with their tabs and sign-ins. Open pages in a tab of your own with new_page.'
    if (this.browser === 'site') return 'These tools work in a separate Chrome window that is signed in to the website set up in Hack Dev Code, not in the person\'s own Chrome.'
    const why = this.options.unattended
      ? 'nobody is there to allow the connection to theirs'
      : question === 'refused'
        ? 'the person did not allow the connection to theirs; do not ask for it again'
        : question === 'open'
          ? 'they have not answered Chrome\'s question yet whether it may be used; a later task moves there by itself once they allow it'
          : question === 'allowed'
            ? 'work that is open here is not interrupted; the person allowed theirs, and a later task moves there by itself'
            : question === 'unusable'
              ? 'theirs could not be connected to'
              : this.running()
                ? 'theirs does not allow remote debugging, which they can switch on at chrome://inspect/#remote-debugging'
                : 'theirs is not open'
    const signIns = this.keepsSignIns
      ? 'It keeps its own sign-ins: what is signed in here stays signed in for later tasks.'
      : 'This one is temporary: sign-ins made in it do NOT stay.'
    return `These tools work in Hack Dev Code's own browser, not in the person's Chrome, because ${why}. ${signIns} `
      + 'Go on here with the whole task, and neither wait nor ask for their Chrome. Only when a sign-in is missing that the person alone can do, finish everything else first and then ask them to sign in here. '
      + 'Never read passwords, cookies or sign-ins from the browser\'s files.'
  }

  /**
   * One short line for a work that goes on for long, in which the first description may be forgotten.
   * @param own - whether the browser is the person's own.
   * @returns the line.
   */
  brief(own: boolean): string {
    if (own) return 'Browser: the person\'s own Chrome.'
    if (this.browser === 'site') return 'Browser: the window signed in to the website set up in Hack Dev Code.'
    return `Browser: Hack Dev Code's own, where sign-ins ${this.keepsSignIns ? 'stay' : 'do not stay'}.`
  }

  /**
   * Close the browser that was started here, also one that is still starting. One with a lasting profile is asked to
   * close, because Chrome writes new sign-ins to the disk only after a while.
   * @returns resolves once it has ended and a temporary profile is gone.
   */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const removed = this.endTemporary()
    const { persistent } = this
    if (persistent !== undefined) {
      if (!hasEnded(persistent.child) && await askToClose(persistent.folder)) await ended(persistent.child, CLOSE_MS)
      this.endPersistent()
    }
    await removed
    process.off('exit', this.closeOnExit)
  }

  private endPersistent(): void {
    const { persistent } = this
    this.persistent = undefined
    // Not a polite request: this browser may be hanging.
    persistent?.child.kill('SIGKILL')
  }

  private async endTemporary(): Promise<void> {
    const { temporary } = this
    this.temporary = undefined
    if (temporary === undefined) return
    const { child, folder } = temporary
    child.kill('SIGKILL')
    await ended(child, CLOSE_MS)
    // A folder that cannot be deleted now is left to the system, which clears its temporary files.
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
  }

  private isClosed(): boolean {
    return this.closed
  }

  private running(): boolean {
    return (this.options.running ?? chromeRunning)(this.options.userDataDir)
  }

  /** Start the person's Chrome when it is closed and they allowed remote debugging in it before. */
  private async startOwn(): Promise<boolean> {
    const { userDataDir, channel } = this.options
    if (seenOpen.has(userDataDir) || this.running() || !hasScreen() || !await remoteDebuggingRemembered(userDataDir)) return false
    const executable = this.options.ownExecutable ?? chromeExecutable(channel)
    if (executable === undefined) return false
    seenOpen.add(userDataDir)
    this.run(executable, []).unref()
    return this.waitFor(() => remoteDebuggingAllowed(userDataDir), () => false, OWN_START_MS)
  }

  /**
   * Where files go in a browser that is set to ask for each one.
   * @param own - whether the person's Chrome is meant, or the one started here.
   * @returns the folder, or undefined when it does not ask.
   */
  async saveFolder(own: boolean): Promise<string | undefined> {
    const folder = own ? this.options.userDataDir : this.startedFolder
    return folder === undefined ? undefined : askedSaveFolder(folder)
  }

  private async startFallback(): Promise<string> {
    const { fallback, channel } = this.options
    const executable = fallback.executablePath ?? chromeExecutable(channel) ?? otherChromium()
    if (executable === undefined) {
      throw new BrowserSessionError('no browser was found; install Google Chrome, or set its path in the browser settings', 'BROWSER_UNAVAILABLE')
    }
    this.startedFolder = undefined
    const lasting = fallback.isolated === false ? fallback.userDataDir ?? appProfile(channel) : undefined
    if (lasting !== undefined) {
      // One browser is enough: the one that is open serves the next connection too, also one of another Hack Dev Code.
      let works = await startedBrowserAnswers(lasting)
      if (!works) {
        // The one started before does not work any more. Ended first, it frees its folder and is not left behind.
        this.endPersistent()
        await mkdir(lasting, { recursive: true })
        const child = await this.launch(executable, lasting)
        // A browser that is on the folder already takes the start over and ends the new one; it may only be slow.
        works = child !== undefined || (!this.isClosed() && await startedBrowserAnswers(lasting, STUCK_MS))
        if (child !== undefined) this.persistent = { folder: lasting, child }
      }
      if (works) {
        void this.endTemporary()
        this.keepsSignIns = true
        this.startedFolder = lasting
        return readChromeEndpoint(lasting)
      }
    }
    this.keepsSignIns = false
    if (this.temporary !== undefined && await startedBrowserAnswers(this.temporary.folder)) {
      this.startedFolder = this.temporary.folder
      return readChromeEndpoint(this.temporary.folder)
    }
    void this.endTemporary()
    if (this.isClosed()) throw new BrowserSessionError('Chrome relay closed', 'BROWSER_CLOSED')
    const folder = await mkdtemp(join(tmpdir(), 'hackdev-chrome-'))
    const child = await this.launch(executable, folder)
    if (child !== undefined) {
      this.temporary = { folder, child }
      this.startedFolder = folder
      return readChromeEndpoint(folder)
    }
    void rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
    throw new BrowserSessionError(`the browser did not start: ${executable}`, 'BROWSER_UNAVAILABLE')
  }

  /**
   * Start a browser on a folder. A port file from before stays: it may belong to a browser that is only slow.
   * @returns the running program, or undefined when it did not open its port.
   */
  private async launch(executable: string, folder: string): Promise<ChildProcess | undefined> {
    if (this.isClosed()) return undefined
    const { headless, viewport } = this.options.fallback
    // Windows does not let Chrome replace the file while it is being read, and Chrome does not try twice. So the one from
    // before is only looked at from outside until it is a new one.
    const written = (): Promise<number> => stat(join(folder, 'DevToolsActivePort')).then(({ mtimeMs }) => mtimeMs, () => 0)
    const before = await written()
    const child = this.run(executable, [
      '--remote-debugging-port=0', `--user-data-dir=${folder}`, '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble',
      // The work goes on in tabs behind others, in a covered window and behind a locked screen, where Chrome slows pages down.
      '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-hang-monitor',
      ...headless || !hasScreen() ? ['--headless=new'] : [],
      ...viewport === undefined ? [] : [`--window-size=${viewport.replace('x', ',')}`],
      'about:blank',
    ])
    const end = (): void => { child.kill('SIGKILL') }
    process.once('exit', end)
    try {
      const gone = (): boolean => hasEnded(child) || this.isClosed()
      if (await this.waitFor(async () => await written() !== before && await startedBrowserAnswers(folder), gone) && !gone()) return child
    } finally {
      process.off('exit', end)
    }
    end()
    return undefined
  }

  private run(executable: string, args: string[]): ChildProcess {
    const child = (this.options.start ?? spawn)(executable, args, { detached: true, stdio: 'ignore', windowsHide: false })
    // A program that cannot start never opens its port, which is what is waited for.
    child.on('error', () => {})
    return child
  }

  private async waitFor(test: () => Promise<boolean>, ended: () => boolean, limitMs: number = START_MS): Promise<boolean> {
    const end = Date.now() + (this.options.startMs ?? limitMs)
    while (Date.now() < end) {
      if (await test()) return true
      if (ended()) return false
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    return false
  }
}

/**
 * The folder of the lasting profile for the browser started here: one of Hack Dev Code's own, so that no other program
 * locks it. A profile that earlier versions used keeps its place, because it holds sign-ins.
 * @param channel - Chrome release channel, each with a profile of its own.
 * @param home - Hack Dev Code's folder.
 * @param shared - the folder earlier versions used, shared with every other user of chrome-devtools-mcp.
 * @returns the folder.
 */
export function appProfile(
  channel: ChromeChannel = 'stable', home: string = resolveDshHome(), shared: string = join(homedir(), '.cache', 'chrome-devtools-mcp', 'chrome-profile'),
): string {
  const folder = join(home, 'browser', channel === 'stable' ? 'profile' : `profile-${channel}`)
  return channel === 'stable' && !existsSync(folder) && existsSync(shared) ? shared : folder
}

/** Ask the browser started on a folder to close. */
async function askToClose(folder: string): Promise<boolean> {
  const url = await readChromeEndpoint(folder).catch(() => undefined)
  if (url === undefined) return false
  return new Promise<boolean>((resolve) => {
    const socket = new WebSocket(url, { handshakeTimeout: CLOSE_MS })
    socket.once('open', () => { socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }), () => { resolve(true) }) })
    socket.on('error', () => { resolve(false) })
  })
}

/** Whether a program ended, by itself or by a signal, as after a crash. */
function hasEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

/** Wait until a program ended, for a limited time. */
async function ended(child: ChildProcess, limitMs: number): Promise<void> {
  if (hasEnded(child)) return
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, limitMs)
    child.once('exit', () => { clearTimeout(timer); resolve() })
  })
}

/** Whether a window can be shown at all. */
function hasScreen(): boolean {
  return process.platform !== 'linux' || Boolean(process.env['DISPLAY'] ?? process.env['WAYLAND_DISPLAY'])
}
