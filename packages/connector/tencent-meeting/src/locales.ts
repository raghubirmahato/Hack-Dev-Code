
/** Every key of the Tencent Meeting text. */
export type TencentMeetingTextKey = keyof typeof en

/** English dictionary. */
export const en: Record<TencentMeetingTextKey, string> = {
  'section.title': 'Tencent Meeting account',
  'status.checking': 'Checking connection',
  'status.disconnected': 'Not connected',
  'status.unavailable': 'Cannot confirm sign-in right now',
  'status.connected': 'Connected',
  'step.downloading': 'Downloading the Tencent Meeting skill',
  'step.authorizing': 'Waiting for authorization on the Tencent Meeting page',
  'step.connecting': 'Connecting',
  'step.signing-out': 'Signing out',
  'detail.disconnected': 'Sign in to Tencent Meeting to use meetings, recordings, minutes, meeting reports, and other features in conversations.',
  'detail.unavailable': 'The existing sign-in is kept. Try again later.',
  'detail.missing': 'The Tencent Meeting skill could not be downloaded. Check that this computer can reach GitHub, then retry.',
  'detail.connected': 'Ask the agent to use Tencent Meeting directly in a conversation.',
  'detail.connectedAs': 'Signed in as {name}. Ask the agent to use Tencent Meeting directly in a conversation.',
  'detail.authorizing': 'Confirm the authorization on the Tencent Meeting page that opened, then come back here to see the result. If the page did not open, select Open Tencent Meeting page.',
  hint: 'The Tencent Meeting account is shared with tmeet in this computer\'s terminal. Turning the plugin off does not sign it out.',
  failed: 'The action did not finish. Try again.',
  'action.connect': 'Connect Tencent Meeting',
  'action.open': 'Open Tencent Meeting page',
  'action.cancel': 'Cancel',
  'action.signOut': 'Sign out',
  'action.retry': 'Retry',
  'badge.connected': 'Connected',
  'badge.disconnected': 'Not connected',
  'badge.connecting': 'Connecting',
  'badge.unavailable': 'Unconfirmed',
  'signOut.title': 'Sign out of Tencent Meeting?',
  'signOut.body': 'This signs out tmeet, including tmeet in this computer\'s terminal.',
  'activation.title': 'Connect your Tencent Meeting account',
  'activation.body': 'The Tencent Meeting plugin is on. Connect your Tencent Meeting account to use it in conversations.',
  'notice.connected': 'Tencent Meeting connected',
  'notice.signed-out': 'Signed out of Tencent Meeting',
}
/** The dictionary of every shipped language. */
export const dictionaries = { zh, en, ja, es, fr, de, ru, pt }
