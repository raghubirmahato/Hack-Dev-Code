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
  /**
   * Sound in milliseconds that ends a pause (default: 60). A shorter burst, such as a key click, counts as silence, so
   * typing after a sentence does not hold the sentence back.
   */
  readonly resumeConfirmMs?: number
  /**
   * Cut a phrase that reaches `maxPhraseMs` at its quietest recent moment and carry the rest into the next phrase, so
   * no word is split (default: false). {@link PhraseSegmenter.continues} then tells that more follows.
   */
  readonly carryOver?: boolean
  /** Fired when sound that was reported by `onSpeechStart` turned out too short to be a phrase. */
  readonly onPhraseDropped?: () => void
}

/** Shortest piece of sound that is judged on its own, in milliseconds; microphones deliver blocks of about 3 ms. */
const WINDOW_MS = 20
/** Steady sound over this long is noise: nobody talks so long without a gap between words. */
const STEADY_NOISE_MS = 2_000
/**
 * How far the louder part of a steady noise lies above its quiet part. Both are taken from the middle of the levels, so
 * a few key clicks do not hide a fan; between the syllables of speech the level falls much further.
 */
const STEADY_NOISE_RANGE = 2
/** Fans, traffic and handling noise are strongest below this frequency, where speech carries little. */
const RUMBLE_HZ = 160
/** How far back a phrase cut for its length looks for a quiet moment. */
const CUT_SEARCH_MS = 3_000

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

/** Rate at which periodicity is judged; the vowels' fundamental and first harmonics lie well below its half. */
const VOICING_RATE = 8_000
/** Samples compared with themselves shifted: 32 ms, two periods of a deep voice. */
const VOICING_WINDOW = 256
/** Shifts tried, for voices from 400 down to 80 Hz. */
const VOICING_MIN_LAG = 20
const VOICING_MAX_LAG = 100
/** Similarity from which sound counts as a voice; noise stays below however loud it is. */
const VOICED = 0.55
/** Consonants without voice last shorter than this; longer noise in a phrase is not speech. */
const UNVOICED_MS = 300
/** Voice a phrase has to contain. */
const MIN_VOICED_MS = 60

/** Tells voices, which vibrate regularly, from fans, hiss and key clicks, which do not. */
class VoicingDetector {
  private readonly step: number
  private readonly recent = new Float32Array(VOICING_WINDOW + VOICING_MAX_LAG)
  private sum = 0
  private count = 0
  private position = 0

  constructor(sampleRate: number) {
    this.step = Math.max(1, sampleRate / VOICING_RATE)
  }

  /** Take the next samples, already without rumble. */
  push(samples: Float32Array): void {
    const reduced: number[] = []
    for (const sample of samples) {
      this.sum += sample
      this.count += 1
      this.position += 1
      if (this.position < this.step) continue
      this.position -= this.step
      reduced.push(this.sum / this.count)
      this.sum = 0
      this.count = 0
    }
    const kept = reduced.slice(-this.recent.length)
    this.recent.copyWithin(0, kept.length)
    this.recent.set(kept, this.recent.length - kept.length)
  }

  /** Whether the latest samples repeat themselves the way a voice does. */
  voiced(): boolean {
    const x = this.recent
    const start = VOICING_MAX_LAG
    let energy = 0
    for (let index = start; index < x.length; index += 1) energy += (x[index] ?? 0) ** 2
    if (energy === 0) return false
    for (let lag = VOICING_MIN_LAG; lag <= VOICING_MAX_LAG; lag += 1) {
      let product = 0
      let shifted = 0
      for (let index = start; index < x.length; index += 1) {
        const other = x[index - lag] ?? 0
        product += (x[index] ?? 0) * other
        shifted += other * other
      }
      if (product > 0 && product / Math.sqrt(energy * shifted) >= VOICED) return true
    }
    return false
  }
}

/** Second-order high-pass filter that keeps its state from one block to the next. */
class RumbleFilter {
  private readonly b0: number
  private readonly a1: number
  private readonly a2: number
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0

