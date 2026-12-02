import { describe, expect, it, onTestFinished } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { BROWSER_LOG_FILE, DEVTOOLS_PORT_FILE, profileLocked, siteBrowserArgs, SiteBrowsers } from '../src/index.ts'
import type { DevToolsCall, SiteBrowsersOptions } from '../src/index.ts'
import { fakeBrowser } from './fake-browser.ts'

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hackdev-site-browser-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

async function manager(options: Partial<SiteBrowsersOptions> = {}) {
  const root = await folder()
  const profileOf = (id: string) => join(root, id, 'profile')
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  const devTools: DevToolsCall = (_url, method, params) => {
    calls.push({ method, ...params === undefined ? {} : { params } })
    return Promise.resolve(method === 'Target.createTarget' ? { targetId: 'T1' } : {})
  }
  const browsers = new SiteBrowsers({
    browser: () => ({ path: '/opt/chrome', channel: 'chrome' }),
    profileOf,
    urlOf: id => id === 'reddit' ? 'https://www.reddit.com/' : undefined,
    devTools,
    headless: () => false,
    startTimeoutMs: 2_000,
    ...options,
  })
  onTestFinished(() => browsers.dispose())
  return { root, profileOf, browsers, calls }
}

/**
 * Ask the local address for the browser's version the way Playwright's connectOverCDP does. Plain http, because
 * fetch does not let a caller set the Host header.
 */
function version(endpoint: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(`${endpoint}/json/version/`, { headers }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { text += chunk })
      res.on('end', () => { resolve({ status: res.statusCode ?? 0, text }) })
    })
    req.on('error', reject)
    req.end()
  })
}

