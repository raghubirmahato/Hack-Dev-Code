/**
 * Wire types of the Customize settings area: MCP servers, connectors, website sessions and skills.
 * @module
 */

import type {} from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-typert-protocol'

declare module '@hackdevcode/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** This deployment mounts no MCP and skill directory. */
    'customize/unavailable': Record<string, never>
    /** The directory refused the change; the message carries its reason. */
    'customize/failed': Record<string, never>
  }
}

/** One of the person's own MCP servers: a command to start, or an address to reach. */
export interface CustomizeCustomServer {
  /** Run the server. */
  enabled: boolean
  /** The name shown for it; its id when unset. */
  title?: string
  /** The program a local server starts with. */
  command?: string
  /** Arguments for the command. */
  args?: string[]
  /** Environment values for the command. */
  env?: Record<string, string>
  /** The address of a remote server; when set, the command is not used. */
  url?: string
  /** HTTP headers sent to a remote server. */
  headers?: Record<string, string>
}

/** A change to one server. */
export interface CustomizeServerChange {
  /** Turn the server on or off. */
  enabled: boolean
  /** Values for the keys a directory server needs; each is kept in the credential store, never in the profile. */
  keys?: Record<string, string>
  /** Folders for a server that opens folders. */
  roots?: string[]
}

/** A key a directory server needs. */
export interface CustomizeServerKey {
  name: string
  description: string
  /** True once a value is stored; the value itself never leaves the host. */
  set: boolean
}

/** One server as the settings page shows it. */
export interface CustomizeServer {
  id: string
  title: string
  description: string
  homepage: string
  /** True for a server the person added, false for a directory server. */
  custom: boolean
  enabled: boolean
  /** Why a server that is on is not running, such as a missing key; empty otherwise. */
  note: string
  requires: CustomizeServerKey[]
  /** True when the server takes folders. */
  opensFolders: boolean
  roots: string[]
  /** The command line of a local server; empty for a remote one. */
  command: string
  /** The address of a remote server; empty for a local one. */
  url: string
}

/** A connector to add or sign in to again. */
export interface CustomizeConnectorChoice {
  /** A catalog id, or a new id for the person's own connector. */
  id: string
  /** The MCP address; required for the person's own connector. */
  url?: string
  /** The name shown for the person's own connector. */
  title?: string
  /**
   * A client id the person registered with the connector's authorization server, for a server that does not offer
   * dynamic client registration.
   */
  clientId?: string
  /** That client's secret, when it is a confidential client; kept in the credential store, never sent back. */
  clientSecret?: string
}

