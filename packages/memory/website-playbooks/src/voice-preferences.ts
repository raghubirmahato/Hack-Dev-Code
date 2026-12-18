/**
 * Deterministic detection and prompt rendering for Live voice phrasing preferences learned from
 * explicit spoken corrections such as "be brief" or "speak in Nepali".
 * @module @hackdevcode/dsh-website-playbooks/voice-preferences
 */

import type { VoicePreference, VoicePreferenceKey } from './types.ts'

/** One explicit preference extracted from a spoken correction. */
export interface DetectedVoicePreference {
  /** Preference family. */
  readonly key: VoicePreferenceKey
  /** Normalized value for the family. */
  readonly value: string
}

/** All recognized Live voice preference families. */
export const VOICE_PREFERENCE_KEYS: readonly VoicePreferenceKey[] = ['brevity', 'language', 'confirm-before-action']

/** Maximum evidence count retained per preference to keep confidence bounded. */
export const MAX_VOICE_PREFERENCE_EVIDENCE = 1_000

/** Maximum stored sample length for privacy- and size-bounded evidence excerpts. */
export const MAX_VOICE_PREFERENCE_SAMPLE = 200

/** Minimum confidence required for a learned preference to enter model guidance. */
export const MIN_VOICE_PREFERENCE_CONFIDENCE = 0.5

/**
 * Check whether a stored key is a recognized voice preference family.
 * @param value - candidate key value.
 * @returns true when the value belongs to {@link VoicePreferenceKey}.
 */
export function isVoicePreferenceKey(value: unknown): value is VoicePreferenceKey {
  return value === 'brevity' || value === 'language' || value === 'confirm-before-action'
}

const LANGUAGE_NAME_TO_CODE: Readonly<Record<string, string>> = {
  arabic: 'ar',
  bengali: 'bn',
  chinese: 'zh',
  dutch: 'nl',
  english: 'en',
  french: 'fr',
  german: 'de',
  hindi: 'hi',
  indonesian: 'id',
  italian: 'it',
  japanese: 'ja',
  korean: 'ko',
  nepali: 'ne',
  nepalese: 'ne',
  polish: 'pl',
  portuguese: 'pt',
  russian: 'ru',
  sinhala: 'si',
  spanish: 'es',
  tamil: 'ta',
  telugu: 'te',
  thai: 'th',
  turkish: 'tr',
  urdu: 'ur',
  vietnamese: 'vi',
}

const LANGUAGE_CODE_TO_NAME: Readonly<Record<string, string>> = {
  ar: 'Arabic',
  bn: 'Bengali',
  de: 'German',
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  hi: 'Hindi',
  id: 'Indonesian',
  it: 'Italian',
  ja: 'Japanese',
  ko: 'Korean',
  ne: 'Nepali',
  nl: 'Dutch',
  pl: 'Polish',
  pt: 'Portuguese',
  ru: 'Russian',
  si: 'Sinhala',
  ta: 'Tamil',
  te: 'Telugu',
  th: 'Thai',
  tr: 'Turkish',
  ur: 'Urdu',
  vi: 'Vietnamese',
  zh: 'Chinese',
}

const CONCISE_PATTERN = new RegExp(
  '\\b(?:be (?:more )?(?:brief|concise)|shorter|keep it short|less detail|less details'
  + '|short answer|answer briefly|just answer)\\b',
  'iu',
)
const DETAILED_PATTERN = new RegExp(
  '\\b(?:more detail|more details|explain more|longer|elaborate|tell me more'
  + '|in more detail|answer in detail)\\b',
  'iu',
)
const CONFIRM_PATTERN = new RegExp(
  '\\b(?:ask me before|ask before|confirm (?:with me )?before|check with me before'
  + '|ask me first|double check with me)\\b',
  'iu',
)
const LANGUAGE_PATTERN = /\b(?:speak|reply|respond|answer|talk)(?:\s+to\s+me)?\s+in\s+([a-z]+(?:[ -][a-z]+){0,2})/iu

