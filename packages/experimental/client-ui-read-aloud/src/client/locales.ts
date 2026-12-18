/** Locale-owned copy for experimental read-aloud. */
import type {} from '@hackdevcode/dsh-client-ui-slots/client'

/** Dictionary namespace for every read-aloud control. */
export const NS = 'read-aloud'

/** Every dictionary key. */
export type ReadAloudKey = keyof typeof en

/** English dictionary with the same complete key set. */
export const en = {
  'read': 'Read aloud',
  'stop': 'Stop reading',
  'notice.no-text': 'This reply has no text to read aloud',
  'notice.failed': 'Reading was interrupted. Select Read aloud again to continue',
  'notice.rate-limited': 'Too many speech synthesis requests. Select Read aloud again in a moment to continue',
  'notice.service-unavailable': 'Speech synthesis is unavailable right now. Select Read aloud again in a moment to continue',
  'notice.timeout': 'Speech synthesis timed out. Select Read aloud again to continue',
  'notice.service-error': 'Speech synthesis failed. Select Read aloud again to continue',
  'notice.sign-in-required': 'Reading aloud requires a DeepSeek account sign-in or an API key',
  'notice.api-key-invalid': 'The DeepSeek API key is invalid. Replace it in model settings',
  'notice.quota-exceeded': 'Your DeepSeek balance is too low to continue reading',
  'notice.text-rejected': 'This content cannot be read aloud',
  'settings.signInRequired': 'Sign in to DeepSeek or configure an API key to show the Read aloud button under replies',
  'settings.signIn': 'Sign in to DeepSeek',
  'settings.unavailable': 'Speech synthesis is not ready, so replies cannot be read aloud yet',
  'settings.billing': 'Reading aloud synthesizes one segment at a time as playback advances, and stopping early skips segments that were not requested yet. The bundled voices run locally on this device without an account or cloud API key.',
  'settings.languages': 'Reading supports English, Hindi, and Nepali. Devanagari replies route to Hindi or Nepali voices, and other text uses the English voice.',
  'settings.voice': 'Voice',
  'settings.voiceHindi': 'Hindi voice',
  'settings.voiceNepali': 'Nepali voice',
  'settings.voiceAutomatic': 'Automatic',
  'settings.sample': 'Listen',
  'settings.sampleStop': 'Stop',
  'settings.sampleLanguage': 'en',
  'settings.voiceFailed': 'The voice was not saved. Try again in a moment',
  'voice.stella': 'Stella (female)',
  'voice.tide': 'Tide (male)',
  'sample.unavailable': 'The sample could not be played. Speech synthesis is unavailable right now',
  'sample.credential': 'The sample could not be played. Check your DeepSeek sign-in, API key, or balance',
}

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Experimental read-aloud control, notices, and bundle details. */
    'read-aloud': ReadAloudKey
  }
}
