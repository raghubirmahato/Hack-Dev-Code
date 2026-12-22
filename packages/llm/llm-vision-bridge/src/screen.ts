/**
 * Seeing a screen or page in two parts, the way people do: the text and where it stands is read on this computer, exactly
 * and in a fraction of a second, and a vision model only says what it means. A model that also has to write down every
 * label takes many times longer, misses some and guesses their positions.
 * @module @hackdevcode/dsh-llm-vision-bridge/screen
 */

/** Lines of text from which an image counts as a screen or page rather than a photo. */
export const MIN_TEXT_LINES = 4

/** Introduces the texts in what the reader of a description sees. */
export const TEXTS_INTRO = 'Text read on this computer, exact, each with its centre in pixels:'

/** Introduces a screen that was read without a vision model. */
export const SCREEN_INTRO = 'Read on this computer from the pixels. Texts, positions, controls, colours and icon counts are measured, '
  + 'so there is no need to check them with a script; a single letter may be misread.'

/** Stands in for the meaning when no model gave it in time. */
export const MEANING_LATE = 'The vision model took too long, so only the texts are known. Ask a question about the image when icons, colours or states matter.'

/** Output tokens the meaning of a screen may use. */
export const MEANING_TOKENS = 600

/** Asks a vision model for what the list of texts cannot tell. */
export const MEANING_PROMPT = [
  'Look at this {width}x{height} px image for an assistant that cannot see it and will act on it or recreate it. A text',
  'reader on this computer already gave the assistant every text with its exact centre:',
  '',
  '{texts}',
  '',
  'Do not repeat those texts or positions. Say in at most 120 words only what the list cannot show: what it is (which app,',
  'page, document, chart), the layout and its colours, which of the texts are buttons, fields, tabs, menu items or table',
  'cells (by group), what is selected, highlighted, disabled, open or an error, and every icon or picture without text with',
  'its approximate centre. For a chart, also its values. Correct a text the reader got wrong. No preamble.',
].join('\n')

/**
 * The lines of a recognized page.
 * @param page - text with an introducing line, as the text reader renders it.
 * @returns the lines that hold text.
 */
export function textLines(page: string): string[] {
  return page.split('\n').filter(line => /^\[[a-z-]+ @\(\d+,\d+\)\]/u.test(line))
}

/**
 * Leave out the word positions a reader does not need: those of short lines, whose centre already says where they are.
 * @param page - text as the text reader renders it.
 * @param all - leave out every word position.
 * @returns the shorter text.
 */
export function compactPage(page: string, all: boolean = false): string {
  return page.split('\n').map((line) => {
    const words = / \(words: (.*)\)$/u.exec(line)
    return words?.[1] === undefined || (!all && words[1].split(' ').length > 2) ? line : line.slice(0, words.index)
  }).join('\n')
}

/** Signs and words that program code is full of. */
const CODE_SIGNS = new RegExp([
  String.raw`[{}[\]<>=;|\\_\x60$#]|\w\(|=>|\/ ?\*|\/\/`,
  String.raw`\b(?:const|function|import|export|return|def|class|void|public|static|extends|elif|self)\b`,
].join('|'), 'gu')

/**
 * Whether recognized text is program code, whose signs and underscores local text recognition often loses.
 * @param page - text as the text reader renders it.
 * @returns true when a vision model should transcribe it instead.
 */
export function looksLikeCode(page: string): boolean {
  const text = textLines(page).map(line => line.replace(/^\[[^\]]*\] /u, '').replace(/ \(words: .*\)$/u, '')).join('\n')
  const signs = text.match(CODE_SIGNS)?.length ?? 0
  return signs > Math.max(3, text.length / 130)
}

/**
 * Tell which texts came and went between two screens.
 * @param before - the earlier page.
 * @param after - the later page.
 * @returns one line, empty when the texts are the same.
 */
export function changedTexts(before: string, after: string): string {
  const texts = (page: string): string[] => textLines(page).map(line => line.replace(/^\[[^\]]*\] /u, '').replace(/ \(words: .*\)$/u, ''))
  const old = new Set(texts(before)), now = new Set(texts(after))
  const list = (from: Set<string>, other: Set<string>): string => [...from].filter(text => !other.has(text)).slice(0, 12).map(text => `"${text.slice(0, 80)}"`).join(', ')
  const came = list(now, old), went = list(old, now)
  return [came === '' ? '' : `new text: ${came}`, went === '' ? '' : `gone: ${went}`].filter(part => part !== '').join('; ')
}
