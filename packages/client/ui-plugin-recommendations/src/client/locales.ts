
/** Keys shared by every card dictionary. */
export type RecommendationKey = keyof typeof en

/** English card copy. */
export const en = {
  official: 'Official plugin',
  dismiss: 'Not now',
  detailsFor: 'View details: {title}',
  'version-error': 'This plugin is incompatible with this DSH version. Update DSH and retry.',
  'management-error': 'Could not enable the plugin. Open its details to check the error and retry.',
  enable: 'Enable',
  working: 'Working…',
  'restart-required': 'Saved. Restart DSH to apply.',
  enableFailedToast: 'Could not enable',
  installFailedToast: 'Could not install',
  dismissFailedToast: 'Action failed. Try again later.',
  failed: 'Could not enable. Retry or check Plugins.',
  retry: 'Retry enabling',
  unconfirmed: 'Could not confirm whether the plugin was enabled. Retry to check.',
  retryLookup: 'Try again',
  unavailable: 'This plugin cannot be enabled now. Check Plugins.',
  unknown: 'This recommendation is unavailable. Reopen the conversation.',
  'access-denied': 'You do not have permission to change this profile.',
  'not-live-root': 'Use this recommendation in its original conversation.',
  closing: 'The service is reloading. Try again shortly.',
  transport: 'Could not confirm the result. Refresh and try again.',
  install: 'Install and enable',
  installing: 'Installing…',
  connect: 'Connect account',
  'builds-blocked': 'These packages have install scripts that pnpm did not run. Once allowed, the scripts run here with your permissions, and the permission is saved in this profile. Allow only packages you trust.',
  approveBuilds: 'Allow these scripts and retry',
  'install-failed': 'Could not install. Retry, or install it from Connectors in Plugins.',
} satisfies Record<RecommendationKey, string>
