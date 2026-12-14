/** `sessionPanel` namespace dictionaries. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'sessionPanel'
/** Every key of the `sessionPanel` namespace. */
export type SessionPanelKey = keyof typeof en

/** English dictionary, key-identical to the Chinese source of truth. */
export const en = {
  'panel.name': 'Session panel',
  'toggle.show': 'Show session panel',
  'toggle.hide': 'Hide session panel',
  'toggle.unavailable': 'Switch to the Chat view to show the session panel',
  'section.environment': 'Environment',
  'project.label': 'Working folder',
  'project.actions': 'Working folder actions',
  'island.separator': ', ',
  'island.part': '{title} {count}',
  'activity.badge.total': '{count} total',
  'activity.status.running': 'Running',
  'activity.status.attention': 'Action required',
  'activity.status.waiting': 'Waiting',
  'activity.status.done': 'Done',
  'activity.status.failed': 'Failed',
  'activity.status.canceled': 'Canceled',
  'activity.status.inactive': 'Inactive',
  'activity.fold.more': 'Expand',
  'activity.fold.less': 'Collapse',
  'activity.fold.name': '{label} ({section})',
  'activity.stop': 'Stop',
  'activity.stop.aria': 'Stop {label}',
  'activity.stop.confirm': 'Click again to stop',
  'activity.stop.stopping': 'Stopping',
  'activity.stop.failed': 'Could not stop',
  'activity.duration.seconds': '{seconds}s',
  'activity.duration.minutes': '{minutes}m {seconds}s',
  'activity.duration.hours': '{hours}h {minutes}m',
  'activity.duration.days': '{days}d {hours}h',
  'activity.relative.now': 'now',
  'activity.relative.minutes': '{n}m ago',
  'activity.relative.hours': '{n}h ago',
  'activity.relative.days': '{n}d ago',
  'activity.relative.months': '{n}mo ago',
  'activity.relative.years': '{n}y ago',
  'activity.tokens.thousand': '{value}K',
  'activity.tokens.million': '{value}M',
  'activity.tokens.total': '{value} tok',
}
