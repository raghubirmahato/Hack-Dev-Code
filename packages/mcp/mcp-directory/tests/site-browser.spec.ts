import { describe, expect, it, onTestFinished } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BROWSER_LOG_FILE, chromeSiteBrowserArgs, DEVTOOLS_PORT_FILE, profileLocked, siteBrowserArgs, SiteBrowsers, SiteError,
} from '../src/index.ts'
import type { ChromeProfilesListing, DevToolsCall, SiteBrowsersOptions, SiteProfileBinding } from '../src/index.ts'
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
    ownProfileDriveable: () => true,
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
      '--disk-cache-size=52428800', '--disable-features=OptimizationGuideModelDownloading',
      '--restore-last-session', '--hide-crash-restore-bubble',
      'https://www.reddit.com/login',
    ])
    // Without a page, the browser brings back the tabs of last time, and with them sign-ins that name no end date.
    expect(siteBrowserArgs('/p/reddit', undefined, true).slice(-3)).toEqual(['--restore-last-session', '--hide-crash-restore-bubble', '--headless=new'])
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

  it('brings back the tabs of last time, but neither twice nor all of them', async () => {
    const fake = fakeBrowser()
    const closed: unknown[] = []
    const tabs = ['a', 'b', 'a', 'c', 'd'].map((page, index) => ({ targetId: `T${String(index)}`, type: 'page', url: `https://${page}.example.com/` }))
    const { browsers, profileOf } = await manager({
      launcher: fake.launcher,
      devTools: (_url, method, params) => {
        if (method === 'Target.closeTarget') closed.push(params?.['targetId'])
        return Promise.resolve(method === 'Target.getTargets' ? { targetInfos: [{ targetId: 'W', type: 'service_worker', url: 'x' }, ...tabs] } : {})
      },
    })
    await browsers.ensure('reddit', 'https://www.reddit.com/')
    expect(closed).toEqual([])
    await fake.quit()
    await mkdir(join(profileOf('reddit'), 'Default'), { recursive: true })
    await writeFile(join(profileOf('reddit'), 'Default', 'Preferences'), '{}')
    await browsers.ensure('reddit', 'https://www.reddit.com/')
    expect(fake.launches[1]!.args.at(-1)).toBe('--hide-crash-restore-bubble')
    expect(closed).toEqual(['T2', 'T4'])
  })

  it('waits for a cleanly exited launcher to be followed by a relaunched browser', async () => {
    const fake = fakeBrowser('relaunch')
    const { browsers } = await manager({
      launcher: fake.launcher,
      devTools: (_url, method) => {
        if (method === 'Browser.close') void fake.quit()
        return Promise.resolve({})
      },
    })
    const started = Date.now()
    const running = await browsers.ensure('reddit')
    expect(running.port).toBeGreaterThan(0)
    expect(fake.up()).toBe(true)
    expect(Date.now() - started).toBeGreaterThanOrEqual(200)
    expect(fake.launches).toHaveLength(1)
    await browsers.close('reddit')
    expect(fake.up()).toBe(false)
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
  }, 20_000)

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

/** Answers `/json/version` on a free local port and advertises it in a user-data directory's DevToolsActivePort. */
async function runningDevTools(userDataDir: string): Promise<{ port: number; close(): Promise<void> }> {
  let closed = false
  const server = createServer((req, res) => {
    const port = (server.address() as { port: number }).port
    res.writeHead(req.url === '/json/version' ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      Browser: 'Chrome/142.0.0.0',
      webSocketDebuggerUrl: `ws://127.0.0.1:${String(port)}/devtools/browser/running-user-chrome`,
    }))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
  const port = (server.address() as { port: number }).port
  await writeFile(join(userDataDir, DEVTOOLS_PORT_FILE), `${String(port)}\n/devtools/browser/running-user-chrome\n`)
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
  onTestFinished(close)
  return { port, close }
}

