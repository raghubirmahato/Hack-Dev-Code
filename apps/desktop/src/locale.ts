/** Typed shell copy for every shipped language owned by the Electron shell. */

export const en = {
  cliCommandMenu: 'Manage dsh Command…',
  cliCommandTitle: 'Manage dsh Command',
  cliCommandAppImage: 'AppImage: {path}\n\nIf you move or rename the AppImage, launch it once from its new location.',
  cliCommandImageConflict: 'Cannot install the dsh command',
  cliCommandMoveImage: 'The AppImage is at ~/.local/bin/dsh. Move or rename it, then reopen the app.',
  cliCommandRegistration: 'The app launcher is unavailable.',
  cliCommandRestoreEntry: 'Restart the app and try again.',
  cliCommandEntryOccupied: 'The launcher path is occupied. Check {path}.',
  cliCommandPathHint: 'If dsh is not found, add ~/.local/bin to PATH.',
  cliCommandLocation: 'Install location: {path}',
  cliCommandSelected: 'Current dsh command: {path}',
  cliCommandTarget: 'Current launcher target: {path}',
  cliCommandShadowed: 'Another dsh takes precedence. Adjust your PATH or use the full installation path shown above.',
  cliCommandSelectionUnknown: 'Your shell command could not be verified. An alias or another dsh installation may take precedence.',
  cliCommandInstalled: 'The dsh command is installed.',
  cliCommandNotInstalled: 'Add the dsh command to your terminal.',
  cliCommandBroken: 'The dsh command needs repair.',
  cliCommandInstall: 'Install',
  cliCommandRepair: 'Repair',
  cliCommandRemove: 'Remove',
  cliCommandClose: 'Close',
  cliCommandSwitch: 'Switch to the dsh command included with this app?',
  cliCommandPreserve: 'An existing command will be preserved. Other installations and shell startup files will not be changed.',
  cliCommandContinue: 'Continue',
  cliCommandInstallApp: 'Install Desktop in your Applications folder before managing the dsh command.',
  cliCommandUpdating: 'An update is being installed. Manage the command after installation finishes.',
  cliCommandNewTerminal: 'Open a new terminal and run dsh --version.',
  cliCommandRemoved: 'dsh command registration removed.',
  cliCommandPreviousRestored: 'The previous launcher has been restored.',
  cliCommandOtherKept: 'Other command installations have been left in place.',
  cliCommandBackupKept: 'A previous launcher is preserved at: {path}',
  cliCommandChanged: 'The command or PATH changed while this dialog was open. Open Manage dsh Command again to review the current state.',
  cliCommandOwnershipError: 'The command registration or backup changed. No unrelated command was removed.',
  cliCommandFailed: 'The command could not be updated. Check that the application is installed and the destination is writable, then retry.',
  application: 'Application',
  fileMenu: 'File',
  minimizeWindow: 'Minimize',
  toggleMaximize: 'Maximize or restore',
  closeWindow: 'Close',
  closePage: 'Close Page or Window',
  aboutMenu: 'About Hack Dev Code',
  settingsMenu: 'Settings…',
  aboutProduct: 'Hack Dev Code',
  aboutVersion: 'Version V{version}',
  hideApplication: 'Hide Hack Dev Code',
  hideOtherApplications: 'Hide Others',
  showAllApplications: 'Show All',
  substitutionsMenu: 'Substitutions',
  speechMenu: 'Speech',
  quitApplication: 'Quit Hack Dev Code',
  openApplication: 'Open Hack Dev Code',
  quit: 'Quit',
  cancel: 'Cancel',
  quitTitle: 'Quit Hack Dev Code?',
  quitActiveTasks: 'Running tasks will be interrupted.',
  quitScheduledTasks: 'Scheduled tasks will not run while the app is closed.',
  quitActiveAndScheduledTasks: 'Running tasks will be interrupted, and scheduled tasks will not run while the app is closed.',
  backgroundNoticeBody: 'Running tasks will continue. You can reopen the window from the system tray.',
  backgroundNoticeConfirm: 'Confirm',
  edit: 'Edit',
  menuBar: 'Application menu',
  delete: 'Delete',
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'Select All',
  startupFailed: 'Hack Dev Code is unavailable',
  fatalSummary: 'The application could not start or stopped unexpectedly.',
  startupAddressInUse: 'Another DSH instance (such as dsh web or the desktop app) is running. They cannot start at the same time. Quit the other running DSH instance, then restart.',
  diagnosticTruncated: '… Error details shortened.',
  reportWrittenTo: 'Diagnostic report: {path}',
  getDiagnosticReport: 'Get diagnostic report',
  reportPending: 'The diagnostic report is still being saved. Choose Get diagnostic report to check again.',
  reportUnavailable: 'The diagnostic report could not be saved. You can provide a screenshot of this dialog when requesting support.',
  reportShareHint: 'The report location has been opened. Attach the selected file to your support ticket.',
  reportRevealFailed: 'The report location could not be opened. Use the path below to find the file.',
  startupReinstallAdvice: 'If application files are missing or damaged, close the application and reinstall it. Your tasks are stored separately.',
  exitApplication: 'Exit',
  restartApplication: 'Restart',
  recoveryOperationFailed: 'The recovery operation failed',
  disableThirdPartyPlugins: 'Disable third-party plugins, back up profile patch, and restart',
  credentialsInvalidSummary: 'The saved credentials file is invalid, so the application cannot start.',
  credentialsFile: 'File: {path}',
  credentialsReason: 'Reason: {reason}',
  credentialsReasonSyntax: 'syntax error near line {line}, column {column}',
  credentialsReasonVersion: 'the file version is not one this application reads; a newer version may have written it',
  credentialsReasonEntry: 'the entry {key} under {section} is not valid',
  credentialsReasonEntryAt: 'the name of the entry at line {line} under {section} is not valid',
  credentialsReasonContent: 'the content is not in the credentials file format',
  credentialsRecoveryAdvice: 'Reset credentials and set them up again, or exit, fix the file, and open the application again. Your tasks are not affected.',
  showCredentialsFile: 'Show credentials file',
  credentialsRevealFailed: 'The file location could not be opened. Use the path below to find the file.',
  resetCredentials: 'Reset and restart',
  resetCredentialsTitle: 'Reset credentials',
  resetCredentialsQuestion: 'Reset saved credentials and restart?',
  resetCredentialsDetail: 'The current file is renamed to a backup whose name starts with {name}.bak- and kept in the same folder. Nothing is deleted.\n\nAfter the restart, sign in again and re-enter the API key for each model provider.\n\nTasks, sessions, and other settings are not affected.',
  resetCredentialsConfirm: 'Confirm',
  retryCredentialsReset: 'Retry',
  welcomeTitle: 'Hack Dev Code',
  welcomeBrand: 'Hack Dev Code',
  welcomeTaglineBefore: 'Welcome to ',
  welcomeTaglineBrand: 'Hack Dev Code',
  welcomeTaglineAfter: '',
  welcomeDescription: 'Build potential. Explore intelligence.',
  welcomeAuthStarting: 'Opening sign in…',
  welcomeAuthWaiting: 'Browser didn’t open automatically?',
  welcomeAuthWaitingDescription: 'Copy the sign-in link and open it in your browser to sign in.',
  welcomeAuthExchanging: 'Completing sign in…',
  welcomeAuthExpired: 'Sign in timed out',
  welcomeAuthExpiredDescription: 'Sign in again to continue',
  welcomeAuthFailed: 'Could not complete sign in. Please try again.',
  welcomeAuthCopyLink: 'Copy sign-in link',
  welcomeAuthCopied: 'Copied',
  welcomeAuthCopyFailed: 'Could not copy. Try again.',
  welcomeAuthCancel: 'Cancel',
  welcomeAuthRetry: 'Sign in again',
  welcomeSignIn: 'Sign in',
  welcomeApiKey: 'Add API Key',
  welcomeKeyTitle: 'Add an API key to get started',
  welcomeKeyDescription: 'Configure official DeepSeek models to start using Harness',
  welcomeKeyPlaceholder: 'Enter API key',
  welcomeKeySave: 'Save and continue',
  welcomeKeyLater: 'Set up later',
  welcomeKeyBack: 'Back to sign in',
  welcomeSessionExpired: 'You have signed out of your account, please log in again.',
  welcomeCredentialsReset: 'Credentials were reset. Sign in or add an API key to continue.',
  welcomeKeyBlank: 'Enter an API key.',
  welcomeKeyInvalid: 'Enter the API key itself, without quotes, spaces, or an environment-variable assignment.',
  welcomeKeyFailed: 'Could not save the API key. Please try again.',
  welcomeContinueFailed: 'Could not open the workspace. Please try again.',
  checkUpdatesMenu: 'Check for Updates…',
  reloadPageMenu: 'Reload Page',
  toggleDevToolsMenu: 'Developer tools',
  restartAppHostMenu: 'Restart App and Host',
  updateConfigurationFailed: 'Update settings could not be applied. Fix the configuration file and restart, or select an update channel in Settings.',
  updateConfigurationRead: 'Settings file error; updates are paused',
  updateConfigurationFormat: 'Settings file error; updates are paused',
  updateConfigurationChannel: 'Settings file error; updates are paused',
  updateConfigurationCleanup: 'Updates paused: cannot discard previous update; restart the app',
  updateReloadSettings: 'Reload settings',
  updateConfigurationDetails: 'Review settings',
  updateShowSettingsFile: 'Show settings file',
  updateCheckFailedTitle: 'Update Check Failed',
  updateCheckFailed: 'Could not check for updates. Please try again later.',
  updateDownloadFailed: 'Could not download the update. Please try again.',
  updateDownloadSpaceFailed: 'Not enough disk space to download the update. Free up space, then retry.',
  updateDownloadPermissionFailed: 'Cannot write the update files. Check the folder permissions and retry.',
  updateDownloadBusyFailed: 'An update file is in use. Close the program using it, then retry.',
  updateInstallFailed: 'Could not install the update. Please try again later.',
  updateCheckNetworkFailed: 'Could not check for updates. Check your connection and try again.',
  updateDownloadNetworkFailed: 'Could not download the update. Check your connection and try again.',
  updateInstallNetworkFailed: 'Could not install the update. Check your connection and try again.',
  unknownError: 'Unknown error',
  updateCheckTitle: 'Check for Updates',
  updateCurrentDetail: 'Current version: {version}',
  updateCurrent: 'You’re up to date!',
  updateChecking: 'Checking for updates…',
  updateDownload: 'Download update',
  updateDownloadedTitle: 'Version {version} is ready to install',
  updateDownloadedDetail: 'The app will close during the update and reopen automatically when it is complete.',
  updateDownloadedDetailWindows: 'The app will close temporarily during the update and reopen automatically when it is complete.\n\nThe update may take some time. Please wait and do not launch the app again during installation.',
  updateClose: 'Close',
  updateAcknowledge: 'OK',
  updateLater: 'Update later',
  updateDownloadInProgress: 'Downloading update',
  updateDownloadDetail: 'The update is downloading in the background. You can continue using the app.',
  updateDownloading: 'Downloading {percent}%…',
  updateVerifying: 'Verifying update files…',
  updateInstalling: 'Preparing to restart…',
  updateRetry: 'Retry update',
  updateActiveTasks: 'Sessions in progress',
  updateActiveTasksDetail: 'Updating will interrupt ongoing sessions and restart the app. Continue?',
  updateStopTasks: 'Interrupt sessions and update',
  updateBackgroundTasks: 'Background tasks still running',
  updateBackgroundTasksDetail: 'Updating will stop background tasks and restart the app. Continue?',
  updateContinue: 'Continue update',
  updateTasksUnavailable: 'Task status is unavailable. Try updating again when the workspace is ready.',
  updateFullscreenTimeout: 'Could not exit fullscreen. Exit fullscreen, then retry the update.',
  updateStopFailed: 'Could not safely stop the tasks. The update has not been installed. Please try again later.',
  updateTechnicalDetails: 'View technical details',
  updateTitle: 'Hack Dev Code Update',
  updateAvailable: 'New version available: {version}',
  updateDetail: 'Once the download is complete, you can install the update and restart the app.',
  installAndRestart: 'Install and Restart',
  later: 'Later',
  updateFailedTitle: 'Update Failed',
  mandatoryTitle: 'Update to continue',
  mandatoryDetail: 'This version is no longer supported. Update to continue. Tasks in progress will keep running until you confirm installation and restart.',
  mandatoryUnavailable: 'Could not check update requirements. Please try again later.',
  policyLoginTitle: 'Sign in to the test environment',
  policyLoginRequired: 'Sign in with Feishu to check update requirements for this test build. Signing in will not download or install an update.',
  policyLogin: 'Sign in with Feishu',
  policyLoginFailed: 'Feishu sign-in did not complete. Please try again.',
  policyLoginLoading: 'Loading sign-in page…',
  mandatoryNoRelease: 'No compatible update was found. Check again or contact support.',
  mandatoryRefresh: 'Check again',
  mandatoryPage: 'Download from the official website',
  mandatoryCopy: 'Copy download link',
  mandatoryPageFailed: 'Could not open the official download page. Copy the link and open it in your browser.',
  mandatoryViewDownload: 'Open download page',
  mandatoryViewPageFailed: 'Could not open the download page. Please try again.',
  mandatoryActionFailed: 'The action failed. Please try again. You can use the app again after the update is complete.',
  mandatoryReady: 'Update ready',
  mandatoryVersion: 'New version: {version}',
  mandatoryReadyDetail: 'The app will close during the update and reopen automatically when it is complete.',
  mandatoryDeferred: 'Tasks in progress will keep running. Complete the update before using the app again.',
  mandatoryContinue: 'Continue update',
  mandatoryInspecting: 'Checking tasks…',
  mandatoryStopping: 'Stopping tasks…',
  mandatoryRestarting: 'The app will restart shortly. Please wait.',
  mandatoryDownloadFailed: 'The update files could not be downloaded or prepared. Please retry.',
  mandatoryInstallFailed: 'The update has not been installed. Check the tasks again and retry.',
  mandatoryOpenHelp: 'Page didn’t open?',
  mandatoryReopen: 'Open the official download page again',
  mandatoryCopied: 'Link copied',
  mandatoryCopyFailed: 'Could not copy the link. Select and copy it below.',
  mandatoryAddress: 'Download link',
  mandatoryNotification: 'Return to the application to confirm installation and restart.',
} as const

