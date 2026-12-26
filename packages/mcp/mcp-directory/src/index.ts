/**
 * The MCP server directory: a curated catalog of well-known MCP servers that the person, or an agent on their
 * behalf, turns on with one choice. Each enabled server runs as its own `mcp-client` instance, mounted and removed
 * live as the choice changes, with its tools in an on-demand group so they cost nothing until an agent loads them.
 * Choices live in this entry's volatile `servers` setting, which Settings forms and the `mcp_directory` tool edit.
 * The person's own servers (`custom`) and connectors (`connectors`: remote servers signed in to with OAuth) mount
 * the same way, and so do website sessions (`sites`: any website the person signed in to in a browser profile kept
 * for Hack Dev Code, driven through a browser MCP server) and connected apps (`apps`: App Control, an installed app
 * the person connected, driven through an MCP server generated for it from a probe of its command line, automation
 * interfaces and windows). The `mcpDirectory` service is the same set of changes for
 * a settings page, and `mcpAuth` hands a connector's connection its sign-in. The plugin also provides the built-in
 * skills and one skill per website session and per connected app.
 * @module @hackdevcode/dsh-mcp-directory
 */

import { createHash, randomBytes } from 'node:crypto'
import type { Context, Fiber } from '@hackdevcode/cordis'
import type { Volatile } from '@hackdevcode/cosmokit'
import z from '@hackdevcode/schemastery'
import * as McpClient from '@hackdevcode/dsh-mcp-client'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@hackdevcode/dsh-tools'
import type { SettingsPathOp } from '@hackdevcode/dsh-settings'
import type {} from '@hackdevcode/cordis-plugin-loader'
import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { credentialRef } from '@hackdevcode/dsh-credentials'
import { approveEscalation } from '@hackdevcode/dsh-sandbox'
import type {} from '@hackdevcode/dsh-sandbox-policy'
import type {} from '@hackdevcode/dsh-user-approval'
import type { ToolRunContext } from '@hackdevcode/dsh-tools'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {} from '@hackdevcode/dsh-host-webserver'
import { credentialKey } from '@hackdevcode/dsh-credentials'
// Type-only: the optional skill registry the built-in and website skills are provided to.
import type { SkillCandidate, SkillProvider } from '@hackdevcode/dsh-skill'
import { BUILTIN_SKILL_PROVIDER, BUILTIN_SKILLS } from './builtin-skills.ts'
import { findBrowser, normalizeSiteProfileBinding, siteClientConfig, siteHostKey, siteId, siteSkillBody, siteUrl } from './sites.ts'
import type { SiteBrowser, SiteEntry, SiteProfileBinding } from './sites.ts'
import { discoverChromeProfiles } from './chrome-profiles.ts'
import type { ChromeProfilesListing } from './chrome-profiles.ts'
import { SiteError } from './site-errors.ts'
import { SiteBrowsers } from './site-browser.ts'
import type { BrowserLauncher, DevToolsCall } from './site-browser.ts'
import { CONNECTORS, DIRECTORY, findServer } from './catalog.ts'
import { ConnectorAuth } from './oauth.ts'
import { findSkill, installSkill, removeSkill, SKILLS, skillState } from './skills.ts'
import type { DirectoryServer } from './catalog.ts'
import type { AuthRunner, ConnectorGrant, GrantStore } from './oauth.ts'
import type { ConnectorStatus, CustomServer, McpDirectoryControl, ServerStatus, SiteStatus } from './types.ts'
import { appId, listLinuxApps, mergeWindowsDiscovery, WINDOWS_DISCOVERY } from './app-discovery.ts'
import type { InstalledApp, WindowsDiscovery } from './app-discovery.ts'
import { appAtPath } from './app-path.ts'
import { programNames, sameProgram, webAppOf } from './app-programs.ts'
import { controlMode, probeApp, runProbe } from './app-probe.ts'
import type { AppMode, AppProfile, ProbeRunner } from './app-probe.ts'
import { APP_FILES, APP_SERVER_VERSION, writeAppServer } from './app-server.ts'
import { verifyApp } from './app-verify.ts'
import { appClientConfig, appSkillBody, appStatus } from './apps.ts'
import type { AppBuildStatus, AppChoice, AppEntry, AppStatus, BlockedAppEntry, InstalledAppRow } from './apps.ts'
import { MAX_GUIDE_CHARS, validateRecipes } from './app-recipes.ts'
import type { AppRecipes } from './app-recipes.ts'
import { builderPrompt, builderReminder } from './app-builder.ts'
import type { AppIssue, BuildKind } from './app-builder.ts'
import { McpDirectoryError } from './errors.ts'
import { boundContextSummary, createUserMessage } from '@hackdevcode/dsh-llm'
import type {} from '@hackdevcode/dsh-agent'
import type {} from '@hackdevcode/dsh-api-session-controller'
import type {} from '@hackdevcode/dsh-session-title'
import type {} from '@hackdevcode/dsh-workspace'

export { CONNECTORS, DIRECTORY, findServer } from './catalog.ts'
export type { DirectoryConnector, DirectoryServer } from './catalog.ts'
export { ConnectorAuth } from './oauth.ts'
export type { AuthRunner, ConnectorGrant, GrantStore } from './oauth.ts'
export type {
  ConnectorChoice, ConnectorStatus, CustomServer, McpDirectoryControl, ServerChange, ServerStatus, SiteChoice, SiteStatus, SkillStatus,
} from './types.ts'
export { BUILTIN_SKILL_PROVIDER, BUILTIN_SKILLS } from './builtin-skills.ts'
export type { BuiltinSkill } from './builtin-skills.ts'
export {
  browserCandidates, findBrowser, normalizeSiteProfileBinding, playwrightMcpCommand, PLAYWRIGHT_MCP_VERSION, siteClientConfig,
  siteHostKey, siteId, siteSkillBody, siteUrl,
} from './sites.ts'
export type { SiteBrowser, SiteEntry, SiteProfileBinding, SiteSignIn } from './sites.ts'
export {
  assertSafeChromeProfileDirectory, chromeUserDataCandidates, directoryLocked, discoverChromeProfiles, isSafeChromeProfileDirectory,
  MAX_CHROME_PROFILES,
} from './chrome-profiles.ts'
export type {
  ChromeAvatarColor, ChromeBrowserSource, ChromeDiscoveryOptions, ChromeProfile, ChromeProfilesListing, ChromeUserDataCandidate,
} from './chrome-profiles.ts'
export { SiteError } from './site-errors.ts'
export type { SiteErrorCode } from './site-errors.ts'
export {
  BROWSER_LOG_FILE, callDevTools, chromeSiteBrowserArgs, DEVTOOLS_PORT_FILE, launchBrowser, profileLocked, siteBrowserArgs, SiteBrowsers,
} from './site-browser.ts'
export type { BrowserExit, BrowserLauncher, DevToolsCall, LaunchedBrowser, RunningBrowser, SiteBrowsersOptions } from './site-browser.ts'
export { appId, desktopApp, desktopDirs, innerCommand, linuxApps, mergeWindowsDiscovery, parseDesktopEntry, parseExec, splitWindowsArgs } from './app-discovery.ts'
export type { InstalledApp, WindowsDiscovery } from './app-discovery.ts'
export {
  companionCandidates, controlMode, dbusNamesFor, elevatesPrivileges, looksLikeHelp, manualSummary, parseHelp, probeApp, programKind,
  rankClis, runProbe, versionLine,
} from './app-probe.ts'
export type {
  AppBinary, AppCheck, AppCli, AppCommand, AppMode, AppOption, AppProfile, ProbeOptions, ProbeRun, ProbeRunner, ProbeRunOptions,
} from './app-probe.ts'
export { MAX_GUIDE_CHARS, MAX_RECIPE_STEPS, MAX_RECIPES, recipeLines, stepTools, validateRecipes } from './app-recipes.ts'
export type { AppRecipe, AppRecipeParam, AppRecipes, AppRecipeStep } from './app-recipes.ts'
export { builderPrompt, builderReminder } from './app-builder.ts'
export type { AppIssue, BuildBrief, BuildKind } from './app-builder.ts'
export { APP_FILES, APP_SERVER_SOURCE, APP_SERVER_VERSION, LINUX_UI, WINDOWS_UI, writeAppServer } from './app-server.ts'
export { PersistentJsonLinesHelper, type PersistentHelperOptions } from './app-ui-helper.ts'
export { scrubbedVerifyEnv, StdioMcp, verifyApp } from './app-verify.ts'
export type { VerifyOptions } from './app-verify.ts'
export { appClientConfig, appSkillBody, appStatus } from './apps.ts'
export type { AppBuildStatus, AppChoice, AppEntry, AppStatus, BlockedAppEntry, InstalledAppRow } from './apps.ts'
export { appAtPath } from './app-path.ts'
export { MCP_DIRECTORY_ERROR_CODES, McpDirectoryError } from './errors.ts'
export type { McpDirectoryErrorCode } from './errors.ts'

declare module '@hackdevcode/dsh-llm' {
  interface MessageSourceMap {
    /** The brief App Control gives the agent session that builds, improves or re-checks one app's tools and skill. */
    'app-control': { kind: 'app-control'; app: string; build: BuildKind; form: 'notice'; summary: string }
  }
}

declare module '@hackdevcode/cordis' {
  interface Context {
    /** The server, connector and skill directory, for a settings page. */
    mcpDirectory: McpDirectoryControl
  }
  interface Events {
    /** A server, connector or skill was turned on, off, added, removed, signed in to or signed out of.
     * @mode emit
     */
    'mcp-directory/changed'(): void
  }
}

/** The browser callback path a connector's authorization server redirects to. */
export const OAUTH_CALLBACK_PATH = '/mcp/oauth/callback'

/** Ids a custom server or connector may use: also an MCP server name and a credential key segment. */
const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u
export { INSTALLED_MARKER, SKILLS, findSkill, installSkill, removeSkill, skillState } from './skills.ts'
export type { DirectorySkill, GitRunner } from './skills.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'mcp-directory'

/** Services required: the tool registry. Settings is optional and read when a choice is saved. */
export const inject = ['tools']

/** One server the person turned on. */
export interface ServerChoice {
  /** Run the server; a choice turned off keeps its keys and folders for later. */
  enabled: boolean
  /**
   * Values typed into the profile by hand for the keys the server requires. Prefer the credential store: a key left
   * out here is read from it, under the key's own name, and then from the environment Hack Dev Code started in.
   */
  env?: Readonly<Record<string, string>> | undefined
  /** Folders for a server that opens folders, such as filesystem. */
  roots?: readonly string[] | undefined
}

/** One connector the person added. */
export interface ConnectorEntry {
  /** Use the connector; a choice turned off keeps its sign-in for later. */
  enabled: boolean
  /** Name shown for a connector that is not in the directory. */
  title?: string | undefined
  /** The connector's MCP address. */
  url: string
}

/** Plugin config. */
export interface Config {
  /** Chosen servers by directory id; edited live by Settings and `mcp_directory`. */
  servers: Volatile<Record<string, ServerChoice>>
  /** The person's own MCP servers by id. */
  custom: Volatile<Record<string, CustomServer>>
  /** Connectors the person added, by id. */
  connectors: Volatile<Record<string, ConnectorEntry>>
  /** Websites the person signed in to, by id. */
  sites: Volatile<Record<string, SiteEntry>>
  /** Installed apps the person connected (App Control), by id. */
  apps: Volatile<Record<string, AppEntry>>
  /** Apps agents must never use, by their key in the installed-app list. */
  blockedApps: Volatile<Record<string, BlockedAppEntry>>
  /** Test seam: the OAuth flow; the MCP SDK's when unset. */
  authRunner?: AuthRunner | undefined
  /** Test seam: the Hack Dev Code home that holds skills and website profiles; resolved from the environment when unset. */
  home?: string | undefined
  /** Test seam: finds the browser website sessions run in; the installed Chrome, Edge or Chromium when unset. */
  browserFinder?: (() => SiteBrowser | undefined) | undefined
  /** Test seam: starts a website session's browser; a detached process when unset. */
  browserLauncher?: BrowserLauncher | undefined
  /** Test seam: sends DevTools commands to a website session's browser; a WebSocket client when unset. */
  browserDevTools?: DevToolsCall | undefined
  /** Test seam: whether no window can be shown; true on Linux without a display when unset. */
  browserHeadless?: (() => boolean) | undefined
  /** Test seam: whether the browser lets others drive the person's own profile folder; Chrome does not, so false when unset. */
  browserOwnProfile?: (() => boolean) | undefined
  /** Test seam: how long a website session's browser has to start; 30 s when unset. */
  browserStartTimeoutMs?: number | undefined
  /** Test seam: lists the local Chrome profiles; Local State discovery across platform locations when unset. */
  chromeDiscovery?: (() => Promise<ChromeProfilesListing>) | undefined
  /** Test seam: lists the installed apps; the Start menu (Windows) or desktop entries (Linux) when unset. */
  appLister?: (() => Promise<InstalledApp[]>) | undefined
  /** Test seam: runs the probe's commands; real processes when unset. */
  probeRunner?: ProbeRunner | undefined
  /**
   * When a connected app's installed version changes, let an agent re-check and update the operations its builder saved
   * (each check is an agent session that uses model quota). The app is probed again either way.
   */
  appAutoUpdate?: boolean | undefined
  /** Most App Control builder sessions that run at once; more wait in a queue (each is a full agent session). */
  appMaxBuilders?: number | undefined
  /** Test seam: milliseconds after start before connected apps are first checked for updates; 0 turns the check off. */
  appCheckDelayMs?: number | undefined
  /** Test seam: milliseconds between those checks; six hours when unset. */
  appCheckIntervalMs?: number | undefined
  /** Test seam: longest wait for a saved or refreshed app's restarted server to offer its tools; 15 s when unset. */
  appRestartWaitMs?: number | undefined
}

/** Rank of a skill that ships with the app (mirrors `BUNDLED_SKILL_RANK` of the skill registry): the person's own skills win. */
const BUILTIN_SKILL_RANK = 600

