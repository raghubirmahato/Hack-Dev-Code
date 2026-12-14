/** Locale-owned application casting controls. */
import { assertNever } from '@hackdevcode/dsh-util-values'
import type { AppCastFailureCode } from '../types.ts'

/** en preview controls. */
export const en = {
  title: 'Application cast',
  active: 'Operating',
  close: 'Close {name}',
  openPermissions: 'Open permissions',
  retry: 'Retry',
  failureScreenRecordingRequired: 'Allow Screen Recording for DSH Computer Use to preview windows',
  failureUnavailable: 'Live previews are unavailable in this Desktop',
  failureCapture: 'The preview could not start',
  failureDisplay: 'The preview picture could not be shown',
}
/** Registered preview strings. */
export type AppCastKey = keyof typeof en
/**
 * Locale key naming what the person has to do about a failed capture.
 * @param code Classification of the failure.
 * @returns The key of the failure notice.
 */
export function failureKey(code: AppCastFailureCode): AppCastKey {
  switch (code) {
    case 'screen-recording-required': return 'failureScreenRecordingRequired'
    case 'capture-unavailable': return 'failureUnavailable'
    case 'capture-failed': return 'failureCapture'
    /* v8 ignore next -- the generated Remote codec validates this closed union. */
    default: return assertNever(code)
  }
}
