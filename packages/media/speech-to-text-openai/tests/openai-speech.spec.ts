/**
 * Tests for `@hackdevcode/dsh-speech-to-text-openai`:
 * - multipart request shape (`file`, `model`, `language`, `prompt`, Bearer auth) over a fake HTTP server
 * - complete SpeechFailureCode mapping (401, 402, 403, 400, 413, 429 rate-limit vs quota, 408/504/timeout, 503, 500, missing key)
 * - automatic provider fallback to `whisper-local` when cloud credentials are unconfigured
 * - credential updates refreshing readiness live and HMR disposal
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { CredentialProvider, type CredentialInfo, type CredentialKey, type CredentialRecord, type CredentialRef } from '@hackdevcode/dsh-credentials'
import SpeechToText, { SpeechTranscriptionError } from '@hackdevcode/dsh-experimental-speech-to-text'
import type { SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import * as OpenAiSpeech from '../src/index.ts'
import { buildTranscriptionsEndpoint, mapHttpStatusToFailureCode, normalizeCloudLanguage } from '../src/index.ts'

const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanup.length > 0) {
    const fn = cleanup.pop()
    if (fn) await fn()
  }
})

/** Build a valid 16 kHz mono 16-bit PCM WAV buffer of `durationSeconds`. */
function makeWav(durationSeconds = 0.25): Uint8Array {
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

/** Minimal in-memory credential store backing `ctx.credentials` without touching disk. */
class MemoryCredentials extends CredentialProvider {
  private readonly refs = new Map<string, string>()

  constructor(ctx: Context, initial: Readonly<Record<string, string>> = {}) {
    super(ctx)
    for (const [k, v] of Object.entries(initial)) this.refs.set(k, v)
  }

  async resolve(ref: CredentialRef) {
    const value = this.refs.get(ref)
    return value === undefined ? undefined : { ref, value, source: 'store' as const }
  }

  async describe(ref: CredentialRef): Promise<CredentialInfo> {
    const configured = this.refs.has(ref)
    return { configured, writable: true, ...configured ? { source: 'store' as const } : {} }
  }

  async set(ref: CredentialRef, value: string): Promise<void> {
    this.refs.set(ref, value)
    this.notifyUpdated(ref)
  }

  async unset(ref: CredentialRef): Promise<void> {
    this.refs.delete(ref)
    this.notifyUpdated(ref)
  }

  async readRecord(_key: CredentialKey): Promise<CredentialRecord | undefined> {
    return undefined
  }

  async describeRecord(_key: CredentialKey) {
    return { configured: false, writable: true }
  }

  async deleteRecord(_key: CredentialKey): Promise<void> {}

  async modifyRecord(
    _key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    return await mutate(undefined)
  }

  async listRecords() { return [] }
}

interface CapturedRequest {
  readonly method: string
  readonly path: string
  readonly authorization: string
  readonly contentType: string
  readonly bodyText: string
}

async function startFakeCloudServer(
  handler: (req: CapturedRequest, res: ServerResponse) => void | Promise<void>,
): Promise<string> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      const captured: CapturedRequest = {
        method: req.method ?? '',
        path: req.url ?? '',
        authorization: req.headers.authorization ?? '',
        contentType: req.headers['content-type'] ?? '',
        bodyText: Buffer.concat(chunks).toString('utf8'),
      }
      void Promise.resolve(handler(captured, res))
    })
  })
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => { r() }) })
  const addr = server.address()
  if (addr === null || typeof addr === 'string') throw new Error('failed to bind fake cloud server')
  cleanup.push(async () => {
    await new Promise<void>((r) => { server.close(() => { r() }) })
  })
  return `http://127.0.0.1:${String(addr.port)}/v1`
}

