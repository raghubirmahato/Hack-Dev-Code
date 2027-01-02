/** Adaptive live VAD calibration, soft-speech sensitivity, hysteresis, and onset confirmation. */
import { describe, expect, it, vi } from 'vitest'
import { PhraseSegmenter } from '../src/client/phrase-segmenter.ts'

const RATE = 16_000

/** Build one 10 ms sine frame whose RMS is `amplitude / sqrt(2)`. */
function tone(amplitude: number, ms = 10, sampleRate = RATE): Float32Array {
  const count = Math.round((ms * sampleRate) / 1000)
  const frame = new Float32Array(count)
  for (let i = 0; i < count; i++) frame[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / sampleRate)
  return frame
}

/** Push `ms` of frames and return every phrase emitted in the process. */
function feed(segmenter: PhraseSegmenter, amplitude: number, ms: number): Float32Array[] {
  const emitted: Float32Array[] = []
  for (let elapsed = 0; elapsed < ms; elapsed += 10) emitted.push(...segmenter.push(tone(amplitude, 10)))
  return emitted
}

describe('adaptive live phrase segmenter', () => {
  it('offers the phrase early at a short pause with the same audio the final phrase carries', () => {
    const early: Float32Array[] = []
    const cancelled = vi.fn()
    const segmenter = new PhraseSegmenter({
      sampleRate: RATE, earlyPauseMs: 300, onEarlyPause: (phrase) => { early.push(phrase) }, onEarlyPauseCancelled: cancelled,
    })
    feed(segmenter, 0, 100)
    feed(segmenter, 0.1, 600)
    expect(feed(segmenter, 0, 320)).toEqual([])
    expect(early).toHaveLength(1)
    const final = feed(segmenter, 0, 400)
    expect(final).toHaveLength(1)
    expect(final[0]!.length).toBe(early[0]!.length)
    expect(Array.from(final[0]!)).toEqual(Array.from(early[0]!))
    expect(cancelled).not.toHaveBeenCalled()
  })

  it('cancels an early offer when speech resumes, and offers again at the next pause', () => {
    const early: Float32Array[] = []
    const cancelled = vi.fn()
    const segmenter = new PhraseSegmenter({
      sampleRate: RATE, earlyPauseMs: 300, onEarlyPause: (phrase) => { early.push(phrase) }, onEarlyPauseCancelled: cancelled,
    })
    feed(segmenter, 0, 100)
    feed(segmenter, 0.1, 600)
    feed(segmenter, 0, 350)
    expect(early).toHaveLength(1)
    feed(segmenter, 0.1, 400)
    expect(cancelled).toHaveBeenCalledTimes(1)
    const final = feed(segmenter, 0, 700)
    expect(early).toHaveLength(2)
    expect(final).toHaveLength(1)
    expect(final[0]!.length).toBe(early[1]!.length)
    expect(final[0]!.length).toBeGreaterThan(early[0]!.length)
  })

  it('makes no early offer for a click too short to be a phrase, or when the early pause is not shorter', () => {
    const early = vi.fn()
    const short = new PhraseSegmenter({ sampleRate: RATE, earlyPauseMs: 300, onEarlyPause: early })
    feed(short, 0, 100)
    feed(short, 0.1, 100)
    feed(short, 0, 700)
    const late = new PhraseSegmenter({ sampleRate: RATE, earlyPauseMs: 650, onEarlyPause: early })
    feed(late, 0, 100)
    feed(late, 0.1, 600)
    feed(late, 0, 700)
    expect(early).not.toHaveBeenCalled()
  })

  it('calibrates steady background noise and does not emit a phrase from it', () => {
    const onSpeechStart = vi.fn()
    const segmenter = new PhraseSegmenter({ sampleRate: RATE, onSpeechStart })
    // RMS ~= 0.035: louder than the old fixed 0.015 threshold, but steady room noise.
    expect(feed(segmenter, 0.05, 2_000)).toEqual([])
    expect(onSpeechStart).not.toHaveBeenCalled()
    expect(segmenter.isSpeaking()).toBe(false)
  })

  it('detects soft speech below the old fixed threshold after a quiet calibration', () => {
    const onSpeechStart = vi.fn()
    const segmenter = new PhraseSegmenter({ sampleRate: RATE, onSpeechStart })
    expect(feed(segmenter, 0, 100)).toEqual([])
    // RMS ~= 0.0106: audible speech above the adaptive 0.008 floor but below the former 0.015 fixed cut.
    expect(feed(segmenter, 0.015, 410)).toEqual([])
    expect(segmenter.isSpeaking()).toBe(true)
    // Onset confirmation waits for ~40 ms of speech instead of firing on the first frame.
    expect(onSpeechStart).toHaveBeenCalledTimes(1)
    const emitted = feed(segmenter, 0, 700)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.length).toBeGreaterThan(6_000)
    expect(segmenter.isSpeaking()).toBe(false)
  })

  it('delays speech start confirmation and ignores an isolated click for barge-in', () => {
    const onSpeechStart = vi.fn()
    const segmenter = new PhraseSegmenter({
      sampleRate: RATE, speechThreshold: 0.02, onsetConfirmMs: 40, minSpeechMs: 200, silenceMs: 300,
      onSpeechStart,
    })
    // One 20 ms loud click is shorter than both confirmation and minimum speech.
    expect(segmenter.push(tone(0.2, 20))).toEqual([])
    expect(onSpeechStart).not.toHaveBeenCalled()
    expect(feed(segmenter, 0, 350)).toEqual([])
    expect(onSpeechStart).not.toHaveBeenCalled()

    // Sustained speech confirms onset exactly once and later cuts on the pause.
    expect(feed(segmenter, 0.2, 200)).toEqual([])
    expect(onSpeechStart).toHaveBeenCalledTimes(1)
    expect(feed(segmenter, 0.2, 100)).toEqual([])
    expect(onSpeechStart).toHaveBeenCalledTimes(1)
    expect(feed(segmenter, 0, 310)).toHaveLength(1)
  })

  it('keeps weak speech tails with hysteresis so short phrases still reach minimum speech', () => {
    const onSpeechStart = vi.fn()
    const segmenter = new PhraseSegmenter({ sampleRate: RATE, onSpeechStart })
    expect(feed(segmenter, 0, 100)).toEqual([])
    // 200 ms strong onset (below the 350 ms minimum on its own), then 220 ms at ~0.0064 RMS:
    // below the start threshold (0.008) but above the relaxed continuation threshold (~0.0048).
    expect(feed(segmenter, 0.04, 200)).toEqual([])
    expect(feed(segmenter, 0.009, 220)).toEqual([])
    expect(segmenter.isSpeaking()).toBe(true)
    const emitted = feed(segmenter, 0, 700)
    expect(emitted).toHaveLength(1)
    expect(onSpeechStart).toHaveBeenCalledTimes(1)
  })

  it('raises the adaptive threshold under sustained idle noise and still catches louder speech', () => {
    const onSpeechStart = vi.fn()
    const segmenter = new PhraseSegmenter({ sampleRate: RATE, onSpeechStart })
    expect(feed(segmenter, 0, 100)).toEqual([])
    // Steady moderate noise below the floor: noise floor adapts upward toward ~0.0057, so start > ~0.0125.
    expect(feed(segmenter, 0.008, 3_000)).toEqual([])
    // RMS ~0.0085 is now below the adapted start threshold and must not open a phrase.
    expect(feed(segmenter, 0.012, 500)).toEqual([])
    expect(onSpeechStart).not.toHaveBeenCalled()
    expect(segmenter.isSpeaking()).toBe(false)
    // Louder speech (RMS ~0.028) clears the adapted threshold.
    expect(feed(segmenter, 0.04, 400)).toEqual([])
    expect(segmenter.isSpeaking()).toBe(true)
    expect(onSpeechStart).toHaveBeenCalledTimes(1)
  })

  it('caps the calibrated noise floor so very loud rooms do not push the threshold past its ceiling', () => {
    const segmenter = new PhraseSegmenter({ sampleRate: RATE, maxSpeechThreshold: 0.05 })
    // A steady 0.07 RMS calibration would clamp the floor, keeping the start threshold at the 0.05 ceiling.
    expect(feed(segmenter, 0.1, 100)).toEqual([])
    // Speech at 0.08 RMS is above the 0.05 ceiling and must still be caught.
    expect(feed(segmenter, 0.12, 400)).toEqual([])
    expect(segmenter.isSpeaking()).toBe(true)
  })

  it('restarts calibration and clears a pending phrase on an explicit reset', () => {
    const onSpeechStart = vi.fn()
    const segmenter = new PhraseSegmenter({ sampleRate: RATE, onSpeechStart })
    expect(feed(segmenter, 0.05, 1_000)).toEqual([])
    expect(feed(segmenter, 0.2, 100)).toEqual([])
    expect(segmenter.isSpeaking()).toBe(true)
    segmenter.reset()
    expect(segmenter.isSpeaking()).toBe(false)
    onSpeechStart.mockClear()

    // After reset, the first 100 ms is calibration again and cannot emit a phrase by itself.
    expect(feed(segmenter, 0.05, 100)).toEqual([])
    expect(onSpeechStart).not.toHaveBeenCalled()
    // Steady noise at the calibrated level remains rejected, proving the floor was re-estimated.
    expect(feed(segmenter, 0.05, 1_000)).toEqual([])
    expect(segmenter.isSpeaking()).toBe(false)
  })

  it('counts speech that started inside the calibration window toward minimum speech', () => {
    const onSpeechStart = vi.fn()
    const segmenter = new PhraseSegmenter({ sampleRate: RATE, onSpeechStart })
    // 20 ms of silence, then 80 ms of speech end the 100 ms calibration window.
    // The amplitude jump marks the calibration as speech-contaminated, so the floor stays at zero.
    expect(feed(segmenter, 0, 20)).toEqual([])
    expect(feed(segmenter, 0.04, 80)).toEqual([])
    // 280 ms more speech reaches 360 ms of active speech only if the 80 ms caught during
    // calibration is counted; without it the phrase is below the 350 ms minimum and dropped.
    expect(feed(segmenter, 0.04, 280)).toEqual([])
    expect(segmenter.isSpeaking()).toBe(true)
    expect(onSpeechStart).toHaveBeenCalledTimes(1)
    expect(feed(segmenter, 0, 700)).toHaveLength(1)
  })
})