/** Devanagari command words that follow a language name in a spoken reply-language request. */
const DEVANAGARI_VERBS: readonly string[] = [
  '\u092c\u094b\u0932\u094b', // bolo
  '\u092c\u094b\u0932\u094d\u0928\u0941\u0939\u094b\u0938\u094d', // bolnuhos
  '\u092c\u094b\u0932\u094d\u0928', // bolna
  '\u092c\u094b\u0932', // bol
  '\u092c\u093e\u0924', // baat
  '\u091c\u0935\u093e\u092c', // jawab
  '\u0909\u0924\u094d\u0924\u0930', // uttar
  '\u0915\u0939\u094b', // kaho
  '\u0932\u093f\u0916\u094b', // likho
  '\u0938\u092e\u091d\u093e\u0913', // samjhao
  '\u0938\u092e\u091d\u094b', // samjho
  '\u0938\u092e\u091d', // samajh
  '\u092d\u0928\u094d\u0928\u0941\u0939\u094b\u0938\u094d', // bhannuhos
  '\u092d\u0928', // bhan
  '\u0915\u0941\u0930\u093e', // kura
  '\u092c\u0924\u093e\u0913', // batao
  '\u092c\u0924\u093e\u0909\u0928\u0941\u0939\u094b\u0938\u094d', // bataunuhos
  '\u092c\u0924\u093e\u090a', // batau
  '\u092c\u0924\u093e', // bata
  '\u092c\u0941\u091d\u094d\u0928\u0941\u0939\u094b\u0938\u094d', // bujhnuhos
  '\u092c\u0941\u091d', // bujh
  '\u0926\u0947\u090a', // deu
  '\u0926\u093f\u0928\u0941\u0939\u094b\u0938\u094d', // dinuhos
]
const DEVANAGARI_COMMAND = `(?:${DEVANAGARI_VERBS.join('|')})(?=[\\s\\u0964.,!?]|$)`
const DEVANAGARI_POSTPOSITION = '(?:\\s*(?:\u092e\u0947\u0902|\u092e\u093e))?'
const DEVANAGARI_HINDI_NAMES = '\u0939\u093f\u0902\u0926\u0940|\u0939\u093f\u0928\u094d\u0926\u0940'
const DEVANAGARI_NEPALI_NAMES = '\u0928\u0947\u092a\u093e\u0932\u0940'
const DEVANAGARI_ENGLISH_NAMES = '\u0905\u0902\u0917\u094d\u0930\u0947\u091c\u0940|\u0907\u0902\u0917\u094d\u0932\u093f\u0936'
const DEVANAGARI_LANGUAGE_PATTERNS: readonly { readonly code: string; readonly pattern: RegExp }[] = [
  { code: 'hi', pattern: new RegExp('(?:' + DEVANAGARI_HINDI_NAMES + ')' + DEVANAGARI_POSTPOSITION
    + '\\s*' + DEVANAGARI_COMMAND, 'u') },
  { code: 'ne', pattern: new RegExp(DEVANAGARI_NEPALI_NAMES + DEVANAGARI_POSTPOSITION
    + '\\s*' + DEVANAGARI_COMMAND, 'u') },
  { code: 'en', pattern: new RegExp('(?:' + DEVANAGARI_ENGLISH_NAMES + ')' + DEVANAGARI_POSTPOSITION
    + '\\s*' + DEVANAGARI_COMMAND, 'u') },
]
const ROMANIZED_LANGUAGE_PATTERN = '\\b(hindi|nepali|english|nepalima|hindima)\\b(?:\\s+(?:me|mein|ma))?\\s+'
  + '(?:bolo|bol|bolnu|bolnuhos|baat\\s+(?:karo|kar|gara|gar)|kura\\s+(?:gara|gar|karo|kar)'
  + '|jawab\\s+(?:do|de|deu|dinuhos|dinu)|jawaab\\s+(?:do|de)|batao|batau|bhan|bhannuhos|samjhao|samjha)\\b'
const ROMANIZED_LANGUAGE_REGEX = new RegExp(ROMANIZED_LANGUAGE_PATTERN, 'iu')

