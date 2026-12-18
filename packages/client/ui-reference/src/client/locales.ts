/** `reference` dictionaries for the unified `@` source and inline file navigation. */

import type {} from '@hackdevcode/dsh-client-ui-slots/client'

/** Dictionary namespace owned by this plugin. */
export const NS = 'reference'
/** The reference namespace key union. */
export type ReferenceKey = keyof typeof en

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Reference menu and per-file navigation feedback. */
    reference: ReferenceKey
  }
}

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'menu.addToChat': 'Add to chat',
  'menu.addToChatFailed': 'Couldn’t add file. Return to the chat and try again.',
  'drop.reference': 'Reference this session',
  'drop.referenceFailed': 'Couldn’t reference this session. Try again.',
  'section.files': 'Files & folders',
  'section.subagents': 'Subagents',
  'section.sessions': 'Sessions',
  'candidate.noCwd': '(no cwd)',
  'crumb.root': 'Workspace',
  'fileOpen.title': 'Couldn’t open file',
  'fileOpen.failed': 'Couldn’t open “{path}”. Try again or close this message.',
  'fileOpen.close': 'Close',
  'fileOpen.retry': 'Retry',
  'time.now': 'now',
  'time.minutes': '{n}min',
  'time.hours': '{n}h',
  'time.days': '{n}d',
  'time.months': '{n}mo',
  'time.years': '{n}y',
} satisfies Record<ReferenceKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'menu.addToChat': 'チャットに追加',
  'menu.addToChatFailed': 'ファイルを追加できませんでした。チャットに戻って再試行してください。',
  'drop.reference': 'このセッションを参照',
  'drop.referenceFailed': 'このセッションを参照できませんでした。再試行してください。',
  'section.files': 'ファイルとフォルダ',
  'section.subagents': 'サブエージェント',
  'section.sessions': 'セッション',
  'candidate.noCwd': '（cwdなし）',
  'crumb.root': 'ワークスペース',
  'fileOpen.title': 'ファイルを開けませんでした',
  'fileOpen.failed': '「{path}」を開けませんでした。再試行するか、このメッセージを閉じてください。',
  'fileOpen.close': '閉じる',
  'fileOpen.retry': '再試行',
  'time.now': '今',
  'time.minutes': '{n}分',
  'time.hours': '{n}時間',
  'time.days': '{n}日',
  'time.months': '{n}か月',
  'time.years': '{n}年',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  'menu.addToChat': 'Ajouter au chat',
  'menu.addToChatFailed': 'Impossible d’ajouter le fichier. Revenez au chat et réessayez.',
  'drop.reference': 'Référencer cette séance',
  'drop.referenceFailed': 'Impossible de référencer cette séance. Réessayez.',
  'section.files': 'Fichiers et dossiers',
  'section.subagents': 'Sous-agents',
  'section.sessions': 'Séances',
  'candidate.noCwd': '(pas de cwd)',
  'crumb.root': 'Espace de travail',
  'fileOpen.title': "Impossible d'ouvrir le fichier",
  'fileOpen.failed': "Impossible d'ouvrir \"{path}\". Réessayez ou fermez ce message.",
  'fileOpen.close': 'Fermer',
  'fileOpen.retry': 'Réessayer',
  'time.now': 'maintenant',
  'time.minutes': '{n}min',
  'time.hours': '{n}h',
  'time.days': '{n}d',
  'time.months': '{n}mo',
  'time.years': '{n}y',
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  'menu.addToChat': 'Добавить в чат',
  'menu.addToChatFailed': 'Не удалось добавить файл. Вернитесь в чат и повторите попытку.',
  'drop.reference': 'Сослаться на эту сессию',
  'drop.referenceFailed': 'Не удалось сослаться на эту сессию. Повторите попытку.',
  'section.files': 'Файлы и папки',
  'section.subagents': 'Субагенты',
  'section.sessions': 'Сессии',
  'candidate.noCwd': '(без КДВ)',
  'crumb.root': 'Рабочая область',
  'fileOpen.title': 'Не удалось открыть файл',
  'fileOpen.failed': 'Не удалось открыть «{path}». Попробуйте еще раз или закройте это сообщение.',
  'fileOpen.close': 'Закрыть',
  'fileOpen.retry': 'Повторить',
  'time.now': 'сейчас',
  'time.minutes': '{n}мин',
  'time.hours': '{n}h',
  'time.days': '{n}d',
  'time.months': '{n}mo',
  'time.years': '{n}y',
} satisfies Record<keyof typeof en, string>
