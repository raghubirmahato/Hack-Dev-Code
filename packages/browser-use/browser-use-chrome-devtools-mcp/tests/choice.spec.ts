import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserChoice, otherChromium, remoteDebuggingRemembered, type BrowserChoiceOptions } from '../src/choice.ts'

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

/** A folder like Chrome's user data folder, and a port that answers as its debugging port. */
async function chromeFolder() {
  const root = mkdtempSync(join(tmpdir(), 'hackdev-choice-'))
  const own = join(root, 'own')
  mkdirSync(own)
  let answers = ''
  const server: Server = createServer((_request, response) => {
    response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1/devtools/browser/${answers}` }))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(() => { server.close(); rmSync(root, { recursive: true, force: true }) })
  const { port } = server.address() as { port: number }
  const allow = (folder: string, id: string): string => {
    answers = id
    writeFileSync(join(folder, 'DevToolsActivePort'), `${String(port)}\n/devtools/browser/${id}\n`)
    return `ws://127.0.0.1:${String(port)}/devtools/browser/${id}`
  }
  return { root, own, allow }
}

/** A started program that opens its debugging port in the folder it was given. */
function starter(open: (folder: string) => void) {
  const kill = vi.fn()
  const start = vi.fn((_executable: string, args: readonly string[]) => {
    const folder = args.find(arg => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length)
    if (folder !== undefined) open(folder)
    return Object.assign(new EventEmitter(), { kill, unref: () => {}, exitCode: null })
  })
  return { start: start as unknown as NonNullable<BrowserChoiceOptions['start']>, calls: start.mock.calls, kill }
}

describe('browser choice', () => {
  it('takes the person\'s own Chrome when it allows remote debugging, and another one after they declined', async () => {
    const { root, own, allow } = await chromeFolder()
    const program = starter((folder) => { allow(folder, 'started') })
    const choice = new BrowserChoice({
      userDataDir: own, unattended: false, site: async () => undefined, start: program.start,
      fallback: { headless: true, executablePath: 'chrome', isolated: false, userDataDir: join(root, 'profile'), viewport: '1200x800' },
    })
    const url = allow(own, 'own')
    const refusal: { by: string | undefined } = { by: undefined }
    expect(await choice.endpoint(refusal)).toBe(url)
    expect(choice.browser).toBe('own')
    expect(choice.describe(refusal)).toContain('the person\'s own Chrome')
    refusal.by = url
    expect(await choice.ownReady(refusal)).toBe(false)
    expect(await choice.endpoint(refusal)).toMatch(/\/started$/u)
    expect(choice.browser).toBe('started')
    expect(choice.describe(refusal)).toContain('do not ask for it again')
    expect(program.calls[0]?.[1]).toEqual(expect.arrayContaining(['--remote-debugging-port=0', '--headless=new', '--window-size=1200,800']))
    // The browser that is open already serves the next connection too.
    expect(await choice.endpoint(refusal)).toMatch(/\/started$/u)
    expect(program.calls).toHaveLength(1)
    choice.close()
    expect(program.kill).toHaveBeenCalledOnce()
  })

  it('prefers a signed-in website browser to starting one, and says how to use the person\'s own', async () => {
    const { own } = await chromeFolder()
    const program = starter(() => {})
    let running = false
    const choice = new BrowserChoice({
      userDataDir: own, unattended: false, site: async () => 'ws://127.0.0.1:1/devtools/browser/site', start: program.start, fallback: { headless: true },
      running: () => running,
    })
    expect(await choice.endpoint({ by: undefined })).toBe('ws://127.0.0.1:1/devtools/browser/site')
    expect(choice.browser).toBe('site')
    expect(program.calls).toHaveLength(0)
    choice.browser = 'started'
    expect(choice.describe({ by: undefined })).toContain('ask them to open Chrome')
    running = true
    expect(choice.describe({ by: undefined })).toContain('ask them to switch it on')
  })

  it('leaves the person\'s Chrome alone when nobody is there to allow the connection', async () => {
    const { own, allow } = await chromeFolder()
    allow(own, 'own')
    const choice = new BrowserChoice({
      userDataDir: own, unattended: true, site: async () => 'ws://127.0.0.1:1/devtools/browser/site', fallback: { headless: true },
    })
    expect(await choice.ownReady({ by: undefined })).toBe(false)
    expect(await choice.endpoint({ by: undefined })).toBe('ws://127.0.0.1:1/devtools/browser/site')
    choice.browser = 'started'
    expect(choice.describe({ by: undefined })).toContain('nobody is there')
    choice.close()
  })

  it('starts a browser when the one left behind hangs or its port belongs to another program', async () => {
    const { root, own, allow } = await chromeFolder()
    const silent: Server = createServer(() => {})
    const other: Server = createServer((_request, response) => { response.end('another program') })
    for (const [name, server] of [['silent', silent], ['other', other]] as const) {
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      cleanups.push(() => { server.closeAllConnections(); server.close() })
      const profile = join(root, name)
      mkdirSync(profile)
      writeFileSync(join(profile, 'DevToolsActivePort'), `${String((server.address() as { port: number }).port)}\n/devtools/browser/old\n`)
      const program = starter((folder) => { allow(folder, 'new') })
      const choice = new BrowserChoice({
        userDataDir: own, unattended: false, site: async () => undefined, start: program.start,
        fallback: { headless: true, executablePath: 'chrome', isolated: false, userDataDir: profile },
      })
      expect(await choice.endpoint({ by: undefined })).toMatch(/\/new$/u)
      expect(program.calls).toHaveLength(1)
      choice.close()
    }
  })

  it('ends a browser of its own that stopped working before it starts the next one', async () => {
    const { root, own, allow } = await chromeFolder()
    const program = starter((folder) => { allow(folder, `run${String(program.calls.length)}`) })
    const choice = new BrowserChoice({
      userDataDir: own, unattended: false, site: async () => undefined, start: program.start,
      fallback: { headless: true, executablePath: 'chrome', isolated: false, userDataDir: join(root, 'profile') },
    })
    expect(await choice.stillAnswers()).toBe(true)
    const first = await choice.endpoint({ by: undefined })
    expect(await choice.stillAnswers()).toBe(true)
    // Its port now answers for another browser, as after a crash.
    allow(root, 'somebody-else')
    expect(await choice.stillAnswers()).toBe(false)
    expect(program.kill).not.toHaveBeenCalled()
    expect(await choice.endpoint({ by: undefined })).not.toBe(first)
    expect(program.kill).toHaveBeenCalledOnce()
    choice.close()
    expect(program.kill).toHaveBeenCalledTimes(2)
    allow(root, 'nothing-left')
    await expect(choice.endpoint({ by: undefined })).rejects.toThrow('Chrome relay closed')
    expect(program.calls).toHaveLength(2)
  })

  it('reports a browser that does not start', async () => {
    const { own } = await chromeFolder()
    const program = starter(() => {})
    const choice = new BrowserChoice({
      userDataDir: own, unattended: true, site: async () => undefined, start: program.start, startMs: 50, fallback: { headless: true, executablePath: 'broken' },
    })
    await expect(choice.endpoint({ by: undefined })).rejects.toThrow('the browser did not start: broken')
    choice.close()
  })

  it('knows whether the person switched remote debugging on in a Chrome that is closed', async () => {
    const { own } = await chromeFolder()
    expect(await remoteDebuggingRemembered(own)).toBe(false)
    writeFileSync(join(own, 'Local State'), JSON.stringify({ devtools: { remote_debugging: { 'user-enabled': true } } }))
    expect(await remoteDebuggingRemembered(own)).toBe(true)
    writeFileSync(join(own, 'Local State'), JSON.stringify({ devtools: {} }))
    expect(await remoteDebuggingRemembered(own)).toBe(false)
  })

  it('finds a browser that can stand in for Chrome on each system', () => {
    const edge = join('C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    expect(otherChromium('win32', { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, path => path === edge)).toBe(edge)
    expect(otherChromium('linux', {}, path => path === '/usr/bin/chromium')).toBe('/usr/bin/chromium')
    expect(otherChromium('darwin', {}, () => false)).toBeUndefined()
  })
})
