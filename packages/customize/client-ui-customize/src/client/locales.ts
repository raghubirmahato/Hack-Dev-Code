/** English copy of the Customize settings section. */

/** Dictionary keys of the Customize settings section. */
export type CustomizeLocaleKey =
  | 'nav' | 'title' | 'intro' | 'tabs' | 'tabSkills' | 'tabConnectors' | 'tabServers' | 'tabApps'
  | 'loading' | 'retry' | 'dismiss' | 'close' | 'cancel' | 'copy' | 'copied' | 'errorFallback'
  | 'website' | 'badName' | 'name' | 'search' | 'noMatch'
  | 'skillsIntro' | 'skillsCount' | 'skillsCountOne' | 'skillInstall' | 'skillRemove' | 'skillInstalled' | 'skillOther' | 'skillBuiltin'
  | 'sitesTitle' | 'sitesIntro' | 'siteUrl' | 'siteAdd' | 'siteOpened' | 'siteOpen' | 'siteRemove' | 'siteReady'
  | 'sitePlaybook' | 'siteTools' | 'siteProfileTitle' | 'siteProfileHint' | 'siteProfileChoose' | 'siteProfileRefresh'
  | 'siteProfileRefreshing' | 'siteProfileLoading' | 'siteProfileLoadFailed' | 'siteProfileEmpty' | 'siteProfileNoEmail'
  | 'siteProfileRunning' | 'siteProfileRunningHint' | 'siteProfileDedicated' | 'siteProfileDedicatedHint'
  | 'siteProfileDedicatedInitial'
  | 'siteProfileSourceChrome' | 'siteProfileSourceChromium' | 'siteProfileSourceEdge' | 'siteProfileRequired'
  | 'siteProfileRemoved' | 'siteProfileBound' | 'siteProfileForSite' | 'siteProfileChange'
  | 'connectorsIntro' | 'connectorsCount' | 'connectorsCountOne' | 'connectorConnect' | 'connectorSignIn' | 'connectorDisconnect' | 'connectorConnected'
  | 'connectorPending' | 'connectorOpened' | 'connectorAddTitle' | 'connectorUrl' | 'connectorAdd'
  | 'connectorOauthToggle' | 'connectorOauthHint' | 'connectorClientId' | 'connectorClientSecret'
  | 'connectorClientIdRequired'
  | 'serversIntro' | 'serversCount' | 'serversCountOne' | 'serverSwitch' | 'serverCustom' | 'serverRemove' | 'serverSave' | 'serverFolders'
  | 'serverAddTitle' | 'serverCommand' | 'serverAdd' | 'pluginsNote' | 'listShowingCount'
  | 'appsIntro' | 'appsConnectedTitle' | 'appsInstalledTitle' | 'appsCount' | 'appsCountOne' | 'appsShowingCount'
  | 'appShowMore' | 'appReady' | 'appOff' | 'appStatusChecking' | 'appStatusLimited' | 'appStatusUnavailable'
  | 'appPlaybook' | 'appSwitch' | 'appRefresh' | 'appReconnect' | 'appNeedsReconnect' | 'appRemove'
  | 'appConnect' | 'appRecheckAndMap'
  | 'appModeCli' | 'appModeHybrid' | 'appModeGui' | 'appRecipes' | 'appRecipesOne' | 'appIssues' | 'appIssuesOne'
  | 'appUpdatedTo' | 'appUpdate' | 'appStartingAgent' | 'appImproveNote' | 'appOpenSession' | 'appBuildFailed'
  | 'appBuildingBuild' | 'appBuildingImprove' | 'appBuildingUpdate' | 'appBuildQueued' | 'appIssueLine' | 'appIssueReported'
  | 'appConnecting' | 'appUpdating' | 'appDisconnecting' | 'appRefreshing'
  | 'appCli' | 'appCliOne' | 'appCliNoCommands' | 'appNoCli' | 'appAutomation' | 'appAutomationMore'
  | 'appFileTypes' | 'appFileTypesOne' | 'appControls' | 'appControlsOne'
  | 'appCheckOk' | 'appCheckFailed' | 'appCheckStart' | 'appCheckInfo' | 'appCheckCli' | 'appCheckLaunch'
  | 'appCheckWindows' | 'appCheckUiTree' | 'appCheckClose'
  | 'appKindDesktop' | 'appKindStore' | 'appKindFlatpak' | 'appKindSnap'
  | 'appTools' | 'appServerLabel' | 'appDetailsShow' | 'appDetailsHide'
  | 'appListRefresh' | 'appLoading' | 'appNone' | 'appNoInstalledMatch' | 'appConnected'
  | 'appConnectedNote' | 'appRecheckedNote' | 'appDisconnectedNote'
  | 'appModeCliTitle' | 'appModeCliHint'
  | 'appRecheckModalTitle' | 'appReconnectModalTitle' | 'appRecheckMappedNote' | 'appRecheckMappedNoteOne'
  | 'appRecheckMapTitle' | 'appRecheckMapHint'
  | 'appDisconnectModalTitle' | 'appDisconnectWarning' | 'appDisconnectPlaybookWarning' | 'appDisconnectPauseHint'