/** One connector as the settings page shows it. */
export interface CustomizeConnector {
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

/** The result of starting a connector sign-in. */
export interface CustomizeConnectResult {
  /** The link the person opens to approve access; absent when the stored sign-in still works. */
  authorizeUrl?: string
}

/** One directory skill as the settings page shows it. */
export interface CustomizeSkill {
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

/** A local Chrome-family profile a website session can bind to, as the settings page shows it. */
export interface CustomizeChromeProfile {
  /** Stable Chrome profile directory key, such as `Default` or `Profile 1`; never a path. */
  directory: string
  /** Profile display name from Local State. */
  name: string
  /** Signed-in account email, or empty when none is recorded. */
  email: string
  /** One or two characters for the avatar badge. */
  initials: string
  /** Deterministic avatar badge color token. */
  color: 'blue' | 'green' | 'purple' | 'orange' | 'red' | 'teal'
  /** True when a browser currently holds the profile's user-data directory open. */
  running: boolean
}

/** The Chrome-family profiles detected on the Host for website-session bindings. */
export interface CustomizeChromeProfiles {
  /** Which browser supplied the list; `none` when no Chrome-family browser was found. */
  browser: 'chrome' | 'chromium' | 'edge' | 'none'
  /** Resolved user-data directory; empty when no browser was found. */
  userDataDir: string
  /** Detected profiles in a stable display order. */
  profiles: CustomizeChromeProfile[]
  /** Actionable non-fatal notice when the list is empty or Local State could not be read; empty otherwise. */
  note: string
}

/** A website session's browser profile binding. */
export type CustomizeSiteProfileBinding =
  | { kind: 'chrome'; directory: string; name: string; email?: string | undefined }
  | { kind: 'dedicated' }

/** A website to sign in to. */
export interface CustomizeSiteChoice {
  /** The website's link; `https://` is assumed when the scheme is left out. */
  url: string
  /** The name shown for it; its host when unset. */
  title?: string
  /**
   * Browser profile to bind the session to; when omitted, an existing session keeps its binding and a new session
   * uses the legacy dedicated isolated profile.
   */
  profile?: CustomizeSiteProfileBinding | undefined
  /** Add a second account of a website that is there already; it needs a title. */
  newAccount?: boolean
}

/** A change to one website session. */
export interface CustomizeSiteChange {
  /** On or off; a session turned off keeps its sign-in. */
  enabled?: boolean
  title?: string
  /** Whether the person is signed in. */
  signedIn?: boolean
}

/** One website session as the settings page shows it. */
export interface CustomizeSite {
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
  /** The session's browser profile binding; absent when the session uses the legacy dedicated isolated profile. */
  profile?: CustomizeSiteProfileBinding | undefined
  /** What is known about the sign-in; absent while nobody confirmed it. */
  signIn?: { state: 'signed-in' | 'needed'; at: number } | undefined
}

/** The result of adding a website session. */
export interface CustomizeSiteResult {
  /** The id the session is stored under; its tools load with the group `mcp-<id>`. */
  id: string
}

/** An app installed on the Host's machine (App Control). */
export interface CustomizeInstalledApp {
  /** Its identity in the list; connect it by this key. */
  key: string
  name: string
  /** How it is packaged: desktop, store, flatpak or snap. */
  kind: string
  version: string
  publisher: string
  /** Its program, or the command that starts it. */
  executable: string
  description: string
  /** Other words it can be found by. */
  searchTerms: string[]
  /** The id it is connected under, or empty. */
  connected: string
  /** True when the person never lets agents use it. */
  blocked: boolean
}

/** What one check of a connected app's server found. */
export interface CustomizeAppCheck {
  /** What was checked, such as start, cli or ui_tree. */
  name: string
  ok: boolean
  detail: string
}

/** One connected app as the settings page shows it. */
export interface CustomizeApp {
  id: string
  title: string
  key: string
  enabled: boolean
  /** Why an app that is on cannot be used; empty otherwise. */
  note: string
  kind: string
  version: string
  publisher: string
  executable: string
  /** The command lines it answers on. */
  clis: string[]
  /** How many subcommands those command lines list. */
  commands: number
  /** COM ProgIDs or D-Bus names it can be automated through. */
  automation: string[]
  /** How many file types it opens. */
  fileTypes: number
  /** How many controls of its main window are mapped. */
  controls: number
  checks: CustomizeAppCheck[]
  /** True once an agent recorded how to do something with it. */
  playbook: boolean
  /** The generated MCP server file, usable from another MCP client. */
  server: string
  probedAt: string
  /** True while the app is being probed or checked. */
  checking?: boolean
  /** Window accessibility readiness from the probe, when a profile exists. */
  accessibility?: { api: string; ready: boolean; note: string }
  /** Notes or partial failures recorded while probing, when non-empty. */
  probeNotes?: string[]
  /** How it is controlled: `cli` (command line only), `hybrid` (command line and windows) or `gui` (windows only). */
  mode?: string
  /** Tested operations an agent built for it. */
  recipes?: number
  /** True once an agent wrote its guide. */
  guide?: boolean
  /** Problems agents hit with its tools since they were last built or fixed. */
  issues?: number
  /** The newest of those problems, oldest first: when, which tool, and the first line of what went wrong. */
  recentIssues?: { at: string; tool: string; error: string }[]
  /** The agent session building, fixing or re-checking its tools, or the last one that failed. */
  build?: CustomizeAppBuild
  /** The version now installed, when it differs from the one its tools were made for. */
  updatedTo?: string
  /** True when it is no longer in the list of installed apps: it was uninstalled, or it moved. */
  missing?: boolean
  /** True when the person never lets agents use it. */
  blocked?: boolean
  /** `agent` when an agent connected it rather than the person. */
  addedBy?: 'agent'
}

/** An App Control builder session working on one app. */
export interface CustomizeAppBuild {
  /** `queued` while other app builds use the allowed slots; `building` while it works; `failed` when it ended without saving. */
  state: string
  /** `build` (first build), `improve` (fix reported problems) or `update` (re-check after the app was updated). */
  kind: string
  /** The session, which the person can open; empty while queued. */
  sessionId: string
  /** Why it failed; empty while building. */
  note: string
}

/** An installed app to connect. */
export interface CustomizeAppChoice {
  /** The installed app's key; ignored when `path` is given. */
  key: string
  /** The full path of a program the list does not have. */
  path?: string
  /** A name to show for it. */
  title?: string
  /** Open it once to map its main window, then close it. */
  map?: boolean
  /** Start an agent session that builds and tests the app's tools and skill (default true). */
  build?: boolean
}

/** The result of starting an app's builder. */
export interface CustomizeAppBuildResult {
  /** The builder session. */
  sessionId: string
}

/** The result of connecting an app. */
export interface CustomizeAppResult {
  /** The id it is connected under; its tools load with the group `mcp-<id>`. */
  id: string
}

/** Everything the Customize page shows, read in one call. */
export interface CustomizeSnapshot {
  servers: CustomizeServer[]
  connectors: CustomizeConnector[]
  /** Websites the person signed in to. */
  sites: CustomizeSite[]
  /** Installed apps the person connected. */
  apps: CustomizeApp[]
  skills: CustomizeSkill[]
}

declare module '@hackdevcode/cordis' {
  interface Events {
    /**
     * A server, connector or skill changed; read the page again.
     * @mode emit
     */
    'customize/changed'(): void
  }
}
