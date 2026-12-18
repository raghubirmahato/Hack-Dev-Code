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
