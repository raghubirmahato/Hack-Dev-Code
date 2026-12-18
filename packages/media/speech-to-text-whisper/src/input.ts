/** Whisper language support and input failures that leave native inference untouched. */
import { HarnessError } from '@hackdevcode/dsh-error'
import { fitPromptPrefix, MAX_PROMPT_BYTES } from '@hackdevcode/dsh-experimental-speech-to-text'
import { validateWave } from '@hackdevcode/dsh-experimental-speech-to-text/wave'

/**
 * Language hints accepted by both provider metadata and native Whisper inference:
 * `auto` plus every OpenAI Whisper language code (100 languages, including
 * English `en`, Nepali `ne`, Hindi `hi`, Urdu `ur`, Bengali `bn`, Tamil `ta`, Cantonese `yue`, etc.).
 */
export const WHISPER_LANGUAGES: readonly string[] = Object.freeze([
  'auto',
  'en', 'zh', 'de', 'es', 'ru', 'ko', 'fr', 'ja', 'pt', 'tr',
  'pl', 'ca', 'nl', 'ar', 'sv', 'it', 'id', 'hi', 'fi', 'vi',
  'he', 'uk', 'el', 'ms', 'cs', 'ro', 'da', 'hu', 'ta', 'no',
  'th', 'ur', 'hr', 'bg', 'lt', 'la', 'mi', 'ml', 'cy', 'sk',
  'te', 'fa', 'lv', 'bn', 'sr', 'az', 'sl', 'kn', 'et', 'mk',
  'br', 'eu', 'is', 'hy', 'ne', 'mn', 'bs', 'kk', 'sq', 'sw',
  'gl', 'mr', 'pa', 'si', 'km', 'sn', 'yo', 'so', 'af', 'oc',
  'ka', 'be', 'tg', 'sd', 'gu', 'am', 'yi', 'lo', 'uz', 'fo',
  'ht', 'ps', 'tk', 'nn', 'mt', 'sa', 'lb', 'my', 'bo', 'tl',
  'mg', 'as', 'tt', 'haw', 'ln', 'ha', 'ba', 'jw', 'su', 'yue',
])

const SUPPORTED_LANGUAGE_SET = new Set<string>(WHISPER_LANGUAGES)

/** Maximum UTF-8 byte length admitted for a Whisper initial prompt across the worker boundary. */
export const MAX_INITIAL_PROMPT_BYTES = MAX_PROMPT_BYTES

/**
 * Trim and bound a Whisper vocabulary prompt to the shared model-facing budget (180 conservative estimated
 * tokens and 4096 UTF-8 bytes) without splitting a UTF-16 surrogate pair or UTF-8 code point. This bounds
 * provider requests; the worker independently enforces the 4096-byte protocol ceiling on direct requests.
 * @param raw - optional recognition vocabulary or context prompt.
 * @returns bounded prompt, or undefined when absent or blank.
 */
export function boundWhisperPrompt(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (trimmed === undefined || trimmed.length === 0) return undefined
  const bounded = fitPromptPrefix(trimmed).trimEnd()
  return bounded.length > 0 ? bounded : undefined
}

/** A request rejected before native inference; the loaded worker remains reusable. */
export class SpeechInputError extends HarnessError {
  override readonly name = 'SpeechInputError'

  /**
   * @param message - human-readable explanation of the invalid audio or language input.
   * @param options - optional underlying cause.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'SPEECH_WHISPER_INVALID_INPUT', options)
  }
}

/**
 * Validate a recording before touching the native Whisper recognizer.
 * @param audio - untrusted WAV request bytes.
 * @param language - requested Whisper language hint (`auto` or an ISO-639 code).
 * @param maxAudioBytes - configured worker byte limit.
 * @returns validated audio duration in seconds; invalid inputs throw {@link SpeechInputError}.
 */
export function validateInput(audio: Uint8Array, language: string, maxAudioBytes: number): number {
  if (!SUPPORTED_LANGUAGE_SET.has(language)) throw new SpeechInputError(`Unsupported Whisper language: ${language}`)
  if (audio.byteLength > maxAudioBytes) throw new SpeechInputError('Speech audio exceeds the worker byte limit')
  try {
    return validateWave(audio, maxAudioBytes / 32000)
  } catch (error) {
    throw new SpeechInputError('Invalid speech WAV', { cause: error })
  }
}
