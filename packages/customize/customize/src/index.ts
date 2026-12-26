/**
 * Remote gateway of the Customize settings area. It forwards a settings page's reads and changes to the
 * directory of MCP servers, connectors, website sessions, connected apps and skills, and holds no state of its own.
 * @module
 */

import type { Context } from '@hackdevcode/cordis'
// Type-only: the optional directory resolved through `ctx.get`.
import type { McpDirectoryControl } from '@hackdevcode/dsh-mcp-directory'
import { Remote, RemoteError, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
// Typert-generated ./typert and ./remote artifacts import Zod at runtime.
import type {} from 'zod'
import type {
  CustomizeAppBuildResult,
  CustomizeAppChoice,
  CustomizeAppResult,
  CustomizeChromeProfiles,
  CustomizeConnectResult,
  CustomizeConnectorChoice,
  CustomizeCustomServer,
  CustomizeServerChange,
  CustomizeSiteChange,
  CustomizeSiteChoice,
  CustomizeSiteProfileBinding,
  CustomizeSiteResult,
  CustomizeInstalledApp,
  CustomizeSnapshot,
} from './types.ts'

export type * from './types.ts'

/** Remote-only service a settings page calls to manage MCP servers, connectors, website sessions and skills. */
export class Customize extends TypertRemoteService {
  constructor(ctx: Context) {
    super(ctx, 'customize')
    // The directory announces its own changes; a client listens to this package's event only.
    ctx.on('mcp-directory/changed', () => { ctx.emit('customize/changed') })
  }

  /**
   * @returns the directory.
   * @throws {RemoteError} `customize/unavailable` when this deployment mounts no directory.
   */
  private directory(): McpDirectoryControl {
    const directory = this.ctx.get('mcpDirectory')
    if (directory === undefined) throw new RemoteError('customize/unavailable', 'The MCP and skill directory is not part of this deployment.', {})
    return directory
  }

  /**
   * Run one directory change, reporting its refusal as a Remote error the page can show.
   * @param change - the change.
   * @returns what the change returned.
   * @throws {RemoteError} `customize/unavailable` without a directory; `customize/failed` with the directory's reason.
   */
  private async run<T>(change: (directory: McpDirectoryControl) => Promise<T>): Promise<T> {
    const directory = this.directory()
    try {
      return await change(directory)
    } catch (error) {
      throw new RemoteError('customize/failed', error instanceof Error ? error.message : String(error), {})
    }
  }

  /**
   * Read the whole page.
   * @returns the servers, connectors, website sessions and skills as they stand now.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('read')
  async read(): Promise<CustomizeSnapshot> {
    return this.run(async (directory) => {
      const [servers, connectors, sites, apps, skills] = await Promise.all([
        directory.servers(), directory.connectors(), directory.sites(), directory.apps(), directory.skills(),
      ])
      return { servers, connectors, sites, apps, skills }
    })
  }

  /**
   * Turn a server on or off, optionally storing its keys and folders.
   * @param id - a directory or custom server id.
   * @param change - the new state.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('setServer')
  async setServer(id: string, change: CustomizeServerChange): Promise<void> {
    await this.run(directory => directory.setServer(id, change))
  }

  /**
   * Add or replace one of the person's own servers.
   * @param id - the server id.
   * @param server - the server.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('saveCustom')
  async saveCustom(id: string, server: CustomizeCustomServer): Promise<void> {
    await this.run(directory => directory.saveCustom(id, server))
  }

  /**
   * Remove one of the person's own servers.
   * @param id - the server id.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('removeCustom')
  async removeCustom(id: string): Promise<void> {
    await this.run(directory => directory.removeCustom(id))
  }

  /**
   * Add a connector and start its sign-in.
   * @param connector - the connector.
   * @returns the link the person opens to approve access, when one is needed.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('connect')
  async connect(connector: CustomizeConnectorChoice): Promise<CustomizeConnectResult> {
    const { authorizeUrl } = await this.run(directory => directory.connect(connector))
    return authorizeUrl === undefined ? {} : { authorizeUrl }
  }

  /**
   * Sign out of a connector and remove it.
   * @param id - the connector id.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('disconnect')
  async disconnect(id: string): Promise<void> {
    await this.run(directory => directory.disconnect(id))
  }

  /**
   * Add a website session and open its sign-in window on the machine the Host runs on.
   * @param site - the website.
   * @returns the id the session is stored under.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('addSite')
  async addSite(site: CustomizeSiteChoice): Promise<CustomizeSiteResult> {
    return this.run(directory => directory.addSite(site))
  }

  /**
   * Open a website session's sign-in window again.
   * @param id - the session id.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('openSite')
  async openSite(id: string): Promise<void> {
    await this.run(directory => directory.openSite(id))
  }

  /**
   * List the local Chrome-family profiles website sessions can use. Only Local State metadata and lock state are read.
   * @param refresh - read the profiles again now instead of allowing a cached listing.
   * @returns the browser source, profiles and an actionable non-fatal note when none can be listed.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('chromeProfiles')
  async chromeProfiles(refresh: boolean): Promise<CustomizeChromeProfiles> {
    return this.run(directory => directory.chromeProfiles(refresh))
  }

  /**
   * Change a website session's browser profile binding to a detected Chrome profile or the dedicated isolated profile.
   * @param id - the session id.
   * @param profile - the new binding.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('setSiteProfile')
  async setSiteProfile(id: string, profile: CustomizeSiteProfileBinding): Promise<void> {
    await this.run(directory => directory.setSiteProfile(id, profile))
  }

  /**
   * Turn a website session on or off, rename it, or record whether the person is signed in.
   * @param id - the session id.
   * @param change - what changes.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('setSite')
  async setSite(id: string, change: CustomizeSiteChange): Promise<void> {
    await this.run(directory => directory.setSite(id, change))
  }

  /**
   * Remove a website session with its browser profile and playbook.
   * @param id - the session id.
   */
  @Remote('removeSite')
  async removeSite(id: string): Promise<void> {
    await this.run(directory => directory.removeSite(id))
  }

  /**
   * List the apps installed on the Host's machine.
   * @param refresh - read the list again instead of the one kept for two minutes.
   * @returns the apps, each with the id it is connected under, if any.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('installedApps')
  async installedApps(refresh: boolean): Promise<CustomizeInstalledApp[]> {
    return this.run(directory => directory.installedApps(refresh))
  }

  /**
   * Connect an installed app: probe it, generate its MCP server and check the server's tools.
   * @param app - the app's key, and whether to open it once to map its main window.
   * @returns the id it is connected under.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('connectApp')
  async connectApp(app: CustomizeAppChoice): Promise<CustomizeAppResult> {
    return this.run(directory => directory.connectApp(app))
  }

  /**
   * Start an agent session that fixes the problems agents reported with a connected app's tools, re-checks them after
   * the app was updated, or builds them the first time.
   * @param id - the app's id.
   * @returns the builder session, which the person can open.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('improveApp')
  async improveApp(id: string): Promise<CustomizeAppBuildResult> {
    return this.run(directory => directory.improveApp(id))
  }

  /**
   * Probe a connected app again.
   * @param id - the app's id.
   * @param map - open it once to map its main window.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('refreshApp')
  async refreshApp(id: string, map: boolean): Promise<void> {
    await this.run(directory => directory.refreshApp(id, map))
  }

  /**
   * Offer a connected app to agents, or stop offering it.
   * @param id - the app's id.
   * @param enabled - the new state.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('setApp')
  async setApp(id: string, enabled: boolean): Promise<void> {
    await this.run(directory => directory.setApp(id, enabled))
  }

  /**
   * Disconnect an app and delete its server, profile and playbook.
   * @param id - the app's id.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('removeApp')
  async removeApp(id: string): Promise<void> {
    await this.run(directory => directory.removeApp(id))
  }

  /**
   * Never let agents use an app, or let them again.
   * @param key - the app's key in the installed-app list.
   * @param blocked - whether agents must not use it.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('setAppBlocked')
  async setAppBlocked(key: string, blocked: boolean): Promise<void> {
    await this.run(directory => directory.setAppBlocked(key, blocked))
  }

  /**
   * Install a directory skill into the user skill folder.
   * @param id - the skill id.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('installSkill')
  async installSkill(id: string): Promise<void> {
    await this.run(directory => directory.installSkill(id))
  }

  /**
   * Remove a skill the directory installed.
   * @param id - the skill id.
   * @throws {RemoteError} `customize/unavailable` or `customize/failed`.
   */
  @Remote('removeSkill')
  async removeSkill(id: string): Promise<void> {
    await this.run(directory => directory.removeSkill(id))
  }
}

export default Customize
