/** The fast English route: Whisper tiny's text is kept for plausible English, everything else goes to the main model. */
import { describe, expect, it } from 'vitest'
import type { Transcript } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import { plausibleFastTranscript, routeTranscriber, type Transcribe } from '../src/inference.ts'

function scripted(result: Omit<Transcript, 'inferenceSeconds'>, seconds: number, calls: string[], name: string): Transcribe {
  return (_audio, language) => {
    calls.push(`${name}:${language}`)
    return { ...result, inferenceSeconds: seconds }
  }
}

const audio = new Uint8Array(46)

describe('fast English route', () => {
  it('keeps the fast transcript for plausible English and never runs the main model', () => {
    const calls: string[] = []
    const route = routeTranscriber(
      scripted({ text: 'Open Notepad and type hello', language: 'en', audioSeconds: 2 }, 0.15, calls, 'tiny'),
      scripted({ text: 'unused', language: 'en', audioSeconds: 2 }, 1.2, calls, 'small'),
    )
    expect(route(audio, 'auto')).toEqual({ text: 'Open Notepad and type hello', language: 'en', audioSeconds: 2, inferenceSeconds: 0.15 })
    expect(calls).toEqual(['tiny:auto'])
  })

  it('sends other languages to the main model with automatic detection, and adds both decode times', () => {
    const calls: string[] = []
    const route = routeTranscriber(
      scripted({ text: 'Beta ha kohlro', language: 'hi', audioSeconds: 4 }, 0.2, calls, 'tiny'),
      scripted({ text: '\u092c\u0947\u091f\u093e', language: 'ne', audioSeconds: 4 }, 3, calls, 'small'),
    )
    expect(route(audio, 'auto')).toEqual({ text: '\u092c\u0947\u091f\u093e', language: 'ne', audioSeconds: 4, inferenceSeconds: 3.2 })
    expect(calls).toEqual(['tiny:auto', 'small:auto'])
  })

  it('sends a short automatic-language clip to the main model even when the small model says English', () => {
    const calls: string[] = []
    const route = routeTranscriber(
      scripted({ text: 'Nam a stay', language: 'en', audioSeconds: 0.9 }, 0.1, calls, 'tiny'),
      scripted({ text: '\u0928\u092e\u0938\u094d\u0924\u0947', language: 'ne', audioSeconds: 0.9 }, 0.8, calls, 'small'),
    )
    expect(route(audio, 'auto').text).toBe('\u0928\u092e\u0938\u094d\u0924\u0947')
    expect(calls).toEqual(['tiny:auto', 'small:auto'])
  })

  it('goes straight to the main model for an explicit non-English language', () => {
    const calls: string[] = []
    const route = routeTranscriber(
      scripted({ text: 'x', language: 'en', audioSeconds: 2 }, 0.1, calls, 'tiny'),
      scripted({ text: 'y', language: 'hi', audioSeconds: 2 }, 1, calls, 'small'),
    )
    route(audio, 'hi')
    expect(calls).toEqual(['small:hi'])
  })

  it('re-decodes English the fast model probably missed: empty, looping, or an implausible speaking rate', () => {
    for (const text of ['', 'the the the the the the the the the the the the the the the the the the', 'Hi']) {
      const calls: string[] = []
      const route = routeTranscriber(
        scripted({ text, language: 'en', audioSeconds: 6 }, 0.15, calls, 'tiny'),
        scripted({ text: 'The full sentence the main model heard clearly here', language: 'en', audioSeconds: 6 }, 1.3, calls, 'small'),
      )
      expect(route(audio, 'en').text).toBe('The full sentence the main model heard clearly here')
      expect(calls).toEqual(['tiny:en', 'small:en'])
    }
  })

  it('judges plausibility by speaking rate only for audio long enough to measure it', () => {
    // A short clip is too little for the small model's language label: kept only when English was asked for.
    expect(plausibleFastTranscript({ text: 'Yes', audioSeconds: 0.8, inferenceSeconds: 0.1 })).toBe(false)
    expect(plausibleFastTranscript({ text: 'Yes', audioSeconds: 0.8, inferenceSeconds: 0.1 }, true)).toBe(true)
    expect(plausibleFastTranscript({ text: 'Yes', audioSeconds: 5, inferenceSeconds: 0.1 })).toBe(false)
    expect(plausibleFastTranscript({ text: 'Open YouTube and play a song', audioSeconds: 2.5, inferenceSeconds: 0.1 })).toBe(true)
    expect(plausibleFastTranscript({ text: '   ', audioSeconds: 1, inferenceSeconds: 0.1 })).toBe(false)
  })
})

