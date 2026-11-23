/** English copy of the Customize settings section. */

/** Dictionary keys of the Customize settings section. */
export type CustomizeLocaleKey =
  | 'nav' | 'title' | 'intro' | 'tabs' | 'tabSkills' | 'tabConnectors' | 'tabServers' | 'tabApps'
  | 'loading' | 'retry' | 'website' | 'badName' | 'name' | 'search' | 'noMatch'
  | 'skillsIntro' | 'skillInstall' | 'skillRemove' | 'skillInstalled' | 'skillOther' | 'skillBuiltin'
  | 'sitesTitle' | 'sitesIntro' | 'siteUrl' | 'siteAdd' | 'siteOpened' | 'siteOpen' | 'siteRemove' | 'siteReady' | 'sitePlaybook' | 'siteTools'
  | 'connectorsIntro' | 'connectorConnect' | 'connectorSignIn' | 'connectorDisconnect' | 'connectorConnected'
  | 'connectorPending' | 'connectorOpened' | 'connectorAddTitle' | 'connectorUrl' | 'connectorAdd'
  | 'serversIntro' | 'serverSwitch' | 'serverCustom' | 'serverRemove' | 'serverSave' | 'serverFolders'
  | 'serverAddTitle' | 'serverCommand' | 'serverAdd' | 'pluginsNote'
  | 'appsIntro' | 'appMap' | 'appChecking' | 'appsConnectedTitle' | 'appsInstalledTitle' | 'appReady' | 'appOff' | 'appPlaybook'
  | 'appSwitch' | 'appRefresh' | 'appRemove' | 'appCli' | 'appNoCli' | 'appAutomation' | 'appFileTypes' | 'appControls'
  | 'appCheckOk' | 'appCheckFailed' | 'appTools' | 'appListRefresh' | 'appLoading' | 'appNone' | 'appConnected' | 'appConnect'
  | 'appConnectedNote'

/** English dictionary. */
export const en: Record<CustomizeLocaleKey, string> = {
  nav: 'Customize',
  title: 'Customize',
  intro: 'Give the agent more to work with: skills it can follow, accounts it can reach and MCP servers it can call.',
  tabs: 'Customize pages',
  tabSkills: 'Skills',
  tabConnectors: 'Connectors',
  tabServers: 'MCP servers',
  tabApps: 'App Control',
  loading: 'Loading…',
  retry: 'Try again',
  website: 'Website',
  badName: 'Start the name with a letter and use at most 32 letters, digits and spaces.',
  name: 'Name',
  search: 'Search this page',
  noMatch: 'Nothing here matches "{query}".',
  skillsIntro: 'A skill is a folder of instructions the agent reads when a task calls for it. New sessions see an installed skill.',
  skillInstall: 'Install',
  skillRemove: 'Remove',
  skillInstalled: 'Installed',
  skillOther: 'Installed separately',
  skillBuiltin: 'Built in',
  sitesTitle: 'Sign in to any website',
  sitesIntro: 'Paste a link. A browser window opens with its own profile; sign in there and close it. The agent then uses that signed-in browser when a task needs your account. Your password is never seen or stored by Hack Dev Code.',
  siteUrl: 'Website, such as reddit.com',
  siteAdd: 'Open sign-in',
  siteOpened: 'Sign in to {name} in the browser window that opened, then close that window.',
  siteOpen: 'Sign in again',
  siteRemove: 'Remove',
  siteReady: 'Session kept',
  sitePlaybook: 'Playbook recorded',
  siteTools: 'Tools: mcp-{id} · Skill: site-{id}',
  connectorsIntro: 'A connector signs in to a service in your browser and lets the agent use it. The sign-in is kept in the credential store.',
  connectorConnect: 'Connect',
  connectorSignIn: 'Sign in',
  connectorDisconnect: 'Disconnect',
  connectorConnected: 'Connected',
  connectorPending: 'Sign-in needed',
  connectorOpened: 'Finish signing in to {name} in the browser window that opened.',
  connectorAddTitle: 'Add a connector by address',
  connectorUrl: 'MCP address, such as https://example.com/mcp',
  connectorAdd: 'Add connector',
  serversIntro: 'An MCP server adds tools to the agent. Turn on one from the directory, or add your own.',
  serverSwitch: 'Use {name}',
  serverCustom: 'Yours',
  serverRemove: 'Remove',
  serverSave: 'Save',
  serverFolders: 'Folders it may open, separated by commas',
  serverAddTitle: 'Add your own server',
  serverCommand: 'Command to start it, or its https address',
  serverAdd: 'Add server',
  pluginsNote: 'Looking for plugins? Open the Plugins page and choose Discover.',
  appsIntro: 'Connect an app installed on this computer and the agent can operate it fully. Hack Dev Code reads the app (its command line, automation interfaces, file types and windows), builds an MCP server for it and checks each tool. Agents use the command line first and the windows only when they must.',
  appMap: 'Open each app once while connecting to map its window',
  appChecking: 'Checking {name}. This can take a minute.',
  appsConnectedTitle: 'Connected apps',
  appsInstalledTitle: 'Installed apps',
  appReady: 'Ready',
  appOff: 'Off',
  appPlaybook: 'Playbook recorded',
  appSwitch: 'Offer {name} to agents',
  appRefresh: 'Check again',
  appRemove: 'Disconnect',
  appCli: 'Command line: {list} ({count} commands)',
  appNoCli: 'No command line',
  appAutomation: 'Automation: {list}',
  appFileTypes: '{count} file types',
  appControls: '{count} window controls mapped',
  appCheckOk: '{name} works',
  appCheckFailed: '{name} failed',
  appTools: 'Tools: mcp-{id} · Skill: app-{id}',
  appListRefresh: 'Read the list again',
  appLoading: 'Reading the installed apps…',
  appNone: 'No installed apps were found on this computer.',
  appConnected: 'Connected',
  appConnect: 'Connect',
  appConnectedNote: 'Connected {name}. Agents load its tools with the group mcp-{id}.',
}
