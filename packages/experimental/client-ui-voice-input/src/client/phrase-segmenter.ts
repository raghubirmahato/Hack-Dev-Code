/** Client-side energy VAD phrase segmenter for live phrase-by-phrase dictation and hands-free utterances. */

/** Configuration for client-side VAD pause-cut segmentation. */
export interface PhraseSegmenterOptions {
  /** Sample rate of incoming PCM frames (default: 16000 Hz). */
  readonly sampleRate?: number
  /** RMS amplitude above which a frame counts as active speech (default: 0.015). */
  readonly speechThreshold?: number
  /** Continuous silence duration in milliseconds that ends a spoken phrase (default: 650). */
  readonly silenceMs?: number
  /** Minimum active speech duration in milliseconds required before emitting a phrase (default: 350). */
  readonly minSpeechMs?: number
  /** Maximum phrase duration in milliseconds before forcing a cut during continuous speech (default: 15000). */
  readonly maxPhraseMs?: number
  /** Leading audio context kept before speech onset in milliseconds (default: 200). */
  readonly preRollMs?: number
  /** Optional callback fired immediately on silence-to-speech onset (used for Live talk barge-in). */
  readonly onSpeechStart?: () => void
}

/**
 * Compute root-mean-square amplitude of a mono PCM frame.
 * @param frame - normalized floating-point samples in [-1, 1].
 * @returns non-negative RMS value.
 */
export function frameRms(frame: Float32Array): number {
  if (frame.length === 0) return 0
  let sum = 0
  for (let i = 0; i < frame.length; i++) {
    const sample = frame[i] ?? 0
    sum += sample * sample
  }
  return Math.sqrt(sum / frame.length)
}

/**
 * Resample mono floating-point audio to 16 kHz using linear interpolation.
 * @param samples - input mono samples at `sourceSampleRate`.
 * @param sourceSampleRate - input sample rate in Hz.
 * @returns 16 kHz mono samples.
 */
export function resampleTo16k(samples: Float32Array, sourceSampleRate: number): Float32Array {
  if (sourceSampleRate <= 0 || samples.length === 0) return new Float32Array(0)
  if (sourceSampleRate === 16_000) return samples.slice()
  const ratio = sourceSampleRate / 16_000
  const outputLength = Math.max(1, Math.floor(samples.length / ratio))
  const output = new Float32Array(outputLength)
  for (let i = 0; i < outputLength; i++) {
    const position = i * ratio
    const low = Math.floor(position)
    const high = Math.min(samples.length - 1, low + 1)
    const frac = position - low
    const a = samples[low] ?? 0
    const b = samples[high] ?? a
    output[i] = a + (b - a) * frac
  }
  return output
}

function concatFrames(frames: readonly Float32Array[]): Float32Array {
  let total = 0
  for (const frame of frames) total += frame.length
  const merged = new Float32Array(total)
  let offset = 0
  for (const frame of frames) {
    merged.set(frame, offset)
    offset += frame.length
  }
  return merged
}

/**
 * Stateful VAD pause-cut segmenter that emits completed speech phrases on natural pauses
 * or at `maxPhraseMs` so dictation text can stream live while recording.
 */
export class PhraseSegmenter {
  private readonly sampleRate: number
  private readonly speechThreshold: number
  private readonly silenceSamples: number
  private readonly minSpeechSamples: number
  private readonly maxPhraseSamples: number
  private readonly preRollSamples: number
  private readonly onSpeechStart: (() => void) | undefined

  private preRoll: Float32Array[] = []
  private preRollCount = 0
  private activeFrames: Float32Array[] = []
  private activeCount = 0
  private speechSamples = 0
  private trailingSilenceSamples = 0
  private inSpeech = false

