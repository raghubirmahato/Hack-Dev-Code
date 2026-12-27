/**
 * Tests for V4 script & language-aware voice selection and per-language overrides in `read-aloud`:
 * - Latin text picks Kokoro English (24 kHz)
 * - Devanagari text picks Piper Hindi or Nepali (22.05 kHz) via conversation language, detected ASR language, or lexical cues
 * - Per-language overrides in settings override the automatic voice cleanly
 * - `ReadAloudController.plan`, `synthesize`, and `speakText` route end-to-end across dual Kokoro + Piper providers
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { MessageId } from '@hackdevcode/dsh-llm/types'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import TextToSpeech from '@hackdevcode/dsh-text-to-speech'
import type { SynthesisProviderId } from '@hackdevcode/dsh-text-to-speech/types'
import ReadAloudController, {
  detectSpeechLanguage,
  detectSpeechScript,
  selectVoiceForText,
  summarizeForSpeech,
} from '../src/index.ts'
import { logHandle, prompt, reply } from './log-double.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => root.fiber.dispose())) })

const HINDI_TEXT = '\u0928\u092e\u0938\u094d\u0924\u0947, \u0906\u091c \u0915\u093e \u0915\u093e\u092e \u092a\u0942\u0930\u093e \u0939\u094b \u0917\u092f\u093e \u0939\u0948\u0964'
const NEPALI_TEXT = '\u0928\u092e\u0938\u094d\u0924\u0947, \u0924\u092a\u093e\u0908\u0902\u0915\u094b \u0915\u093e\u092e \u092a\u0942\u0930\u093e \u092d\u092f\u094b\u0964'
/** "Namaste", the same word in Hindi and Nepali. */
const SHARED_TEXT = '\u0928\u092e\u0938\u094d\u0924\u0947'
const ENGLISH_TEXT = 'Done, YouTube is playing the song now.'