describe('website session browsers', () => {
  it('starts the browser on its profile with DevTools on a local port and the shared cookie store', () => {
    expect(siteBrowserArgs('/p/reddit', 'https://www.reddit.com/login')).toEqual([
      '--user-data-dir=/p/reddit', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--use-mock-keychain',
      'https://www.reddit.com/login',
    ])
    expect(siteBrowserArgs('/p/reddit', undefined, true).slice(-2)).toEqual(['--headless=new', 'about:blank'])
  })

  it('starts one browser for concurrent requests and reuses it while it runs', async () => {
    const fake = fakeBrowser()
    const { browsers, profileOf, root } = await manager({ launcher: fake.launcher })
    expect(await browsers.running('reddit')).toBeUndefined()
    const [a, b] = await Promise.all([browsers.ensure('reddit', 'https://www.reddit.com/'), browsers.ensure('reddit')])
    expect(a).toEqual(b)
    expect(a.webSocketDebuggerUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/fake$/u)
    expect(a.product).toBe('Chrome/142.0.0.0')
    expect(fake.launches).toEqual([{ path: '/opt/chrome', args: siteBrowserArgs(profileOf('reddit'), 'https://www.reddit.com/'), logFile: join(root, 'reddit', BROWSER_LOG_FILE) }])
    expect(await browsers.ensure('reddit')).toEqual(a)
    expect(fake.launches).toHaveLength(1)
  })

  it('starts the browser again after it was closed, past the port file it left behind', async () => {
    const fake = fakeBrowser()
    const { browsers } = await manager({ launcher: fake.launcher })
    const first = await browsers.ensure('reddit')
    await fake.quit()
    expect(await browsers.running('reddit')).toBeUndefined()
    const second = await browsers.ensure('reddit')
    expect(second.port).not.toBe(first.port)
    expect(fake.launches).toHaveLength(2)
  })

  it('serves a stable local address that starts the browser and answers with its DevTools socket', async () => {
    const fake = fakeBrowser()
    const { browsers } = await manager({ launcher: fake.launcher })
    const endpoint = await browsers.endpoint('reddit')
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/reddit$/u)
    expect(await browsers.endpoint('reddit')).toBe(endpoint)
    const answer = await version(endpoint)
    expect(answer.status).toBe(200)
    const body = JSON.parse(answer.text) as { webSocketDebuggerUrl: string; Browser: string }
    expect(body.webSocketDebuggerUrl).toBe((await browsers.running('reddit'))!.webSocketDebuggerUrl)
    expect(fake.launches[0]!.args.at(-1)).toBe('https://www.reddit.com/')
    // After the person closes the browser, the next request starts it again.
    await fake.quit()
    expect((await version(endpoint)).status).toBe(200)
    expect(fake.launches).toHaveLength(2)
  })

  it('answers nothing for an unknown session, a wrong token or a host name other than 127.0.0.1', async () => {
    const fake = fakeBrowser()
    const { browsers } = await manager({ launcher: fake.launcher })
    const endpoint = await browsers.endpoint('reddit')
    expect((await version(endpoint.replace(/\/reddit$/u, '/other'))).status).toBe(404)
    expect((await version(endpoint.replace(/[0-9a-f]{32}/u, '0'.repeat(32)))).status).toBe(404)
    expect((await version(endpoint, { host: 'evil.example:80' })).status).toBe(404)
    expect(fake.launches).toEqual([])
  })

  it('reports why a browser did not start, on the address and in the session status', async () => {
    const quick = fakeBrowser('exit')
    const exiting = await manager({ launcher: quick.launcher })
    await expect(exiting.browsers.ensure('reddit')).rejects.toThrow('/opt/chrome exited (code 0) before opening its DevTools port: Opening in existing browser session.')
    const answer = await version(await exiting.browsers.endpoint('reddit'))
    expect(answer).toEqual({ status: 503, text: expect.stringContaining('before opening its DevTools port') as string })
    expect(exiting.browsers.problem('reddit')).toContain('before opening its DevTools port')

    const slow = await manager({ launcher: fakeBrowser('hang').launcher, startTimeoutMs: 300 })
    await expect(slow.browsers.ensure('reddit')).rejects.toThrow('/opt/chrome did not open its DevTools port within 0 s')

    const none = await manager({ browser: () => undefined })
    await expect(none.browsers.ensure('reddit')).rejects.toThrow('no Chrome, Edge or Chromium browser was found')

    // A later start that works clears the report.
    const fake = fakeBrowser()
    let starts = 0
    const recovering = await manager({ launcher: (...args) => (starts++ === 0 ? quick : fake).launcher(...args) })
    await expect(recovering.browsers.ensure('reddit')).rejects.toThrow('before opening')
    expect(recovering.browsers.problem('reddit')).toContain('before opening')
    await recovering.browsers.ensure('reddit')
    expect(recovering.browsers.problem('reddit')).toBeUndefined()
  })

  it('opens the sign-in page in the running browser, or starts the browser on it', async () => {
    const fake = fakeBrowser()
    const { browsers, calls } = await manager({ launcher: fake.launcher })
    await browsers.open('reddit', 'https://www.reddit.com/login')
    await expect.poll(() => fake.up()).toBe(true)
    expect(fake.launches[0]!.args.at(-1)).toBe('https://www.reddit.com/login')
    await expect.poll(() => browsers.running('reddit')).toBeDefined()
    await browsers.open('reddit', 'https://www.reddit.com/settings')
    expect(calls).toEqual([
      { method: 'Target.createTarget', params: { url: 'https://www.reddit.com/settings', newWindow: true } },
      { method: 'Target.activateTarget', params: { targetId: 'T1' } },
    ])
    expect(fake.launches).toHaveLength(1)

    const headless = await manager({ launcher: fake.launcher, headless: () => true })
    await expect(headless.browsers.open('reddit', 'https://www.reddit.com/')).rejects.toThrow('no screen to show the sign-in window')
  })

  it('closes a running browser and does nothing when none runs', async () => {
    const fake = fakeBrowser()
    const { browsers, calls } = await manager({
      launcher: fake.launcher,
      devTools: (_url, method) => {
        if (method === 'Browser.close') void fake.quit()
        return Promise.resolve({})
      },
    })
    await browsers.close('reddit')
    expect(calls).toEqual([])
    await browsers.ensure('reddit')
    await browsers.close('reddit')
    expect(await browsers.running('reddit')).toBeUndefined()
  })

  it('stops waiting for a starting browser when it is disposed', async () => {
    const { browsers } = await manager({ launcher: fakeBrowser('hang').launcher, startTimeoutMs: 60_000 })
    const starting = browsers.ensure('reddit')
    await browsers.dispose()
    await expect(starting).rejects.toThrow('stopped while the browser was starting')
    await expect(browsers.endpoint('reddit')).rejects.toThrow('website sessions have stopped')
  })

  it('reads a port file that points nowhere as a browser that is not running', async () => {
    const { browsers, profileOf } = await manager()
    await mkdir(profileOf('reddit'), { recursive: true })
    await writeFile(join(profileOf('reddit'), DEVTOOLS_PORT_FILE), '1\n/devtools/browser/x\n')
    expect(await browsers.running('reddit')).toBeUndefined()
    await writeFile(join(profileOf('reddit'), DEVTOOLS_PORT_FILE), 'garbage\n')
    expect(await browsers.running('reddit')).toBeUndefined()
  })
})

describe('a profile held by a browser without DevTools', () => {
  it('is free without a lock, and when a crash left one behind on Windows', async () => {
    const profile = await folder()
    expect(await profileLocked(profile, 'linux')).toBe(false)
    expect(await profileLocked(profile, 'win32')).toBe(false)
    await writeFile(join(profile, 'lockfile'), '')
    expect(await profileLocked(profile, 'win32')).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('is held while the process named by the lock lives on this host', async () => {
    const profile = await folder()
    await symlink(`${hostname()}-${String(process.pid)}`, join(profile, 'SingletonLock'))
    expect(await profileLocked(profile, 'linux')).toBe(true)
    await rm(join(profile, 'SingletonLock'))
    await symlink(`${hostname()}-999999999`, join(profile, 'SingletonLock'))
    expect(await profileLocked(profile, 'linux')).toBe(false)
    await rm(join(profile, 'SingletonLock'))
    await symlink(`another-host-${String(process.pid)}`, join(profile, 'SingletonLock'))
    expect(await profileLocked(profile, 'linux')).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('makes the start report that the window must be closed', async () => {
    const fake = fakeBrowser()
    const { browsers, profileOf } = await manager({ launcher: fake.launcher })
    await mkdir(profileOf('reddit'), { recursive: true })
    await symlink(`${hostname()}-${String(process.pid)}`, join(profileOf('reddit'), 'SingletonLock'))
    await expect(browsers.ensure('reddit')).rejects.toThrow('cannot be driven')
    expect(fake.launches).toEqual([])
  })
})