  constructor(sampleRate: number) {
    const omega = (2 * Math.PI * RUMBLE_HZ) / sampleRate
    const alpha = Math.sin(omega) / Math.SQRT2
    const a0 = 1 + alpha
    this.b0 = (1 + Math.cos(omega)) / 2 / a0
    this.a1 = (-2 * Math.cos(omega)) / a0
    this.a2 = (1 - alpha) / a0
  }

  /** One block without its rumble. */
  apply(frame: Float32Array): Float32Array {
    return frame.map((x) => {
      const y = this.b0 * (x - 2 * this.x1 + this.x2) - this.a1 * this.y1 - this.a2 * this.y2
      this.x2 = this.x1
      this.x1 = x
      this.y2 = this.y1
      this.y1 = y
      return y
    })
  }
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

  private readonly onPhraseDropped: (() => void) | undefined
  private readonly resumeSamples: number
  private readonly carryOver: boolean
  private readonly windowSamples: number
  /** Judges loudness for the adaptive thresholds; a fixed threshold is compared with the raw level. */
  private readonly filter: RumbleFilter | undefined
  private readonly voicing: VoicingDetector | undefined
  private readonly unvoicedSamples: number
  private readonly minVoicedSamples: number
  /** Sound since a voice was last heard, and voice in the current phrase. */
  private sinceVoice = 0
  private voicedCount = 0

  /** Blocks collected until they fill one window. */
  private partial: Float32Array[] = []
  private partialCount = 0
  /** Sound since the pause began that is still too short to end it. */
  private burstSamples = 0
  /** Loudness of each kept window as it was judged. */
  private readonly levels = new WeakMap<Float32Array, number>()
  /** Loudness of the latest windows of the current phrase, for telling steady noise from speech. */
  private recentLevels: { readonly rms: number; readonly samples: number }[] = []
  private recentCount = 0
  private moreFollows = false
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
    this.onPhraseDropped = options.onPhraseDropped
    this.resumeSamples = Math.round((Math.max(0, options.resumeConfirmMs ?? 60) * this.sampleRate) / 1000)
    this.carryOver = options.carryOver ?? false
    this.windowSamples = Math.round((WINDOW_MS * this.sampleRate) / 1000)
    this.filter = this.adaptive ? new RumbleFilter(this.sampleRate) : undefined
    this.voicing = this.adaptive ? new VoicingDetector(this.sampleRate) : undefined
    this.unvoicedSamples = Math.round((UNVOICED_MS * this.sampleRate) / 1000)
    this.minVoicedSamples = this.adaptive ? Math.round((MIN_VOICED_MS * this.sampleRate) / 1000) : 0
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
   * Whether the phrase just returned by {@link push} was cut for its length and the person is still talking.
   * @returns true when the next phrase continues it.
   */
  get continues(): boolean {
    return this.moreFollows
  }

  /**
   * Feed one mono PCM frame into the VAD state machine. Blocks shorter than a window are collected first.
   * @param frame - mono samples at the configured sample rate.
   * @returns zero or more finalized phrase sample buffers ready for WAV encoding.
   */
  push(frame: Float32Array): Float32Array[] {
    if (frame.length === 0) return []
    if (this.partialCount === 0 && frame.length >= this.windowSamples) return this.pushWindow(frame.slice())
    this.partial.push(frame.slice())
    this.partialCount += frame.length
    return this.partialCount < this.windowSamples ? [] : this.pushWindow(this.takePartial())
  }

  private takePartial(): Float32Array {
    const window = concatFrames(this.partial)
    this.partial = []
    this.partialCount = 0
    return window
  }

