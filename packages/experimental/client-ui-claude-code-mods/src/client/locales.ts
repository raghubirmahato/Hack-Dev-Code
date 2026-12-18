/** Web dictionaries for the chrome around a mod's band; the mods' own content is theirs. */

/** Locale namespace owned by the mods band. */
export const NS = 'claude-code-mods'
/** Mods band locale key union. */
export type ModsBandKey = keyof typeof en

/** English dictionary checked against the Chinese key set. */
export const en = {
  band: 'Claude Code mods',
  pressing: 'Working…',
  'press.failed': 'The button failed: {message}',
  'press.stale': 'That button belonged to an earlier drawing; the band has refreshed',
} satisfies Record<ModsBandKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'band': 'Claude Code の改造',
  'pressing': '実行中…',
  'press.failed': 'ボタンが失敗しました: {message}',
  'press.stale': 'そのボタンは以前の描画のものです。バンドは更新されました',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  band: 'Mods Claude Code',
  pressing: 'Travailler…',
  'press.failed': 'Le bouton a échoué : {message}',
  'press.stale': "Ce bouton appartenait à un dessin antérieur ; le groupe s'est rafraîchi",
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  band: 'Claude Code моды',
  pressing: 'Работаю…',
  'press.failed': 'Кнопка не удалась: {message}',
  'press.stale': 'Эта кнопка принадлежала более раннему рисунку; группа обновилась',
} satisfies Record<keyof typeof en, string>
