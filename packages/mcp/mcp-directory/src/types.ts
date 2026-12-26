/**
 * What a settings page reads from and asks of the directory: servers, connectors, website sessions, connected apps
 * and skills.
 * @module
 */

import type { AppChoice, AppStatus, BlockedAppEntry, InstalledAppRow } from './apps.ts'
import type { ChromeProfilesListing } from './chrome-profiles.ts'
import type { SiteProfileBinding, SiteSignIn } from './sites.ts'

/** One of the person's own MCP servers: a command to start, or an address to reach. */
export interface CustomServer {
  /** Run the server. */
  enabled: boolean
  /** The name shown for it; its id when unset. */
  title?: string | undefined
  /** The program a local server starts with. */
  command?: string | undefined
  /** Arguments for the command. */
  args?: readonly string[] | undefined
  /** Environment values for the command. */
  env?: Readonly<Record<string, string>> | undefined
  /** The address of a remote server; when set, the command is not used. */
  url?: string | undefined
  /** HTTP headers sent to a remote server. */
  headers?: Readonly<Record<string, string>> | undefined
}

/** A change to one server. */
export interface ServerChange {
  /** Turn the server on or off. */
  enabled: boolean
  /** Values for the keys a directory server needs; each is kept in the credential store, never in the profile. */
  keys?: Readonly<Record<string, string>> | undefined
  /** Folders for a server that opens folders. */
  roots?: readonly string[] | undefined
}

/** One server as a settings page shows it. */
export interface ServerStatus {
  id: string
  title: string
  description: string
  homepage: string
  /** True for a server the person added, false for a directory server. */
  custom: boolean
  enabled: boolean
  /** Why a server that is on is not running, such as a missing key; empty otherwise. */
  note: string
  /** The keys a directory server needs and whether each has a value. */
  requires: { name: string; description: string; set: boolean }[]
  /** True when the server takes folders. */
  opensFolders: boolean
  roots: string[]
  /** The command line of a local server; empty for a remote one. */
  command: string
  /** The address of a remote server; empty for a local one. */
  url: string
}

/** A connector to add or sign in to again. */
export interface ConnectorChoice {
  /** A catalog id, or a new id for the person's own connector. */
  id: string
  /**
   * The MCP address; required when adding the person's own connector. When omitted for an added connector, its
   * stored address is used, so signing in again needs only the id.
   */
  url?: string | undefined
  /** The name shown for the person's own connector; an added connector keeps its stored title when omitted. */
  title?: string | undefined
  /**
   * A client id the person registered with the connector's authorization server, for a server that does not offer
   * dynamic client registration. Register the callback address the Web UI shows.
   */
  clientId?: string | undefined
  /** That client's secret, when it is a confidential client; kept in the credential store. */
  clientSecret?: string | undefined
}

/** One connector as a settings page shows it. */
export interface ConnectorStatus {
  id: string
  title: string
  description: string
  homepage: string
  url: string
  /** True for a connector the person added by address. */
  custom: boolean
  /** True once the person added it. */
  added: boolean
  /** True once a sign-in finished. */
  signedIn: boolean
}

/** One directory skill as a settings page shows it. */
export interface SkillStatus {
  id: string
  title: string
  description: string
  license: string
  /**
   * `builtin`: ships inside Hack Dev Code and is always available; `directory`: installed from the directory;
   * `other`: a folder of that name exists that the directory did not install; `no`: not installed.
   */
  state: 'builtin' | 'directory' | 'other' | 'no'
}

/** A website to sign in to. */
export interface SiteChoice {
  /** The website's link; `https://` is assumed when the scheme is left out. */
  url: string
  /** The name shown for it; its host when unset. */
  title?: string | undefined
  /**
   * Browser profile to bind the session to. When omitted, an existing session keeps its stored binding and a new
   * session keeps the legacy dedicated isolated profile behavior.
   */
  profile?: SiteProfileBinding | undefined
  /** Add a second account of a website that is there already, under the name in `title`; otherwise that session is kept. */
  newAccount?: boolean | undefined
}

/** One website session as a settings page shows it. */
export interface SiteStatus {
  id: string
  title: string
  /** The page the sign-in window opens at. */
  url: string
  host: string
  enabled: boolean
  /** Why a session that is on cannot be used, such as no browser being installed; empty otherwise. */
  note: string
  /** True once an agent recorded how to do something on this website. */
  playbook: boolean
  /** The session's browser profile binding; absent entries use the legacy dedicated isolated profile. */
  profile?: SiteProfileBinding | undefined
  /** What is known about the sign-in; absent while nobody confirmed it. */
  signIn?: SiteSignIn | undefined
}

/** A change to one website session. */
export interface SiteChange {
  /** On or off; a session turned off keeps its sign-in, and its browser is closed. */
  enabled?: boolean | undefined
  /** Name shown for the session. */
  title?: string | undefined
  /** Whether the person is signed in. */
  signedIn?: boolean | undefined
}

