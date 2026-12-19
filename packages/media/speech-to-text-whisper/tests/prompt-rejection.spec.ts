/** Vocabulary prompt refusal and language candidates in the Whisper transcriber. */
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { buildTranscriber, type NativeWhisperConfig, type VadEngine, type WhisperRecognizerEngine, type WhisperStream } from '../src/inference.ts'
import { readTranscript } from '../src/recognizer.ts'

function makeWav(durationSeconds: number): Uint8Array {
  const sampleCount = Math.round(durationSeconds * 16000)
  const dataBytes = sampleCount * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  return new Uint8Array(buffer)
}

/** A transcriber over fake engines whose stream refuses `initial_prompt` when `refusePrompt` is set. */
function transcriber(refusePrompt: boolean, withOptions = true, languageCandidates: string[] = []) {
  const segments: Array<{ start: number; samples: Float32Array }> = []
  const vad: VadEngine = {
    acceptWaveform() {},
    isEmpty: () => segments.length === 0,
    front: () => segments[0]!,
    pop: () => { segments.shift() },
    reset: () => { segments.length = 0 },
    flush: () => { segments.push({ start: 0, samples: new Float32Array(16000) }) },
  }
  const nativeConfig: NativeWhisperConfig = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: { encoder: '/e', decoder: '/d', language: '', task: 'transcribe', tailPaddings: -1 },
      tokens: '/t',
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
  }
  const prompts: string[] = []
  const options: Array<[string, string]> = []
  const recognizer: WhisperRecognizerEngine = {
    setConfig() {},
    createStream() {
      const stream: WhisperStream = {
        setOption(key, value) {
          options.push([key, value])
          if (key !== 'initial_prompt') return
          if (refusePrompt) throw new Error('unknown option initial_prompt')
          prompts.push(value)
        },
        acceptWaveform() {},
      }
      return withOptions ? stream : { acceptWaveform() {} }
    },
    decode() {},
    getResult: () => ({ text: 'open Hack Dev Code', lang: '<|en|>' }),
  }
  const config = Object.assign(Config({ dataRoot: '/tmp/whisper-prompt-rejection', maxAudioBytes: 1024 * 1024 }), {
    encoder: '/e',
    decoder: '/d',
    tokens: '/t',
    vad: '/v',
    languageCandidates,
  })
  return { transcribe: buildTranscriber(config, nativeConfig, recognizer, vad), prompts, options }
}

describe('vocabulary prompt refusal', () => {
  it('marks a transcript whose prompt the engine refused and still returns its text', () => {
    const { transcribe } = transcriber(true)
    const transcript = transcribe(makeWav(1), 'en', 'Hack Dev Code')
    expect(transcript.text).toBe('open Hack Dev Code')
    expect(transcript.promptRejected).toBe(true)
  })

  it('marks a transcript when the engine has no stream options to take the prompt', () => {
    const transcript = transcriber(false, false).transcribe(makeWav(1), 'en', 'Hack Dev Code')
    expect(transcript.text).toBe('open Hack Dev Code')
    expect(transcript.promptRejected).toBe(true)
  })

  it('leaves the mark off when the prompt is accepted or absent', () => {
    const { transcribe, prompts } = transcriber(false)
    expect(transcribe(makeWav(1), 'en', 'Hack Dev Code').promptRejected).toBeUndefined()
    expect(prompts).toEqual(['Hack Dev Code'])
    expect(transcriber(true).transcribe(makeWav(1), 'en').promptRejected).toBeUndefined()
  })

  it('carries the mark across the worker response', async () => {
    const body = JSON.stringify({ text: 'hi', audioSeconds: 1, inferenceSeconds: 0.1, promptRejected: true })
    const transcript = await readTranscript(new Response(body, { status: 200 }), 4096)
    expect(transcript).toEqual({ text: 'hi', audioSeconds: 1, inferenceSeconds: 0.1, promptRejected: true })
  })

  it('narrows automatic language detection to the configured candidates only', () => {
    const { transcribe, options } = transcriber(false, true, ['en', 'hi', 'ne', 'hi', 'xx', 'auto'])
    transcribe(makeWav(1), 'auto')
    transcribe(makeWav(1), 'ne')
    const candidates = options.filter(([key]) => key === 'language_candidates')
    expect(candidates).toEqual([['language_candidates', 'en,hi,ne']])
    const none = transcriber(false, true, [])
    none.transcribe(makeWav(1), 'auto')
    expect(none.options.some(([key]) => key === 'language_candidates')).toBe(false)
  })
})