describe('V4 language-aware TTS routing and per-language overrides', () => {
  it('detects Devanagari vs Latin script and disambiguates Hindi vs Nepali from hints and markers', () => {
    expect(detectSpeechScript(ENGLISH_TEXT)).toBe('latin')
    expect(detectSpeechScript(HINDI_TEXT)).toBe('devanagari')
    expect(detectSpeechScript(NEPALI_TEXT)).toBe('devanagari')

    expect(detectSpeechLanguage(ENGLISH_TEXT)).toBe('en')
    expect(detectSpeechLanguage(HINDI_TEXT)).toBe('hi')
    expect(detectSpeechLanguage(NEPALI_TEXT)).toBe('ne')
    // The reply's own words decide; the hint counts only for words both languages share.
    expect(detectSpeechLanguage(HINDI_TEXT, { lastDetectedSpeechLanguage: 'ne' })).toBe('hi')
    expect(detectSpeechLanguage(NEPALI_TEXT, { conversationLanguage: 'hi' })).toBe('ne')
    expect(detectSpeechLanguage(SHARED_TEXT, { conversationLanguage: 'ne-NP' })).toBe('ne')
    expect(detectSpeechLanguage(SHARED_TEXT, { lastDetectedSpeechLanguage: 'hi' })).toBe('hi')

    // "YouTube par Shape of You chal raha hai": mostly English letters, but a Hindi sentence.
    expect(detectSpeechLanguage('YouTube \u092a\u0930 Shape of You by Ed Sheeran \u091a\u0932 \u0930\u0939\u093e \u0939\u0948')).toBe('hi')
    expect(detectSpeechLanguage('Done, YouTube is playing \u0930\u0947\u0936\u092e \u092b\u093f\u0930\u093f\u0930\u0940 for you.')).toBe('en')

    // Long replies are summarized concisely for live talk while short replies stay untouched.
    expect(summarizeForSpeech(ENGLISH_TEXT)).toBe(ENGLISH_TEXT)
    const longReply = `${ENGLISH_TEXT} `.repeat(15)
    const shortSpoken = summarizeForSpeech(longReply, 120)
    expect(shortSpoken.length).toBeLessThanOrEqual(120)
    expect(shortSpoken).toBe(`${ENGLISH_TEXT} ${ENGLISH_TEXT} ${ENGLISH_TEXT}`)
  })

  it('routes Latin to Kokoro, Devanagari to Piper Hindi/Nepali, and honors per-language overrides', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const tts = new TextToSpeech(ctx, TextToSpeech.Config({
      defaultProvider: 'kokoro-local',
      voiceByLanguage: { hi: 'hi_IN-rohan-medium' },
    }))

    const calls: Array<{ provider: string; voice: string; text: string }> = []
    tts.register({
      info: {
        id: 'kokoro-local' as SynthesisProviderId,
        name: 'Kokoro',
        location: 'host-local',
        audio: { encoding: 'pcm-s16le', sampleRate: 24_000 },
        maxCharacters: 5000,
        voices: ['af', 'af_bella'],
      },
      async* synthesize(input) {
        calls.push({ provider: 'kokoro-local', voice: input.voice, text: input.text })
        yield new Uint8Array(960)
      },
    })
    tts.register({
      info: {
        id: 'piper-local' as SynthesisProviderId,
        name: 'Piper',
        location: 'host-local',
        audio: { encoding: 'pcm-s16le', sampleRate: 22_050 },
        maxCharacters: 5000,
        voices: ['hi_IN-priyamvada-medium', 'hi_IN-rohan-medium', 'hi_IN-pratham-medium', 'ne_NP-google-medium'],
      },
      async* synthesize(input) {
        calls.push({ provider: 'piper-local', voice: input.voice, text: input.text })
        yield new Uint8Array(882)
      },
    })

    const snap = tts.snapshot()
    // Hindi override picks Rohan instead of default Priyamvada.
    expect(selectVoiceForText(snap, HINDI_TEXT)).toMatchObject({
      provider: { id: 'piper-local' },
      voice: 'hi_IN-rohan-medium',
      language: 'hi',
    })
    // Nepali picks ne_NP-google-medium.
    expect(selectVoiceForText(snap, NEPALI_TEXT)).toMatchObject({
      provider: { id: 'piper-local' },
      voice: 'ne_NP-google-medium',
      language: 'ne',
    })
    // English picks Kokoro default voice.
    expect(selectVoiceForText(snap, ENGLISH_TEXT)).toMatchObject({
      provider: { id: 'kokoro-local' },
      voice: 'af',
      language: 'en',
    })

    const sid = 's-multi' as SessionId
    const mEn = 'm-en' as MessageId
    const mHi = 'm-hi' as MessageId
    const mNe = 'm-ne' as MessageId
    const events = [
      prompt(0),
      reply(1, mEn, ENGLISH_TEXT),
      reply(2, mHi, HINDI_TEXT),
      reply(3, mNe, NEPALI_TEXT),
    ]
    ctx.provide('sessions', { get: () => undefined, flush: async () => true } as never)
    ctx.provide('sessionPersistence', {
      stat: async () => ({ eventCount: events.length }),
      open: async () => logHandle(events).handle,
    } as never)

    const api = new ReadAloudController(ctx, { segmentSeconds: 30, dispatchBelowSeconds: 15 })
    const signal = new AbortController().signal

    const enPlan = await api.plan({ sessionId: sid, messageId: mEn }, signal)
    expect(enPlan.voice).toBe('af')
    expect(enPlan.sampleRate).toBe(24_000)

    const hiPlan = await api.plan({ sessionId: sid, messageId: mHi }, signal)
    expect(hiPlan.voice).toBe('hi_IN-rohan-medium')
    expect(hiPlan.sampleRate).toBe(22_050)

    const nePlan = await api.plan({ sessionId: sid, messageId: mNe }, signal)
    expect(nePlan.voice).toBe('ne_NP-google-medium')
    expect(nePlan.sampleRate).toBe(22_050)

    // Synthesizing the planned Nepali segment routes directly to Piper.
    const neSegment = nePlan.segments[0]!
    const neStream = api.synthesize({
      sessionId: sid,
      messageId: mNe,
      seq: nePlan.seq,
      voice: nePlan.voice,
      start: neSegment.start,
      end: neSegment.end,
    }, signal)
    for await (const frame of neStream) {
      expect(frame.pcm.length).toBeGreaterThan(0)
    }

    // Live-talk speakText streams frames with sampleRate metadata.
    const liveRates: number[] = []
    for await (const frame of api.speakText({ text: HINDI_TEXT, languageHint: 'hi', summarize: true }, signal)) {
      if (frame.sampleRate !== undefined) liveRates.push(frame.sampleRate)
    }
    expect(liveRates).toEqual([22_050])

    // Voice audition sample() annotates frames with Piper's 22050 Hz rate even when Kokoro is primary.
    const sampleRates: number[] = []
    for await (const frame of api.sample({ voice: 'ne_NP-google-medium', language: 'ne' }, signal)) {
      if (frame.sampleRate !== undefined) sampleRates.push(frame.sampleRate)
    }
    expect(sampleRates).toEqual([22_050])
    expect(calls.slice(0, 2)).toEqual([
      { provider: 'piper-local', voice: 'ne_NP-google-medium', text: NEPALI_TEXT },
      { provider: 'piper-local', voice: 'hi_IN-rohan-medium', text: HINDI_TEXT },
    ])
  })
})