describe('Chrome-profile-backed website session browsers', () => {
  const binding = { kind: 'chrome' as const, directory: 'Default', name: 'Work', email: 'work@example.com' }

  async function chromeManager(options: Partial<SiteBrowsersOptions> = {}) {
    const root = await folder()
    const userDataDir = join(root, 'Chrome', 'User Data')
    await mkdir(join(userDataDir, 'Default'), { recursive: true })
    await writeFile(join(userDataDir, 'Default', 'Bookmarks'), 'keep-me')
    await writeFile(join(userDataDir, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Work' } } } }))
    const listing: ChromeProfilesListing = {
      browser: 'chrome',
      userDataDir,
      profiles: [{
        directory: 'Default', name: 'Work', email: 'work@example.com', initials: 'W', color: 'blue', running: false,
      }],
      note: '',
    }
    const result = await manager({
      profileBindingOf: id => id === 'reddit' ? binding : undefined,
      chromeProfiles: async () => listing,
      locked: async () => false,
      ...options,
    })
    return { ...result, userDataDir, listing }
  }

  it('builds real-profile arguments without cookie-store flags and rejects unsafe directory keys', () => {
    const args = chromeSiteBrowserArgs('/home/me/.config/google-chrome', 'Profile 1', 'https://www.reddit.com/login')
    expect(args).toEqual([
      '--user-data-dir=/home/me/.config/google-chrome', '--profile-directory=Profile 1',
      '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--no-first-run', '--no-default-browser-check', 'https://www.reddit.com/login',
    ])
    expect(args).not.toContain('--password-store=basic')
    expect(args).not.toContain('--use-mock-keychain')
    expect(chromeSiteBrowserArgs('/p', 'Default', undefined, true).slice(-2)).toEqual(['--headless=new', 'about:blank'])
    expect(() => chromeSiteBrowserArgs('/p', '../Default', undefined)).toThrow(SiteError)
    try {
      chromeSiteBrowserArgs('/p', 'Profile/1', undefined)
    } catch (error) {
      expect((error as SiteError).code).toBe('SITE_PROFILE_UNSAFE_DIRECTORY')
    }
  })

  it('launches the installed browser on the real Chrome profile and leaves the profile files alone', async () => {
    const fake = fakeBrowser()
    const { browsers, root, profileOf, userDataDir, calls } = await chromeManager({
      launcher: fake.launcher,
      devTools: (_url, method) => {
        calls.push({ method })
        if (method === 'Browser.close') void fake.quit()
        return Promise.resolve({ targetId: 'T1' })
      },
    })
    const running = await browsers.ensure('reddit', 'https://www.reddit.com/')
    expect(running.product).toBe('Chrome/142.0.0.0')
    expect(fake.launches).toEqual([{
      path: '/opt/chrome',
      args: chromeSiteBrowserArgs(userDataDir, 'Default', 'https://www.reddit.com/'),
      logFile: join(root, 'reddit', BROWSER_LOG_FILE),
    }])
    const launchedArgs = fake.launches[0]!.args
    expect(launchedArgs).toContain(`--user-data-dir=${userDataDir}`)
    expect(launchedArgs).toContain('--profile-directory=Default')
    expect(launchedArgs).not.toContain('--password-store=basic')
    expect(launchedArgs).not.toContain('--use-mock-keychain')
    expect(await readFile(join(userDataDir, 'Default', 'Bookmarks'), 'utf8')).toBe('keep-me')
    expect(await readFile(join(userDataDir, 'Local State'), 'utf8')).toContain('info_cache')
    // The dedicated profile folder is never created for a Chrome-bound session.
    await expect(stat(profileOf('reddit'))).rejects.toThrow()
    // Closing the browser this Host launched closes the owned instance.
    await browsers.close('reddit')
    expect(calls.some(call => call.method === 'Browser.close')).toBe(true)
    expect(fake.up()).toBe(false)
  })

  it('owns a Chrome-profile browser that relaunches after the launcher exits cleanly', async () => {
    const fake = fakeBrowser('relaunch')
    const { browsers, calls } = await chromeManager({
      launcher: fake.launcher,
      devTools: (_url, method) => {
        calls.push({ method })
        if (method === 'Browser.close') void fake.quit()
        return Promise.resolve({})
      },
    })
    const running = await browsers.ensure('reddit')
    expect(running.port).toBeGreaterThan(0)
    expect(fake.launches).toHaveLength(1)
    expect(fake.up()).toBe(true)
    await browsers.close('reddit')
    expect(calls.some(call => call.method === 'Browser.close')).toBe(true)
    expect(fake.up()).toBe(false)
  })

  it('attaches to an already-running Chrome with a valid DevTools port and never closes it', async () => {
    const root = await folder()
    const userDataDir = join(root, 'Chrome', 'User Data')
    await mkdir(join(userDataDir, 'Default'), { recursive: true })
    const server = await runningDevTools(userDataDir)
    const fake = fakeBrowser()
    const listing: ChromeProfilesListing = {
      browser: 'chrome',
      userDataDir,
      profiles: [{ directory: 'Default', name: 'Work', email: 'work@example.com', initials: 'W', color: 'blue', running: true }],
      note: '',
    }
    const { browsers, calls } = await manager({
      launcher: fake.launcher,
      profileBindingOf: id => id === 'reddit' ? binding : undefined,
      chromeProfiles: async () => listing,
      locked: async () => true,
    })
    const running = await browsers.ensure('reddit')
    expect(running.port).toBe(server.port)
    expect(running.webSocketDebuggerUrl).toContain('running-user-chrome')
    expect(fake.launches).toEqual([])
    await browsers.open('reddit', 'https://www.reddit.com/login')
    expect(calls.filter(call => call.method === 'Target.createTarget').map(call => call.params)).toEqual([
      { url: 'https://www.reddit.com/login', newWindow: true },
    ])
    await browsers.close('reddit')
    expect(calls.some(call => call.method === 'Browser.close')).toBe(false)
    // The user's Chrome kept running.
    expect((await browsers.running('reddit'))?.port).toBe(server.port)
  })

  it('explains how to proceed when Chrome is open without remote debugging, keeping a stale port file intact', async () => {
    const root = await folder()
    const chromeDir = join(root, 'Google', 'Chrome', 'User Data')
    await mkdir(join(chromeDir, 'Default'), { recursive: true })
    const stale = '1\n/devtools/browser/stale\n'
    await writeFile(join(chromeDir, DEVTOOLS_PORT_FILE), stale)
    const staleListing: ChromeProfilesListing = {
      browser: 'chrome',
      userDataDir: chromeDir,
      profiles: [{ directory: 'Default', name: 'Work', email: '', initials: 'W', color: 'blue', running: true }],
      note: '',
    }
    const fake2 = fakeBrowser()
    const lockedManager = await manager({
      launcher: fake2.launcher,
      profileBindingOf: id => id === 'reddit' ? binding : undefined,
      chromeProfiles: async () => staleListing,
      locked: async () => true,
    })
    const error = await lockedManager.browsers.ensure('reddit').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(SiteError)
    expect((error as SiteError).code).toBe('SITE_BROWSER_LOCKED')
    expect((error as SiteError).message).toContain('Chrome is open on profile "Work"')
    expect((error as SiteError).message).toContain('Close every Chrome window')
    expect((error as SiteError).message).toContain('dedicated isolated profile')
    expect(fake2.launches).toEqual([])
    expect(await readFile(join(chromeDir, DEVTOOLS_PORT_FILE), 'utf8')).toBe(stale)
    const openError = await lockedManager.browsers.open('reddit', 'https://www.reddit.com/login').catch((reason: unknown) => reason)
    expect(openError).toBeInstanceOf(SiteError)
    expect((openError as SiteError).code).toBe('SITE_BROWSER_LOCKED')
    expect(fake2.launches).toEqual([])
    expect(lockedManager.browsers.problem('reddit') ?? '').toContain('Chrome is open on profile "Work"')
  })

  it('handles a stale DevToolsActivePort on an unlocked directory by launching Chrome', async () => {
    const fake = fakeBrowser()
    const root = await folder()
    const userDataDir = join(root, 'Chrome', 'User Data')
    await mkdir(join(userDataDir, 'Default'), { recursive: true })
    await writeFile(join(userDataDir, DEVTOOLS_PORT_FILE), '1\n/devtools/browser/stale\n')
    const listing: ChromeProfilesListing = {
      browser: 'chrome',
      userDataDir,
      profiles: [{ directory: 'Default', name: 'Work', email: '', initials: 'W', color: 'blue', running: false }],
      note: '',
    }
    const { browsers } = await manager({
      launcher: fake.launcher,
      profileBindingOf: id => id === 'reddit' ? binding : undefined,
      chromeProfiles: async () => listing,
      locked: async () => false,
    })
    expect(await browsers.running('reddit')).toBeUndefined()
    const running = await browsers.ensure('reddit')
    expect(running.port).toBeGreaterThan(0)
    expect(fake.launches).toHaveLength(1)
  })

  it('keeps sessions on different Chrome profiles apart when they share one user-data directory', async () => {
    const root = await folder()
    const userDataDir = join(root, 'Chrome', 'User Data')
    await mkdir(join(userDataDir, 'Default'), { recursive: true })
    await mkdir(join(userDataDir, 'Profile 1'), { recursive: true })
    const listing: ChromeProfilesListing = {
      browser: 'chrome',
      userDataDir,
      profiles: [
        { directory: 'Default', name: 'Work', email: '', initials: 'W', color: 'blue', running: false },
        { directory: 'Profile 1', name: 'Personal', email: '', initials: 'P', color: 'green', running: false },
      ],
      note: '',
    }
    const bindings: Record<string, SiteProfileBinding> = {
      work: { kind: 'chrome', directory: 'Default', name: 'Work' },
      personal: { kind: 'chrome', directory: 'Profile 1', name: 'Personal' },
    }
    const fake = fakeBrowser()
    const methods: string[] = []
    let locked = false
    const { browsers } = await manager({
      launcher: fake.launcher,
      profileBindingOf: id => bindings[id],
      chromeProfiles: async () => listing,
      locked: async () => locked,
      devTools: (_url, method) => {
        methods.push(method)
        if (method === 'Browser.close') void fake.quit()
        return Promise.resolve(method === 'Target.createTarget' ? { targetId: 'T1' } : {})
      },
    })
    const running = await browsers.ensure('work')
    expect(fake.launches).toHaveLength(1)
    expect(fake.launches[0]!.args).toContain('--profile-directory=Default')

    // The shared DevToolsActivePort belongs to the Default browser; the Profile 1 session never attaches to it.
    locked = true
    expect(await browsers.running('personal')).toBeUndefined()
    const error = await browsers.ensure('personal').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(SiteError)
    expect((error as SiteError).code).toBe('SITE_BROWSER_LOCKED')
    expect((error as SiteError).message).toContain('Personal')
    await expect(browsers.open('personal', 'https://www.reddit.com/login')).rejects.toThrow('Chrome is open on profile "Personal"')
    // Closing the other profile never closes or interrupts the Default browser.
    await browsers.close('personal')
    expect(methods).not.toContain('Browser.close')
    expect(await browsers.running('work')).toEqual(running)
    expect(fake.launches).toHaveLength(1)
  })

  it('never attaches a second Chrome profile to a user Chrome claimed by the first profile or closes it', async () => {
    const root = await folder()
    const userDataDir = join(root, 'Chrome', 'User Data')
    await mkdir(join(userDataDir, 'Default'), { recursive: true })
    await mkdir(join(userDataDir, 'Profile 1'), { recursive: true })
    const server = await runningDevTools(userDataDir)
    const listing: ChromeProfilesListing = {
      browser: 'chrome',
      userDataDir,
      profiles: [
        { directory: 'Default', name: 'Work', email: '', initials: 'W', color: 'blue', running: true },
        { directory: 'Profile 1', name: 'Personal', email: '', initials: 'P', color: 'green', running: true },
      ],
      note: '',
    }
    const bindings: Record<string, SiteProfileBinding> = {
      work: { kind: 'chrome', directory: 'Default', name: 'Work' },
      personal: { kind: 'chrome', directory: 'Profile 1', name: 'Personal' },
    }
    const methods: string[] = []
    const { browsers } = await manager({
      profileBindingOf: id => bindings[id],
      chromeProfiles: async () => listing,
      locked: async () => true,
      devTools: (_url, method) => {
        methods.push(method)
        return Promise.resolve(method === 'Target.createTarget' ? { targetId: 'T1' } : {})
      },
    })
    const attached = await browsers.ensure('work')
    expect(attached.port).toBe(server.port)
    expect(await browsers.running('personal')).toBeUndefined()
    await expect(browsers.ensure('personal')).rejects.toThrow('Chrome is open on profile "Personal"')
    await browsers.close('personal')
    await browsers.close('work')
    expect(methods).not.toContain('Browser.close')
    expect(await fetch(`http://127.0.0.1:${String(server.port)}/json/version`).then(response => response.ok)).toBe(true)
  })

  it('keeps a shared Host-launched Chrome alive until the last session using it closes', async () => {
    const root = await folder()
    const userDataDir = join(root, 'Chrome', 'User Data')
    await mkdir(join(userDataDir, 'Default'), { recursive: true })
    const listing: ChromeProfilesListing = {
      browser: 'chrome',
      userDataDir,
      profiles: [{ directory: 'Default', name: 'Work', email: '', initials: 'W', color: 'blue', running: false }],
      note: '',
    }
    const binding = { kind: 'chrome' as const, directory: 'Default', name: 'Work' }
    const fake = fakeBrowser()
    const methods: string[] = []
    let locked = false
    const { browsers } = await manager({
      launcher: fake.launcher,
      profileBindingOf: id => id === 'work' || id === 'mail' ? binding : undefined,
      chromeProfiles: async () => listing,
      locked: async () => locked,
      devTools: (_url, method) => {
        methods.push(method)
        if (method === 'Browser.close') void fake.quit()
        return Promise.resolve(method === 'Target.createTarget' ? { targetId: 'T1' } : {})
      },
    })
    await browsers.ensure('work')
    locked = true
    const mail = await browsers.ensure('mail')
    expect(mail.webSocketDebuggerUrl).toContain('/fake')
    expect(fake.launches).toHaveLength(1)
    await browsers.close('work')
    expect(methods).not.toContain('Browser.close')
    expect(await browsers.running('mail')).toBeDefined()
    await browsers.close('mail')
    expect(methods).toContain('Browser.close')
    expect(await browsers.running('mail')).toBeUndefined()
    expect(fake.up()).toBe(false)
  })

  it('reports missing Chrome profiles and unsafe stored bindings with typed actionable errors', async () => {
    const fake = fakeBrowser()
    const missing = await chromeManager({
      launcher: fake.launcher,
      profileBindingOf: () => ({ kind: 'chrome', directory: 'Profile 9', name: 'Missing' }),
    })
    const missingError = await missing.browsers.ensure('reddit').catch((reason: unknown) => reason)
    expect(missingError).toBeInstanceOf(SiteError)
    expect((missingError as SiteError).code).toBe('SITE_PROFILE_NOT_FOUND')
    expect((missingError as SiteError).message).toContain('Profile 9')
    expect((missingError as SiteError).message).toContain('dedicated isolated profile')

    const unsafe = await chromeManager({
      launcher: fake.launcher,
      profileBindingOf: () => ({ kind: 'chrome', directory: '../escape', name: 'Evil' }),
    })
    const unsafeError = await unsafe.browsers.ensure('reddit').catch((reason: unknown) => reason)
    expect(unsafeError).toBeInstanceOf(SiteError)
    expect((unsafeError as SiteError).code).toBe('SITE_PROFILE_UNSAFE_DIRECTORY')
    expect(fake.launches).toEqual([])
  })
})