/** The directory's changes for a settings page. The person makes these directly, so none asks for approval. */
export interface McpDirectoryControl {
  /**
   * List the directory servers and the person's own.
   * @returns the directory servers and the person's own.
   */
  servers(): Promise<ServerStatus[]>
  /**
   * Turn a server on or off.
   * @param id - a directory or custom server id.
   * @param change - the new state.
   */
  setServer(id: string, change: ServerChange): Promise<void>
  /**
   * Add or replace one of the person's own servers.
   * @param id - the server id.
   * @param server - the server.
   */
  saveCustom(id: string, server: CustomServer): Promise<void>
  /**
   * Remove one of the person's own servers.
   * @param id - the server id.
   */
  removeCustom(id: string): Promise<void>
  /**
   * List the catalog connectors and the person's own.
   * @returns the catalog connectors and the person's own.
   */
  connectors(): Promise<ConnectorStatus[]>
  /**
   * Add a connector and start its sign-in.
   * @param connector - the connector.
   * @returns the link the person opens to approve access, or nothing when the stored sign-in still works.
   *   The connector row is persisted before authorization starts; a failed or unstarted sign-in rolls it back.
   */
  connect(connector: ConnectorChoice): Promise<{ authorizeUrl?: string }>
  /**
   * Sign out of a connector and remove it.
   * @param id - the connector id.
   */
  disconnect(id: string): Promise<void>
  /**
   * List the website sessions the person added.
   * @returns the sessions.
   */
  sites(): Promise<SiteStatus[]>
  /**
   * Add a website session and open its sign-in window on this machine. The session and its profile binding are
   * persisted before the window opens; if the window cannot open, the stored entry is rolled back.
   * @param site - the website.
   * @returns the id the session is stored under.
   */
  addSite(site: SiteChoice): Promise<{ id: string }>
  /**
   * Open a session's sign-in window again, to sign in afresh or to check the account.
   * @param id - the session id.
   */
  openSite(id: string): Promise<void>
  /**
   * Return the loopback DevTools relay endpoint of an enabled website session's browser.
   * The browser launches or attaches on the first DevTools request; no launch happens here.
   * @param id - the session id.
   * @returns the HTTP DevTools relay base URL that serves `/json/version`.
   */
  siteEndpoint(id: string): Promise<string>
  /**
   * List the local Chrome-family profiles website sessions can use. Only Local State metadata and lock state are read.
   * @param refresh - read the profiles again now instead of allowing a cached listing.
   * @returns the browser source, profiles and an actionable non-fatal note when none can be listed.
   */
  chromeProfiles(refresh?: boolean): Promise<ChromeProfilesListing>
  /**
   * Change a website session's browser profile binding, validating the directory key and resolving it against the
   * profiles discovered for the platform's Chrome user-data directory. A browser running under the previous binding
   * is closed before the new binding is stored.
   * @param id - the session id.
   * @param profile - the Chrome profile to use or the dedicated isolated profile.
   */
  setSiteProfile(id: string, profile: SiteProfileBinding): Promise<void>
  /**
   * Remove a website session with its browser profile and playbook.
   * @param id - the session id.
   */
  removeSite(id: string): Promise<void>
  /**
   * Turn a website session on or off, rename it, or record whether the person is signed in.
   * @param id - the session id.
   * @param change - what changes.
   */
  setSite(id: string, change: SiteChange): Promise<void>
  /**
   * List the apps installed on this machine (App Control).
   * @param refresh - read the list again instead of the one kept for two minutes.
   * @returns the apps, each with the id it is connected under, if any.
   */
  installedApps(refresh?: boolean): Promise<InstalledAppRow[]>
  /**
   * List the connected apps.
   * @returns the apps with what their probe and first server run found.
   */
  apps(): Promise<AppStatus[]>
  /**
   * Connect an installed app: probe it, generate its MCP server, run the server once to check its tools, offer it to
   * agents, and (unless `build` is false) start an agent session that builds and tests its own operations and guide.
   * Connecting an app again probes it afresh under the same id.
   * @param app - the app's key, whether to open it once to map its main window, and whether to start the builder.
   * @returns the id it is connected under.
   */
  connectApp(app: AppChoice): Promise<{ id: string }>
  /**
   * Start an agent session that builds, fixes or re-checks a connected app's tested operations and guide: it fixes the
   * problems agents reported with its tools, re-checks them after the app was updated, or builds them the first time.
   * @param id - the app's id.
   * @returns the session doing the work, which the person can open.
   */
  improveApp(id: string): Promise<{ sessionId: string }>
  /**
   * Probe a connected app again, for a new version or a changed setup.
   * @param id - the app's id.
   * @param map - open it once to map its main window.
   */
  refreshApp(id: string, map?: boolean): Promise<void>
  /**
   * Offer a connected app to agents, or stop offering it while keeping its profile and playbook.
   * @param id - the app's id.
   * @param enabled - the new state.
   */
  setApp(id: string, enabled: boolean): Promise<void>
  /**
   * Disconnect an app and delete its server, profile and playbook.
   * @param id - the app's id.
   */
  removeApp(id: string): Promise<void>
  /**
   * Never let agents use an app, or let them again. While it is blocked its own tools are off, it cannot be connected,
   * and the whole-desktop tools neither open, read, picture nor operate it.
   * @param key - the app's key in the installed-app list, or that of a connected app.
   * @param blocked - whether agents must not use it.
   */
  setAppBlocked(key: string, blocked: boolean): Promise<void>
  /**
   * The apps agents must not use, for the tools that operate the desktop.
   * @returns the blocked apps, as they stand now.
   */
  blockedApps(): readonly BlockedAppEntry[]
  /**
   * List the built-in and directory skills.
   * @returns the directory skills.
   */
  skills(): Promise<SkillStatus[]>
  /**
   * Install a directory skill.
   * @param id - the skill id.
   */
  installSkill(id: string): Promise<void>
  /**
   * Remove a skill the directory installed.
   * @param id - the skill id.
   */
  removeSkill(id: string): Promise<void>
}
