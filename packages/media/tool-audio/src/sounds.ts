/**
 * Names what is heard besides words: music and its instruments, birds, wind, water, engines, applause. A tiny model
 * (CED, trained on the 527 sound classes of AudioSet) listens to a few seconds at a time on this computer. It also
 * shows where a speech recognizer has read words into music, which such models like to do.
 * @module @hackdevcode/dsh-tool-audio/sounds
 */
import type { AudioSegment } from './transcribe.ts'

/** One sound over a stretch of time. */
export interface HeardSound {
  readonly start: number
  readonly end: number
  /** Name of the sound in English, as AudioSet calls it. */
  readonly name: string
  /** How sure the model was where the sound was clearest, from 0 to 1. */
  readonly sure: number
}

/** Names the sounds in a piece of audio, the surest first. */
export type SoundTagger = (samples: Float32Array, sampleRate: number) => readonly { readonly name: string; readonly prob: number }[]

/** Length of one piece; long enough for a bird call, short enough to say when it was. */
const PIECE_SECONDS = 4

/** Most pieces of one recording; a longer one is sampled at even distances. */
const MAX_PIECES = 240

/** From here a sound is named. The model spreads its certainty over 527 names, so a clear background sound gets about 0.1. */
const NAMED_FROM = 0.1

/** Most sounds named for one recording. */
const MAX_SOUNDS = 14

/** Below this, a piece holds no voice, whatever the speech recognizer made of it. */
const VOICE_FROM = 0.05

/** Classes that contain a human voice with words. */
const VOICES = /speech|speaking|conversation|narration|shout|yell|whisper|singing|choir|rapping|vocal music/iu

/** Classes that say how something was recorded instead of what it is, and speech, whose words are given already. */
const UNHELPFUL = new RegExp(`^(?:${[
  'speech$', 'male speech', 'female speech', 'child speech', 'conversation', 'narration', 'speech synthesizer',
  'inside', 'outside', 'sound effect', 'environmental noise', 'noise', 'mono', 'silence', 'musical instrument',
].join('|')})`, 'iu')

/** Put a piece into at least one second of sound, which the model needs. */
function piece(samples: Float32Array, from: number, to: number, rate: number): Float32Array {
  const cut = samples.subarray(Math.max(0, Math.floor(from * rate)), Math.min(samples.length, Math.ceil(to * rate)))
  if (cut.length >= rate) return cut
  const padded = new Float32Array(rate)
  padded.set(cut)
  return padded
}

/**
 * Listen through a recording and name its sounds.
 * @param samples - mono samples.
 * @param rate - samples per second.
 * @param tag - the model.
 * @param offset - seconds added to every time, for a slice of a longer recording.
 * @returns the clearest sounds in the order in which they begin; one that goes on is one entry.
 */
export function nameSounds(samples: Float32Array, rate: number, tag: SoundTagger, offset = 0): HeardSound[] {
  const seconds = samples.length / rate
  const step = Math.max(PIECE_SECONDS, seconds / MAX_PIECES)
  const heard: { start: number; end: number; name: string; sure: number }[] = []
  for (let at = 0; at < seconds - 0.25; at += step) {
    const end = Math.min(seconds, at + step)
    // A short rest is heard together with what comes before it; alone it is too little to judge.
    const from = Math.max(0, Math.min(at, seconds - PIECE_SECONDS))
    for (const { name, prob } of tag(piece(samples, from, from + PIECE_SECONDS, rate), rate)) {
      if (prob < NAMED_FROM || UNHELPFUL.test(name)) continue
      const before = heard.findLast(one => one.name === name)
      if (before !== undefined && at - before.end < step * 1.01) {
        before.end = end
        before.sure = Math.max(before.sure, prob)
      } else heard.push({ start: at, end, name, sure: prob })
    }
  }
  const round = (value: number): number => Math.round(value * 100) / 100
  return heard.sort((a, b) => b.sure - a.sure).slice(0, MAX_SOUNDS).sort((a, b) => a.start - b.start || b.sure - a.sure)
    .map(one => ({ start: round(one.start + offset), end: round(one.end + offset), name: one.name, sure: round(one.sure) }))
}

/**
 * Drop words that were recognized where nobody speaks or sings.
 * @param segments - recognized speech with times on the same clock as `offset`.
 * @param samples - mono samples.
 * @param rate - samples per second.
 * @param tag - the model.
 * @param offset - time of the first sample.
 * @returns the segments in which a voice is heard.
 */
export function onlyVoices(
  segments: readonly AudioSegment[], samples: Float32Array, rate: number, tag: SoundTagger, offset = 0,
): AudioSegment[] {
  return segments.filter(one => !/^[[(][^\])]*[\])]$/u.test(one.text)
    && tag(piece(samples, one.start - offset, one.end - offset, rate), rate)
      .some(({ name, prob }) => prob >= VOICE_FROM && VOICES.test(name)))
}

/**
 * Say what was heard, in one line per sound.
 * @param sounds - the named sounds.
 * @param time - formats seconds.
 * @returns lines for the model, or an empty string.
 */
export function describeSounds(sounds: readonly HeardSound[] | undefined, time: (seconds: number) => string): string {
  if (sounds === undefined || sounds.length === 0) return ''
  const lines = sounds.map(one => `[${time(one.start)} - ${time(one.end)}] ${one.name} (${String(one.sure)})`)
  return `Sounds heard besides words (how sure, 0 to 1):\n${lines.join('\n')}`
}
