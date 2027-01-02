/** Which model hears what: tinyasr for English and Hindi, the Nepali model for Nepali, Whisper for everything else. */
import { isClearlyIndic, type IndicLanguage } from './indic.ts'
import type { Transcribe } from './inference.ts'
import { validateInput } from './input.ts'
import type { TinyEngine, TinyLanguage } from './tiny-engine.ts'
import { isDegenerateTranscript } from './transcript-quality.ts'

/** Below this, English is only a guess; on recordings of real speakers it was lower for a second of Hindi or Nepali. */
const DOUBTFUL_ENGLISH = 0.2
/** Nepali was taken for Hindi only below this; the Nepali model then listens too. */
const SURE_HINDI = 0.7
/** Hindi this unsure gives way to Nepali when that was spoken just before. */
const DOUBTFUL_HINDI = 0.2
/** Below this, a few words belong to the language spoken just before if its model understands them. */
const DOUBTFUL_CHANGE = 0.5
const FEW_WORDS_SAMPLES = 2.5 * 16_000
/** A word the model stays silent about is offered again more quietly and with silence around it, which recovers it. */
const RETRY_PEAK = 0.08
const RETRY_LEAD = 4_800
const RETRY_TAIL = 12_800
/** Only short recordings are tried again. */
const RETRY_MAX_SAMPLES = 5 * 16_000

/** The same recording, quiet and surrounded by silence. */
function softened(samples: Float32Array): Float32Array {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  const gain = peak === 0 ? 1 : RETRY_PEAK / peak
  const soft = new Float32Array(RETRY_LEAD + samples.length + RETRY_TAIL)
  for (const [index, sample] of samples.entries()) soft[RETRY_LEAD + index] = sample * gain
  return soft
}

function hear(engine: TinyEngine, samples: Float32Array, language: TinyLanguage): string {
  const text = engine.transcribe(samples, language)
  const kept = text.length === 0 && samples.length <= RETRY_MAX_SAMPLES ? engine.transcribe(softened(samples), language) : text
  return isDegenerateTranscript(kept) ? '' : kept
}

/**
 * Route recordings in English, Hindi and Nepali. On real speakers tinyasr gets 7 English words in a hundred wrong where
 * the Whisper route got 18, and 5 instead of 37 in a noisy room; in Hindi 11 instead of 14.
 * @param engine - tinyasr with its language identification.
 * @param nepali - transcriber of the Nepali model, or undefined while its files are not on this computer.
 * @param whisper - transcriber for other languages and for what tinyasr cannot make out.
 * @param maxAudioBytes - largest accepted recording.
 * @returns transcriber with the same contract as `whisper`.
 */
export function routeTiny(engine: TinyEngine, nepali: Transcribe | undefined, whisper: Transcribe, maxAudioBytes: number): Transcribe {
  let recent: IndicLanguage | 'en' | undefined
  return (audio, language, initialPrompt) => {
    if (language !== 'auto' && language !== 'en' && language !== 'hi') {
      return language === 'ne' && nepali !== undefined ? nepali(audio, language) : whisper(audio, language, initialPrompt)
    }
    const audioSeconds = validateInput(audio, language, maxAudioBytes)
    const started = performance.now()
    const pcm = new DataView(audio.buffer, audio.byteOffset + 44, audio.byteLength - 44)
    const samples = Float32Array.from({ length: pcm.byteLength / 2 }, (_, index) => pcm.getInt16(index * 2, true) / 32_768)
    const answer = (text: string, heard?: string): ReturnType<Transcribe> => ({
      text, audioSeconds, inferenceSeconds: (performance.now() - started) / 1000, ...heard === undefined ? {} : { language: heard },
    })
    /** Hindi or Nepali, as identified unless the Nepali model knows better; undefined when neither understood anything. */
    const indic = (likely: IndicLanguage, probability: number): ReturnType<Transcribe> | undefined => {
      const settle = (of: IndicLanguage, text: string): ReturnType<Transcribe> => {
        // The Hindi model writes English words in Latin letters; a sentence of them alone was English.
        recent = /[\u0900-\u097f]/u.test(text) ? of : 'en'
        return answer(text, recent)
      }
      // Whisper's answer in Nepali is what makes the Host fetch the model for it.
      if (likely === 'ne' && nepali === undefined) return whisper(audio, 'ne', initialPrompt)
      if (likely === 'ne' || probability < SURE_HINDI) {
        const text = nepali?.(audio, 'ne').text ?? ''
        const follows = probability < DOUBTFUL_HINDI && recent === 'ne'
        if (text.length > 0 && (likely === 'ne' || follows || isClearlyIndic('ne', text))) return settle('ne', text)
      }
      const text = hear(engine, samples, 'hi')
      return text.length === 0 ? undefined : settle('hi', text)
    }

    if (language !== 'auto') {
      const text = hear(engine, samples, language)
      return text.length === 0 ? whisper(audio, language, initialPrompt) : answer(text, language)
    }
    const heard = engine.identify(samples)
    // Nobody spoke; Whisper would only make up a phrase.
    if (heard === undefined) return answer('')
    const english = (): ReturnType<Transcribe> | undefined => {
      const text = hear(engine, samples, 'en')
      if (text.length === 0) return undefined
      recent = 'en'
      return answer(text, 'en')
    }
    if (heard.language !== 'en') {
      // The English model writes nothing for Hindi and Nepali, so text from it is evidence.
      const few = samples.length <= FEW_WORDS_SAMPLES && heard.probability < DOUBTFUL_CHANGE && recent === 'en'
      return (few ? english() : undefined) ?? indic(heard.language, heard.probability) ?? whisper(audio, language, initialPrompt)
    }
    if (heard.probability < DOUBTFUL_ENGLISH && (recent === 'hi' || recent === 'ne')) {
      const text = recent === 'hi' ? hear(engine, samples, 'hi') : nepali?.(audio, 'ne').text ?? ''
      if (isClearlyIndic(recent, text)) return answer(text, recent)
    }
    // When even doubtful English gives no text, the identification was wrong.
    return english() ?? (heard.probability < DOUBTFUL_CHANGE ? indic(recent === 'ne' ? 'ne' : 'hi', 0) : undefined)
      ?? whisper(audio, language, initialPrompt)
  }
}
