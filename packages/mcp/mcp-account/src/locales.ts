/** The copy every connector's account section shares; each connector's own text comes with its registration. */
import type { LocalizedText } from '@hackdevcode/dsh-package-manifest'
/** Every key of the shared copy. */
export type McpAccountKey = keyof typeof en

/** English dictionary. */
const en: Record<McpAccountKey, string> = {
  'status.checking': 'Checking connection',
  'status.disconnected': 'Not connected',
  'status.waiting-browser': 'Waiting for you to confirm in the browser',
  'status.authorizing': 'Connecting',
  'status.connecting': 'Connecting',
  'status.connected': 'Connected',
  'status.reconnect': 'Reconnection needed',
  'status.unavailable': 'Cannot connect right now',
  'detail.reconnect.expired': 'The authorization has expired. Connect again.',
  'detail.reconnect.binding': 'The authorization no longer matches the current settings. Connect again.',
  'detail.unavailable': 'The existing authorization is kept. Try again later.',
  hostBrowser: 'Authorization must be completed in a browser on the computer running DSH.',
  failed: 'Authorization was not completed. Try again.',
  'action.reconnect': 'Connect again',
  'action.open': 'Open authorization page',
  'action.cancel': 'Cancel',
  'action.signOut': 'Sign out',
  'action.reauthorize': 'Authorize again',
  'action.retry': 'Retry',
  'badge.connected': 'Connected',
  'badge.disconnected': 'Not connected',
  'badge.reconnect': 'Reconnect',
  'badge.unavailable': 'Unavailable',
  'badge.connecting': 'Connecting',
}
/**
 * The shared copy of one key in every shipped language.
 * @param key - the dictionary key.
 * @returns the text each browser resolves in its active language.
 */
export function text(key: McpAccountKey): LocalizedText {
  return { en: en[key], zh: zh[key], ja: ja[key], es: es[key], fr: fr[key], de: de[key], ru: ru[key], pt: pt[key] }
}
