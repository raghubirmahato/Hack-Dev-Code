import { describe, expect, it } from 'vitest'
import { normalizePatternText } from '../src/schema.ts'

describe('normalizePatternText with Devanagari', () => {
  it('keeps vowel signs and the virama inside Hindi and Nepali words', () => {
    // "namaste duniya": the vowel signs and virama are combining marks, not word breaks.
    const text = '\u0928\u092e\u0938\u094d\u0924\u0947 \u0926\u0941\u0928\u093f\u092f\u093e'
    expect(normalizePatternText(text)).toBe(text)
  })
})
