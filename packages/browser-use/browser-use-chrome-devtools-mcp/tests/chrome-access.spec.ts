/** Finding Chrome, telling whether it allows remote debugging, and opening the page where the person allows it. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromeExecutable, openRemoteDebuggingPage, REMOTE_DEBUGGING_PAGE, remoteDebuggingAllowed } from '../src/chrome-access.ts'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

function folder(): string {
  const directory = mkdtempSync(join(tmpdir(), 'hackdev-chrome-'))
  cleanups.push(() => { rmSync(directory, { recursive: true, force: true }) })
  return directory
}

describe('finding Chrome', () => {
  it('looks in the per-machine and per-user program folders on Windows', () => {
    const env = { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }
    const machine = join('C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe')
    expect(chromeExecutable('stable', 'win32', env, path => path === machine)).toBe(machine)
    const user = join('C:\\Users\\me\\AppData\\Local', 'Google', 'Chrome SxS', 'Application', 'chrome.exe')
    expect(chromeExecutable('canary', 'win32', env, path => path === user)).toBe(user)
    expect(chromeExecutable('stable', 'win32', env, () => false)).toBeUndefined()
  })

  it('finds the Linux and macOS installations', () => {
    expect(chromeExecutable('stable', 'linux', {}, path => path === '/usr/bin/google-chrome-stable')).toBe('/usr/bin/google-chrome-stable')
    const mac = join('/Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')
    expect(chromeExecutable('stable', 'darwin', {}, path => path === mac)).toBe(mac)
  })
})

describe('whether Chrome allows remote debugging', () => {
  it('is true only while DevToolsActivePort names a port that answers', async () => {
    const directory = folder()
    expect(await remoteDebuggingAllowed(directory)).toBe(false)
    const server = createServer(() => {})
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const port = (server.address() as { port: number }).port
    writeFileSync(join(directory, 'DevToolsActivePort'), `${String(port)}\n/devtools/browser/abc\n`)
    expect(await remoteDebuggingAllowed(directory)).toBe(true)
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    // A file left behind by a Chrome that quit.
    expect(await remoteDebuggingAllowed(directory, 300)).toBe(false)
    writeFileSync(join(directory, 'DevToolsActivePort'), 'not a port\n')
    expect(await remoteDebuggingAllowed(directory)).toBe(false)
  })
})

describe('asking the person', () => {
  it('opens the remote debugging page in Chrome, detached', () => {
    const calls: Array<{ command: string; args: readonly string[]; detached: unknown }> = []
    const child = { on: () => child, unref: () => {} }
    openRemoteDebuggingPage('/opt/google/chrome/chrome', ((command: string, args: readonly string[], options: { detached?: boolean }) => {
      calls.push({ command, args, detached: options.detached })
      return child
    }) as never)
    expect(calls).toEqual([{ command: '/opt/google/chrome/chrome', args: [REMOTE_DEBUGGING_PAGE], detached: true }])
  })
})