describe('listening like Live talk', () => {
  /** Blocks as a 48 kHz microphone delivers them: 128 samples, about 2.7 ms. */
  function blocks(segmenter: PhraseSegmenter, amplitude: number, ms: number): Float32Array[] {
    const emitted: Float32Array[] = []
    const count = Math.round((ms * 48) / 128)
    for (let index = 0; index < count; index += 1) emitted.push(...segmenter.push(tone(amplitude, 128 / 48, 48_000)))
    return emitted
  }

  it('ends a sentence although keys click during the pause', () => {
    const onEarlyPauseCancelled = vi.fn()
    const segmenter = new PhraseSegmenter({ sampleRate: 48_000, earlyPauseMs: 300, onEarlyPause: () => {}, onEarlyPauseCancelled })
    blocks(segmenter, 0.0005, 200)
    expect(blocks(segmenter, 0.2, 800)).toHaveLength(0)
    const emitted: Float32Array[] = []
    // A click of about 5 ms every 200 ms.
    for (let index = 0; index < 4; index += 1) emitted.push(...blocks(segmenter, 0.0005, 195), ...blocks(segmenter, 0.3, 5))
    expect(emitted).toHaveLength(1)
    expect(onEarlyPauseCancelled).not.toHaveBeenCalled()
  })

  it('emits a word of 200 ms and reports a shorter noise as dropped', () => {
    const onPhraseDropped = vi.fn()
    const segmenter = new PhraseSegmenter({ minSpeechMs: 140, onPhraseDropped })
    feed(segmenter, 0.0005, 200)
    feed(segmenter, 0.2, 200)
    expect(feed(segmenter, 0.0005, 700)).toHaveLength(1)
    feed(segmenter, 0.2, 80)
    expect(feed(segmenter, 0.0005, 700)).toHaveLength(0)
    expect(onPhraseDropped).toHaveBeenCalledOnce()
  })

  it('learns a fan that starts later, and hears speech over it', () => {
    const segmenter = new PhraseSegmenter({ minSpeechMs: 140 })
    feed(segmenter, 0.001, 500)
    // The fan is louder than the threshold of the quiet room.
    feed(segmenter, 0.03, 4_000)
    expect(segmenter.isSpeaking()).toBe(false)
    feed(segmenter, 0.3, 600)
    expect(feed(segmenter, 0.03, 800)).toHaveLength(1)
  })

  it('hears one-word requests over a rumbling fan and typing', () => {
    const segmenter = new PhraseSegmenter({ sampleRate: 48_000, minSpeechMs: 140, minSpeechThreshold: 0.003 })
    let seed = 7
    const noise = (): number => {
      seed = (seed * 16_807) % 2_147_483_647
      return seed / 1_073_741_824 - 1
    }
    let rumble = 0
    let sample = 0
    const room = (ms: number, voice: number): number => {
      let phrases = 0
      for (let block = 0; block < Math.round((ms * 48) / 128); block += 1) {
        const frame = new Float32Array(128)
        for (let index = 0; index < 128; index += 1, sample += 1) {
          rumble = 0.98 * rumble + 0.02 * noise()
          // A key click of 6 ms, about twice a second, and the fan's hiss on top of its rumble.
          const click = sample % 20_000 < 288 ? 0.1 * noise() : 0
          frame[index] = 0.5 * rumble + 0.004 * noise() + click + voice * Math.sin((2 * Math.PI * 440 * sample) / 48_000)
        }
        phrases += segmenter.push(frame).length
      }
      return phrases
    }
    for (let block = 0; block < 100; block += 1) segmenter.push(new Float32Array(128))
    // The fan itself may pass for one phrase until it is learned.
    expect(room(6_000, 0)).toBeLessThanOrEqual(1)
    for (let request = 0; request < 3; request += 1) {
      expect(room(500, 0.2)).toBe(0)
      expect(room(1_500, 0)).toBe(1)
    }
  })

  it('does not mistake noise that swells and fades for endless speech', () => {
    const onSpeechStart = vi.fn()
    const segmenter = new PhraseSegmenter({ minSpeechMs: 140, minSpeechThreshold: 0.003, onSpeechStart })
    feed(segmenter, 0.0005, 300)
    let seed = 11
    let phrases = 0
    for (let block = 0; block < 1_000; block += 1) {
      const level = 0.05 * (1 + 0.8 * Math.sin(block / 12))
      const frame = new Float32Array(160)
      for (let index = 0; index < frame.length; index += 1) {
        seed = (seed * 16_807) % 2_147_483_647
        frame[index] = level * (seed / 1_073_741_824 - 1)
      }
      phrases += segmenter.push(frame).length
    }
    expect(phrases).toBe(0)
    expect(onSpeechStart).not.toHaveBeenCalled()
    feed(segmenter, 0.3, 500)
    expect(feed(segmenter, 0.0005, 800)).toHaveLength(1)
  })

  it('does not take two seconds of talking without a pause for noise', () => {
    const segmenter = new PhraseSegmenter({ minSpeechMs: 140, minSpeechThreshold: 0.003 })
    feed(segmenter, 0.0005, 200)
    // Loud and softer syllables, never silent.
    for (let index = 0; index < 15; index += 1) { feed(segmenter, 0.25, 120); feed(segmenter, 0.02, 60) }
    // The sentence ends softly.
    expect(feed(segmenter, 0.02, 900)).toHaveLength(0)
    expect(segmenter.isSpeaking()).toBe(true)
    const [phrase] = feed(segmenter, 0.0005, 700)
    expect((phrase?.length ?? 0) / RATE).toBeGreaterThan(3.5)
  })

  it('keeps the beginning of a word that starts just before the pause would end the phrase', () => {
    const segmenter = new PhraseSegmenter({ minSpeechMs: 140 })
    feed(segmenter, 0.0005, 200)
    feed(segmenter, 0.2, 500)
    expect(feed(segmenter, 0.0005, 630)).toHaveLength(0)
    expect(feed(segmenter, 0.2, 400)).toHaveLength(0)
    const [phrase] = feed(segmenter, 0.0005, 700)
    expect((phrase?.length ?? 0) / RATE).toBeGreaterThan(1.5)
  })

  it('cuts a long request in a gap between words and carries the rest over', () => {
    const segmenter = new PhraseSegmenter({ maxPhraseMs: 5_000, carryOver: true, preRollMs: 0 })
    feed(segmenter, 0.0005, 200)
    feed(segmenter, 0.2, 3_500)
    feed(segmenter, 0.001, 100)
    let first: Float32Array | undefined
    for (let index = 0; index < 200 && first === undefined; index += 1) [first] = segmenter.push(tone(0.2, 10))
    expect(segmenter.continues).toBe(true)
    expect((first?.length ?? 0) / RATE).toBeGreaterThan(3.4)
    expect((first?.length ?? 0) / RATE).toBeLessThan(3.7)
    const [rest] = feed(segmenter, 0.0005, 700)
    expect(segmenter.continues).toBe(false)
    expect((rest?.length ?? 0) / RATE).toBeGreaterThan(1.3)
  })
})
