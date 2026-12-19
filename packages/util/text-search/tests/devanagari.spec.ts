import { describe, expect, it } from 'vitest'
import { TextSearchIndex } from '../src/index.ts'

describe('TextSearchIndex with Devanagari', () => {
  it('finds a Hindi word by a prefix that spans its vowel signs', () => {
    // "namaste duniya" and "duniya" alone; a vowel sign must not start a new word.
    const greeting = '\u0928\u092e\u0938\u094d\u0924\u0947 \u0926\u0941\u0928\u093f\u092f\u093e'
    const index = new TextSearchIndex([{ id: 'greeting', title: greeting }], row => ({ fuzzy: [row.title] }))
    expect(index.search('\u0926\u0941\u0928\u093f').map(row => row.id)).toEqual(['greeting'])
  })
})
