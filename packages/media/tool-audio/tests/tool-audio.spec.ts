/**
 * Tests for `@hackdevcode/dsh-tool-audio`: WAV encoding/decoding, real FFmpeg 16 kHz mono
 * decode (when FFmpeg is present), VAD + chunking of long audio, first-use model downloads
 * with pinned SHA-256 verification, end-to-end `read_audio` tool execution with a faked
 * recognizer, and Web preset mounting.
 */

import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { brandString } from '@hackdevcode/dsh-brand'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import ToolRuntime from '@hackdevcode/dsh-tools'
import WorkingDirectory from '@hackdevcode/dsh-working-directory'
import {
  AudioError,
  chunkSpeechIntervals,
  decodeToPcm16kMono,
  detectEnergySpeechIntervals,
  encodePcm16Wav,
  ensureAudioModels,
  formatAudioTimestamp,
  parsePcm16Wav,
  TARGET_SAMPLE_RATE,
  transcribeAudioFile,
  transcribePcm,
  WHISPER_TINY_ASSETS,
  type AudioReadValue,
  type PinnedModelAsset,
  type VerifiedAudioModelPaths,
} from '../src/index.ts'
import * as ToolAudio from '../src/index.ts'

/** The transcript value of a `read_audio` result; fails the test when the result carries none. */
function audioValue(value: unknown): AudioReadValue {
  const isAudio = (candidate: unknown): candidate is AudioReadValue => typeof candidate === 'object' && candidate !== null
    && 'segments' in candidate && Array.isArray(candidate.segments) && 'duration' in candidate && typeof candidate.duration === 'number'
  if (!isAudio(value)) throw new Error('read_audio returned no transcript value')
  return value
}

const dirs: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 3 })
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** Synthesize mono PCM with speech-like sine bursts at given `[startSec, endSec]` windows. */
function makeBurstSamples(
  totalSeconds: number,
  bursts: readonly [number, number][],
  sampleRate = TARGET_SAMPLE_RATE,
): Float32Array {
  const samples = new Float32Array(Math.round(totalSeconds * sampleRate))
  for (const [start, end] of bursts) {
    const from = Math.max(0, Math.floor(start * sampleRate))
    const to = Math.min(samples.length, Math.floor(end * sampleRate))
    for (let i = from; i < to; i += 1) {
      samples[i] = 0.4 * Math.sin(2 * Math.PI * 440 * (i / sampleRate))
    }
  }
  return samples
}

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

