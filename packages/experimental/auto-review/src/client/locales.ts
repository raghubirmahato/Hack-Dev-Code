/** Product copy for the Auto mode badge and settings page. */
export const NS = 'autoReview'

/** English dictionary. */
export const en = {
  'risk.low': 'low risk',
  'risk.medium': 'medium risk',
  'risk.high': 'high risk',
  'hover.safe': 'Allowed: safe action',
  'hover.allowed': 'Allowed: {risk}',
  'hover.rejected': 'Rejected: {risk}',
  'hover.forbidden': 'Rejected: conflicts with instructions',
  'hover.stopped': 'Stopped: another call was rejected',
  'hover.userAllowed': 'Allowed by user',
  'hover.userRejected': 'Rejected by user',
  'hover.failed': 'Auto authorization failed',
  'mark.failed': 'Failed',
  'mark.rejected': 'Rejected',
  'mark.stopped': 'Stopped',
  'auto.confirm.sessionModel': 'Same as conversation',
  'auto.confirm.auxiliaryModel': 'Default auxiliary model',
  'settings.safe.label': 'Allow safe calls without review',
  'settings.safe.hint': 'Skip the review when every call in a response is safe, such as reading files or editing files that workspace write access allows.',
  'settings.unavailable': 'Auto mode settings aren’t available. Turn the plugin on to edit them.',
  'settings.readOnly': 'Settings are read-only in this deployment',
  'settings.saveFailed': 'The setting wasn’t saved',
  'auto.label': 'Auto',
  'auto.badge': 'EXP',
  'auto.description': 'Automatically judge whether the agent’s actions are dangerous before they run, without a sandbox.',
  'auto.confirm.title': 'Enable Auto permission (experimental)?',
  'auto.confirm.description': 'With Auto mode enabled, commands from the model run without asking for your confirmation. Instead, a separate model reviews them first and automatically blocks dangerous ones, while allowed commands run directly. Automated review isn’t foolproof and can still miss unsafe actions.',
  'auto.confirm.reviewModel': 'Review model:',
  'auto.confirm.settings': 'Open settings',
  'auto.confirm.cost': 'Using the same model as the conversation adds 30–40% in token costs',
  'auto.confirm.acknowledge': 'I understand these risks and want to continue',
  'auto.confirm.enable': 'Enable Auto',
}

/** Locale key of this namespace. */
export type AutoReviewLocaleKey = keyof typeof en
