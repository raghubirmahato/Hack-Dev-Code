/** `job` namespace dictionaries. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'job'
/** English dictionary, key-identical to the Chinese source of truth. */
export const en: Record<JobKey, string> = {
  'list.aria': 'Background jobs',
  'hover.title.bash': 'Bash job',
  'hover.title.pwsh': 'PowerShell job',
  'hover.title.other': '{kind} job',
  'status.running': 'running',
  'status.stopping': 'stopping',
  'status.completed': 'completed',
  'status.killed': 'cancelled',
  'status.failed': 'failed',
  'output.gap': '… earlier output dropped …',
  'output.error': 'live output stream interrupted: {error}',
  'terminal.signal': 'signal {signal}',
  'terminal.exitCode': 'exit {code}',
  'terminal.noExitCode': 'no exit code',
  'terminal.commandLine': 'Command line {n}',
  'terminal.running': 'running',
  'terminal.failed': 'failed',
  'terminal.done': 'done',
  'terminal.copy': 'Copy',
  'terminal.copied': 'Copied',
  'terminal.noOutput': '(no output)',
  'terminal.collapse': 'Collapse',
  'terminal.collapseAria': 'Collapse output',
  'terminal.expand': 'Show {n} more lines',
  'terminal.expandAria': 'Expand {n} collapsed output lines',
}

/** Key domain of the `job` namespace (zh is the source of truth). */
export type JobKey = keyof typeof en
