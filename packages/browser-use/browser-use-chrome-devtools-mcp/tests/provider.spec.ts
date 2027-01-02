import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@hackdevcode/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Agent } from '@hackdevcode/dsh-agent'
import { mountSessionMcp } from '@hackdevcode/dsh-browser-use-runtime/mcp'
import * as Provider from '../src/index.ts'
import { testBrowser, testClient } from './asking-chrome.ts'

vi.mock('@hackdevcode/dsh-browser-use-runtime/mcp', async importOriginal => ({
  ...await importOriginal<typeof import('@hackdevcode/dsh-browser-use-runtime/mcp')>(),
  mountSessionMcp: vi.fn(),
}))
vi.mock('../src/relay.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/relay.ts')>()
  return {
    ...original,
    // The person is waited for only a moment here.
    CdpRelay: class extends original.CdpRelay {
      constructor(...[endpoint, connect, options, refusal]: ConstructorParameters<typeof original.CdpRelay>) {
        super(endpoint, connect, { ...options, askMs: 60 }, refusal)
      }
    },
  }
})
afterEach(() => vi.clearAllMocks())

it('resolves the installed DevTools CLI and explicitly selects isolated headed or headless launch', () => {
  void Provider.apply(new Context(), Provider.Config({ mode: 'launch', executablePath: '/custom/chrome', toolCallTimeoutMs: 456 }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(existsSync(options.args[0]!)).toBe(true)
  expect(options).toMatchObject({ name: 'chrome-devtools-mcp', exclusive: false, command: process.execPath, toolCallTimeoutMs: 456 })
  expect(options.args.slice(1)).toEqual(['--no-usage-statistics', '--isolated', '--headless=true', '--executable-path', '/custom/chrome', '--screenshot-format', 'jpeg', '--screenshot-quality', '88', '--category-performance=false', '--category-emulation=false'])
  void Provider.apply(new Context(), Provider.Config({ mode: 'launch', headless: false }))
  expect(vi.mocked(mountSessionMcp).mock.calls[1]![1].args.slice(1)).toEqual(['--no-usage-statistics', '--isolated', '--headless=false', '--screenshot-format', 'jpeg', '--screenshot-quality', '88', '--category-performance=false', '--category-emulation=false'])
  expect('default' in Provider).toBe(false)
})

it('gives the server the Session folder and describes its file arguments in every mode', async () => {
  const contexts: Context[] = []
  for (const config of [
    { mode: 'launch' as const }, { mode: 'attach' as const, endpoint: 'http://127.0.0.1:9222' },
    { mode: 'connect' as const }, { mode: 'site' as const },
  ]) {
    const ctx = new Context()
    contexts.push(ctx)
    await Provider.apply(ctx, Provider.Config(config))
    expect(vi.mocked(mountSessionMcp).mock.calls.at(-1)![1].files).toEqual({
      folderOption: '--workspace',
      upload: { tool: 'upload_file', argument: 'filePaths' },
      writes: ['filePath', 'requestFilePath', 'responseFilePath', 'outputDirPath', 'saveAs'],
    })
  }
  expect(mountSessionMcp).toHaveBeenCalledTimes(4)
  await Promise.all(contexts.map(ctx => ctx.fiber.dispose()))
})

it.each([
  ['http://127.0.0.1:9222', '--browser-url'],
  ['wss://browser.example/devtools/browser/id', '--ws-endpoint'],
])('attaches to %s without passing launch flags', (endpoint, flag) => {
  void Provider.apply(new Context(), Provider.Config({ mode: 'attach', endpoint }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options.exclusive).toBe(true)
  expect(options.args.slice(1)).toEqual(['--no-usage-statistics', flag, endpoint, '--screenshot-format', 'jpeg', '--screenshot-quality', '88', '--category-performance=false', '--category-emulation=false'])
})

it('rejects trailing endpoint garbage before mounting any browser resources', () => {
  expect(() => { void Provider.apply(new Context(), Provider.Config({ mode: 'attach', endpoint: 'http://localhost trailing-junk' })) }).toThrow('browser endpoint')
  expect(mountSessionMcp).not.toHaveBeenCalled()
})

it('keeps one persistent profile with a chosen channel, size and vision tools when isolation is off', () => {
  void Provider.apply(new Context(), Provider.Config({
    mode: 'launch', headless: false, isolated: false, userDataDir: 'C:/profiles/agent', channel: 'beta', viewport: '1440x900',
    vision: true, screenshotMaxWidth: 1280,
  }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options.exclusive).toBe(false)
  expect(options.args.slice(1)).toEqual([
    '--no-usage-statistics', '--headless=false', '--user-data-dir', 'C:/profiles/agent', '--channel', 'beta',
    '--viewport', '1440x900', '--experimental-vision', '--screenshot-format', 'jpeg', '--screenshot-quality', '88', '--screenshot-max-width', '1280', '--category-performance=false', '--category-emulation=false',
  ])
})

it('connects concurrently to the running Chrome profile through one shared relay connection', async () => {
  const ctx = new Context()
  await Provider.apply(ctx, Provider.Config({ mode: 'connect', channel: 'stable', vision: true }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options.exclusive).toBe(false)
  expect(options.args.slice(1, 3)).toEqual(['--no-usage-statistics', '--ws-endpoint'])
  expect(options.args[3]).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[0-9a-f]{48}$/u)
  expect(options.args.slice(4)).toEqual(['--experimental-vision', '--screenshot-format', 'jpeg', '--screenshot-quality', '88', '--category-performance=false', '--category-emulation=false'])
  // Without a relay the server connects on its own, as before.
  expect(Provider.chromeArgs(Provider.Config({ mode: 'connect', channel: 'beta' }))).toEqual(
    ['--no-usage-statistics', '--auto-connect', '--channel', 'beta', '--screenshot-format', 'jpeg', '--screenshot-quality', '88', '--category-performance=false', '--category-emulation=false'])
  await ctx.fiber.dispose()
})

it('rejects an unknown channel and a malformed viewport', () => {
  expect(() => Provider.Config({ mode: 'connect', channel: 'nightly' } as never)).toThrow()
  expect(() => Provider.Config({ mode: 'launch', viewport: 'wide' } as never)).toThrow()
})

it('exposes performance and emulation tools only on request', () => {
  void Provider.apply(new Context(), Provider.Config({ mode: 'launch', performanceTools: true, emulationTools: true }))
  const args = vi.mocked(mountSessionMcp).mock.calls[0]![1].args
  expect(args).not.toContain('--category-performance=false')
  expect(args).not.toContain('--category-emulation=false')
})

it('falls back to a persistent launch in site mode when no website profile session exists', async () => {
  const ctx = new Context()
  await Provider.apply(ctx, Provider.Config({
    mode: 'site', headless: false, isolated: false, vision: true, screenshotMaxWidth: 1280,
  }))
  const options = vi.mocked(mountSessionMcp).mock.calls.at(-1)![1]
  expect(options.exclusive).toBe(false)
  expect(options.resolveArgs).toBeTypeOf('function')
  const args = await options.resolveArgs!({} as Agent)
  expect(args.slice(1)).toEqual([
    '--no-usage-statistics', '--headless=false', '--experimental-vision', '--screenshot-format', 'jpeg', '--screenshot-quality', '88', '--screenshot-max-width', '1280',
    '--category-performance=false', '--category-emulation=false',
  ])
})

// macOS keeps Chrome's folder under the home directory, which the test cannot point elsewhere.
it.skipIf(process.platform === 'darwin')('uses the person\'s running Chrome through the shared relay for every Session', async () => {
  // A Chrome user data folder whose DevToolsActivePort names a port that answers, as a running Chrome writes it.
  const home = mkdtempSync(join(tmpdir(), 'hackdev-chrome-home-'))
  const userData = process.platform === 'win32' ? join(home, 'Google', 'Chrome', 'User Data') : join(home, 'google-chrome')
  mkdirSync(userData, { recursive: true })
  const server = createServer(() => {})
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const saved = { LOCALAPPDATA: process.env['LOCALAPPDATA'], XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'] }
  process.env['LOCALAPPDATA'] = home
  process.env['XDG_CONFIG_HOME'] = home
  const ctx = new Context()
  try {
    await Provider.apply(ctx, Provider.Config({ mode: 'site', headless: false, isolated: false, preferRunningChrome: true }))
    const options = vi.mocked(mountSessionMcp).mock.calls.at(-1)![1]
    // The server is given the shared connection at once; which browser it reaches is decided when a tool needs one.
    const agent = {} as Agent
    expect((await options.resolveArgs!(agent)).slice(1)[1]).toBe('--ws-endpoint')
    expect(options).toMatchObject({ reconnect: true, beforeCall: expect.any(Function) as unknown })
    writeFileSync(join(userData, 'DevToolsActivePort'), `${String((server.address() as { port: number }).port)}\n/devtools/browser/abc\n`)
    const args = (await options.resolveArgs!(agent)).slice(1)
    expect(args[1]).toBe('--ws-endpoint')
    expect(args[2]).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[0-9a-f]+\?client=\w+$/u)
    // Every Session shares the one relay, so Chrome asks the person once; a server started again is known by its name.
    expect((await options.resolveArgs!(agent)).slice(1)[2]).toBe(args[2])
    const other = (await options.resolveArgs!({} as Agent)).slice(1)[2]
    expect(other).not.toBe(args[2])
    expect(other?.split('?')[0]).toBe(args[2]?.split('?')[0])
  } finally {
    await ctx.fiber.dispose()
    process.env['LOCALAPPDATA'] = saved.LOCALAPPDATA
    process.env['XDG_CONFIG_HOME'] = saved.XDG_CONFIG_HOME
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(home, { recursive: true, force: true })
  }
})

// macOS keeps Chrome's folder under the home directory, which the test cannot point elsewhere.
describe.skipIf(process.platform === 'darwin')('browser calls beside the person\'s Chrome', () => {
  /** The provider between the person's Chrome, which asks, and a website browser in place of one started here. */
  async function shared() {
    const home = mkdtempSync(join(tmpdir(), 'hackdev-beside-'))
    const userData = process.platform === 'win32' ? join(home, 'Google', 'Chrome', 'User Data') : join(home, 'google-chrome')
    mkdirSync(userData, { recursive: true })
    vi.stubEnv('LOCALAPPDATA', home)
    vi.stubEnv('XDG_CONFIG_HOME', home)
    const own = await testBrowser(true, 'own'), other = await testBrowser(false, 'other')
    writeFileSync(join(userData, 'DevToolsActivePort'), `${String(own.port)}\n/devtools/browser/own\n`)
    let pages = 0
    for (const browser of [own, other]) browser.reply = ({ method, params }) => {
      if (method !== 'Target.createTarget') return {}
      const targetId = `P${String(++pages)}`
      browser.event({ method: 'Target.targetCreated', params: { targetInfo: { targetId, type: 'page', url: params?.['url'] } } })
      return { targetId }
    }
    const ctx = new Context()
    ctx.provide('mcpDirectory', { sites: async () => [], siteEndpoint: async () => `http://127.0.0.1:${String(other.port)}` } as never)
    await Provider.apply(ctx, Provider.Config({ mode: 'site', site: 'work', preferRunningChrome: true }))
    const options = vi.mocked(mountSessionMcp).mock.calls.at(-1)![1]
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await own.close()
      await other.close()
      vi.unstubAllEnvs()
      rmSync(home, { recursive: true, force: true })
    })
    const agent = (status = 'running') => {
      const one = { status } as unknown as Agent
      return {
        one,
        call: (tool: string) => options.beforeCall!(one, tool, new AbortController().signal),
        /** The Agent's server, which opens a page in the browser of the moment. */
        open: async (url: string) => {
          const client = await testClient((await options.resolveArgs!(one)).slice(1)[2]!)
          await client.ask('Target.createTarget', { url })
          return client
        },
      }
    }
    const allow = async () => {
      own.allow()
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return { own, other, agent, allow, options }
  }

  it('goes on in the other browser when nobody answers, and says so once', async () => {
    const { own, agent } = await shared()
    const one = agent()
    expect(await one.call('new_page')).toContain('signed in to the website')
    expect(await one.call('click')).toBeUndefined()
    expect(await one.call('new_page')).toBeUndefined()
    expect(await one.call('list_pages')).toMatch(/^Browser: /u)
    expect(own.asked()).toBe(1)
  })

  it('leaves a running job where it is when the person allows their Chrome, and begins the next one there', async () => {
    const { own, agent, allow, options } = await shared()
    const job = agent(), next = agent()
    await job.call('new_page')
    const pages = await job.open('https://a.example/form')
    await allow()
    expect(await job.call('new_page')).toContain('close them all with close_page')
    expect(await job.call('new_page')).toBeUndefined()
    expect(await next.call('new_page')).toContain('signed in to the website')
    expect(pages.isOpen()).toBe(true)
    // The job ended, and the next one has nothing open yet.
    options.released!(job.one)
    expect(await next.call('new_page')).toContain('work in the person\'s own Chrome')
    expect(own.asked()).toBe(1)
  })

  it('keeps the browser for a job that begins in the moment another Agent would move', async () => {
    const { own, other, agent, allow } = await shared()
    const mover = agent(), job = agent()
    await mover.call('new_page')
    await allow()
    // The person's Chrome takes a moment to answer, and the job begins to work meanwhile.
    const answer = own.reply
    let late: (() => void) | undefined
    own.reply = (command) => {
      if (command.method !== 'Browser.getVersion') return answer(command)
      late = () => { own.event({ id: command.id, result: {} }) }
      return undefined
    }
    const moving = mover.call('new_page')
    await expect.poll(() => late).toBeDefined()
    expect(await job.call('new_page')).toContain('signed in to the website')
    const pages = await job.open('https://a.example/form')
    late!()
    await moving
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(pages.isOpen()).toBe(true)
    expect(await job.call('click')).toBeUndefined()
    expect(other.asked()).toBe(1)
  })

  it('does not hold on to the other browser for an Agent that rests', async () => {
    const { agent, allow } = await shared()
    const resting = agent('idle'), next = agent()
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    await resting.call('click')
    await allow()
    expect(await next.call('list_pages')).toContain('signed in to the website')
    vi.setSystemTime(Date.now() + 11 * 60_000)
    expect(await next.call('list_pages')).toContain('work in the person\'s own Chrome')
  })

  it('lets nothing act on an old page after the browser changed, and names the lost pages', async () => {
    const { other, agent } = await shared()
    const job = agent()
    await job.call('new_page')
    await job.open('https://a.example/form')
    other.drop()
    await new Promise(resolve => setTimeout(resolve, 50))
    for (const tool of ['click_at', 'press_key', 'select_page']) {
      await expect(job.call(tool)).rejects.toThrow(/Nothing was done.*https:\/\/a\.example\/form.*Begin with new_page or list_pages/u)
      if (tool !== 'select_page') continue
      // What was on its way is still worth asking for.
      expect(await job.call('downloads')).toBeUndefined()
    }
    await job.call('list_pages')
    expect(await job.call('click')).toBeUndefined()
  })
})

it('attaches site mode to the website session named in its settings', async () => {
  const ctx = new Context()
  const sites = [
    { id: 'plain', enabled: true },
    { id: 'work', enabled: true, profile: { kind: 'chrome', directory: 'Default', name: 'Work' } },
  ]
  const endpoint = vi.fn(async (id: string) => {
    expect(id).toBe('work')
    return 'http://127.0.0.1:4567/secret/work'
  })
  ctx.provide('mcpDirectory', { sites: async () => sites, siteEndpoint: endpoint } as never)
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
    webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/browser/abc',
  }), { status: 200, headers: { 'content-type': 'application/json' } }))
  try {
    await Provider.apply(ctx, Provider.Config({
      mode: 'site', site: 'work', headless: false, vision: true, screenshotMaxWidth: 1280,
    }))
    const options = vi.mocked(mountSessionMcp).mock.calls.at(-1)![1]
    const args = await options.resolveArgs!({} as Agent)
    expect(endpoint).toHaveBeenCalledWith('work')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [versionUrl, init] = fetchMock.mock.calls[0]!
    expect(versionUrl).toBe('http://127.0.0.1:4567/secret/work/json/version')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(args.slice(1)).toEqual([
      '--no-usage-statistics', '--ws-endpoint', 'ws://127.0.0.1:9999/devtools/browser/abc', '--experimental-vision', '--screenshot-format', 'jpeg', '--screenshot-quality', '88', '--screenshot-max-width', '1280',
      '--category-performance=false', '--category-emulation=false',
    ])
  } finally {
    fetchMock.mockRestore()
  }
})

