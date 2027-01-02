/** Localized copy for the Inspector settings page. */

import type { SettingsFormLabels } from '@hackdevcode/dsh-client-ui-primitives/client'
/** Locale keys the settings page renders. */
export type InspectorSettingsLocaleKey = keyof typeof en

/** English copy, checked against the settings dictionary. */
export const en: Record<InspectorSettingsLocaleKey, string> = {
  summary: 'Choose what the inspector records and how it captures Host stalls.',
  networkSection: 'Network',
  stallSection: 'Stall capture',
  invalidHeartbeatOrder: 'Must be smaller than the stall threshold. Lower this value or raise the threshold.',
  invalidThresholdOrder: 'Must be larger than the heartbeat interval. Raise this value or lower the interval.',
  captureFetch: 'Record Host fetch requests',
  captureFetchHint: 'Records every Host fetch call with its request and response headers and bodies for the Network panel; turning it off keeps the requests already recorded.',
  traceSkill: 'Offer the inspector-trace skill',
  traceSkillHint: 'Adds the inspector-trace skill, which reads captured stalls, to the skill catalog of every Agent.',
  profileStalls: 'Capture Host stalls',
  profileStallsHint: 'Continuously profiles the Host main thread and keeps the CPU profile that covers each stall as a capture. The limits below apply only while this is on; turning it off deletes the captures already kept.',
  stallThreshold: 'Stall threshold (ms)',
  stallThresholdHint: 'A Host main thread that does not respond for longer than this counts as stalled.',
  stallHeartbeat: 'Heartbeat interval (ms)',
  stallHeartbeatHint: 'How often the Host main thread is checked for a stall. Must be smaller than the stall threshold; a smaller interval measures stall length more precisely.',
  stallWindow: 'Profile window (ms)',
  stallWindowHint: 'While no stall occurs, the profile restarts after this long, so a capture includes at most about this much time before its stall.',
  stallMaxCapture: 'Capture ongoing stalls after (ms)',
  stallMaxCaptureHint: 'A stall is normally captured when it ends. One still in progress after this long is captured at that point, without waiting for it to end.',
  maxStallProfiles: 'Retained captures',
  maxStallProfilesHint: 'How many captures the inspector keeps, at most {max}; lowering it removes the oldest captures.',
  invalidDuration: 'Enter a whole number of milliseconds, at least 1, or leave blank to use the default.',
  invalidMaxProfiles: 'Enter a whole number from 1 to {max}, or leave blank to use the default.',
  overridden: 'Overridden',
  reset: 'Reset to default',
  readOnly: 'This deployment stores settings read-only.',
  unavailable: 'This plugin is not loaded, so it cannot be configured right now.',
  save: 'Save',
  saving: 'Saving…',
  saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
}

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Inspector settings page copy. */
    inspectorSettings: InspectorSettingsLocaleKey
  }
}

/**
 * The form frame's copy, read from this page's dictionary.
 * @param t - The page's locale reader.
 * @returns The labels the shared settings form renders.
 */
export function formLabels(t: (key: InspectorSettingsLocaleKey) => string): SettingsFormLabels {
  return { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }
}
