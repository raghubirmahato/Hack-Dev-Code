/** Files are recognized with the speech model that dictation uses, as long as it runs on this computer. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { encodePcm16Wav, parsePcm16Wav, serviceRecognizer, transcribeAudioFile, type LocalSpeechService } from '../src/index.ts'

const signal = new AbortController().signal
const provider = (id: string, over: { location?: string; phase?: string; languages?: string[] } = {}) => ({
  id, name: `Model ${id}`, location: over.location ?? 'host-local', languages: over.languages ?? ['auto', 'en', 'ne'],
  preparation: { phase: over.phase ?? 'standby' },
})

function service(providers: ReturnType<typeof provider>[], selected = 'a') {
  const asked: { audio: Uint8Array; providerId: string; language: string }[] = []
  const mounted: LocalSpeechService = {
    snapshot: () => ({ providers, selection: { providerId: selected } }),
    resolve: (request) => {
      asked.push(request)
      return request
    },
    transcribe: () => Promise.resolve({ text: 'heard' }),
  }
  return { mounted, asked }
}

describe('serviceRecognizer', () => {
  it('sends one recording to the selected model as a WAV file', async () => {
    const { mounted, asked } = service([provider('a'), provider('b')], 'b')
    const recognizer = serviceRecognizer(mounted, '', signal)
    expect(recognizer?.name).toBe('Model b')
    expect(await recognizer?.recognize(new Float32Array([0, 0.5, -0.5]), 16_000)).toBe('heard')
    expect(asked[0]).toMatchObject({ providerId: 'b', language: 'auto' })
    expect(parsePcm16Wav(asked[0]?.audio ?? new Uint8Array()).samples).toHaveLength(3)
  })

  it('passes a language on, and passes over a model that does not know it', async () => {
    const { mounted, asked } = service([provider('a', { languages: ['auto', 'en'] }), provider('b')])
    await serviceRecognizer(mounted, 'ne', signal)?.recognize(new Float32Array(1), 16_000)
    expect(asked[0]).toMatchObject({ providerId: 'b', language: 'ne' })
    expect(serviceRecognizer(mounted, 'xx', signal)).toBeUndefined()
  })

  it('never sends a file to a cloud model, and starts no download', () => {
    expect(serviceRecognizer(service([provider('a', { location: 'cloud', phase: 'ready' })]).mounted, '', signal)).toBeUndefined()
    for (const phase of ['unprepared', 'downloading', 'failed']) {
      expect(serviceRecognizer(service([provider('a', { phase })]).mounted, '', signal)).toBeUndefined()
    }
    expect(serviceRecognizer(undefined, '', signal)).toBeUndefined()
  })
})

it('downloads only the speech detector for a recognizer that brings its own model', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-vad-'))
  try {
    const fetched: string[] = []
    const fetchFn = ((url: string) => {
      fetched.push(url)
      return Promise.resolve(new Response('no', { status: 404 }))
    }) as unknown as typeof fetch
    await writeFile(join(folder, 'a.wav'), encodePcm16Wav(new Float32Array(16_000)))
    const own = { recognize: () => 'heard' }
    // Stands in for FFmpeg, which writes the decoded sound into its last argument.
    const run = async (_file: string, args: readonly string[]) => {
      await writeFile(args.at(-1) ?? '', encodePcm16Wav(new Float32Array(16_000)))
      return { stdout: '', stderr: '' }
    }
    await expect(transcribeAudioFile(join(folder, 'a.wav'), 'a.wav', { modelDir: folder, recognizer: own, fetchFn, run }))
      .rejects.toThrow('silero_vad')
    expect(fetched).toEqual([expect.stringContaining('silero_vad.onnx')])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