it('never takes a signed-in website browser by itself, so no task lands in an account it has nothing to do with', async () => {
  const ctx = new Context()
  const siteEndpoint = vi.fn(async () => 'http://127.0.0.1:4567/secret/bank')
  ctx.provide('mcpDirectory', {
    sites: async () => [{ id: 'bank', enabled: true, profile: { kind: 'chrome', directory: 'Default', name: 'Bank' } }], siteEndpoint,
  } as never)
  await Provider.apply(ctx, Provider.Config({ mode: 'site', headless: false }))
  const args = await vi.mocked(mountSessionMcp).mock.calls.at(-1)![1].resolveArgs!({} as Agent)
  expect(args).not.toContain('--ws-endpoint')
  expect(siteEndpoint).not.toHaveBeenCalled()
})

it('requires an explicitly selected website session to exist and rejects a non-WebSocket version response', async () => {
  const ctx = new Context()
  const siteEndpoint = vi.fn(async () => {
    throw new Error('no website session has the id "missing"')
  })
  ctx.provide('mcpDirectory', { sites: async () => [], siteEndpoint } as never)
  await Provider.apply(ctx, Provider.Config({ mode: 'site', site: 'missing' }))
  const options = vi.mocked(mountSessionMcp).mock.calls.at(-1)![1]
  await expect(options.resolveArgs!({} as Agent)).rejects.toThrow('browser-use: could not attach to website session "missing": no website session has the id "missing"')

  const endpoint = vi.fn(async () => 'http://127.0.0.1:4567/secret/work')
  const second = new Context()
  second.provide('mcpDirectory', { sites: async () => [], siteEndpoint: endpoint } as never)
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
    webSocketDebuggerUrl: 'http://not-a-websocket',
  }), { status: 200, headers: { 'content-type': 'application/json' } }))
  try {
    await Provider.apply(second, Provider.Config({ mode: 'site', site: 'work' }))
    const latest = vi.mocked(mountSessionMcp).mock.calls.at(-1)![1]
    await expect(latest.resolveArgs!({} as Agent)).rejects.toThrow('did not return a valid browser WebSocket URL')
  } finally {
    fetchMock.mockRestore()
  }
})

it('validates site mode defaults and identifiers', () => {
  expect(Provider.Config({ mode: 'site' })).toMatchObject({ mode: 'site', headless: true })
  expect(() => Provider.Config({ mode: 'site', site: 'Bad Id' } as never)).toThrow()
  expect(Provider.Config({ mode: 'site', site: 'work', headless: false, isolated: false })).toMatchObject({
    mode: 'site', site: 'work', headless: false, isolated: false,
  })
})

it('recognizes a request for work in the browser, and leaves other work alone', () => {
  for (const text of [
    'Open my Chrome and read the mail', 'use the real browser for this', 'log in to my github account', 'sign in to example.com and download the bill',
    'go to https://example.com/a', 'summarize the page that is open', 'download the March bill from my bank account', 'download the report from example.com',
  ]) expect(Provider.asksForBrowser(text), text).toBe(true)
  for (const text of [
    'fix the login page of this project', 'write a website for my school', 'the API lives at https://example.com/api', 'explain how a browser parses HTML', 'add a download button to the page',
  ]) expect(Provider.asksForBrowser(text), text).toBe(false)
})
