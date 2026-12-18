/** Low-SNR Whisper repetition guard unit and transcriber integration tests. */
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { buildTranscriber, type NativeWhisperConfig, type VadEngine, type WhisperRecognizerEngine, type WhisperStream } from '../src/inference.ts'
import { isDegenerateTranscript } from '../src/transcript-quality.ts'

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

describe('isDegenerateTranscript', () => {
  it('keeps ordinary speech and short emphasis repetitions', () => {
    expect(isDegenerateTranscript('')).toBe(false)
    expect(isDegenerateTranscript('Open GitHub and search for voice recognition.')).toBe(false)
    expect(isDegenerateTranscript('No no, that is not what I meant.')).toBe(false)
    expect(isDegenerateTranscript('The build succeeded and all tests passed.')).toBe(false)
  })

  it('flags a single token repeated across a segment', () => {
    const hallucinated = Array.from({ length: 10 }, () => '\u0905\u092A\u094D\u0930\u0926\u094D\u092F\u093E').join(' ')
    expect(isDegenerateTranscript(hallucinated)).toBe(true)
    expect(isDegenerateTranscript(`${hallucinated} \u0905`)).toBe(true)
  })

  it('flags repeated multi-word phrases and unspaced script loops', () => {
    expect(isDegenerateTranscript(Array.from({ length: 9 }, () => 'thank you').join(' '))).toBe(true)
    expect(isDegenerateTranscript('\u8C22\u8C22'.repeat(12))).toBe(true)
    expect(isDegenerateTranscript('\u0939\u093E\u0902'.repeat(12))).toBe(true)
    expect(isDegenerateTranscript(`Hello ${'\u8C22\u8C22'.repeat(12)}`)).toBe(true)
  })
})

describe('Whisper transcriber repetition guard', () => {
  it('drops a hallucinated segment while keeping a normal segment', () => {
    const segments: Array<{ start: number; samples: Float32Array }> = []
    const fakeVad: VadEngine = {
      acceptWaveform() {},
      isEmpty: () => segments.length === 0,
      front: () => segments[0]!,
      pop: () => { segments.shift() },
      reset: () => { segments.length = 0 },
      flush: () => {
        segments.push({ start: 0, samples: new Float32Array(16000) })
        segments.push({ start: 16000, samples: new Float32Array(16000) })
      },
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
    const results = new WeakMap<WhisperStream, { text: string; lang: string }>()
    let decoded = 0
    const recognizer: WhisperRecognizerEngine = {
      setConfig() {},
      createStream() {
        const stream: WhisperStream = { acceptWaveform() {} }
        results.set(stream, { text: '', lang: '' })
        return stream
      },
      decode(stream) {
        decoded += 1
        results.set(stream, {
          text: decoded === 1
            ? Array.from({ length: 10 }, () => '\u0905\u092A\u094D\u0930\u0926\u094D\u092F\u093E').join(' ')
            : 'Open GitHub and search for voice recognition.',
          lang: '<|ne|>',
        })
      },
      getResult: stream => results.get(stream) ?? { text: '', lang: '' },
    }
    const config = Object.assign(Config({ dataRoot: '/tmp/whisper-transcript-quality', maxAudioBytes: 1024 * 1024 }), {
      encoder: '/e',
      decoder: '/d',
      tokens: '/t',
      vad: '/v',
    })
    const transcribe = buildTranscriber(config, nativeConfig, recognizer, fakeVad)
    const transcript = transcribe(makeWav(2), 'ne')
    expect(decoded).toBe(2)
    expect(transcript.text).toBe('Open GitHub and search for voice recognition.')
  })
})
