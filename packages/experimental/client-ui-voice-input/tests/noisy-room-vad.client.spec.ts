/** Adaptive energy VAD behaviour under deterministic stationary and rising room noise. */
import { describe, expect, it } from 'vitest'
import { PhraseSegmenter } from '../src/client/phrase-segmenter.ts'

const SAMPLE_RATE = 16_000

function tone(ms: number, amplitude: number, frequency = 220): Float32Array {
  const length = Math.round((SAMPLE_RATE * ms) / 1000)
  const frame = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    frame[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE)
  }
  return frame
}

function whiteNoise(ms: number, amplitude: number, seed: number): Float32Array {
  const length = Math.round((SAMPLE_RATE * ms) / 1000)
  const frame = new Float32Array(length)
  let value = seed >>> 0
  for (let i = 0; i < length; i += 1) {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    frame[i] = amplitude * ((value / 0xffffffff) * 2 - 1)
  }
  return frame
}

function mix(a: Float32Array, b: Float32Array): Float32Array {
  const length = Math.max(a.length, b.length)
  const frame = new Float32Array(length)
  for (let i = 0; i < length; i += 1) frame[i] = (a[i] ?? 0) + (b[i] ?? 0)
  return frame
}

function segmenter(): PhraseSegmenter {
  return new PhraseSegmenter({
    sampleRate: SAMPLE_RATE,
    noiseCalibrationMs: 200,
    silenceMs: 400,
    minSpeechMs: 200,
  })
}

describe('noisy-room adaptive VAD', () => {
  for (const [label, noiseAmplitude, speechAmplitude] of [
    ['quiet room', 0.002, 0.05],
    ['desk fan', 0.02, 0.08],
    ['noisy room', 0.05, 0.15],
    ['loud background', 0.09, 0.22],
  ] as const) {
    it(`finds one phrase over stationary ${label} noise without false onset`, () => {
      const vad = segmenter()
      expect(vad.push(whiteNoise(300, noiseAmplitude, 1))).toEqual([])
      expect(vad.isSpeaking()).toBe(false)
      expect(vad.push(mix(whiteNoise(500, noiseAmplitude, 2), tone(500, speechAmplitude)))).toEqual([])
      expect(vad.isSpeaking()).toBe(true)
      const emitted = vad.push(whiteNoise(500, noiseAmplitude, 3))
      expect(emitted).toHaveLength(1)
      expect(emitted[0]!.length).toBeGreaterThan(6_400)
      expect(vad.isSpeaking()).toBe(false)
    })
  }

  it('tracks a rising fan without treating stationary loud noise as speech', () => {
    const vad = segmenter()
    vad.push(whiteNoise(300, 0.005, 4))
    let emitted = 0
    for (const amplitude of [0.01, 0.02, 0.04, 0.08, 0.12]) {
      for (let step = 0; step < 20; step += 1) {
        emitted += vad.push(whiteNoise(50, amplitude, step + 10)).length
      }
    }
    expect(emitted).toBe(0)
    expect(vad.isSpeaking()).toBe(false)
  })

  it('still detects quiet speech after calibrating to a noisy room floor', () => {
    const vad = segmenter()
    vad.push(whiteNoise(300, 0.04, 7))
    expect(vad.isSpeaking()).toBe(false)
    expect(vad.push(mix(whiteNoise(450, 0.04, 8), tone(450, 0.1)))).toEqual([])
    expect(vad.isSpeaking()).toBe(true)
    expect(vad.push(whiteNoise(500, 0.04, 9))).toHaveLength(1)
  })
})
