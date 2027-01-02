/** Locale-owned text of the prompt that asks the user when Auto authorization couldn't run; the cause stays verbatim. */

/** Text of one locale's failure prompt. */
type FailurePrompt = (count: number, cause: string) => string

/**
 * English prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const en: FailurePrompt = (count, cause) =>
  `Auto authorization couldn't run for ${count === 1 ? 'this tool call' : `these ${count} tool calls`}: ${cause}. `
  + `Allow runs ${count === 1 ? 'it' : 'them'} without review. To fix this, choose another review model in Plugins → Auto permission mode, or switch to another permission mode.`
/**
 * Build every translation of the failure prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns text for the Client's localized-text resolver.
 */
export function failurePrompt(count: number, cause: string): Record<'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de' | 'ru' | 'pt', string> {
  return {
    en: en(count, cause),
    zh: zh(count, cause),
    ja: ja(count, cause),
    es: es(count, cause),
    fr: fr(count, cause),
    de: de(count, cause),
    ru: ru(count, cause),
    pt: pt(count, cause),
  }
}
