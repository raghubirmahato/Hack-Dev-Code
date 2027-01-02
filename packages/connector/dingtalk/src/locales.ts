
/** Every key of the DingTalk text. */
export type DingtalkTextKey = keyof typeof en

/** English dictionary. */
export const en: Record<DingtalkTextKey, string> = {
  'section.title': 'DingTalk account',
  'status.checking': 'Checking connection',
  'status.disconnected': 'Not connected',
  'status.unavailable': 'Cannot confirm sign-in right now',
  'status.connected': 'Connected',
  'step.downloading': 'Downloading dws and its skills',
  'step.authorizing': 'Waiting for authorization on the DingTalk page',
  'step.connecting': 'Connecting',
  'step.signing-out': 'Signing out',
  'detail.disconnected': 'Sign in with a DingTalk account that belongs to an organization to use calendar, to-dos, docs, AI tables, group chats, contacts, and more in conversations. An organization admin must first turn on CLI access in the DingTalk developer console; until then, you can request it on the authorization page.',
  'detail.unavailable': 'The existing sign-in is kept. Try again later.',
  'detail.missing': 'dws or its skills could not be downloaded. Check the network or proxy, then retry.',
  'detail.connected': 'Ask the agent to use DingTalk directly in a conversation.',
  'detail.connectedAs': 'Signed in as {name}. Ask the agent to use DingTalk directly in a conversation.',
  'detail.connectedIn': 'Signed in as {name} at {org}. Ask the agent to use DingTalk directly in a conversation.',
  'detail.authorizing': 'Scan and confirm on the DingTalk page that opened, then come back here to see the result. If the page did not open, select Open authorization page.',
  hint: 'The DingTalk account is shared with dws in this computer\'s terminal. Turning the plugin off does not sign out.',
  failed: 'The action did not finish. Try again.',
  'failed.signIn': 'Sign-in did not finish. Try again. If your organization has not turned on CLI access, ask an organization admin to turn it on, or request it on the authorization page.',
  'action.connect': 'Connect DingTalk',
  'action.open': 'Open authorization page',
  'action.cancel': 'Cancel',
  'action.signOut': 'Sign out',
  'action.addAccount': 'Sign in to another organization',
  'action.retry': 'Retry',
  'badge.connected': 'Connected',
  'badge.disconnected': 'Not connected',
  'badge.connecting': 'Connecting',
  'badge.unavailable': 'Unconfirmed',
  'signOut.title': 'Sign out of DingTalk?',
  'signOut.body': 'This signs out the current DingTalk account, including in dws in this computer\'s terminal. Accounts of other organizations signed in on this computer stay signed in.',
  'activation.title': 'Connect your DingTalk account',
  'activation.body': 'The DingTalk plugin is on. Connect your DingTalk account to use it in conversations.',
  'notice.connected': 'DingTalk connected',
  'notice.signed-out': 'Signed out of DingTalk',
}
/** The dictionary of every shipped language. */
export const dictionaries = { zh, en, ja, es, fr, de, ru, pt }
