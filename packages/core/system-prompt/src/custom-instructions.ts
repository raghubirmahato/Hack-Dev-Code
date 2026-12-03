/**
 * The person's custom instructions as model-facing text: their own words, placed in the system prompt exactly as
 * they wrote them under one short heading, with no framing, numbering or restatement added around them.
 * @module @hackdevcode/dsh-system-prompt/custom-instructions
 */

/**
 * Longest custom-instruction text placed in a prompt: room for a long persona, style guide or rule book, while a
 * runaway paste still cannot fill a model's whole context.
 */
export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 400_000

/** Placement and wording for one set of custom instructions. */
export interface CustomInstructionsOptions {
  /** Heading above the text, such as `Custom instructions`. */
  heading?: string
  /** Character budget for the text; longer text is cut and the cut is stated. */
  maxChars?: number
}

/**
 * Render custom instructions for the system prompt: a heading, then the person's text verbatim, so the model reads
 * exactly what they wrote.
 * @param text - the text the person wrote.
 * @param options - heading and budget.
 * @returns the section text, or an empty string when the text is blank.
 */
export function renderCustomInstructions(text: string, options: CustomInstructionsOptions = {}): string {
  const limit = options.maxChars ?? MAX_CUSTOM_INSTRUCTIONS_CHARS
  const trimmed = text.replace(/\r\n?/gu, '\n').trim()
  if (trimmed.length === 0) return ''
  const cut = trimmed.length > limit
  const heading = options.heading ?? 'Custom instructions'
  return [
    `# ${heading}`,
    '',
    cut ? trimmed.slice(0, limit).trimEnd() : trimmed,
    ...cut ? ['', `(The text was longer than ${String(limit)} characters; only the part above is in effect.)`] : [],
  ].join('\n')
}
