/** Copy for Remote connection settings and owner approval. */
export const en = {
  'pairing.title': 'Pairing requests',
  'pairing.description': 'Open this app on the other device and request pairing. Compare the codes before approving.',
  'pairing.permission': 'Approval gives that browser full access to this app, including approving other devices.',
  'pairing.code': 'Pairing code',
  'pairing.sourceIp': 'Source IP',
  'pairing.sourceIpUnknown': 'Unknown',
  'pairing.approve': 'Approve',
  'pairing.deny': 'Deny',
  'pairing.retry': 'Retry',
  'pairing.loading': 'Loading pairing requests',
  'pairing.readFailed': 'Could not load requests. Retry to refresh the list.',
  'pairing.approved': 'Request approved',
  'pairing.denied': 'Request denied',
  'pairing.unavailable': 'This request is no longer awaiting approval',
  'pairing.failed': 'Could not confirm your decision. Refresh the list before trying again.',
} as const

/** Keys shared by the pairing dictionaries. */
export type PairingLocaleKey = keyof typeof en
