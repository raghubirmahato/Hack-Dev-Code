import { describe, expect, it } from 'vitest'
import { brandString } from '@hackdevcode/dsh-brand'
import { compactCheckpointSource } from '@hackdevcode/dsh-compaction'
import type { CompactionId } from '@hackdevcode/dsh-compaction/types'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import { wordsOfThePerson } from '../src/said.ts'
import { frameSummary } from '../src/summarizer.ts'

const said = (text: string) => ({ content: [{ type: 'text' as const, text }], source: { kind: 'user' as const } })
const checkpoint = (words: string) => ({
  content: frameSummary([{ type: 'text', text: 'summary' }], words),
  source: compactCheckpointSource(brandString<CompactionId>('c')),
})
const words = (max: number, ...messages: Parameters<typeof createUserMessage>[0][]) =>
  wordsOfThePerson(messages.map(message => createUserMessage(message)), max)

describe('the words of the person', () => {
  it('keeps messages word for word, with the lines of one message together', () => {
    expect(words(9_999, said('Use port 8443.'), said('No:\n- not Stripe\n- only eSewa')))
      .toBe('- Use port 8443.\n- No:\n  - not Stripe\n  - only eSewa')
    expect(words(9_999, said('  '))).toBe('')
  })

  it('carries the messages of an earlier checkpoint on, without its note', () => {
    const first = words(40, said('The first wish.'), said('x'.repeat(30)), said('The last wish.'))
    expect(first).toBe('- The first wish.\n(1 message between these are only in the summary)\n- The last wish.')
    expect(words(9_999, checkpoint(first), said('A new\nwish.')))
      .toBe('- The first wish.\n(1 message between these are only in the summary)\n- The last wish.\n- A new\n  wish.')
    // A small span has no room of its own, but what was kept before stays.
    expect(words(0, checkpoint('- The first wish.\n- (in brackets)'))).toBe('- The first wish.\n- (in brackets)')
    expect(words(9_999, checkpoint(''), said('Hi.'))).toBe('- Hi.')
  })

  it('shortens a long paste in its middle and gives up when not even the first message fits', () => {
    const kept = words(9_999, said(`begin ${'\u{1F600}'.repeat(3_000)} end`))
    expect(kept).toMatch(/^- begin /u)
    expect(kept).toMatch(/ end$/u)
    expect(kept).toContain('characters left out')
    expect(kept.length).toBeLessThan(3_300)
    expect(words(5, said('Too long for this.'))).toBe('')
  })
})
