/**
 * Whether the person's own Chrome allows remote debugging, and asking them to allow it, so browser tasks can use their
 * real Chrome with its sign-ins instead of a separate browser.
 * @module @hackdevcode/dsh-browser-use-chrome-devtools-mcp/chrome-access
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readlinkSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { readChromeEndpoint, type ChromeChannel } from './relay.ts'

/** The page where the person allows remote debugging for their running Chrome (version 144 or newer). */
export const REMOTE_DEBUGGING_PAGE = 'chrome://inspect/#remote-debugging'

/**
 * Where Chrome of a channel is installed, or undefined when it is not.
 * @param channel - release channel.
 * @param platform - Node platform name.
 * @param env - environment holding the Windows program folders.
 * @param exists - file check; replaceable in tests.
 * @returns the executable path.
 */
export function chromeExecutable(
  channel: ChromeChannel = 'stable',
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  let candidates: string[]
  if (platform === 'win32') {
    const folder = { stable: 'Chrome', beta: 'Chrome Beta', dev: 'Chrome Dev', canary: 'Chrome SxS' }[channel]
    candidates = [env['ProgramFiles'], env['ProgramFiles(x86)'], env['LOCALAPPDATA']]
      .filter((root): root is string => root !== undefined && root !== '')
      .map(root => join(root, 'Google', folder, 'Application', 'chrome.exe'))
  } else if (platform === 'darwin') {
    const app = { stable: 'Google Chrome', beta: 'Google Chrome Beta', dev: 'Google Chrome Dev', canary: 'Google Chrome Canary' }[channel]
    candidates = [join('/Applications', `${app}.app`, 'Contents', 'MacOS', app), join(homedir(), 'Applications', `${app}.app`, 'Contents', 'MacOS', app)]
  } else {
    const name = { stable: 'google-chrome', beta: 'google-chrome-beta', dev: 'google-chrome-unstable', canary: 'google-chrome-canary' }[channel]
    candidates = [`/usr/bin/${name}`, `/usr/bin/${name === 'google-chrome' ? 'google-chrome-stable' : name}`, `/opt/google/chrome/${name === 'google-chrome' ? 'chrome' : name}`]
  }
  return candidates.find(candidate => exists(candidate))
}

/**
 * Whether a local port accepts connections.
 * @param port - TCP port on 127.0.0.1.
 * @param timeoutMs - how long to wait.
 * @returns true when something listens there.
 */
function portOpen(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (open: boolean): void => { socket.destroy(); resolve(open) }
    socket.setTimeout(timeoutMs, () => { done(false) })
    socket.once('connect', () => { done(true) })
    socket.once('error', () => { done(false) })
  })
}

/**
 * Whether the person's running Chrome allows remote debugging: it writes DevToolsActivePort in its user data folder
 * while it does, and the port answers. A file left behind by a Chrome that exited counts as not allowed.
 * @param userDataDir - Chrome's user data folder.
 * @param timeoutMs - how long to wait for the port.
 * @returns true when Hack Dev Code can connect to it.
 */
export async function remoteDebuggingAllowed(userDataDir: string, timeoutMs = 800): Promise<boolean> {
  let text: string
  try {
    text = await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8')
  } catch (_noPortFile) {
    // No DevToolsActivePort: Chrome is not running, or remote debugging is off.
    return false
  }
  const port = Number(text.split('\n')[0]?.trim())
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return false
  return portOpen(port, timeoutMs)
}

/**
 * Whether a browser started with a debugging port still works. An open port is not enough: the browser may hang or be
 * ending, or another program may have got its port. Not for the person's own Chrome, which does not answer this.
 * @param userDataDir - the folder the browser was started on.
 * @param timeoutMs - how long it has to answer.
 * @returns true when the browser named in the folder answered.
 */