  private pushWindow(copy: Float32Array): Float32Array[] {
    this.moreFollows = false
    const filtered = this.filter?.apply(copy) ?? copy
    const rms = frameRms(filtered)
    this.voicing?.push(filtered)
    this.levels.set(copy, rms)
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
      this.sinceVoice = 0
      this.voicedCount = this.voicing?.voiced() === true ? copy.length : 0
      this.activeFrames = [...this.preRoll, copy]
      this.activeCount = this.preRollCount + copy.length
      // Speech that began inside the calibration window is buffered in pre-roll and still counts
      // toward minimum speech duration and onset confirmation.
      this.speechSamples = (this.adaptive ? this.activePreRollSamples(trigger) : 0) + copy.length
      this.trailingSilenceSamples = 0
      this.preRoll = []
      this.preRollCount = 0
      if (this.hasOnset()) this.notifyOnset()
    } else {
      this.activeFrames.push(copy)
      this.activeCount += copy.length
      this.trackSteadyNoise(rms, copy.length)
      const loud = rms >= this.continueThreshold()
      const voiced = loud && this.voicing?.voiced() !== false
      this.sinceVoice = voiced ? 0 : this.sinceVoice + copy.length
      if (voiced) this.voicedCount += copy.length
      const active = loud && this.sinceVoice < this.unvoicedSamples
      this.burstSamples = active ? this.burstSamples + copy.length : 0
      if (active && (this.trailingSilenceSamples === 0 || this.burstSamples >= this.resumeSamples)) {
        this.speechSamples += this.trailingSilenceSamples === 0 ? copy.length : this.burstSamples
        this.trailingSilenceSamples = 0
        if (!this.onsetNotified && this.hasOnset()) this.notifyOnset()
        if (this.earlyOffered) {
          this.earlyOffered = false
          this.onEarlyPauseCancelled?.()
        }
      } else {
        this.trailingSilenceSamples += copy.length
        this.offerEarly()
      }
    }

