import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context, Service } from '@hackdevcode/cordis'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SkillRegistry from '@hackdevcode/dsh-skill'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import * as Directory from '../src/index.ts'
import { ConnectorAuth } from '../src/oauth.ts'
import type { AppEntry, AuthRunner, ConnectorGrant, CustomServer, DevToolsCall, GrantStore, InstalledApp, ServerChoice, SiteBrowser, SiteEntry } from '../src/index.ts'
import { fakeBrowser } from './fake-browser.ts'

const { CONNECTORS, DIRECTORY, OAUTH_CALLBACK_PATH, customConfig } = Directory

/** The parts of a session's agent an App Control builder uses. */
interface FakeAgent {
  id: string
  session: { id: string }
  followup(message: { content: readonly { type: string; text?: string }[] }): void
  steer(message: { content: readonly { type: string; text?: string }[] }): void
}

function textOf(message: { content: readonly { type: string; text?: string }[] }): string {
  return message.content.map(block => block.text ?? '').join('')
}

/** An authorization flow that hands out a link first and tokens once a code arrives. */
const fakeRunner: AuthRunner = async (provider, options) => {
  if (options.authorizationCode === undefined) {
    if (await provider.tokens() !== undefined) return 'AUTHORIZED'
    if (await provider.clientInformation() === undefined) {
      await provider.saveClientInformation?.({ client_id: 'client-1', redirect_uris: [String(provider.redirectUrl)] })
    }
    await provider.saveCodeVerifier('verifier')
    const state = await provider.state?.()
    await provider.redirectToAuthorization(new URL(`https://auth.example.test/authorize?state=${state ?? ''}`))
    return 'REDIRECT'
  }
  if (options.authorizationCode !== 'good' || await provider.codeVerifier() !== 'verifier') return 'REDIRECT'
  await provider.saveTokens({ access_token: 'token-1', token_type: 'Bearer' })
  return 'AUTHORIZED'
}

function memoryStore(): GrantStore & { grants: Map<string, ConnectorGrant> } {
  const grants = new Map<string, ConnectorGrant>()
  return {
    grants,
    read: id => Promise.resolve(grants.get(id)),
    write: (id, change) => { grants.set(id, change(grants.get(id))); return Promise.resolve() },
    remove: (id) => { grants.delete(id); return Promise.resolve() },
  }
}

describe('ConnectorAuth', () => {
  it('carries a sign-in from the authorization link to stored tokens', async () => {
    const store = memoryStore()
    const changed: string[] = []
    const auth = new ConnectorAuth(store, () => 'http://127.0.0.1:3080/mcp/oauth/callback', id => changed.push(id), fakeRunner)
    expect(await auth.signedIn('notion')).toBe(false)
    const { authorizeUrl } = await auth.begin('notion', 'https://mcp.example.test/mcp')
    const state = new URL(authorizeUrl!).searchParams.get('state')!
    expect(state.length).toBeGreaterThan(20)
    await expect(auth.finish('someone-else', 'good')).rejects.toThrow('no longer valid')
    expect(await auth.finish(state, 'good')).toBe('notion')
    expect(await auth.signedIn('notion')).toBe(true)
    expect(changed).toEqual(['notion'])
    expect(store.grants.get('notion')).toMatchObject({ client: { client_id: 'client-1' }, tokens: { access_token: 'token-1' } })
    // The link is spent: the same state cannot finish twice.
    await expect(auth.finish(state, 'good')).rejects.toThrow('no longer valid')
    expect(await auth.begin('notion', 'https://mcp.example.test/mcp')).toEqual({})
    await auth.forget('notion')
    expect(await auth.signedIn('notion')).toBe(false)
  })

  it('rejects a refused code, a verifier from another attempt and a missing Web UI', async () => {
    const auth = new ConnectorAuth(memoryStore(), () => 'http://127.0.0.1:3080/mcp/oauth/callback', () => {}, fakeRunner)
    const { authorizeUrl } = await auth.begin('linear', 'https://mcp.example.test/mcp')
    await expect(auth.finish(new URL(authorizeUrl!).searchParams.get('state')!, 'bad')).rejects.toThrow('did not accept')
    expect(() => auth.provider('linear').codeVerifier()).toThrow('not started here')
    expect(auth.provider('linear').clientMetadata).toMatchObject({ token_endpoint_auth_method: 'none', response_types: ['code'] })
    const silent = new ConnectorAuth(memoryStore(), () => 'http://127.0.0.1:3080/cb', () => {}, () => Promise.resolve('REDIRECT'))
    await expect(silent.begin('linear', 'https://mcp.example.test/mcp')).rejects.toThrow('did not give an authorization link')
    const headless = new ConnectorAuth(memoryStore(), () => undefined, () => {}, fakeRunner)
    await expect(headless.begin('linear', 'https://mcp.example.test/mcp')).rejects.toThrow('needs the Web UI')
  })

  it('does not reuse a client registered for another callback address', async () => {
    const store = memoryStore()
    let origin = 'http://127.0.0.1:3080'
    const auth = new ConnectorAuth(store, () => `${origin}/cb`, () => {}, fakeRunner)
    await auth.begin('sentry', 'https://mcp.example.test/mcp')
    expect(await auth.provider('sentry').clientInformation()).toMatchObject({ client_id: 'client-1' })
    origin = 'http://127.0.0.1:4000'
    expect(await auth.provider('sentry').clientInformation()).toBeUndefined()
  })

  it('signs in with a client the person registered, without dynamic registration, at any callback address', async () => {
    const store = memoryStore()
    let origin = 'http://127.0.0.1:3080'
    const auth = new ConnectorAuth(store, () => `${origin}/cb`, () => {}, fakeRunner)
    const { authorizeUrl } = await auth.begin('acme', 'https://mcp.example.test/mcp', { clientId: ' my-app ', clientSecret: 's3cret' })
    // fakeRunner registers client-1 only when no client is known; the pre-registered one is used instead.
    expect(store.grants.get('acme')).toMatchObject({ client: { client_id: 'my-app', client_secret: 's3cret' }, preRegistered: true })
    await auth.finish(new URL(authorizeUrl!).searchParams.get('state')!, 'good')
    expect(store.grants.get('acme')).toMatchObject({ client: { client_id: 'my-app' }, preRegistered: true, tokens: { access_token: 'token-1' } })
    origin = 'http://127.0.0.1:4000'
    expect(await auth.provider('acme').clientInformation()).toMatchObject({ client_id: 'my-app' })

    // The same client again keeps the tokens; another client drops them.
    expect(await auth.begin('acme', 'https://mcp.example.test/mcp', { clientId: 'my-app', clientSecret: 's3cret' })).toEqual({})
    await auth.begin('acme', 'https://mcp.example.test/mcp', { clientId: 'other-app' })
    expect(store.grants.get('acme')?.tokens).toBeUndefined()
    expect(store.grants.get('acme')?.client).toEqual({ client_id: 'other-app' })
    await expect(auth.begin('acme', 'https://mcp.example.test/mcp', { clientId: '  ' })).rejects.toThrow('needs its client id')
  })
})

