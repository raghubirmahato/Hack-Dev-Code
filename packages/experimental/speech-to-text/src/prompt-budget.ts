/** Deterministic token and UTF-8 byte budgets for model-facing speech-recognition prompts. */

/** Hard UTF-8 byte ceiling for one recognizer prompt across the worker process boundary. */
export const MAX_PROMPT_BYTES = 4096

/**
 * Conservative estimated-token ceiling for one model-facing prompt. Whisper's decoder context is roughly
 * 224 tokens (`max_context_tokens=224` in sherpa-onnx warnings); 180 leaves headroom for decoder control
 * tokens, timestamp tokens and transcript output sharing that context.
 */
export const MAX_PROMPT_TOKENS = 180

/** One prompt budget; both ceilings must hold at the same time. */
export interface PromptBudget {
  /** Maximum conservative estimated tokens. */
  readonly maxTokens: number
  /** Maximum UTF-8 bytes. */
  readonly maxBytes: number
}

/** Default recognizer prompt budget: at most 180 estimated tokens and 4096 UTF-8 bytes. */
export const DEFAULT_PROMPT_BUDGET: PromptBudget = Object.freeze({
  maxTokens: MAX_PROMPT_TOKENS,
  maxBytes: MAX_PROMPT_BYTES,
})

/** UTF-8 bytes required by one Unicode scalar value or lone surrogate replacement. */
function utf8CodePointBytes(codePoint: number): number {
  if (codePoint <= 0x7f) return 1
  if (codePoint <= 0x7ff) return 2
  if (codePoint <= 0xffff) return 3
  return 4
}

function isAsciiWordCodePoint(codePoint: number): boolean {
  return (codePoint >= 0x30 && codePoint <= 0x39)
    || (codePoint >= 0x41 && codePoint <= 0x5a)
    || (codePoint >= 0x61 && codePoint <= 0x7a)
    || codePoint === 0x5f
}

/**
 * Estimate how many tokens a text prompt consumes in Whisper's byte-level BPE decoder without loading the
 * downloaded model vocabulary. The estimate is deterministic and deliberately errs high:
 * - runs of ASCII letters, digits and `_` cost one token per three characters (typical English averages
 *   about four characters per token, so three leaves a margin for rare words and identifiers);
 * - every other Unicode scalar value costs its UTF-8 byte length, an upper bound for byte-level BPE
 *   because each token consumes at least one byte (three tokens per Devanagari or CJK code point, four
 *   per emoji), while ASCII spaces and punctuation cost one token each.
 * Iteration is by code point, so a UTF-16 surrogate pair counts once as its scalar value.
 * @param text - prompt text to price; may mix scripts.
 * @returns conservative non-negative token estimate.
 */
export function estimatePromptTokens(text: string): number {
  let tokens = 0
  let run = 0
  for (const char of text) {
    const codePoint = char.codePointAt(0)
    if (codePoint === undefined) continue
    if (isAsciiWordCodePoint(codePoint)) {
      run += 1
      if (run % 3 === 1) tokens += 1
      continue
    }
    run = 0
    tokens += utf8CodePointBytes(codePoint)
  }
  return tokens
}

/**
 * Measure UTF-8 encoded prompt bytes.
 * @param text - prompt text.
 * @returns UTF-8 byte length.
 */
export function promptUtf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/**
 * Test whether text fits both ceilings of a prompt budget.
 * @param text - candidate prompt.
 * @param budget - token and byte ceilings; defaults to the recognizer budget.
 * @returns true when the estimate and UTF-8 byte length are both within budget.
 */
export function promptFitsBudget(text: string, budget: PromptBudget = DEFAULT_PROMPT_BUDGET): boolean {
  return estimatePromptTokens(text) <= budget.maxTokens && promptUtf8Bytes(text) <= budget.maxBytes
}

const WORD_LIKE = /[\p{L}\p{M}\p{N}_]/u
const WHITESPACE_LIKE = /\s/u

function codePointBefore(text: string, index: number): number | undefined {
  if (index <= 0) return undefined
  let start = index - 1
  const unit = text.charCodeAt(start)
  if (unit >= 0xdc00 && unit <= 0xdfff && start > 0) {
    const high = text.charCodeAt(start - 1)
    if (high >= 0xd800 && high <= 0xdbff) start -= 1
  }
  return text.slice(start, index).codePointAt(0)
}

function isWordLike(codePoint: number | undefined): boolean {
  return codePoint !== undefined && WORD_LIKE.test(String.fromCodePoint(codePoint))
}

function isWhitespaceLike(codePoint: number | undefined): boolean {
  return codePoint !== undefined && WHITESPACE_LIKE.test(String.fromCodePoint(codePoint))
}