/** English dictionary. */
export const en = {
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
  dismiss: 'Dismiss',
  close: 'Close',
  cancel: 'Cancel',
  copy: 'Copy',
  copied: 'Copied',
  errorFallback: 'The operation did not finish. Try again.',
  website: 'Website',
  badName: 'Start the name with a letter and use at most 32 letters, digits and spaces.',
  name: 'Name',
  search: 'Search this page',
  noMatch: 'Nothing here matches "{query}".',
  skillsIntro: 'A skill is a folder of instructions the agent reads when a task calls for it. New sessions see an installed skill.',
  skillsCount: '{count} skills',
  skillsCountOne: '1 skill',
  skillInstall: 'Install',
  skillRemove: 'Remove',
  skillInstalled: 'Installed',
  skillOther: 'Installed separately',
  skillBuiltin: 'Built in',
  sitesTitle: 'Sign in to any website',
  sitesIntro: 'Choose a Chrome profile or the dedicated isolated profile, then paste a link. A browser window opens; sign in there. '
    + 'The agent then uses that same signed-in browser when a task needs your account, so you can leave the window open. '
    + 'Your password is never seen or stored by Hack Dev Code.',
  siteUrl: 'Website, such as reddit.com',
  siteAdd: 'Open sign-in',
  siteOpened: 'Sign in to {name} in the browser window that opened. You can leave it open: the agent works in the same browser.',
  siteOpen: 'Sign in again',
  siteRemove: 'Remove',
  siteReady: 'Session kept',
  sitePlaybook: 'Playbook recorded',
  siteTools: 'Tools: mcp-{id} · Skill: site-{id}',
  siteProfileTitle: 'Choose a browser profile',
  siteProfileHint: 'Pick the Chrome profile to sign in with, or use a dedicated isolated profile just for Hack Dev Code. '
    + 'No profile is selected by default.',
  siteProfileChoose: 'Browser profile for this sign-in',
  siteProfileRefresh: 'Refresh profiles',
  siteProfileRefreshing: 'Refreshing…',
  siteProfileLoading: 'Looking for Chrome profiles…',
  siteProfileLoadFailed: 'Could not read the Chrome profile list.',
  siteProfileEmpty: 'No Chrome profiles were found. Choose the dedicated isolated profile, or open Chrome once and refresh.',
  siteProfileNoEmail: 'Not signed in',
  siteProfileRunning: 'Running',
  siteProfileRunningHint: 'Chrome is open on this profile. If remote debugging is off, close Chrome before signing in, '
    + 'or choose the dedicated isolated profile.',
  siteProfileDedicated: 'Dedicated isolated profile',
  siteProfileDedicatedInitial: 'D',
  siteProfileDedicatedHint: 'A separate browser profile kept for Hack Dev Code. Nothing from your main Chrome is shared.',
  siteProfileSourceChrome: 'Google Chrome',
  siteProfileSourceChromium: 'Chromium (fallback)',
  siteProfileSourceEdge: 'Microsoft Edge (fallback)',
  siteProfileRequired: 'Choose a Chrome profile or the dedicated isolated profile before opening sign-in.',
  siteProfileRemoved: 'The profile you selected is no longer available. Choose another profile.',
  siteProfileBound: 'Profile: {profile}',
  siteProfileForSite: 'Browser profile for {name}',
  siteProfileChange: 'Change profile',
  connectorsIntro: 'A connector signs in to a service in your browser and lets the agent use it. '
    + 'The sign-in is kept in the credential store.',
  connectorsCount: '{count} connectors',
  connectorsCountOne: '1 connector',
  connectorConnect: 'Connect',
  connectorSignIn: 'Sign in',
  connectorDisconnect: 'Disconnect',
  connectorConnected: 'Connected',
  connectorPending: 'Sign-in needed',
  connectorOpened: 'Finish signing in to {name} in the browser window that opened.',
  connectorAddTitle: 'Add a connector by address',
  connectorUrl: 'MCP address, such as https://example.com/mcp',
  connectorAdd: 'Add connector',
  connectorOauthToggle: 'Use your own OAuth client',
  connectorOauthHint: 'Optional. Only needed if the service does not support automatic OAuth registration; the secret is kept in the credential store and never shown again.',
  connectorClientId: 'Client ID',
  connectorClientSecret: 'Client secret',
  connectorClientIdRequired: 'Enter a Client ID when providing a Client secret.',
  serversIntro: 'An MCP server adds tools to the agent. Turn on one from the directory, or add your own.',
  serversCount: '{count} servers',
  serversCountOne: '1 server',
  serverSwitch: 'Use {name}',
  serverCustom: 'Yours',
  serverRemove: 'Remove',
  serverSave: 'Save',
  serverFolders: 'Folders it may open, separated by commas',
  serverAddTitle: 'Add your own server',
  serverCommand: 'Command to start it, or its https address',
  serverAdd: 'Add server',
  pluginsNote: 'Looking for plugins? Open the Plugins page and choose Discover.',
  listShowingCount: 'Showing {shown} of {total}',
  appsIntro: 'Connect an app installed on this computer and agents can operate it. '
    + 'Hack Dev Code reads the app (its command line, automation interfaces, file types and windows), works out whether '
    + 'it is controlled through its command line, its windows or both, builds an MCP server for it and checks each tool. '
    + 'An agent session then builds and tests the app\'s own operations and a guide, which become part of its tools and skill. '
    + 'Problems agents hit later show on the card; Update has an agent fix them, and an app update is re-checked on its own.',
  appsConnectedTitle: 'Connected apps',
  appsInstalledTitle: 'Installed apps',
  appsCount: '{count} apps',
  appsCountOne: '1 app',
  appsShowingCount: 'Showing {shown} of {total}',
  appShowMore: 'Show more ({remaining} remaining)',
  appReady: 'Ready',
  appOff: 'Off',
  appStatusChecking: 'Checking…',
  appStatusLimited: 'Limited',
  appStatusUnavailable: 'Unavailable',
  appPlaybook: 'Playbook recorded',
  appSwitch: 'Offer {name} to agents',
  appRefresh: 'Check again',
  appReconnect: 'Reconnect',
  appNeedsReconnect: 'Needs reconnect',
  appRemove: 'Disconnect',
  appConnect: 'Connect',
  appRecheckAndMap: 'Check and map window',
  appModeCli: 'Command line',
  appModeHybrid: 'Command line + windows',
  appModeGui: 'Windows',
  appRecipes: '{count} tested operations',
  appRecipesOne: '1 tested operation',
  appIssues: '{count} problems reported',
  appIssuesOne: '1 problem reported',
  appUpdatedTo: 'Updated to {version}',
  appUpdate: 'Update',
  appStartingAgent: 'Starting an agent…',
  appImproveNote: 'An agent is working on the tools of {name}. Open its session from the card to follow it.',
  appOpenSession: 'Open session',
  appBuildFailed: 'The agent stopped before saving: {note}',
  appBuildingBuild: 'An agent is building and testing its tools…',
  appBuildingImprove: 'An agent is fixing reported problems and improving its tools…',
  appBuildingUpdate: 'An agent is re-checking its tools for the new version…',
  appBuildQueued: 'Waiting for other apps\' builds to finish…',
  appIssueLine: 'Problem with {tool}: {error}',
  appIssueReported: 'its tools (reported by an agent)',
  appConnecting: 'Connecting…',
  appUpdating: 'Updating…',
  appDisconnecting: 'Disconnecting…',
  appRefreshing: 'Refreshing…',
  appCli: 'Command line: {list} ({count} commands)',
  appCliOne: 'Command line: {list} (1 command)',
  appCliNoCommands: 'Command line: {list}',
  appNoCli: 'No command line',
  appAutomation: 'Automation: {list}',
  appAutomationMore: 'Automation: {list} (+{more} more)',
  appFileTypes: '{count} file types',
  appFileTypesOne: '1 file type',
  appControls: '{count} window controls mapped',
  appControlsOne: '1 window control mapped',
  appCheckOk: '{name} works',
  appCheckFailed: '{name} failed',
  appCheckStart: 'Server start',
  appCheckInfo: 'App info',
  appCheckCli: 'Command line',
  appCheckLaunch: 'Window launch',
  appCheckWindows: 'Window list',
  appCheckUiTree: 'Window controls',
  appCheckClose: 'Window close',
  appKindDesktop: 'Desktop',
  appKindStore: 'Store',
  appKindFlatpak: 'Flatpak',
  appKindSnap: 'Snap',
  appTools: 'Tools: mcp-{id} · Skill: app-{id}',
  appServerLabel: 'MCP server',
  appDetailsShow: 'Show details',
  appDetailsHide: 'Hide details',
  appListRefresh: 'Read the list again',
  appLoading: 'Reading the installed apps…',
  appNone: 'No installed apps were found on this computer.',
  appNoInstalledMatch: 'No installed apps match "{query}".',
  appConnected: 'Connected',
  appConnectedNote: 'Connected {name}. Agents load its tools with the group mcp-{id}; an agent is now building and testing its own operations.',
  appRecheckedNote: 'Checked {name} again.',
  appDisconnectedNote: 'Disconnected {name}.',
  appModeCliTitle: 'Command line and interfaces only',
  appModeCliHint: 'Reads help, file types and automation interfaces without opening the app.',
  appRecheckModalTitle: 'Check {name} again',
  appReconnectModalTitle: 'Reconnect {name}',
  appRecheckMappedNote: 'This app currently has {count} mapped window controls. '
    + 'Choose whether to check only its command line or open it once to remap its window.',
  appRecheckMappedNoteOne: 'This app currently has 1 mapped window control. '
    + 'Choose whether to check only its command line or open it once to remap its window.',
  appRecheckMapTitle: 'Open once and remap main window',
  appRecheckMapHint: 'Opens the app once on this desktop to rebuild its window map, then closes it.',
  appDisconnectModalTitle: 'Disconnect {name}',
  appDisconnectWarning: 'This removes the generated MCP server and profile for {name}.',
  appDisconnectPlaybookWarning: 'This will also permanently delete its recorded playbook.',
  appDisconnectPauseHint: 'To stop offering this app to agents without deleting its setup, turn off its switch instead.',
}
