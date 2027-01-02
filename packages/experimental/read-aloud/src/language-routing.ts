/** Script and language detection for automatic voice routing across Kokoro (English) and Piper (Hindi/Nepali). */
import type { SynthesisProviderView, SynthesisSnapshot } from '@hackdevcode/dsh-text-to-speech/types'
import { speechText } from './speech-text.ts'

/** Script family detected from the dominant letters in spoken reply text. */
export type SpeechScript = 'devanagari' | 'latin' | 'other'

/** Normalized language codes routed by automatic voice selection. */
export type RoutedSpeechLanguage = 'en' | 'hi' | 'ne'

/** Caller hints disambiguating languages that share the Devanagari script (Hindi vs Nepali). */
export interface SpeechLanguageHint {
  /** Explicit conversation or UI language preference (e.g. `ne`, `ne-NP`, `hi`, `hi-IN`, `en`). */
  readonly conversationLanguage?: string
  /** Last language detected by speech-to-text in the active session (e.g. `ne`, `hi`, `en`). */
  readonly lastDetectedSpeechLanguage?: string
}

/** Selected synthesis provider, voice, and resolved language for one utterance or reply. */
export interface ResolvedVoiceRoute {
  readonly provider: SynthesisProviderView
  readonly voice: string
  readonly language: RoutedSpeechLanguage
}

/** High-signal Nepali grammatical words in Devanagari (`\uXXXX` escapes keep source English-only). */
const NEPALI_MARKERS: readonly string[] = [
  '\u091b', // cha
  '\u091b\u0941', // chu
  '\u091b\u0928\u094d', // chan
  '\u091b\u094c\u0902', // chaun
  '\u0924\u092a\u093e\u0908\u0902', // tapai
  '\u0924\u092a\u093e\u0908', // tapai (variant)
  '\u092d\u092f\u094b', // bhayo
  '\u0917\u0930\u094d\u0928\u0941', // garnu
  '\u0917\u0930\u094d\u0928\u0941\u0939\u094b\u0938\u094d', // garnuhos
  '\u0928\u0947\u092a\u093e\u0932\u0940', // Nepali
  '\u0915\u0947 \u091b', // ke cha
]

/** Common Hindi words that Nepali does not use. */
const HINDI_MARKERS: readonly string[] = [
  '\u0939\u0948', // hai
  '\u0939\u0948\u0902', // hain
  '\u0939\u0942\u0901', // hun
  '\u0939\u0942\u0902', // hun (variant)
  '\u0914\u0930', // aur
  '\u0928\u0939\u0940\u0902', // nahin
  '\u0915\u094d\u092f\u093e', // kya
  '\u0906\u092a', // aap
  '\u0917\u092f\u093e', // gaya
  '\u092e\u0947\u0902', // mein
]

function normalizeLangHint(raw?: string): 'hi' | 'ne' | 'en' | undefined {
  if (raw === undefined) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === 'ne' || lower.startsWith('ne-') || lower.startsWith('ne_') || lower === 'nepali') return 'ne'
  if (lower === 'hi' || lower.startsWith('hi-') || lower.startsWith('hi_') || lower === 'hindi') return 'hi'
  if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_') || lower === 'english') return 'en'
  return undefined
}

/**
 * Inspect visible letters to determine whether text is predominantly Devanagari or Latin script.
 * @param text - plain or markdown reply text.
 * @returns detected dominant script family.
 */
export function detectSpeechScript(text: string): SpeechScript {
  let devanagari = 0
  let latin = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x0900 && code <= 0x097f) devanagari += 1
    else if ((code >= 0x0041 && code <= 0x005a) || (code >= 0x0061 && code <= 0x007a)) latin += 1
  }
  if (devanagari === 0 && latin === 0) return 'other'
  // A Hindi or Nepali reply often holds English names, while an English one with a short Devanagari title stays English.
  if (devanagari > 0 && devanagari >= Math.ceil((devanagari + latin) * 0.35)) return 'devanagari'
  return latin > 0 ? 'latin' : 'other'
}

/**
 * Resolve the target spoken language for a reply using script detection and optional conversation/ASR hints.
 * Devanagari text resolves to Nepali or Hindi by its own words, then by conversation language and last detected speech
 * language: the person may ask in one language for an answer in another.
 * Latin text resolves to English.
 * @param text - reply text to be spoken.
 * @param hint - optional conversation language and last detected ASR language.
 * @returns `'hi'`, `'ne'`, or `'en'`.
 */
