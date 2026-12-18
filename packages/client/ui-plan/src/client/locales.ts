
/** The plan namespace key union. */
export type PlanKey = keyof typeof en

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'chip.label': 'Plan',
  'preview.title': 'Plan',
  'preview.document': 'Plan · Markdown',
  'preview.action': 'Open',
  'preview.open': 'Open plan in sidebar',
  'preview.full': 'View full plan',
  'preview.openNamed': 'Open plan: {title}',
  'preview.loading': 'Loading plan…',
  'preview.failed': 'Could not load plan',
  'preview.invalidAddress': 'Invalid plan address',
  'preview.notFound': 'This plan was not found',
  'preview.unavailable': 'Plan preview is unavailable',
  'preview.expired': 'This temporary plan preview has expired. Reopen it from the pending review card.',
  'chip.on.aria': 'Plan mode on, press to turn off',
  'chip.on.title': 'Plan mode on — click to turn off (/plan off)',
  'chip.exitFailed': 'Failed to exit plan mode',
} satisfies Record<PlanKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'chip.label': '計画',
  'preview.title': '計画',
  'preview.document': '計画 · Markdown',
  'preview.action': '開く',
  'preview.open': 'サイドバーで計画を開く',
  'preview.full': '計画全体を表示',
  'preview.openNamed': '計画を開く: {title}',
  'preview.loading': '計画を読み込み中…',
  'preview.failed': '計画を読み込めませんでした',
  'preview.invalidAddress': '計画のアドレスが無効です',
  'preview.notFound': 'この計画は見つかりませんでした',
  'preview.unavailable': '計画のプレビューを利用できません',
  'preview.expired': 'この一時的な計画プレビューは期限切れです。保留中のレビューカードから再度開いてください。',
  'chip.on.aria': '計画モードはオンです。押すとオフになります',
  'chip.on.title': '計画モードはオンです — クリックでオフ (/plan off)',
  'chip.exitFailed': '計画モードを終了できませんでした',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  'chip.label': 'Planifier',
  'preview.title': 'Planifier',
  'preview.document': 'Plan · Markdown',
  'preview.action': 'Ouvrir',
  'preview.open': 'Plan ouvert dans la barre latérale',
  'preview.full': 'Voir le forfait complet',
  'preview.openNamed': 'Plan ouvert : {title}',
  'preview.loading': 'Plan de chargement…',
  'preview.failed': 'Impossible de charger le plan',
  'preview.invalidAddress': 'Adresse du forfait invalide',
  'preview.notFound': "Ce plan n'a pas été trouvé",
  'preview.unavailable': "L'aperçu du plan n'est pas disponible",
  'preview.expired': 'Cet aperçu du plan temporaire a expiré. Rouvrez-le à partir de la carte de révision en attente.',
  'chip.on.aria': 'Mode Plan activé, appuyez pour désactiver',
  'chip.on.title': 'Mode Plan activé — cliquez pour désactiver (/plan off)',
  'chip.exitFailed': 'Échec de la sortie du mode Plan',
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  'chip.label': 'План',
  'preview.title': 'План',
  'preview.document': 'План · Markdown',
  'preview.action': 'Открыть',
  'preview.open': 'Открытая планировка в боковой панели',
  'preview.full': 'Посмотреть полный план',
  'preview.openNamed': 'Открытая планировка: {title}',
  'preview.loading': 'План загрузки…',
  'preview.failed': 'Не удалось загрузить план',
  'preview.invalidAddress': 'Неверный адрес плана',
  'preview.notFound': 'Этот план не найден',
  'preview.unavailable': 'Предварительный просмотр плана недоступен.',
  'preview.expired': 'Срок действия этой временной предварительной версии плана истек. Откройте его снова из карточки ожидающего рассмотрения.',
  'chip.on.aria': 'Режим планирования включен. Нажмите, чтобы выключить.',
  'chip.on.title': 'Режим планирования включен — нажмите, чтобы выключить (/plan off)',
  'chip.exitFailed': 'Не удалось выйти из режима планирования.',
} satisfies Record<keyof typeof en, string>
