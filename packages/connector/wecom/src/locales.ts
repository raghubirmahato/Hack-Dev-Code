
/** Every key of the WeCom text. */
export type WecomTextKey = keyof typeof en

/** English dictionary. */
export const en: Record<WecomTextKey, string> = {
  'section.title': 'WeCom authorization',
  'status.checking': 'Checking authorization',
  'status.disconnected': 'Not authorized',
  'status.unavailable': 'Cannot read authorization right now',
  'status.connected': 'Authorized',
  'step.downloading': 'Downloading the WeCom skills',
  'step.authorizing': 'Waiting for the QR code scan',
  'step.connecting': 'Confirming authorization',
  'detail.disconnected': 'Scan a QR code with WeCom to bind a smart bot. After that, you can use WeCom docs, calendar, meetings, to-dos, messages, and other features through this bot in conversations.',
  'detail.unavailable': 'The wecom-cli authorization could not be read. Try again later.',
  'detail.missing': 'The WeCom skills could not be downloaded. Check that this computer can reach GitHub, then retry.',
  'detail.connected': 'Ask the agent to use WeCom directly in a conversation.',
  'detail.authorizing': 'Scan the QR code with WeCom on the page that opened and confirm, then come back here to see the result. If the page did not open, select Open QR code page.',
  hint: 'The authorization is shared with wecom-cli in this computer\'s terminal. Turning the plugin off does not revoke it.',
  failed: 'The action did not finish. Try again.',
  'action.connect': 'Connect WeCom',
  'action.rebind': 'Change bot',
  'rebind.title': 'Change the bot?',
  'rebind.body': 'You will scan a QR code to bind another smart bot. It replaces the bot that wecom-cli on this computer is bound to, including the wecom-cli in your terminal.',
  'bot.bound': 'Bound bot: {id}',
  'action.open': 'Open QR code page',
  'action.cancel': 'Cancel',
  'action.retry': 'Retry',
  'badge.connected': 'Authorized',
  'badge.disconnected': 'Not authorized',
  'badge.connecting': 'Authorizing',
  'badge.unavailable': 'Unconfirmed',
  'activation.title': 'Connect WeCom',
  'activation.body': 'The WeCom plugin is on. Scan a QR code to authorize it, then use it in conversations.',
  'notice.connected': 'WeCom authorized',
}
/** The dictionary of every shipped language. */
export const dictionaries = { zh, en, ja, es, fr, de, ru, pt }
