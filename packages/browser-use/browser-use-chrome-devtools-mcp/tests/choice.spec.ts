import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appProfile, BrowserChoice, otherChromium, remoteDebuggingRemembered, type BrowserChoiceOptions } from '../src/choice.ts'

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
  const children: Array<EventEmitter & { signalCode: string | null }> = []
  const start = vi.fn((_executable: string, args: readonly string[]) => {
    const folder = args.find(arg => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length)
    if (folder !== undefined) open(folder)
    const child = Object.assign(new EventEmitter(), {
      unref: () => {}, exitCode: null, signalCode: null as string | null,
      // As a real program: one that ended already reports no second end.
      kill: () => {
        kill()
        if (child.signalCode !== null) return
        child.signalCode = 'SIGKILL'
        setImmediate(() => { child.emit('exit', null, 'SIGKILL') })
      },
    })
    children.push(child)
    return child
  })
  return { start: start as unknown as NonNullable<BrowserChoiceOptions['start']>, calls: start.mock.calls, kill, children }
}

describe('browser choice', () => {
  it('names the person\'s own Chrome when it allows remote debugging, and beside it a lasting browser', async () => {
    const { root, own, allow } = await chromeFolder()
    const program = starter((folder) => { allow(folder, 'started') })
    const choice = new BrowserChoice({
      userDataDir: own, unattended: false, site: async () => undefined, start: program.start, running: () => true,
      fallback: { headless: true, executablePath: 'chrome', isolated: false, userDataDir: join(root, 'profile'), viewport: '1200x800' },
    })
    expect(await choice.own()).toBeUndefined()
    const url = allow(own, 'own')
    expect(await choice.own()).toBe(url)
    expect(choice.describe({ own: true, question: 'allowed' })).toContain('the person\'s own Chrome')
    expect(await choice.other()).toMatch(/\/started$/u)
    expect(choice.browser).toBe('started')
    const waiting = choice.describe({ own: false, question: 'open' })
    expect(waiting).toContain('Hack Dev Code\'s own browser')
    expect(waiting).toContain('have not answered')
    expect(waiting).toContain('stays signed in for later tasks')
    expect(waiting).toContain('neither wait nor ask')
    expect(choice.describe({ own: false, question: 'refused' })).toContain('do not ask for it again')
    expect(choice.describe({ own: false, question: 'allowed' })).toContain('a later task moves there')
    expect(choice.describe({ own: false, question: 'unusable' })).toContain('could not be connected to')
    expect(choice.brief(false)).toContain('sign-ins stay')
    expect(program.calls[0]?.[1]).toEqual(expect.arrayContaining([
      '--remote-debugging-port=0', '--headless=new', '--window-size=1200,800', '--disable-background-timer-throttling',
    ]))
    // The browser that is open already serves the next connection too.
    expect(await choice.other()).toMatch(/\/started$/u)
    expect(program.calls).toHaveLength(1)
    await choice.close()
    await choice.close()
    expect(program.kill).toHaveBeenCalledOnce()
  })

  it('prefers a signed-in website browser to starting one, and says how the person can offer their own', async () => {
    const { own } = await chromeFolder()
    const program = starter(() => {})
    let running = false
    const choice = new BrowserChoice({
      userDataDir: own, unattended: false, site: async () => 'ws://127.0.0.1:1/devtools/browser/site', start: program.start, fallback: { headless: true },
      running: () => running,
    })
    expect(await choice.other()).toBe('ws://127.0.0.1:1/devtools/browser/site')
    expect(choice.browser).toBe('site')
    expect(choice.describe({ own: false, question: undefined })).toContain('signed in to the website')
    expect(choice.brief(false)).toContain('website')
    expect(choice.brief(true)).toContain('the person\'s own')
    expect(program.calls).toHaveLength(0)
    choice.browser = 'started'
    expect(choice.describe({ own: false, question: undefined })).toContain('theirs is not open')
    running = true
    expect(choice.describe({ own: false, question: undefined })).toContain('chrome://inspect/#remote-debugging')
  })

  it('leaves the person\'s Chrome alone when nobody is there to allow the connection', async () => {
    const { own, allow } = await chromeFolder()
    allow(own, 'own')
    const choice = new BrowserChoice({
      userDataDir: own, unattended: true, site: async () => undefined, fallback: { headless: true },
    })
    expect(await choice.own()).toBeUndefined()
    choice.browser = 'started'
    expect(choice.describe({ own: false, question: undefined })).toContain('nobody is there')
    await choice.close()
  })

  it.skipIf(process.platform === 'linux')('opens a closed Chrome that allowed it before once, and never one the person closed', async () => {
    const { own, allow } = await chromeFolder()
    writeFileSync(join(own, 'Local State'), JSON.stringify({ devtools: { remote_debugging: { 'user-enabled': true } } }))
    const start = vi.fn(() => {
      allow(own, 'opened')
      return Object.assign(new EventEmitter(), { kill: vi.fn(), unref: () => {}, exitCode: null, signalCode: null })
    })
    const choice = new BrowserChoice({
      userDataDir: own, unattended: false, site: async () => undefined, running: () => false, ownExecutable: 'person-chrome',
      start: start as unknown as NonNullable<BrowserChoiceOptions['start']>, fallback: { headless: true },
    })
    // Two conversations at once open it once.
    for (const url of await Promise.all([choice.own(), choice.own()])) expect(url).toMatch(/\/opened$/u)
    rmSync(join(own, 'DevToolsActivePort'))
    expect(await choice.own()).toBeUndefined()
    expect(start).toHaveBeenCalledOnce()
    await choice.close()
  })

  it('says when sign-ins do not stay, and goes back to the lasting profile when that can be used again', async () => {
    const { root, own, allow } = await chromeFolder()
    const profile = join(root, 'profile')
    let locked = true
    const program = starter((folder) => { if (folder !== profile || !locked) allow(folder, `run${String(program.calls.length)}`) })
    const choice = new BrowserChoice({
      userDataDir: own, unattended: false, site: async () => undefined, start: program.start, startMs: 400,
      fallback: { headless: true, executablePath: 'chrome', isolated: false, userDataDir: profile },
    })
    await choice.other()
    expect(choice.keepsSignIns).toBe(false)
    expect(choice.describe({ own: false, question: 'open' })).toContain('do NOT stay')
    locked = false
    await choice.other()
    expect(choice.keepsSignIns).toBe(true)
    await choice.close()
  })

  it('keeps the profile in a folder of its own, unless an earlier version left sign-ins elsewhere', async () => {
    const { root } = await chromeFolder()
    const home = join(root, 'home'), shared = join(root, 'shared')
    expect(appProfile('stable', home, shared)).toBe(join(home, 'browser', 'profile'))
    mkdirSync(shared)
    expect(appProfile('stable', home, shared)).toBe(shared)
    expect(appProfile('beta', home, shared)).toBe(join(home, 'browser', 'profile-beta'))
    mkdirSync(join(home, 'browser', 'profile'), { recursive: true })
    expect(appProfile('stable', home, shared)).toBe(join(home, 'browser', 'profile'))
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
      expect(await choice.other()).toMatch(/\/new$/u)
      expect(program.calls).toHaveLength(1)
      await choice.close()
    }
  })

  it('ends a browser of its own that stopped working before it starts the next one', async () => {
    const { root, own, allow } = await chromeFolder()
    const program = starter((folder) => { allow(folder, `run${String(program.calls.length)}`) })
    const choice = new BrowserChoice({
      userDataDir: own, unattended: false, site: async () => undefined, start: program.start,
      fallback: { headless: true, executablePath: 'chrome', isolated: false, userDataDir: join(root, 'profile') },
    })
    const first = await choice.other()
    // Its port now answers for another browser, as after a crash.
    allow(root, 'somebody-else')
    expect(await choice.other()).not.toBe(first)
    expect(program.kill).toHaveBeenCalledOnce()
    await choice.close()
    expect(program.kill).toHaveBeenCalledTimes(2)
    allow(root, 'nothing-left')
    await expect(choice.other()).rejects.toThrow('Chrome relay closed')
    expect(program.calls).toHaveLength(2)
  })

  it('leaves no temporary profile behind, also of a browser that was ended from outside', async () => {
    for (const crashed of [false, true]) {
      const { own, allow } = await chromeFolder()
      const program = starter((folder) => { allow(folder, 'temporary') })
      const choice = new BrowserChoice({
        userDataDir: own, unattended: true, site: async () => undefined, start: program.start, fallback: { headless: true, executablePath: 'chrome' },
      })
      await choice.other()
      const folder = program.calls[0]![1].find(arg => arg.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length)
      expect(existsSync(folder)).toBe(true)
      if (crashed) {
        program.children[0]!.signalCode = 'SIGSEGV'
        program.children[0]!.emit('exit', null, 'SIGSEGV')
      }
      await choice.close()
      expect(existsSync(folder)).toBe(false)
    }
  })

  it('reports a browser that does not start', async () => {
    const { own } = await chromeFolder()
    const program = starter(() => {})
    const choice = new BrowserChoice({
      userDataDir: own, unattended: true, site: async () => undefined, start: program.start, startMs: 50, fallback: { headless: true, executablePath: 'broken' },
    })
    await expect(choice.other()).rejects.toThrow('the browser did not start: broken')
    await choice.close()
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
