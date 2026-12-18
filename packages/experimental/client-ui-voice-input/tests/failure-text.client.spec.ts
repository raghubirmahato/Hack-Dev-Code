/** Bounded failure copy shared by voice alerts. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import { en as commonEn } from '@hackdevcode/dsh-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import { boundAlertText, failureText, MAX_ALERT_TEXT_CHARS } from '../src/client/failure-text.ts'
import { RecordingError } from '../src/client/audio.ts'

const t = makeTranslate(en, commonEn)

describe('bounded voice failure text', () => {
  it('leaves normal and recording failures unchanged', () => {
    expect(failureText(new Error('device busy'), t)).toBe('Speech recognition failed: device busy')
    expect(failureText(new RecordingError('permission'), t)).toBe(t('permission'))
  })

  it('bounds a long raw device error in the translated alert', () => {
    const text = failureText(new Error(`${'z'.repeat(440)}TAIL_MUST_NOT_RENDER`), t)
    expect(text).toHaveLength(MAX_ALERT_TEXT_CHARS)
    expect(text.startsWith('Speech recognition failed: z')).toBe(true)
    expect(text).not.toContain('TAIL_MUST_NOT_RENDER')
  })

  it('does not leave a lone high surrogate when an astral character straddles the cap', () => {
    const raw = `${'x'.repeat(MAX_ALERT_TEXT_CHARS - 1)}\u{1F600}tail`
    expect(boundAlertText(raw)).toBe('x'.repeat(MAX_ALERT_TEXT_CHARS - 1))
    expect(boundAlertText('x'.repeat(MAX_ALERT_TEXT_CHARS))).toBe('x'.repeat(MAX_ALERT_TEXT_CHARS))
  })
})
