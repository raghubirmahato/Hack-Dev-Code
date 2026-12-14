/** Copy of the New Session execution-host option. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'execHost'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Execution-host option copy. */
    execHost: ExecHostLocaleKey
  }
}
/** Every key the option translates. */
export type ExecHostLocaleKey = keyof typeof en

/** English dictionary. */
export const en = {
  label: 'Local machine',
  current: 'Tool calls run on {host} in {cwd}',
  stale: 'Host no longer available',
  tipLocal: 'Tool calls run on the local machine',
  tipHost: 'Tool calls run on {host} in {cwd}. The file tree, terminals, and diffs in this window keep showing the project on the local machine.',
  tipStale: 'Tool calls run on {handle} in {cwd}. This Host no longer lists that execution host.',
  unreachable: 'Couldn’t reach {host}. Check that it is running and reachable.',
  missingDirectory: '{path} is missing or is not a directory. Enter a different directory path.',
  nodeNotFound: 'Node.js was not found on {host}. Install a supported Node.js version or point the host’s node option at an executable.',
  nodeUnsupported: 'The Node.js version on {host} is unsupported. Install a supported version or point the host’s node option at another executable.',
  nodeBootstrapFailed: 'Could not install Node.js on {host}. Check bootstrap.node.version and bootstrap.node.sources, or set bootstrap.node.file to a local executable for that host.',
  sshDependencyMissing: 'An SSH or Node.js dependency is missing. Check the local OpenSSH client and the Node.js installation on {host}.',
  sshHostKeyUntrusted: 'The SSH host key for {host} is untrusted. Verify the key, then add it to known_hosts or configure hostKeys.',
  daemonIncompatible: 'The execution-host daemon on {host} is incompatible. Upgrade the Harness or the daemon so both ends use a compatible version, or choose a different daemon path.',
  bootstrapFailed: 'The execution-host daemon could not be installed or started on {host}. Check the SSH connection and permissions for the daemon path, and confirm its directory is writable.',
  directoryReadFailed: 'Couldn’t read {path} on {host}. Check that the execution host is reachable and the directory is readable.',
  hostReadFailed: 'Couldn’t read the home directory on {host}. Check that the execution host is reachable and the directory is readable.',
  switchFailed: 'Couldn’t use {host}. Check that the execution host is still available and try again.',
  localFailed: 'Couldn’t return to the local machine. Try again.',
  localUnavailable: 'Couldn’t return to the local machine. This Host can’t record where tool calls run.',
  refusedUse: 'Couldn’t use {host}, and this Session can’t change where its tool calls run. Start a new Session to choose an execution host.',
  refusedLocal: 'Couldn’t return to the local machine. This Session can’t change where its tool calls run. Start a new Session.',
  invalidSelection: 'Couldn’t use {host}. That execution host or directory is no longer available; reopen the menu and choose again.',
  aliasConflict: 'Couldn’t use {host}. An execution host name conflicts with the local machine alias; change the host configuration.',
}
