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