/** Whether a website can be used, in words for an agent. */
function siteState(site: SiteStatus): string {
  if (site.note !== '') return site.note
  if (!site.enabled) return 'turned off by the person'
  if (site.signIn === undefined) return 'sign-in not confirmed'
  return site.signIn.state === 'needed' ? 'sign-in needed' : 'signed in'
}

/** What an agent or a page is told about an app agents must not use. */
const blockedMessage = (name: string): string =>
  `Agents may not use ${name}: it is blocked in App control. Only the person can allow it again, in Settings, Customize, App control.`

/** How long what was learned about a disconnected app is kept. */
const REMOVED_APP_DAYS = 30

/** Ending of the file that marks the folder of a removed website session as still to be deleted. */
const REMOVED_MARK = '.removed'

/** Longest playbook kept for one website, so its skill stays small enough to load. */
const MAX_PLAYBOOK_CHARS = 20_000

export const Config: z<Config> = z.object({
  servers: z.dict(z.object({
    enabled: z.boolean().default(true),
    env: z.dict(z.string().role('secret')),
    roots: z.array(String),
  })).default({}).volatile(),
  custom: z.dict(z.object({
    enabled: z.boolean().default(true),
    title: z.string(),
    command: z.string(),
    args: z.array(String),
    env: z.dict(z.string().role('secret')),
    url: z.string(),
    headers: z.dict(z.string().role('secret')),
  })).default({}).volatile(),
  connectors: z.dict(z.object({
    enabled: z.boolean().default(true),
    title: z.string(),
    url: z.string().required(),
  })).default({}).volatile(),
  sites: z.dict(z.object({
    enabled: z.boolean().default(true),
    title: z.string(),
    url: z.string().required(),
    profile: z.union([
      z.object({ kind: z.const('dedicated') }),
      z.object({ kind: z.const('chrome'), directory: z.string().required(), name: z.string().required(), email: z.string() }),
    ]),
    // A union, so that a session without it stays without it: an object alone would be filled in and miss its fields.
    signIn: z.union([
      z.object({ state: z.union([z.const('signed-in'), z.const('needed')]).required(), at: z.number().required() }),
    ]),
  })).default({}).volatile(),
  apps: z.dict(z.object({
    enabled: z.boolean().default(true),
    title: z.string(),
    key: z.string().required(),
    path: z.string(),
    addedBy: z.const('agent'),
  })).default({}).volatile(),
  blockedApps: z.dict(z.object({
    name: z.string().required(),
    executable: z.string(),
    packageId: z.string(),
    // A union, so that a list which an earlier version did not save stays missing instead of becoming an empty one.
    programs: z.union([z.array(z.string())]),
    webApp: z.boolean(),
  })).default({}).volatile().description('Apps agents must never use, by their key in the installed-app list.'),
  appAutoUpdate: z.boolean().default(true).description('Re-check an app\'s agent-built operations with an agent when the app is updated.'),
  appMaxBuilders: z.number().step(1).min(1).max(8).default(2).description('Most App Control builder sessions that run at once; more wait in a queue.'),
}) as z<Config>

/**
 * The mcp-client config that starts one of the person's own servers.
 * @param id - the server id.
 * @param server - what the person entered.
 * @returns the client config, or a note saying what is missing.
 */
export function customConfig(id: string, server: CustomServer): { config: McpClient.Config } | { note: string } {
  const toolGroup = { name: `mcp-${id}`, description: `${server.title ?? id} MCP server (added by the user).` }
  const shared = { serverName: id, toolGroup, toolCallTimeoutMs: 120_000, failOnStartupError: false }
  if (server.url !== undefined && server.url !== '') {
    if (!URL.canParse(server.url) || !/^https?:$/u.test(new URL(server.url).protocol)) return { note: 'the address is not an http or https URL' }
    return { config: { transport: 'streamable-http', url: server.url, headers: { ...server.headers }, ...shared } as McpClient.Config }
  }
  if (server.command === undefined || server.command.trim() === '') return { note: 'needs a command or an address' }
  return {
    config: { transport: 'stdio', command: server.command, args: [...server.args ?? []], env: { ...server.env }, ...shared } as McpClient.Config,
  }
}

/**
 * The mcp-client config that starts one directory server, or the names of the keys it still needs.
 * @param server - the directory entry.
 * @param choice - the person's choice.
 * @param environment - the environment Hack Dev Code started in.
 * @param defaultRoot - the folder used when a server opens folders and none was chosen.
 * @returns the client config, or the missing key names.
 */
export function clientConfig(
  server: DirectoryServer, choice: ServerChoice, environment: Readonly<Record<string, string | undefined>>, defaultRoot: string,
): { config: McpClient.Config } | { missing: string[] } {
  const values: Record<string, string> = {}
  const missing: string[] = []
  for (const key of server.requires) {
    const value = choice.env?.[key.name] ?? environment[key.name]
    if (value === undefined || value.trim() === '') missing.push(key.name)
    else values[key.name] = value
  }
  if (missing.length > 0) return { missing }
  const fill = (text: string): string => text.replace(/\$\{([A-Z0-9_]+)\}/gu, (whole, key: string) => values[key] ?? whole)
  const toolGroup = { name: `mcp-${server.id}`, description: `${server.title} MCP server: ${server.description}` }
  if (server.launch.transport === 'streamable-http') {
    return {
      config: {
        transport: 'streamable-http', serverName: server.id, url: server.launch.url,
        headers: Object.fromEntries(Object.entries(server.launch.headers).map(([key, value]) => [key, fill(value)])),
        toolGroup, toolCallTimeoutMs: 120_000, failOnStartupError: false,
      } as McpClient.Config,
    }
  }
  const roots = choice.roots !== undefined && choice.roots.length > 0 ? choice.roots : [defaultRoot]
  const args = server.launch.args.flatMap(arg => arg === '${roots}' ? roots : [fill(arg)])
  return {
    config: {
      transport: 'stdio', serverName: server.id, command: server.launch.command, args,
      env: values, toolGroup, toolCallTimeoutMs: 120_000, failOnStartupError: false,
    } as McpClient.Config,
  }
}

/**
 * Mount the chosen servers and register `mcp_directory`.
 * @param ctx - plugin context.
 * @param config - resolved config.
 */
