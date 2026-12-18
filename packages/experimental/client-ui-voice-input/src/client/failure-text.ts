/** Locale-owned messages shared by microphone preview and dictation. */
import type { PropsLocale } from '@hackdevcode/dsh-client-ui-slots/client'
import { RecordingError } from './audio.ts'
import type { NS } from './locales.ts'

/** Longest user-visible failure text shared by composer alerts and voice settings. */
export const MAX_ALERT_TEXT_CHARS = 240

/**
 * Bound alert copy while keeping wide characters well-formed.
 * @param text - raw or translated failure text.
 * @returns text unchanged when within the bound, or a surrogate-safe prefix.
 */
export function boundAlertText(text: string): string {
  if (text.length <= MAX_ALERT_TEXT_CHARS) return text
  const cut = text.slice(0, MAX_ALERT_TEXT_CHARS)
  const tail = cut.charCodeAt(cut.length - 1)
  // An astral character straddling the cap would otherwise render as a lone surrogate.
  return tail >= 0xd800 && tail <= 0xdbff ? cut.slice(0, -1) : cut
}

/**
 * Translate a capture or transcription failure.
 * @param failure - the rejected value.
 * @param t - the active voice-input translator.
 * @returns localized failure text.
 */
export function failureText(failure: unknown, t: PropsLocale<typeof NS>['t']): string {
  return boundAlertText(failure instanceof RecordingError ? t(failure.kind)
    : t('failed', { message: failure instanceof Error ? failure.message : String(failure) }))
}
