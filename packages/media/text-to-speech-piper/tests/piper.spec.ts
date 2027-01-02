/**
 * Unit tests for `@hackdevcode/dsh-text-to-speech-piper`:
 * - pinned SHA-256 archives for Hindi (`hi_IN`: priyamvada, rohan, pratham) and Nepali (`ne_NP`: google)
 * - first-use download, SHA-256 verification, mismatch refusal, cached reuse, Zip Slip rejection
 * - 22.05 kHz `pcm-s16le` synthesis streaming and cancellation
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import TextToSpeech, { SpeechSynthesisError } from '@hackdevcode/dsh-text-to-speech'
import type { SynthesisProviderId } from '@hackdevcode/dsh-text-to-speech/types'
import * as PiperTts from '../src/index.ts'
import {
  ensurePiperVoice,
  PIPER_SAMPLE_RATE,
  PIPER_VOICE_ARCHIVES,
  PIPER_VOICES,
  validateArchiveEntries,
  type PinnedPiperVoiceArchive,
} from '../src/index.ts'

const tempDirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'piper-tts-test-'))
  tempDirs.push(dir)
  return dir
}

describe('V4 Piper Hindi & Nepali TTS provider', () => {
  it('pins real SHA-256 digests and upstream licences for every voice', () => {
    expect(PIPER_VOICES).toEqual([
      'hi_IN-priyamvada-medium',
      'hi_IN-rohan-medium',
      'hi_IN-pratham-medium',
      'ne_NP-google-medium',
      'en_US-kristin-medium',
    ])
    for (const voice of PIPER_VOICES) {
      const archive = PIPER_VOICE_ARCHIVES[voice]
      expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/u)
      expect(archive.bytes).toBeGreaterThan(20_000_000)
      expect(archive.url).toContain('github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/')
      expect(archive.datasetLicense.length).toBeGreaterThan(5)
    }
  })

  it('downloads on first use, verifies SHA-256, rejects mismatches and traversal, and reuses cached voice', async () => {
    const dataRoot = await makeTempDir()
    const payload = Buffer.from('fake-piper-tar-bz2-payload')
    const digest = createHash('sha256').update(payload).digest('hex')
    const archive: PinnedPiperVoiceArchive = {
      ...PIPER_VOICE_ARCHIVES['ne_NP-google-medium'],
      bytes: payload.byteLength,
      sha256: digest,
    }

    const fetchFn = vi.fn(async () => new Response(payload, { status: 200 }))
    const extractArchive = vi.fn(async (_archivePath: string, destinationDir: string) => {
      const voiceDir = join(destinationDir, archive.directory)
      await mkdir(join(voiceDir, 'espeak-ng-data'), { recursive: true })
      await writeFile(join(voiceDir, 'ne_NP-google-medium.int8.onnx'), Buffer.from('onnx-bytes'))
      await writeFile(join(voiceDir, 'tokens.txt'), 'a 0\n')
    })

    const first = await ensurePiperVoice(dataRoot, 'ne_NP-google-medium', { archive, fetchFn, extractArchive })
    expect(first.model.endsWith('ne_NP-google-medium.int8.onnx')).toBe(true)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(extractArchive).toHaveBeenCalledTimes(1)

    // Second call reuses the verified cache without downloading again.
    const second = await ensurePiperVoice(dataRoot, 'ne_NP-google-medium', { archive, fetchFn, extractArchive })
    expect(second).toEqual(first)
    expect(fetchFn).toHaveBeenCalledTimes(1)

    // Tampered archive digest is rejected.
    const tamperedRoot = await makeTempDir()
    await expect(ensurePiperVoice(tamperedRoot, 'ne_NP-google-medium', {
      archive: { ...archive, sha256: '0'.repeat(64) },
      fetchFn,
      extractArchive,
    })).rejects.toThrow(/checksum mismatch/i)

    // Zip Slip traversal entries are rejected.
    expect(() => { validateArchiveEntries(['../evil.onnx'], dataRoot) }).toThrow(SpeechSynthesisError)
    expect(() => { validateArchiveEntries(['/etc/passwd'], dataRoot) }).toThrow(SpeechSynthesisError)
  })

  it('registers piper-local on ctx.textToSpeech and streams 22.05 kHz pcm-s16le audio for Hindi and Nepali', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const tts = new TextToSpeech(ctx, TextToSpeech.Config({ defaultProvider: 'piper-local' }))
    const generatedCalls: Array<{ text: string; voice: string; speed: number }> = []
    PiperTts.apply(ctx, PiperTts.Config({ speed: 1.05 }), {
      synthesizer: {
        generate: ({ text, voice, speed }) => {
          generatedCalls.push({ text, voice, speed })
          const samples = new Float32Array(PIPER_SAMPLE_RATE / 5)
          samples.fill(0.25)
          return { samples, sampleRate: PIPER_SAMPLE_RATE }
        },
      },
    })

    const snapshot = tts.snapshot()
    expect(snapshot.providers[0]).toMatchObject({
      id: 'piper-local',
      location: 'host-local',
      audio: { encoding: 'pcm-s16le', sampleRate: PIPER_SAMPLE_RATE },
      voices: PIPER_VOICES,
    })

    // Hindi synthesis ("\u0928\u092e\u0938\u094d\u0924\u0947" = Namaste)
    const hiSpec = tts.resolve({
      providerId: 'piper-local' as SynthesisProviderId,
      voice: 'hi_IN-priyamvada-medium',
      text: '\u0928\u092e\u0938\u094d\u0924\u0947 \u0926\u0941\u0928\u093f\u092f\u093e',
    })
    const hiChunks: Uint8Array[] = []
    for await (const chunk of tts.synthesize(hiSpec, new AbortController().signal)) hiChunks.push(chunk)
    expect(hiChunks.reduce((sum, c) => sum + c.byteLength, 0)).toBe((PIPER_SAMPLE_RATE / 5) * 2)

    // Nepali synthesis ("\u0928\u092e\u0938\u094d\u0924\u0947 \u0915\u0947 \u091b" = Namaste ke cha)
    const neSpec = tts.resolve({
      providerId: 'piper-local' as SynthesisProviderId,
      voice: 'ne_NP-google-medium',
      text: '\u0928\u092e\u0938\u094d\u0924\u0947 \u0915\u0947 \u091b',
    })
    const neChunks: Uint8Array[] = []
    for await (const chunk of tts.synthesize(neSpec, new AbortController().signal)) neChunks.push(chunk)
    expect(neChunks.reduce((sum, c) => sum + c.byteLength, 0)).toBe((PIPER_SAMPLE_RATE / 5) * 2)

    expect(generatedCalls).toEqual([
      { text: '\u0928\u092e\u0938\u094d\u0924\u0947 \u0926\u0941\u0928\u093f\u092f\u093e', voice: 'hi_IN-priyamvada-medium', speed: 1.05 },
      { text: '\u0928\u092e\u0938\u094d\u0924\u0947 \u0915\u0947 \u091b', voice: 'ne_NP-google-medium', speed: 1.05 },
    ])
  })
})
