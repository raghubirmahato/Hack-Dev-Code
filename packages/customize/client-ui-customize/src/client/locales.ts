/** English copy of the Customize settings section. */

/** Dictionary keys of the Customize settings section. */
export type CustomizeLocaleKey =
  | 'nav' | 'title' | 'intro' | 'tabs' | 'tabSkills' | 'tabConnectors' | 'tabServers' | 'tabApps'
  | 'loading' | 'retry' | 'dismiss' | 'close' | 'cancel' | 'copy' | 'copied' | 'errorFallback'
  | 'website' | 'badName' | 'name' | 'search' | 'noMatch'
  | 'skillsIntro' | 'skillsCount' | 'skillsCountOne' | 'skillInstall' | 'skillRemove' | 'skillInstalled' | 'skillOther' | 'skillBuiltin'
  | 'sitesTitle' | 'sitesIntro' | 'siteUrl' | 'siteName' | 'siteNameOptional' | 'siteAdd' | 'siteOpening' | 'siteOpened'
  | 'siteOpen' | 'siteOpenAgain' | 'siteConfirm' | 'siteRename' | 'siteAccount' | 'siteRemove' | 'siteUse' | 'siteOff'
  | 'siteProblem' | 'siteUnconfirmed' | 'siteSignInNeeded' | 'siteSignedIn' | 'sitePlaybook' | 'siteDetails' | 'siteTools'
  | 'siteOwnChrome' | 'siteOwnProfile' | 'siteRemoveTitle' | 'siteRemoveWarning' | 'siteRemovePlaybook' | 'siteRemovePause'
  | 'siteRenameTitle' | 'siteAccountTitle' | 'siteAccountHint'
  | 'connectorsIntro' | 'connectorsCount' | 'connectorsCountOne' | 'connectorConnect' | 'connectorSignIn' | 'connectorDisconnect' | 'connectorConnected'
  | 'connectorPending' | 'connectorOpened' | 'connectorAddTitle' | 'connectorUrl' | 'connectorAdd'
  | 'connectorOauthToggle' | 'connectorOauthHint' | 'connectorClientId' | 'connectorClientSecret'
  | 'connectorClientIdRequired'
  | 'serversIntro' | 'serversCount' | 'serversCountOne' | 'serverSwitch' | 'serverCustom' | 'serverRemove' | 'serverSave' | 'serverFolders'
  | 'serverAddTitle' | 'serverCommand' | 'serverAdd' | 'pluginsNote' | 'listShowingCount'
  | 'connectorsTitle' | 'appsReach' | 'appAdd' | 'appAddHint' | 'appAddPath' | 'appAddName' | 'appNoMatchHint' | 'appBlock' | 'appAllow' | 'appBlocked'
  | 'appBlockedNote' | 'appAllowedNote' | 'appMissing' | 'appMissingHint' | 'appByAgent'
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
  sitesTitle: 'Your websites',
  sitesIntro: 'Paste the address of any website and sign in once in the browser window that opens. Agents then use that same signed-in browser '
    + 'when a task needs your account. Hack Dev Code never sees or stores your password.',
  siteUrl: 'Website, such as reddit.com or 192.168.1.1',
  siteName: 'Website name',
  siteNameOptional: 'Website name (optional)',
  siteAdd: 'Open sign-in',
  siteOpening: 'Opening the browser window…',
  siteOpened: 'Sign in to {name} in the browser window that opened. You can leave it open: agents work in the same browser.',
  siteOpen: 'Sign in',
  siteOpenAgain: 'Sign in again',
  siteConfirm: 'I have signed in',
  siteRename: 'Rename',
  siteAccount: 'Add another account',
  siteRemove: 'Remove',
  siteUse: 'Let agents use {name}',
  siteOff: 'Off',
  siteProblem: 'Not working',
  siteUnconfirmed: 'Sign-in not confirmed',
  siteSignInNeeded: 'Sign-in needed',
  siteSignedIn: 'Signed in',
  sitePlaybook: 'Playbook recorded',
  siteDetails: 'Details',
  siteTools: 'Tools: mcp-{id} · Skill: site-{id}',
  siteOwnChrome: 'This website uses your own Chrome profile "{profile}", which Chrome no longer lets other programs drive.',
  siteOwnProfile: 'Give it its own profile and sign in',
  siteRemoveTitle: 'Remove {name}?',
  siteRemoveWarning: 'The saved sign-in to {name} is deleted from this computer. To use it again, you have to sign in again.',
  siteRemovePlaybook: 'What agents recorded about this website is deleted too.',
  siteRemovePause: 'To only stop agents from using it, turn its switch off instead: the sign-in is kept.',
  siteRenameTitle: 'Rename {name}',
  siteAccountTitle: 'Another account of {name}',
  siteAccountHint: '{name} stays as it is. Name the other account, such as Work; then sign in with it in the window that opens.',
  connectorsTitle: 'Services',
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
  appsIntro: 'Connect an app and agents get tools made for it: its command line, its automation and its windows are read, and an agent '
    + 'builds and tests operations for it. Problems agents meet later show on its card.',
  appsReach: 'Agents can also use other apps on this computer through the desktop tools. Choose Never use for an app they must not open, '
    + 'read or operate. This is a rule for agents, not a lock: a command or a click on the taskbar can still start a program.',
  appAdd: 'Add an app by its path',
  appAddHint: 'For a program that is not in the list, such as a portable app or an AppImage.',
  appAddPath: 'Full path of the program',
  appAddName: 'App name (optional)',
  appNoMatchHint: 'If the program is on this computer, add it by its path.',
  appBlock: 'Never use',
  appAllow: 'Allow again',
  appBlocked: 'Blocked',
  appBlockedNote: 'Agents will not open, read or operate {name} any more.',
  appAllowedNote: 'Agents may use {name} again.',
  appMissing: 'Not found',
  appMissingHint: 'This app is not on this computer any more, or it moved. Disconnect it, or read the list again after installing it.',
  appByAgent: 'Connected by an agent',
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
  appSwitch: 'Offer the tools of {name} to agents',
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
  appDisconnectWarning: 'Agents no longer get the tools of {name}. Connect it again within 30 days and its tested operations come back.',
  appDisconnectPlaybookWarning: 'Its recorded playbook is kept for 30 days too, then deleted.',
  appDisconnectPauseHint: 'To only pause its tools, turn its switch off instead. To keep agents away from the app, choose Never use.',
}
