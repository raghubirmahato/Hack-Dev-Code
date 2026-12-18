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

/** Japanese dictionary. */
const ja: Record<McpAccountKey, string> = {
  'status.checking': '接続を確認中',
  'status.disconnected': '未接続',
  'status.waiting-browser': 'ブラウザーでの確認を待っています',
  'status.authorizing': '接続中',
  'status.connecting': '接続中',
  'status.connected': '接続済み',
  'status.reconnect': '再接続が必要です',
  'status.unavailable': '現在接続できません',
  'detail.reconnect.expired': '認可の有効期限が切れました。再度接続してください。',
  'detail.reconnect.binding': '認可が現在の設定と一致しなくなりました。再度接続してください。',
  'detail.unavailable': '現在の認可は保持されています。しばらくしてから再試行してください。',
  hostBrowser: '認可は、DSH を実行しているコンピューターのブラウザーで完了する必要があります。',
  failed: '認可が完了しませんでした。もう一度お試しください。',
  'action.reconnect': '再接続',
  'action.open': '認可ページを開く',
  'action.cancel': 'キャンセル',
  'action.signOut': 'サインアウト',
  'action.reauthorize': '再認可',
  'action.retry': '再試行',
  'badge.connected': '接続済み',
  'badge.disconnected': '未接続',
  'badge.reconnect': '要再接続',
  'badge.unavailable': '利用不可',
  'badge.connecting': '接続中',
}
/** French dictionary. */
const fr: Record<McpAccountKey, string> = {
  'status.checking': 'Vérification de la connexion',
  'status.disconnected': 'Non connecté',
  'status.waiting-browser': 'En attente de votre confirmation dans le navigateur',
  'status.authorizing': 'Connexion en cours',
  'status.connecting': 'Connexion en cours',
  'status.connected': 'Connecté',
  'status.reconnect': 'Reconnexion nécessaire',
  'status.unavailable': 'Connexion impossible pour le moment',
  'detail.reconnect.expired': 'L’autorisation a expiré. Reconnectez-vous.',
  'detail.reconnect.binding': 'L’autorisation ne correspond plus aux paramètres actuels. Reconnectez-vous.',
  'detail.unavailable': 'L’autorisation existante est conservée. Réessayez plus tard.',
  hostBrowser: 'L’autorisation doit être effectuée dans un navigateur de l’ordinateur qui exécute DSH.',
  failed: 'L’autorisation n’a pas abouti. Réessayez.',
  'action.reconnect': 'Se reconnecter',
  'action.open': 'Ouvrir la page d’autorisation',
  'action.cancel': 'Annuler',
  'action.signOut': 'Se déconnecter',
  'action.reauthorize': 'Autoriser à nouveau',
  'action.retry': 'Réessayer',
  'badge.connected': 'Connecté',
  'badge.disconnected': 'Non connecté',
  'badge.reconnect': 'À reconnecter',
  'badge.unavailable': 'Indisponible',
  'badge.connecting': 'Connexion en cours',
}
/** Russian dictionary. */
const ru: Record<McpAccountKey, string> = {
  'status.checking': 'Проверка подключения',
  'status.disconnected': 'Не подключено',
  'status.waiting-browser': 'Ожидание вашего подтверждения в браузере',
  'status.authorizing': 'Подключение',
  'status.connecting': 'Подключение',
  'status.connected': 'Подключено',
  'status.reconnect': 'Требуется повторное подключение',
  'status.unavailable': 'Сейчас не удаётся подключиться',
  'detail.reconnect.expired': 'Срок действия авторизации истёк. Подключитесь снова.',
  'detail.reconnect.binding': 'Авторизация больше не соответствует текущим настройкам. Подключитесь снова.',
  'detail.unavailable': 'Текущая авторизация сохранена. Повторите попытку позже.',
  hostBrowser: 'Авторизацию нужно завершить в браузере на компьютере, где запущен DSH.',
  failed: 'Авторизация не завершена. Повторите попытку.',
  'action.reconnect': 'Подключить снова',
  'action.open': 'Открыть страницу авторизации',
  'action.cancel': 'Отмена',
  'action.signOut': 'Выйти',
  'action.reauthorize': 'Авторизовать заново',
  'action.retry': 'Повторить',
  'badge.connected': 'Подключено',
  'badge.disconnected': 'Не подключено',
  'badge.reconnect': 'Переподключить',
  'badge.unavailable': 'Недоступно',
  'badge.connecting': 'Подключение',
}
/**
 * The shared copy of one key in every shipped language.
 * @param key - the dictionary key.
 * @returns the text each browser resolves in its active language.
 */
export function text(key: McpAccountKey): LocalizedText {
  return { en: en[key], zh: zh[key], ja: ja[key], es: es[key], fr: fr[key], de: de[key], ru: ru[key], pt: pt[key] }
}