describe('WAV encoding, decoding, and FFmpeg 16 kHz mono conversion', () => {
  it('round-trips PCM 16-bit mono WAV cleanly and rejects invalid buffers', () => {
    const original = makeBurstSamples(1.0, [[0.1, 0.5]])
    const wav = encodePcm16Wav(original, 16_000)
    const parsed = parsePcm16Wav(wav)
    expect(parsed.sampleRate).toBe(16_000)
    expect(parsed.samples.length).toBe(original.length)
    expect(parsed.durationSeconds).toBeCloseTo(1.0, 3)
    expect(() => parsePcm16Wav(new Uint8Array(10))).toThrow(AudioError)

    // WAV with `data` chunk appearing before `fmt ` chunk still parses cleanly.
    const fmtChunk = wav.subarray(12, 36)
    const dataChunk = wav.subarray(36)
    const reordered = new Uint8Array(wav.length)
    reordered.set(wav.subarray(0, 12), 0)
    reordered.set(dataChunk, 12)
    reordered.set(fmtChunk, 12 + dataChunk.length)
    const parsedReordered = parsePcm16Wav(reordered)
    expect(parsedReordered.sampleRate).toBe(16_000)
    expect(parsedReordered.samples.length).toBe(original.length)
  })

  it('classifies missing ffmpeg as AUDIO_DECODER_UNAVAILABLE', async () => {
    await expect(decodeToPcm16kMono('missing.wav', 'missing.wav', {
      run: () => {
        const err = new Error('spawn ffmpeg ENOENT') as NodeJS.ErrnoException
        err.code = 'ENOENT'
        return Promise.reject(err)
      },
    })).rejects.toMatchObject({ code: 'AUDIO_DECODER_UNAVAILABLE' })
  })

  it('cleans up temporary decode directory on success, FFmpeg failure, and abort', async () => {
    const wavBytes = encodePcm16Wav(makeBurstSamples(0.5, [[0.1, 0.3]]))
    const seenWorkDirs: string[] = []

    // 1. Success path
    const ok = await decodeToPcm16kMono('in.wav', 'in.wav', {
      run: async (_file, args) => {
        const outFile = args.at(-1) as string
        seenWorkDirs.push(dirname(outFile))
        await writeFile(outFile, wavBytes)
        return { stdout: '', stderr: '' }
      },
    })
    expect(ok.sampleRate).toBe(16_000)

    // 2. Failure path
    await expect(decodeToPcm16kMono('bad.wav', 'bad.wav', {
      run: (_file, args) => {
        const outFile = args.at(-1) as string
        seenWorkDirs.push(dirname(outFile))
        return Promise.reject(Object.assign(new Error('ffmpeg failed'), { stderr: 'Invalid data' }))
      },
    })).rejects.toMatchObject({ code: 'AUDIO_UNREADABLE' })

    // 3. Abort path
    const controller = new AbortController()
    await expect(decodeToPcm16kMono('abort.wav', 'abort.wav', {
      signal: controller.signal,
      run: (_file, args) => {
        const outFile = args.at(-1) as string
        seenWorkDirs.push(dirname(outFile))
        const abortErr = new DOMException('cancelled', 'AbortError')
        controller.abort(abortErr)
        return Promise.reject(abortErr)
      },
    })).rejects.toMatchObject({ name: 'AbortError' })

    expect(seenWorkDirs).toHaveLength(3)
    for (const workDir of seenWorkDirs) {
      await expect(access(workDir)).rejects.toMatchObject({ code: 'ENOENT' })
    }

    // 4. Invalid window and pre-aborted signal fail before spawning FFmpeg
    let spawned = false
    const neverRun = (): Promise<{ stdout: string; stderr: string }> => {
      spawned = true
      return Promise.resolve({ stdout: '', stderr: '' })
    }
    await expect(decodeToPcm16kMono('x.wav', 'x.wav', { startSeconds: 5, endSeconds: 5, run: neverRun }))
      .rejects.toMatchObject({ code: 'AUDIO_WINDOW_INVALID' })
    await expect(decodeToPcm16kMono('x.wav', 'x.wav', { startSeconds: -1, run: neverRun }))
      .rejects.toMatchObject({ code: 'AUDIO_WINDOW_INVALID' })
    const preAborted = new AbortController()
    preAborted.abort(new DOMException('already aborted', 'AbortError'))
    await expect(decodeToPcm16kMono('x.wav', 'x.wav', { signal: preAborted.signal, run: neverRun }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(spawned).toBe(false)
  })

  it.skipIf(!hasFfmpeg)('decodes a generated 44.1 kHz WAV down to 16 kHz mono via real FFmpeg', async () => {
    const dir = await tempDir('dsh-audio-ffmpeg-')
    const wavPath = join(dir, 'sample.wav')
    const samples44k = makeBurstSamples(1.5, [[0.2, 0.8]], 44_100)
    await writeFile(wavPath, encodePcm16Wav(samples44k, 44_100))

    const decoded = await decodeToPcm16kMono(wavPath, 'sample.wav')
    expect(decoded.sampleRate).toBe(16_000)
    expect(decoded.durationSeconds).toBeGreaterThan(1.4)
    expect(decoded.durationSeconds).toBeLessThan(1.6)
  })

  it('formats audio timestamps accurately without IEEE-754 floor drift', () => {
    expect(formatAudioTimestamp(0)).toBe('00:00.0')
    expect(formatAudioTimestamp(1.2)).toBe('00:01.2')
    expect(formatAudioTimestamp(2.3)).toBe('00:02.3')
    expect(formatAudioTimestamp(4.3)).toBe('00:04.3')
    expect(formatAudioTimestamp(59.96)).toBe('01:00.0')
    expect(formatAudioTimestamp(3661.5)).toBe('1:01:01.5')
  })

  it.skipIf(!hasFfmpeg)('runs real FFmpeg read_audio end-to-end across WAV/MP3/OGG, silent clips, sliced windows, and cleans up temp dirs', async () => {
    const workDir = await tempDir('dsh-audio-e2e-')
    // Create a 5-second 44.1 kHz stereo WAV with two bursts: [0.5, 1.5] and [3.0, 4.0].
    const mono44k = makeBurstSamples(5.0, [[0.5, 1.5], [3.0, 4.0]], 44_100)
    const sourceWav = join(workDir, 'mono-src.wav')
    await writeFile(sourceWav, encodePcm16Wav(mono44k, 44_100))

    const stereoWav = join(workDir, 'stereo-44k.wav')
    const stereoMp3 = join(workDir, 'stereo-44k.mp3')
    const stereoOgg = join(workDir, 'stereo-44k.ogg')
    const silentWav = join(workDir, 'silent.wav')

    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourceWav, '-ac', '2', '-ar', '44100', stereoWav], { windowsHide: true })
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', stereoWav, '-c:a', 'libmp3lame', '-b:a', '128k', stereoMp3], { windowsHide: true })
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', stereoWav, '-c:a', 'libvorbis', '-q:a', '4', stereoOgg], { windowsHide: true })
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '1.5', silentWav], { windowsHide: true })

    const beforeTmp = new Set((await readdir(tmpdir())).filter(name => name.startsWith('dsh-tool-audio-')))

    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LocalFileSystem)
    await ctx.plugin(WorkingDirectory)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)

    let recognizerCalls = 0
    ToolAudio.apply(ctx, {
      ffmpegPath: 'ffmpeg',
      timeoutSeconds: 30,
      chunkSeconds: 25,
      language: '',
      modelDir: join(workDir, 'models'),
    }, {
      // Real FFmpeg decode (no `run` seam), real energy VAD + chunking, faked recognizer.
      vad: { detect: (samples, sr) => detectEnergySpeechIntervals(samples, sr) },
      recognizer: {
        recognize(slice, sr) {
          recognizerCalls += 1
          return `seg-${recognizerCalls} (${sr}Hz, ${(slice.length / sr).toFixed(2)}s)`
        },
      },
    })

    // 1. WAV, MP3, and OGG all decode to 16 kHz mono and detect both bursts accurately.
    for (const [label, filePath] of [['wav', stereoWav], ['mp3', stereoMp3], ['ogg', stereoOgg]] as const) {
      const outcome = await executeToolFixture(ctx, {
        signal: new AbortController().signal,
        callId: brandString<ToolCallId>(`call-real-${label}`),
        name: 'read_audio',
        arguments: { file_path: filePath },
      })
      expect(outcome.isError, label).toBe(false)
      const val = audioValue(outcome.value)
      expect(val.duration, label).toBeGreaterThan(4.8)
      expect(val.duration, label).toBeLessThan(5.2)
      expect(val.segments.length, label).toBe(2)
      expect(val.segments[0]?.start, label).toBeGreaterThanOrEqual(0.4)
      expect(val.segments[0]?.end, label).toBeLessThanOrEqual(1.7)
      expect(val.segments[1]?.start, label).toBeGreaterThanOrEqual(2.9)
      expect(val.segments[1]?.end, label).toBeLessThanOrEqual(4.2)
      expect(val.segments[0]?.text, label).toContain('16000Hz')
    }

    // 2. Sliced start/end window [2.5, 4.5] shifts segment timestamps cleanly onto source file timeline.
    const sliced = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('call-real-sliced'),
      name: 'read_audio',
      arguments: { file_path: stereoWav, start: 2.5, end: 4.5 },
    })
    expect(sliced.isError).toBe(false)
    const slicedVal = audioValue(sliced.value)
    expect(slicedVal.start).toBe(2.5)
    expect(slicedVal.end).toBe(4.5)
    expect(slicedVal.duration).toBeGreaterThan(1.8)
    expect(slicedVal.duration).toBeLessThan(2.2)
    expect(slicedVal.segments).toHaveLength(1)
    expect(slicedVal.segments[0]?.start).toBeGreaterThanOrEqual(2.9)
    expect(slicedVal.segments[0]?.end).toBeLessThanOrEqual(4.2)

    // 3. Silent clip returns zero segments and renders "(no speech detected)" without calling recognizer.
    const callsBeforeSilent = recognizerCalls
    const silentOutcome = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('call-real-silent'),
      name: 'read_audio',
      arguments: { file_path: silentWav },
    })
    expect(silentOutcome.isError).toBe(false)
    expect(recognizerCalls).toBe(callsBeforeSilent)
    expect(audioValue(silentOutcome.value).segments).toEqual([])
    expect(silentOutcome.content.map(b => b.type === 'text' ? b.text : '').join('')).toContain('(no speech detected)')

    // 4. Slice starting past EOF returns 0 samples cleanly without trying to download/load Whisper models.
    const pastEnd = await transcribeAudioFile(silentWav, 'silent.wav', { startSeconds: 20 })
    expect(pastEnd).toEqual({ durationSeconds: 0, segments: [], text: '' })

    // 5. Zero leftover dsh-tool-audio-* temporary directories.
    const afterTmp = (await readdir(tmpdir())).filter(name => name.startsWith('dsh-tool-audio-') && !beforeTmp.has(name))
    expect(afterTmp).toEqual([])
  })
})

