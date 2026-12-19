/** The person's vocabulary list is written with its exact spelling in every transcript. */
import { Context } from '@hackdevcode/cordis'
import SpeechToText from '@hackdevcode/dsh-experimental-speech-to-text'
import type { SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import { afterEach, describe, expect, it } from 'vitest'
import SpeechController from '../src/index.ts'
import { applyVocabularySpellings } from '../src/glossary.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => root.fiber.dispose())) })

/** A one-second silent 16 kHz mono WAV, base64 encoded. */
function waveBase64(): string {
  const samples = 16_000
  const buffer = Buffer.alloc(44 + samples * 2)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + samples * 2, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16_000, 24)
  buffer.writeUInt32LE(32_000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(samples * 2, 40)
  return buffer.toString('base64')
}

describe('vocabulary spellings', () => {
  const vocabulary = ['Hack Dev Code', 'HackDev', 'hackdev_swarm', 'Raghubir', 'Go', 'Node.js']

  it('rewrites the same words with other casing, spacing or joining to the exact term', () => {
    expect(applyVocabularySpellings('ask raghubir to run hackdev swarm in hack dev code', vocabulary))
      .toBe('ask Raghubir to run hackdev_swarm in Hack Dev Code')
    expect(applyVocabularySpellings('open hack dev then hack-dev and HACKDEV', vocabulary))
      .toBe('open HackDev then HackDev and HackDev')
    expect(applyVocabularySpellings('install hack-dev-tools from hack_dev.py', vocabulary))
      .toBe('install hack-dev-tools from hack_dev.py')
    expect(applyVocabularySpellings('restart node js now', vocabulary)).toBe('restart Node.js now')
  })

  it('leaves identifiers, longer words and very short terms alone', () => {
    expect(applyVocabularySpellings('keep hackdev_swarm_v2, hackdevs, my.hackdev and go home', vocabulary))
      .toBe('keep hackdev_swarm_v2, hackdevs, my.hackdev and go home')
    expect(applyVocabularySpellings('nothing to change', [])).toBe('nothing to change')
  })

  it('keeps Devanagari terms whole-word', () => {
    const nepali = ['\u0915\u093e\u0920\u092e\u093e\u0921\u094c\u0902']
    expect(applyVocabularySpellings('\u0915\u093e\u0920\u092e\u093e\u0921\u094c\u0902 \u091c\u093e\u0928\u0941', nepali))
      .toBe('\u0915\u093e\u0920\u092e\u093e\u0921\u094c\u0902 \u091c\u093e\u0928\u0941')
  })

  it('applies the saved vocabulary to dictation and Live talk transcripts', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const speech = new SpeechToText(ctx, SpeechToText.Config({
      defaultProvider: 'whisper-local',
      autoOrder: ['whisper-local'],
      language: 'auto',
      cleanup: false,
      vocabulary: ['hackdev_swarm', 'Raghubir'],
    }))
    const controller = new SpeechController(ctx, { maxAudioBytes: 1_000_000, maxDurationSeconds: 60, cleanupTimeoutMs: 500 })
    speech.register({
      info: { id: 'whisper-local' as SpeechProviderId, name: 'Whisper', location: 'host-local', languages: ['auto', 'en'] },
      async transcribe() { return { text: 'raghubir wants hackdev swarm on git hub', audioSeconds: 1, inferenceSeconds: 0.1 } },
    })
    const result = await controller.transcribe({ audioBase64: waveBase64(), cleanup: false }, new AbortController().signal)
    expect(result.text).toBe('Raghubir wants hackdev_swarm on GitHub')
  })
})