const DEVANAGARI_CONCISE_TERMS: readonly string[] = [
  '\u091b\u094b\u091f\u093e', // chhota
  '\u091b\u094b\u091f\u094b', // chhoto
  '\u091b\u094b\u091f\u0915\u0930\u0940\u092e\u093e', // chhotakarima
  '\u0938\u0902\u0915\u094d\u0937\u0947\u092a', // sankshep
  '\u0938\u0902\u0915\u094d\u0937\u093f\u092a\u094d\u0924', // sankshipt
  '\u0925\u094b\u0930\u0948', // thore
  '\u0915\u092e \u0936\u092c\u094d\u0926\u094b\u0902 \u092e\u0947\u0902', // kam shabdon mein
  '\u0915\u092e \u092e\u0947\u0902', // kam mein
]
const DEVANAGARI_DETAILED_TERMS: readonly string[] = [
  '\u0935\u093f\u0938\u094d\u0924\u093e\u0930', // vistar
  '\u0935\u093f\u0938\u094d\u0924\u0943\u0924', // vistrit
  '\u092c\u093f\u0938\u094d\u0924\u093e\u0930', // bistar
]
const DEVANAGARI_CONFIRM_TERMS: readonly string[] = [
  '\u092a\u0939\u0932\u0947 \u092a\u0942\u091b', // pahle poochh
  '\u092a\u0939\u0932\u0947 \u092a\u0941\u091b', // pahle puchh
  '\u092a\u0939\u093f\u0932\u0947 \u0938\u094b\u0927', // pahile sodh
  '\u092e\u0941\u091d\u0938\u0947 \u092a\u0942\u091b', // mujhse poochh
  '\u092e\u0941\u091d\u0938\u0947 \u092a\u0941\u091b', // mujhse puchh
  '\u092e\u0932\u093e\u0908 \u0938\u094b\u0927', // malai sodh
  '\u092a\u0942\u091b\u0915\u0930', // poochhkar
  '\u092a\u0941\u091b\u0915\u0930', // puchhkar
  '\u0938\u094b\u0927\u0947\u0930', // sodhera
  '\u092a\u0941\u0937\u094d\u091f\u093f', // pushti
  '\u0905\u0928\u0941\u092e\u0924\u093f', // anumati
  '\u092a\u0915\u094d\u0915\u093e \u0917\u0930', // pakka gar
  '\u0938\u0932\u094d\u0932\u093e\u0939 \u0932\u0947', // sallah le
  '\u0907\u091c\u093e\u091c\u0924', // ijazat
]
const ROMANIZED_CONCISE_PATTERN = new RegExp(
  '\\b(?:chhota|chota|chhoto|choto)\\b.*\\b(?:jawab|jawaab|batao|batau|bolo|kaho|likho|samjhao|deu|dinuhos)\\b'
  + '|\\b(?:sankshep|sankshipt|thore)\\b|\\bkam (?:shabdon|shabdo)\\b',
  'iu',
)
const ROMANIZED_DETAILED_PATTERN = /\b(?:vi?sta+r\w*|bi?sta+r\w*|vistrit|bistrit)\b|\bdetail\s+(?:ma|mein|me|se)\b/iu
const ROMANIZED_CONFIRM_PATTERN = new RegExp(
  '\\b(?:mujhse|mujh\\s+se)\\s+(?:pooch|puch)|\\b(?:pehle|pahle|pahile)\\s+(?:pooch|puch|sodh)'
  + '|\\bmalai\\s+sodh\\b|\\bsodhera\\b|\\b(?:poochkar|puchkar)\\b|\\bpushti\\b|\\banumati\\b'
  + '|\\bijazat\\b|\\bpakka\\s+gar\\b|\\bsallah\\s+le\\b',
  'iu',
)

function includesAny(text: string, terms: readonly string[]): boolean {
  return terms.some(term => text.includes(term))
}

/**
 * Detect explicit Live voice response preferences in a spoken correction.
 * @param utterance - transcribed correction text.
 * @returns zero or more normalized preferences, in deterministic key order.
 */
