/**
 * Discovery of installed Chrome-family profiles for website sessions. Only Chrome's `Local State` metadata (display
 * name and account email) and the profile folder's existence and lock state are read; Cookies, Login Data, passwords,
 * tokens and any other profile files are never read, copied, logged or stored.
 * @module @hackdevcode/dsh-mcp-directory/chrome-profiles
 */

import { existsSync } from 'node:fs'
import { open, readFile, readlink } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { SiteError } from './site-errors.ts'

/** Browser whose user-data directory supplied the profile list. */
export type ChromeBrowserSource = 'chrome' | 'chromium' | 'edge'

/** Avatar badge color token used by the Chrome profile picker. */
export type ChromeAvatarColor = 'blue' | 'green' | 'purple' | 'orange' | 'red' | 'teal'

/** One local Chrome profile a website session can bind to. */
export interface ChromeProfile {
  /** Stable Chrome profile directory key, such as `Default` or `Profile 1`; never a path. */
  directory: string
  /** Display name from Local State, falling back to the directory key. */
  name: string
  /** Signed-in account email from `user_name` or `gaia_name`; empty when absent or not an email. */
  email: string
  /** One or two characters for the avatar badge. */
  initials: string
  /** Deterministic badge color token. */
  color: ChromeAvatarColor
  /** True when a browser currently holds the Chrome user-data directory open. */
  running: boolean
}

/** Profiles detected for the Chrome-family browsers on this machine. */
export interface ChromeProfilesListing {
  /** Browser source: Chrome first, Chromium or Edge only as a fallback; `none` when no browser was found. */
  browser: ChromeBrowserSource | 'none'
  /** Resolved browser user-data directory; empty when no browser was found. */
  userDataDir: string
  /** Profiles in stable order: `Default` first, then `Profile N` numerically, then other names. */
  profiles: ChromeProfile[]
  /** Actionable non-fatal notice for a missing or unusable Local State or an empty list; empty when clean. */
  note: string
}

/** One platform candidate user-data directory, in priority order. */
export interface ChromeUserDataCandidate {
  /** Browser the directory belongs to. */
  browser: ChromeBrowserSource
  /** Absolute user-data directory for that browser. */
  userDataDir: string
}

/** Test seams and bounds of {@link discoverChromeProfiles}. */
export interface ChromeDiscoveryOptions {
  /** Platform to resolve paths for; `process.platform` by default. */
  platform?: string | undefined
  /** Environment for home, LOCALAPPDATA and XDG_CONFIG_HOME; `process.env` by default. */
  env?: Readonly<Record<string, string | undefined>> | undefined
  /** Home directory override; `os.homedir()` by default. */
  home?: string | undefined
  /** Whether a candidate user-data directory exists; `existsSync` by default. */
  exists?: ((path: string) => boolean) | undefined
  /** Reads one text file (Local State only); replaceable in tests. */
  readText?: ((path: string) => Promise<string>) | undefined
  /** Lock probe for the user-data directory; replaceable in tests. */
  locked?: ((directory: string) => Promise<boolean> | boolean) | undefined
  /** Most profiles returned after ordering; 32 by default. */
  maxProfiles?: number | undefined
}

/** Most profiles returned by {@link discoverChromeProfiles}. */
export const MAX_CHROME_PROFILES = 32

/** Longest Chrome directory key accepted; real keys are short folder names such as `Default` or `Profile 1`. */
const MAX_DIRECTORY_KEY_LENGTH = 64

/** Badge colors cycled deterministically from the profile key. */
const AVATAR_COLORS: readonly ChromeAvatarColor[] = ['blue', 'green', 'purple', 'orange', 'red', 'teal']

/** A plain basic email shape; anything else in Local State is treated as absent rather than shown as an address. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

/** Safe Chrome profile directory keys: a short folder name with no separators, dots or traversal segments. */
const SAFE_DIRECTORY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _-]*$/u

/** How each fallback browser is named in an actionable note. */
const BROWSER_NAMES: Readonly<Record<ChromeBrowserSource, string>> = {
  chrome: 'Google Chrome',
  chromium: 'Chromium',
  edge: 'Microsoft Edge',
}

/**
 * Whether a Chrome profile directory key is safe to pass to Chrome's `--profile-directory` flag and store.
 * @param directory - candidate key from Local State or a binding.
 * @returns true for a short folder name with no slash, backslash, NUL or `..` traversal.
 */
export function isSafeChromeProfileDirectory(directory: string): boolean {
  if (typeof directory !== 'string') return false
  if (directory.length === 0 || directory.length > MAX_DIRECTORY_KEY_LENGTH) return false
  if (directory === '.' || directory.includes('..')) return false
  if (directory.includes('/') || directory.includes('\\') || directory.includes('\0')) return false
  return SAFE_DIRECTORY_PATTERN.test(directory)
}

