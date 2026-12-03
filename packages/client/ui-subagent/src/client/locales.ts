/** `subagent` namespace dictionaries. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'subagent'

/** English dictionary (the key-set source of truth). */
export const en = {
  'section.title': 'Subagents',
  'indicator.running': 'Subagents running: {count}',
  'progress.completed': '{count} completed',
  'progress.active': '{count} in progress',
  'progress.inactive': '{count} not running',
  'progress.external': '{count} external',
  'list.more': 'Show {count} more',
  'list.less': 'Show less',
  'list.foldName': '{label} (subagents)',
  'duration.seconds': '{seconds}s',
  'duration.minutes': '{minutes}m {seconds}s',
  'duration.hours': '{hours}h {minutes}m {seconds}s',
  'duration.days': '{days}d',
  'duration.daysHours': '{days}d {hours}h',
  'duration.months': '~{months}mo',
  'duration.monthsDays': '~{months}mo {days}d',
  'duration.years': '~{years}y',
  'duration.yearsMonths': '~{years}y {months}mo',
  'duration.exactDays': '{days}d {hours}h {minutes}m {seconds}s',
  'tokens.thousand': '{value}K',
  'tokens.million': '{value}M',
  'tokens.total': '{value} tok',
  'hover.owner': 'Owner: {name}',
  'loading.label': 'Loading subagents…',
  'load.idle': 'Subagents not loaded',
  'load.error': 'Unable to load subagents',
  'retry': 'Retry',
  'mode.external': 'External task',
  'mode.oneShot': 'one-shot',
  'mode.continuable': 'continuable',
  'mode.unknown': 'unknown mode',
  'readonly.unknown.body': 'Read the child session to determine whether it can be continued.',
  'activity.running': 'running',
  'activity.completed': 'completed',
  'activity.inactive': 'not running',
  'branch.collapse': 'Collapse {label} descendants',
  'branch.expand': 'Expand {label} descendants',
  'switcher.aria': 'Switch subagent: {title}',
  'tree.aria': 'Subagent sessions',
  'open.sidebar': 'Open in sidebar',
  'open.floatWindow': 'Open in floating panel',
  'open.sidebar.aria': 'Open {label} in sidebar',
  'sidebar.chat': 'Chat',
  'readonly.oneShot.title': 'One-shot subagent record',
  'readonly.title': 'This subagent is read-only for now',
  'readonly.oneShot.body': 'One-shot tasks do not accept follow-ups; review the full execution record here.',
} satisfies Record<string, string>

/** Key domain of the `subagent` namespace (en is the source of truth). */
export type SubagentKey = keyof typeof en
