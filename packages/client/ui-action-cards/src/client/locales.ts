/** English card frame, fallback and settings copy. */
export const en = {
  expandBrief: 'Show more', collapseBrief: 'Show less',
  dismiss: 'Not now', dismissed: 'Dismissed',
  unavailable: 'This action is unavailable. Check the plugin in Plugins.',
  transport: 'Could not confirm the result. Reconnect and check the card before retrying.',
  'settings.title': 'Personalized recommendations',
  'settings.description': 'Shows recommendation cards below the answer for what you want from DSH',
  'settings.details': 'When you want a page or small tool you can keep, it proposes a new personalized page, built in the background after you click Create; when you ask how to do something in this app or say a capability is missing, it recommends the built-in plugin that provides it, turned on when you click Enable.',
  'settings.detailsLabel': 'About personalized recommendations',
  'settings.error': 'Could not save. Please try again.',
}

/** Keys shared by every dictionary. */
export type ActionCardKey = keyof typeof en
/** Japanese card frame, fallback and settings copy. */
export const ja: Record<ActionCardKey, string> = {
  expandBrief: 'すべて表示', collapseBrief: '折りたたむ',
  dismiss: '今はしない', dismissed: '却下済み',
  unavailable: 'この操作は利用できません。プラグイン画面でプラグインを確認してください。',
  transport: '結果を確認できませんでした。再接続してカードを確認してから再試行してください。',
  'settings.title': 'パーソナライズされたおすすめ',
  'settings.description': 'DSH に対するあなた個人のニーズに合わせて、回答の下におすすめカードを表示します',
  'settings.details': '長く使えるページや小さなツールが欲しいときは新しいパーソナルページを提案し、「作成」をクリックするとバックグラウンドで生成します。このアプリで何かをする方法を尋ねたときや機能が足りないと言ったときは、それを提供する内蔵プラグインを推薦し、「有効にする」をクリックすると有効になります。',
  'settings.detailsLabel': 'パーソナライズされたおすすめについて',
  'settings.error': '保存できませんでした。再試行してください。',
}
/** French card frame, fallback and settings copy. */
export const fr: Record<ActionCardKey, string> = {
  expandBrief: 'Afficher plus', collapseBrief: 'Afficher moins',
  dismiss: 'Pas maintenant', dismissed: 'Ignoré',
  unavailable: "Cette action n'est pas disponible. Vérifiez le plugin dans Plugins.",
  transport: 'Impossible de confirmer le résultat. Reconnectez-vous et vérifiez la carte avant de réessayer.',
  'settings.title': 'Recommandations personnalisées',
  'settings.description': 'Affiche des cartes de recommandation sous la réponse pour vos besoins personnalisés dans DSH',
  'settings.details': 'Lorsque vous voulez une page ou un petit outil à conserver, propose une nouvelle page personnalisée, générée en arrière-plan après un clic sur Créer ; lorsque vous demandez comment faire quelque chose dans cette application ou signalez qu’une fonctionnalité manque, recommande le plugin intégré qui la fournit, activé lorsque vous cliquez sur Activer.',
  'settings.detailsLabel': 'À propos des recommandations personnalisées',
  'settings.error': "Impossible d'enregistrer. Veuillez réessayer.",
}
/** Russian card frame, fallback and settings copy. */
export const ru: Record<ActionCardKey, string> = {
  expandBrief: 'Показать больше', collapseBrief: 'Показать меньше',
  dismiss: 'Не сейчас', dismissed: 'Отклонено',
  unavailable: 'Это действие недоступно. Проверьте плагин в разделе «Плагины».',
  transport: 'Не удалось подтвердить результат. Переподключитесь и проверьте карточку перед повторной попыткой.',
  'settings.title': 'Персональные рекомендации',
  'settings.description': 'Показывает карточки рекомендаций под ответом с учетом ваших индивидуальных потребностей в DSH',
  'settings.details': 'Когда вам нужна страница или небольшой инструмент для постоянного использования, предлагает новую персональную страницу, которая создается в фоне после нажатия «Создать»; когда вы спрашиваете, как что-то сделать в этом приложении, или говорите, что не хватает какой-то возможности, рекомендует встроенный плагин, который ее предоставляет, и включает его после нажатия «Включить».',
  'settings.detailsLabel': 'О персональных рекомендациях',
  'settings.error': 'Не удалось сохранить. Пожалуйста, попробуйте еще раз.',
}
