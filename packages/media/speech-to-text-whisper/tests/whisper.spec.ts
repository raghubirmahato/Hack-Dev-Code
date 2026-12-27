/**
 * Unit and process-backed tests for `@hackdevcode/dsh-speech-to-text-whisper`:
 * - preparation state machine (inspection, pinned download + SHA-256 verification, cancellation, failure)
 * - Silero VAD v5 chunking of long (>65s) recordings so every Whisper decode call receives <= 30s
 * - multilingual language detection passthrough (`auto` -> detected `ne`/`hi`/`en`, explicit language preserved)
 * - `initialPrompt` vocabulary forwarding through HTTP base64 header and `OfflineStream.setOption`
 * - cancellation of active/queued recordings and HMR plugin disposal
 */
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import SpeechToText, {
  estimatePromptTokens,
  MAX_PROMPT_BYTES,
  MAX_PROMPT_TOKENS,
} from '@hackdevcode/dsh-experimental-speech-to-text'
import type { SpeechPreparationState, SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import LocalSubprocess from '@hackdevcode/dsh-subprocess-local'
import * as Whisper from '../src/index.ts'
import {
  boundWhisperPrompt,
  buildTranscriber,
  Config,
  loadRuntimeLock,
  MAX_INITIAL_PROMPT_BYTES,
  normalizeDetectedLanguage,
  SpeechDownloadError,
  SpeechInputError,
  splitSpeechForWhisper,
  startRecognitionServer,
  WHISPER_LANGUAGES,
  WHISPER_MAX_WINDOW_SECONDS,
  type NativeWhisperConfig,
  type RuntimeLock,
  type VadEngine,
  type WhisperRecognizerEngine,
  type WhisperStream,
} from '../src/index.ts'

const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanup.length > 0) {
    const fn = cleanup.pop()
    if (fn) await fn()
  }
})

/** Build a valid 16 kHz mono 16-bit PCM WAV buffer of `durationSeconds`. */
function makeWav(durationSeconds: number): Uint8Array<ArrayBuffer> {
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
  for (let i = 0; i < sampleCount; i++) {
    view.setInt16(44 + i * 2, Math.round(Math.sin(i / 20) * 8000), true)
  }
  return new Uint8Array(buffer)
}

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

async function startAssetServer(files: Readonly<Record<string, Buffer>>): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const data = files[url.pathname]
    if (!data) {
      res.writeHead(404).end('not found')
      return
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-length': String(data.byteLength) }).end()
      return
    }
    res.writeHead(200, { 'content-length': String(data.byteLength) }).end(data)
  })
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => { r() }) })
  const addr = server.address()
  if (addr === null || typeof addr === 'string') throw new Error('failed to bind test asset server')
  cleanup.push(async () => {
    await new Promise<void>((r) => { server.close(() => { r() }) })
  })
  return { server, origin: `http://127.0.0.1:${String(addr.port)}` }
}

function buildFakeLock(origin: string, files: { encoder: Buffer; decoder: Buffer; tokens: Buffer; vad: Buffer }): RuntimeLock {
  const mk = (name: string, buf: Buffer) => ({
    name,
    url: `${origin}/models/${name}`,
    bytes: buf.byteLength,
    sha256: sha256(buf),
  })
  const entry = {
    license: 'MIT',
    encoder: mk('turbo-encoder.int8.onnx', files.encoder),
    decoder: mk('turbo-decoder.int8.onnx', files.decoder),
    tokens: mk('turbo-tokens.txt', files.tokens),
  }
  return {
    models: {
      turbo: entry,
      'large-v3': entry,
      medium: entry,
      small: entry,
    },
    vad: mk('silero_vad_v5.onnx', files.vad),
  }
}

async function waitForPhase(
  prep: { snapshot(): SpeechPreparationState; subscribe(fn: () => void): () => void },
  target: SpeechPreparationState['phase'],
  timeoutMs = 5000,
): Promise<SpeechPreparationState> {
  if (prep.snapshot().phase === target) return prep.snapshot()
  return await new Promise<SpeechPreparationState>((resolvePhase, rejectPhase) => {
    const timer = setTimeout(() => {
      off()
      rejectPhase(new Error(`Timed out waiting for phase "${target}", currently "${prep.snapshot().phase}"`))
    }, timeoutMs)
    const off = prep.subscribe(() => {
      const snap = prep.snapshot()
      if (snap.phase === target) {
        clearTimeout(timer)
        off()
        resolvePhase(snap)
      }
    })
  })
}

