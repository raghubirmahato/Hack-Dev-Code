/** `settings.learning` locale dictionary keys and bundled English strings. */

/** English copy for the Settings Learning page. */
export const en = {
  'title': 'Learning',
  'intro': 'Review recurring issues the agent noticed and reusable playbooks stored from past tasks.',
  'refresh': 'Refresh',
  'loading': 'Loading learning records',
  'pitfalls.title': 'Known pitfalls',
  'pitfalls.empty': 'No open known pitfalls. Recurring tool errors and voice corrections appear here.',
  'pitfalls.unavailable': 'Feedback mining is not enabled on this Host.',
  'pitfalls.action': 'Suggested fix: {action}',
  'pitfalls.evidence.one': '1 occurrence',
  'pitfalls.evidence.other': '{n} occurrences',
  'pitfalls.resolve': 'Resolve',
  'pitfalls.dismiss': 'Dismiss',
  'playbooks.title': 'Stored playbooks',
  'playbooks.empty': 'No stored playbooks yet. Multi-step procedures saved with memory_store appear here.',
  'playbooks.unavailable': 'Memory store is not enabled on this Host.',
  'playbooks.trigger': 'When: {trigger}',
  'playbooks.outcomes': '{ok} worked · {fail} failed',
  'playbooks.delete': 'Delete',
  'playbooks.confirmDelete': 'Confirm delete',
  'playbooks.cancelDelete': 'Cancel',
  'error.load': 'Could not load learning records. Try refreshing.',
  'error.action': 'Action failed: {message}',
} satisfies Record<string, string>

/** Dictionary key union for `settings.learning`. */
export type LearningSettingsLocaleKey = keyof typeof en