/** Every Desktop locale supplies the complete English key set. */
export type DesktopMessages = { readonly [Key in keyof typeof en]: string }
const dictionaries = { en, zh, ja, es, fr, de, ru, pt }

/** Locale payload exposed to the Desktop-owned renderer. */
export interface DesktopLocale {
  readonly id: 'en' | 'zh-CN' | 'ja' | 'es' | 'fr' | 'de' | 'ru' | 'pt'
  readonly messages: DesktopMessages
}

/** Resolve Electron's locale to one shipped Desktop dictionary. */
export function resolveDesktopLocale(locale: string): DesktopLocale {
  const primary = locale.toLowerCase().split('-')[0]
  if (primary !== undefined && Object.hasOwn(dictionaries, primary)) {
    const id = primary as keyof typeof dictionaries
    return { id: id === 'zh' ? 'zh-CN' : id, messages: dictionaries[id] }
  }
  return { id: 'en', messages: en }
}

/**
 * Choose a built-in dictionary from the shared preference, then ordered OS languages.
 * @param preference - explicit locale.preference, or null when no language was selected.
 * @param languages - operating-system languages in preference order.
 * @returns the supported dictionary, falling back to English.
 */
export function resolveDesktopStartupLocale(preference: string | null, languages: readonly string[]): DesktopLocale {
  const selected = preference?.toLowerCase()
  if (selected !== undefined && Object.hasOwn(dictionaries, selected)) return resolveDesktopLocale(selected)
  for (const language of languages) {
    const primary = language.toLowerCase().split('-')[0]
    if (primary !== undefined && Object.hasOwn(dictionaries, primary)) return resolveDesktopLocale(primary)
  }
  return resolveDesktopLocale('en')
}

