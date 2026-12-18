/** Token and byte budgets, multibyte handling, and trailing-context preservation for recognizer prompts. */
import { describe, expect, it } from 'vitest'
import {
  estimatePromptTokens, fitPromptPrefix, fitPromptSuffix, formatVocabularyPrompt, MAX_PROMPT_BYTES,
  MAX_PROMPT_TOKENS, normalizeVocabulary, promptFitsBudget,
} from '../src/index.ts'

describe('estimatePromptTokens', () => {
  it('prices ASCII word runs at three characters per token and every other code point by UTF-8 bytes', () => {
    expect(estimatePromptTokens('')).toBe(0)
    expect(estimatePromptTokens('abc')).toBe(1)
    expect(estimatePromptTokens('abcd')).toBe(2)
    expect(estimatePromptTokens('GitHub')).toBe(2)
    expect(estimatePromptTokens('kubectl')).toBe(3)
    expect(estimatePromptTokens('GitHub, kubectl')).toBe(7)
    // Nepali "namaste" is six three-byte code points.
    expect(estimatePromptTokens('\u0928\u092E\u0938\u094D\u0924\u0947')).toBe(18)
    // CJK characters are three UTF-8 bytes each.
    expect(estimatePromptTokens('\u4F60\u597D')).toBe(6)
    // One emoji scalar value is a UTF-16 surrogate pair and costs its four UTF-8 bytes once.
    expect(estimatePromptTokens('\uD83C\uDFA4')).toBe(4)
    expect(estimatePromptTokens('\uD83C\uDFA4\uD83C\uDFA4')).toBe(8)
    expect(estimatePromptTokens('GitHub \u0928\u092E\u0938\u094D\u0924\u0947')).toBe(2 + 1 + 18)
  })
})

describe('fitPromptPrefix and fitPromptSuffix budgets', () => {
  it('handles tiny, exact, and oversized token limits on code-point boundaries', () => {
    const tinyBudget = { maxTokens: 2, maxBytes: 100 }
    expect(fitPromptPrefix('abcdef', tinyBudget)).toBe('abcdef')
    expect(fitPromptSuffix('abcdef', tinyBudget)).toBe('abcdef')
    expect(fitPromptPrefix('abcdefg', tinyBudget)).toBe('abcdef')
    expect(fitPromptSuffix('abcdefg', tinyBudget)).toBe('bcdefg')
    const emptyBudget = { maxTokens: 0, maxBytes: 0 }
    expect(fitPromptPrefix('abc', emptyBudget)).toBe('')
    expect(fitPromptSuffix('abc', emptyBudget)).toBe('')
  })

  it('enforces tiny, exact, and oversized UTF-8 byte limits without splitting code points or surrogate pairs', () => {
    expect(promptFitsBudget('\u0928\u092E', { maxTokens: 100, maxBytes: 6 })).toBe(true)
    expect(fitPromptPrefix('\u0928\u092E', { maxTokens: 100, maxBytes: 3 })).toBe('\u0928')
    expect(fitPromptSuffix('\u0928\u092E', { maxTokens: 100, maxBytes: 3 })).toBe('\u092E')
    expect(fitPromptPrefix('\u0928\u092E', { maxTokens: 100, maxBytes: 5 })).toBe('\u0928')
    expect(fitPromptSuffix('\u0928\u092E', { maxTokens: 100, maxBytes: 5 })).toBe('\u092E')
    const threeBytes = { maxTokens: 100, maxBytes: 3 }
    expect(fitPromptPrefix('\uD83C\uDFA4', threeBytes)).toBe('')
    expect(fitPromptSuffix('\uD83C\uDFA4', threeBytes)).toBe('')
    const fourBytes = { maxTokens: 100, maxBytes: 4 }
    expect(fitPromptPrefix('\uD83C\uDFA4', fourBytes)).toBe('\uD83C\uDFA4')
    expect(fitPromptSuffix('\uD83C\uDFA4', fourBytes)).toBe('\uD83C\uDFA4')
  })

  it('trims mixed Latin and non-Latin text on the exact documented defaults', () => {
    const exactLatin = 'a'.repeat(MAX_PROMPT_TOKENS * 3)
    expect(estimatePromptTokens(exactLatin)).toBe(MAX_PROMPT_TOKENS)
    expect(promptFitsBudget(exactLatin)).toBe(true)
    expect(fitPromptPrefix(`${exactLatin}a`)).toBe(exactLatin)
    expect(fitPromptSuffix(`a${exactLatin}`)).toBe(exactLatin)
    const exactDevanagari = '\u0928'.repeat(MAX_PROMPT_TOKENS / 3)
    expect(estimatePromptTokens(exactDevanagari)).toBe(MAX_PROMPT_TOKENS)
    expect(fitPromptPrefix(`${exactDevanagari}\u092E`)).toBe(exactDevanagari)
    expect(fitPromptSuffix(`\u092E${exactDevanagari}`)).toBe(exactDevanagari)
  })

  it('backs off to whole words when feasible and keeps the bounded text when no boundary exists', () => {
    // At 3 tokens the raw prefix would end in the partial word "cde"; back off to the previous whole word.
    expect(fitPromptPrefix('ab cdefg', { maxTokens: 3, maxBytes: 100 })).toBe('ab')
    // At 3 tokens the raw suffix would start inside "abcdefg"; drop that partial word and keep "hi".
    expect(fitPromptSuffix('abcdefg hi', { maxTokens: 3, maxBytes: 100 })).toBe('hi')
    expect(fitPromptPrefix('abcdefg', { maxTokens: 2, maxBytes: 100 })).toBe('abcdef')
    expect(fitPromptSuffix('abcdefg', { maxTokens: 2, maxBytes: 100 })).toBe('bcdefg')
  })
})