describe('VAD and long-file chunking', () => {
  it('splits speech regions exceeding chunkSeconds into bounded timestamped chunks', async () => {
    // 65 seconds of continuous speech must split into 25s + 25s + 15s chunks.
    const samples = makeBurstSamples(65, [[0, 65]], 1_000)
    const chunks = chunkSpeechIntervals([{ start: 0, end: 65 }], 65, 25)
    expect(chunks).toEqual([
      { start: 0, end: 25 },
      { start: 25, end: 50 },
      { start: 50, end: 65 },
    ])

    let callIndex = 0
    const result = await transcribePcm(samples, 1_000, {
      chunkSeconds: 25,
      timeOffsetSeconds: 10,
      vad: { detect: () => [{ start: 0, end: 65 }] },
      recognizer: {
        recognize(slice) {
          callIndex += 1
          return `chunk-${callIndex} (${slice.length} samples)`
        },
      },
    })
    expect(result.segments).toEqual([
      { start: 10, end: 35, text: 'chunk-1 (25000 samples)' },
      { start: 35, end: 60, text: 'chunk-2 (25000 samples)' },
      { start: 60, end: 75, text: 'chunk-3 (15000 samples)' },
    ])
  })

  it('normalizes unsorted, overlapping, adjacent, out-of-bounds, and non-finite speech intervals', () => {
    const chunks = chunkSpeechIntervals([
      { start: 30, end: 58 },
      { start: -5, end: 10 },
      { start: 8, end: 15 },
      { start: 15.005, end: 20 },
      { start: 22, end: 22.005 },
      { start: Number.NaN, end: 25 },
      { start: 55, end: 90 },
    ], 60, 25)
    expect(chunks).toEqual([
      { start: 0, end: 20 },
      { start: 30, end: 55 },
      { start: 55, end: 60 },
    ])
    expect(chunkSpeechIntervals([{ start: 0, end: 10 }], 0, 25)).toEqual([])
  })

  it('detects separated speech bursts via energy VAD', () => {
    const samples = makeBurstSamples(3.0, [[0.2, 0.9], [1.8, 2.5]])
    const intervals = detectEnergySpeechIntervals(samples, TARGET_SAMPLE_RATE)
    expect(intervals.length).toBe(2)
    expect(intervals[0]?.start).toBeGreaterThanOrEqual(0.15)
    expect(intervals[0]?.end).toBeLessThanOrEqual(1.0)
    expect(intervals[1]?.start).toBeGreaterThanOrEqual(1.75)
    expect(intervals[1]?.end).toBeLessThanOrEqual(2.6)
  })
})

