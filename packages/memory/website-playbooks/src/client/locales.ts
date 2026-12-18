/** Typed English dictionary for the exported `PlaybookProposalCard` presentation component. */

/** English templates for {@link PlaybookProposalCard}. */
export const playbookProposalEnglish = {
  'appliedInitial': 'Applied playbook change for {domain}.',
  'rejectedInitial': 'Rejected proposal for {domain}.',
  'rolledBackPrefix': 'Rolled back: {reason}',
  'appliedVersion': 'Applied v{version} for {domain}.',
  'rolledBackEval': 'Rolled back after eval check: {reason}',
  'applyFailed': 'Failed to apply website playbook change.',
  'rejected': 'Rejected proposal for {domain}.',
  'rejectFailed': 'Failed to reject website playbook proposal.',
  'regionLabel': 'Website playbook proposal for {domain}',
  'evidenceOne': '{count} evidence item',
  'evidenceOther': '{count} evidence items',
  'currentSteps': 'Current steps',
  'proposedSteps': 'Proposed steps',
  'evidence': 'Evidence',
  'moreEvidence': '+{count} more',
  'applying': 'Applying...',
  'accept': 'Accept change',
  'rejecting': 'Rejecting...',
  'reject': 'Reject',
} satisfies Record<string, string>

/** Dictionary key union for {@link playbookProposalEnglish}. */
export type PlaybookProposalLocaleKey = keyof typeof playbookProposalEnglish

/**
 * Resolve one localized template and substitute named `{name}` placeholders.
 * @param key - typed dictionary key.
 * @param params - placeholder values keyed by their name in the template.
 * @returns localized text safe to render.
 */
export function tPlaybookProposal(
  key: PlaybookProposalLocaleKey,
  params: Readonly<Record<string, string | undefined>> = {},
): string {
  return playbookProposalEnglish[key].replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = params[name]
    return value === undefined ? match : value
  })
}
