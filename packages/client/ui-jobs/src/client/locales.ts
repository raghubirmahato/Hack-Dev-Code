/** `job` namespace dictionaries. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'job'

/** Key domain of the `job` namespace (English is the source of truth). */
export type JobKey = keyof typeof en

/** English dictionary (the key-set source of truth). */
export const en = {
  'list.aria': 'Background jobs',
  'indicator.running': 'Background jobs running: {count}',
  'section.settledCount': 'Finished {count}',
  'section.clear': 'Clear',
  'live.more': 'Show {count} more running',
  'live.foldName': '{label} (running background jobs)',
  'settled.more': 'Show {count} more finished',
  'settled.foldName': '{label} (finished background jobs)',
  'fold.less': 'Show less',
  'row.expandAria': 'Show live output of {label}',
  'row.collapseAria': 'Hide live output of {label}',
  'kill.stop': 'Stop task',
  'kill.stopAria': 'Stop task {label}',
  'kill.confirm': 'Click again to confirm',
  'kill.confirmAction': 'Confirm stop',
  'kill.failed': 'Stop failed',
  'status.running': 'running',
  'status.stopping': 'stopping',
  'status.completed': 'completed',
  'status.killed': 'cancelled',
  'status.failed': 'failed',
  'duration.seconds': '{seconds}s',
  'duration.minutes': '{minutes}m {seconds}s',
  'duration.hours': '{hours}h {minutes}m',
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
} satisfies Record<string, string>
