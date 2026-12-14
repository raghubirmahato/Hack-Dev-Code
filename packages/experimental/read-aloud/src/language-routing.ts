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
  // Treat text with meaningful Devanagari content (>= 20% of letters) as Devanagari so Hinglish/Nepali replies pick Piper.
  if (devanagari > 0 && devanagari >= Math.ceil((devanagari + latin) * 0.2)) return 'devanagari'
  return latin > 0 ? 'latin' : 'other'
}

/**
 * Resolve the target spoken language for a reply using script detection and optional conversation/ASR hints.
 * Devanagari text resolves to Nepali or Hindi via conversation language, last detected speech language, or Nepali cues.
 * Latin text resolves to English.
 * @param text - reply text to be spoken.
 * @param hint - optional conversation language and last detected ASR language.
 * @returns `'hi'`, `'ne'`, or `'en'`.
 */
export function detectSpeechLanguage(text: string, hint: SpeechLanguageHint = {}): RoutedSpeechLanguage {
  const script = detectSpeechScript(text)
  const convLang = normalizeLangHint(hint.conversationLanguage)
  const detectedLang = normalizeLangHint(hint.lastDetectedSpeechLanguage)

  if (script === 'devanagari') {
    if (convLang === 'ne' || convLang === 'hi') return convLang
    if (detectedLang === 'ne' || detectedLang === 'hi') return detectedLang
    const tokens = new Set(text.split(/[\s\u0964.,!?]+/u).filter(Boolean))
    for (const marker of NEPALI_MARKERS) {
      if (marker.includes(' ') ? text.includes(marker) : tokens.has(marker)) return 'ne'
    }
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
 * Produce a short spoken summary for long assistant replies during Live talk while full text stays on screen.
 * Short replies are returned unchanged; longer replies return the first complete sentence (or bounded excerpt).
 * @param markdown - full assistant reply markdown.
 * @param maxChars - soft maximum length for live spoken output (default: 220).
 * @returns concise plain text ready for speech synthesis.
 */
export function summarizeForSpeech(markdown: string, maxChars = 220): string {
  const plain = speechText(markdown).replace(/\s+/gu, ' ').trim()
  if (plain.length <= maxChars) return plain
  const boundary = /[.!?\u0964](?:\s|$)/gu
  let match: RegExpExecArray | null
  while ((match = boundary.exec(plain)) !== null) {
    const end = match.index + 1
    if (end >= 24 && end <= maxChars) return plain.slice(0, end).trim()
    if (end > maxChars) break
  }
  const cut = plain.slice(0, maxChars)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim()}.`
}