/**
 * Validate a Chrome profile directory key or fail with a typed error.
 * @param directory - candidate key.
 * @returns the same safe key.
 * @throws {SiteError} `SITE_PROFILE_UNSAFE_DIRECTORY` when the key is empty, too long or could traverse folders.
 */
export function assertSafeChromeProfileDirectory(directory: string): string {
  if (!isSafeChromeProfileDirectory(directory)) {
    throw new SiteError(`"${directory.slice(0, 80)}" is not a safe Chrome profile folder key`, 'SITE_PROFILE_UNSAFE_DIRECTORY')
  }
  return directory
}

/**
 * The Chrome-family user-data directory candidates on a platform, Chrome first, then Chromium and Edge.
 * @param platform - `process.platform` or a test platform.
 * @param environment - process environment for LOCALAPPDATA, HOME and XDG_CONFIG_HOME.
 * @param home - Home directory used when the environment does not provide one.
 * @returns candidate directories in priority order.
 */
export function chromeUserDataCandidates(
  platform: string,
  environment: Readonly<Record<string, string | undefined>>,
  home: string = environment['HOME'] !== undefined && environment['HOME'] !== '' ? environment['HOME'] : homedir(),
): ChromeUserDataCandidate[] {
  if (platform === 'win32') {
    const local = environment['LOCALAPPDATA'] !== undefined && environment['LOCALAPPDATA'] !== ''
      ? environment['LOCALAPPDATA']
      : join(home, 'AppData', 'Local')
    return [
      { browser: 'chrome', userDataDir: join(local, 'Google', 'Chrome', 'User Data') },
      { browser: 'chromium', userDataDir: join(local, 'Chromium', 'User Data') },
      { browser: 'edge', userDataDir: join(local, 'Microsoft', 'Edge', 'User Data') },
    ]
  }
  if (platform === 'darwin') {
    return [
      { browser: 'chrome', userDataDir: join(home, 'Library', 'Application Support', 'Google', 'Chrome') },
      { browser: 'chromium', userDataDir: join(home, 'Library', 'Application Support', 'Chromium') },
      { browser: 'edge', userDataDir: join(home, 'Library', 'Application Support', 'Microsoft Edge') },
    ]
  }
  const configured = environment['XDG_CONFIG_HOME']
  const base = configured !== undefined && configured.trim() !== '' ? configured : join(home, '.config')
  return [
    { browser: 'chrome', userDataDir: join(base, 'google-chrome') },
    { browser: 'chromium', userDataDir: join(base, 'chromium') },
    { browser: 'edge', userDataDir: join(base, 'microsoft-edge') },
  ]
}

/**
 * Whether a live browser holds a user-data or profile directory lock.
 * @param directory - user-data or profile folder.
 * @param platform - `process.platform`.
 * @returns true when the browser's lockfile is held or its SingletonLock names a live process on this host.
 */
