/**
 * Offline Cordis composition test for `@hackdevcode/dsh-read-aloud-bundle`:
 * verifies `cordis.patch.yml` composes `TextToSpeech` (`defaultProvider: kokoro-local`),
 * `KokoroTts`, and `ReadAloudController` with ZERO DeepSeek account or cloud API key.
 */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import yaml from 'js-yaml'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import ReadAloudController from '@hackdevcode/dsh-read-aloud'
import TextToSpeech from '@hackdevcode/dsh-text-to-speech'
import * as KokoroTts from '@hackdevcode/dsh-text-to-speech-kokoro'
import { KOKORO_EN_VOICES, KOKORO_SAMPLE_RATE } from '@hackdevcode/dsh-text-to-speech-kokoro'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

interface PatchEntry {
  id: string
  name: string
  config?: Record<string, unknown>
}

describe('read-aloud-bundle offline Cordis composition', () => {
  it('composes TextToSpeech + KokoroTts + ReadAloudController offline with zero cloud accounts', async () => {
    const rawPatch = await readFile(resolve(import.meta.dirname, '../cordis.patch.yml'), 'utf8')
    const sanitized = rawPatch.replace(/!!js\s+[^\r\n]+/gu, '"/tmp/kokoro-home"')
    const docs = yaml.load(sanitized) as { insert: PatchEntry[] }[]
    const entries = docs[0]?.insert ?? []

    const ttsEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-text-to-speech')
    const kokoroEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-text-to-speech-kokoro')
    const readAloudEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-read-aloud')
    expect(ttsEntry?.config?.defaultProvider).toBe('kokoro-local')
    expect(kokoroEntry).toBeDefined()
    expect(readAloudEntry).toBeDefined()
    expect(entries.some(entry => entry.name.includes('deepseek'))).toBe(false)

    // Compose the actual Host services declared by cordis.patch.yml with zero account/API-key services.
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    ctx.provide('sessions' as never, { get: () => undefined, flush: () => Promise.resolve(false) } as never)
    ctx.provide('sessionPersistence' as never, { stat: () => Promise.resolve(undefined) } as never)

    const defaultProvider = typeof ttsEntry?.config?.defaultProvider === 'string' ? ttsEntry.config.defaultProvider : ''
    await ctx.plugin(TextToSpeech, { defaultProvider })
    const kokoroFiber = ctx.plugin({
      name: 'kokoro-bundle-offline-test',
      inject: KokoroTts.inject,
      apply: (inner) => {
        KokoroTts.apply(inner, KokoroTts.Config({}), {
          synthesizer: {
            generate: ({ sid }) => {
              const samples = new Float32Array(KOKORO_SAMPLE_RATE / 4)
              samples.fill(0.1 * (sid + 1))
              return { samples, sampleRate: KOKORO_SAMPLE_RATE }
            },
          },
        })
      },
    })
    await kokoroFiber.await()
    await ctx.plugin(ReadAloudController)

    // ReadAloudController.follow() immediately reports ready (never sign-in-required) with Kokoro's 24 kHz voices.
    const followCtrl = new AbortController()
    let initialStatus: unknown
    for await (const status of ctx.readAloud.follow(followCtrl.signal)) {
      initialStatus = status
      followCtrl.abort()
      break
    }
    expect(initialStatus).toEqual({
      state: 'ready',
      synthesis: {
        voices: KOKORO_EN_VOICES,
        voice: KOKORO_EN_VOICES[0],
        sampleRate: KOKORO_SAMPLE_RATE,
      },
    })

    // ReadAloudController.sample() streams base64-encoded 24 kHz PCM frames end-to-end.
    const frames: string[] = []
    for await (const frame of ctx.readAloud.sample({ voice: 'af_bella', language: 'en' }, new AbortController().signal)) {
      frames.push(frame.pcm)
    }
    expect(frames.length).toBeGreaterThanOrEqual(1)
    const totalBytes = frames.reduce((sum, b64) => sum + Buffer.from(b64, 'base64').byteLength, 0)
    expect(totalBytes).toBe((KOKORO_SAMPLE_RATE / 4) * 2)
  })
})
