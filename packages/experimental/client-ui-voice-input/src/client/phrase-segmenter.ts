/** Client-side adaptive energy VAD phrase segmenter for live phrase-by-phrase dictation and hands-free utterances. */

/** Configuration for client-side VAD pause-cut segmentation. */
export interface PhraseSegmenterOptions {
  /** Sample rate of incoming PCM frames (default: 16000 Hz). */
  readonly sampleRate?: number
  /**
   * Fixed RMS speech threshold. Setting this disables adaptive noise-floor tracking and calibration.
   * Without it, the live segmenter calibrates the room noise floor and adapts thresholds between
   * `minSpeechThreshold` and `maxSpeechThreshold`.
   */
  readonly speechThreshold?: number
  /** Lowest adaptive RMS threshold for quiet rooms (default: 0.008). */
  readonly minSpeechThreshold?: number
  /** Highest adaptive RMS threshold for noisy rooms (default: 0.12). */
  readonly maxSpeechThreshold?: number
  /** Multiple of the tracked noise floor required to start speech (default: 2.2). */
  readonly noiseMultiplier?: number
  /** Initial noise-floor estimate before calibration frames arrive (default: 0.003). */
  readonly initialNoiseFloor?: number
  /** Milliseconds of pre-roll used to estimate the room noise floor without emitting speech (default: 100). */
  readonly noiseCalibrationMs?: number
  /** Milliseconds of active speech required before firing `onSpeechStart` (default: 40). */
  readonly onsetConfirmMs?: number
  /** Fraction of the start threshold still counted as active speech after onset (default: 0.6). */
  readonly hysteresis?: number
  /** Continuous silence duration in milliseconds that ends a spoken phrase (default: 650). */
  readonly silenceMs?: number
  /** Minimum active speech duration in milliseconds required before emitting a phrase (default: 350). */
  readonly minSpeechMs?: number
  /** Maximum phrase duration in milliseconds before forcing a cut during continuous speech (default: 15000). */
  readonly maxPhraseMs?: number
  /** Leading audio context kept before speech onset in milliseconds (default: 200). */
  readonly preRollMs?: number
  /** Optional callback fired once speech is confirmed on silence-to-speech onset (used for Live talk barge-in). */
  readonly onSpeechStart?: () => void
  /**
   * Silence in milliseconds after which the phrase so far is offered early through `onEarlyPause`, before
   * `silenceMs` ends it (default: off). Lets a consumer start recognition while the pause is still being confirmed.
   */
  readonly earlyPauseMs?: number
  /**
   * Fired once per pause when trailing silence reaches `earlyPauseMs`, with the phrase trimmed exactly as the final
   * phrase will be. When silence goes on to `silenceMs`, the emitted phrase carries the same speech.
   */
  readonly onEarlyPause?: (phrase: Float32Array) => void
  /** Fired when speech resumes after `onEarlyPause`, so the early phrase is no longer the whole phrase. */
  readonly onEarlyPauseCancelled?: () => void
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
  private readonly adaptive: boolean
  private readonly fixedThreshold: number
  private readonly minThreshold: number
  private readonly maxThreshold: number
  private readonly noiseMultiplier: number
  private readonly initialNoiseFloor: number
  private readonly calibrationSamples: number
  private readonly onsetSamples: number
  private readonly hysteresis: number
  private readonly silenceSamples: number
  private readonly minSpeechSamples: number
  private readonly maxPhraseSamples: number
  private readonly preRollSamples: number
  private readonly onSpeechStart: (() => void) | undefined
  private readonly earlyPauseSamples: number | undefined
  private readonly onEarlyPause: ((phrase: Float32Array) => void) | undefined
  private readonly onEarlyPauseCancelled: (() => void) | undefined

  private calibrated: boolean
  private calibrationSeen = 0
  private calibrationMin: number | undefined
  private calibrationMax: number | undefined
  private noiseFloor: number
  private preRoll: Float32Array[] = []
  private preRollCount = 0
  private activeFrames: Float32Array[] = []
  private activeCount = 0
  private speechSamples = 0
  private trailingSilenceSamples = 0
  private inSpeech = false
  private onsetNotified = false
  /** Whether the current pause already offered the phrase early. */
  private earlyOffered = false

