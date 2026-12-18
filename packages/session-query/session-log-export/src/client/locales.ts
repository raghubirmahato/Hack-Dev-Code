/** Locale namespace owned by Session export browser feedback. */
export const NS = 'session-log-download'
/** English Session export strings. */
export const en: Record<keyof typeof en, string> = {
  'menu.copyMarkdown': 'Copy Session as Markdown',
  'menu.download': 'Download session log',
  'menu.feedback': 'Feedback',
  'toast.copied': 'Session copied as Markdown.',
  'toast.preparationFailed': 'Could not read the Session for copying. Try again.',
  'toast.clipboardFailed': 'Could not write to the clipboard. Check clipboard permission and try again.',
  'dialog.session': 'Session: {sessionId}',
  'dialog.preparingTitle': 'Exporting Session',
  'dialog.preparingDescription': 'Preparing a ZIP containing the selected Session, its sub-Sessions, and attachments.',
  'dialog.successTitle': 'Session download started',
  'dialog.successDescription': 'The browser is downloading the Session ZIP.',
  'dialog.errorTitle': 'Session export failed',
  'dialog.close': 'Close',
  'dialog.commandFailed': 'Could not start the Session export.',
}

/** Stable locale keys consumed by the shared modal. */
export type SessionLogDownloadKey = keyof typeof en

/** Japanese copy, checked against the English keys. */
export const ja = {
  'menu.copyMarkdown': 'セッションを Markdown としてコピー',
  'menu.download': 'セッションログをダウンロード',
  'menu.feedback': 'フィードバック',
  'toast.copied': 'セッションを Markdown としてコピーしました',
  'toast.preparationFailed': 'コピーするセッションを読み取れませんでした。再試行してください。',
  'toast.clipboardFailed': 'クリップボードに書き込めませんでした。クリップボードの権限を確認して再試行してください。',
  'dialog.session': 'セッション: {sessionId}',
  'dialog.preparingTitle': 'セッションをエクスポート中',
  'dialog.preparingDescription': '指定のセッション、そのサブセッション、添付ファイルを含むZIPを準備しています。',
  'dialog.successTitle': 'セッションのダウンロードを開始しました',
  'dialog.successDescription': 'ブラウザがセッションZIPをダウンロードしています。',
  'dialog.errorTitle': 'セッションのエクスポートに失敗しました',
  'dialog.close': '閉じる',
  'dialog.commandFailed': 'セッションのエクスポートを開始できませんでした。',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  'menu.copyMarkdown': 'Copier la session sous Markdown',
  'menu.download': 'Télécharger le journal de session',
  'menu.feedback': 'Commentaires',
  'toast.copied': 'Session copiée sous le nom Markdown.',
  'toast.preparationFailed': 'Impossible de lire la session pour la copier. Essayer à nouveau.',
  'toast.clipboardFailed': "Impossible d'écrire dans le presse-papiers. Vérifiez l'autorisation du presse-papiers et réessayez.",
  'dialog.session': 'Session : {sessionId}',
  'dialog.preparingTitle': "Session d'exportation",
  'dialog.preparingDescription': "Préparation d'un ZIP contenant la session sélectionnée, ses sous-sessions et les pièces jointes.",
  'dialog.successTitle': 'Le téléchargement de la session a commencé',
  'dialog.successDescription': 'Le navigateur télécharge le ZIP de la session.',
  'dialog.errorTitle': "Échec de l'exportation de la session",
  'dialog.close': 'Fermer',
  'dialog.commandFailed': "Impossible de démarrer l'exportation de session.",
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  'menu.copyMarkdown': 'Скопировать сеанс как Markdown',
  'menu.download': 'Скачать журнал сеанса',
  'menu.feedback': 'Обратная связь',
  'toast.copied': 'Сессия скопирована как Markdown.',
  'toast.preparationFailed': 'Не удалось прочитать сеанс для копирования. Попробуйте еще раз.',
  'toast.clipboardFailed': 'Не удалось записать в буфер обмена. Проверьте разрешение буфера обмена и повторите попытку.',
  'dialog.session': 'Сеанс: {sessionId}',
  'dialog.preparingTitle': 'Экспорт сеанса',
  'dialog.preparingDescription': 'Подготовка ZIP-файла, содержащего выбранный сеанс, его подсеансы и вложения.',
  'dialog.successTitle': 'Загрузка сеанса началась',
  'dialog.successDescription': 'Браузер загружает ZIP-файл сеанса.',
  'dialog.errorTitle': 'Экспорт сеанса не удался',
  'dialog.close': 'Закрыть',
  'dialog.commandFailed': 'Не удалось начать экспорт сеанса.',
} satisfies Record<keyof typeof en, string>