export async function directoryLocked(directory: string, platform: string = process.platform): Promise<boolean> {
  if (platform === 'win32') {
    let handle
    try {
      handle = await open(join(directory, 'lockfile'), 'r+')
      return false
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
    } finally {
      await handle?.close()
    }
  }
  let target: string
  try {
    target = await readlink(join(directory, 'SingletonLock'))
  } catch (error) {
    // No lock: no browser holds the directory.
    void error
    return false
  }
  // The lock names `<host>-<pid>`; another host or a dead process is stale.
  const match = /^(.*)-(\d+)$/u.exec(target)
  if (match === null || match[1] !== hostname()) return false
  try {
    process.kill(Number(match[2]), 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Extract the account email from Local State's allowed fields only: `user_name` or, when that is not an email,
 * `gaia_name`. Other fields are ignored.
 */
function accountEmail(entry: Readonly<Record<string, unknown>>): string {
  for (const field of ['user_name', 'gaia_name'] as const) {
    const value = entry[field]
    if (typeof value !== 'string') continue
    const email = value.trim().slice(0, 200)
    if (EMAIL_PATTERN.test(email)) return email
  }
  return ''
}

/** One or two characters derived from a profile name, falling back to its directory key. */
function profileInitials(name: string, directory: string): string {
  const words = name.trim().split(/\s+/u).map(word => word.replace(/[^A-Za-z0-9]/gu, '')).filter(word => word !== '')
  if (words.length >= 2) {
    const first = (words[0] ?? '').charAt(0)
    const second = (words[1] ?? '').charAt(0)
    if (first !== '' || second !== '') return `${first}${second}`.toUpperCase()
  }
  const single = words[0] ?? directory.replace(/[^A-Za-z0-9]/gu, '')
  return (single.slice(0, 2) || 'P').toUpperCase()
}

/** Stable badge color from the profile key. */
function profileColor(directory: string): ChromeAvatarColor {
  let sum = 0
  for (const char of directory) sum += char.codePointAt(0) ?? 0
  return AVATAR_COLORS[sum % AVATAR_COLORS.length] ?? 'blue'
}

/** Order profiles the way Chrome's picker lists them: Default first, then Profile N numerically, then by name. */
function profileDirectoryRank(directory: string): number {
  if (directory === 'Default') return 0
  const match = /^Profile (\d+)$/u.exec(directory)
  return match === null ? Number.POSITIVE_INFINITY : Number(match[1])
}

/** Compare two safe profile keys for stable display order. */
function compareDirectories(a: string, b: string): number {
  const rankA = profileDirectoryRank(a)
  const rankB = profileDirectoryRank(b)
  if (rankA !== rankB) return rankA - rankB
  if (Number.isFinite(rankA)) return a.localeCompare(b)
  return a.localeCompare(b)
}

/** Whether a Local State value is a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Discover the local Chrome-family browser and its profiles from Local State metadata only.
 * @param options - platform, environment, home and filesystem test seams and the profile cap.
 * @returns the browser source, user-data directory, ordered profiles and an actionable note when none can be listed.
 */
export async function discoverChromeProfiles(options: ChromeDiscoveryOptions = {}): Promise<ChromeProfilesListing> {
  const platform = options.platform ?? process.platform
  const environment = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const readText = options.readText ?? ((path: string) => readFile(path, 'utf8'))
  const locked = options.locked ?? ((directory: string) => directoryLocked(directory, platform))
  const maxProfiles = Math.max(1, Math.min(options.maxProfiles ?? MAX_CHROME_PROFILES, MAX_CHROME_PROFILES))
  const candidates = chromeUserDataCandidates(platform, environment, options.home)
  const selected = candidates.find(candidate => exists(candidate.userDataDir))
  if (selected === undefined) {
    return {
      browser: 'none',
      userDataDir: '',
      profiles: [],
      note: 'Google Chrome was not found on this computer. Install Chrome, or choose the dedicated isolated profile.',
    }
  }
  const { browser, userDataDir } = selected
  const fallbackNote = browser === 'chrome' ? '' : `Google Chrome was not found; showing ${BROWSER_NAMES[browser]} profiles.`
  const withNote = (profiles: ChromeProfile[], note: string): ChromeProfilesListing => ({
    browser,
    userDataDir,
    profiles,
    note: [note, fallbackNote].filter(part => part !== '').join(' '),
  })
  let parsed: unknown
  try {
    parsed = JSON.parse(await readText(join(userDataDir, 'Local State')))
  } catch (error) {
    // Missing or malformed Local State is non-fatal: report an actionable note with no profiles.
    void error
    return withNote([], `Could not read ${BROWSER_NAMES[browser]}'s Local State. Open ${BROWSER_NAMES[browser]} once, `
      + 'then choose Refresh, or choose the dedicated isolated profile.')
  }
  const profileSection = isRecord(parsed) ? parsed['profile'] : undefined
  const infoCache = isRecord(profileSection) ? profileSection['info_cache'] : undefined
  if (!isRecord(infoCache)) {
    return withNote([], `Could not read ${BROWSER_NAMES[browser]}'s profile list. Open ${BROWSER_NAMES[browser]} once, `
      + 'then choose Refresh, or choose the dedicated isolated profile.')
  }
  const allKeys = Object.keys(infoCache).sort(compareDirectories)
  const safeKeys = allKeys.filter(isSafeChromeProfileDirectory)
  const skippedUnsafe = safeKeys.length < allKeys.length
  const running = await locked(userDataDir)
  const profiles = safeKeys.slice(0, maxProfiles).map((directory): ChromeProfile => {
    const raw = infoCache[directory]
    const entry = isRecord(raw) ? raw : {}
    const rawName = entry['name']
    const trimmedName = typeof rawName === 'string' ? rawName.trim().slice(0, 100) : ''
    const name = trimmedName === '' ? directory : trimmedName
    return {
      directory,
      name,
      email: accountEmail(entry),
      initials: profileInitials(name, directory),
      color: profileColor(directory),
      running,
    }
  })
  if (profiles.length === 0) {
    return withNote([], `No ${BROWSER_NAMES[browser]} profiles were found. Open ${BROWSER_NAMES[browser]} once, `
      + 'then choose Refresh, or choose the dedicated isolated profile.')
  }
  const skippedNote = skippedUnsafe ? 'Some profiles were skipped because their folder names are not safe to use.' : ''
  return withNote(profiles, skippedNote)
}