  /** @param options - thresholds and pause durations controlling phrase boundaries. */
  constructor(options: PhraseSegmenterOptions = {}) {
    this.sampleRate = options.sampleRate ?? 16_000
    this.adaptive = options.speechThreshold === undefined
    this.minThreshold = options.minSpeechThreshold ?? 0.008
    this.maxThreshold = Math.max(this.minThreshold, options.maxSpeechThreshold ?? 0.12)
    this.fixedThreshold = options.speechThreshold ?? this.minThreshold
    this.noiseMultiplier = Math.max(1.1, options.noiseMultiplier ?? 2.2)
    this.initialNoiseFloor = Math.max(0, options.initialNoiseFloor ?? 0.003)
    this.noiseFloor = this.clampNoiseFloor(this.initialNoiseFloor)
    this.hysteresis = Math.min(1, Math.max(0.1, options.hysteresis ?? 0.6))
    this.minSpeechSamples = Math.round(((options.minSpeechMs ?? 350) * this.sampleRate) / 1000)
    const calibrationMs = this.adaptive ? Math.max(0, options.noiseCalibrationMs ?? 100) : 0
    this.calibrationSamples = Math.round((calibrationMs * this.sampleRate) / 1000)
    this.calibrated = this.calibrationSamples === 0
    this.onsetSamples = Math.min(
      this.minSpeechSamples,
      Math.round((Math.max(0, options.onsetConfirmMs ?? 40) * this.sampleRate) / 1000),
    )
    this.silenceSamples = Math.round(((options.silenceMs ?? 650) * this.sampleRate) / 1000)
    this.maxPhraseSamples = Math.round(((options.maxPhraseMs ?? 15_000) * this.sampleRate) / 1000)
    const preRollMs = Math.max(options.preRollMs ?? 200, calibrationMs)
    this.preRollSamples = Math.round((preRollMs * this.sampleRate) / 1000)
    this.onSpeechStart = options.onSpeechStart
    this.onEarlyPause = options.onEarlyPause
    this.onEarlyPauseCancelled = options.onEarlyPauseCancelled
    // An early offer only helps when it comes before the pause that ends the phrase.
    const early = options.earlyPauseMs === undefined ? undefined : Math.round((options.earlyPauseMs * this.sampleRate) / 1000)
    this.earlyPauseSamples = early !== undefined && early > 0 && early < this.silenceSamples ? early : undefined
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
    const rms = frameRms(copy)
    const emitted: Float32Array[] = []

    if (this.adaptive && !this.calibrated) {
      this.pushPreRoll(copy)
      this.calibrationMin = Math.min(this.calibrationMin ?? rms, rms)
      this.calibrationMax = Math.max(this.calibrationMax ?? rms, rms)
      this.calibrationSeen += copy.length
      if (this.calibrationSeen >= this.calibrationSamples) this.finishCalibration()
      return emitted
    }

    if (!this.inSpeech) {
      const trigger = this.startThreshold()
      if (rms < trigger) {
        if (this.adaptive) this.adaptNoiseFloor(rms, copy.length)
        this.pushPreRoll(copy)
        return emitted
      }
      this.inSpeech = true
      this.activeFrames = [...this.preRoll, copy]
      this.activeCount = this.preRollCount + copy.length
      // Speech that began inside the calibration window is buffered in pre-roll and still counts
      // toward minimum speech duration and onset confirmation.
      this.speechSamples = (this.adaptive ? this.activePreRollSamples(trigger) : 0) + copy.length
      this.trailingSilenceSamples = 0
      this.preRoll = []
      this.preRollCount = 0
      if (this.speechSamples >= this.onsetSamples) this.notifyOnset()
    } else {
      this.activeFrames.push(copy)
      this.activeCount += copy.length
      if (rms >= this.continueThreshold()) {
        this.speechSamples += copy.length
        this.trailingSilenceSamples = 0
        if (!this.onsetNotified && this.speechSamples >= this.onsetSamples) this.notifyOnset()
        if (this.earlyOffered) {
          this.earlyOffered = false
          this.onEarlyPauseCancelled?.()
        }
      } else {
        this.trailingSilenceSamples += copy.length
        this.offerEarly()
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
    this.clearPhrase()
    if (this.adaptive && this.calibrationSamples > 0) {
      this.calibrated = false
      this.calibrationSeen = 0
      this.calibrationMin = undefined
      this.calibrationMax = undefined
      this.noiseFloor = this.clampNoiseFloor(this.initialNoiseFloor)
    }
  }

  private clearPhrase(): void {
    this.preRoll = []
    this.preRollCount = 0
    this.activeFrames = []
    this.activeCount = 0
    this.speechSamples = 0
    this.trailingSilenceSamples = 0
    this.inSpeech = false
    this.onsetNotified = false
    this.earlyOffered = false
  }

  private offerEarly(): void {
    if (this.earlyOffered || this.earlyPauseSamples === undefined || this.onEarlyPause === undefined) return
    if (this.trailingSilenceSamples < this.earlyPauseSamples || this.trailingSilenceSamples >= this.silenceSamples) return
    if (this.speechSamples < this.minSpeechSamples) return
    this.earlyOffered = true
    const merged = concatFrames(this.activeFrames)
    const keepSilence = Math.min(this.trailingSilenceSamples, Math.round(0.15 * this.sampleRate))
    const end = Math.max(1, merged.length - Math.max(0, this.trailingSilenceSamples - keepSilence))
    this.onEarlyPause(end < merged.length ? merged.subarray(0, end).slice() : merged)
  }

  private notifyOnset(): void {
    this.onsetNotified = true
    this.onSpeechStart?.()
  }

  private activePreRollSamples(trigger: number): number {
    let samples = 0
    for (const frame of this.preRoll) {
      if (frameRms(frame) >= trigger) samples += frame.length
    }
    return samples
  }

  private clampNoiseFloor(value: number): number {
    return Math.max(0, Math.min(value, this.maxThreshold / this.noiseMultiplier))
  }

  private finishCalibration(): void {
    const low = this.calibrationMin ?? this.initialNoiseFloor
    const high = this.calibrationMax ?? low
    // Speech in the calibration window swings much more than furnace, fan, or street hum.
    const contaminated = high - low > Math.max(0.004, low * 0.5)
    this.noiseFloor = this.clampNoiseFloor(contaminated ? Math.min(low, this.initialNoiseFloor) : low)
    this.calibrated = true
    this.calibrationMin = undefined
    this.calibrationMax = undefined
  }

  private adaptNoiseFloor(rms: number, samples: number): void {
    // Noise drops are followed quickly; rises are slower so a brief word tail cannot raise the floor.
    const timeConstant = rms < this.noiseFloor ? 0.08 : 0.5
    const alpha = 1 - Math.exp(-(samples / this.sampleRate) / timeConstant)
    this.noiseFloor = this.clampNoiseFloor(this.noiseFloor + (rms - this.noiseFloor) * alpha)
  }

  private startThreshold(): number {
    if (!this.adaptive) return this.fixedThreshold
    return Math.max(this.minThreshold, Math.min(this.maxThreshold, this.noiseFloor * this.noiseMultiplier))
  }

  private continueThreshold(): number {
    const trigger = this.startThreshold()
    const lowered = trigger * this.hysteresis
    if (!this.adaptive) return lowered
    return Math.max(lowered, this.noiseFloor * 1.1)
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
    if (enoughSpeech && !this.onsetNotified) this.notifyOnset()
    this.clearPhrase()
    if (merged === undefined) return undefined
    const end = Math.max(1, merged.length - trimSamples)
    return end < merged.length ? merged.subarray(0, end).slice() : merged
  }
}
