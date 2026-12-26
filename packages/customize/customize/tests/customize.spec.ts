import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { McpDirectoryControl } from '@hackdevcode/dsh-mcp-directory'
import { RemoteError, remoteMethods } from '@hackdevcode/dsh-typert-protocol'
import Customize from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

/** A directory that records what it was asked and answers with fixed rows. */
function fakeDirectory(calls: unknown[][]): McpDirectoryControl {
  const record = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]) }
  return {
    servers: async () => [{
      id: 'time', title: 'Time', description: 'Clock', homepage: 'https://example.com', custom: false, enabled: true, note: '',
      requires: [], opensFolders: false, roots: [], command: 'npx time', url: '',
    }],
    connectors: async () => [{
      id: 'notion', title: 'Notion', description: 'Notes', homepage: 'https://example.com', url: 'https://example.com/mcp',
      custom: false, added: false, signedIn: false,
    }],
    sites: async () => [{ id: 'reddit', title: 'Reddit', url: 'https://www.reddit.com/', host: 'www.reddit.com', enabled: true, note: '', playbook: false }],
    addSite: async (site) => {
      calls.push(['addSite', site])
      return { id: 'reddit' }
    },
    openSite: record('openSite'),
    siteEndpoint: async (id) => {
      calls.push(['siteEndpoint', id])
      return `http://127.0.0.1:4567/token/${id}`
    },
    removeSite: record('removeSite'),
    chromeProfiles: async (refresh) => {
      calls.push(['chromeProfiles', refresh])
      return {
        browser: 'chrome',
        userDataDir: '/home/me/.config/google-chrome',
        profiles: [
          { directory: 'Default', name: 'Work', email: 'work@example.com', initials: 'W', color: 'blue', running: false },
        ],
        note: '',
      }
    },
    setSiteProfile: record('setSiteProfile'),
    setSite: record('setSite'),
    setAppBlocked: record('setAppBlocked'),
    blockedApps: () => [],
    installedApps: async (refresh) => {
      calls.push(['installedApps', refresh])
      return [{ key: 'calc', name: 'Calculator', kind: 'store', version: '11', publisher: 'Microsoft', executable: 'calc.exe', description: '', connected: '', searchTerms: [], blocked: false }]
    },
    apps: async () => [{
      id: 'excel', title: 'Excel', key: 'excel', enabled: true, note: '', kind: 'desktop', version: '16', publisher: 'Microsoft',
      executable: 'EXCEL.EXE', clis: [], commands: 0, automation: ['Excel.Application'], fileTypes: 26, controls: 0,
      checks: [{ name: 'start', ok: true, detail: '12 tools' }], playbook: false, server: '/home/app-control/excel/server.mjs', probedAt: '2026-11-23',
    }],
    connectApp: async (app) => {
      calls.push(['connectApp', app])
      return { id: 'calculator' }
    },
    refreshApp: record('refreshApp'),
    improveApp: async (id) => {
      calls.push(['improveApp', id])
      return { sessionId: 'session-builder' }
    },
    setApp: record('setApp'),
    removeApp: record('removeApp'),
    skills: async () => [{ id: 'pdf', title: 'PDF', description: 'Read PDFs', license: 'MIT', state: 'no' }],
    setServer: record('setServer'),
    saveCustom: record('saveCustom'),
    removeCustom: async () => { throw new Error('there is no custom server named nope') },
    connect: async (connector) => {
      calls.push(['connect', connector])
      return connector.id === 'notion' ? { authorizeUrl: 'https://example.com/authorize' } : {}
    },
    disconnect: record('disconnect'),
    installSkill: record('installSkill'),
    removeSkill: record('removeSkill'),
  }
}

async function harness(directory?: McpDirectoryControl): Promise<Customize> {
  const ctx = new Context()
  contexts.push(ctx)
  if (directory !== undefined) ctx.provide('mcpDirectory', directory)
  await ctx.plugin(Customize)
  return ctx.get('customize') as Customize
}

