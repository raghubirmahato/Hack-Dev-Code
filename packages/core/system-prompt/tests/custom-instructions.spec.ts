import { describe, expect, it } from 'vitest'
import {
  MAX_CUSTOM_INSTRUCTIONS_CHARS, renderCustomIdentity, renderCustomInstructions, withoutIdentitySentence,
} from '../src/custom-instructions.ts'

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

describe('custom instructions as the identity', () => {
  it('opens with the text exactly as written, with no heading', () => {
    expect(renderCustomIdentity('  You are Captain Nova.\r\n- Use tabs.  ')).toBe('You are Captain Nova.\n- Use tabs.')
    expect(renderCustomIdentity(' \n ')).toBe('')
    expect(renderCustomIdentity('x'.repeat(30), 10)).toBe(`${'x'.repeat(10)}\n\n(The text was longer than 10 characters; only the part above is in effect.)`)
  })

  it('drops only the opening introduction of a persona', () => {
    expect(withoutIdentitySentence('You are a coding agent powered by the {{model}} model. Work method: plan first.'))
      .toBe('Work method: plan first.')
    expect(withoutIdentitySentence('You are an AI agent powered by Hack Dev Code.')).toBe('')
    expect(withoutIdentitySentence('You are a helpful software engineer assistant')).toBe('You are a helpful software engineer assistant')
    expect(withoutIdentitySentence('Work method: plan first. You are careful.')).toBe('Work method: plan first. You are careful.')
    expect(withoutIdentitySentence('')).toBe('')
  })
})
