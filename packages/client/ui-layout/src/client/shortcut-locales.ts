
/** English labels for the same layout commands. */
export const en: Record<keyof typeof en, string> = { toggle: 'Toggle left sidebar' }

/** Japanese copy, checked against the English keys. */
export const ja = {
  'toggle': '左サイドバーを切り替え',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = { toggle: 'Basculer la barre latérale gauche' } satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = { toggle: 'Переключить левую боковую панель' } satisfies Record<keyof typeof en, string>