    // Sound that may be the next word keeps the phrase open until it is one, or is over.
    const reachedPause = this.trailingSilenceSamples >= this.silenceSamples && this.burstSamples === 0
    const reachedMax = this.activeCount >= this.maxPhraseSamples
    if (reachedPause || reachedMax) {
      const phrase = !reachedPause && this.carryOver ? this.cutAtQuietMoment() : this.finalize(reachedPause)
      if (phrase !== undefined) emitted.push(phrase)
    }
    return emitted
  }

  /**
   * Flush any remaining spoken audio when recording stops.
   * @returns trailing spoken phrase if it contains enough active speech, else undefined.
   */
  flush(): Float32Array | undefined {
    if (this.inSpeech && this.partialCount > 0) {
      const rest = this.takePartial()
      this.activeFrames.push(rest)
      this.activeCount += rest.length
    }
    this.moreFollows = false
    if (!this.inSpeech) {
      this.reset()
      return undefined
    }
    return this.finalize(false)
  }

  /** Discard all buffered audio and return to idle silence tracking. */
  reset(): void {
    this.clearPhrase()
    this.partial = []
    this.partialCount = 0
    this.moreFollows = false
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
    this.burstSamples = 0
    this.sinceVoice = 0
    this.voicedCount = 0
    this.recentLevels = []
    this.recentCount = 0
  }

  /**
   * Learn a noise that began while the segmenter was already listening, such as a fan: when even the quietest moment of
   * the last seconds counts as speech, and the level hardly moves, that level is the room.
   */
  private trackSteadyNoise(rms: number, samples: number): void {
    if (!this.adaptive) return
    const span = Math.round((STEADY_NOISE_MS * this.sampleRate) / 1000)
    this.recentLevels.push({ rms, samples })
    this.recentCount += samples
    while (this.recentLevels.length > 1 && this.recentCount - (this.recentLevels[0]?.samples ?? 0) >= span) {
      this.recentCount -= this.recentLevels.shift()?.samples ?? 0
    }
    if (rms < this.noiseFloor) this.adaptNoiseFloor(rms, samples)
    if (this.recentCount < span) return
    const levels = this.recentLevels.map(level => level.rms).sort((left, right) => left - right)
    const at = (share: number): number => levels[Math.floor((levels.length - 1) * share)] ?? 0
    if (at(0.1) >= this.continueThreshold() && at(0.8) <= at(0.1) * STEADY_NOISE_RANGE) this.noiseFloor = this.clampNoiseFloor(at(0.5))
  }

  /** End a phrase that got too long between two words, and begin the next one with what follows. */
  private cutAtQuietMoment(): Float32Array | undefined {
    if (this.earlyOffered) {
      // The early copy reaches further than this piece.
      this.earlyOffered = false
      this.onEarlyPauseCancelled?.()
    }
    const search = Math.round((CUT_SEARCH_MS * this.sampleRate) / 1000)
    let cut = this.activeFrames.length
    let quietest = Number.POSITIVE_INFINITY
    let after = 0
    for (let index = this.activeFrames.length - 1; index > 0 && after < search; index -= 1) {
      const frame = this.activeFrames[index]
      if (frame === undefined) break
      const level = this.levelOf(frame)
      if (level < quietest) {
        quietest = level
        cut = index
      }
      after += frame.length
    }
    const rest = this.activeFrames.slice(cut)
    this.activeFrames = this.activeFrames.slice(0, cut)
    this.trailingSilenceSamples = 0
    const phrase = this.finalize(false)
    this.inSpeech = true
    // The person was already reported as talking.
    this.onsetNotified = true
    this.activeFrames = rest
    this.activeCount = rest.reduce((total, frame) => total + frame.length, 0)
    const threshold = this.continueThreshold()
    this.speechSamples = rest.reduce((total, frame) => total + (this.levelOf(frame) >= threshold ? frame.length : 0), 0)
    // The person is in the middle of a sentence, so what is carried over needs no proof of its own.
    this.voicedCount = this.minVoicedSamples
    this.moreFollows = phrase !== undefined
    return phrase
  }

  private offerEarly(): void {
    if (this.earlyOffered || this.earlyPauseSamples === undefined || this.onEarlyPause === undefined) return
    if (this.trailingSilenceSamples < this.earlyPauseSamples || this.trailingSilenceSamples >= this.silenceSamples) return
    if (!this.isPhrase()) return
    this.earlyOffered = true
    const merged = concatFrames(this.activeFrames)
    const keepSilence = Math.min(this.trailingSilenceSamples, Math.round(0.15 * this.sampleRate))
    const end = Math.max(1, merged.length - Math.max(0, this.trailingSilenceSamples - keepSilence))
    this.onEarlyPause(end < merged.length ? merged.subarray(0, end).slice() : merged)
  }

  private hasOnset(): boolean {
    return this.speechSamples >= this.onsetSamples && this.voicedCount >= Math.min(this.onsetSamples, this.minVoicedSamples)
  }

  /** Whether the phrase holds enough sound, and enough of it is a voice. */
  private isPhrase(): boolean {
    return this.speechSamples >= this.minSpeechSamples && this.voicedCount >= this.minVoicedSamples
  }

  private notifyOnset(): void {
    this.onsetNotified = true
    this.onSpeechStart?.()
  }

  private levelOf(frame: Float32Array): number {
    return this.levels.get(frame) ?? frameRms(frame)
  }

  private activePreRollSamples(trigger: number): number {
    let samples = 0
    for (const frame of this.preRoll) {
      if (this.levelOf(frame) >= trigger) samples += frame.length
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
    const enoughSpeech = this.isPhrase()
    const merged = enoughSpeech ? concatFrames(this.activeFrames) : undefined
    const keepSilence = Math.min(this.trailingSilenceSamples, Math.round(0.15 * this.sampleRate))
    const trimSamples = trimTrailingSilence ? Math.max(0, this.trailingSilenceSamples - keepSilence) : 0
    if (enoughSpeech && !this.onsetNotified) this.notifyOnset()
    const reported = this.onsetNotified
    this.clearPhrase()
    if (merged === undefined) {
      if (reported) this.onPhraseDropped?.()
      return undefined
    }
    const end = Math.max(1, merged.length - trimSamples)
    return end < merged.length ? merged.subarray(0, end).slice() : merged
  }
}