export function detectSpeechLanguage(text: string, hint: SpeechLanguageHint = {}): RoutedSpeechLanguage {
  const tokens = new Set(text.split(/[\s\u0964.,!?]+/u).filter(Boolean))
  const nepali = NEPALI_MARKERS.filter(marker => marker.includes(' ') ? text.includes(marker) : tokens.has(marker)).length
  const hindi = HINDI_MARKERS.filter(marker => tokens.has(marker)).length
  // One Hindi or Nepali word of grammar makes the sentence theirs, however long the English title in it is.
  const script = nepali + hindi > 0 ? 'devanagari' : detectSpeechScript(text)
  const convLang = normalizeLangHint(hint.conversationLanguage)
  const detectedLang = normalizeLangHint(hint.lastDetectedSpeechLanguage)

  if (script === 'devanagari') {
    if (nepali !== hindi) return nepali > hindi ? 'ne' : 'hi'
    if (convLang === 'ne' || convLang === 'hi') return convLang
    if (detectedLang === 'ne' || detectedLang === 'hi') return detectedLang
    return 'hi'
  }
  return 'en'
}

function findProviderWithVoice(
  providers: readonly SynthesisProviderView[],
  voice: string,
): SynthesisProviderView | undefined {
  return providers.find(provider => provider.availability.phase === 'ready' && provider.voices.includes(voice))
}

function findVoiceByPrefix(
  providers: readonly SynthesisProviderView[],
  prefix: string,
): { readonly provider: SynthesisProviderView; readonly voice: string } | undefined {
  for (const provider of providers) {
    if (provider.availability.phase !== 'ready') continue
    const match = provider.voices.find(voice => voice.startsWith(prefix))
    if (match !== undefined) return { provider, voice: match }
  }
  return undefined
}

/**
 * Choose the best synthesis provider and voice for `text` across registered TTS providers, honoring user
 * per-language overrides first, then script/language defaults (Devanagari -> Piper Hindi/Nepali, Latin -> Kokoro English).
 * @param snapshot - current `ctx.textToSpeech.snapshot()`.
 * @param text - spoken text used for script and language detection.
 * @param hint - optional conversation language or last detected ASR language.
 * @returns resolved provider, voice, and language, or `undefined` when no provider is registered.
 */
export function selectVoiceForText(
  snapshot: SynthesisSnapshot,
  text: string,
  hint: SpeechLanguageHint = {},
): ResolvedVoiceRoute | undefined {
  const language = detectSpeechLanguage(text, hint)
  const overrideVoice = snapshot.voiceByLanguage?.[language]
  if (overrideVoice !== undefined) {
    const overrideProvider = findProviderWithVoice(snapshot.providers, overrideVoice)
    if (overrideProvider !== undefined) {
      return { provider: overrideProvider, voice: overrideVoice, language }
    }
  }

  if (language === 'ne') {
    const nepali = findVoiceByPrefix(snapshot.providers, 'ne_NP-')
    if (nepali !== undefined) return { ...nepali, language }
  } else if (language === 'hi') {
    const hindi = findVoiceByPrefix(snapshot.providers, 'hi_IN-')
    if (hindi !== undefined) return { ...hindi, language }
  }

  const primary = snapshot.providers.find(provider => provider.id === snapshot.selected)
    ?? snapshot.providers.find(provider => provider.availability.phase === 'ready')
  if (primary === undefined) return undefined
  return { provider: primary, voice: primary.voice, language }
}

/**
 * A small English voice that can speak while the preferred one is still being downloaded.
 * @param snapshot - current `ctx.textToSpeech.snapshot()`.
 * @param route - the preferred voice.
 * @returns the small voice, or undefined for other languages, or when it is the preferred voice or none is offered.
 */
export function quickVoice(snapshot: SynthesisSnapshot, route: ResolvedVoiceRoute): ResolvedVoiceRoute | undefined {
  if (route.language !== 'en') return undefined
  const small = findVoiceByPrefix(snapshot.providers, 'en_US-')
  return small === undefined || small.voice === route.voice ? undefined : { ...small, language: 'en' }
}

/** Spoken for a reply that holds only a table, code or a picture. */
const ON_SCREEN: Readonly<Record<RoutedSpeechLanguage, string>> = {
  en: 'The answer is on the screen.',
  hi: '\u091c\u0935\u093e\u092c \u0938\u094d\u0915\u094d\u0930\u0940\u0928 \u092a\u0930 \u0939\u0948\u0964',
  ne: '\u091c\u0935\u093e\u092b \u0938\u094d\u0915\u094d\u0930\u093f\u0928\u092e\u093e \u091b\u0964',
}

