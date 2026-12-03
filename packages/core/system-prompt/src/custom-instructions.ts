/**
 * The person's custom instructions as model-facing text: their own words, placed in the system prompt exactly as
 * they wrote them, with no framing, numbering or restatement added around them.
 *
 * For the agent the person talks to, the instructions take the place of the built-in identity: the system prompt
 * opens with them ({@link renderCustomIdentity}) and the built-in "You are …" introductions step aside
 * ({@link withoutIdentitySentence}), so a persona the person describes becomes who the agent is. Elsewhere, such as
 * for a subagent with a role of its own, they follow under one short heading ({@link renderCustomInstructions}).
 * @module @hackdevcode/dsh-system-prompt/custom-instructions
 */

/**
 * Longest custom-instruction text placed in a prompt: room for a long persona, style guide or rule book, while a
 * runaway paste still cannot fill a model's whole context.
 */
export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 400_000

/** Name of the built-in section that introduces the agent as a Hack Dev Code agent. */
export const HARNESS_IDENTITY_SECTION = 'harness:identity'

/** Name of the section that opens the system prompt with the person's custom instructions as its identity. */
export const CUSTOM_IDENTITY_SECTION = 'policy:custom-identity'

/** Name of the section that carries the person's custom instructions under a heading. */
export const CUSTOM_INSTRUCTIONS_SECTION = 'policy:custom-instructions'

/** Placement and wording for one set of custom instructions. */
export interface CustomInstructionsOptions {
  /** Heading above the text, such as `Custom instructions`. */
  heading?: string
  /** Character budget for the text; longer text is cut and the cut is stated. */
  maxChars?: number
}

/**
 * The person's text with line endings normalized and outer blank space removed, cut to the budget with the cut
 * stated, or an empty string when nothing was written.
 * @param text - the text the person wrote.
 * @param maxChars - character budget for the text.
 * @returns the body to place in the prompt.
 */
function instructionsBody(text: string, maxChars: number): string {
  const trimmed = text.replace(/\r\n?/gu, '\n').trim()
  if (trimmed.length === 0) return ''
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars).trimEnd()}\n\n(The text was longer than ${String(maxChars)} characters; only the part above is in effect.)`
}

/**
 * Render custom instructions for the system prompt: a heading, then the person's text verbatim, so the model reads
 * exactly what they wrote.
 * @param text - the text the person wrote.
 * @param options - heading and budget.
 * @returns the section text, or an empty string when the text is blank.
 */
export function renderCustomInstructions(text: string, options: CustomInstructionsOptions = {}): string {
  const body = instructionsBody(text, options.maxChars ?? MAX_CUSTOM_INSTRUCTIONS_CHARS)
  if (body.length === 0) return ''
  return `# ${options.heading ?? 'Custom instructions'}\n\n${body}`
}

/**
 * Render custom instructions as the opening of the system prompt: the person's text verbatim with no heading, so
 * the first thing the model reads is who the person says it is and how it should work.
 * @param text - the text the person wrote.
 * @param maxChars - character budget for the text.
 * @returns the section text, or an empty string when the text is blank.
 */
export function renderCustomIdentity(text: string, maxChars: number = MAX_CUSTOM_INSTRUCTIONS_CHARS): string {
  return instructionsBody(text, maxChars)
}

/**
 * Drop a persona's opening introduction, the leading sentence that begins with "You are", and keep the guidance
 * after it. `You are a coding agent powered by the {{model}} model. Work method: …` keeps `Work method: …`; text
 * that does not open with an introduction is returned unchanged.
 * @param text - persona text, before prompt variables are interpolated.
 * @returns the text without its introduction.
 */
export function withoutIdentitySentence(text: string): string {
  // The sentence ends at the first full stop, exclamation or question mark followed by white space or the end.
  const match = /^\s*You are\b[\s\S]*?[.!?](?=\s|$)/u.exec(text)
  return match === null ? text : text.slice(match[0].length).trimStart()
}