describe('fast English route files', () => {
  it('stays ready without the tiny files, and turns the route on once they are present and match their pins', async () => {
    const { createHash } = await import('node:crypto')
    const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const path = await import('node:path')
    const join = (...parts: string[]): string => path.join(...parts)
    const { inspectRuntime } = await import('../src/runtime.ts')
    const { Config } = await import('../src/config.ts')
    const root = await mkdtemp(join(tmpdir(), 'whisper-router-'))
    try {
      const pin = (name: string, body: string) => ({
        name, url: `https://example.invalid/${name}`, bytes: Buffer.byteLength(body),
        sha256: createHash('sha256').update(body).digest('hex'),
      })
      const main = { license: 'MIT', encoder: pin('e.onnx', 'enc'), decoder: pin('d.onnx', 'dec'), tokens: pin('t.txt', 'tok') }
      const router = { license: 'MIT', encoder: pin('te.onnx', 'tiny-enc'), decoder: pin('td.onnx', 'tiny-dec'), tokens: pin('tt.txt', 'tok') }
      const lock = { models: { turbo: main, 'large-v3': main, medium: main, small: main }, router, vad: pin('vad.onnx', 'vad') }
      await mkdir(join(root, 'models', 'whisper-small'), { recursive: true })
      await mkdir(join(root, 'models', 'silero-v5'), { recursive: true })
      await writeFile(join(root, 'models', 'whisper-small', 'e.onnx'), 'enc')
      await writeFile(join(root, 'models', 'whisper-small', 'd.onnx'), 'dec')
      await writeFile(join(root, 'models', 'whisper-small', 't.txt'), 'tok')
      await writeFile(join(root, 'models', 'silero-v5', 'vad.onnx'), 'vad')
      const config = Config({ dataRoot: root })
      const signal = new AbortController().signal
      const before = await inspectRuntime(config, signal, lock)
      expect(before?.encoder).toBe(join(root, 'models', 'whisper-small', 'e.onnx'))
      expect(before?.routerEncoder).toBeUndefined()
      await mkdir(join(root, 'models', 'whisper-tiny'), { recursive: true })
      await writeFile(join(root, 'models', 'whisper-tiny', 'te.onnx'), 'tiny-enc')
      await writeFile(join(root, 'models', 'whisper-tiny', 'td.onnx'), 'tiny-dec')
      await writeFile(join(root, 'models', 'whisper-tiny', 'tt.txt'), 'tok')
      const after = await inspectRuntime(config, signal, lock)
      expect(after?.routerEncoder).toBe(join(root, 'models', 'whisper-tiny', 'te.onnx'))
      // A tampered tiny file turns the route off again instead of failing recognition.
      await writeFile(join(root, 'models', 'whisper-tiny', 'td.onnx'), 'changed!')
      expect((await inspectRuntime(config, signal, lock))?.routerDecoder).toBeUndefined()
      expect((await inspectRuntime(Config({ dataRoot: root, fastEnglish: false }), signal, lock))?.routerEncoder).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('size estimate', () => {
  it('counts Whisper tiny only when the fast English route is on', async () => {
    const { estimateVariantBytes } = await import('../src/runtime.ts')
    const off = estimateVariantBytes('small', false)
    const on = estimateVariantBytes('small', true)
    expect(on.diskBytes - off.diskBytes).toBeGreaterThan(100_000_000)
    expect(estimateVariantBytes('small')).toEqual(off)
  })
})
