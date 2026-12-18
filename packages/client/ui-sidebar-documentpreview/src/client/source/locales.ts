/** Locale-owned source preview controls and CodeMirror search phrases. */
import type {} from '@hackdevcode/dsh-client-ui-slots/client'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** New file preview editor controls and its General settings switch. */
    sidebarSourcePreview: keyof typeof en
  }
}
/** English dictionary with the same keys. */
export const en = {
  editor: 'Code',
  loading: 'Rendering document...',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed. Try again.',
  search: 'Find in file',
  find: 'Find',
  next: 'Next',
  previous: 'Previous',
  all: 'Select all matches',
  matchCase: 'Match case',
  regexp: 'Regular expression',
  wholeWord: 'Whole word',
  close: 'Close search',
  currentMatch: 'Current match',
  onLine: 'On line',
  partial: 'Search includes loaded content only',
  highlightFailed: 'Syntax highlighting failed to load.',
  selectionLimited: 'Selected the first {count} matches only.',
  'settings.title': 'Enable new file preview',
  'settings.error': "Couldn't save this setting. Try again.",
} satisfies Record<keyof typeof en, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'editor': 'コード',
  'loading': 'ドキュメントを描画中...',
  'copy': 'コピー',
  'copied': 'コピーしました',
  'copyFailed': 'コピーに失敗しました。もう一度お試しください。',
  'search': 'ファイル内を検索',
  'find': '検索',
  'next': '次へ',
  'previous': '前へ',
  'all': 'すべての一致箇所を選択',
  'matchCase': '大文字と小文字を区別',
  'regexp': '正規表現',
  'wholeWord': '単語単位で検索',
  'close': '検索を閉じる',
  'currentMatch': '現在の一致箇所',
  'onLine': '行番号',
  'partial': '読み込み済みの内容のみを検索します',
  'highlightFailed': '構文ハイライトの読み込みに失敗しました。',
  'selectionLimited': '最初の {count} 件の一致のみを選択しました。',
  'settings.title': 'ファイルプレビューの新バージョンを有効にする',
  'settings.error': 'この設定を保存できませんでした。もう一度お試しください。',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  editor: 'Code',
  loading: 'Rendu du document...',
  copy: 'Copier',
  copied: 'Copié',
  copyFailed: 'Échec de la copie. Réessayez.',
  search: 'Rechercher dans le fichier',
  find: 'Rechercher',
  next: 'Suivant',
  previous: 'Précédent',
  all: 'Sélectionner toutes les correspondances',
  matchCase: 'Respecter la casse',
  regexp: 'Expression régulière',
  wholeWord: 'Mot entier',
  close: 'Fermer la recherche',
  currentMatch: 'Correspondance actuelle',
  onLine: 'À la ligne',
  partial: 'La recherche porte uniquement sur le contenu chargé',
  highlightFailed: 'Impossible de charger la coloration syntaxique.',
  selectionLimited: 'Seules les {count} premières correspondances ont été sélectionnées.',
  'settings.title': 'Activer le nouvel aperçu des fichiers',
  'settings.error': "Impossible d'enregistrer ce paramètre. Réessayez.",
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  editor: 'Код',
  loading: 'Отрисовка документа...',
  copy: 'Копировать',
  copied: 'Скопировано',
  copyFailed: 'Не удалось скопировать. Повторите попытку.',
  search: 'Найти в файле',
  find: 'Найти',
  next: 'Следующее',
  previous: 'Предыдущее',
  all: 'Выделить все совпадения',
  matchCase: 'С учетом регистра',
  regexp: 'Регулярное выражение',
  wholeWord: 'Слово целиком',
  close: 'Закрыть поиск',
  currentMatch: 'Текущее совпадение',
  onLine: 'В строке',
  partial: 'Поиск выполняется только по загруженному содержимому',
  highlightFailed: 'Не удалось загрузить подсветку синтаксиса.',
  selectionLimited: 'Выбраны только первые {count} совпадений.',
  'settings.title': 'Включить новый предпросмотр файлов',
  'settings.error': 'Не удалось сохранить этот параметр. Повторите попытку.',
} satisfies Record<keyof typeof en, string>