// oxlint-disable-next-line typescript/require-await -- async keeps a load-time failure a rejection
export async function apply(ctx: Context, config: Config): Promise<void> {
  const entryId = ctx.fiber.entry?.options.id
  const home = resolveDshHome(config.home)
  const skillsDir = join(home, 'skills')
  /** Each website session keeps its browser profile and its playbook in its own folder here. */
  const sitesDir = join(home, 'site-sessions')
  /** Folder of one website session, rejecting ids that could escape the site-sessions directory. */
  const siteDirOf = (id: string): string => {
    if (!ID_PATTERN.test(id)) throw new SiteError(`"${id}" is not a safe website session id`, 'SITE_INVALID_ARGUMENT')
    return join(sitesDir, id)
  }
  const profileOf = (id: string): string => join(siteDirOf(id), 'profile')
  const playbookOf = (id: string): string => join(siteDirOf(id), 'PLAYBOOK.md')
  const siteBrowser = (): SiteBrowser | undefined => (config.browserFinder ?? findBrowser)()
  const outputOf = (id: string): string => join(siteDirOf(id), 'output')
  const listChromeProfiles = (): Promise<ChromeProfilesListing> => (config.chromeDiscovery ?? discoverChromeProfiles)()
  /** Resolve and validate a profile binding input against the profiles discovered on this machine. */
  const resolveProfileBinding = async (input: unknown): Promise<SiteProfileBinding> => {
    const normalized = normalizeSiteProfileBinding(input)
    if (normalized.kind === 'dedicated') return normalized
    const listing = await listChromeProfiles()
    const profile = listing.profiles.find(candidate => candidate.directory === normalized.directory)
    if (profile === undefined) {
      const detail = listing.note === '' ? '' : ` ${listing.note}`
      throw new SiteError(
        `Chrome profile "${normalized.name}" (${normalized.directory}) was not found. Refresh the Chrome profiles and choose one, `
        + `or choose the dedicated isolated profile.${detail}`,
        'SITE_PROFILE_NOT_FOUND',
      )
    }
    return {
      kind: 'chrome',
      directory: profile.directory,
      name: profile.name,
      ...profile.email === '' ? {} : { email: profile.email },
    }
  }
  /** The one browser of each website session, shared by the person's sign-in window and the agents. */
  const siteBrowsers = new SiteBrowsers({
    browser: siteBrowser,
    profileOf,
    profileBindingOf: (id) => {
      const site = Object.hasOwn(config.sites.get(), id) ? config.sites.get()[id] : undefined
      return site?.profile
    },
    chromeProfiles: listChromeProfiles,
    urlOf: (id) => {
      const site = Object.hasOwn(config.sites.get(), id) ? config.sites.get()[id] : undefined
      return site?.enabled === true ? siteUrl(site.url)?.href : undefined
    },
    launcher: config.browserLauncher,
    devTools: config.browserDevTools,
    headless: config.browserHeadless,
    startTimeoutMs: config.browserStartTimeoutMs,
    ownProfileDriveable: config.browserOwnProfile,
    onProblemChanged: () => { ctx.emit('mcp-directory/changed') },
  })
  ctx.effect(() => () => { void siteBrowsers.dispose() }, 'mcp-directory: website session browser address')
  const readPlaybook = (id: string): Promise<string> => readFile(playbookOf(id), 'utf8').catch(() => '')
  /** Set once a skill registry is present: tells it the skills this plugin provides have changed. */
  let invalidateSkills = (): void => {}

  /** Each connected app keeps its generated server, its profile and its playbook in its own folder here. */
  const appsDir = join(home, 'app-control')
  const appDirOf = (id: string): string => join(appsDir, id)
  const readProfile = async (id: string): Promise<AppProfile | undefined> => {
    try {
      return JSON.parse(await readFile(join(appDirOf(id), APP_FILES.profile), 'utf8')) as AppProfile
    } catch (error) {
      // No profile yet (the probe is still running) or a damaged one: the app shows as needing a new connection.
      void error
      return undefined
    }
  }
  const readAppPlaybook = (id: string): Promise<string> => readFile(join(appDirOf(id), APP_FILES.playbook), 'utf8').catch(() => '')
  const readGuide = (id: string): Promise<string> => readFile(join(appDirOf(id), APP_FILES.guide), 'utf8').catch(() => '')
  const readRecipes = async (id: string): Promise<AppRecipes | undefined> => {
    try {
      return JSON.parse(await readFile(join(appDirOf(id), APP_FILES.recipes), 'utf8')) as AppRecipes
    } catch (error) {
      // No builder has saved recipes yet, or the file was damaged; the app runs on its generic tools.
      void error
      return undefined
    }
  }
  /** Problems agents hit with an app's tools since they were last built or fixed (its server appends them). */
  const readIssues = async (id: string): Promise<AppIssue[]> => {
    const text = await readFile(join(appDirOf(id), APP_FILES.issues), 'utf8').catch(() => '')
    return text.split('\n').filter(line => line.trim() !== '').flatMap((line): AppIssue[] => {
      let value: Partial<Record<keyof AppIssue, unknown>>
      try {
        value = JSON.parse(line) as Partial<Record<keyof AppIssue, unknown>>
      } catch (error) {
        // A line cut short by a crash mid-write is skipped; the others still count.
        void error
        return []
      }
      const text = (field: unknown): string => typeof field === 'string' ? field : ''
      return [{ at: text(value.at), kind: text(value.kind) || 'error', tool: text(value.tool), args: text(value.args), error: text(value.error), appVersion: text(value.appVersion) }]
    })
  }
  const appOf = (id: string): AppEntry => {
    const app = config.apps.get()[id]
    if (app === undefined) throw new ToolArgsError([`no connected app has the id "${id}"`])
    return app
  }

  /** One app's builder: queued, running in a session, or the last that ended without saving. */
  interface BuildRun {
    status: AppBuildStatus
    /** Whether it was already reminded to save. */
    reminded: boolean
    /** The last error its session reported, kept for the reason it failed. */
    error: string
    /** Whether its tools are on disk, so its session ending while the server restarts is not a failure. */
    saved: boolean
    /** Settles with whether it saved. */
    done: PromiseWithResolvers<boolean>
  }
  /** Builders by app id. */
  const builds = new Map<string, BuildRun>()
  /** The app each running builder session works on, by session id. */
  const builderOf = new Map<string, string>()
  /** Connected apps whose installed version is newer than the one their tools were made for. */
  const updatedTo = new Map<string, string>()
  const maxBuilders = config.appMaxBuilders ?? 2
  const runningBuilders = (): number => [...builds.values()].filter(run => run.status.state === 'building').length
  /** End a queued or running builder: saved, or failed with the reason; then start the next queued one. */
  const finishBuild = (id: string, saved: boolean, note: string): void => {
    const run = builds.get(id)
    if (run === undefined || (run.status.state !== 'building' && run.status.state !== 'queued')) return
    builderOf.delete(run.status.sessionId)
    if (saved) builds.delete(id)
    else run.status = { ...run.status, state: 'failed', note }
    run.done.resolve(saved)
    ctx.emit('mcp-directory/changed')
    startQueued()
  }
  const sessionServices = () => {
    const controller = ctx.get('sessionController')
    const registry = ctx.get('workspaceRegistry')
    if (controller === undefined || registry === undefined) {
      throw new ToolContextUnavailableError('building an app\'s tools with an agent needs the session service, which this profile does not run')
    }
    return { controller, registry }
  }
  /** Open the builder session of one app and give it its brief; the run is already in `builds`. */
  const launchBuilder = async (id: string, run: BuildRun): Promise<void> => {
    const { controller, registry } = sessionServices()
    const entry = appOf(id)
    const profile = await readProfile(id)
    if (profile === undefined) throw new ToolArgsError([`${id} has no profile; connect it again first`])
    const [recipes, issues] = await Promise.all([readRecipes(id), readIssues(id)])
    const kind = run.status.kind
    const title = entry.title ?? profile.name
    const sandbox = join(appDirOf(id), 'sandbox')
    await mkdir(sandbox, { recursive: true })
    const workspace = await registry.resolveByPath(appsDir) ?? await registry.create(appsDir, 'App Control')
    const { sessionId } = await controller.create({ workspaceId: workspace.id })
    const resolved = await controller.resolveAgent(sessionId)
    if ('error' in resolved) {
      throw new McpDirectoryError(
        `the builder session for ${title} could not start: ${resolved.error.message}`,
        'MCP_DIRECTORY_BUILDER_FAILED',
      )
    }
    const agent = resolved.agent
    let verb = 'Re-check'
    if (kind === 'build') verb = 'Build'
    else if (kind === 'improve') verb = 'Fix and improve'
    try {
      ctx.get('sessionTitle')?.rename(agent.session, `App Control: ${verb} ${title}`)
    } catch (error) {
      // A title is a convenience; the build runs untitled.
      ctx.logger.warn('mcp-directory: could not title the builder session of %s: %s', id, error)
    }
    run.status = { state: 'building', kind, sessionId, note: '' }
    builderOf.set(sessionId, id)
    const prompt = builderPrompt({
      kind, id, title, profile, dir: appDirOf(id), sandbox, recipes, issues,
      ...kind === 'update' && recipes !== undefined ? { previousVersion: recipes.appVersion } : {},
    })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: prompt }],
      source: { kind: 'app-control', app: id, build: kind, form: 'notice', summary: boundContextSummary(`App Control: ${verb.toLowerCase()} the tools of ${title}`) },
    }))
    ctx.emit('mcp-directory/changed')
  }
  /** Start queued builders, oldest first, while fewer than `appMaxBuilders` run. */
  const startQueued = (): void => {
    for (const [id, run] of builds) {
      if (runningBuilders() >= maxBuilders) return
      if (run.status.state !== 'queued') continue
      // Reserve the slot before the session opens, so two finishing builders never start the same queued one.
      run.status = { ...run.status, state: 'building' }
      launchBuilder(id, run).catch((error: unknown) => {
        run.status = { ...run.status, state: 'queued' }
        finishBuild(id, false, `the builder session could not start: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
  }
  /**
   * Start an agent session that builds, fixes or re-checks one app's tools and skill, or queue it while
   * `appMaxBuilders` already run. It runs as an ordinary session in the App Control workspace, so the person can open,
   * follow and steer it; it ends by saving with `app_control`.
   */
  const startBuilder = async (id: string, requested?: BuildKind): Promise<AppBuildStatus> => {
    refuseBlocked(appOf(id).key)
    const current = builds.get(id)
    if (current?.status.state === 'building' || current?.status.state === 'queued') return current.status
    appOf(id)
    const profile = await readProfile(id)
    if (profile === undefined) throw new ToolArgsError([`${id} has no profile; connect it again first`])
    sessionServices()
    const [recipes, issues] = await Promise.all([readRecipes(id), readIssues(id)])
    const version = profile.app.version ?? ''
    let kind: BuildKind
    if (requested !== undefined) kind = requested
    else if (issues.length > 0) kind = 'improve'
    else if (recipes === undefined) kind = 'build'
    else if (recipes.appVersion !== version) kind = 'update'
    else kind = 'improve'
    const queued = runningBuilders() >= maxBuilders
    const run: BuildRun = { status: { state: queued ? 'queued' : 'building', kind, sessionId: '', note: '' }, reminded: false, error: '', saved: false, done: Promise.withResolvers<boolean>() }
    builds.set(id, run)
    if (queued) {
      ctx.emit('mcp-directory/changed')
      return run.status
    }
    try {
      await launchBuilder(id, run)
    } catch (error) {
      builds.delete(id)
      run.done.resolve(false)
      startQueued()
      throw error
    }
    return run.status
  }
  const runningBuilderOf = (agent: { session: { id: string } }): { id: string; run: BuildRun } | undefined => {
    const id = builderOf.get(agent.session.id)
    const run = id === undefined ? undefined : builds.get(id)
    return id === undefined || run === undefined || run.status.state !== 'building' ? undefined : { id, run }
  }
  // A builder about to end its turn without saving is reminded once, which continues the turn.
  ctx.on('agent/turn-stopping', ({ agent }) => {
    const found = runningBuilderOf(agent)
    if (found === undefined || found.run.reminded) return
    found.run.reminded = true
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: builderReminder(found.id) }],
      source: { kind: 'app-control', app: found.id, build: found.run.status.kind, form: 'notice', summary: 'App Control: save the tools before finishing' },
    }))
  })
  // A builder session stops for good when it goes idle (its turn ended, its model failed or the person stopped it)
  // or is closed; one that has not saved by then failed, with the error its session reported when there was one.
  ctx.on('agent/error', ({ agent, error }) => {
    const found = runningBuilderOf(agent)
    if (found !== undefined) found.run.error = error instanceof Error ? error.message : String(error)
  })
  ctx.on('agent/status', ({ agent, status }) => {
    const found = runningBuilderOf(agent)
    if (found === undefined || status !== 'idle') return
    finishBuild(found.id, found.run.saved, found.run.error === ''
      ? 'the builder session ended without saving the tools; open it to see why, or press Update to try again'
      : `the builder session failed: ${found.run.error.slice(0, 300)}`)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    const found = runningBuilderOf(agent)
    if (found !== undefined) finishBuild(found.id, found.run.saved, 'the builder session was closed before it saved the tools')
  })
  /**
   * Start an app's builder and, when asked, wait for it; the answer tells an agent what it can use now.
   * @param id - the app's id.
   * @param kind - the kind of build, or chosen from the app's state when unset.
   * @param wait - wait until the builder saved.
   * @param signal - the caller's cancellation; waiting stops when it aborts.
   * @returns what happened, for the agent.
   */
  const buildAndWait = async (id: string, kind: BuildKind | undefined, wait: boolean, signal?: AbortSignal): Promise<string> => {
    let status: AppBuildStatus
    try {
      status = await startBuilder(id, kind)
    } catch (error) {
      return `Its own tested operations were not built (${error instanceof Error ? error.message : String(error)}); its generic tools work.`
    }
    const which = status.state === 'queued' ? 'is queued behind other app builds and will build and test' : `(session ${status.sessionId}) is building and testing`
    if (!wait) {
      return `An App Control builder ${which} its operations and guide; its generic tools work meanwhile, and its do_ tools appear when the`
        + ' builder saves them.'
    }
    const saved = await waitForBuild(id, 40 * 60_000, signal)
    if (saved === undefined) {
      return `The builder is still working${signal?.aborted === true ? '' : ' after 40 minutes'}; carry on with the generic tools, and load the group`
        + ' again later for its do_ tools.'
    }
    if (!saved) return `The builder ended without saving (${builds.get(id)?.status.note ?? 'no reason given'}); use the generic tools.`
    const recipes = await readRecipes(id)
    return `The builder saved ${String(recipes?.recipes.length ?? 0)} tested operation(s) and the guide: load the group mcp-${id} again and read the`
      + ` skill app-${id}.${recipes === undefined || recipes.recipes.length === 0 ? '' : ` Operations: ${recipes.recipes.map(recipe => `do_${recipe.name}`).join(', ')}.`}`
  }
  /**
   * Wait for an app's builder to finish.
   * @param id - the app's id.
   * @param timeoutMs - the longest wait.
   * @param signal - stops the wait when it aborts.
   * @returns whether it saved, or undefined when it was still working at the deadline or the wait was cancelled.
   */
  const waitForBuild = async (id: string, timeoutMs: number, signal?: AbortSignal): Promise<boolean | undefined> => {
    const run = builds.get(id)
    if (run === undefined) return true
    if (run.status.state === 'failed') return false
    if (signal?.aborted === true) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    const stop = new Promise<undefined>((resolve) => {
      const handle = setTimeout(() => { resolve(undefined) }, timeoutMs)
      handle.unref()
      timer = handle
      onAbort = () => { resolve(undefined) }
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([run.done.promise, stop])
    } finally {
      clearTimeout(timer)
      if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort)
    }
  }
  /** Active connects by id, plus reserved ids for in-flight brand-new connects and per-id removal counters. */
  const connecting = new Map<string, { key: string; map: boolean; promise: Promise<{ id: string; profile: AppProfile }> }>()
  const reservedIds = new Set<string>()
  const removedGen = new Map<string, number>()
  /** Bumped on each connect/refresh so syncOnce restarts the live mcp-client fiber with the new profile/server. */
  const appRevisions = new Map<string, number>()
  // Connected apps run this version's server: each one's server and window backends are written again the first time
  // it starts in this process, so an update reaches apps connected by an older Hack Dev Code.
  const upgraded = new Set<string>()
  const upgradeServer = async (id: string): Promise<AppProfile | undefined> => {
    if (connecting.has(id)) {
      const exists = await stat(join(appDirOf(id), APP_FILES.server)).then(() => true, () => false)
      return exists ? await readProfile(id) : undefined
    }
    const profile = await readProfile(id)
    if (profile === undefined) {
      upgraded.delete(id)
      return undefined
    }
    if (upgraded.has(id)) {
      const exists = await stat(join(appDirOf(id), APP_FILES.server)).then(() => true, () => false)
      if (exists) return profile
      upgraded.delete(id)
    }
    await writeAppServer(appDirOf(id), profile)
    upgraded.add(id)
    return profile
  }
  /** The installed apps, read once and kept for two minutes: the Windows listing takes several seconds. */
  let installed: { at: number; apps: Promise<InstalledApp[]> } | undefined
  const discoverInstalled = (refresh: boolean): Promise<InstalledApp[]> => {
    if (!refresh && installed !== undefined && Date.now() - installed.at < 120_000) return installed.apps
    const apps = (async (): Promise<InstalledApp[]> => {
      if (config.appLister !== undefined) return config.appLister()
      if (process.platform === 'linux') return listLinuxApps()
      if (process.platform !== 'win32') return []
      const result = await (config.probeRunner ?? runProbe)(
        ['powershell.exe', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-ExecutionPolicy', 'Bypass',
          '-EncodedCommand', Buffer.from(WINDOWS_DISCOVERY, 'utf16le').toString('base64')],
        { timeoutMs: 120_000 },
      )
      if (result.timedOut) {
        throw new McpDirectoryError(
          'Reading the installed Windows apps timed out after 120 s; try refreshing the list.',
          'MCP_DIRECTORY_TIMEOUT',
        )
      }
      const jsonLine = result.stdout.trim().split(/\r?\n/u).filter(line => line.startsWith('{')).pop()
      if (result.code !== 0 || jsonLine === undefined) {
        const detail = result.stderr.trim().slice(0, 400)
        throw new McpDirectoryError(
          `Could not read the installed Windows apps (exit code ${String(result.code)})${detail === '' ? '' : `: ${detail}`}`,
          'MCP_DIRECTORY_DISCOVERY_FAILED',
        )
      }
      return mergeWindowsDiscovery(JSON.parse(jsonLine) as WindowsDiscovery)
    })()
    installed = { at: Date.now(), apps }
    // A failed listing is not kept, so the next look tries again.
    apps.catch(() => { if (installed?.apps === apps) installed = undefined })
    return apps
  }
  /** Connected apps the last successful listing did not have. */
  let missingApps: ReadonlySet<string> = new Set()
  /** The installed apps, with those the person added by path as long as their program is there. */
  const listInstalled = async (refresh = false): Promise<InstalledApp[]> => {
    const discovered = await discoverInstalled(refresh)
    const entries = Object.entries(config.apps.get())
    const added = await Promise.all(entries.map(async ([, entry]) => {
      if (entry.path === undefined || discovered.some(app => app.key === entry.key)) return undefined
      return appAtPath(entry.path, entry.title).catch((error: unknown) => {
        // Moved or deleted: the card of the app says so.
        void error
        return undefined
      })
    }))
    const apps = [...discovered, ...added.filter(app => app !== undefined)]
    // A list without a single app is a list that could not be read, not a computer without apps.
    if (discovered.length > 0) {
      const keys = new Set(apps.map(app => app.key))
      const missing = new Set(entries.filter(([, entry]) => !keys.has(entry.key)).map(([id]) => id))
      const changed = missing.size !== missingApps.size || [...missing].some(id => !missingApps.has(id))
      missingApps = missing
      if (changed) ctx.emit('mcp-directory/changed')
    }
    return apps
  }
  /** Running clients by server id, with the config each was started with. */
  const running = new Map<string, { fiber: Fiber; key: string }>()
  const notes = new Map<string, string>()
  const choices = (): Readonly<Record<string, ServerChoice>> => config.servers.get()
  /** Whether the person never lets agents use the app of this key. */
  const isBlocked = (key: string): boolean => Object.hasOwn(config.blockedApps.get(), key)

  /** The environment a server's keys are read from: the credential store first, then the process environment. */
  const keyEnvironment = async (server: DirectoryServer): Promise<Record<string, string | undefined>> => {
    const credentials = ctx.get('credentials')
    const values: Record<string, string | undefined> = { ...process.env }
    for (const key of server.requires) {
      const stored = await credentials?.resolve(credentialRef(key.name)).catch(() => undefined)
      if (stored !== undefined) values[key.name] = stored.value
    }
    return values
  }
  const grants: GrantStore = {
    async read(id) {
      const record = await ctx.get('credentials')?.readRecord(credentialKey(name, id))
      return record?.kind === 'grant' ? record.payload as ConnectorGrant : undefined
    },
    async write(id, change) {
      const credentials = ctx.get('credentials')
      if (credentials === undefined) throw new ToolContextUnavailableError('no credential store is available to keep the sign-in')
      await credentials.modifyRecord(credentialKey(name, id), current => Promise.resolve({
        kind: 'grant', payload: change(current?.kind === 'grant' ? current.payload as ConnectorGrant : undefined),
      }))
    },
    async remove(id) {
      await ctx.get('credentials')?.deleteRecord(credentialKey(name, id))
    },
  }
  const redirectUrl = (): string | undefined => {
    const webServer = ctx.get('webServer')
    return webServer === undefined ? undefined : `${webServer.getOrigin()}${OAUTH_CALLBACK_PATH}`
  }
  const auth = new ConnectorAuth(grants, redirectUrl, () => { void sync() }, config.authRunner)
  ctx.provide('mcpAuth', { provider: id => Object.hasOwn(config.connectors.get(), id) ? auth.connection(id) : undefined })

  /** What should run: the client config of every server and connector that is on and ready, and a note for the rest. */
  const wanted = async (): Promise<Map<string, { config: McpClient.Config; rev?: string } | { note: string }>> => {
    const result = new Map<string, { config: McpClient.Config; rev?: string } | { note: string }>()
    const chosen = choices()
    for (const server of DIRECTORY) {
      const choice = chosen[server.id]
      if (choice?.enabled !== true) continue
      const built = clientConfig(server, choice, await keyEnvironment(server), process.cwd())
      result.set(server.id, 'missing' in built ? { note: `needs ${built.missing.join(', ')}` } : built)
    }
    for (const [id, server] of Object.entries(config.custom.get())) {
      if (server.enabled && !result.has(id)) result.set(id, customConfig(id, server))
    }
    for (const [id, connector] of Object.entries(config.connectors.get())) {
      if (!connector.enabled || result.has(id)) continue
      result.set(id, await auth.signedIn(id)
        ? customConfig(id, { enabled: true, title: connector.title, url: connector.url })
        : { note: 'needs sign-in' })
    }
    const browser = siteBrowser()
    for (const [id, site] of Object.entries(config.sites.get())) {
      if (!site.enabled || result.has(id) || siteUrl(site.url) === undefined) continue
      if (browser === undefined) {
        result.set(id, { note: 'needs Chrome, Edge or Chromium installed' })
        continue
      }
      const endpoint = await siteBrowsers.endpoint(id).catch((error: unknown) => {
        ctx.logger.warn('mcp-directory: could not serve the browser address of website session %s: %s', id, error)
        return undefined
      })
      result.set(id, endpoint === undefined
        ? { note: 'could not open its local browser address' }
        : { config: siteClientConfig(id, site, endpoint, outputOf(id)) })
    }
    for (const [id, app] of Object.entries(config.apps.get())) {
      if (!app.enabled || isBlocked(app.key) || result.has(id)) continue
      const profile = await upgradeServer(id).catch(async (error: unknown) => {
        ctx.logger.warn('mcp-directory: could not update the App Control server of %s: %s', id, error)
        const exists = await stat(join(appDirOf(id), APP_FILES.server)).then(() => true, () => false)
        return exists ? await readProfile(id) : undefined
      })
      if (profile === undefined) {
        result.set(id, { note: 'needs connecting again' })
      } else {
        const rev = `${String(appRevisions.get(id) ?? 0)}:${String(APP_SERVER_VERSION)}:${profile.probedAt}`
        result.set(id, { config: appClientConfig(id, app.title ?? id, appDirOf(id)), rev })
      }
    }
    return result
  }
  const configKey = (built: { config: McpClient.Config; rev?: string }): string =>
    `${JSON.stringify(built.config)}#${built.rev ?? ''}`
  const syncOnce = async (): Promise<void> => {
    const next = await wanted()
    for (const [id, current] of [...running.entries()]) {
      const built = next.get(id)
      if (built === undefined || !('config' in built) || configKey(built) !== current.key) {
        running.delete(id)
        await current.fiber.dispose()
      }
    }
    notes.clear()
    for (const [id, built] of next) {
      if ('note' in built) notes.set(id, built.note)
      else if (!running.has(id)) running.set(id, { fiber: ctx.plugin(McpClient, built.config), key: configKey(built) })
    }
    ctx.emit('mcp-directory/changed')
  }
  // Coalesce concurrent sync requests so back-to-back edits apply in order without double-emitting.
  let syncRunning = false
  let syncPending = false
  let syncing: Promise<void> = Promise.resolve()
  const takePendingSync = (): boolean => {
    if (!syncPending) return false
    syncPending = false
    return true
  }
  const sync = (): Promise<void> => {
    if (syncRunning) {
      syncPending = true
      return syncing
    }
    syncRunning = true
    syncing = (async () => {
      try {
        do {
          syncPending = false
          await syncOnce()
        } while (takePendingSync())
      } catch (error: unknown) {
        ctx.logger.warn('mcp-directory: could not apply the server choices: %s', error)
      } finally {
        syncRunning = false
      }
    })()
    return syncing
  }
  /**
   * Wait until an app's restarted server offers its tools again, so the next request holds them and the tool list
   * changes once instead of twice. Only the actions that restart a server for an agent wait; `syncOnce` does not, so a
   * slow server never delays the others.
   * @param id - the app's id.
   * @param signal - the caller's cancellation, which ends the wait.
   * @returns `ready` once its tools are registered, `pending` when they still are not, `off` when no server should run.
   */
  const restarted = async (id: string, signal: AbortSignal): Promise<'ready' | 'pending' | 'off'> => {
    const fiber = running.get(id)?.fiber
    if (fiber === undefined) return 'off'
    const stop = Promise.withResolvers<undefined>()
    const cancel = (): void => { stop.resolve(undefined) }
    const timer = setTimeout(cancel, config.appRestartWaitMs ?? 15_000)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    try {
      // The client activates after its first tool discovery. A failed start also settles; the missing group shows it.
      await Promise.race([fiber.await().then(() => undefined, () => undefined), stop.promise])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    return ctx.tools.groups.has(`mcp-${id}`) ? 'ready' : 'pending'
  }
  /** What an agent is told about a restarted server whose tools are not there yet. */
  const pendingNote = (id: string): string => 'Its server has not offered its tools yet (it is still starting, or it could not start). '
    + `Call load_tools with the group mcp-${id} in a later step before you use them.`
  ctx.on('loader/volatile-update', () => {
    void sync()
    invalidateSkills()
  })
  void sync()

  /** Changes that start code or write outside the workspace need full access or the person's approval for this call. */
  const approve = async (exec: ToolRunContext, what: string, detail?: string): Promise<void> => {
    const policy = ctx.get('sandboxPolicy')
    if (policy === undefined) return
    const mode = policy.resolve(exec.agent === undefined ? {} : { session: exec.agent.session }).mode
    await approveEscalation({
      requestedMode: 'danger-full-access', effectiveMode: mode, subject: what,
      justification: `${what}. ${detail ?? 'It downloads and runs third-party code outside the workspace sandbox.'}`,
    }, { approver: ctx.get('approval'), agent: exec.agent, callId: exec.callId, toolName: exec.name, signal: exec.signal })
    exec.signal.throwIfAborted()
  }

  const save = async (next: Record<string, ServerChoice>): Promise<void> => {
    const settings = ctx.get('settings')
    if (settings === undefined || entryId === undefined) {
      throw new ToolContextUnavailableError(
        'settings are not available in this profile; add the server under the mcp-directory entry\'s servers in the profile patch',
      )
    }
    await settings.mutate(entryId, [{ op: 'set', path: ['servers'], value: next }])
  }

  const describe = (server: DirectoryServer): string => {
    const choice = choices()[server.id]
    let state = 'off'
    if (choice?.enabled === true) {
      state = notes.has(server.id) ? `on, ${notes.get(server.id) ?? ''}` : 'on'
    }
    const keys = server.requires.length === 0 ? '' : ` Needs ${server.requires.map(key => key.name).join(', ')}.`
    return `${server.id} (${server.title}) [${state}]: ${server.description}${keys}`
  }

  ctx.tools.register(defineTool({
    name: 'mcp_directory',
    description: 'Browse and manage the directory of well-known MCP servers (GitHub, Playwright browser, filesystem, library docs, fetch, Git, memory, '
      + 'Brave Search and more). list shows each server and whether it is on; add turns one on, after which its tools load with the '
      + 'group mcp-<id>; remove turns it off. Add a server only when the person asks for it: it downloads and runs that server\'s code.',
    parameters: {
      action: { type: 'string', required: true, description: 'list, add or remove.' },
      server: { type: 'string', description: 'Directory id or title for add and remove, such as github or "Brave Search".' },
      env: { type: 'object', additionalProperties: true, description: 'For add: values for the keys the server needs, such as {"BRAVE_API_KEY": "..."}; leave out keys set in the environment.' },
      roots: { type: 'array', items: { type: 'string' }, description: 'For add: folders a folder-opening server may use.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      if (args.action === 'list') return DIRECTORY.map(describe).join('\n')
      if (args.action !== 'add' && args.action !== 'remove') throw new ToolArgsError(['action must be list, add or remove'])
      const server = args.server === undefined ? undefined : findServer(args.server)
      if (server === undefined) {
        throw new ToolArgsError([`no directory server is named "${args.server ?? ''}"; call mcp_directory with action list`])
      }
      const current = { ...choices() }
      const previous = current[server.id]
      if (args.action === 'remove') {
        if (previous?.enabled !== true) return `${server.title} is already off.`
        await approve(exec, `turn off the ${server.title} MCP server`)
        await save(Object.fromEntries(Object.entries(current).filter(([id]) => id !== server.id)))
        return `Turned off ${server.title}; its tools are gone.`
      }
      await approve(exec, `turn on the ${server.title} MCP server`)
      // Keys go to the encrypted credential store under their own names, never into the profile file.
      const given = Object.entries(args.env ?? {}).flatMap(([key, value]) => typeof value === 'string' && value.trim() !== '' ? [[key, value.trim()] as const] : [])
      await storeKeys(server, given)
      const roots = args.roots !== undefined && args.roots.length > 0 ? args.roots : previous?.roots
      const choice: ServerChoice = {
        enabled: true,
        ...previous?.env === undefined ? {} : { env: previous.env },
        ...roots === undefined ? {} : { roots },
      }
      const built = clientConfig(server, choice, await keyEnvironment(server), process.cwd())
      if ('missing' in built) {
        return `${server.title} needs ${built.missing.join(', ')}: ${server.requires.map(key => `${key.name}: ${key.description}`).join(' ')} `
          + 'Ask the person to add the key in Settings or the environment, or to give it to you once and call add again with env; '
          + 'a key passed in env is kept in the encrypted credential store.'
      }
      current[server.id] = choice
      await save(current)
      return `Turned on ${server.title}. It starts in the background (the first start downloads it); `
        + `load its tools with the group mcp-${server.id}. Its tools are named mcp__${server.id}__<tool>.`
    },
  }))

  /** Keeps given key values in the credential store under their own names. */
  const storeKeys = async (server: DirectoryServer, given: readonly (readonly [string, string])[]): Promise<void> => {
    if (given.length === 0) return
    const credentials = ctx.get('credentials')
    if (credentials === undefined) {
      throw new ToolContextUnavailableError(
        'no credential store is available to keep the key; ask the person to set it in the environment instead',
      )
    }
    for (const [key, value] of given) {
      if (!server.requires.some(required => required.name === key)) {
        throw new ToolArgsError([`${server.title} does not use a key named ${key}`])
      }
      await credentials.set(credentialRef(key), value)
    }
  }
  const takenBy = (id: string, own: 'custom' | 'connectors' | 'sites' | 'apps'): string | undefined => {
    if (!ID_PATTERN.test(id)) return 'an id is 1 to 32 lowercase letters, digits and hyphens, starting with a letter'
    if (DIRECTORY.some(server => server.id === id)) return `"${id}" is the id of a directory server`
    if (own !== 'custom' && Object.hasOwn(config.custom.get(), id)) return `"${id}" is already used by a server`
    if (own !== 'connectors' && Object.hasOwn(config.connectors.get(), id)) return `"${id}" is already used by a connector`
    if (own !== 'sites' && Object.hasOwn(config.sites.get(), id)) return `"${id}" is already used by a website session`
    if (own !== 'apps' && Object.hasOwn(config.apps.get(), id)) return `"${id}" is already used by a connected app`
    return undefined
  }
  const without = <T>(record: Readonly<Record<string, T>>, id: string): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([key]) => key !== id))
  const patch = async (change: Partial<Record<'servers' | 'custom' | 'connectors' | 'sites' | 'apps' | 'blockedApps', object>>): Promise<void> => {
    const settings = ctx.get('settings')
    if (settings === undefined || entryId === undefined) throw new ToolContextUnavailableError('settings are not available in this profile')
    // Set, not merged: an entry that is missing from the new value is to be gone.
    const ops = Object.entries(change).map(([field, value]): SettingsPathOp => ({ op: 'set', path: [field], value }))
    await settings.mutate(entryId, ops)
  }
  /**
   * One change of a field at a time, each on what is stored by then: the page and agents may change the same field at
   * the same moment, and writing back what was read earlier would undo the other change.
   */
  const patchQueues = new Map<string, Promise<void>>()
  const patchField = <Entry>(
    field: 'servers' | 'custom' | 'connectors' | 'sites' | 'blockedApps',
    mutate: (current: Readonly<Record<string, Entry>>) => Record<string, Entry>,
    read: () => Readonly<Record<string, Entry>>,
  ): Promise<void> => {
    const next = (patchQueues.get(field) ?? Promise.resolve()).then(async () => { await patch({ [field]: mutate(read()) }) })
    patchQueues.set(field, next.catch(() => undefined))
    return next
  }
  const patchServers = (mutate: (current: Readonly<Record<string, ServerChoice>>) => Record<string, ServerChoice>): Promise<void> =>
    patchField('servers', mutate, choices)
  const patchCustom = (mutate: (current: Readonly<Record<string, CustomServer>>) => Record<string, CustomServer>): Promise<void> =>
    patchField('custom', mutate, () => config.custom.get())
  const patchConnectors = (mutate: (current: Readonly<Record<string, ConnectorEntry>>) => Record<string, ConnectorEntry>): Promise<void> =>
    patchField('connectors', mutate, () => config.connectors.get())
  const patchSites = (mutate: (current: Readonly<Record<string, SiteEntry>>) => Record<string, SiteEntry>): Promise<void> =>
    patchField('sites', mutate, () => config.sites.get())
  /** Change one website as it is stored by then; one removed meanwhile stays removed. */
  const patchSite = (id: string, change: (site: SiteEntry) => SiteEntry): Promise<void> => patchSites((current) => {
    const site = current[id]
    if (site === undefined) throw new ToolArgsError([`no website session has the id "${id}"`])
    return { ...current, [id]: change(site) }
  })
  const refuseBlocked = (key: string): void => {
    const app = config.blockedApps.get()[key]
    if (app !== undefined) throw new McpDirectoryError(blockedMessage(app.name), 'MCP_DIRECTORY_CONFLICT')
  }
  /** Serialized read-modify-write on `config.apps` so concurrent connects, toggles and removals never drop edits. */
  let appsPatchQueue: Promise<void> = Promise.resolve()
  const patchApps = (mutate: (current: Readonly<Record<string, AppEntry>>) => Record<string, AppEntry>): Promise<void> => {
    const next = appsPatchQueue.then(async () => {
      const updated = mutate(config.apps.get())
      await patch({ apps: updated })
    })
    appsPatchQueue = next.catch(() => undefined)
    return next
  }

  /** Show the sign-in page of one website session: a window of its running browser, or its browser started there. */
  const openSignIn = async (id: string, site: SiteEntry): Promise<void> => {
    if (siteBrowser() === undefined) {
      throw new McpDirectoryError(
        'no Chrome, Edge or Chromium browser was found on this machine; install one to sign in to websites',
        'MCP_DIRECTORY_UNAVAILABLE',
      )
    }
    if (site.profile?.kind === 'chrome') await mkdir(siteDirOf(id), { recursive: true })
    else await mkdir(profileOf(id), { recursive: true })
    await siteBrowsers.open(id, site.url)
  }
  /** Only the person turns a website on again that they turned off. */
  const refuseOff = (id: string): never => {
    throw new McpDirectoryError(`the website session ${id} is turned off; the person turns it on in Customize`, 'MCP_DIRECTORY_UNAVAILABLE')
  }
  /** Close a session's browser and forget what is known about it. */
  const letGo = async (id: string): Promise<void> => {
    await siteBrowsers.close(id).catch((error: unknown) => {
      ctx.logger.warn('mcp-directory: could not close the browser of website session %s: %s', id, error)
    })
    siteBrowsers.forget(id)
  }
  /** Whether two bindings are the same browser profile; none is the dedicated one. */
  const sameProfile = (one: SiteProfileBinding | undefined, other: SiteProfileBinding | undefined): boolean => {
    const key = (binding: SiteProfileBinding | undefined): string => binding?.kind === 'chrome' ? `chrome:${binding.directory}` : 'dedicated'
    return key(one) === key(other)
  }
  const removedMarkOf = (id: string): string => join(sitesDir, `${id}${REMOVED_MARK}`)
  const deleteSiteFiles = async (id: string): Promise<void> => {
    try {
      await rm(siteDirOf(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      await rm(removedMarkOf(id), { force: true })
    } catch (error) {
      ctx.logger.warn('mcp-directory: could not delete the profile of website session %s yet; it is tried again at the next start: %s', id, error)
    }
  }
  // Sessions removed earlier whose files a browser still held then. Only marked ones: settings may have failed to load.
  void readdir(sitesDir).catch((): string[] => []).then(async (names) => {
    for (const name of names) {
      const id = name.endsWith(REMOVED_MARK) ? name.slice(0, -REMOVED_MARK.length) : ''
      if (ID_PATTERN.test(id) && !Object.hasOwn(config.sites.get(), id)) await deleteSiteFiles(id)
    }
  })
  const siteOf = (id: string): SiteEntry => {
    const site = config.sites.get()[id]
    if (site === undefined) throw new ToolArgsError([`no website session has the id "${id}"`])
    return site
  }

  /**
   * Probe an app and run its server once inside an isolated staging folder so a failure never leaves partial files or
   * overwrites a working profile on refresh.
   * @param id - the id it is connected under.
   * @param app - the installed app.
   * @param map - open the app once to map its main window.
   */
  const buildApp = async (id: string, app: InstalledApp, map: boolean): Promise<AppProfile> => {
    const stage = join(appsDir, `.${id}.staging.${randomBytes(6).toString('hex')}`)
    try {
      const probed = await probeApp(app, { id, run: config.probeRunner })
      await writeAppServer(stage, probed)
      return await verifyApp(probed, { server: join(stage, APP_FILES.server), map })
    } finally {
      await rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
    }
  }
  const findInstalled = async (key: string): Promise<InstalledApp> => {
    const wanted = key.trim().toLowerCase()
    for (const refresh of [false, true]) {
      const apps = await listInstalled(refresh)
      const found = apps.find(app => app.key === wanted) ?? apps.find(app => app.name.toLowerCase() === wanted)
      if (found !== undefined) return found
    }
    throw new ToolArgsError([`no installed app matches "${key}"; list the installed apps and use one's key or exact name`])
  }
  const allocateAppId = (app: InstalledApp, title: string | undefined, current: Readonly<Record<string, AppEntry>>): string => {
    const exeStem = app.executable === undefined
      ? undefined
      : basename(app.executable.replaceAll('\\', '/'), extname(app.executable))
    const pkgStem = app.packageId?.split('!')[0]
    const base = appId(title ?? app.name)
      ?? (exeStem === undefined ? undefined : appId(exeStem))
      ?? (pkgStem === undefined ? undefined : appId(pkgStem))
      ?? `app-${createHash('sha256').update(app.key).digest('hex').slice(0, 8)}`
    const candidates = [
      base,
      `${base.slice(0, 28).replace(/-+$/u, '')}-app`,
      ...Array.from({ length: 98 }, (_, index) => `${base.slice(0, 29).replace(/-+$/u, '')}-${String(index + 2)}`),
    ]
    for (const candidate of candidates) {
      if (!Object.hasOwn(current, candidate) && !reservedIds.has(candidate) && takenBy(candidate, 'apps') === undefined) {
        return candidate
      }
    }
    throw new McpDirectoryError(
      `could not allocate a free id for "${app.name}"; disconnect an unused app or pass a different title`,
      'MCP_DIRECTORY_CONFLICT',
    )
  }
  /** Where the tools and notes of disconnected apps wait, so that disconnecting one by mistake loses nothing. */
  const removedAppsDir = join(home, 'app-control-removed')
  const purgeRemovedApps = async (): Promise<void> => {
    for (const name of await readdir(removedAppsDir).catch((): string[] => [])) {
      const at = Number(/\.(\d+)$/u.exec(name)?.[1])
      if (Number.isSafeInteger(at) && Date.now() - at > REMOVED_APP_DAYS * 86_400_000) {
        await rm(join(removedAppsDir, name), { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }
  /** Give an app that is connected again the operations, guide and playbook it had, while they are still kept. */
  const bringBackApp = async (id: string, key: string): Promise<void> => {
    const names = (await readdir(removedAppsDir).catch((): string[] => [])).toSorted((a, b) => Number(b.split('.').pop()) - Number(a.split('.').pop()))
    for (const name of names) {
      const from = join(removedAppsDir, name)
      const kept = await readFile(join(from, APP_FILES.profile), 'utf8').then(text => (JSON.parse(text) as AppProfile).app.key).catch(() => undefined)
      if (kept !== key) continue
      await rename(from, appDirOf(id)).catch((error: unknown) => {
        ctx.logger.warn('mcp-directory: could not bring back what was kept of %s: %s', id, error)
      })
      return
    }
  }
  const connectApp = async (
    choice: AppChoice, preserveEnabled = false, addedBy?: 'agent',
  ): Promise<{ id: string; profile: AppProfile }> => {
    let app: InstalledApp
    let path: string | undefined
    if (choice.path === undefined || choice.path.trim() === '') app = await findInstalled(choice.key)
    else {
      const given = await appAtPath(choice.path, choice.title)
      // A program the list has after all keeps the identity it has there, with its version and publisher.
      const listed = (await listInstalled().catch((): InstalledApp[] => [])).find(candidate => candidate.key === given.key
        || candidate.executable?.toLowerCase() === given.key)
      app = listed ?? given
      path = listed === undefined ? given.source : undefined
    }
    refuseBlocked(app.key)
    const twin = Object.values(config.blockedApps.get())
      .find(blocked => blocked.webApp !== true && sameProgram({ ...blocked, kind: app.kind, launch: [] }, app))
    if (twin !== undefined) throw new McpDirectoryError(blockedMessage(twin.name), 'MCP_DIRECTORY_CONFLICT')
    const map = choice.map === true
    // Deduplicate concurrent connects of the same app key; if a new caller needs mapping while an unmapped probe runs,
    // wait for the first pass and then run the mapped probe instead of returning an unmapped profile.
    const sameKey = [...connecting.values()].find(entry => entry.key === app.key)
    if (sameKey !== undefined) {
      if (!map || sameKey.map) return sameKey.promise
      await sameKey.promise.catch(() => undefined)
    }
    const current = config.apps.get()
    const existing = Object.entries(current).find(([, entry]) => entry.key === app.key)?.[0]
    const id = existing ?? allocateAppId(app, choice.title, current)
    const existingPending = connecting.get(id)
    if (existingPending !== undefined && existingPending.key === app.key) {
      if (!map || existingPending.map) return existingPending.promise
      await existingPending.promise.catch(() => undefined)
    }
    const isNew = existing === undefined
    const startGen = removedGen.get(id) ?? 0
    if (isNew) {
      reservedIds.add(id)
      await bringBackApp(id, app.key)
    }
    const work = (async (): Promise<{ id: string; profile: AppProfile }> => {
      const built = await buildApp(id, app, map)
      if ((removedGen.get(id) ?? 0) !== startGen) {
        throw new McpDirectoryError(`app "${id}" was disconnected while being checked`, 'MCP_DIRECTORY_CONFLICT')
      }
      built.serverVersion = APP_SERVER_VERSION
      // A builder that found the app is controlled differently than the probe judged keeps its finding.
      const saved = await readRecipes(id)
      if (saved?.mode !== undefined) built.mode = saved.mode
      // A probe that did not open the app keeps the window map an earlier one made.
      if (built.gui === undefined) {
        const previous = await readProfile(id)
        if (previous?.gui !== undefined) built.gui = previous.gui
      }
      await writeAppServer(appDirOf(id), built)
      updatedTo.delete(id)
      upgraded.add(id)
      appRevisions.set(id, (appRevisions.get(id) ?? 0) + 1)
      try {
        await patchApps((latest) => {
          if ((removedGen.get(id) ?? 0) !== startGen) {
            throw new McpDirectoryError(`app "${id}" was disconnected while being checked`, 'MCP_DIRECTORY_CONFLICT')
          }
          const prev = latest[id]
          const title = choice.title?.trim() || prev?.title
          const enabled = preserveEnabled || prev !== undefined ? (prev?.enabled ?? true) : true
          const kept = path ?? prev?.path
          const by = prev === undefined ? addedBy : prev.addedBy
          const entry: AppEntry = {
            enabled, ...title === undefined ? {} : { title }, key: app.key,
            ...kept === undefined ? {} : { path: kept }, ...by === undefined ? {} : { addedBy: by },
          }
          return { ...latest, [id]: entry }
        })
      } catch (error) {
        if (isNew) {
          upgraded.delete(id)
          appRevisions.delete(id)
          await rm(appDirOf(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
        }
        throw error
      }
      return { id, profile: built }
    })()
    connecting.set(id, { key: app.key, map, promise: work })
    try {
      const result = await work
      invalidateSkills()
      await sync()
      return result
    } finally {
      if (connecting.get(id)?.promise === work) connecting.delete(id)
      if (isNew) reservedIds.delete(id)
    }
  }

  const control: McpDirectoryControl = {
    async servers() {
      const chosen = choices()
      const directoryRows = await Promise.all(DIRECTORY.map(async (server): Promise<ServerStatus> => {
        const environment = await keyEnvironment(server)
        const choice = chosen[server.id]
        return {
          id: server.id, title: server.title, description: server.description, homepage: server.homepage, custom: false,
          enabled: choice?.enabled === true, note: notes.get(server.id) ?? '',
          requires: server.requires.map(key => ({
            name: key.name, description: key.description, set: (choice?.env?.[key.name] ?? environment[key.name] ?? '').trim() !== '',
          })),
          opensFolders: server.roots !== undefined, roots: [...choice?.roots ?? []],
          command: server.launch.transport === 'stdio' ? [server.launch.command, ...server.launch.args].join(' ') : '',
          url: server.launch.transport === 'stdio' ? '' : server.launch.url,
        }
      }))
      const customRows: ServerStatus[] = Object.entries(config.custom.get()).map(([id, server]) => ({
        id, title: server.title ?? id, description: '', homepage: '', custom: true, enabled: server.enabled, note: notes.get(id) ?? '',
        requires: [], opensFolders: false, roots: [],
        command: server.url === undefined || server.url === '' ? [server.command ?? '', ...server.args ?? []].join(' ').trim() : '',
        url: server.url ?? '',
      }))
      return [...directoryRows, ...customRows]
    },
    async setServer(id, change) {
      const server = DIRECTORY.find(candidate => candidate.id === id)
      if (server === undefined) {
        const own = config.custom.get()[id]
        if (own === undefined) throw new McpDirectoryError(`no server has the id "${id}"`, 'MCP_DIRECTORY_NOT_FOUND')
        await patchCustom((current) => {
          const latest = current[id] ?? own
          return { ...current, [id]: { ...latest, enabled: change.enabled } }
        })
        return
      }
      if (!change.enabled) {
        if (choices()[server.id] === undefined) return
        await patchServers(current => ({ ...current, [server.id]: { ...current[server.id], enabled: false } }))
        return
      }
      await storeKeys(server, Object.entries(change.keys ?? {}).flatMap(([key, value]) => value.trim() === '' ? [] : [[key, value.trim()] as const]))
      await patchServers((current) => {
        const previous = current[server.id]
        const roots = change.roots ?? previous?.roots
        return {
          ...current,
          [server.id]: {
            enabled: true, ...previous?.env === undefined ? {} : { env: previous.env }, ...roots === undefined ? {} : { roots },
          },
        }
      })
    },
    async saveCustom(id, server) {
      const taken = takenBy(id, 'custom')
      if (taken !== undefined) throw new McpDirectoryError(taken, 'MCP_DIRECTORY_CONFLICT')
      const built = customConfig(id, server)
      if ('note' in built) throw new McpDirectoryError(`the server ${built.note}`, 'MCP_DIRECTORY_INVALID_ARGUMENT')
      await patchCustom(current => ({ ...current, [id]: server }))
    },
    async removeCustom(id) {
      await patchCustom(current => without(current, id))
    },
    async connectors() {
      const added = config.connectors.get()
      const catalogRows = await Promise.all(CONNECTORS.map(async (connector): Promise<ConnectorStatus> => {
        const own = added[connector.id]
        return {
          id: connector.id, title: connector.title, description: connector.description, homepage: connector.homepage,
          url: own?.url ?? connector.url, custom: false, added: own !== undefined,
          signedIn: own !== undefined && await auth.signedIn(connector.id),
        }
      }))
      const customRows = await Promise.all(Object.entries(added)
        .filter(([id]) => !CONNECTORS.some(connector => connector.id === id))
        .map(async ([id, own]): Promise<ConnectorStatus> => ({
          id, title: own.title ?? id, description: '', homepage: '', url: own.url, custom: true, added: true,
          signedIn: await auth.signedIn(id),
        })))
      return [...catalogRows, ...customRows]
    },
    async connect(choice) {
      const listed = CONNECTORS.find(connector => connector.id === choice.id)
      const current = config.connectors.get()
      const stored = Object.hasOwn(current, choice.id) ? current[choice.id] : undefined
      const taken = takenBy(choice.id, 'connectors')
      if (taken !== undefined) throw new McpDirectoryError(taken, 'MCP_DIRECTORY_CONFLICT')
      // Re-signing in to a custom connector sends only its id: fall back to the stored row's address and title.
      const url = choice.url ?? listed?.url ?? stored?.url ?? ''
      if (!URL.canParse(url) || !/^https?:$/u.test(new URL(url).protocol)) {
        throw new McpDirectoryError('a connector needs an http or https address', 'MCP_DIRECTORY_INVALID_ARGUMENT')
      }
      const title = choice.title ?? listed?.title ?? stored?.title
      const client = choice.clientId === undefined ? undefined : { clientId: choice.clientId, clientSecret: choice.clientSecret }
      const entry = { enabled: true, ...title === undefined ? {} : { title }, url }
      // Persist the connector row first so a failed authorization never leaves an OAuth grant with no connector.
      await patchConnectors(latest => ({ ...latest, [choice.id]: entry }))
      let result: { authorizeUrl?: string }
      try {
        result = await auth.begin(choice.id, url, client)
      } catch (error) {
        const undo = patchConnectors(latest => stored === undefined ? without(latest, choice.id) : { ...latest, [choice.id]: stored })
        await undo.catch((rollbackError: unknown) => {
          ctx.logger.warn('mcp-directory: could not undo connector %s after its sign-in failed: %s', choice.id, rollbackError)
        })
        if (stored === undefined) {
          // A brand-new connector that failed before its first sign-in leaves no registered client or attempt behind.
          await auth.forget(choice.id).catch((forgetError: unknown) => {
            ctx.logger.warn('mcp-directory: could not clear the failed sign-in of connector %s: %s', choice.id, forgetError)
          })
        }
        throw error
      }
      return result
    },
    async disconnect(id) {
      await auth.forget(id)
      await patchConnectors(current => without(current, id))
    },
    async sites() {
      const browser = siteBrowser()
      return Promise.all(Object.entries(config.sites.get()).map(async ([id, site]): Promise<SiteStatus> => {
        const url = siteUrl(site.url)
        let note: string
        if (url === undefined) note = 'the address is not an http or https link'
        else if (browser === undefined) note = 'needs Chrome, Edge or Chromium installed'
        else note = siteBrowsers.problem(id) ?? notes.get(id) ?? ''
        return {
          id, title: site.title ?? url?.host ?? id, url: site.url, host: url?.host ?? '', enabled: site.enabled,
          note,
          playbook: (await readPlaybook(id)).trim() !== '',
          ...site.profile === undefined ? {} : { profile: site.profile },
          ...site.signIn === undefined ? {} : { signIn: site.signIn },
        }
      }))
    },
    async addSite(choice) {
      const url = siteUrl(choice.url)
      if (url === undefined) {
        throw new ToolArgsError(['enter the website\'s address, such as reddit.com or https://www.reddit.com/login'])
      }
      const base = siteId(url)
      const title = choice.title?.trim()
      const another = choice.newAccount === true
      if (another && (title === undefined || title === '')) throw new ToolArgsError(['a second account needs a name, such as Work'])
      const current = config.sites.get()
      const host = siteHostKey(url)
      // A stored session for the same host keeps its id, including ids saved before the host fingerprint existed.
      const existing = another ? undefined : Object.entries(current).find(([, site]) => {
        const stored = siteUrl(site.url)
        return stored !== undefined && siteHostKey(stored) === host
      })
      let id = existing?.[0] ?? base
      if (existing === undefined) {
        // Distinct hosts derive distinct ids; a suffix keeps a rare unrelated namespace collision apart.
        for (let suffix = 2; Object.hasOwn(current, id) || takenBy(id, 'sites') !== undefined; suffix += 1) {
          if (suffix > 999) throw new McpDirectoryError(`could not allocate a free id for "${url.hostname}"`, 'MCP_DIRECTORY_CONFLICT')
          const tail = `-${String(suffix)}`
          id = `${base.slice(0, 32 - tail.length).replace(/-+$/u, '')}${tail}`
        }
      }
      const keptTitle = existing?.[1].title
      const finalTitle = title === undefined || title === '' ? keptTitle : title
      const chosenProfile = choice.profile === undefined ? undefined : await resolveProfileBinding(choice.profile)
      const keptProfile = chosenProfile ?? existing?.[1].profile
      if (existing !== undefined && chosenProfile !== undefined && !sameProfile(existing[1].profile, chosenProfile)) await letGo(id)
      const keptSignIn = existing !== undefined && sameProfile(existing[1].profile, keptProfile) ? existing[1].signIn : undefined
      const entry: SiteEntry = {
        enabled: true,
        ...finalTitle === undefined || finalTitle === '' ? {} : { title: finalTitle },
        url: url.href,
        ...keptProfile === undefined ? {} : { profile: keptProfile },
        ...keptSignIn === undefined ? {} : { signIn: keptSignIn },
      }
      if (siteBrowser() === undefined) throw new Error('no Chrome, Edge or Chromium browser was found on this machine; install one to sign in to websites')
      // Removed earlier and not deleted yet: the new session must not begin with the old sign-in.
      if (existing === undefined && existsSync(removedMarkOf(id))) await deleteSiteFiles(id)
      // Persist the binding before opening the sign-in window: the browser launch reads the stored profile binding,
      // and settings updates are asynchronous.
      await patchSites(latest => ({ ...latest, [id]: entry }))
      try {
        await openSignIn(id, entry)
      } catch (error) {
        const undo = patchSites(latest => existing === undefined ? without(latest, id) : { ...latest, [id]: existing[1] })
        await undo.catch((rollbackError: unknown) => {
          ctx.logger.warn('mcp-directory: could not undo website session %s after its sign-in window failed: %s', id, rollbackError)
        })
        throw error
      }
      return { id }
    },
    async openSite(id) {
      await openSignIn(id, siteOf(id))
    },
    async siteEndpoint(id) {
      const site = siteOf(id)
      if (!site.enabled) throw new Error(`website session "${id}" is turned off`)
      if (siteUrl(site.url) === undefined) throw new Error(`website session "${id}" has no valid http or https address`)
      if (siteBrowser() === undefined) throw new Error('no Chrome, Edge or Chromium browser was found on this machine; install one to use signed-in websites')
      return siteBrowsers.endpoint(id)
    },
    async chromeProfiles(refresh) {
      void refresh
      return listChromeProfiles()
    },
    async setSiteProfile(id, profile) {
      const site = siteOf(id)
      const binding = await resolveProfileBinding(profile)
      const changed = !sameProfile(site.profile, binding)
      // Before the new binding is stored: afterwards, lookups for this id no longer reach the old browser.
      if (changed) await letGo(id)
      await patchSite(id, ({ signIn, ...rest }) => ({
        ...rest, profile: binding, ...changed || signIn === undefined ? {} : { signIn },
      }))
    },
    async setSite(id, change) {
      const title = change.title?.trim()
      let signIn: SiteEntry['signIn']
      if (change.signedIn !== undefined) signIn = { state: change.signedIn ? 'signed-in' : 'needed', at: Date.now() }
      await patchSite(id, site => ({
        ...site,
        ...change.enabled === undefined ? {} : { enabled: change.enabled },
        ...title === undefined || title === '' ? {} : { title: title.slice(0, 80) },
        ...signIn === undefined ? {} : { signIn },
      }))
      if (change.enabled === false) await letGo(id)
      invalidateSkills()
      ctx.emit('mcp-directory/changed')
    },
    async removeSite(id) {
      siteOf(id)
      // Its browser holds the profile open; close it so the folder can go.
      await letGo(id)
      await patchSites(current => without(current, id))
      // Beside the folder, so that the mark outlives a failed deletion and the saved sign-in goes at the next start.
      await mkdir(sitesDir, { recursive: true }).then(() => writeFile(removedMarkOf(id), '')).catch((error: unknown) => {
        ctx.logger.warn('mcp-directory: could not mark website session %s as removed: %s', id, error)
      })
      await deleteSiteFiles(id)
      invalidateSkills()
    },
    async installedApps(refresh) {
      const connected = new Map(Object.entries(config.apps.get()).map(([id, entry]) => [entry.key, id]))
      const listed = await listInstalled(refresh === true)
      // A fresh list is the moment to notice a connected app that was updated since it was probed.
      if (refresh === true) {
        void checkApps(listed).catch((error: unknown) => {
          ctx.logger.warn('mcp-directory: the connected-app check failed: %s', error)
        })
      }
      return listed.map((app): InstalledAppRow => ({
        key: app.key, name: app.name, kind: app.kind, version: app.version ?? '', publisher: app.publisher ?? '',
        executable: app.executable ?? app.launch.join(' '), description: app.description ?? '', searchTerms: app.searchTerms ?? [],
        connected: connected.get(app.key) ?? '', blocked: isBlocked(app.key),
      }))
    },
    async apps() {
      return Promise.all(Object.entries(config.apps.get()).map(async ([id, entry]): Promise<AppStatus> => {
        const [profile, playbook, recipes, guide, issues] = await Promise.all([
          readProfile(id), readAppPlaybook(id), readRecipes(id), readGuide(id), readIssues(id),
        ])
        const status = appStatus(id, entry, profile, appDirOf(id), playbook.trim() !== '', {
          recipes, guide: guide.trim() !== '', issues, build: builds.get(id)?.status, updatedTo: updatedTo.get(id),
          missing: missingApps.has(id), blocked: isBlocked(entry.key),
        })
        if (status.note === '' && entry.enabled && notes.has(id)) status.note = notes.get(id) ?? ''
        if (connecting.has(id)) status.checking = true
        return status
      }))
    },
    async improveApp(id) {
      const status = await startBuilder(id)
      return { sessionId: status.sessionId }
    },
    async connectApp(choice) {
      const { id } = await connectApp(choice)
      // The generic tools work at once; an agent session then builds and tests the app's own operations and guide.
      if (choice.build !== false) {
        await startBuilder(id).catch((error: unknown) => {
          ctx.logger.warn('mcp-directory: could not start the builder of %s: %s', id, error)
        })
      }
      return { id }
    },
    async refreshApp(id, map) {
      const entry = appOf(id)
      const name = entry.title ?? (await readProfile(id))?.name ?? id
      if (entry.path !== undefined) {
        await connectApp({ key: entry.key, path: entry.path, map: map === true, title: entry.title }, true)
        return
      }
      if (!(await listInstalled()).some(app => app.key === entry.key) && !(await listInstalled(true)).some(app => app.key === entry.key)) {
        throw new McpDirectoryError(
          `${name} is no longer installed, or it moved. Disconnect it, then connect it again from the list.`, 'MCP_DIRECTORY_NOT_FOUND',
        )
      }
      await connectApp({ key: entry.key, map: map === true, title: entry.title }, true)
    },
    async setApp(id, enabled) {
      await patchApps((current) => {
        const entry = current[id]
        if (entry === undefined) throw new ToolArgsError([`no connected app has the id "${id}"`])
        return { ...current, [id]: { ...entry, enabled } }
      })
      invalidateSkills()
      await sync()
    },
    async removeApp(id) {
      appOf(id)
      removedGen.set(id, (removedGen.get(id) ?? 0) + 1)
      await patchApps(current => without(current, id))
      upgraded.delete(id)
      appRevisions.delete(id)
      updatedTo.delete(id)
      finishBuild(id, false, 'the app was disconnected')
      builds.delete(id)
      // Wait for the running MCP server to stop before deleting its folder (required on Windows to avoid EBUSY).
      await sync()
      await mkdir(removedAppsDir, { recursive: true })
        .then(() => rename(appDirOf(id), join(removedAppsDir, `${id}.${String(Date.now())}`)))
        .catch(async (error: unknown) => {
          // A program still holds a file of it; without the folder gone, the id could not be used again.
          ctx.logger.warn('mcp-directory: could not keep the folder of disconnected app %s, so it is deleted: %s', id, error)
          await rm(appDirOf(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((reason: unknown) => {
            ctx.logger.warn('mcp-directory: could not delete the folder of connected app %s: %s', id, reason)
          })
        })
      await purgeRemovedApps()
      invalidateSkills()
    },
    async setAppBlocked(key, blocked) {
      const entryOf = (app: InstalledApp): BlockedAppEntry => ({
        name: app.name,
        ...app.executable === undefined ? {} : { executable: app.executable },
        ...app.packageId === undefined ? {} : { packageId: app.packageId },
        programs: programNames(app, app.windowClass),
        ...webAppOf(app) === undefined ? {} : { webApp: true },
      })
      const listed = await listInstalled().catch((): InstalledApp[] => [])
      const id = Object.entries(config.apps.get()).find(([, entry]) => entry.key === key)?.[0]
      // Its profile still names the program of an app that is gone from the list.
      const app = listed.find(candidate => candidate.key === key) ?? (id === undefined ? undefined : (await readProfile(id))?.app)
      if (blocked && app === undefined) {
        throw new McpDirectoryError('This app is no longer in the list; read the list again.', 'MCP_DIRECTORY_NOT_FOUND')
      }
      // Another shortcut to the same program is the same app.
      const same = app === undefined ? [] : [app, ...listed.filter(other => other.key !== key && sameProgram(app, other))]
      const keys = new Set([key, ...same.map(one => one.key)])
      const added = blocked ? Object.fromEntries(same.map(one => [one.key, entryOf(one)])) : {}
      await patchField<BlockedAppEntry>('blockedApps', current => ({
        ...Object.fromEntries(Object.entries(current).filter(([known]) => !keys.has(known))), ...added,
      }), () => config.blockedApps.get())
      invalidateSkills()
      await sync()
      ctx.emit('mcp-directory/changed')
    },
    blockedApps: () => Object.values(config.blockedApps.get()),
    async skills() {
      const builtin = BUILTIN_SKILLS.map(skill => ({ id: skill.name, title: skill.title, description: skill.description, license: 'MIT', state: 'builtin' as const }))
      const listed = await Promise.all(SKILLS.map(async skill => ({
        id: skill.id, title: skill.title, description: skill.description, license: skill.license, state: await skillState(skill, skillsDir),
      })))
      return [...builtin, ...listed]
    },
    async installSkill(id) {
      const skill = findSkill(id)
      if (skill === undefined) throw new McpDirectoryError(`no directory skill is named "${id}"`, 'MCP_DIRECTORY_NOT_FOUND')
      await installSkill(skill, skillsDir)
      ctx.emit('mcp-directory/changed')
    },
    async removeSkill(id) {
      const skill = findSkill(id)
      if (skill === undefined) throw new McpDirectoryError(`no directory skill is named "${id}"`, 'MCP_DIRECTORY_NOT_FOUND')
      if (!await removeSkill(skill, skillsDir)) {
        throw new McpDirectoryError(
          `the ${skill.title} skill was not installed by the directory, so it was left in place`,
          'MCP_DIRECTORY_NOT_FOUND',
        )
      }
      ctx.emit('mcp-directory/changed')
    },
  }
  ctx.provide('mcpDirectory', control)

  /** The browser lands here after the person approves a connector; the page it shows carries nothing from the request. */
  const callback = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const page = (status: number, text: string): void => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(`<!doctype html><meta charset="utf-8"><title>Hack Dev Code</title><p style="font:16px system-ui;margin:3rem">${text}</p>`)
    }
    const query = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
    const state = query.get('state')
    const code = query.get('code')
    if (req.method !== 'GET' || state === null || code === null) {
      page(400, 'This sign-in link is not valid.')
      return
    }
    try {
      await auth.finish(state, code)
      page(200, 'Connected. You can close this tab and return to Hack Dev Code.')
    } catch (error) {
      ctx.logger.warn('mcp-directory: connector sign-in failed: %s', error)
      page(400, 'The sign-in did not finish. Return to Hack Dev Code and try again.')
    }
  }
  ctx.inject(['webServer'], (scope) => {
    scope.effect(
      // The provider redirects the person's browser here from another site, which carries no Hack Dev Code session
      // (its cookie is SameSite=Strict), so the route is anonymous. The one-time random state of a sign-in this Host
      // started, checked by auth.finish together with the PKCE verifier, is what admits a request.
      () => scope.webServer.register({ kind: 'exact', path: OAUTH_CALLBACK_PATH, auth: 'anonymous', handler: callback }),
      'mcp-directory: connector sign-in callback',
    )
  })
  ctx.tools.register(defineTool({
    name: 'site_connector',
    description: 'Use websites as the person, with their own account: they sign in once in a browser window that keeps its own profile, and you '
      + 'then drive that signed-in browser (any website works: no API key or app registration). list shows the sessions; add opens the sign-in '
      + 'window for a website on the person\'s screen and creates its session, whose tools load with the group mcp-<id> and whose instructions '
      + 'are the skill site-<id>; open shows the sign-in window again (to sign in afresh); check starts the session\'s browser and says what is '
      + 'wrong when its tools cannot reach it; status records whether the person is signed in, so they see it; learn records how to do something '
      + 'on that website in its playbook for later sessions; remove deletes the session and its profile, only when the person asks for it. '
      + 'Never type the person\'s password yourself.',
    parameters: {
      action: { type: 'string', required: true, description: 'list, add, open, check, status, learn or remove.' },
      url: { type: 'string', description: 'For add: the website, such as reddit.com or https://www.reddit.com/login.' },
      title: { type: 'string', description: 'For add: an optional name for the session, required with another_account.' },
      another_account: { type: 'boolean', description: 'For add: true to sign in to a second account of a website that has a session already.' },
      id: { type: 'string', description: 'For open, check, status, learn and remove: the session id from list.' },
      signed_in: { type: 'boolean', description: 'For status: true once you saw the account, false when you met the sign-in page instead.' },
      notes: { type: 'string', description: 'For learn: Markdown notes on how to do a task on this website (the page, the controls, what to wait for, pitfalls).' },
      replace: { type: 'boolean', description: 'For learn: replace the whole playbook with notes instead of adding to it.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      if (args.action === 'list') {
        const rows = await control.sites()
        return rows.length === 0
          ? 'No website sessions yet. Add one with action add and the website\'s address; the person then signs in in the window that opens.'
          : rows.map(row => `${row.id} (${row.title}, ${row.host}) [${siteState(row)}]: tools in group mcp-${row.id}, instructions in skill site-${row.id}${row.playbook ? ', playbook recorded' : ''}`).join('\n')
      }
      if (args.action === 'add') {
        if (args.url === undefined || args.url.trim() === '') throw new ToolArgsError(['add needs url, the website to sign in to'])
        const asked = siteUrl(args.url)
        const off = Object.entries(config.sites.get()).find(([, site]) => {
          const stored = siteUrl(site.url)
          return args.another_account !== true && asked !== undefined && !site.enabled
            && stored !== undefined && siteHostKey(stored) === siteHostKey(asked)
        })
        if (off !== undefined) refuseOff(off[0])
        await approve(exec, `open a sign-in window for ${args.url.trim()} and keep its browser session`)
        const { id } = await control.addSite({ url: args.url, title: args.title, newAccount: args.another_account })
        return `A browser window opened at ${siteOf(id).url} on the person's screen. Ask them to sign in there and to tell you when they are done; do not continue until they say so. They can leave the window open: you work in the same browser. Then load the tools with the group mcp-${id} and read the skill site-${id}. After you have worked out how the website's main tasks are done, record them with action learn so later sessions can repeat them.`
      }
      if (args.action !== 'open' && args.action !== 'check' && args.action !== 'status' && args.action !== 'learn'
        && args.action !== 'remove') {
        throw new ToolArgsError(['action must be list, add, open, check, status, learn or remove'])
      }
      const id = (args.id ?? '').trim()
      const site = siteOf(id)
      if (args.action === 'open') {
        if (!site.enabled) refuseOff(id)
        await control.openSite(id)
        return `The sign-in window for ${site.url} opened on the person's screen. Ask them to finish signing in there and to tell you when they are done; they can leave it open.`
      }
      if (args.action === 'check') {
        if (!site.enabled) refuseOff(id)
        const running = await siteBrowsers.ensure(id, site.url)
        const state = notes.get(id) ?? ''
        return `The browser of ${id} is running (${running.product === '' ? 'Chromium' : running.product}, DevTools on 127.0.0.1:${String(running.port)}).`
          + (state === '' ? ` Its tools are in group mcp-${id}.` : ` Its tool server reports: ${state}.`)
      }
      if (args.action === 'status') {
        if (args.signed_in === undefined) throw new ToolArgsError(['status needs signed_in'])
        await control.setSite(id, { signedIn: args.signed_in })
        return args.signed_in
          ? `Recorded that the person is signed in to ${id}.`
          : `Recorded that ${id} needs a new sign-in. Open its window with action open and ask the person to sign in there.`
      }
      if (args.action === 'remove') {
        await approve(exec, `remove the website session ${id} and its sign-in`)
        await control.removeSite(id)
        return `Removed the website session ${id}; its sign-in and playbook are gone.`
      }
      const text = (args.notes ?? '').trim()
      if (text === '') throw new ToolArgsError(['learn needs notes'])
      const before = args.replace === true ? '' : (await readPlaybook(id)).trim()
      const next = before === '' ? text : `${before}\n\n${text}`
      if (next.length > MAX_PLAYBOOK_CHARS) {
        throw new ToolArgsError([
          `the playbook would be ${String(next.length)} characters; the limit is ${String(MAX_PLAYBOOK_CHARS)}. `
          + 'Call learn with replace and a condensed playbook.',
        ])
      }
      await mkdir(join(sitesDir, id), { recursive: true })
      if (args.replace === true || before === '') await writeFile(playbookOf(id), `${text}\n`)
      else await appendFile(playbookOf(id), `\n${text}\n`)
      invalidateSkills()
      ctx.emit('mcp-directory/changed')
      return `Recorded in the playbook of ${id}; the skill site-${id} now includes it.`
    },
  }))

  /**
   * Keep connected apps current. An app whose installed version changed since it was probed is probed again and, when
   * its builder saved operations before and `appAutoUpdate` is on, a builder re-checks them against the new version.
   * An app last checked by an older App Control server is probed and checked once more, so checks the new server
   * passes stop showing as failed.
   */
  const checkApps = async (listed?: InstalledApp[]): Promise<void> => {
    await purgeRemovedApps()
    const connected = Object.entries(config.apps.get()).filter(([, entry]) => entry.enabled && !isBlocked(entry.key))
    if (connected.length === 0) return
    let current: InstalledApp[] = listed ?? []
    if (listed === undefined) {
      try {
        current = await listInstalled(true)
      } catch (error) {
        ctx.logger.warn('mcp-directory: could not list the installed apps to look for updates: %s', error)
      }
    }
    for (const [id, entry] of connected) {
      if (connecting.has(id) || builds.get(id)?.status.state === 'building') continue
      const profile = await readProfile(id)
      if (profile === undefined) continue
      // Gone or moved: its card says so, and there is nothing to probe.
      if (missingApps.has(id)) continue
      const now = current.find(app => app.key === entry.key)?.version
      const changed = now !== undefined && profile.app.version !== undefined && now !== profile.app.version
      if (!changed && profile.serverVersion === APP_SERVER_VERSION) continue
      if (changed) {
        updatedTo.set(id, now)
        ctx.emit('mcp-directory/changed')
      }
      try {
        await connectApp({ key: entry.key, map: false, title: entry.title }, true)
      } catch (error) {
        ctx.logger.warn('mcp-directory: could not probe %s again: %s', id, error)
        continue
      }
      if (changed && config.appAutoUpdate !== false && await readRecipes(id) !== undefined) {
        await startBuilder(id, 'update').catch((error: unknown) => {
          ctx.logger.warn('mcp-directory: could not start the update check of %s: %s', id, error)
        })
      }
    }
  }
  const checkDelay = config.appCheckDelayMs ?? 60_000
  if (checkDelay > 0) {
    ctx.effect(() => {
      let running = false
      const run = (): void => {
        if (running) return
        running = true
        void checkApps().catch((error: unknown) => {
          ctx.logger.warn('mcp-directory: the connected-app check failed: %s', error)
        }).finally(() => { running = false })
      }
      const first = setTimeout(run, checkDelay)
      const every = setInterval(run, config.appCheckIntervalMs ?? 6 * 3_600_000)
      first.unref()
      every.unref()
      return () => {
        clearTimeout(first)
        clearInterval(every)
      }
    }, 'mcp-directory: connected-app version check')
  }

  ctx.tools.register(defineTool({
    name: 'app_control',
    description: 'Take full control of an app installed on this machine (App Control). installed lists the apps (filter with query); connect '
      + 'probes one (its command line, automation interfaces, file types and windows), generates an MCP server for it, checks it, and starts an '
      + 'agent that builds and tests the app\'s own operations and guide; it waits until they are ready unless wait is false. Its tools load '
      + 'with the group mcp-<id> and its instructions are the skill app-<id>. When your task needs an installed app that is not connected, '
      + 'connect it yourself and carry on with its tools. list shows the connected apps; refresh probes one again; build starts an agent that '
      + 'builds, fixes or re-checks an app\'s tools (it reads the problems agents reported); issues shows those problems; save stores the tested '
      + 'operations and guide an App Control builder made (normally called by that builder); remove disconnects an app, only when the person asks for it.',
    parameters: {
      action: { type: 'string', required: true, description: 'installed, connect, list, refresh, build, issues, save or remove.' },
      query: { type: 'string', description: 'For installed: part of the app\'s name, publisher or program.' },
      app: { type: 'string', description: 'For connect: the key or exact name from installed. For the other actions: the id from list.' },
      map: { type: 'boolean', description: 'For connect and refresh: open the app once to map its main window, then close it. Default false.' },
      wait: {
        type: 'boolean',
        description: 'For connect and build: wait (up to 40 minutes) until the agent has built and tested the app\'s operations and guide. '
          + 'Default true for connect; its generic tools already work meanwhile.',
      },
      recipes: {
        type: 'array', items: { type: 'json' },
        description: 'For save: the tested operations, each { name, description, params: [{ name, description, type, required?, flag? }], '
          + 'and either cli: { args, cli?, stdin?, timeout_ms? } or steps: [{ tool, args }] }.',
      },
      guide: { type: 'string', description: 'For save: the markdown guide for agents that use the app.' },
      summary: { type: 'string', description: 'For save: one paragraph on what the operations cover and anything that could not be made to work.' },
      mode: { type: 'string', enum: ['cli', 'hybrid', 'gui'], description: 'For save: how the app is controlled, when the probe judged it wrongly.' },
      resolve: { type: 'boolean', description: 'For save: the recorded problems are fixed; clear them.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      if (args.action === 'installed') {
        const needle = (args.query ?? '').trim().toLowerCase()
        const rows = (await control.installedApps()).filter(row => needle === '' || `${row.name} ${row.publisher} ${row.executable} ${row.description} ${row.searchTerms.join(' ')}`.toLowerCase().includes(needle))
        if (rows.length === 0) return needle === '' ? 'No installed apps were found on this machine.' : `No installed app matches "${args.query ?? ''}".`
        return rows.slice(0, 200).map(row => `${row.name}${row.version === '' ? '' : ` ${row.version}`}${row.publisher === '' ? '' : ` (${row.publisher})`} [key: ${row.key}]${row.connected === '' ? '' : ` connected as ${row.connected}`}${row.blocked ? ' (the person does not let agents use it)' : ''}`).join('\n')
          + (rows.length > 200 ? `\n… ${String(rows.length - 200)} more; narrow with query` : '')
      }
      if (args.action === 'list') {
        const rows = await control.apps()
        if (rows.length === 0) return 'No apps are connected yet. List the installed ones with action installed, then connect one.'
        return rows.map((row) => {
          const failed = row.checks.filter(check => !check.ok).map(check => check.name)
          let state: string
          if (row.checking === true) state = 'checking'
          else if (row.blocked === true) state = 'the person does not let agents use it'
          else if (row.missing === true) state = 'not found on this computer: uninstalled or moved'
          else if (row.note !== '') state = row.note
          else state = row.enabled ? 'ready' : 'off'
          return `${row.id} (${row.title}${row.version === '' ? '' : ` ${row.version}`}) [${state}]: `
            + `tools in group mcp-${row.id}, instructions in skill app-${row.id}; command line: ${row.clis.join(', ') || 'none'}; `
            + `automation: ${row.automation.slice(0, 3).join(', ') || 'none'}${failed.length === 0 ? '' : `; failed checks: ${failed.join(', ')}`}`
        }).join('\n')
      }
      if (args.action === 'connect') {
        const key = (args.app ?? '').trim()
        if (key === '') throw new ToolArgsError(['connect needs app, the key or exact name from action installed'])
        const found = await findInstalled(key)
        const target = found.executable ?? found.launch.join(' ')
        await approve(
          exec,
          `connect ${found.name} (${target}): run its command line for help, generate an MCP server for it${args.map === true ? ' and open it once to map its window' : ''}`,
          'It probes and operates an installed app on this machine outside the workspace sandbox.',
        )
        const { id, profile } = await connectApp({ key: found.key, map: args.map === true }, false, 'agent')
        const failed = profile.checks.filter(check => !check.ok)
        let modeSummary = 'command line and windows'
        if (profile.mode === 'cli') modeSummary = 'command line only'
        else if (profile.mode === 'gui') modeSummary = 'windows only'
        let automationLine = ''
        if (profile.com.length > 0) automationLine = `COM: ${profile.com.slice(0, 5).join(', ')}.`
        else if (profile.dbus.length > 0) automationLine = `D-Bus: ${profile.dbus.join(', ')}.`
        const lines = [
          `Connected ${profile.name} as ${id} (${modeSummary}). Load its tools with the group mcp-${id}`
            + ` and read the skill app-${id}; call mcp__${id}__info first.`,
          `Command line: ${profile.clis.map(cli => `${cli.label} (${String(cli.commands.length)} commands)`).join(', ') || 'none answered --help'}.`,
          automationLine,
          `Checks: ${profile.checks.map(check => `${check.name} ${check.ok ? 'ok' : 'failed'}`).join(', ')}.`,
          ...failed.map(check => `- ${check.name}: ${check.detail}`),
        ]
        // A builder session of this connect must not wait for itself.
        const callerId = exec.agent?.session.id
        if (callerId !== undefined && builderOf.has(callerId)) return lines.filter(line => line !== '').join('\n')
        lines.push(await buildAndWait(id, undefined, args.wait !== false, exec.signal))
        return lines.filter(line => line !== '').join('\n')
      }
      if (args.action === 'save') {
        const id = (args.app ?? '').trim()
        appOf(id)
        const profile = await readProfile(id)
        if (profile === undefined) throw new ToolArgsError([`${id} has no profile; connect it again first`])
        const mode: AppMode = args.mode === 'cli' || args.mode === 'gui' || args.mode === 'hybrid' ? args.mode : profile.mode ?? controlMode(profile)
        const { recipes, errors } = validateRecipes(args.recipes ?? [], mode, profile)
        const guide = (args.guide ?? '').trim()
        if (guide.length > MAX_GUIDE_CHARS) errors.push(`the guide is ${String(guide.length)} characters; the limit is ${String(MAX_GUIDE_CHARS)}`)
        if (errors.length > 0) throw new ToolArgsError(['nothing was saved; fix these and save again:', ...errors])
        await approve(exec, `save the tested operations and guide of ${id}`, 'It writes this app\'s tools and skill outside the workspace sandbox.')
        const dir = appDirOf(id)
        const saved: AppRecipes = {
          format: 1, builtAt: new Date().toISOString(), appVersion: profile.app.version ?? '', mode,
          summary: (args.summary ?? '').trim().slice(0, 2000), recipes,
        }
        await writeFile(join(dir, APP_FILES.recipes), `${JSON.stringify(saved, null, 2)}\n`)
        if (guide !== '') await writeFile(join(dir, APP_FILES.guide), `${guide}\n`)
        if (mode !== profile.mode) await writeAppServer(dir, { ...profile, mode })
        if (args.resolve === true) {
          const issues = await readFile(join(dir, APP_FILES.issues), 'utf8').catch(() => '')
          if (issues.trim() !== '') await appendFile(join(dir, 'issues.resolved.jsonl'), issues)
          await rm(join(dir, APP_FILES.issues), { force: true })
        }
        const build = builds.get(id)
        if (build !== undefined) build.saved = true
        // The app's server starts again with the new do_ tools.
        appRevisions.set(id, (appRevisions.get(id) ?? 0) + 1)
        await sync()
        invalidateSkills()
        // Before the build counts as finished: an agent waiting for it goes on to use the new tools at once.
        const server = await restarted(id, exec.signal)
        // Its session may have ended meanwhile, and another build of the app may have started since.
        if (builds.get(id) === build) finishBuild(id, true, '')
        const outcome = {
          ready: '; its server restarted with them.',
          pending: `. ${pendingNote(id)}`,
          off: '; the app is off, so its server is not running.',
        }[server]
        const load = server === 'ready' ? `Load the group mcp-${id} unless you already have, then` : 'Then'
        return [
          `Saved ${String(recipes.length)} tested operation(s)${guide === '' ? '' : ' and the guide'} for ${id}${outcome}`,
          recipes.length === 0 || server === 'off' ? '' : `${load} call each one with safe inputs: ${recipes.map(recipe => `mcp__${id}__do_${recipe.name}`).join(', ')}.`,
          'Fix any that fail and save again.',
        ].filter(line => line !== '').join('\n')
      }
      if (!['refresh', 'remove', 'build', 'issues'].includes(args.action)) {
        throw new ToolArgsError(['action must be installed, connect, list, refresh, build, issues, save or remove'])
      }
      const id = (args.app ?? '').trim()
      const entry = appOf(id)
      if (args.action === 'build' || args.action === 'refresh') refuseBlocked(entry.key)
      if (args.action === 'issues') {
        const issues = await readIssues(id)
        if (issues.length === 0) return `No problems are recorded for ${id}.`
        return issues.slice(-30).map(issue => `- ${issue.at} [${issue.kind}] ${issue.tool === '' ? '' : `${issue.tool}: `}${issue.error.split('\n')[0] ?? ''}`).join('\n')
          + `\n${String(issues.length)} problem(s) in all; action build starts an agent that fixes them.`
      }
      if (args.action === 'build') {
        await approve(exec, `start an agent that builds and tests the tools of ${id}`, 'It operates an installed app on this machine outside the workspace sandbox.')
        return buildAndWait(id, undefined, args.wait === true, exec.signal)
      }
      if (args.action === 'remove') {
        await approve(
          exec,
          `disconnect the app ${id}`,
          'It updates Hack Dev Code settings and removes this app\'s generated server and playbook outside the workspace sandbox.',
        )
        await control.removeApp(id)
        return `Disconnected ${id}. Its operations, guide and playbook are kept for ${String(REMOVED_APP_DAYS)} days: connecting the app again brings them back.`
      }
      await approve(
        exec,
        `probe the app ${id} again${args.map === true ? ' and open it once to map its window' : ''}`,
        'It probes and operates an installed app on this machine outside the workspace sandbox.',
      )
      await control.refreshApp(id, args.map === true)
      const server = await restarted(id, exec.signal)
      const status = (await control.apps()).find(row => row.id === id)
      return `Probed ${id} again. Checks: ${status?.checks.map(check => `${check.name} ${check.ok ? 'ok' : 'failed'}`).join(', ') ?? 'none'}.`
        + (server === 'pending' ? ` ${pendingNote(id)}` : '')
    },
  }))

  // Built-in skills and one skill per website session and connected app, provided from memory: nothing is downloaded.
  ctx.inject(['skills'], (scope) => {
    const summary = (skillName: string, description: string, locator: unknown): SkillCandidate => ({
      name: skillName, description, invocation: { modelInvocable: true, userInvocable: true },
      provider: BUILTIN_SKILL_PROVIDER, source: 'bundled', rank: BUILTIN_SKILL_RANK, locator,
    })
    const provider: SkillProvider = {
      name: BUILTIN_SKILL_PROVIDER,
      list: () => Promise.resolve([
        ...BUILTIN_SKILLS.map(skill => summary(skill.name, skill.description, { builtin: skill.name })),
        ...Object.entries(config.sites.get()).flatMap(([id, site]) => {
          const url = siteUrl(site.url)
          return !site.enabled || url === undefined
            ? []
            : [summary(`site-${id}`, `Use the person's signed-in ${url.host} account (${site.title ?? url.host}) through its browser session: read pages and act as them.`, { site: id })]
        }),
        ...Object.entries(config.apps.get()).flatMap(([id, app]) => app.enabled && !isBlocked(app.key)
          ? [summary(`app-${id}`, `Operate the installed app ${app.title ?? id} fully: its tested operations, its command line, its automation interface and its windows.`, { app: id })]
          : []),
      ]),
      async get(candidate) {
        const { rank: _rank, locator, ...rest } = candidate
        const where = locator as { builtin?: string; site?: string; app?: string }
        if (where.builtin !== undefined) {
          const skill = BUILTIN_SKILLS.find(entry => entry.name === where.builtin)
          return skill === undefined ? undefined : { ...rest, content: skill.content }
        }
        if (where.app !== undefined) {
          const entry = config.apps.get()[where.app]
          const profile = entry?.enabled === true && !isBlocked(entry.key) ? await readProfile(where.app) : undefined
          if (profile === undefined) return undefined
          const [playbook, recipes, guide] = await Promise.all([readAppPlaybook(where.app), readRecipes(where.app), readGuide(where.app)])
          return { ...rest, content: appSkillBody(where.app, profile, playbook, { recipes, guide }) }
        }
        const site = where.site === undefined ? undefined : config.sites.get()[where.site]
        if (where.site === undefined || site?.enabled !== true || siteUrl(site.url) === undefined) return undefined
        return { ...rest, content: siteSkillBody(where.site, site, await readPlaybook(where.site), outputOf(where.site)) }
      },
    }
    scope.effect(() => {
      const dispose = scope.skills.registerProvider((registration) => {
        invalidateSkills = registration.invalidate
        return provider
      })
      return () => {
        invalidateSkills = () => {}
        dispose()
      }
    }, 'mcp-directory: built-in and website skills')
  })

  ctx.tools.register(defineTool({
    name: 'skill_directory',
    description: 'Browse and install skills from the curated skill directory (MCP server building, web app testing with Playwright, frontend design, '
      + 'Word, Excel, PowerPoint and PDF files, skill writing and more). list shows each skill and whether it is installed; install adds one '
      + 'to the user skill folder, where it is available at once; remove deletes one the directory installed. Install a skill only when the '
      + 'person asks for it.',
    parameters: {
      action: { type: 'string', required: true, description: 'list, install or remove.' },
      skill: { type: 'string', description: 'Skill id or title for install and remove, such as webapp-testing or "Word documents".' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      if (args.action === 'list') {
        const rows = await Promise.all(SKILLS.map(async (skill) => {
          const state = await skillState(skill, skillsDir)
          let label = 'not installed'
          if (state === 'directory') label = 'installed'
          else if (state === 'other') label = 'a folder of this name exists'
          return `${skill.id} (${skill.title}) [${label}]: ${skill.description} (${skill.license})`
        }))
        return [...BUILTIN_SKILLS.map(skill => `${skill.name} (${skill.title}) [built in, always available]: ${skill.description}`), ...rows].join('\n')
      }
      if (args.action !== 'install' && args.action !== 'remove') throw new ToolArgsError(['action must be list, install or remove'])
      const skill = args.skill === undefined ? undefined : findSkill(args.skill)
      if (skill === undefined) {
        throw new ToolArgsError([`no directory skill is named "${args.skill ?? ''}"; call skill_directory with action list`])
      }
      await approve(exec, `${args.action} the ${skill.title} skill`)
      if (args.action === 'remove') {
        return await removeSkill(skill, skillsDir)
          ? `Removed the ${skill.title} skill.`
          : `The ${skill.title} skill was not installed by the directory, so nothing was removed.`
      }
      const target = await installSkill(skill, skillsDir)
      return `Installed the ${skill.title} skill in ${target}; it is available now. Load it with the skill tool by its name, ${skill.id}.`
    },
  }))
  // The MCP clients are child plugins of this one, so unloading the directory stops them.
}