describe('speech-to-text-openai', () => {
  it('builds /audio/transcriptions endpoints and maps OpenAI/Groq language names and HTTP failure codes', () => {
    expect(buildTranscriptionsEndpoint('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/audio/transcriptions')
    expect(buildTranscriptionsEndpoint('https://api.groq.com/openai/v1/')).toBe('https://api.groq.com/openai/v1/audio/transcriptions')
    expect(normalizeCloudLanguage('Nepali')).toBe('ne')
    expect(normalizeCloudLanguage('Hindi')).toBe('hi')
    expect(normalizeCloudLanguage('English')).toBe('en')
    expect(normalizeCloudLanguage('  NEPALI  ')).toBe('ne')
    expect(normalizeCloudLanguage('Nepali (Nepal)')).toBe('ne')
    expect(normalizeCloudLanguage('Hindi (India)')).toBe('hi')
    expect(normalizeCloudLanguage('English (United States)')).toBe('en')
    expect(normalizeCloudLanguage('English, United States')).toBe('en')
    expect(normalizeCloudLanguage('zh_CN')).toBe('zh')
    expect(normalizeCloudLanguage('pt-BR')).toBe('pt')
    expect(normalizeCloudLanguage('ne-NP')).toBe('ne')
    expect(normalizeCloudLanguage('Swahili')).toBe('sw')
    expect(normalizeCloudLanguage('Cantonese')).toBe('yue')
    expect(normalizeCloudLanguage('Haitian Creole')).toBe('ht')
    expect(normalizeCloudLanguage('Farsi')).toBe('fa')
    expect(normalizeCloudLanguage('Latin American Spanish')).toBe('es')
    expect(normalizeCloudLanguage('iw')).toBe('he')
    expect(normalizeCloudLanguage('in')).toBe('id')
    expect(normalizeCloudLanguage('nb')).toBe('no')
    expect(normalizeCloudLanguage('auto')).toBeUndefined()
    expect(normalizeCloudLanguage('')).toBeUndefined()
    expect(normalizeCloudLanguage('Klingon')).toBeUndefined()
    expect(normalizeCloudLanguage(undefined)).toBeUndefined()
    expect(mapHttpStatusToFailureCode(401)).toBe('api-key-invalid')
    expect(mapHttpStatusToFailureCode(403)).toBe('api-key-invalid')
    expect(mapHttpStatusToFailureCode(402)).toBe('quota-exceeded')
    expect(mapHttpStatusToFailureCode(429, 'rate_limit_error')).toBe('rate-limited')
    expect(mapHttpStatusToFailureCode(429, 'insufficient_quota')).toBe('quota-exceeded')
    expect(mapHttpStatusToFailureCode(400)).toBe('invalid-audio')
    expect(mapHttpStatusToFailureCode(413)).toBe('invalid-audio')
    expect(mapHttpStatusToFailureCode(408)).toBe('timeout')
    expect(mapHttpStatusToFailureCode(504)).toBe('timeout')
    expect(mapHttpStatusToFailureCode(503)).toBe('service-unavailable')
    expect(mapHttpStatusToFailureCode(500)).toBe('service-error')
  })

  it('sends valid multipart/form-data (file, model, language, prompt) with Bearer auth from ctx.credentials', async () => {
    const received: CapturedRequest[] = []
    const baseURL = await startFakeCloudServer((req, res) => {
      received.push(req)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        text: 'Namaste \u0928\u092E\u0938\u094D\u0924\u0947',
        language: 'nepali',
        duration: 1.5,
      }))
    })

    const ctx = new Context()
    cleanup.push(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(MemoryCredentials, { GROQ_API_KEY: 'test-groq-key-value' })
    await ctx.plugin(SpeechToText, { defaultProvider: 'openai-compatible-speech' })
    const fiber = ctx.plugin(OpenAiSpeech, {
      llmProvider: 'groq',
      model: 'whisper-large-v3-turbo',
      baseURL,
    })
    await fiber.await()
    await new Promise<void>((r) => { setTimeout(r, 20) })

    const view = ctx.speechToText.snapshot().providers.find(p => p.id === 'openai-compatible-speech')
    expect(view?.location).toBe('cloud')
    expect(view?.name.toLowerCase()).toContain('audio leaves')
    expect(view?.preparation.phase).toBe('ready')

    // 1) Explicit Nepali language + initialPrompt
    const spec1 = ctx.speechToText.resolve({
      audio: makeWav(0.5),
      providerId: 'openai-compatible-speech' as SpeechProviderId,
      language: 'ne',
      initialPrompt: 'Raghubir, Hack Dev Code',
    })
    const transcript1 = await ctx.speechToText.transcribe(spec1, new AbortController().signal)
    expect(transcript1.text).toBe('Namaste \u0928\u092E\u0938\u094D\u0924\u0947')
    expect(transcript1.language).toBe('ne')
    expect(transcript1.audioSeconds).toBe(1.5)

    expect(received).toHaveLength(1)
    expect(received[0]?.method).toBe('POST')
    expect(received[0]?.path).toBe('/v1/audio/transcriptions')
    expect(received[0]?.authorization).toBe('Bearer test-groq-key-value')
    expect(received[0]?.contentType).toMatch(/^multipart\/form-data; boundary=/u)
    expect(received[0]?.bodyText).toContain('name="model"')
    expect(received[0]?.bodyText).toContain('whisper-large-v3-turbo')
    expect(received[0]?.bodyText).toContain('name="language"')
    expect(received[0]?.bodyText).toContain('\r\n\r\nne\r\n')
    expect(received[0]?.bodyText).toContain('name="prompt"')
    expect(received[0]?.bodyText).toContain('Raghubir, Hack Dev Code')
    expect(received[0]?.bodyText).toContain('filename="audio.wav"')

    // 2) Auto language omits the multipart `language` field so the cloud model auto-detects
    const spec2 = ctx.speechToText.resolve({
      audio: makeWav(0.25),
      providerId: 'openai-compatible-speech' as SpeechProviderId,
      language: 'auto',
    })
    await ctx.speechToText.transcribe(spec2, new AbortController().signal)
    expect(received[1]?.bodyText).not.toContain('name="language"')

    // HMR disposal unregisters cleanly
    await fiber.dispose()
    expect(ctx.speechToText.listProviders()).toHaveLength(0)
  })

  it('maps every cloud HTTP failure and timeout to SpeechTranscriptionError codes', async () => {
    let nextStatus = 401
    let nextBody = JSON.stringify({ error: { message: 'bad key' } })
    let delayMs = 0

    const baseURL = await startFakeCloudServer((_req, res) => {
      const send = (): void => {
        res.writeHead(nextStatus, { 'content-type': 'application/json' }).end(nextBody)
      }
      if (delayMs > 0) setTimeout(send, delayMs)
      else send()
    })

    const ctx = new Context()
    cleanup.push(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(MemoryCredentials, { OPENAI_API_KEY: 'test-openai-key' })
    await ctx.plugin(SpeechToText, { defaultProvider: 'openai-compatible-speech' })
    await ctx.plugin(OpenAiSpeech, { llmProvider: 'openai', model: 'gpt-4o-transcribe', baseURL, timeoutMs: 1_000 })

    const runOne = async (): Promise<string> => {
      const spec = ctx.speechToText.resolve({
        audio: makeWav(0.2),
        providerId: 'openai-compatible-speech' as SpeechProviderId,
      })
      try {
        await ctx.speechToText.transcribe(spec, new AbortController().signal)
        return 'ok'
      } catch (error) {
        expect(error).toBeInstanceOf(SpeechTranscriptionError)
        return (error as SpeechTranscriptionError).code
      }
    }

    const cases: readonly [number, string, string][] = [
      [401, JSON.stringify({ error: { message: 'invalid api key' } }), 'api-key-invalid'],
      [403, JSON.stringify({ error: { message: 'forbidden' } }), 'api-key-invalid'],
      [402, JSON.stringify({ error: { message: 'billing' } }), 'quota-exceeded'],
      [429, JSON.stringify({ error: { type: 'rate_limit_error', message: 'slow down' } }), 'rate-limited'],
      [429, JSON.stringify({ error: { type: 'insufficient_quota', message: 'no credits' } }), 'quota-exceeded'],
      [400, JSON.stringify({ error: { message: 'corrupt wav' } }), 'invalid-audio'],
      [413, JSON.stringify({ error: { message: 'too large' } }), 'invalid-audio'],
      [503, JSON.stringify({ error: { message: 'overloaded' } }), 'service-unavailable'],
      [500, 'not-json', 'service-error'],
      [200, JSON.stringify({ unexpected: true }), 'service-error'],
    ]

    for (const [status, body, expectedCode] of cases) {
      nextStatus = status
      nextBody = body
      delayMs = 0
      expect(await runOne()).toBe(expectedCode)
    }

    // Timeout case
    nextStatus = 200
    nextBody = JSON.stringify({ text: 'late' })
    delayMs = 1_500
    expect(await runOne()).toBe('timeout')
  })

  it('falls back to whisper-local in automatic mode when cloud credentials are unconfigured and wakes when a key is added', async () => {
    const ctx = new Context()
    cleanup.push(async () => { await ctx.fiber.dispose() })
    const creds = await ctx.plugin(MemoryCredentials)
    void creds
    await ctx.plugin(SpeechToText, {
      defaultProvider: 'auto',
      autoOrder: ['openai-compatible-speech', 'whisper-local'],
    })
    ctx.speechToText.register({
      info: { id: 'whisper-local' as SpeechProviderId, name: 'Whisper', location: 'host-local', languages: ['auto', 'en', 'ne', 'hi'] },
      transcribe: async () => ({ text: 'local fallback', audioSeconds: 0.2, inferenceSeconds: 0.01, language: 'en' }),
    })
    await ctx.plugin(OpenAiSpeech, { llmProvider: 'openai', model: 'gpt-4o-transcribe' })
    await new Promise<void>((r) => { setTimeout(r, 20) })

    // Without OPENAI_API_KEY, cloud provider reports unavailable -> auto selects whisper-local!
    const snapBefore = ctx.speechToText.snapshot()
    const cloudBefore = snapBefore.providers.find(p => p.id === 'openai-compatible-speech')
    expect(cloudBefore?.preparation).toEqual({ phase: 'unavailable', reason: 'sign-in-required' })
    expect(snapBefore.selection.providerId).toBe('whisper-local')

    // Adding the key via ctx.credentials flips cloud provider to ready immediately
    await ctx.credentials.set('OPENAI_API_KEY' as CredentialRef, 'test-live-added-key')
    await new Promise<void>((r) => { setTimeout(r, 20) })
    const snapAfter = ctx.speechToText.snapshot()
    const cloudAfter = snapAfter.providers.find(p => p.id === 'openai-compatible-speech')
    expect(cloudAfter?.preparation).toEqual({ phase: 'ready' })
    expect(snapAfter.selection.providerId).toBe('openai-compatible-speech')
  })
})
