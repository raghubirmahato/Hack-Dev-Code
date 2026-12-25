/** What is heard besides words, and words that nobody said. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensureVadModel } from '../src/assets.ts'
import { describeSounds, nameSounds, onlyVoices, type SoundTagger } from '../src/index.ts'

const RATE = 100
/** A recording whose samples say what sounds: 1 music, 2 speech, 3 a faint bird. */
const recording = (...seconds: number[]): Float32Array =>
  Float32Array.from(seconds.flatMap(value => Array.from({ length: RATE }, () => value)))
const NAMES: Record<number, { name: string; prob: number }[]> = {
  1: [{ name: 'Music', prob: 0.6 }, { name: 'Inside, small room', prob: 0.5 }],
  2: [{ name: 'Speech', prob: 0.8 }],
  3: [{ name: 'Bird', prob: 0.15 }, { name: 'Explosion', prob: 0.05 }],
}
const heardPieces: number[] = []
const tagger: SoundTagger = (samples, rate) => {
  heardPieces.push(samples.length / rate)
  return NAMES[samples[0] ?? 0] ?? []
}

describe('nameSounds', () => {
  it('joins a sound that goes on, and leaves out speech, rooms and guesses', () => {
    expect(nameSounds(recording(1, 1, 1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 2, 2, 2, 2), RATE, tagger, 10)).toEqual([
      { start: 10, end: 18, name: 'Music', sure: 0.6 },
      { start: 18, end: 22, name: 'Bird', sure: 0.15 },
    ])
  })

  it('hears a short rest together with what is before it', () => {
    heardPieces.length = 0
    expect(nameSounds(recording(1, 1, 1, 1, 1, 1), RATE, tagger)).toEqual([{ start: 0, end: 6, name: 'Music', sure: 0.6 }])
    expect(heardPieces).toEqual([4, 4])
  })

  it('listens to a very long recording in samples', () => {
    heardPieces.length = 0
    nameSounds(new Float32Array(RATE * 7_200), RATE, tagger)
    expect(heardPieces.length).toBeLessThanOrEqual(241)
  })
})

describe('onlyVoices', () => {
  it('drops words read into music, and notes in brackets', () => {
    const at = (start: number, text: string) => ({ start, end: start + 1, text })
    const kept = onlyVoices([at(5, 'Bon Appet'), at(9, 'Hello there'), at(9, '[Music]')], recording(1, 1, 1, 1, 2, 2), RATE, tagger, 5)
    expect(kept.map(one => one.text)).toEqual(['Hello there'])
  })
})

it('says what was heard, or nothing', () => {
  expect(describeSounds([{ start: 0, end: 4, name: 'Rain', sure: 0.4 }], seconds => `${String(seconds)}s`))
    .toBe('Sounds heard besides words (how sure, 0 to 1):\n[0s - 4s] Rain (0.4)')
  expect(describeSounds([], String)).toBe('')
  expect(describeSounds(undefined, String)).toBe('')
})

describe('a model that is downloaded', () => {
  it('gets another chance when the line breaks, but not when the server says no', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-sound-model-'))
    try {
      let calls = 0
      const broken = (async () => {
        calls += 1
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch
      const refused = (async () => {
        calls += 1
        return new Response(null, { status: 404 })
      }) as unknown as typeof fetch
      await expect(ensureVadModel(directory, { fetchFn: refused })).rejects.toThrow('HTTP 404')
      expect(calls).toBe(1)
      calls = 0
      await expect(ensureVadModel(directory, { fetchFn: broken })).rejects.toThrow('fetch failed')
      expect(calls).toBe(3)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 20_000)
})
