/** Locale-owned copy the connector account surfaces share; each registrant's own text arrives from the Host. */
import type {} from '@hackdevcode/dsh-client-ui-slots/client'

/** Dictionary namespace of the shared account copy. */
export const NS = 'connectorAccount'
/** Every key the shared account surfaces translate. */
export type ConnectorAccountKey = keyof typeof en

/** English dictionary. */
export const en: Record<ConnectorAccountKey, string> = {
  close: 'Close',
  'action.cancel': 'Cancel',
  'activation.later': 'Later',
  'failure.details': 'Diagnostic: {details}',
  'notice.action-failed': 'The action did not finish. Try again.',
}
declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    connectorAccount: ConnectorAccountKey
  }
}
