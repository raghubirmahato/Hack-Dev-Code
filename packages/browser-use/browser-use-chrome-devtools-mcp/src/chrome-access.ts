/**
 * Whether the person's own Chrome allows remote debugging, and asking them to allow it, so browser tasks can use their
 * real Chrome with its sign-ins instead of a separate browser.
 * @module @hackdevcode/dsh-browser-use-chrome-devtools-mcp/chrome-access
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ChromeChannel } from './relay.ts'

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
