import { describe, expect, it } from 'vitest'
import { MAX_CUSTOM_INSTRUCTIONS_CHARS, renderCustomInstructions } from '../src/custom-instructions.ts'

describe('custom instruction prompt text', () => {
  it('passes the text through exactly as written, under one heading', () => {
    const written = 'You are Captain Nova, a cheerful pirate.\n\n- Answer in British English.\n- Use tabs.'
    expect(renderCustomInstructions(written)).toBe(`# Custom instructions\n\n${written}`)
    expect(renderCustomInstructions('  Use tabs.\r\nNo emojis.  ')).toBe('# Custom instructions\n\nUse tabs.\nNo emojis.')
  })

  it('adds no framing, numbering or reminder wording around the text', () => {
    const text = renderCustomInstructions('Answer in British English.')
    expect(text).not.toMatch(/how_you_work|Context, not a request|nothing here to decide|1\. Answer/u)
  })

  it('renders nothing for empty text, states a cut, and uses a custom heading', () => {
    expect(renderCustomInstructions('  \n ')).toBe('')
    const long = renderCustomInstructions('x'.repeat(50), { maxChars: 20, heading: 'Mission instructions' })
    expect(long).toBe(`# Mission instructions\n\n${'x'.repeat(20)}\n\n(The text was longer than 20 characters; only the part above is in effect.)`)
    expect(MAX_CUSTOM_INSTRUCTIONS_CHARS).toBe(400_000)
  })
})