describe('pinned SHA-256 first-use model downloads', () => {
  it('declares MIT-licensed pinned Whisper tiny + Silero VAD assets', () => {
    for (const asset of Object.values(WHISPER_TINY_ASSETS)) {
      expect(asset.license).toBe('MIT')
      expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(asset.url).toContain('huggingface.co')
    }
  })

  it('downloads assets on first use, reuses verified cache on second use, and rejects bad SHA-256', async () => {
    const dir = await tempDir('dsh-audio-models-')
    const payloads: Record<string, Uint8Array> = {
      'encoder.onnx': new TextEncoder().encode('fake-encoder'),
      'decoder.onnx': new TextEncoder().encode('fake-decoder'),
      'tokens.txt': new TextEncoder().encode('fake-tokens'),
      'vad.onnx': new TextEncoder().encode('fake-vad'),
    }
    const sha = (buf: Uint8Array): string => createHash('sha256').update(buf).digest('hex')
    const makeAsset = (name: string): PinnedModelAsset => {
      const payload = payloads[name]
      if (payload === undefined) throw new Error(`missing payload ${name}`)
      return {
        name,
        url: `https://example.invalid/${name}`,
        bytes: payload.byteLength,
        sha256: sha(payload),
        license: 'MIT',
      }
    }
    const assets: Record<keyof VerifiedAudioModelPaths, PinnedModelAsset> = {
      encoder: makeAsset('encoder.onnx'),
      decoder: makeAsset('decoder.onnx'),
      tokens: makeAsset('tokens.txt'),
      vad: makeAsset('vad.onnx'),
    }

    const requestUrl = (input: Parameters<typeof fetch>[0]): string => {
      if (typeof input === 'string') return input
      if (input instanceof URL) return input.href
      return input.url
    }

    let fetchCount = 0
    const fakeFetch: typeof fetch = (input) => {
      fetchCount += 1
      const url = requestUrl(input)
      const name = url.split('/').at(-1) ?? ''
      const body = payloads[name]
      if (body === undefined) return Promise.resolve(new Response(null, { status: 404 }))
      return Promise.resolve(new Response(Buffer.from(body), { status: 200 }))
    }

    const first = await ensureAudioModels(dir, { assets, fetchFn: fakeFetch })
    expect(fetchCount).toBe(4)
    expect(await readFile(first.encoder, 'utf8')).toBe('fake-encoder')

    // Second call verifies local SHA-256 and issues zero network requests.
    await ensureAudioModels(dir, { assets, fetchFn: fakeFetch })
    expect(fetchCount).toBe(4)

    // Corrupted download triggers AUDIO_MODEL_CHECKSUM_MISMATCH and leaves no partial/corrupt files behind.
    const badDir = await tempDir('dsh-audio-bad-')
    await expect(ensureAudioModels(badDir, {
      assets,
      fetchFn: () => Promise.resolve(new Response(new TextEncoder().encode('tampered'), { status: 200 })),
    })).rejects.toMatchObject({ code: 'AUDIO_MODEL_CHECKSUM_MISMATCH' })
    expect(await readdir(badDir)).toEqual([])

    // Corrupted cached file on disk is removed and replaced with a verified fresh download.
    await writeFile(first.encoder, 'corrupted-cache-bytes')
    await ensureAudioModels(dir, { assets, fetchFn: fakeFetch })
    expect(fetchCount).toBe(5)
    expect(await readFile(first.encoder, 'utf8')).toBe('fake-encoder')

    // Directory colliding with a cached asset path is also removed and self-healed cleanly.
    await rm(first.tokens, { force: true })
    await mkdir(first.tokens, { recursive: true })
    await ensureAudioModels(dir, { assets, fetchFn: fakeFetch })
    expect(fetchCount).toBe(6)
    expect(await readFile(first.tokens, 'utf8')).toBe('fake-tokens')

    // README documents MIT licences and every pinned SHA-256 digest.
    const readme = await readFile(resolve(import.meta.dirname, '../README.md'), 'utf8')
    expect(readme).toContain('MIT')
    for (const asset of Object.values(WHISPER_TINY_ASSETS)) {
      expect(readme).toContain(asset.sha256)
    }

    // Concurrent downloads: if caller 1 aborts while in-flight, caller 2 recovers cleanly without failing.
    const raceDir = await tempDir('dsh-audio-race-')
    const abortCtrl = new AbortController()
    let p1InFlight = 0
    const allP1Started = Promise.withResolvers<undefined>()
    const raceFetch: typeof fetch = (input, init) => {
      const url = requestUrl(input)
      const name = url.split('/').at(-1) ?? ''
      const body = payloads[name]
      if (body === undefined) return Promise.resolve(new Response(null, { status: 404 }))
      if (init?.signal !== undefined) {
        p1InFlight += 1
        if (p1InFlight === 4) allP1Started.resolve(undefined)
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('caller 1 cancelled', 'AbortError'))
          }, { once: true })
        })
      }
      return Promise.resolve(new Response(Buffer.from(body), { status: 200 }))
    }
    const p1 = ensureAudioModels(raceDir, { assets, fetchFn: raceFetch, signal: abortCtrl.signal })
    await allP1Started.promise
    const p2 = ensureAudioModels(raceDir, { assets, fetchFn: raceFetch })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    abortCtrl.abort(new DOMException('caller 1 cancelled', 'AbortError'))
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' })
    const resolved2 = await p2
    expect(await readFile(resolved2.encoder, 'utf8')).toBe('fake-encoder')
  })
})