/** Replace named placeholders in one locale-owned message. */
export function formatDesktopMessage(
  message: string,
  values: Readonly<Record<string, string>>,
): string {
  return message.replaceAll(/\{([^{}]+)\}/gu, (placeholder, key: string) => values[key] ?? placeholder)
}

/**
 * Select localized copy for an ordinary downloaded-update confirmation.
 * @param messages - Selected Desktop dictionary.
 * @param version - Prepared update version, including any prerelease suffix.
 * @param platform - Operating system presenting the confirmation.
 * @returns The versioned title and installation guidance.
 */
export function desktopUpdateReadyConfirmation(
  messages: DesktopMessages,
  version: string,
  platform: string,
): { message: string; detail: string } {
  return {
    message: formatDesktopMessage(messages.updateDownloadedTitle, { version }),
    detail: platform === 'win32' ? messages.updateDownloadedDetailWindows : messages.updateDownloadedDetail,
  }
}

/**
 * @param messages - Shell translations shared by both update prompts.
 * @param work - Host inspection result, with sessions taking precedence.
 * @returns The interruption warning, or undefined for the normal restart prompt.
 */
export function desktopUpdateWarning(messages: DesktopMessages, work: 'session' | 'background' | null) {
  if (work === null) return undefined
  if (work === 'background') {
    return { message: messages.updateBackgroundTasks, detail: messages.updateBackgroundTasksDetail, primary: messages.updateContinue }
  }
  return { message: messages.updateActiveTasks, detail: messages.updateActiveTasksDetail, primary: messages.updateStopTasks }
}
