/**
 * Hindi and Nepali recognition with two small models made for one language each (AI4Bharat IndicConformer). On real
 * speakers about 6 and 9 letters in a hundred are wrong, where Whisper small gets 34 and 53, in less than half the time.
 *
 * The two languages share a script and many words, so no detector is asked beforehand: both models listen, and the
 * wrong one writes words its language does not have. A table of letter triples notices that.
 * @module
 */
import { DEVANAGARI_TABLE, DEVANAGARI_WEIGHT_UNIT } from './devanagari-table.ts'
import type { WhisperRecognitionResult, WhisperRecognizerEngine, WhisperStream } from './inference.ts'

/** The languages with a model of their own. */
export type IndicLanguage = 'hi' | 'ne'

/**
 * Evidence, summed over all letter triples, from which the text alone decides. Below it, as often in one to three
 * words, the language spoken just before counts; on cut-up recordings of real speakers 97 to 99 in a hundred were right.
 */
const SURE = 12

/**
 * Evidence per letter triple from which one model's text settles the language without asking the other model. Each
 * lies beyond everything that model wrote for the other language (0.46 and -1.08) on recordings of 43 people.
 */
const CLEAR: Readonly<Record<IndicLanguage, number>> = { hi: -1.25, ne: 0.75 }

let table: ReadonlyMap<string, number> | undefined

function weights(): ReadonlyMap<string, number> {
  if (table !== undefined) return table
  const bytes = Buffer.from(DEVANAGARI_TABLE, 'base64')
  const letter = (code: number): string => code === 0 ? ' ' : String.fromCharCode(0x900 + code)
  const read = new Map<string, number>()
  for (let i = 0; i < bytes.length; i += 4) {
    read.set([...bytes.subarray(i, i + 3)].map(letter).join(''), (bytes.readUInt8(i + 3) - 128) * DEVANAGARI_WEIGHT_UNIT)
  }
  table = read
  return read
}

/** What a text says about its language: above zero Nepali, below zero Hindi, zero when nothing speaks for either. */
function leaning(text: string): number {
  const clean = ` ${text.normalize('NFC').replace(/[^\u0900-\u0963\u0966-\u097f]+/gu, ' ').trim()} `
  const known = weights()
  let sum = 0
  for (let i = 0; i + 3 <= clean.length; i++) sum += known.get(clean.slice(i, i + 3)) ?? 0
  return sum
}

/**
 * Which language was spoken, from what each model heard in the same audio.
 * @param hindi - text of the Hindi model.
 * @param nepali - text of the Nepali model.
 * @param previous - the language spoken just before, which decides when a few words could be either.
 * @returns the language whose model heard its own language.
 */
export function pickIndicLanguage(hindi: string, nepali: string, previous?: IndicLanguage): IndicLanguage {
  const score = leaning(hindi) + leaning(nepali)
  if (previous !== undefined && Math.abs(score) < SURE) return previous
  return score > 0 ? 'ne' : 'hi'
}

/**
 * Whether one model's text is so clearly its own language that the other model need not listen.
 * @param language - the model's language.
 * @param text - what it heard.
 * @returns true when that language was spoken.
 */
export function isClearlyIndic(language: IndicLanguage, text: string): boolean {
  const evidence = leaning(text)
  const perTriple = evidence / Math.max(1, text.normalize('NFC').trim().length)
  return language === 'ne' ? evidence > SURE && perTriple > CLEAR.ne : evidence < -SURE && perTriple < CLEAR.hi
}

/** A recognizer whose streams are plain audio, handed to both models. */
class IndicStream implements WhisperStream {
  audio: { samples: Float32Array; sampleRate: number } | undefined
  result: WhisperRecognitionResult = { text: '' }

  acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void {
    this.audio = audio
  }

  /** These models take no vocabulary and no token limit; the vocabulary is spelled right in the finished transcript. */
  setOption(): void {}
}

/** The model of each language, as native recognizers. */
export type IndicEngines = Readonly<Record<IndicLanguage, Pick<WhisperRecognizerEngine, 'createStream' | 'decode' | 'getResult'>>>

/**
 * Present both models as one recognizer, so that voice activity detection and segmenting stay shared with Whisper.
 * @param engines - the loaded models.
 * @returns a recognizer that answers with the better text and its language; `setConfig` takes the requested language.
 */
export function createIndicRecognizer(engines: IndicEngines): WhisperRecognizerEngine {
  let wanted: IndicLanguage | undefined
  let previous: IndicLanguage | undefined
  const hear = (language: IndicLanguage, audio: { samples: Float32Array; sampleRate: number }): string => {
    const stream = engines[language].createStream()
    stream.acceptWaveform(audio)
    engines[language].decode(stream)
    return engines[language].getResult(stream).text.trim()
  }
  return {
    createStream: () => new IndicStream(),
    setConfig(config) {
      const language = (config as { modelConfig?: { whisper?: { language?: string } } }).modelConfig?.whisper?.language
      wanted = language === 'hi' || language === 'ne' ? language : undefined
    },
    decode(stream) {
      const own = stream as IndicStream
      if (own.audio === undefined) return
      if (wanted !== undefined) {
        own.result = { text: hear(wanted, own.audio), lang: wanted }
        return
      }
      // Most often the language of the sentence before; its model alone then takes half the time.
      const likely = previous ?? 'ne'
      const text = hear(likely, own.audio)
      if (isClearlyIndic(likely, text)) {
        previous = likely
        own.result = { text, lang: likely }
        return
      }
      const other = hear(likely === 'hi' ? 'ne' : 'hi', own.audio)
      const heard = likely === 'hi' ? { hi: text, ne: other } : { hi: other, ne: text }
      const language = pickIndicLanguage(heard.hi, heard.ne, previous)
      if (heard[language].length > 0) previous = language
      own.result = { text: heard[language], lang: language }
    },
    getResult: stream => (stream as IndicStream).result,
  }
}