describe('speech-to-text-whisper', () => {
  it('ships pinned SHA-256 asset metadata for all four Whisper variants and Silero VAD v5', () => {
    const lock = loadRuntimeLock()
    for (const variant of ['turbo', 'large-v3', 'medium', 'small'] as const) {
      const model = lock.models[variant]
      expect(model.license).toBe('MIT')
      for (const asset of [model.encoder, model.decoder, model.tokens]) {
        expect(asset.bytes).toBeGreaterThan(0)
        expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/u)
        expect(asset.url).toMatch(/^https:\/\/huggingface\.co\//u)
      }
    }
    expect(lock.vad.name).toBe('silero_vad_v5.onnx')
    expect(lock.vad.sha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(Config({ dataRoot: '/tmp/whisper-default' }).model).toBe('small')
    expect(WHISPER_LANGUAGES).toContain('auto')
    expect(WHISPER_LANGUAGES).toContain('en')
    expect(WHISPER_LANGUAGES).toContain('ne')
    expect(WHISPER_LANGUAGES).toContain('hi')
  })

  it('chunks long >65s recordings via VAD so every Whisper decode call gets <= 30s and passes detected language + initialPrompt', () => {
    const maxSamples = WHISPER_MAX_WINDOW_SECONDS * 16000
    const receivedChunkLengths: number[] = []
    const receivedPrompts: string[] = []
    const observedConfigLanguages: string[] = []

    // Simulate a 70-second recording where VAD yields one huge 65-second segment + one 5-second segment.
    const wav = makeWav(70)
    let accumulated = 0
    const queuedSegments: Array<{ start: number; samples: Float32Array }> = []
    const fakeVad: VadEngine = {
      acceptWaveform(samples) {
        accumulated += samples.length
      },
      isEmpty: () => queuedSegments.length === 0,
      front: () => queuedSegments[0]!,
      pop: () => { queuedSegments.shift() },
      reset: () => { accumulated = 0; queuedSegments.length = 0 },
      flush: () => {
        queuedSegments.push({ start: 0, samples: new Float32Array(65 * 16000) })
        queuedSegments.push({ start: 65 * 16000, samples: new Float32Array(5 * 16000) })
      },
    }

    const fakeConfig: NativeWhisperConfig = {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        whisper: { encoder: '/e', decoder: '/d', language: '', task: 'transcribe', tailPaddings: -1 },
        tokens: '/t',
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
    }

    const decodedStreams = new WeakMap<WhisperStream, { text: string; lang: string }>()
    let callIndex = 0
    const fakeRecognizer: WhisperRecognizerEngine = {
      setConfig() {
        observedConfigLanguages.push(fakeConfig.modelConfig.whisper.language)
      },
      createStream() {
        let promptSeen = ''
        const stream: WhisperStream = {
          setOption(key, value) {
            if (key === 'initial_prompt') promptSeen = value
          },
          acceptWaveform({ samples }) {
            receivedChunkLengths.push(samples.length)
          },
        }
        decodedStreams.set(stream, {
          text: '',
          lang: '',
        })
        const originalAccept = stream.acceptWaveform.bind(stream)
        stream.acceptWaveform = (audio) => {
          originalAccept(audio)
          receivedPrompts.push(promptSeen)
        }
        return stream
      },
      decode(stream) {
        callIndex += 1
        // Simulate Nepali Devanagari (\u0928\u092E\u0938\u094D\u0924\u0947) auto-detection with Whisper token delimiters.
        decodedStreams.set(stream, {
          text: `seg${String(callIndex)} \u0928\u092E\u0938\u094D\u0924\u0947`,
          lang: '<|ne|>',
        })
      },
      getResult(stream) {
        return decodedStreams.get(stream) ?? { text: '', lang: '' }
      },
    }

    const config = Object.assign(Config({ dataRoot: '/tmp/whisper-test', maxAudioBytes: 8 * 1024 * 1024 }), {
      encoder: '/e',
      decoder: '/d',
      tokens: '/t',
      vad: '/v',
    })
    const transcribe = buildTranscriber(config, fakeConfig, fakeRecognizer, fakeVad)
    const transcript = transcribe(wav, 'auto', 'Raghubir, Hack Dev Code')

    // 65s splits into 30s + 30s + 5s (3 calls) plus the 5s segment (1 call) = 4 calls, all <= 30s.
    expect(receivedChunkLengths).toEqual([maxSamples, maxSamples, 5 * 16000, 5 * 16000])
    expect(receivedChunkLengths.every(len => len <= maxSamples)).toBe(true)
    expect(observedConfigLanguages).toEqual([''])
    expect(receivedPrompts).toEqual([
      'Raghubir, Hack Dev Code',
      'Raghubir, Hack Dev Code',
      'Raghubir, Hack Dev Code',
      'Raghubir, Hack Dev Code',
    ])
    expect(transcript.language).toBe('ne')
    expect(transcript.text).toBe(
      'seg1 \u0928\u092E\u0938\u094D\u0924\u0947 seg2 \u0928\u092E\u0938\u094D\u0924\u0947 '
      + 'seg3 \u0928\u092E\u0938\u094D\u0924\u0947 seg4 \u0928\u092E\u0938\u094D\u0924\u0947',
    )
    expect(accumulated).toBeGreaterThan(0)
    const explicitHindi = transcribe(wav, 'hi')
    expect(explicitHindi.language).toBe('hi')
    expect(observedConfigLanguages.at(-1)).toBe('hi')
    expect(normalizeDetectedLanguage('<|HI|>')).toBe('hi')
    expect(normalizeDetectedLanguage('en-US')).toBe('en')
    expect(normalizeDetectedLanguage('hi_IN')).toBe('hi')
    expect(normalizeDetectedLanguage('<|zh|>')).toBe('zh')
    expect(normalizeDetectedLanguage('english')).toBeUndefined()
    expect(normalizeDetectedLanguage('xx')).toBeUndefined()
    expect(normalizeDetectedLanguage('')).toBeUndefined()
    expect(normalizeDetectedLanguage('auto')).toBeUndefined()
    expect(splitSpeechForWhisper(new Float32Array(10), 4).map(c => c.length)).toEqual([4, 4, 2])
  })

  it('rejects unsupported language hints and oversized audio with SpeechInputError', async () => {
    const { server, port } = await startRecognitionServer('secret-token', 200, () => {
      throw new SpeechInputError('Unsupported Whisper language: xx')
    })
    cleanup.push(async () => {
      await new Promise<void>((r) => { server.close(() => { r() }) })
    })
    const res = await fetch(`http://127.0.0.1:${String(port)}/transcribe?language=xx`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret-token', 'content-type': 'audio/wav' },
      body: Buffer.alloc(64),
    })
    expect(res.status).toBe(400)
    const body = await res.json() as { code?: string; error?: string }
    expect(body.code).toBe('invalid-input')
    expect(body.error).toContain('Unsupported Whisper language')
  })

  it('runs full preparation state machine, pinned downloads, transcription with language + initialPrompt, cancellation, and disposal', async () => {
    const files = {
      encoder: Buffer.from('fake-whisper-turbo-encoder-bytes'),
      decoder: Buffer.from('fake-whisper-turbo-decoder-bytes'),
      tokens: Buffer.from('fake-whisper-turbo-tokens-bytes'),
      vad: Buffer.from('fake-silero-vad-v5-bytes'),
    }
    const { origin } = await startAssetServer({
      '/models/turbo-encoder.int8.onnx': files.encoder,
      '/models/turbo-decoder.int8.onnx': files.decoder,
      '/models/turbo-tokens.txt': files.tokens,
      '/models/silero_vad_v5.onnx': files.vad,
    })
    const lock = buildFakeLock(origin, files)
    const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-whisper-test-'))
    cleanup.push(async () => {
      await rm(dataRoot, { recursive: true, force: true, maxRetries: 3 })
    })

    const workerFixture = resolve(import.meta.dirname, './worker.fixture.mjs')
    let promptWarnings: MockInstance | undefined
    const ctx = new Context()
    cleanup.push(async () => {
      await ctx.fiber.dispose()
    })
    await ctx.plugin(LocalSubprocess)
    await ctx.plugin(SpeechToText, { defaultProvider: 'auto', autoOrder: ['whisper-local'] })

    const whisperFiber = ctx.plugin({
      name: 'whisper-test-mount',
      inject: Whisper.inject,
      apply(scope) {
        promptWarnings = vi.spyOn(scope.logger, 'warn')
        Whisper.apply(
          scope,
          Config({
            dataRoot,
            model: 'turbo',
            modelOrigin: origin,
            idleTimeoutMs: 0,
          }),
          { lockOverride: lock, workerEntry: workerFixture },
        )
      },
    })
    await whisperFiber.await()

    const providerId = 'whisper-local' as SpeechProviderId
    const initialSnap = ctx.speechToText.snapshot()
    const view = initialSnap.providers.find(p => p.id === providerId)
    expect(view).toBeDefined()
    expect(view?.languages).toContain('ne')
    expect(view?.languages).toContain('hi')

    // Wait for activation inspection to settle as unprepared (fresh cache dir).
    await new Promise<void>(r => setTimeout(r, 80))
    expect(ctx.speechToText.snapshot().providers[0]?.preparation.phase).toBe('unprepared')

    // Start explicit preparation -> downloads pinned assets -> verifies -> starts worker -> ready.
    const phases: string[] = []
    const workerSnapSub = ctx.speechToText.follow(AbortSignal.timeout(5000))
    const collectTask = (async () => {
      for await (const snap of workerSnapSub) {
        const phase = snap.providers[0]?.preparation.phase
        if (phase) phases.push(phase)
        if (phase === 'ready') break
      }
    })()

    ctx.speechToText.prepare(providerId)
    await collectTask
    expect(phases).toContain('downloading')
    expect(phases).toContain('ready')

    // Transcribe with auto language + Unicode initialPrompt (Nepali/English vocabulary).
    const spec = ctx.speechToText.resolve({
      audio: makeWav(0.5),
      providerId,
      language: 'auto',
      initialPrompt: 'Raghubir \u0928\u092E\u0938\u094D\u0924\u0947',
    })
    const result = await ctx.speechToText.transcribe(spec, new AbortController().signal)
    expect(result.language).toBe('ne')
    expect(result.text).toBe('heard:ne:prompt=Raghubir \u0928\u092E\u0938\u094D\u0924\u0947')
    // Oversized user vocabulary is bounded to the worker prompt budget instead of failing recognition.
    const longPrompt = 'a'.repeat(MAX_INITIAL_PROMPT_BYTES + 128)
    const boundedSpec = ctx.speechToText.resolve({
      audio: makeWav(0.25),
      providerId,
      language: 'auto',
      initialPrompt: longPrompt,
    })
    const boundedResult = await ctx.speechToText.transcribe(boundedSpec, new AbortController().signal)
    expect(boundedResult.text).toBe(`heard:ne:prompt=${'a'.repeat(MAX_PROMPT_TOKENS * 3)}`)

    // An engine that refuses the vocabulary prompt still transcribes; the Host warns once per worker and keeps the
    // worker-only mark out of the public transcript.
    const refusedSpec = ctx.speechToText.resolve({ audio: makeWav(0.25), providerId, language: 'auto', initialPrompt: 'REFUSE-PROMPT' })
    const refused = await ctx.speechToText.transcribe(refusedSpec, new AbortController().signal)
    expect(refused).toMatchObject({ text: 'heard:ne:prompt=REFUSE-PROMPT', inferenceSeconds: 0.01, language: 'ne' })
    expect(Object.keys(refused).sort()).toEqual(['audioSeconds', 'inferenceSeconds', 'language', 'text'])
    await ctx.speechToText.transcribe(refusedSpec, new AbortController().signal)
    const refusalWarnings = promptWarnings?.mock.calls.filter(([message]) => String(message).includes('vocabulary prompt')) ?? []
    expect(refusalWarnings).toHaveLength(1)

    // Transcribe with explicit Hindi hint -> preserves 'hi'.
    const hiSpec = ctx.speechToText.resolve({
      audio: makeWav(0.25),
      providerId,
      language: 'hi',
    })
    const hiResult = await ctx.speechToText.transcribe(hiSpec, new AbortController().signal)
    expect(hiResult.language).toBe('hi')
    expect(hiResult.text).toBe('heard:hi')

    // Pre-aborted signal cancels cleanly before touching worker.
    const aborted = new AbortController()
    aborted.abort(new Error('caller cancelled'))
    await expect(ctx.speechToText.transcribe(hiSpec, aborted.signal)).rejects.toThrow('caller cancelled')

    // Cancelling a recognition that already runs, as when speech resumes after a short pause, settles at once and keeps
    // the worker with its loaded model: the next recording does not wait for a new process.
    const starts = phases.length
    const cancelled = new AbortController()
    const running = ctx.speechToText.transcribe(hiSpec, cancelled.signal)
    await new Promise<void>((resolveSoon) => { setTimeout(resolveSoon, 5) })
    cancelled.abort(new Error('speech resumed'))
    await running.catch((error: unknown) => { expect(String(error)).toContain('speech resumed') })
    expect(ctx.speechToText.snapshot().providers[0]?.preparation.phase).toBe('ready')
    expect((await ctx.speechToText.transcribe(hiSpec, new AbortController().signal)).text).toBe('heard:hi')
    expect(phases).toHaveLength(starts)

    // HMR disposal removes whisper-local cleanly from ctx.speechToText.
    await whisperFiber.dispose()
    expect(ctx.speechToText.listProviders()).toHaveLength(0)

    // Re-mounting over intact cache enters standby immediately without re-downloading.
    const remount = ctx.plugin({
      name: 'whisper-test-remount',
      inject: Whisper.inject,
      apply(scope) {
        Whisper.apply(
          scope,
          Config({ dataRoot, model: 'turbo', modelOrigin: 'http://127.0.0.1:1', idleTimeoutMs: 0 }),
          { lockOverride: lock, workerEntry: workerFixture },
        )
      },
    })
    await remount.await()
    const standbyWorker = new Whisper.WhisperWorker(
      ctx,
      Config({ dataRoot, model: 'turbo', modelOrigin: 'http://127.0.0.1:1', idleTimeoutMs: 0 }),
      { lockOverride: lock, workerEntry: workerFixture },
    )
    cleanup.push(async () => { await standbyWorker.dispose() })
    standbyWorker.inspect()
    const settled = await waitForPhase(standbyWorker, 'standby')
    expect(settled.phase).toBe('standby')
  })

  it('bounds Whisper prompts by conservative tokens and UTF-8 bytes without splitting multi-byte code points', () => {
    expect(MAX_INITIAL_PROMPT_BYTES).toBe(MAX_PROMPT_BYTES)
    expect(MAX_INITIAL_PROMPT_BYTES).toBe(4096)
    expect(MAX_PROMPT_TOKENS).toBe(180)
    expect(boundWhisperPrompt(undefined)).toBeUndefined()
    expect(boundWhisperPrompt('  \n  ')).toBeUndefined()
    expect(boundWhisperPrompt('  GitHub, \u0928\u0947\u092A\u093E\u0932  ')).toBe('GitHub, \u0928\u0947\u092A\u093E\u0932')
    // 540 ASCII characters estimate 180 tokens; the 541st exceeds tokens while still fitting the byte cap.
    const exactLatin = 'a'.repeat(MAX_PROMPT_TOKENS * 3)
    expect(estimatePromptTokens(exactLatin)).toBe(MAX_PROMPT_TOKENS)
    expect(boundWhisperPrompt(exactLatin)).toBe(exactLatin)
    const boundedWholeBytePrompt = boundWhisperPrompt('a'.repeat(MAX_INITIAL_PROMPT_BYTES))
    expect(boundedWholeBytePrompt).toBe(exactLatin)
    expect(boundWhisperPrompt(`${exactLatin}b`)).toBe(exactLatin)
    expect(estimatePromptTokens(boundedWholeBytePrompt ?? '')).toBeLessThanOrEqual(MAX_PROMPT_TOKENS)
    expect(Buffer.byteLength(boundedWholeBytePrompt ?? '', 'utf8')).toBeLessThanOrEqual(MAX_INITIAL_PROMPT_BYTES)

    const devanagari = '\u0928'.repeat(1500)
    const boundedDevanagari = boundWhisperPrompt(devanagari)
    expect(boundedDevanagari).toBe('\u0928'.repeat(60))
    expect(Buffer.byteLength(boundedDevanagari ?? '', 'utf8')).toBeLessThanOrEqual(MAX_INITIAL_PROMPT_BYTES)
    expect(estimatePromptTokens(boundedDevanagari ?? '')).toBe(MAX_PROMPT_TOKENS)
    expect(boundedDevanagari?.isWellFormed()).toBe(true)

    const cjk = '\u4F60'.repeat(100)
    const boundedCjk = boundWhisperPrompt(cjk)
    expect(boundedCjk).toBe('\u4F60'.repeat(60))
    expect(Buffer.byteLength(boundedCjk ?? '', 'utf8')).toBeLessThanOrEqual(MAX_INITIAL_PROMPT_BYTES)
    expect(estimatePromptTokens(boundedCjk ?? '')).toBe(MAX_PROMPT_TOKENS)
    expect(boundedCjk?.isWellFormed()).toBe(true)

    const emoji = '\uD83C\uDFA4'.repeat(1100)
    const boundedEmoji = boundWhisperPrompt(emoji)
    expect(boundedEmoji).toBe('\uD83C\uDFA4'.repeat(45))
    expect(Buffer.byteLength(boundedEmoji ?? '', 'utf8')).toBeLessThanOrEqual(MAX_INITIAL_PROMPT_BYTES)
    expect(estimatePromptTokens(boundedEmoji ?? '')).toBe(MAX_PROMPT_TOKENS)
    expect(boundedEmoji?.isWellFormed()).toBe(true)
  })

  it('enforces the 4096-byte UTF-8 prompt cap at the worker HTTP boundary', async () => {
    const seenPrompts: Array<string | undefined> = []
    const { server, port } = await startRecognitionServer('secret-token', 1024 * 1024, (_audio, _language, prompt) => {
      seenPrompts.push(prompt)
      return { text: 'heard', audioSeconds: 0.1, inferenceSeconds: 0.01, language: 'en' }
    })
    cleanup.push(async () => {
      await new Promise<void>((r) => { server.close(() => { r() }) })
    })
    const url = `http://127.0.0.1:${String(port)}/transcribe?language=en`
    const headers = { authorization: 'Bearer secret-token', 'content-type': 'audio/wav' }
    const audio = makeWav(0.1)
    // Exactly 4096 UTF-8 bytes cross the protocol boundary and reach the recognizer.
    const exact = Buffer.alloc(MAX_INITIAL_PROMPT_BYTES, 0x61).toString('base64')
    const accepted = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'x-speech-initial-prompt': exact },
      body: audio,
    })
    expect(accepted.status).toBe(200)
    expect(seenPrompts[0]?.length).toBe(MAX_INITIAL_PROMPT_BYTES)
    // One byte over the protocol ceiling is rejected before inference.
    const oversized = Buffer.alloc(MAX_INITIAL_PROMPT_BYTES + 1, 0x61).toString('base64')
    const rejected = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'x-speech-initial-prompt': oversized },
      body: audio,
    })
    expect(rejected.status).toBe(400)
    const body = await rejected.json() as { code?: string; error?: string }
    expect(body.code).toBe('invalid-input')
    expect(body.error).toContain('exceeds maximum length')
    expect(seenPrompts).toHaveLength(1)
  })

  it('rejects tampered downloads with SpeechDownloadError (integrity) and supports preparation cancellation', async () => {
    const encoder = Buffer.from('valid-encoder')
    const tampered = Buffer.from('corrupt-bytes')
    const { origin } = await startAssetServer({
      '/models/turbo-encoder.int8.onnx': tampered,
    })
    const lock = buildFakeLock(origin, {
      encoder,
      decoder: Buffer.from('dec'),
      tokens: Buffer.from('tok'),
      vad: Buffer.from('vad'),
    })
    const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-whisper-corrupt-'))
    cleanup.push(async () => {
      await rm(dataRoot, { recursive: true, force: true, maxRetries: 3 })
    })
    const ctx = new Context()
    cleanup.push(async () => { await ctx.fiber.dispose() })

    await expect(
      Whisper.downloadAsset(lock.models.turbo.encoder, join(dataRoot, 'models'), new AbortController().signal),
    ).rejects.toSatisfy((error: unknown) => (
      error instanceof SpeechDownloadError
      && error.code === 'SPEECH_WHISPER_DOWNLOAD_FAILED'
      && error.download.reason === 'integrity'
    ))

    // Explicit modelDirectory + vadModelPath disables download sources and verifies local files directly.
    const offlineDir = join(dataRoot, 'offline')
    const offlineVad = join(dataRoot, 'silero_vad_v5.onnx')
    await mkdtemp(join(dataRoot, 'tmp-'))
    await writeFile(offlineVad, 'vad-bytes')
    const offlineWorker = new Whisper.WhisperWorker(
      ctx,
      Config({ dataRoot, modelDirectory: offlineDir, vadModelPath: offlineVad }),
      { lockOverride: lock },
    )
    cleanup.push(async () => { await offlineWorker.dispose() })
    expect(offlineWorker.downloadSources).toEqual([])
    await offlineWorker.cancel()
  })
})