describe('Customize', () => {
  it('announces a directory change under its own event name', async () => {
    await harness(fakeDirectory([]))
    let announced = 0
    const bus = contexts.at(-1)!.events
    bus.on('customize/changed', () => { announced += 1 })
    bus.emit('mcp-directory/changed')
    expect(announced).toBe(1)
  })

  it('declares the Remote methods a settings page calls', async () => {
    const customize = await harness(fakeDirectory([]))
    expect(remoteMethods(customize).map(entry => entry.method).sort()).toEqual([
      'addSite', 'chromeProfiles', 'connect', 'connectApp', 'disconnect', 'improveApp', 'installSkill', 'installedApps', 'openSite', 'read',
      'refreshApp', 'removeApp', 'removeCustom', 'removeSite', 'removeSkill', 'saveCustom', 'setApp', 'setAppBlocked', 'setServer', 'setSite', 'setSiteProfile',
    ])
  })

  it('reads servers, connectors and skills in one snapshot', async () => {
    const customize = await harness(fakeDirectory([]))
    const snapshot = await customize.read()
    expect(snapshot.servers.map(server => server.id)).toEqual(['time'])
    expect(snapshot.connectors.map(connector => connector.id)).toEqual(['notion'])
    expect(snapshot.sites.map(site => site.id)).toEqual(['reddit'])
    expect(snapshot.apps.map(app => [app.id, app.automation])).toEqual([['excel', ['Excel.Application']]])
    expect(snapshot.skills.map(skill => skill.id)).toEqual(['pdf'])
  })

  it('forwards each change to the directory', async () => {
    const calls: unknown[][] = []
    const customize = await harness(fakeDirectory(calls))
    await customize.setServer('time', { enabled: false })
    await customize.saveCustom('mine', { enabled: true, command: 'node server.js' })
    await customize.disconnect('notion')
    await customize.installSkill('pdf')
    await customize.removeSkill('pdf')
    expect(calls).toEqual([
      ['setServer', 'time', { enabled: false }],
      ['saveCustom', 'mine', { enabled: true, command: 'node server.js' }],
      ['disconnect', 'notion'],
      ['installSkill', 'pdf'],
      ['removeSkill', 'pdf'],
    ])
  })

  it('adds, reopens and removes a website session', async () => {
    const calls: unknown[][] = []
    const customize = await harness(fakeDirectory(calls))
    expect(await customize.addSite({ url: 'reddit.com' })).toEqual({ id: 'reddit' })
    await customize.openSite('reddit')
    await customize.setSite('reddit', { enabled: false })
    await customize.removeSite('reddit')
    expect(calls).toEqual([
      ['addSite', { url: 'reddit.com' }], ['openSite', 'reddit'], ['setSite', 'reddit', { enabled: false }], ['removeSite', 'reddit'],
    ])
  })

  it('lists Chrome profiles and changes a site profile binding through the directory', async () => {
    const calls: unknown[][] = []
    const customize = await harness(fakeDirectory(calls))
    const listing = await customize.chromeProfiles(true)
    expect(listing.profiles.map(profile => [profile.directory, profile.name, profile.email])).toEqual([
      ['Default', 'Work', 'work@example.com'],
    ])
    const binding = { kind: 'chrome', directory: 'Default', name: 'Work', email: 'work@example.com' } as const
    expect(await customize.addSite({ url: 'reddit.com', profile: binding })).toEqual({ id: 'reddit' })
    await customize.setSiteProfile('reddit', binding)
    await customize.setSiteProfile('reddit', { kind: 'dedicated' })
    expect(calls).toEqual([
      ['chromeProfiles', true],
      ['addSite', { url: 'reddit.com', profile: binding }],
      ['setSiteProfile', 'reddit', binding],
      ['setSiteProfile', 'reddit', { kind: 'dedicated' }],
    ])
  })

  it('lists installed apps and connects, rechecks, switches and disconnects one', async () => {
    const calls: unknown[][] = []
    const customize = await harness(fakeDirectory(calls))
    expect((await customize.installedApps(true)).map(app => app.name)).toEqual(['Calculator'])
    expect(await customize.connectApp({ key: 'calc', map: true })).toEqual({ id: 'calculator' })
    await customize.refreshApp('calculator', false)
    expect(await customize.improveApp('calculator')).toEqual({ sessionId: 'session-builder' })
    await customize.setApp('calculator', false)
    await customize.removeApp('calculator')
    expect(calls).toEqual([
      ['installedApps', true], ['connectApp', { key: 'calc', map: true }], ['refreshApp', 'calculator', false],
      ['improveApp', 'calculator'], ['setApp', 'calculator', false], ['removeApp', 'calculator'],
    ])
  })

  it('returns the sign-in link only when the directory gives one', async () => {
    const customize = await harness(fakeDirectory([]))
    expect(await customize.connect({ id: 'notion' })).toEqual({ authorizeUrl: 'https://example.com/authorize' })
    expect(await customize.connect({ id: 'linear' })).toEqual({})
  })

  it('forwards optional pre-registered OAuth client credentials on connect and omits them when absent', async () => {
    const calls: unknown[][] = []
    const customize = await harness(fakeDirectory(calls))
    await customize.connect({
      id: 'corp',
      url: 'https://corp.example.com/mcp',
      title: 'Corp',
      clientId: 'pre-client-id',
      clientSecret: 'pre-client-secret',
    })
    await customize.connect({ id: 'plain', url: 'https://plain.example.com/mcp', title: 'Plain' })

    expect(calls).toEqual([
      ['connect', {
        id: 'corp',
        url: 'https://corp.example.com/mcp',
        title: 'Corp',
        clientId: 'pre-client-id',
        clientSecret: 'pre-client-secret',
      }],
      ['connect', { id: 'plain', url: 'https://plain.example.com/mcp', title: 'Plain' }],
    ])
    const plainChoice = calls[1]?.[1] as Record<string, unknown>
    expect(Object.hasOwn(plainChoice, 'clientId')).toBe(false)
    expect(Object.hasOwn(plainChoice, 'clientSecret')).toBe(false)
    expect(JSON.stringify(await customize.read())).not.toContain('pre-client-secret')
  })

  it('reports a refused change with the directory\'s reason', async () => {
    const customize = await harness(fakeDirectory([]))
    const error = await customize.removeCustom('nope').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(RemoteError)
    expect((error as RemoteError).code).toBe('customize/failed')
    expect((error as RemoteError).message).toContain('no custom server named nope')
  })

  it('reports a refusal that is not an Error by its text', async () => {
    const directory = { ...fakeDirectory([]), installSkill: async () => { throw 'the disk is full' } }
    const customize = await harness(directory)
    const error = await customize.installSkill('pdf').catch((caught: unknown) => caught)
    expect((error as RemoteError).code).toBe('customize/failed')
    expect((error as RemoteError).message).toBe('the disk is full')
  })

  it('reports a deployment without a directory', async () => {
    const customize = await harness()
    const error = await customize.read().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(RemoteError)
    expect((error as RemoteError).code).toBe('customize/unavailable')
  })
})