describe('customConfig', () => {
  it('builds a local or a remote client, and says what is missing', () => {
    expect(customConfig('mine', { enabled: true, title: 'Mine', command: 'node', args: ['server.js'], env: { A: 'b' } })).toMatchObject({
      config: { transport: 'stdio', serverName: 'mine', command: 'node', args: ['server.js'], env: { A: 'b' }, toolGroup: { name: 'mcp-mine' } },
    })
    expect(customConfig('far', { enabled: true, url: 'https://example.test/mcp', headers: { 'X-Key': 'k' } })).toMatchObject({
      config: { transport: 'streamable-http', serverName: 'far', url: 'https://example.test/mcp', headers: { 'X-Key': 'k' } },
    })
    expect(customConfig('far', { enabled: true, url: 'file:///etc/passwd' })).toEqual({ note: 'the address is not an http or https URL' })
    expect(customConfig('none', { enabled: true, command: ' ' })).toEqual({ note: 'needs a command or an address' })
  })
})

describe('the mcpDirectory service', () => {
  interface Start {
    servers?: Record<string, ServerChoice>
    custom?: Record<string, CustomServer>
    connectors?: Record<string, { enabled: boolean; title?: string; url: string }>
    sites?: Record<string, SiteEntry>
    apps?: Record<string, AppEntry>
    /** The installed apps App Control lists. */
    installed?: InstalledApp[]
    webServer?: boolean
    /** Provide the session services an App Control builder session needs. */
    builder?: boolean
    /** Milliseconds before connected apps are checked for updates; off when unset. */
    checkDelay?: number
    /** Most builder sessions at once. */
    maxBuilders?: number
    /** The browser website sessions find; none when null. */
    browser?: SiteBrowser | null
    /** How the fake browser behaves when started. */
    browserBehaviour?: 'answer' | 'exit'
    skills?: boolean
  }

  async function mount(start: Start = {}) {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    const state = {
      servers: start.servers ?? {}, custom: start.custom ?? {}, connectors: start.connectors ?? {},
      sites: start.sites ?? {}, apps: start.apps ?? {},
    }
    const home = await mkdtemp(join(tmpdir(), 'hackdev-directory-'))
    onTestFinished(() => rm(home, { recursive: true, force: true }))
    const browser = fakeBrowser(start.browserBehaviour ?? 'answer')
    const devToolsCalls: { method: string; params?: Record<string, unknown> }[] = []
    const browserDevTools: DevToolsCall = (_url, method, params) => {
      devToolsCalls.push({ method, ...params === undefined ? {} : { params } })
      if (method === 'Browser.close') void browser.quit()
      return Promise.resolve(method === 'Target.createTarget' ? { targetId: `T${String(devToolsCalls.length)}` } : {})
    }
    if (start.skills === true) await ctx.plugin(SkillRegistry)
    const updates: object[] = []
    class Settings extends Service {
      constructor(inner: Context) { super(inner, 'settings') }
      update(_ns: string, patch: object) { updates.push(patch); Object.assign(state, patch); return Promise.resolve() }
    }
    await ctx.plugin(Settings)
    const stored = new Map<string, string>()
    const records = new Map<string, { kind: string; payload: unknown }>()
    class Credentials extends Service {
      constructor(inner: Context) { super(inner, 'credentials') }
      set(ref: string, value: string) { stored.set(ref, value); return Promise.resolve() }
      resolve(ref: string) { const value = stored.get(ref); return Promise.resolve(value === undefined ? undefined : { value, source: 'file' }) }
      readRecord(key: string) { return Promise.resolve(records.get(key)) }
      async modifyRecord(key: string, change: (current: unknown) => Promise<{ kind: string; payload: unknown } | undefined>) {
        const next = await change(records.get(key))
        if (next === undefined) records.delete(key)
        else records.set(key, next)
      }
      deleteRecord(key: string) { records.delete(key); return Promise.resolve() }
    }
    await ctx.plugin(Credentials)
    const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => unknown>()
    const routeAuth = new Map<string, string | undefined>()
    if (start.webServer !== false) {
      class WebServer extends Service {
        constructor(inner: Context) { super(inner, 'webServer') }
        getOrigin() { return 'http://127.0.0.1:3080' }
        register(route: { path: string; auth?: string; handler: (req: IncomingMessage, res: ServerResponse) => unknown }) {
          routes.set(route.path, route.handler)
          routeAuth.set(route.path, route.auth)
          return () => { routes.delete(route.path) }
        }
      }
      await ctx.plugin(WebServer)
    }
    let changes = 0
    ctx.on('mcp-directory/changed', () => { changes += 1 })
    const builder = {
      prompts: [] as string[], steers: [] as string[], titles: [] as string[], agents: [] as FakeAgent[], workspaces: [] as string[],
    }
    if (start.builder === true) {
      ctx.provide('workspaceRegistry', {
        resolveByPath: () => Promise.resolve(undefined),
        create: (path: string) => { builder.workspaces.push(path); return Promise.resolve({ id: 'ws-apps', path }) },
      })
      ctx.provide('sessionController', {
        create: () => Promise.resolve({ sessionId: `builder-${String(builder.agents.length + 1)}` }),
        resolveAgent: (sessionId: string) => {
          const agent: FakeAgent = {
            id: sessionId, session: { id: sessionId },
            followup: (message) => { builder.prompts.push(textOf(message)) },
            steer: (message) => { builder.steers.push(textOf(message)) },
          }
          builder.agents.push(agent)
          return Promise.resolve({ agent })
        },
      })
      ctx.provide('sessionTitle', { rename: (_session: unknown, title: string) => { builder.titles.push(title) } })
    }
    const fiber = ctx.plugin({
      name: 'mcp-directory-test',
      inject: Directory.inject,
      apply: (inner: Context) => {
        Object.defineProperty(inner.fiber, 'entry', { value: { options: { id: 'mcp-directory' } } })
        return Directory.apply(inner, {
          servers: { get: () => state.servers }, custom: { get: () => state.custom }, connectors: { get: () => state.connectors },
          sites: { get: () => state.sites },
          apps: { get: () => state.apps },
          appLister: () => Promise.resolve(start.installed ?? []),
          appCheckDelayMs: start.checkDelay ?? 0,
          appCheckIntervalMs: start.checkDelay,
          appMaxBuilders: start.maxBuilders,
          authRunner: fakeRunner,
          home,
          browserFinder: () => start.browser === null ? undefined : start.browser ?? { path: '/opt/chrome', channel: 'chrome' },
          browserLauncher: browser.launcher,
          browserDevTools,
          browserHeadless: () => false,
          browserStartTimeoutMs: 3_000,
        })
      },
    })
    await fiber
    /** Calls the sign-in callback the way the browser would and returns what it answered. */
    const callback = async (url: string, method = 'GET') => {
      let status = 0
      let body = ''
      const res = { writeHead: (code: number) => { status = code }, end: (text: string) => { body = text } } as unknown as ServerResponse
      await routes.get(OAUTH_CALLBACK_PATH)?.({ url, method } as IncomingMessage, res)
      return { status, body }
    }
    return { ctx, fiber, control: ctx.get('mcpDirectory')!, state, updates, stored, records, routes, routeAuth, callback, changes: () => changes, home, browser, devToolsCalls, builder }
  }

  it('lists directory servers and the person\'s own with their state', async () => {
    const { control, stored } = await mount({
      servers: { github: { enabled: true }, filesystem: { enabled: false, roots: ['/work'] } },
      custom: { mine: { enabled: false, title: 'Mine', command: 'node', args: ['server.js'] }, far: { enabled: false, url: 'https://example.test/mcp' } },
    })
    const rows = await control.servers()
    expect(rows).toHaveLength(DIRECTORY.length + 2)
    expect(rows.find(row => row.id === 'github')).toMatchObject({
      enabled: true, custom: false, note: 'needs GITHUB_PERSONAL_ACCESS_TOKEN', requires: [{ name: 'GITHUB_PERSONAL_ACCESS_TOKEN', set: false }],
    })
    expect(rows.find(row => row.id === 'filesystem')).toMatchObject({ enabled: false, opensFolders: true, roots: ['/work'] })
    expect(rows.find(row => row.id === 'mine')).toMatchObject({ custom: true, title: 'Mine', command: 'node server.js', url: '' })
    expect(rows.find(row => row.id === 'far')).toMatchObject({ custom: true, title: 'far', command: '', url: 'https://example.test/mcp' })
    stored.set('GITHUB_PERSONAL_ACCESS_TOKEN', 'x')
    expect((await control.servers()).find(row => row.id === 'github')?.requires[0]?.set).toBe(true)
  })

  it('turns servers on and off, keeping keys in the credential store', async () => {
    const { control, updates, stored, state } = await mount({ custom: { mine: { enabled: false, command: 'node' } } })
    await control.setServer('brave-search', { enabled: false })
    expect(updates).toEqual([])
    await expect(control.setServer('brave-search', { enabled: true, keys: { OTHER: 'x' } })).rejects.toThrow('does not use a key named OTHER')
    // A blank key is left alone; a server whose key is missing is on and says what it needs.
    await control.setServer('brave-search', { enabled: true, keys: { BRAVE_API_KEY: ' ' } })
    expect(stored.size).toBe(0)
    expect(updates).toEqual([{ servers: { 'brave-search': { enabled: true } } }])
    await control.setServer('brave-search', { enabled: false })
    expect(state.servers).toEqual({ 'brave-search': { enabled: false } })
    await control.setServer('filesystem', { enabled: false, roots: ['/a'] })
    expect(state.servers).not.toHaveProperty('filesystem')
    await control.setServer('mine', { enabled: false })
    expect(state.custom).toEqual({ mine: { enabled: false, command: 'node' } })
    await expect(control.setServer('nothing', { enabled: true })).rejects.toThrow('no server has the id "nothing"')
  })

  it('saves and removes the person\'s own servers, refusing bad ids and incomplete servers', async () => {
    const { control, state } = await mount({ connectors: { taken: { enabled: false, url: 'https://example.test/mcp' } } })
    await expect(control.saveCustom('Bad Id', { enabled: false, command: 'node' })).rejects.toThrow('lowercase letters')
    await expect(control.saveCustom('github', { enabled: false, command: 'node' })).rejects.toThrow('directory server')
    await expect(control.saveCustom('taken', { enabled: false, command: 'node' })).rejects.toThrow('already used by a connector')
    await expect(control.saveCustom('mine', { enabled: false })).rejects.toThrow('needs a command or an address')
    await control.saveCustom('mine', { enabled: false, command: 'node', args: ['s.js'] })
    expect(state.custom).toEqual({ mine: { enabled: false, command: 'node', args: ['s.js'] } })
    await control.removeCustom('mine')
    expect(state.custom).toEqual({})
  })

  it('adds a connector, signs in through the browser callback and signs out again', async () => {
    const { ctx, control, state, records, callback, changes } = await mount({ custom: { used: { enabled: false, command: 'node' } } })
    expect((await control.connectors()).map(row => row.id)).toEqual(CONNECTORS.map(connector => connector.id))
    await expect(control.connect({ id: 'used', url: 'https://example.test/mcp' })).rejects.toThrow('already used by a server')
    await expect(control.connect({ id: 'mine' })).rejects.toThrow('http or https address')
    await expect(control.connect({ id: 'mine', url: 'ftp://example.test' })).rejects.toThrow('http or https address')

    // The connector is added switched off here so the test never opens a connection to the real service.
    const { authorizeUrl } = await control.connect({ id: 'mine', url: 'https://example.test/mcp', title: 'Mine' })
    expect(state.connectors).toEqual({ mine: { enabled: true, title: 'Mine', url: 'https://example.test/mcp' } })
    state.connectors = { mine: { enabled: false, title: 'Mine', url: 'https://example.test/mcp' } }
    expect((await control.connectors()).at(-1)).toMatchObject({ id: 'mine', title: 'Mine', custom: true, added: true, signedIn: false })
    expect(ctx.get('mcpAuth')?.provider('mine')).toBeDefined()
    expect(ctx.get('mcpAuth')?.provider('notion')).toBeUndefined()

    expect(await callback('/mcp/oauth/callback?state=x')).toMatchObject({ status: 400 })
    expect(await callback('/mcp/oauth/callback?state=nope&code=good')).toMatchObject({ status: 400 })
    const state1 = new URL(authorizeUrl!).searchParams.get('state')!
    expect(await callback(`/mcp/oauth/callback?state=${state1}&code=good`, 'POST')).toMatchObject({ status: 400 })
    const before = changes()
    const done = await callback(`/mcp/oauth/callback?state=${state1}&code=good`)
    expect(done.status).toBe(200)
    expect(done.body).toContain('Connected')
    expect(done.body).not.toContain(state1)
    expect(records.get('mcp-directory/mine')).toMatchObject({ kind: 'grant', payload: { tokens: { access_token: 'token-1' } } })
    expect((await control.connectors()).at(-1)).toMatchObject({ signedIn: true })
    await expect.poll(changes).toBeGreaterThan(before)

    await control.disconnect('mine')
    expect(records.has('mcp-directory/mine')).toBe(false)
    expect(state.connectors).toEqual({})
  })

  it('adds a catalog connector by id alone', async () => {
    const { control, state } = await mount()
    const { authorizeUrl } = await control.connect({ id: 'notion' })
    expect(authorizeUrl).toContain('https://auth.example.test/authorize')
    expect(state.connectors).toEqual({ notion: { enabled: true, title: 'Notion', url: CONNECTORS.find(connector => connector.id === 'notion')!.url } })
    state.connectors = {}
  })

  it('cannot sign in without the Web UI', async () => {
    const { control, routes } = await mount({ webServer: false })
    expect(routes.size).toBe(0)
    await expect(control.connect({ id: 'mine', url: 'https://example.test/mcp' })).rejects.toThrow('needs the Web UI')
  })

  it('lists directory skills and refuses unknown ones', async () => {
    const { control } = await mount()
    const skills = await control.skills()
    expect(skills.length).toBeGreaterThan(0)
    expect(skills[0]).toMatchObject({ id: 'code-review', state: 'builtin' })
    expect(skills.at(-1)?.id).toEqual(expect.any(String))
    expect(skills.at(-1)?.state).toMatch(/^(directory|other|no)$/u)
    // A built-in skill needs no install and cannot be removed.
    await expect(control.installSkill('code-review')).rejects.toThrow('no directory skill')
    await expect(control.installSkill('nothing')).rejects.toThrow('no directory skill')
    await expect(control.removeSkill('nothing')).rejects.toThrow('no directory skill')
  })

  it('adds a website session: starts its browser on its own profile at the sign-in page, and reuses that browser', async () => {
    const { control, state, browser, devToolsCalls, home, updates } = await mount()
    expect(await control.sites()).toEqual([])
    const { id } = await control.addSite({ url: 'www.reddit.com/login', title: 'Reddit' })
    expect(id).toBe('reddit')
    const profile = join(home, 'site-sessions', 'reddit', 'profile')
    // The browser starts in the background so the person sees the window without waiting on its DevTools.
    await expect.poll(() => browser.launches.length).toBe(1)
    expect(browser.launches).toEqual([{
      path: '/opt/chrome', args: Directory.siteBrowserArgs(profile, 'https://www.reddit.com/login'), logFile: join(home, 'site-sessions', 'reddit', 'browser.log'),
    }])
    expect((await stat(profile)).isDirectory()).toBe(true)
    expect(state.sites).toEqual({ reddit: { enabled: true, title: 'Reddit', url: 'https://www.reddit.com/login' } })
    expect(updates.at(-1)).toEqual({ sites: state.sites })
    expect(await control.sites()).toEqual([{
      id: 'reddit', title: 'Reddit', url: 'https://www.reddit.com/login', host: 'www.reddit.com', enabled: true, note: '', playbook: false,
    }])
    // Signing in again reuses the session and its running browser: a new window, no second browser on the profile.
    await expect.poll(() => browser.up()).toBe(true)
    expect((await control.addSite({ url: 'https://reddit.com' })).id).toBe('reddit')
    await control.openSite('reddit')
    expect(browser.launches).toHaveLength(1)
    expect(devToolsCalls.filter(call => call.method === 'Target.createTarget').map(call => call.params)).toEqual([
      { url: 'https://reddit.com/', newWindow: true }, { url: 'https://reddit.com/', newWindow: true },
    ])
  })

  it('checks a website session: starts its browser, and says why when it cannot', async () => {
    const { ctx, browser } = await mount({ sites: { reddit: { enabled: true, url: 'https://www.reddit.com/' }, off: { enabled: false, url: 'https://off.example.com/' } } })
    const run = async (args: Record<string, unknown>) => {
      const result = await executeToolFixture(ctx, { name: 'site_connector', callId: ToolCallId('c3'), arguments: args, signal: new AbortController().signal })
      return { isError: result.isError, text: result.content.map(block => block.type === 'text' ? block.text : '').join('') }
    }
    expect(await run({ action: 'check', id: 'reddit' })).toMatchObject({ isError: false, text: expect.stringMatching(/^The browser of reddit is running \(Chrome\/142\.0\.0\.0, DevTools on 127\.0\.0\.1:\d+\)\./u) as string })
    expect(browser.launches[0]!.args.at(-1)).toBe('https://www.reddit.com/')
    expect(await run({ action: 'check', id: 'off' })).toMatchObject({ isError: true, text: expect.stringContaining('turned off') as string })
    const broken = await mount({ sites: { reddit: { enabled: true, url: 'https://www.reddit.com/' } }, browserBehaviour: 'exit' })
    const result = await executeToolFixture(broken.ctx, { name: 'site_connector', callId: ToolCallId('c4'), arguments: { action: 'check', id: 'reddit' }, signal: new AbortController().signal })
    expect(result.isError).toBe(true)
    expect((await broken.control.sites())[0]!.note).toContain('before opening its DevTools port')
  })

  it('refuses a link that is not a website and a session without a browser', async () => {
    const { control } = await mount()
    await expect(control.addSite({ url: 'not a link' })).rejects.toThrow('enter the website')
    await expect(control.addSite({ url: 'file:///etc/passwd' })).rejects.toThrow('enter the website')
    await expect(control.openSite('nothing')).rejects.toThrow('no website session')
    const bare = await mount({ browser: null, sites: { reddit: { enabled: true, url: 'https://www.reddit.com/' } } })
    await expect(bare.control.addSite({ url: 'github.com' })).rejects.toThrow('no Chrome, Edge or Chromium')
    expect((await bare.control.sites())[0]!.note).toBe('needs Chrome, Edge or Chromium installed')
  })

  it('names a session apart from a server that already holds the name', async () => {
    const { control } = await mount()
    // `github` is a directory server, so the website session gets a suffix.
    expect((await control.addSite({ url: 'https://github.com/login' })).id).toBe('github-site')
  })

  it('records a playbook through the site_connector tool and removes the session with its profile', async () => {
    const { ctx, control, home, state, browser, devToolsCalls } = await mount({ sites: { reddit: { enabled: true, url: 'https://www.reddit.com/' } } })
    const run = async (args: Record<string, unknown>) => {
      const result = await executeToolFixture(ctx, { name: 'site_connector', callId: ToolCallId('c1'), arguments: args, signal: new AbortController().signal })
      return { isError: result.isError, text: result.content.map(block => block.type === 'text' ? block.text : '').join('') }
    }
    expect((await run({ action: 'list' })).text).toContain('reddit (www.reddit.com, www.reddit.com) [ready]: tools in group mcp-reddit, instructions in skill site-reddit')
    await run({ action: 'learn', id: 'reddit', notes: '## Post to a subreddit\nOpen /r/<name>/submit.' })
    await run({ action: 'learn', id: 'reddit', notes: 'Wait for the "Post" button to enable.' })
    const playbook = await readFile(join(home, 'site-sessions', 'reddit', 'PLAYBOOK.md'), 'utf8')
    expect(playbook).toContain('Open /r/<name>/submit.')
    expect(playbook).toContain('Wait for the "Post" button')
    expect((await control.sites())[0]!.playbook).toBe(true)
    await run({ action: 'learn', id: 'reddit', notes: 'Rewritten.', replace: true })
    expect(await readFile(join(home, 'site-sessions', 'reddit', 'PLAYBOOK.md'), 'utf8')).toBe('Rewritten.\n')
    expect(await run({ action: 'learn', id: 'reddit', notes: 'x'.repeat(21_000) })).toMatchObject({ isError: true, text: expect.stringContaining('the limit is 20000') as string })
    expect(await run({ action: 'learn', id: 'nope', notes: 'x' })).toMatchObject({ isError: true, text: expect.stringContaining('no website session') as string })
    expect(await run({ action: 'dance' })).toMatchObject({ isError: true, text: expect.stringContaining('action must be') as string })
    // Removing closes the session's running browser first, so its profile folder can be deleted.
    expect((await run({ action: 'check', id: 'reddit' })).isError).toBe(false)
    await control.removeSite('reddit')
    expect(devToolsCalls.map(call => call.method)).toContain('Browser.close')
    expect(browser.up()).toBe(false)
    expect(state.sites).toEqual({})
    await expect(stat(join(home, 'site-sessions', 'reddit'))).rejects.toThrow()
  })

  it('provides the built-in skills and one skill per website session from memory', async () => {
    const { ctx, control } = await mount({ skills: true, sites: { reddit: { enabled: true, title: 'Reddit', url: 'https://www.reddit.com/' }, off: { enabled: false, url: 'https://off.example.com/' } } })
    const names = (await ctx.skills.list()).map(skill => skill.name)
    expect(names).toEqual(expect.arrayContaining(['code-review', 'systematic-debugging', 'test-first', 'git-commit-and-pr', 'security-review', 'web-research', 'site-reddit']))
    expect(names).not.toContain('site-off')
    const review = await ctx.skills.get('code-review')
    expect(review?.content).toContain('# Code review')
    expect(review?.source).toBe('bundled')
    const site = await ctx.skills.get('site-reddit')
    expect(site?.content).toContain('Load the tools with the group `mcp-reddit`')
    expect(site?.content).toContain('Nothing is recorded for www.reddit.com yet')
    await executeToolFixture(ctx, {
      name: 'site_connector', callId: ToolCallId('c2'), arguments: { action: 'learn', id: 'reddit', notes: 'Search lives at /search.' }, signal: new AbortController().signal,
    })
    // The playbook is part of the skill the next session loads.
    expect((await ctx.skills.get('site-reddit'))?.content).toContain('Search lives at /search.')
    await control.removeSite('reddit')
  })

  /** This Node as an installed app: it answers --help on every platform, so connecting it runs a real probe. */
  const nodeApp: InstalledApp = { key: 'node-test', name: 'Node Test', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test', version: '1.0' }

  it('lists installed apps, connects one to a generated MCP server it checks, and mounts that server', async () => {
    const { control, state, home, changes } = await mount({ installed: [nodeApp, { ...nodeApp, key: 'other', name: 'Other' }] })
    expect((await control.installedApps()).map(row => [row.name, row.connected])).toEqual([['Node Test', ''], ['Other', '']])
    expect(await control.apps()).toEqual([])
    const { id } = await control.connectApp({ key: 'node-test' })
    expect(id).toBe('node-test')
    expect(state.apps).toEqual({ 'node-test': { enabled: true, key: 'node-test' } })
    const dir = join(home, 'app-control', 'node-test')
    expect((await stat(join(dir, 'server.mjs'))).isFile()).toBe(true)
    const [row] = await control.apps()
    expect(row).toMatchObject({ id: 'node-test', title: 'Node Test', enabled: true, note: '', clis: ['node.exe'.replace(process.platform === 'win32' ? '' : '.exe', '')] })
    expect(row!.checks.map(check => [check.name, check.ok])).toEqual([['start', true], ['info', true], ['cli', true]])
    expect((await control.installedApps()).find(app => app.key === 'node-test')?.connected).toBe('node-test')
    expect(changes()).toBeGreaterThan(0)
    // Connecting it again probes it afresh under the same id, keeping a title it was given.
    await control.connectApp({ key: 'Node Test', title: 'My Node' })
    await control.refreshApp('node-test')
    expect(state.apps).toEqual({ 'node-test': { enabled: true, key: 'node-test', title: 'My Node' } })
    await control.setApp('node-test', false)
    expect((await control.apps())[0]).toMatchObject({ enabled: false })
    await expect(control.connectApp({ key: 'nothing' })).rejects.toThrow('no installed app matches')
    await expect(control.setApp('nothing', true)).rejects.toThrow('no connected app')
    await control.removeApp('node-test')
    expect(state.apps).toEqual({})
    await expect(stat(dir)).rejects.toThrow()
  }, 120_000)

  it('names an app apart from a server that holds its name, and asks again for an app whose profile is gone', async () => {
    const { control } = await mount({ installed: [{ ...nodeApp, key: 'gh', name: 'GitHub' }], apps: { lost: { enabled: true, key: 'lost-key', title: 'Lost' } } })
    expect((await control.connectApp({ key: 'gh' })).id).toBe('github-app')
    expect((await control.apps()).find(row => row.id === 'lost')).toMatchObject({ note: 'its profile is missing; connect it again' })
    await expect(control.connectApp({ key: 'gh', title: '!!!' })).resolves.toEqual({ id: 'github-app' })
  }, 120_000)

  it('drives App Control through the app_control tool and gives each connected app a skill', async () => {
    const { ctx } = await mount({ skills: true, installed: [nodeApp] })
    const run = async (args: Record<string, unknown>) => {
      const result = await executeToolFixture(ctx, { name: 'app_control', callId: ToolCallId('a1'), arguments: args, signal: new AbortController().signal })
      return { isError: result.isError, text: result.content.map(block => block.type === 'text' ? block.text : '').join('') }
    }
    expect((await run({ action: 'installed' })).text).toBe('Node Test 1.0 [key: node-test]')
    expect((await run({ action: 'installed', query: 'nothing' })).text).toBe('No installed app matches "nothing".')
    expect((await run({ action: 'list' })).text).toContain('No apps are connected yet')
    expect((await run({ action: 'connect' })).isError).toBe(true)
    const connected = await run({ action: 'connect', app: 'node-test' })
    expect(connected.text).toContain('Connected Node Test as node-test')
    expect(connected.text).toContain('Checks: start ok, info ok, cli ok.')
    expect((await run({ action: 'installed' })).text).toContain('connected as node-test')
    expect((await run({ action: 'list' })).text).toContain('node-test (Node Test 1.0) [ready]: tools in group mcp-node-test, instructions in skill app-node-test')
    const skill = await ctx.skills.get('app-node-test')
    expect(skill?.content).toContain('Load its tools with the group `mcp-node-test`')
    expect((await run({ action: 'refresh', app: 'node-test' })).text).toContain('Probed node-test again. Checks: start ok')
    expect((await run({ action: 'jump' })).isError).toBe(true)
    expect((await run({ action: 'remove', app: 'node-test' })).text).toContain('Disconnected node-test')
    expect((await ctx.skills.list()).map(entry => entry.name)).not.toContain('app-node-test')
  }, 180_000)

  describe('agent-built tools', () => {
    const cliApp: InstalledApp = { ...nodeApp, terminal: true }
    const recipe = { name: 'eval_js', description: 'Run JavaScript and print the result.', params: [{ name: 'code', description: 'The code', type: 'string', required: true }], cli: { args: ['-e', '{code}'] } }
    const tool = (ctx: Context) => async (args: Record<string, unknown>) => {
      const result = await executeToolFixture(ctx, { name: 'app_control', callId: ToolCallId('b1'), arguments: args, signal: new AbortController().signal })
      return { isError: result.isError, text: result.content.map(block => block.type === 'text' ? block.text : '').join('') }
    }

    it('starts a builder session on connect, saves its tested operations and guide, and offers them as tools and in the skill', async () => {
      const { ctx, control, home, builder } = await mount({ builder: true, skills: true, installed: [cliApp] })
      const { id } = await control.connectApp({ key: 'node-test' })
      expect(builder.workspaces).toEqual([join(home, 'app-control')])
      expect(builder.titles).toEqual(['App Control: Build Node Test'])
      expect(builder.prompts[0]).toContain('You are the App Control builder for Node Test 1.0.')
      expect(builder.prompts[0]).toContain('a command-line program')
      expect(builder.prompts[0]).toContain(`app_control action save (app ${id}`)
      const [building] = await control.apps()
      expect(building).toMatchObject({ mode: 'cli', build: { state: 'building', kind: 'build', sessionId: 'builder-1', note: '' } })
      // A second start while one runs returns the running one.
      expect(await control.improveApp(id)).toEqual({ sessionId: 'builder-1' })

      const run = tool(ctx)
      const refused = await run({ action: 'save', app: id, recipes: [{ name: 'Bad Name', description: '' }] })
      expect(refused.isError).toBe(true)
      expect(refused.text).toContain('nothing was saved')
      expect(refused.text).toContain('recipe Bad Name: name must be snake_case')
      const saved = await run({ action: 'save', app: id, recipes: [recipe], guide: '# Node\nUse do_eval_js for quick maths.', summary: 'One operation.' })
      expect(saved.text).toContain('Saved 1 tested operation(s) and the guide for node-test')
      const [ready] = await control.apps()
      expect(ready).toMatchObject({ recipes: 1, guide: true })
      expect(ready!.build).toBeUndefined()
      const skill = await ctx.skills.get('app-node-test')
      expect(skill?.content).toContain('`mcp__node-test__do_eval_js`(code): Run JavaScript and print the result.')
      expect(skill?.content).toContain('Use do_eval_js for quick maths.')
      expect(skill?.content).not.toContain('ui_tree')

      // The app's server offers the operation, and records the problems agents hit.
      const dir = join(home, 'app-control', id)
      const server = new Directory.StdioMcp(process.execPath, [join(dir, 'server.mjs')])
      onTestFinished(() => { server.close() })
      await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, 30_000)
      const tools = await server.request('tools/list', {}, 30_000) as { tools: { name: string }[] }
      expect(tools.tools.map(entry => entry.name)).toEqual(['info', 'cli', 'help', 'learn', 'report_issue', 'do_eval_js'])
      expect((await server.call('do_eval_js', { code: 'console.log(6 * 7)' }, 30_000)).text).toContain('42')
      expect((await server.call('do_eval_js', {}, 30_000)).text).toContain('do_eval_js needs code.')
      expect((await server.call('do_eval_js', { code: 'process.exit(3)' }, 30_000)).isError).toBe(true)
      await server.call('report_issue', { problem: 'No operation lists files.', expected: 'a do_list tool' }, 30_000)
      expect((await server.call('info', {}, 30_000)).text).toContain('## Guide')
      const [withIssues] = await control.apps()
      expect(withIssues?.issues).toBe(2)
      expect((await run({ action: 'issues', app: id })).text).toContain('No operation lists files.')

      // Update starts an agent that fixes them; saving with resolve clears them.
      await control.improveApp(id)
      expect(builder.prompts[1]).toContain('Fix the problems agents hit while using Node Test')
      expect(builder.prompts[1]).toContain('[reported] (no tool)')
      expect(builder.prompts[1]).toContain('[error] do_eval_js')
      await run({ action: 'save', app: id, recipes: [recipe], summary: 'Fixed.', resolve: true })
      expect((await control.apps())[0]?.issues).toBeUndefined()
      expect(await readFile(join(dir, 'issues.resolved.jsonl'), 'utf8')).toContain('No operation lists files.')
      expect((await run({ action: 'issues', app: id })).text).toBe('No problems are recorded for node-test.')
    }, 180_000)

    it('reminds a builder once before its turn ends, and fails it when it goes idle, errors or closes without saving', async () => {
      const { ctx, control, builder } = await mount({ builder: true, installed: [cliApp, { ...cliApp, key: 'two', name: 'Two' }, { ...cliApp, key: 'three', name: 'Three' }] })
      const bus = ctx as unknown as { serial(name: string, payload: unknown): Promise<void>; emit(name: string, payload: unknown): void }
      const { id } = await control.connectApp({ key: 'node-test' })
      const agent = builder.agents[0]!
      const stop = () => bus.serial('agent/turn-stopping', { agent, turn: 1, signal: new AbortController().signal })
      // Another session ending its turn or going idle is not a builder.
      await bus.serial('agent/turn-stopping', { agent: { session: { id: 'other' } }, turn: 1, signal: new AbortController().signal })
      bus.emit('agent/status', { agent: { session: { id: 'other' } }, status: 'idle' })
      await stop()
      await stop()
      expect(builder.steers).toEqual([expect.stringContaining('You have not saved the recipes and guide yet.') as string])
      // Running is not the end; idle without a save is.
      bus.emit('agent/status', { agent, status: 'running' })
      expect((await control.apps())[0]?.build?.state).toBe('building')
      bus.emit('agent/status', { agent, status: 'idle' })
      expect((await control.apps())[0]?.build).toMatchObject({ state: 'failed', note: expect.stringContaining('ended without saving') as string })

      // A model error is the reason given when the session then goes idle.
      expect(await control.improveApp(id)).toEqual({ sessionId: 'builder-2' })
      const second = builder.agents[1]!
      bus.emit('agent/error', { agent: second, turn: 1, step: 1, error: new Error('no API key for provider route') })
      bus.emit('agent/status', { agent: second, status: 'idle' })
      expect((await control.apps())[0]?.build?.note).toBe('the builder session failed: no API key for provider route')

      // A closed session fails its build too.
      const { id: two } = await control.connectApp({ key: 'two' })
      bus.emit('agent/disposed', { agent: builder.agents[2]! })
      expect((await control.apps()).find(row => row.id === two)?.build).toMatchObject({ state: 'failed', note: 'the builder session was closed before it saved the tools' })
      await control.removeApp(id)
    }, 180_000)

    it('queues builders beyond the limit and starts the next one when a build ends', async () => {
      const apps = ['one', 'two', 'three'].map(key => ({ ...cliApp, key, name: key.toUpperCase() }))
      const { ctx, control, builder } = await mount({ builder: true, installed: apps, maxBuilders: 1 })
      const bus = ctx as unknown as { emit(name: string, payload: unknown): void }
      const { id: one } = await control.connectApp({ key: 'one' })
      const { id: two } = await control.connectApp({ key: 'two' })
      const { id: three } = await control.connectApp({ key: 'three' })
      const state = async (id: string) => (await control.apps()).find(row => row.id === id)?.build
      expect(await state(two)).toEqual({ state: 'queued', kind: 'build', sessionId: '', note: '' })
      expect(builder.prompts).toHaveLength(1)
      // Asking again while queued returns the queued build.
      expect(await control.improveApp(two)).toEqual({ sessionId: '' })
      expect((await tool(ctx)({ action: 'build', app: three })).text).toContain('is queued behind other app builds')
      await tool(ctx)({ action: 'save', app: one, recipes: [recipe] })
      await vi.waitFor(() => { expect(builder.prompts).toHaveLength(2) })
      expect(builder.prompts[1]).toContain('Build the complete set of tools and the skill for TWO')
      expect((await state(two))?.state).toBe('building')
      expect((await state(three))?.state).toBe('queued')
      // A queued app that is disconnected leaves the queue.
      await control.removeApp(three)
      bus.emit('agent/status', { agent: builder.agents[1]!, status: 'idle' })
      expect((await state(two))?.state).toBe('failed')
      expect(builder.prompts).toHaveLength(2)
    }, 180_000)

    it('stops waiting on connect when the caller is cancelled', async () => {
      const { ctx, builder } = await mount({ builder: true, installed: [cliApp] })
      const controller = new AbortController()
      const call = executeToolFixture(ctx, {
        name: 'app_control', callId: ToolCallId('c1'), arguments: { action: 'connect', app: 'node-test' }, signal: controller.signal,
      })
      await vi.waitFor(() => { expect(builder.prompts).toHaveLength(1) }, { timeout: 120_000 })
      controller.abort()
      const result = await call
      expect(result.content.map(block => block.type === 'text' ? block.text : '').join('')).not.toContain('after 40 minutes')
    }, 180_000)

    it('lists the newest problems with an app\'s tools', async () => {
      const { control, home } = await mount({ installed: [cliApp] })
      const { id } = await control.connectApp({ key: 'node-test', build: false })
      const lines = Array.from({ length: 7 }, (_, index) => JSON.stringify({
        at: `t${String(index)}`, kind: 'error', tool: 'do_x', args: '{}', error: `boom ${String(index)}\nstack`, appVersion: '',
      }))
      await writeFile(join(home, 'app-control', id, 'issues.jsonl'), `${lines.join('\n')}\nnot json\n`)
      const [row] = await control.apps()
      expect(row?.issues).toBe(7)
      expect(row?.recentIssues).toEqual([2, 3, 4, 5, 6].map(index => ({ at: `t${String(index)}`, tool: 'do_x', error: `boom ${String(index)}` })))
    }, 180_000)

    it('waits on connect until the builder saves, and does not wait inside a builder', async () => {
      const { ctx, builder } = await mount({ builder: true, installed: [cliApp] })
      const run = tool(ctx)
      const connecting = run({ action: 'connect', app: 'node-test' })
      await vi.waitFor(() => { expect(builder.prompts).toHaveLength(1) }, { timeout: 120_000 })
      await run({ action: 'save', app: 'node-test', recipes: [recipe] })
      const connected = await connecting
      expect(connected.text).toContain('The builder saved 1 tested operation(s) and the guide')
      expect(connected.text).toContain('Operations: do_eval_js.')
      expect((await run({ action: 'build', app: 'node-test', wait: false })).text).toContain('An App Control builder (session builder-2)')
    }, 180_000)

    it('says the operations were not built when no session service runs', async () => {
      const { ctx } = await mount({ installed: [cliApp] })
      const connected = await tool(ctx)({ action: 'connect', app: 'node-test' })
      expect(connected.text).toContain('Its own tested operations were not built (building an app\'s tools with an agent needs the session service')
    }, 180_000)

    it('notices an updated app, probes it again and has a builder re-check its operations', async () => {
      const installed = [{ ...cliApp }]
      const { ctx, control, builder } = await mount({ builder: true, installed, checkDelay: 20 })
      const { id } = await control.connectApp({ key: 'node-test', build: false })
      expect(builder.prompts).toHaveLength(0)
      await tool(ctx)({ action: 'save', app: id, recipes: [recipe] })
      installed[0]!.version = '2.0'
      await vi.waitFor(() => { expect(builder.prompts).toHaveLength(1) }, { timeout: 120_000 })
      expect(builder.prompts[0]).toContain('Node Test was updated from version 1.0 to 2.0.')
      expect((await control.apps())[0]).toMatchObject({ version: '2.0', build: { kind: 'update' } })
    }, 180_000)
  })

  it('removes its service, its sign-in seam and its callback route when disposed', async () => {
    const { ctx, fiber, routes, routeAuth } = await mount()
    expect(routes.has(OAUTH_CALLBACK_PATH)).toBe(true)
    // The provider's redirect carries no Host session, so the callback must not require one.
    expect(routeAuth.get(OAUTH_CALLBACK_PATH)).toBe('anonymous')
    await fiber.dispose()
    expect(routes.has(OAUTH_CALLBACK_PATH)).toBe(false)
    expect(ctx.get('mcpDirectory')).toBeUndefined()
    expect(ctx.get('mcpAuth')).toBeUndefined()
  })
})
