import { describe, expect, it, onTestFinished } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertSafeChromeProfileDirectory, chromeUserDataCandidates, directoryLocked, discoverChromeProfiles, isSafeChromeProfileDirectory,
  MAX_CHROME_PROFILES, SiteError,
} from '../src/index.ts'

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hackdev-chrome-profiles-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

async function chromeFixture(infoCache: Record<string, unknown>, root?: string): Promise<string> {
  const base = root ?? await folder()
  const userDataDir = join(base, 'Google', 'Chrome', 'User Data')
  await mkdir(userDataDir, { recursive: true })
  await writeFile(join(userDataDir, 'Local State'), JSON.stringify({ profile: { info_cache: infoCache } }))
  // Real cookie and password files exist beside Local State and must never be read by discovery.
  await writeFile(join(userDataDir, 'Cookies'), 'secret-cookie-data')
  await mkdir(join(userDataDir, 'Default'), { recursive: true })
  await writeFile(join(userDataDir, 'Default', 'Login Data'), 'secret-login-data')
  return base
}

describe('Chrome profile discovery', () => {
  it('resolves the Chrome user-data directory on Windows, macOS and Linux, Chrome first', () => {
    const windows = chromeUserDataCandidates('win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', HOME: 'C:\\Users\\me' })
    expect(windows).toEqual([
      { browser: 'chrome', userDataDir: join('C:\\Users\\me\\AppData\\Local', 'Google', 'Chrome', 'User Data') },
      { browser: 'chromium', userDataDir: join('C:\\Users\\me\\AppData\\Local', 'Chromium', 'User Data') },
      { browser: 'edge', userDataDir: join('C:\\Users\\me\\AppData\\Local', 'Microsoft', 'Edge', 'User Data') },
    ])
    const mac = chromeUserDataCandidates('darwin', {}, '/Users/me')
    expect(mac[0]).toEqual({
      browser: 'chrome',
      userDataDir: join('/Users/me', 'Library', 'Application Support', 'Google', 'Chrome'),
    })
    expect(mac.map(candidate => candidate.browser)).toEqual(['chrome', 'chromium', 'edge'])
    const linuxDefault = chromeUserDataCandidates('linux', {}, '/home/me')
    expect(linuxDefault[0]).toEqual({ browser: 'chrome', userDataDir: join('/home/me', '.config', 'google-chrome') })
    expect(linuxDefault.some(candidate => candidate.browser === 'chromium')).toBe(true)
    const linuxXdg = chromeUserDataCandidates('linux', { XDG_CONFIG_HOME: '/data/config' }, '/home/me')
    expect(linuxXdg[0]).toEqual({ browser: 'chrome', userDataDir: join('/data/config', 'google-chrome') })
    const linuxBlankXdg = chromeUserDataCandidates('linux', { XDG_CONFIG_HOME: '  ' }, '/home/me')
    expect(linuxBlankXdg[0]!.userDataDir).toBe(join('/home/me', '.config', 'google-chrome'))
  })

  it('discovers ordered profiles from Local State metadata only', async () => {
    const root = await folder()
    await chromeFixture({
      'Profile 10': { name: 'Work', user_name: 'work@example.com' },
      'Default': { name: 'Person 1', user_name: 'personal@example.com' },
      'Profile 2': { name: 'Side Project', gaia_name: 'side@example.com' },
      'Profile 1': { name: 'Second Person', user_name: 'not-an-email', gaia_name: 'second@example.com' },
      'Profile 4': {},
    }, root)
    const reads: string[] = []
    const listing = await discoverChromeProfiles({
      platform: 'win32',
      env: { LOCALAPPDATA: root },
      home: root,
      readText: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      },
      locked: async () => false,
    })
    expect(listing.browser).toBe('chrome')
    expect(listing.userDataDir).toBe(join(root, 'Google', 'Chrome', 'User Data'))
    expect(listing.note).toBe('')
    expect(listing.profiles.map(profile => profile.directory)).toEqual(['Default', 'Profile 1', 'Profile 2', 'Profile 4', 'Profile 10'])
    expect(listing.profiles.map(profile => profile.name)).toEqual(['Person 1', 'Second Person', 'Side Project', 'Profile 4', 'Work'])
    expect(listing.profiles.map(profile => profile.email)).toEqual([
      'personal@example.com', 'second@example.com', 'side@example.com', '', 'work@example.com',
    ])
    expect(listing.profiles[0]!.initials).toBe('P1')
    expect(listing.profiles[2]!.initials).toBe('SP')
    expect(listing.profiles.every(profile => !profile.running)).toBe(true)
    expect(listing.profiles.every(profile => ['blue', 'green', 'purple', 'orange', 'red', 'teal'].includes(profile.color))).toBe(true)
    expect(reads).toEqual([join(root, 'Google', 'Chrome', 'User Data', 'Local State')])
  })

  it('prefers Chrome, falls back to Chromium or Edge with a clear source, and caps the list', async () => {
    const root = await folder()
    const edgeDir = join(root, 'Microsoft', 'Edge', 'User Data')
    await mkdir(edgeDir, { recursive: true })
    await writeFile(join(edgeDir, 'Local State'), JSON.stringify({
      profile: { info_cache: { Default: { name: 'Edge Person', user_name: 'edge@example.com' } } },
    }))
    const edgeOnly = await discoverChromeProfiles({ platform: 'win32', env: { LOCALAPPDATA: root }, home: root, locked: async () => false })
    expect(edgeOnly.browser).toBe('edge')
    expect(edgeOnly.profiles.map(profile => profile.directory)).toEqual(['Default'])
    expect(edgeOnly.note).toContain('Google Chrome was not found')
    expect(edgeOnly.note).toContain('Microsoft Edge')

    const chromeDir = join(root, 'Google', 'Chrome', 'User Data')
    await mkdir(chromeDir, { recursive: true })
    await writeFile(join(chromeDir, 'Local State'), JSON.stringify({
      profile: { info_cache: { Default: { name: 'Chrome Person', user_name: 'chrome@example.com' } } },
    }))
    const preferred = await discoverChromeProfiles({
      platform: 'win32', env: { LOCALAPPDATA: root }, home: root, locked: async () => false,
    })
    expect(preferred.browser).toBe('chrome')
    expect(preferred.profiles[0]!.name).toBe('Chrome Person')
    expect(preferred.note).toBe('')

    const many: Record<string, unknown> = {}
    for (let index = 0; index < MAX_CHROME_PROFILES + 5; index += 1) many[`Profile ${String(index)}`] = { name: `P${String(index)}` }
    await writeFile(join(chromeDir, 'Local State'), JSON.stringify({ profile: { info_cache: many } }))
    const capped = await discoverChromeProfiles({ platform: 'win32', env: { LOCALAPPDATA: root }, home: root, locked: async () => false })
    expect(capped.profiles).toHaveLength(MAX_CHROME_PROFILES)
  })

  it('reports missing and malformed Local State as an actionable non-fatal result', async () => {
    const root = await folder()
    const userDataDir = join(root, 'Google', 'Chrome', 'User Data')
    await mkdir(userDataDir, { recursive: true })
    const missing = await discoverChromeProfiles({ platform: 'win32', env: { LOCALAPPDATA: root }, home: root })
    expect(missing.browser).toBe('chrome')
    expect(missing.profiles).toEqual([])
    expect(missing.note).toMatch(/Local State/u)
    expect(missing.note).toMatch(/Refresh/u)
    expect(missing.note).toMatch(/dedicated isolated profile/u)

    await writeFile(join(userDataDir, 'Local State'), '{not json')
    const malformed = await discoverChromeProfiles({ platform: 'win32', env: { LOCALAPPDATA: root }, home: root })
    expect(malformed.profiles).toEqual([])
    expect(malformed.note).toMatch(/Local State/u)
    expect(malformed.note).toMatch(/dedicated isolated profile/u)

    await writeFile(join(userDataDir, 'Local State'), JSON.stringify({ profile: { info_cache: 'nope' } }))
    const wrongShape = await discoverChromeProfiles({ platform: 'win32', env: { LOCALAPPDATA: root }, home: root })
    expect(wrongShape.profiles).toEqual([])
    expect(wrongShape.note).toMatch(/profile list/u)

    const none = await discoverChromeProfiles({ platform: 'darwin', env: {}, home: join(root, 'empty-home') })
    expect(none.browser).toBe('none')
    expect(none.userDataDir).toBe('')
    expect(none.profiles).toEqual([])
    expect(none.note).toMatch(/Google Chrome was not found/u)
  })

  it('rejects unsafe directory keys and skips them in Local State', async () => {
    for (const key of ['', '..', '.', '../evil', 'Profile/1', 'Profile\\1', 'a..b', 'Profile 1', 'Default', 'Profile 10']) {
      const safe = isSafeChromeProfileDirectory(key)
      if (key === 'Default' || key === 'Profile 1' || key === 'Profile 10') expect(safe, key).toBe(true)
      else expect(safe, key).toBe(false)
    }
    expect(() => assertSafeChromeProfileDirectory('../evil')).toThrow(SiteError)
    try {
      assertSafeChromeProfileDirectory('Profile/1')
    } catch (error) {
      expect((error as SiteError).code).toBe('SITE_PROFILE_UNSAFE_DIRECTORY')
    }
    const root = await folder()
    await chromeFixture({
      Default: { name: 'Safe Person' },
      '../evil': { name: 'Traversal' },
      'Profile/1': { name: 'Slash' },
      'a..b': { name: 'Double dot' },
      'Profile 1': { name: 'Second' },
    }, root)
    const listing = await discoverChromeProfiles({ platform: 'win32', env: { LOCALAPPDATA: root }, home: root, locked: async () => false })
    expect(listing.profiles.map(profile => profile.directory)).toEqual(['Default', 'Profile 1'])
    expect(listing.note).toContain('skipped')
  })

  it('marks every profile running when the Chrome user-data directory is locked', async () => {
    const root = await folder()
    await chromeFixture({ Default: { name: 'Person' }, 'Profile 1': { name: 'Work' } }, root)
    const locked = await discoverChromeProfiles({
      platform: 'win32',
      env: { LOCALAPPDATA: root },
      home: root,
      locked: async () => true,
    })
    expect(locked.profiles.map(profile => profile.running)).toEqual([true, true])

    // Real lock metadata: a free directory is unlocked; a live SingletonLock marks it held on POSIX hosts.
    const free = await folder()
    await writeFile(join(free, 'lockfile'), '')
    expect(await directoryLocked(free, 'win32')).toBe(false)
    expect(await directoryLocked(free, 'linux')).toBe(false)
    if (process.platform !== 'win32') {
      await symlink(`${hostname()}-${String(process.pid)}`, join(free, 'SingletonLock'))
      expect(await directoryLocked(free, 'linux')).toBe(true)
      await rm(join(free, 'SingletonLock'))
      await symlink(`${hostname()}-999999999`, join(free, 'SingletonLock'))
      expect(await directoryLocked(free, 'linux')).toBe(false)
    }
  })
})