describe('formatVocabularyPrompt bounds', () => {
  it('combines a small vocabulary with trailing context and deduplicates an already included list', () => {
    expect(formatVocabularyPrompt(['GitHub', 'kubectl'], 'previous phrase'))
      .toBe('GitHub, kubectl. previous phrase')
    expect(formatVocabularyPrompt(['GitHub'], 'use github in the next sentence'))
      .toBe('use github in the next sentence')
    expect(formatVocabularyPrompt([' ', 'GitHub', 'github'])).toBe('GitHub')
    expect(formatVocabularyPrompt([], '   ')).toBeUndefined()
  })

  it('keeps a term that fits the token budget exactly and omits an oversized term instead of clipping a word', () => {
    const exact = 'a'.repeat(MAX_PROMPT_TOKENS * 3)
    expect(estimatePromptTokens(exact)).toBe(MAX_PROMPT_TOKENS)
    expect(formatVocabularyPrompt([exact])).toBe(exact)
    const oversized = `${exact}b`
    expect(estimatePromptTokens(oversized)).toBe(MAX_PROMPT_TOKENS + 1)
    expect(formatVocabularyPrompt([oversized])).toBeUndefined()
    expect(formatVocabularyPrompt([oversized], 'context')).toBe('context')

    // Trailing context "ctx" costs 1 token and its ". " separator costs 2, leaving exactly 177 tokens.
    const context = 'ctx'
    const exactTerm = 'b'.repeat(177 * 3)
    const combined = formatVocabularyPrompt([exactTerm], context)
    expect(combined).toBe(`${exactTerm}. ${context}`)
    expect(estimatePromptTokens(combined ?? '')).toBe(MAX_PROMPT_TOKENS)
    expect(formatVocabularyPrompt([`${exactTerm}c`], context)).toBe(context)
  })

  it('bounds a full 200-term vocabulary to a whole-term prefix while keeping the trailing context', () => {
    expect(normalizeVocabulary(Array.from({ length: 205 }, (_, index) => `term-${index}`))).toHaveLength(200)
    const vocabulary = Array.from({ length: 200 }, (_, index) => `Term${index}-${'x'.repeat(80)}`)
    const context = 'previous transcript context'
    const prompt = formatVocabularyPrompt(vocabulary, context)
    expect(prompt).toBeDefined()
    expect(Buffer.byteLength(prompt ?? '', 'utf8')).toBeLessThanOrEqual(MAX_PROMPT_BYTES)
    expect(estimatePromptTokens(prompt ?? '')).toBeLessThanOrEqual(MAX_PROMPT_TOKENS)
    expect(prompt?.startsWith('Term0-')).toBe(true)
    expect(prompt?.endsWith(`. ${context}`)).toBe(true)
    expect(prompt).not.toContain('Term199-')
    // Each term estimates 30 tokens plus 2 for ", "; 166 remaining tokens fit five whole terms (158).
    const suffix = `. ${context}`
    const vocabLine = (prompt ?? '').slice(0, -suffix.length)
    expect(vocabLine.split(', ')).toEqual(vocabulary.slice(0, 5))
    expect(prompt).not.toContain('Term5-')
  })

  it('keeps the suffix of an oversized context and fits vocabulary into the exact remaining budget', () => {
    const huge = `${'x'.repeat(5000)}END`
    const onlyExtra = formatVocabularyPrompt([], huge)
    expect(Buffer.byteLength(onlyExtra ?? '', 'utf8')).toBeLessThanOrEqual(MAX_PROMPT_BYTES)
    expect(estimatePromptTokens(onlyExtra ?? '')).toBeLessThanOrEqual(MAX_PROMPT_TOKENS)
    expect(onlyExtra?.endsWith('END')).toBe(true)
    expect(onlyExtra?.length).toBe(MAX_PROMPT_TOKENS * 3)
    expect(onlyExtra?.isWellFormed()).toBe(true)

    // Context: 504 y's (168 tokens) + space (1) + TAIL (2) = 171 tokens. The ". " separator leaves 7 tokens:
    // GitHub (2), ", " (2), kubectl (3) fits exactly; "extra" (2) plus ", " would overflow.
    const context = `${'y'.repeat(504)} TAIL`
    const combined = formatVocabularyPrompt(['GitHub', 'kubectl', 'extra'], context)
    expect(combined).toBe(`GitHub, kubectl. ${context}`)
    expect(estimatePromptTokens(combined ?? '')).toBe(MAX_PROMPT_TOKENS)
    expect(Buffer.byteLength(combined ?? '', 'utf8')).toBeLessThanOrEqual(MAX_PROMPT_BYTES)
    expect(combined?.endsWith('TAIL')).toBe(true)
  })

  it('keeps recent words without a partial leading word when trimming a long phrase context', () => {
    const context = `${'word '.repeat(400)}FINAL PHRASE`
    const prompt = formatVocabularyPrompt([], context)
    expect(prompt).toBeDefined()
    expect(prompt?.endsWith('FINAL PHRASE')).toBe(true)
    expect(estimatePromptTokens(prompt ?? '')).toBeLessThanOrEqual(MAX_PROMPT_TOKENS)
    expect(Buffer.byteLength(prompt ?? '', 'utf8')).toBeLessThanOrEqual(MAX_PROMPT_BYTES)
    const firstWord = (prompt ?? '').split(' ')[0]
    expect(firstWord === 'word' || firstWord === 'FINAL').toBe(true)
  })

  it('bounds Devanagari, CJK, and emoji prompts on code-point boundaries', () => {
    const devanagariExact = '\u0928'.repeat(60)
    expect(estimatePromptTokens(devanagariExact)).toBe(MAX_PROMPT_TOKENS)
    expect(formatVocabularyPrompt([devanagariExact])).toBe(devanagariExact)
    expect(formatVocabularyPrompt(['\u0928'.repeat(61)])).toBeUndefined()

    const cjkExact = '\u4F60'.repeat(60)
    expect(estimatePromptTokens(cjkExact)).toBe(MAX_PROMPT_TOKENS)
    expect(formatVocabularyPrompt([cjkExact])).toBe(cjkExact)
    expect(formatVocabularyPrompt(['\u4F60'.repeat(61)])).toBeUndefined()

    const emojiExact = '\uD83C\uDFA4'.repeat(45)
    expect(estimatePromptTokens(emojiExact)).toBe(MAX_PROMPT_TOKENS)
    expect(formatVocabularyPrompt([emojiExact])).toBe(emojiExact)
    expect(formatVocabularyPrompt(['\uD83C\uDFA4'.repeat(46)])).toBeUndefined()

    const context = '\u092A\u093F\u091B\u0932\u094D\u0932\u094B \u0935\u093E\u0915\u094D\u092F'
    const mixed = formatVocabularyPrompt(
      ['\u0928\u092E\u0938\u094D\u0924\u0947', '\u4F60\u597D', '\uD83C\uDFA4'],
      context,
    )
    expect(mixed).toBe(`\u0928\u092E\u0938\u094D\u0924\u0947, \u4F60\u597D, \uD83C\uDFA4. ${context}`)
    expect(mixed?.isWellFormed()).toBe(true)
    expect(estimatePromptTokens(mixed ?? '')).toBeLessThanOrEqual(MAX_PROMPT_TOKENS)
    expect(Buffer.byteLength(mixed ?? '', 'utf8')).toBeLessThanOrEqual(MAX_PROMPT_BYTES)
    expect(mixed?.endsWith(context)).toBe(true)
  })
})
