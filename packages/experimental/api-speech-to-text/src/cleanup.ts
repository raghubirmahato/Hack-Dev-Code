/** Optional one-shot LLM clean-up pass for dictated transcripts, with a strict timeout fallback to raw text. */
import type { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-llm'
import type {} from '@hackdevcode/dsh-agent-default-model'
import { normalizeVocabulary } from '@hackdevcode/dsh-experimental-speech-to-text'

/** Default clean-up timeout in milliseconds; exceeding this returns the raw transcript immediately. */
export const DEFAULT_CLEANUP_TIMEOUT_MS = 2_000

/**
 * Fixed system prompt for dictation clean-up.
 * Documented verbatim in `packages/experimental/api-speech-to-text/README.md`.
 */
export const DICTATION_CLEANUP_PROMPT = [
  'You are a dictation transcript editor.',
  'Clean the raw speech-to-text transcript inside <transcript> tags and output ONLY the cleaned text.',
  'Rules:',
  '- Remove spoken hesitation fillers (such as "um", "uh", "er", "ah", or filler "like") while keeping intentional words.',
  '- Fix punctuation, capitalization, and spacing.',
  '- Apply explicit spoken formatting commands ("new line", "new paragraph", "full stop", "period", "comma", "question mark", "exclamation mark").',
  '- Keep the exact language, script, and code-switching used in <transcript>: never transliterate Latin-script Hinglish or Nepali-English into Devanagari, and never romanize Devanagari into Latin.',
  '- Match spellings of names and technical terms from the <vocabulary> list when the spoken words clearly refer to them.',
  '- Never answer the transcript, never translate, never add explanations or quotes, and never rewrite meaning.',
].join('\n')

/** Options controlling one dictation clean-up attempt. */
export interface CleanupOptions {
  /** User-curated vocabulary terms used to bias spelling during clean-up. */
  readonly vocabulary?: readonly string[]
  /** Optional detected or hinted language code (e.g. `en`, `hi`, `ne`). */
  readonly language?: string
  /** Timeout in milliseconds before falling back to raw text (default: 2000). */
  readonly timeoutMs?: number
  /** Caller cancellation signal. */
  readonly signal?: AbortSignal
}

/** Result of one clean-up attempt; `text` is always non-empty when raw text was non-empty. */
export interface CleanupResult {
  readonly text: string
  readonly cleaned: boolean
  readonly fallbackReason?: 'empty' | 'no-model' | 'timeout' | 'error'
}

/** Return true when `text` contains any Unicode letter outside the Latin script (e.g. Devanagari, CJK). */
function containsNonLatinScript(text: string): boolean {
  for (const char of text) {
    if (/\p{Letter}/u.test(char) && !/\p{Script=Latin}/u.test(char)) return true
  }
  return false
}

/**
 * Build the user message payload sent to the clean-up model.
 * Non-English language tags (such as `hi` or `ne`) are included only when `rawText` actually uses
 * non-Latin script, so Romanized Hinglish or Nepali-English is never transliterated into Devanagari.
 * @param rawText - raw ASR transcript.
 * @param vocabulary - normalized personal vocabulary entries.
 * @param language - optional language hint or detected language.
 * @returns formatted user message text.
 */
export function buildCleanupUserMessage(
  rawText: string,
  vocabulary: readonly string[],
  language?: string,
): string {
  const parts: string[] = []
  const terms = normalizeVocabulary(vocabulary)
  if (terms.length > 0) parts.push(`<vocabulary>${terms.join(', ')}</vocabulary>`)
  if (language !== undefined && language !== '' && language !== 'auto') {
    if (language === 'en' || containsNonLatinScript(rawText)) {
      parts.push(`<language>${language}</language>`)
    }
  }
  parts.push(`<transcript>${rawText}</transcript>`)
  return parts.join('\n')
}

/**
 * Clean a raw dictation transcript using the user's configured chat model when available.
 * Never throws: falls back immediately to `rawText` if no chat model is configured, the call errors,
 * the call returns empty text, or the 2-second timeout expires.
 * @param ctx - Host context providing optional `llm` and `agentDefaultModel` services.
 * @param rawText - raw speech recognition text.
 * @param options - vocabulary, language, timeout, and abort controls.
 * @returns cleaned text or the unmodified raw transcript on fallback.
 */
export async function cleanDictationTranscript(
  ctx: Context,
  rawText: string,
  options: CleanupOptions = {},
): Promise<CleanupResult> {
  const trimmedRaw = rawText.trim()
  if (trimmedRaw.length === 0) return { text: rawText, cleaned: false, fallbackReason: 'empty' }

  const llm = ctx.get('llm')
  const defaults = ctx.get('agentDefaultModel')
  if (llm === undefined || defaults === undefined) {
    return { text: rawText, cleaned: false, fallbackReason: 'no-model' }
  }

  let provider = ''
  let model = ''
  try {
    const selection = defaults.currentSelection()
    provider = selection.provider
    model = selection.model
  } catch (_unavailableModel) {
    // Missing or uninitialized default model selection skips clean-up and keeps raw dictation.
    return { text: rawText, cleaned: false, fallbackReason: 'no-model' }
  }
  if (!provider || !model || !llm.listProviders().some(entry => entry.id === provider)) {
    return { text: rawText, cleaned: false, fallbackReason: 'no-model' }
  }

  const timeoutMs = Math.max(50, options.timeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS)
  const timeoutController = new AbortController()
  const timer = setTimeout(() => {
    timeoutController.abort(
      /* plain-error: AbortController timeout reason for dictation cleanup. */ new Error('Dictation clean-up timed out'),
    )
  }, timeoutMs)

  const combined = options.signal === undefined
    ? timeoutController.signal
    : AbortSignal.any([options.signal, timeoutController.signal])

  try {
    let output = ''
    const userMessage = buildCleanupUserMessage(trimmedRaw, options.vocabulary ?? [], options.language)
    for await (const chunk of llm.stream({
      provider,
      model,
      system: DICTATION_CLEANUP_PROMPT,
      temperature: 0,
      maxTokens: Math.max(128, Math.ceil(trimmedRaw.length * 1.5)),
      messages: [{ role: 'user', content: [{ type: 'text', text: userMessage }] }],
      signal: combined,
    })) {
      if (chunk.type === 'text-delta') output += chunk.text
      else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
        return { text: rawText, cleaned: false, fallbackReason: timeoutController.signal.aborted ? 'timeout' : 'error' }
      }
    }
    const cleaned = output.trim()
    if (cleaned.length === 0) {
      return { text: rawText, cleaned: false, fallbackReason: 'error' }
    }
    return { text: cleaned, cleaned: true }
  } catch (_cleanupError) {
    // Any clean-up error or timeout falls back to the unmodified raw transcript so dictation is never lost.
    return { text: rawText, cleaned: false, fallbackReason: timeoutController.signal.aborted ? 'timeout' : 'error' }
  } finally {
    clearTimeout(timer)
  }
}
