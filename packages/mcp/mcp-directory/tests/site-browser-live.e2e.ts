/**
 * Website sessions against a real Chrome, Edge or Chromium and the pinned Playwright MCP server: the agent's tools
 * start the session's browser through the local address, a browser the person closed comes back on the next action,
 * the sign-in window opens in the browser the agent is using, and a window started without DevTools is reported.
 * Opt in with HACKDEV_LIVE_SITE_BROWSER=1 on a machine with a screen and one of those browsers installed.
 */

import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterAll, describe, expect, it } from 'vitest'
import { findBrowser, profileLocked, siteClientConfig, SiteBrowsers } from '../src/index.ts'
import type { ChromeProfilesListing } from '../src/index.ts'

const live = process.env['HACKDEV_LIVE_SITE_BROWSER'] === '1' && findBrowser() !== undefined
const PAGE = `data:text/html,${encodeURIComponent('<title>Site session check</title><h1 id="h">Signed-in page</h1><button>Go</button>')}`

describe.skipIf(!live)('website session browser (live)', () => {
  const cleanups: (() => Promise<unknown>)[] = []
  afterAll(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup().catch(() => undefined)
  })

  async function session() {
    const root = await mkdtemp(join(tmpdir(), 'hackdev-site-live-'))
    const profile = join(root, 'profile')
    const browsers = new SiteBrowsers({ browser: () => findBrowser(), profileOf: () => profile, urlOf: id => id === 'live' ? 'about:blank' : undefined })
    cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }))
    cleanups.push(() => browsers.dispose())
    const config = siteClientConfig('live', { enabled: true, url: 'https://example.com/' }, await browsers.endpoint('live'), join(root, 'output'))
    if (config.transport !== 'stdio') throw new Error('website sessions run over stdio')
    const client = new Client({ name: 'site-live', version: '0.0.1' }, { capabilities: {} })
    const env = { ...process.env as Record<string, string>, ...config.env }
    await client.connect(new StdioClientTransport({ command: config.command, args: config.args, env }))
    cleanups.push(() => client.close())
    // Cleanups run in reverse: close the browser before ending the MCP server that holds its connection.
    cleanups.push(() => browsers.close('live'))
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { type: string; text?: string }[] }
      return { isError: result.isError === true, text: result.content.map(part => part.text ?? '').join('\n') }
    }
    return { root, profile, browsers, call }
  }

  it('starts the browser on the agent\'s first action and brings it back after it was closed', async () => {
    const { root, browsers, call } = await session()
    expect(await browsers.running('live')).toBeUndefined()
    const first = await call('browser_navigate', { url: PAGE })
    expect(first.isError, first.text).toBe(false)
    expect(first.text).toContain('Page Title: Site session check')
    // An action saves its snapshot to a file in the session's output folder; browser_snapshot returns it inline.
    expect(first.text).toContain(join(root, 'output'))
    expect((await call('browser_snapshot')).text).toContain('Signed-in page')
    expect(await browsers.running('live')).toBeDefined()

    // The person closes the browser: the next action starts it again on the same profile.
    await browsers.close('live')
    expect(await browsers.running('live')).toBeUndefined()
    let again = await call('browser_navigate', { url: PAGE })
    // The first call after a disconnect may only notice it; the one after that reconnects.
    if (again.isError) again = await call('browser_navigate', { url: PAGE })
    expect(again.isError, again.text).toBe(false)
    expect(again.text).toContain('Page Title: Site session check')
    expect(await browsers.running('live')).toBeDefined()
  }, 120_000)

  it('opens the sign-in window in the browser the agent is using', async () => {
    const { browsers, call } = await session()
    expect((await call('browser_navigate', { url: PAGE })).isError).toBe(false)
    await browsers.open('live', `${PAGE}#sign-in`)
    const tabs = await call('browser_tabs', { action: 'list' })
    expect(tabs.isError, tabs.text).toBe(false)
    expect(tabs.text.match(/Site session check/gu)?.length ?? 0).toBeGreaterThanOrEqual(2)
  }, 120_000)

  it('launches and closes the real browser on a temporary bound Chrome profile', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hackdev-site-live-chrome-'))
    const userDataDir = join(root, 'User Data')
    const sessionProfile = join(root, 'session', 'profile')
    await mkdir(join(userDataDir, 'Default'), { recursive: true })
    const listing: ChromeProfilesListing = {
      browser: 'chrome',
      userDataDir,
      profiles: [{
        directory: 'Default', name: 'Live Test', email: '', initials: 'L', color: 'blue', running: false,
      }],
      note: '',
    }
    const browsers = new SiteBrowsers({
      browser: () => findBrowser(),
      profileOf: () => sessionProfile,
      profileBindingOf: () => ({ kind: 'chrome', directory: 'Default', name: 'Live Test' }),
      chromeProfiles: async () => listing,
      urlOf: id => id === 'live' ? 'about:blank' : undefined,
    })
    cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }))
    cleanups.push(() => browsers.dispose())
    const config = siteClientConfig('live', { enabled: true, url: 'https://example.com/' }, await browsers.endpoint('live'), join(root, 'session', 'output'))
    if (config.transport !== 'stdio') throw new Error('website sessions run over stdio')
    const client = new Client({ name: 'site-live-chrome', version: '0.0.1' }, { capabilities: {} })
    const env = { ...process.env as Record<string, string>, ...config.env }
    await client.connect(new StdioClientTransport({ command: config.command, args: config.args, env }))
    cleanups.push(() => client.close())
    cleanups.push(() => browsers.close('live'))
    const navigate = await client.callTool({ name: 'browser_navigate', arguments: { url: PAGE } }) as {
      isError?: boolean
      content: { type: string; text?: string }[]
    }
    const text = navigate.content.map(part => part.text ?? '').join('\n')
    expect(navigate.isError === true, text).toBe(false)
    expect(text).toContain('Page Title: Site session check')
    expect((await browsers.running('live'))?.product).toContain('Chrome/')
    await browsers.close('live')
    expect(await browsers.running('live')).toBeUndefined()
  }, 120_000)

  it('reports a window on the profile that was started without DevTools', async () => {
    const { profile, browsers } = await session()
    const path = findBrowser()!.path
    // Keep Chrome in this process when it runs elevated; otherwise Windows Chrome restarts itself de-elevated and
    // the child handle below names only the exited launcher.
    const child = spawn(path, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--do-not-de-elevate', 'about:blank'], { detached: true, stdio: 'ignore' })
    child.unref()
    cleanups.push(async () => {
      child.kill()
      await new Promise(resolve => setTimeout(resolve, 1_500))
    })
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline && !await profileLocked(profile)) await new Promise(resolve => setTimeout(resolve, 200))
    expect(await profileLocked(profile)).toBe(true)
    await expect(browsers.ensure('live')).rejects.toThrow('cannot be driven')
    expect(browsers.problem('live')).toContain('cannot be driven')
  }, 60_000)
})