/** Back off a prefix that ended inside a word unless that would discard the whole bounded prefix. */
function preferPrefixWordBoundary(text: string, bounded: string): string {
  if (bounded.length === 0 || bounded.length >= text.length) return bounded
  if (!isWordLike(codePointBefore(bounded, bounded.length)) || !isWordLike(text.codePointAt(bounded.length))) {
    return bounded
  }
  let end = bounded.length
  for (;;) {
    const previous = codePointBefore(bounded, end)
    if (!isWordLike(previous)) break
    end -= previous !== undefined && previous > 0xffff ? 2 : 1
  }
  while (end > 0) {
    const previous = codePointBefore(bounded, end)
    if (!isWhitespaceLike(previous)) break
    end -= previous !== undefined && previous > 0xffff ? 2 : 1
  }
  return end > 0 ? bounded.slice(0, end) : bounded
}

/** Back off a suffix that started inside a word unless that would discard the whole bounded suffix. */
function preferSuffixWordBoundary(text: string, bounded: string): string {
  const start = text.length - bounded.length
  if (bounded.length === 0 || start <= 0) return bounded
  if (!isWordLike(codePointBefore(text, start)) || !isWordLike(bounded.codePointAt(0))) return bounded
  let index = 0
  while (index < bounded.length) {
    const codePoint = bounded.codePointAt(index)
    if (!isWordLike(codePoint)) break
    index += codePoint !== undefined && codePoint > 0xffff ? 2 : 1
  }
  while (index < bounded.length) {
    const codePoint = bounded.codePointAt(index)
    if (!isWhitespaceLike(codePoint)) break
    index += codePoint !== undefined && codePoint > 0xffff ? 2 : 1
  }
  return index < bounded.length ? bounded.slice(index) : bounded
}

/**
 * Keep the longest prefix of text that fits both ceilings without splitting a UTF-16 surrogate pair or
 * UTF-8 code point. When the cut falls inside a word, trailing partial-word characters and whitespace are
 * backed off so no malformed partial word is emitted, unless that would discard the entire prefix.
 * @param text - candidate prompt.
 * @param budget - token and byte ceilings; defaults to the recognizer budget.
 * @returns bounded prefix, possibly empty when even the first code point exceeds the budget.
 */
export function fitPromptPrefix(text: string, budget: PromptBudget = DEFAULT_PROMPT_BUDGET): string {
  if (promptFitsBudget(text, budget)) return text
  let tokens = 0
  let bytes = 0
  let run = 0
  let index = 0
  while (index < text.length) {
    const codePoint = text.codePointAt(index)
    if (codePoint === undefined) break
    const charLength = codePoint > 0xffff ? 2 : 1
    let tokenCost: number
    if (isAsciiWordCodePoint(codePoint)) {
      run += 1
      tokenCost = run % 3 === 1 ? 1 : 0
    } else {
      run = 0
      tokenCost = utf8CodePointBytes(codePoint)
    }
    const byteCost = utf8CodePointBytes(codePoint)
    if (tokens + tokenCost > budget.maxTokens || bytes + byteCost > budget.maxBytes) break
    tokens += tokenCost
    bytes += byteCost
    index += charLength
  }
  return preferPrefixWordBoundary(text, text.slice(0, index))
}

/**
 * Keep the longest suffix of text that fits both ceilings without splitting a UTF-16 surrogate pair or
 * UTF-8 code point. When the cut falls inside a word, a leading partial word and following whitespace are
 * dropped so no malformed partial word is emitted, unless that would discard the entire suffix; recent
 * trailing context therefore survives an oversized prompt.
 * @param text - candidate prompt.
 * @param budget - token and byte ceilings; defaults to the recognizer budget.
 * @returns bounded suffix, possibly empty when even the last code point exceeds the budget.
 */
export function fitPromptSuffix(text: string, budget: PromptBudget = DEFAULT_PROMPT_BUDGET): string {
  if (promptFitsBudget(text, budget)) return text
  let tokens = 0
  let bytes = 0
  let run = 0
  let index = text.length
  while (index > 0) {
    let start = index - 1
    const unit = text.charCodeAt(start)
    if (unit >= 0xdc00 && unit <= 0xdfff && start > 0) {
      const high = text.charCodeAt(start - 1)
      if (high >= 0xd800 && high <= 0xdbff) start -= 1
    }
    const codePoint = text.slice(start, index).codePointAt(0)
    if (codePoint === undefined) break
    let tokenCost: number
    if (isAsciiWordCodePoint(codePoint)) {
      run += 1
      tokenCost = run % 3 === 1 ? 1 : 0
    } else {
      run = 0
      tokenCost = utf8CodePointBytes(codePoint)
    }
    const byteCost = utf8CodePointBytes(codePoint)
    if (tokens + tokenCost > budget.maxTokens || bytes + byteCost > budget.maxBytes) break
    tokens += tokenCost
    bytes += byteCost
    index = start
  }
  return preferSuffixWordBoundary(text, text.slice(index))
}
