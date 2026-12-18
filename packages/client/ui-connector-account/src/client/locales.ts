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

/** Japanese dictionary. */
export const ja: Record<ConnectorAccountKey, string> = {
  close: '閉じる',
  'action.cancel': 'キャンセル',
  'activation.later': '後で',
  'failure.details': '診断情報：{details}',
  'notice.action-failed': '操作が完了しませんでした。もう一度お試しください。',
}
/** French dictionary. */
export const fr: Record<ConnectorAccountKey, string> = {
  close: 'Fermer',
  'action.cancel': 'Annuler',
  'activation.later': 'Plus tard',
  'failure.details': 'Diagnostic : {details}',
  'notice.action-failed': 'L’action n’a pas abouti. Réessayez.',
}
/** Russian dictionary. */
export const ru: Record<ConnectorAccountKey, string> = {
  close: 'Закрыть',
  'action.cancel': 'Отмена',
  'activation.later': 'Позже',
  'failure.details': 'Диагностика: {details}',
  'notice.action-failed': 'Действие не завершено. Повторите попытку.',
}
declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    connectorAccount: ConnectorAccountKey
  }
}