describe('read_audio tool integration and Web preset mounting', () => {
  it('transcribes a short generated WAV through read_audio with a faked recognizer', async () => {
    const workDir = await tempDir('dsh-audio-tool-')
    const wavPath = join(workDir, 'clip.wav')
    const wavBytes = encodePcm16Wav(makeBurstSamples(2.6, [[0.2, 0.8], [1.6, 2.2]]))
    await writeFile(wavPath, wavBytes)

    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LocalFileSystem)
    await ctx.plugin(WorkingDirectory)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)

    const transcriptReplies = ['hello from segment one', 'second segment spoken']
    let replyIdx = 0
    ToolAudio.apply(ctx, {
      ffmpegPath: 'ffmpeg',
      timeoutSeconds: 30,
      chunkSeconds: 25,
      language: 'en',
      modelDir: join(workDir, 'models'),
    }, {
      // Bypass external ffmpeg if absent by copying the generated 16 kHz WAV directly to ffmpeg's output arg.
      run: async (_file, args) => {
        const outFile = args.at(-1)
        if (outFile === undefined) throw new Error('missing output path')
        await writeFile(outFile, wavBytes)
        return { stdout: '', stderr: '' }
      },
      vad: {
        detect: (samples, sr) => detectEnergySpeechIntervals(samples, sr),
      },
      recognizer: {
        recognize: () => transcriptReplies[replyIdx++] ?? '',
      },
    })

    const tool = ctx.tools.get('read_audio')
    expect(tool).toBeDefined()
    const outcome = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('call-audio-1'),
      name: 'read_audio',
      arguments: { file_path: wavPath },
    })
    expect(outcome.isError).toBe(false)
    const value = outcome.value as Partial<AudioReadValue>
    expect(value.segments?.length).toBe(2)
    expect(value.segments?.[0]?.text).toBe('hello from segment one')
    expect(value.segments?.[1]?.text).toBe('second segment spoken')
    expect(value.text).toBe('hello from segment one second segment spoken')
    expect(outcome.content.map(b => b.type === 'text' ? b.text : '').join('')).toContain('hello from segment one')
  })

  it('is mounted in the Web profile presets', async () => {
    const repoRoot = resolve(import.meta.dirname, '../../../..')
    for (const preset of ['standard.patch.yml', 'ptc.patch.yml', 'cordis.patch.yml']) {
      const content = await readFile(join(repoRoot, 'packages/bundle/web-app/presets', preset), 'utf8')
      expect(content, `${preset} should mount @hackdevcode/dsh-tool-audio`).toContain('@hackdevcode/dsh-tool-audio')
    }
  })
})