  /** @param options - thresholds and pause durations controlling phrase boundaries. */
  constructor(options: PhraseSegmenterOptions = {}) {
    this.sampleRate = options.sampleRate ?? 16_000
    this.speechThreshold = options.speechThreshold ?? 0.015
    this.silenceSamples = Math.round(((options.silenceMs ?? 650) * this.sampleRate) / 1000)
    this.minSpeechSamples = Math.round(((options.minSpeechMs ?? 350) * this.sampleRate) / 1000)
    this.maxPhraseSamples = Math.round(((options.maxPhraseMs ?? 15_000) * this.sampleRate) / 1000)
    this.preRollSamples = Math.round(((options.preRollMs ?? 200) * this.sampleRate) / 1000)
    this.onSpeechStart = options.onSpeechStart
  }

  /**
   * Whether the segmenter is currently inside an active spoken phrase.
   * @returns true while accumulating active speech frames.
   */
  isSpeaking(): boolean {
    return this.inSpeech
  }

  /**
   * Feed one mono PCM frame into the VAD state machine.
   * @param frame - mono samples at the configured sample rate.
   * @returns zero or more finalized phrase sample buffers ready for WAV encoding.
   */
  push(frame: Float32Array): Float32Array[] {
    if (frame.length === 0) return []
    const copy = frame.slice()
    const speaking = frameRms(copy) >= this.speechThreshold
    const emitted: Float32Array[] = []

    if (!this.inSpeech) {
      if (!speaking) {
        this.pushPreRoll(copy)
        return emitted
      }
      this.inSpeech = true
      this.activeFrames = [...this.preRoll, copy]
      this.activeCount = this.preRollCount + copy.length
      this.speechSamples = copy.length
      this.trailingSilenceSamples = 0
      this.preRoll = []
      this.preRollCount = 0
      this.onSpeechStart?.()
    } else {
      this.activeFrames.push(copy)
      this.activeCount += copy.length
      if (speaking) {
        this.speechSamples += copy.length
        this.trailingSilenceSamples = 0
      } else {
        this.trailingSilenceSamples += copy.length
      }
    }

    const reachedPause = this.trailingSilenceSamples >= this.silenceSamples
    const reachedMax = this.activeCount >= this.maxPhraseSamples
    if (reachedPause || reachedMax) {
      const phrase = this.finalize(reachedPause)
      if (phrase !== undefined) emitted.push(phrase)
    }
    return emitted
  }

  /**
   * Flush any remaining spoken audio when recording stops.
   * @returns trailing spoken phrase if it contains enough active speech, else undefined.
   */
  flush(): Float32Array | undefined {
    if (!this.inSpeech) {
      this.reset()
      return undefined
    }
    return this.finalize(false)
  }

  /** Discard all buffered audio and return to idle silence tracking. */
  reset(): void {
    this.preRoll = []
    this.preRollCount = 0
    this.activeFrames = []
    this.activeCount = 0
    this.speechSamples = 0
    this.trailingSilenceSamples = 0
    this.inSpeech = false
  }

  private pushPreRoll(frame: Float32Array): void {
    if (this.preRollSamples <= 0) return
    this.preRoll.push(frame)
    this.preRollCount += frame.length
    while (this.preRoll.length > 1 && this.preRollCount - (this.preRoll[0]?.length ?? 0) >= this.preRollSamples) {
      const dropped = this.preRoll.shift()
      if (dropped) this.preRollCount -= dropped.length
    }
  }

  private finalize(trimTrailingSilence: boolean): Float32Array | undefined {
    const enoughSpeech = this.speechSamples >= this.minSpeechSamples
    const merged = enoughSpeech ? concatFrames(this.activeFrames) : undefined
    const keepSilence = Math.min(this.trailingSilenceSamples, Math.round(0.15 * this.sampleRate))
    const trimSamples = trimTrailingSilence ? Math.max(0, this.trailingSilenceSamples - keepSilence) : 0
    this.reset()
    if (merged === undefined) return undefined
    const end = Math.max(1, merged.length - trimSamples)
    return end < merged.length ? merged.subarray(0, end).slice() : merged
  }
}
