
/** The slash.menu namespace key union. */
export type MenuKey = keyof typeof en

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'command': 'Commands',
  'skill': 'Skills',
  'subagent': 'Subagents',
  'loading': 'Loading…',
  'drill.aria': 'Browse folder',
  'drill.hint': 'Browse folder',
  'drill.key': 'Tab',
  'crumbs.aria': 'Folder navigation',
  'suggestions.aria': 'Trigger suggestions',
} satisfies Record<MenuKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'command': 'コマンド',
  'skill': 'スキル',
  'subagent': 'サブエージェント',
  'loading': '読み込み中…',
  'drill.aria': 'フォルダを参照',
  'drill.hint': 'フォルダを参照',
  'drill.key': 'Tab',
  'crumbs.aria': 'フォルダナビゲーション',
  'suggestions.aria': '候補を表示',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  'command': 'Commandes',
  'skill': 'Compétences',
  'subagent': 'Sous-agents',
  'loading': 'Chargement…',
  'drill.aria': 'Parcourir le dossier',
  'drill.hint': 'Parcourir le dossier',
  'drill.key': 'Onglet',
  'crumbs.aria': 'Navigation dans les dossiers',
  'suggestions.aria': 'Suggestions de déclenchement',
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  'command': 'Команды',
  'skill': 'Навыки',
  'subagent': 'Субагенты',
  'loading': 'Загрузка…',
  'drill.aria': 'Просмотреть папку',
  'drill.hint': 'Просмотреть папку',
  'drill.key': 'Вкладка',
  'crumbs.aria': 'Навигация по папкам',
  'suggestions.aria': 'Триггерные предложения',
} satisfies Record<keyof typeof en, string>