/** Text of a reply beyond this is not looked at for speech. */
const LONG_REPLY_CHARS = 4_000

/** A sentence with its end mark; a mark inside a number or a name is not followed by a space. */
const SENTENCE = /[^\s][\s\S]*?(?:[.!?\u0964]+(?=\s|$)|$)/gu

/** Web addresses, then Windows and Unix paths of at least two parts. */
const WEB_ADDRESS = /\b(?:https?:\/\/|www\.)([^\s/)]+)[^\s)]*/giu
const FILE_PATH = /(?:\b[a-z]:[\\/]|~\/|(?<![\p{L}\p{M}\p{N}_/])\/)(?:[^\s\\/"'<>|]+[\\/])+([^\s\\/"'<>|]*)/giu

/**
 * Say an address by its site and a path by its last part, and end every line with a pause.
 * @param plain - text from `speechText`.
 * @returns one line that sounds natural.
 */
export function sayable(plain: string): string {
  // A voice reads an emoji by its name.
  const text = plain.replace(/[\p{Extended_Pictographic}\u{fe0f}\u{200d}\u{1f3fb}-\u{1f3ff}]+/gu, '')
  return text
    .replace(WEB_ADDRESS, (address, host: string) => `${host.replace(/^www\./iu, '').replace(/[.,;:!?]+$/u, '')}${/[.,;:!?]+$/u.exec(address)?.[0] ?? ''}`)
    .replace(FILE_PATH, (path, name: string) => name.length > 0 ? name : path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path)
    .split('\n').map(line => line.trim()).filter(Boolean)
    .map(line => /[.!?,;:\u0964]$/u.test(line) ? line : `${line}.`).join(' ')
    .replace(/\s+/gu, ' ').replace(/([^.!?,;:\u0964])\.$/u, (end, last: string) => text.trimEnd().endsWith('.') ? end : last)
}

/**
 * Cut text into sentences, so the first can be heard while the next is synthesized. A very short one joins the next.
 * @param text - plain text of one line.
 * @returns the pieces in order.
 */
export function spokenSentences(text: string): string[] {
  const pieces: string[] = []
  let short = ''
  for (const [sentence] of text.matchAll(SENTENCE)) {
    const piece = `${short}${sentence}`
    if (piece.length < 16) {
      short = `${piece} `
      continue
    }
    pieces.push(piece)
    short = ''
  }
  if (short.length > 0) pieces.push(short.trim())
  return pieces
}

/**
 * Choose what Live talk says of a reply while the full text stays on screen: as many whole sentences from the start as
 * fit, and always the question the reply ends with, because the person has to answer it.
 * @param markdown - full assistant reply markdown.
 * @param maxChars - longest spoken text (default: 260).
 * @param hint - languages of the conversation, for a reply without readable text.
 * @returns plain text ready for speech synthesis.
 */
export function summarizeForSpeech(markdown: string, maxChars = 260, hint: SpeechLanguageHint = {}): string {
  const text = speechText(markdown)
  // Only the beginning and the last sentence can be said, however long the reply is.
  const plain = sayable(text.length > LONG_REPLY_CHARS ? `${text.slice(0, LONG_REPLY_CHARS / 2)}\n${text.slice(-LONG_REPLY_CHARS / 2)}` : text)
  if (plain.length === 0) {
    if (markdown.trim().length === 0) return ''
    return ON_SCREEN[normalizeLangHint(hint.conversationLanguage) ?? normalizeLangHint(hint.lastDetectedSpeechLanguage) ?? 'en']
  }
  if (plain.length <= maxChars) return plain
  const sentences = [...plain.matchAll(SENTENCE)].map(([sentence]) => sentence)
  const last = sentences.at(-1) ?? ''
  const question = sentences.length > 1 && last.endsWith('?') && last.length <= maxChars ? last : ''
  const room = maxChars - (question.length === 0 ? 0 : question.length + 1)
  let said = ''
  for (const sentence of question.length === 0 ? sentences : sentences.slice(0, -1)) {
    const next = said.length === 0 ? sentence : `${said} ${sentence}`
    if (next.length > room) break
    said = next
  }
  if (said.length > 0) return question.length === 0 ? said : `${said} ${question}`
  if (question.length > 0) return question
  const cut = plain.slice(0, maxChars)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim()}.`
}
