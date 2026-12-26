import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import {
  BUILTIN_SKILLS, CONNECTORS, DIRECTORY, browserCandidates, findBrowser, normalizeSiteProfileBinding, playwrightMcpCommand,
  PLAYWRIGHT_MCP_VERSION, siteClientConfig, siteId, siteSkillBody, siteUrl, SiteError,
} from '../src/index.ts'
import packageJson from '../package.json' with { type: 'json' }

afterEach(() => { vi.unstubAllEnvs() })

describe('website sessions', () => {
  it('reads a link the way a person types it', () => {
    expect(siteUrl('reddit.com')?.href).toBe('https://reddit.com/')
    expect(siteUrl('  https://www.reddit.com/login ')?.href).toBe('https://www.reddit.com/login')
    expect(siteUrl('http://intranet.example.com:8080/a?b=1')?.href).toBe('http://intranet.example.com:8080/a?b=1')
    expect(siteUrl('')).toBeUndefined()
    // A device or program of one's own answers over http and needs its port or scheme, so a stray word is no address.
    expect(siteUrl('192.168.1.1')?.href).toBe('http://192.168.1.1/')
    expect(siteUrl('localhost:3000/admin')?.href).toBe('http://localhost:3000/admin')
    expect(siteUrl('intranet')).toBeUndefined()
    // A public name that only looks like an address of the house keeps its encryption.
    expect(siteUrl('10.com.au')?.href).toBe('https://10.com.au/')
    expect(siteUrl('[2606:4700::1111]')?.protocol).toBe('https:')
    expect(siteUrl('[::1]:8080')?.protocol).toBe('http:')
    expect(siteUrl('ftp://files.example.com')).toBeUndefined()
    expect(siteUrl('javascript:alert(1)')).toBeUndefined()
    expect(siteUrl('not a link')).toBeUndefined()
  })

  it('names a session after the website', () => {
    const id = (text: string) => siteId(siteUrl(text)!)
    expect(id('www.reddit.com/login')).toMatch(/^reddit-[0-9a-f]{12}$/u)
    expect(id('https://reddit.com/')).toBe(id('www.reddit.com/login'))
    expect(id('mail.google.com')).toMatch(/^mail-google-[0-9a-f]{12}$/u)
    expect(id('bbc.co.uk')).toMatch(/^bbc-[0-9a-f]{12}$/u)
    expect(id('news.ycombinator.com')).toMatch(/^news-ycombinator-[0-9a-f]{12}$/u)
    expect(id('xn--bcher-kva.example')).toMatch(/^xn-bcher-kva-[0-9a-f]{12}$/u)
    expect(id('192.168.1.10')).toMatch(/^site-192-168-1-10-[0-9a-f]{12}$/u)
    // Two programs on one machine are two websites.
    expect(id('http://localhost:3000')).not.toBe(id('http://localhost:4000'))
    expect(id(`${'a'.repeat(40)}.com`)).toHaveLength(32)
  })

  it('keeps distinct hosts that share a slug on distinct persistent ids', () => {
    const id = (text: string) => siteId(siteUrl(text)!)
    for (const [a, b] of [
      ['mail.google.com', 'mail-google.com'],
      ['foo.co.uk', 'foo.com'],
      ['www.mail.google.com', 'mail-google.com'],
      [`${'a'.repeat(40)}.com`, `${'a'.repeat(40)}.net`],
    ] as const) {
      const first = id(a)
      const second = id(b)
      expect(first).toMatch(/^[a-z][a-z0-9-]{0,31}$/u)
      expect(second).toMatch(/^[a-z][a-z0-9-]{0,31}$/u)
      expect(first).not.toBe(second)
      expect(id(a)).toBe(first)
      expect(id(b)).toBe(second)
    }
  })

  it('looks for an installed browser in each platform\'s usual places', () => {
    const windows = browserCandidates('win32', { 'ProgramFiles': 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' })
    expect(windows[0]).toEqual({ path: join('C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'), channel: 'chrome' })
    expect(windows.some(candidate => candidate.channel === 'msedge')).toBe(true)
    expect(browserCandidates('darwin', {})[0]!.path).toContain('Google Chrome.app')
    expect(browserCandidates('linux', {}).map(candidate => candidate.channel)).toContain('chromium')
    const edge = join('C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    expect(findBrowser('win32', { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, path => path === edge)).toEqual({ path: edge, channel: 'msedge' })
    expect(findBrowser('linux', {}, () => false)).toBeUndefined()
  })

  it('drives the session by attaching to its browser through the local address, with the pinned server', () => {
    const site = { enabled: true, title: 'Reddit', url: 'https://www.reddit.com/login' }
    const endpoint = 'http://127.0.0.1:41000/0123456789abcdef0123456789abcdef/reddit'
    const config = siteClientConfig('reddit', site, endpoint, '/s/reddit/output', { command: '/node', args: ['/pw/cli.js'] })
    expect(config).toMatchObject({
      transport: 'stdio', serverName: 'reddit', command: '/node',
      args: ['/pw/cli.js', '--cdp-endpoint', endpoint, '--cdp-timeout', '90000', '--output-dir', '/s/reddit/output'],
      toolGroup: { name: 'mcp-reddit' }, failOnStartupError: false,
    })
    // It never launches a browser of its own on the profile.
    expect(JSON.stringify(config)).not.toMatch(/user-data-dir|--browser|executable-path/u)
  })

  it('runs the installed Playwright MCP under this Node, and the same pinned release where it is missing', () => {
    const installed = playwrightMcpCommand()
    expect(installed.command).toBe(process.execPath)
    expect(installed.args[0]).toMatch(/@playwright[\\/]mcp[\\/]cli\.js$/u)
    expect(playwrightMcpCommand(() => { throw new Error('Cannot find package') }))
      .toEqual({ command: 'npx', args: ['-y', `@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}`] })
    // The pinned release is the one the package depends on.
    expect(packageJson.dependencies['@playwright/mcp']).toBe(PLAYWRIGHT_MCP_VERSION)
  })

  it('keeps PLAYWRIGHT_MCP_ settings of the Host from changing how the session runs', () => {
    vi.stubEnv('PLAYWRIGHT_MCP_USER_DATA_DIR', '/elsewhere')
    const config = siteClientConfig('reddit', { enabled: true, url: 'https://www.reddit.com/' }, 'http://127.0.0.1:1/t/reddit', '/o')
    expect(config.transport === 'stdio' ? config.env : undefined).toEqual(expect.objectContaining({ PLAYWRIGHT_MCP_USER_DATA_DIR: '' }))
  })

  it('writes instructions that keep the person in charge and carry the playbook', () => {
    const site = { enabled: true, url: 'https://www.reddit.com/' }
    const fresh = siteSkillBody('reddit', site, '')
    expect(fresh).toContain('# Signed-in session for www.reddit.com')
    expect(fresh).toContain('mcp__reddit__browser_snapshot')
    expect(fresh).toContain('Never type, read out or store a password')
    expect(fresh).toContain('wait for their yes')
    expect(fresh).toContain('Nothing is recorded for www.reddit.com yet')
    // The person's window and the agent share one browser: nothing tells the agent to close it.
    expect(fresh).toContain('Leave it open when you finish')
    expect(fresh).toContain('`site_connector` with action check and id reddit')
    expect(fresh).not.toContain('Snapshots, screenshots and downloads')
    expect(siteSkillBody('reddit', site, '', '/s/reddit/output')).toContain('Snapshots, screenshots and downloads the tools save go to `/s/reddit/output`.')
    const learned = siteSkillBody('reddit', { ...site, title: 'Reddit' }, '## Post\nOpen /submit.\n')
    expect(learned).toContain('# Signed-in session for Reddit')
    expect(learned).toContain('## Post\nOpen /submit.')
    expect(learned).not.toContain('Nothing is recorded')
  })
})

describe('what ships in the box', () => {
  it('has built-in skills with loadable names and real instructions', () => {
    expect(BUILTIN_SKILLS.length).toBeGreaterThanOrEqual(6)
    const names = BUILTIN_SKILLS.map(skill => skill.name)
    expect(new Set(names).size).toBe(names.length)
    for (const skill of BUILTIN_SKILLS) {
      expect(skill.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
      expect(skill.description.length).toBeGreaterThan(40)
      expect(skill.content.startsWith('# ')).toBe(true)
      expect(skill.content.length).toBeGreaterThan(600)
    }
  })

  it('keeps server and connector ids apart, with https addresses', () => {
    const ids = [...DIRECTORY.map(server => server.id), ...CONNECTORS.map(connector => connector.id)]
    expect(new Set(ids).size).toBe(ids.length)
    for (const connector of CONNECTORS) {
      expect(connector.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/u)
      expect(connector.url).toMatch(/^https:\/\//u)
    }
    for (const server of DIRECTORY) {
      if (server.launch.transport === 'streamable-http') expect(server.launch.url).toMatch(/^https:\/\//u)
    }
    expect(DIRECTORY.length).toBeGreaterThanOrEqual(60)
    expect(CONNECTORS.length).toBeGreaterThanOrEqual(60)
  })

  it('normalizes website profile bindings and rejects unsafe or malformed ones', () => {
    expect(normalizeSiteProfileBinding({ kind: 'dedicated', extra: true })).toEqual({ kind: 'dedicated' })
    expect(normalizeSiteProfileBinding({
      kind: 'chrome', directory: 'Profile 1', name: '  Work  ', email: ' work@example.com ',
    })).toEqual({ kind: 'chrome', directory: 'Profile 1', name: 'Work', email: 'work@example.com' })
    expect(normalizeSiteProfileBinding({ kind: 'chrome', directory: 'Default' })).toEqual({
      kind: 'chrome', directory: 'Default', name: 'Default',
    })
    expect(normalizeSiteProfileBinding({ kind: 'chrome', directory: 'Default', name: 'Work', email: '   ' })).toEqual({
      kind: 'chrome', directory: 'Default', name: 'Work',
    })
    for (const bad of [null, 'chrome', { kind: 'firefox' }, { kind: 'chrome' }, { kind: 'chrome', directory: 1 }]) {
      try {
        normalizeSiteProfileBinding(bad)
        throw new Error('expected a site profile binding error')
      } catch (error) {
        expect(error).toBeInstanceOf(SiteError)
        expect((error as SiteError).code).toBe('SITE_PROFILE_BINDING_INVALID')
      }
    }
    for (const directory of ['', '..', '../evil', 'Profile/1', 'Profile\\1', 'a..b', 'Profile;1']) {
      try {
        normalizeSiteProfileBinding({ kind: 'chrome', directory, name: 'Bad' })
        throw new Error('expected an unsafe Chrome profile directory error')
      } catch (error) {
        expect(error).toBeInstanceOf(SiteError)
        expect((error as SiteError).code).toBe('SITE_PROFILE_UNSAFE_DIRECTORY')
      }
    }
  })
})
