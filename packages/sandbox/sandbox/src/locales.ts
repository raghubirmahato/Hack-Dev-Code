/** Locale-owned sandbox approval text; audit inputs remain verbatim. */

import type { EscalationHost } from './escalation.ts'

/** English escalation messages. */
export const en = {
  escalation: (mode: string, justification: string): string => `Allow this operation with ${mode} permissions: ${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `Allow this operation on ${host} in ${directory} with ${mode} permissions: ${justification}`,
}
/**
 * Build translations for the existing Client localized-text resolver.
 * @param mode - requested sandbox mode.
 * @param justification - raw model justification, preserved in every translation.
 * @param host - the execution host the call runs on, named in every translation; absent for this host.
 * @returns localized approval text.
 */
export function escalationDisplayReason(
  mode: string, justification: string, host?: EscalationHost,
): { en: string } {
  const text = (locale: typeof en): string => host === undefined
    ? locale.escalation(mode, justification)
    : locale.escalationIn(mode, host.name, host.directory, justification)
  return { en: text(en) }
}
