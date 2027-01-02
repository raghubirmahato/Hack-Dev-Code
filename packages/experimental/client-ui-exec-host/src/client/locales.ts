/**
 * Copy of the sidebar header action "Add a folder on another machine" and its flow, of the host's mark in the New
 * Session workspace control, and of the Session panel's execution-host row.
 */

/** Dictionary namespace owned by this plugin. */
export const NS = 'execHost'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Copy of the header action and its flow, the workspace control's mark, and the Session panel row. */
    execHost: ExecHostLocaleKey
  }
}
/** Every key this plugin translates. */
export type ExecHostLocaleKey = keyof typeof en

/** English dictionary. */
export const en: Record<ExecHostLocaleKey, string> = {
  label: 'This machine',
  tipLocal: 'Tool calls run on this machine',
  tipHost: 'Tool calls run on {host} in {cwd}. The file tree, terminals, and diffs of this window show an empty folder on this machine.',
  tipStale: 'Tool calls run on {handle} in {cwd}. That machine is no longer available.',
  markLabel: 'Runs on {host}',
  unreachable: 'Couldn’t reach {host}. Check that it is running and reachable.',
  connectTitle: 'Connecting to {host}',
  connectFailedTitle: 'Couldn’t connect to {host}',
  connectWaiting: 'Starting connection',
  connectHint: 'The first connection prepares the environment on the machine; this can take a while.',
  connectRetry: 'Retry',
  cancel: 'Cancel',
  connectLogTitle: 'Connection log',
  logWrap: 'Wrap lines',
  logUnwrap: 'Do not wrap lines',
  logCopy: 'Copy',
  logCopied: 'Copied',
  connectFailedBody: 'Check that the machine is available and try again.',
  'stage.connect': 'Connect to the machine',
  'stage.platform': 'Detect the remote environment',
  'stage.node': 'Prepare Node.js',
  'stage.daemon': 'Install the execution service',
  'stage.ripgrep': 'Set up search',
  'stage.start': 'Start the execution service',
  missingDirectory: '{path} is missing or is not a folder. Enter a different path.',
  nodeNotFound: 'Node.js was not found on {host}. Install a supported Node.js version or point the machine’s node option at an executable.',
  nodeUnsupported: 'The Node.js version on {host} is unsupported. Install a supported version or point the machine’s node option at another executable.',
  nodeBootstrapFailed: 'Could not install Node.js on {host}. Check bootstrap.node.version and bootstrap.node.sources, set bootstrap.node.file to a local executable, or point the machine’s node option at Node.js already installed on it.',
  sshDependencyMissing: 'An SSH or Node.js dependency is missing. Check the OpenSSH client on this machine and the Node.js installation on {host}.',
  sshHostKeyUntrusted: 'The SSH host key for {host} is untrusted. Verify the key, then add it to known_hosts or configure hostKeys.',
  daemonIncompatible: 'The daemon on {host} is incompatible. Upgrade the Harness or the daemon so both ends use a compatible version, or choose a different daemon path.',
  bootstrapFailed: 'The daemon could not be installed or started on {host}. Check the SSH connection and permissions for the daemon path, and confirm its folder is writable.',
  directoryReadFailed: 'Couldn’t read {path} on {host}. Check that the machine is reachable and the folder is readable.',
  hostReadFailed: 'Couldn’t read the home folder on {host}. Check that the machine is reachable and the folder is readable.',
  flowTitle: 'Add a folder on another machine',
  flowDescription: 'Choose the machine the folder is on.',
  flowRetry: 'Choose the machine to try again.',
  browserTitle: 'Select a folder on {host}',
  close: 'Close',
  hostUnavailable: 'Couldn’t use {host}. That machine is no longer available.',
  workspaceFailed: 'Couldn’t add {path} on {host} as a workspace. Check that the machine is still available and try again.',
  workspaceLocalFailed: 'Couldn’t create the workspace’s folder on this machine for {path} on {host}. Check that the app can write to its data folder and try again.',
  browserMissing: 'This page has no folder browser, so a folder can’t be chosen here.',
}
