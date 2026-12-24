/** The lines shown for a hunk that did not match. */
import { expect, it } from 'vitest'
import { nearestLines } from '../src/index.ts'

const failure = (pattern: string[]) => ({ hunkLineNumber: 3, stage: 'oldLines' as const, searchStart: 0, pattern })

it('finds the place by the lines that do match', () => {
  const text = 'a = 1\n}\nfunction area(w, h) {\n  return w * h\n}\n'
  expect(nearestLines(text, failure(['function area(w, h) {', '  return w', '}'])))
    .toBe('The file has at line 3:\n3: function area(w, h) {\n4:   return w * h\n5: }')
})

it('finds a single changed line by its words', () => {
  expect(nearestLines('import x\nconst limit = 30 // seconds\n', failure(['const limit = 20 // seconds'])))
    .toBe('The file has at line 2:\n2: const limit = 30 // seconds')
})

it('says so when the hunks are out of order', () => {
  expect(nearestLines('first\nsecond\n', { ...failure(['first']), searchStart: 2 }))
    .toBe('These lines are at line 1, before the place already reached; put the hunks in file order:\n1: first')
})

it('starts a long passage near the first difference and shortens long lines', () => {
  const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`)
  const wanted = lines.map((line, index) => index === 20 ? 'other' : line)
  lines[20] = 'x'.repeat(200)
  const shown = nearestLines(`${lines.join('\n')}\n`, failure(wanted))?.split('\n') ?? []
  expect(shown).toHaveLength(13)
  expect(shown[1]).toBe('19: line 18')
  expect(shown[3]).toBe(`21: ${'x'.repeat(160)}\u2026`)
})

it('keeps to the text when the hunk begins before it or runs past it', () => {
  expect(nearestLines('beta\ngamma\n', failure(['alpha', 'beta', 'gamma', 'delta'])))
    .toBe('The file has at line 1:\n1: beta\n2: gamma')
})

it.each([
  ['nothing resembles it', 'other\n', ['missing']],
  ['only brackets agree', 'a\n}\n', ['b', '}']],
  ['the hunk has no words', 'a\n', ['???']],
  ['the text is empty', '', ['a']],
  ['nothing was expected', 'a\n', []],
  ['the text is very large', 'a\n'.repeat(2_000_001), ['a']],
])('stays silent when %s', (_name, text, pattern) => {
  expect(nearestLines(text, failure(pattern))).toBeUndefined()
})
