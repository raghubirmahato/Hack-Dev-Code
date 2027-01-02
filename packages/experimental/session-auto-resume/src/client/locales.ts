/** `sessionAutoResume` namespace dictionaries for the Session recovery card. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'sessionAutoResume'
/** The namespace key union. */
export type SessionAutoResumeKey = keyof typeof en

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'panel.label': 'Session recovery',
  'ask.heading.one': '{count} session was interrupted by a restart',
  'ask.heading.other': '{count} sessions were interrupted by a restart',
  'ask.hint.settled': 'The model in each continued session is told about the restart.',
  'ask.hint.unsettled': 'The app quit soon after it last started, so sessions were not continued automatically. Choose which to continue.',
  'ask.resume': 'Continue selected ({count})',
  'ask.selectAll': 'Select all',
  'ask.bulkHint': 'With this many sessions, you can only continue all or none.',
  'ask.resumeAll': 'Continue all',
  'ask.dismiss': 'Don\'t continue',
  'progress.running': 'Continuing sessions {done}/{total}',
  'progress.done.one': 'Continued {count} session',
  'progress.done.other': 'Continued {count} sessions',
  'progress.partial': '{resumed} of {total} sessions continued, {failed} failed',
  'progress.close': 'Close',
  'earlier.title': 'Restart at {time}',
  'status.queued': 'Waiting',
  'status.resuming': 'Continuing',
  'status.resumed': 'Continued',
  'status.failed': 'Failed',
  'failure.session/agent-busy': 'The session is busy. Try continuing it later.',
  'failure.session/writer-held': 'Another instance of the app is using this session.',
  'failure.SESSION_AUTO_RESUME_UNFLUSHED': 'The continuation message may not have been saved.',
  'failure.other': 'Could not continue: {message}',
  'session.untitled': 'Untitled session',
  'session.open': 'Open session: {title}',
} satisfies Record<SessionAutoResumeKey, string>
