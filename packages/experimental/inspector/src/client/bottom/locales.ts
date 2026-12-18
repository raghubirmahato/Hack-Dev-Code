
/** English labels checked against the bottom-panel dictionary. */
export const en: Record<keyof typeof en, string> = {
  title: 'NodeJS inspector',
  toggle: 'Toggle NodeJS inspector',
  close: 'Collapse',
  resize: 'Resize NodeJS inspector panel',
  frameTitle: 'NodeJS inspector',
  tabsLabel: 'Developer tools views',
  tabError: 'This tab failed to render.',
  panelError: 'This panel failed to render.',
  retry: 'Retry',
}

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Shared Inspector frontend copy. */
    inspectorPanel: keyof typeof en
  }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'title': 'NodeJS インスペクター',
  'toggle': 'NodeJS インスペクターの表示切り替え',
  'close': '折りたたむ',
  'resize': 'NodeJS インスペクターパネルのサイズ変更',
  'frameTitle': 'NodeJS インスペクター',
  'tabsLabel': '開発者ツールのビュー',
  'tabError': 'このタブを表示できませんでした',
  'panelError': 'このパネルを表示できませんでした',
  'retry': '再試行',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  title: 'Inspecteur NodeJS',
  toggle: "Basculer l'inspecteur NodeJS",
  close: 'Réduire',
  resize: "Redimensionner le panneau d'inspection NodeJS",
  frameTitle: 'Inspecteur NodeJS',
  tabsLabel: 'Vues des outils de développement',
  tabError: "Impossible d'afficher cet onglet.",
  panelError: "Impossible d'afficher ce panneau.",
  retry: 'Réessayer',
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  title: 'NodeJS инспектор',
  toggle: 'Переключить инспектор NodeJS',
  close: 'Свернуть',
  resize: 'Изменение размера панели инспектора NodeJS',
  frameTitle: 'NodeJS инспектор',
  tabsLabel: 'Представления инструментов разработчика',
  tabError: 'Не удалось отобразить эту вкладку.',
  panelError: 'Не удалось отобразить эту панель.',
  retry: 'Повторить',
} satisfies Record<keyof typeof en, string>