export function detectVoicePreferences(utterance: string): DetectedVoicePreference[] {
  const text = utterance.normalize('NFC').trim()
  if (text.length === 0) return []
  const detected: DetectedVoicePreference[] = []

  const language = detectLanguage(text)
  if (language !== undefined) detected.push({ key: 'language', value: language })

  const concise = CONCISE_PATTERN.test(text) || ROMANIZED_CONCISE_PATTERN.test(text)
    || includesAny(text, DEVANAGARI_CONCISE_TERMS)
  const detailed = DETAILED_PATTERN.test(text) || ROMANIZED_DETAILED_PATTERN.test(text)
    || includesAny(text, DEVANAGARI_DETAILED_TERMS)
  if (concise && !detailed) detected.push({ key: 'brevity', value: 'concise' })
  else if (detailed && !concise) detected.push({ key: 'brevity', value: 'detailed' })

  if (CONFIRM_PATTERN.test(text) || ROMANIZED_CONFIRM_PATTERN.test(text)
    || includesAny(text, DEVANAGARI_CONFIRM_TERMS)) {
    detected.push({ key: 'confirm-before-action', value: 'always' })
  }
  return detected
}

function detectLanguage(text: string): string | undefined {
  const match = LANGUAGE_PATTERN.exec(text)
  if (match !== null) {
    const phrase = match[1]?.trim().toLowerCase()
    if (phrase === undefined || phrase.length === 0) return undefined
    const words = phrase.split(/[ -]+/u)
    for (let count = words.length; count >= 1; count -= 1) {
      const candidate = words.slice(0, count).join(' ')
      const code = LANGUAGE_NAME_TO_CODE[candidate]
      if (code !== undefined) return code
    }
    return undefined
  }
  for (const entry of DEVANAGARI_LANGUAGE_PATTERNS) {
    if (entry.pattern.test(text)) return entry.code
  }
  const romanized = ROMANIZED_LANGUAGE_REGEX.exec(text)
  if (romanized === null) return undefined
  const alias = romanized[1]?.toLowerCase() ?? ''
  if (alias === 'nepali' || alias === 'nepalima') return 'ne'
  if (alias === 'hindi' || alias === 'hindima') return 'hi'
  return alias === 'english' ? 'en' : undefined
}

/**
 * Compute the beta-smoothed confidence reported for a preference.
 * @param evidenceCount - positive evidence count.
 * @returns confidence in `(0, 1]`.
 */
export function voicePreferenceConfidence(evidenceCount: number): number {
  const bounded = Math.max(0, Math.min(MAX_VOICE_PREFERENCE_EVIDENCE, Math.floor(evidenceCount)))
  return bounded / (bounded + 1)
}

/**
 * Render one learned preference as a single model-facing guidance sentence.
 * @param preference - learned preference with confidence.
 * @returns guidance sentence, or undefined for an unrecognized or low-confidence value.
 */
export function renderVoicePreference(preference: VoicePreference): string | undefined {
  if (preference.confidence < MIN_VOICE_PREFERENCE_CONFIDENCE) return undefined
  if (preference.key === 'brevity') {
    if (preference.value === 'concise') return '- Keep spoken replies concise: one or two short sentences with only the result or next step.'
    if (preference.value === 'detailed') return '- Give spoken replies with enough detail: explain the key steps and result in a few sentences.'
    return undefined
  }
  if (preference.key === 'language') {
    if (!/^[a-z]{2}$/u.test(preference.value)) return undefined
    const name = LANGUAGE_CODE_TO_NAME[preference.value]
    if (name === undefined) return undefined
    return `- Reply in ${name} (${preference.value}) during Live talk unless asked to switch.`
  }
  if (preference.value === 'always') {
    return '- Confirm with the person before taking actions during Live talk, not only before destructive actions.'
  }
  return undefined
}

/**
 * Build the fixed per-session Live talk guidance block from learned preferences.
 * @param preferences - learned preferences ordered as stored.
 * @returns prompt block text, or undefined when no preference is usable.
 */
export function buildVoicePreferenceGuidance(preferences: readonly VoicePreference[]): string | undefined {
  const lines = preferences
    .map(renderVoicePreference)
    .filter((line): line is string => line !== undefined)
  if (lines.length === 0) return undefined
  return [
    '# Live talk learned preferences',
    '',
    'The person previously corrected these spoken-response preferences. Follow them unless they ask otherwise in this turn:',
    ...lines,
  ].join('\n')
}