export async function startedBrowserAnswers(userDataDir: string, timeoutMs = 3_000): Promise<boolean> {
  // A browser that is only slow, as after the computer slept, may also be slow to accept the connection.
  if (!await remoteDebuggingAllowed(userDataDir, timeoutMs)) return false
  try {
    const endpoint = new URL(await readChromeEndpoint(userDataDir))
    const response = await fetch(`http://${endpoint.host}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })
    const { webSocketDebuggerUrl } = await response.json() as { webSocketDebuggerUrl?: unknown }
    return typeof webSocketDebuggerUrl === 'string' && new URL(webSocketDebuggerUrl).pathname === endpoint.pathname
  } catch (_noAnswer) {
    // It hangs, is gone, or is not a browser: it cannot be used either way.
    return false
  }
}

/** How long after opening the remote debugging page it is not opened again. */
export const ASK_REST_MS = 7 * 24 * 60 * 60_000

/**
 * Whether Chrome is running on its user data folder: it holds `lockfile` (Windows) or the `SingletonLock` link (Linux
 * and macOS) there while it runs. Both stay behind when Chrome or the computer crashed, so the lock is tested and not
 * only looked for.
 * @param userDataDir - Chrome's user data folder.
 * @returns true while Chrome runs.
 */
export function chromeRunning(userDataDir: string): boolean {
  if (process.platform === 'win32') {
    try {
      closeSync(openSync(join(userDataDir, 'lockfile'), 'r+'))
      return false
    } catch (error) {
      // A running Chrome shares the file with nobody.
      return (error as NodeJS.ErrnoException).code !== 'ENOENT'
    }
  }
  let holder: string
  try {
    holder = readlinkSync(join(userDataDir, 'SingletonLock'))
  } catch (_noLock) {
    // Chrome removes its lock when it quits.
    return false
  }
  // The link points at no file; its text is the host name and the process number.
  const at = holder.lastIndexOf('-')
  const pid = Number(holder.slice(at + 1))
  if (holder.slice(0, at) !== hostname() || !Number.isInteger(pid) || pid <= 0) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** Options for {@link shouldAskForRemoteDebugging}. */
export interface AskOptions {
  /** Chrome's user data folder. */
  readonly userDataDir: string
  /** File that remembers when the page was last opened. */
  readonly markerPath: string
  readonly now?: () => number
  readonly allowed?: (userDataDir: string) => Promise<boolean>
  readonly running?: (userDataDir: string) => boolean
}

/**
 * Whether to open the remote debugging page now, and remember it when so. It is opened only in a Chrome that is already
 * running (starting Chrome just to ask showed its sign-in screen and a blank tab), only when remote debugging is not yet
 * allowed, and at most once a week however often Hack Dev Code starts or reloads its settings.
 * @param options - folders, marker file and injectable checks.
 * @returns true when the caller should open the page.
 */
export async function shouldAskForRemoteDebugging(options: AskOptions): Promise<boolean> {
  const now = options.now ?? Date.now
  if (!(options.running ?? chromeRunning)(options.userDataDir)) return false
  if (await (options.allowed ?? remoteDebuggingAllowed)(options.userDataDir)) return false
  const askedAt = await readFile(options.markerPath, 'utf8').then(text => Number((JSON.parse(text) as { askedAt?: unknown }).askedAt), () => Number.NaN)
  if (Number.isFinite(askedAt) && now() - askedAt < ASK_REST_MS) return false
  await mkdir(dirname(options.markerPath), { recursive: true })
  await writeFile(options.markerPath, JSON.stringify({ askedAt: now() }))
  return true
}

/**
 * Open the page where the person allows remote debugging, in their own Chrome.
 * @param executable - Chrome's executable.
 * @param spawner - starts the process; replaceable in tests.
 */
export function openRemoteDebuggingPage(
  executable: string,
  spawner: typeof spawn = spawn,
): void {
  const child = spawner(executable, [REMOTE_DEBUGGING_PAGE], { detached: true, stdio: 'ignore', windowsHide: false })
  // Chrome keeps running on its own; a failed start only means the person is not asked this time.
  child.on('error', () => {})
  child.unref()
}
