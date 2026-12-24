/**
 * Tests for `@hackdevcode/dsh-media-cache`: SQLite persistence across restarts,
 * keying by content hash and pipeline version, LRU eviction, and end-to-end caching
 * proving reading the same file twice calls the vision model, OCR, and `read_audio`
 * recognizer only once.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import type { AttachmentId, ImageAttachmentRef } from '@hackdevcode/dsh-attachment'
import LocalAttachmentStore from '@hackdevcode/dsh-attachment-local'
import { brandString } from '@hackdevcode/dsh-brand'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import LlmRuntime, {
  LlmAdapter,
  type GenerateOptions,
  type LlmModelInfo,
  type StreamChunk,
  type ToolCallId,
} from '@hackdevcode/dsh-llm'
import * as VisionBridge from '@hackdevcode/dsh-llm-vision-bridge'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import { detectEnergySpeechIntervals, encodePcm16Wav, TARGET_SAMPLE_RATE } from '@hackdevcode/dsh-tool-audio'
import * as ToolAudio from '@hackdevcode/dsh-tool-audio'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import ToolRuntime from '@hackdevcode/dsh-tools'
import WorkingDirectory from '@hackdevcode/dsh-working-directory'
import MediaCache from '../src/index.ts'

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

describe('MediaCache SQLite store', () => {
  it('persists entries across restarts and keys by content hash and pipeline version', async () => {
    const dir = await tempDir('dsh-media-cache-')
    const dbPath = join(dir, 'cache.sqlite')
    const sampleFile = join(dir, 'page.png')
    await writeFile(sampleFile, 'image-bytes-v1')

    const ctx1 = new Context()
    contexts.push(ctx1)
    await ctx1.plugin(MediaCache, { dbPath })

    let ocrCalls = 0
    const first = await ctx1.mediaCache.getOrComputeFile(sampleFile, 'ocr_text', 'ocr:v1', () => {
      ocrCalls += 1
      return Promise.resolve('Detected text v1')
    })
    expect(first).toBe('Detected text v1')
    expect(ocrCalls).toBe(1)

    // Same file + same pipeline version hits cache without invoking compute.
    const second = await ctx1.mediaCache.getOrComputeFile(sampleFile, 'ocr_text', 'ocr:v1', () => {
      ocrCalls += 1
      return Promise.resolve('should not run')
    })
    expect(second).toBe('Detected text v1')
    expect(ocrCalls).toBe(1)

    // Changing pipeline version misses and recomputes.
    const upgraded = await ctx1.mediaCache.getOrComputeFile(sampleFile, 'ocr_text', 'ocr:v2', () => {
      ocrCalls += 1
      return Promise.resolve('Detected text v2')
    })
    expect(upgraded).toBe('Detected text v2')
    expect(ocrCalls).toBe(2)

    await ctx1.fiber.dispose()
    contexts.pop()

    // Re-opening SQLite on a fresh Context still serves cached OCR without recomputing.
    const ctx2 = new Context()
    contexts.push(ctx2)
    await ctx2.plugin(MediaCache, { dbPath })
    const afterRestart = await ctx2.mediaCache.getOrComputeFile(sampleFile, 'ocr_text', 'ocr:v1', () => {
      ocrCalls += 1
      return Promise.resolve('recomputed')
    })
    expect(afterRestart).toBe('Detected text v1')
    expect(ocrCalls).toBe(2)

    // Modifying file bytes changes the content hash and causes a cache miss.
    await writeFile(sampleFile, 'image-bytes-v2')
    const modified = await ctx2.mediaCache.getOrComputeFile(sampleFile, 'ocr_text', 'ocr:v1', () => {
      ocrCalls += 1
      return Promise.resolve('Detected new file')
    })
    expect(modified).toBe('Detected new file')
    expect(ocrCalls).toBe(3)
  })

  it('lazy-loads node:sqlite on first access, evicts true LRU even within the same millisecond, and disposes cleanly', async () => {
    // Source must not have a top-level runtime import of node:sqlite.
    const source = await readFile(resolve(import.meta.dirname, '../src/index.ts'), 'utf8')
    expect(source).not.toMatch(/^\s*import\s+(?!type\b).*['"]node:sqlite['"]/mu)

    const dir = await tempDir('dsh-media-cache-lru-')
    const dbPath = join(dir, 'lazy.sqlite')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MediaCache, { dbPath, maxEntries: 10 })

    // DB file is not created until first read or write.
    await expect(access(dbPath)).rejects.toMatchObject({ code: 'ENOENT' })

    // Fill to capacity (10 entries) in a tight loop (typically within the same millisecond).
    for (let i = 0; i < 10; i += 1) {
      await ctx.mediaCache.set(`sha256:k${i}`, 'ocr_text', 'v1', `val-${i}`)
    }
    // Touch k0 so it becomes the most recently accessed entry; k1 is now the true LRU entry.
    expect(await ctx.mediaCache.get<string>('sha256:k0', 'ocr_text', 'v1')).toBe('val-0')

    // Inserting k10 must evict k1, NOT k0!
    await ctx.mediaCache.set('sha256:k10', 'ocr_text', 'v1', 'val-10')
    expect(await ctx.mediaCache.get<string>('sha256:k0', 'ocr_text', 'v1')).toBe('val-0')
    expect(await ctx.mediaCache.get<string>('sha256:k1', 'ocr_text', 'v1')).toBeUndefined()
    expect(await ctx.mediaCache.get<string>('sha256:k10', 'ocr_text', 'v1')).toBe('val-10')

    // Concurrent misses for the same key coalesce into one compute call.
    let computeCalls = 0
    const [a, b] = await Promise.all([
      ctx.mediaCache.getOrCompute('sha256:coalesce', 'image_description', 'v1', async () => {
        computeCalls += 1
        await Promise.resolve()
        return 'shared-result'
      }),
      ctx.mediaCache.getOrCompute('sha256:coalesce', 'image_description', 'v1', () => {
        computeCalls += 1
        return Promise.resolve('duplicate')
      }),
    ])
    expect(a).toBe('shared-result')
    expect(b).toBe('shared-result')
    expect(computeCalls).toBe(1)

    // Corrupt cached JSON is evicted cleanly on read and triggers a fresh recompute.
    const sqlite = await import('node:sqlite')
    const rawDb = new sqlite.DatabaseSync(dbPath)
    rawDb.prepare(
      'INSERT INTO media_cache (content_hash, kind, pipeline_version, payload, created_at, last_accessed_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('sha256:corrupt', 'ocr_text', 'v1', '{not valid json', 1, 1)
    // Corrupt non-string payload (BLOB) is also evicted cleanly on read without crashing.
    rawDb.prepare(
      'INSERT INTO media_cache (content_hash, kind, pipeline_version, payload, created_at, last_accessed_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('sha256:corrupt-blob', 'ocr_text', 'v1', new Uint8Array([0xff, 0x00, 0xfe]), 1, 1)
    rawDb.close()
    expect(await ctx.mediaCache.get('sha256:corrupt', 'ocr_text', 'v1')).toBeUndefined()
    expect(await ctx.mediaCache.get('sha256:corrupt-blob', 'ocr_text', 'v1')).toBeUndefined()

    // Non-serializable object (`toJSON` returning undefined) is skipped cleanly without SQLite NOT NULL failure.
    await ctx.mediaCache.set('sha256:unserializable', 'ocr_text', 'v1', { toJSON: () => undefined })
    expect(await ctx.mediaCache.get('sha256:unserializable', 'ocr_text', 'v1')).toBeUndefined()

    // Cordis disposal closes SQLite so further access rejects and the DB file can be deleted cleanly.
    const cache = ctx.mediaCache
    await ctx.fiber.dispose()
    contexts.pop()
    await expect(cache.get('sha256:k0', 'ocr_text', 'v1')).rejects.toThrow(/disposed/)
    await rm(dbPath, { force: true })
  })

  it('survives disposal mid-query without crashing or leaking SQLite handles, and supports two concurrent Hosts on one DB', async () => {
    const dir = await tempDir('dsh-media-cache-lifecycle-')
    const dbPath = join(dir, 'shared.sqlite')

    // 1. Two separate Cordis Host instances reading/writing the SAME SQLite file concurrently.
    const hostA = new Context()
    const hostB = new Context()
    contexts.push(hostA, hostB)
    await hostA.plugin(MediaCache, { dbPath, maxEntries: 100 })
    await hostB.plugin(MediaCache, { dbPath, maxEntries: 100 })

    await Promise.all([
      ...Array.from({ length: 15 }, (_, i) => hostA.mediaCache.set(`sha256:a${i}`, 'ocr_text', 'v1', `A-${i}`)),
      ...Array.from({ length: 15 }, (_, i) => hostB.mediaCache.set(`sha256:b${i}`, 'image_description', 'v1', `B-${i}`)),
    ])
    expect(await hostA.mediaCache.get<string>('sha256:b14', 'image_description', 'v1')).toBe('B-14')
    expect(await hostB.mediaCache.get<string>('sha256:a14', 'ocr_text', 'v1')).toBe('A-14')

    await hostA.fiber.dispose()
    await hostB.fiber.dispose()
    contexts.splice(contexts.length - 2, 2)

    // 2. Disposal mid-query while getOrCompute's compute() is running resolves cleanly and leaks zero handles.
    const midCtx = new Context()
    contexts.push(midCtx)
    await midCtx.plugin(MediaCache, { dbPath })
    const gate = Promise.withResolvers<string>()
    const started = Promise.withResolvers<undefined>()
    const inFlight = midCtx.mediaCache.getOrCompute('sha256:mid-dispose', 'audio_transcript', 'v1', async () => {
      started.resolve(undefined)
      return await gate.promise
    })
    await started.promise
    await midCtx.fiber.dispose()
    contexts.pop()
    gate.resolve('computed-during-shutdown')
    expect(await inFlight).toBe('computed-during-shutdown')

    // DB file and WAL files can be deleted immediately on Windows (proving zero leaked SQLite handles).
    await rm(dbPath, { force: true })
    await rm(`${dbPath}-wal`, { force: true })
    await rm(`${dbPath}-shm`, { force: true })
  })

  it('enforces a UTF-8 byte budget alongside the row limit and skips oversized payloads', async () => {
    const dir = await tempDir('dsh-media-cache-bytes-')
    const dbPath = join(dir, 'bytes.sqlite')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MediaCache, { dbPath, maxEntries: 100, maxBytes: 1024 })

    // Each JSON string payload is 402 bytes. Touching the first makes the second the LRU row.
    const value = 'a'.repeat(400)
    await ctx.mediaCache.set('sha256:a', 'ocr_text', 'v1', value)
    await ctx.mediaCache.set('sha256:b', 'ocr_text', 'v1', value)
    expect(await ctx.mediaCache.get<string>('sha256:a', 'ocr_text', 'v1')).toBe(value)
    await ctx.mediaCache.set('sha256:c', 'ocr_text', 'v1', value)
    expect(await ctx.mediaCache.get<string>('sha256:a', 'ocr_text', 'v1')).toBe(value)
    expect(await ctx.mediaCache.get<string>('sha256:b', 'ocr_text', 'v1')).toBeUndefined()
    expect(await ctx.mediaCache.get<string>('sha256:c', 'ocr_text', 'v1')).toBe(value)

    // Byte accounting is UTF-8: two 200-character strings of U+6F22 are 1204 bytes, over the 1024-byte budget.
    const wide = '\u6f22'.repeat(200)
    await ctx.mediaCache.set('sha256:w1', 'image_description', 'v1', wide)
    await ctx.mediaCache.set('sha256:w2', 'image_description', 'v1', wide)
    expect(await ctx.mediaCache.get<string>('sha256:w1', 'image_description', 'v1')).toBeUndefined()
    expect(await ctx.mediaCache.get<string>('sha256:w2', 'image_description', 'v1')).toBe(wide)

    // A payload larger than the whole budget is not stored and removes an older value under the same key.
    await ctx.mediaCache.set('sha256:oversized', 'audio_transcript', 'v1', 'small')
    expect(await ctx.mediaCache.get<string>('sha256:oversized', 'audio_transcript', 'v1')).toBe('small')
    await ctx.mediaCache.set('sha256:oversized', 'audio_transcript', 'v1', 'x'.repeat(1100))
    expect(await ctx.mediaCache.get<string>('sha256:oversized', 'audio_transcript', 'v1')).toBeUndefined()
  })
})

describe('MediaCache integration with llm-vision-bridge and read_audio', () => {
  it('calls the vision model once when the same image is described twice across separate hosts', async () => {
    const dir = await tempDir('dsh-media-cache-vision-')
    const dbPath = join(dir, 'media.sqlite')
    const imageRef: ImageAttachmentRef = {
      attachmentId: brandString<AttachmentId>('sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
      mediaType: 'image/png',
      bytes: 128,
      width: 640,
      height: 480,
    }

    let visionCalls = 0
    class CountingVisionAdapter extends LlmAdapter {
      override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
        return Promise.resolve([
          { provider, id: 'vision-1', name: 'Vision', inputModalities: ['text', 'image'] },
          { provider, id: 'text-1', name: 'Text', inputModalities: ['text'] },
        ])
      }

      override resolveModel(provider: string, model: string) {
        return Promise.resolve({
          provider,
          id: model,
          name: model,
          inputModalities: model === 'vision-1' ? (['text', 'image'] as const) : (['text'] as const),
        })
      }

      override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        if (options.model === 'vision-1') {
          visionCalls += 1
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'A dashboard showing green status badges.' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'A dashboard showing green status badges.' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        const sent = JSON.stringify(options.messages)
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: sent }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: sent } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }

    const runOnce = async (): Promise<string> => {
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(MediaCache, { dbPath })
      await ctx.plugin(LlmRuntime)
      ctx.llm.registerAdapter(['mock'], new CountingVisionAdapter())
      await ctx.plugin(VisionBridge, {
        provider: 'mock',
        model: 'vision-1',
        autoSelect: false,
        maxTokens: 256,
        ocr: false,
        descriptionDir: 'off',
      })
      let out = ''
      for await (const chunk of ctx.llm.stream({
        provider: 'mock',
        model: 'text-1',
        messages: [{ role: 'user', content: [{ type: 'image', attachment: imageRef }] }],
      })) {
        if (chunk.type === 'text-delta') out += chunk.text
      }
      await ctx.fiber.dispose()
      contexts.pop()
      return out
    }

    const first = await runOnce()
    const second = await runOnce()
    expect(first).toContain('A dashboard showing green status badges.')
    expect(second).toContain('A dashboard showing green status badges.')
    expect(visionCalls).toBe(1)
  })

  it('calls OCR once across separate hosts for the same image and recomputes when image bytes change', async () => {
    const dir = await tempDir('dsh-media-cache-ocr-')
    const dbPath = join(dir, 'media.sqlite')
    const home = join(dir, 'home')

    // Minimal valid 1x1 PNGs with distinct bytes so LocalAttachmentStore saves them under distinct sha256 hashes.
    const png1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      'base64',
    )
    const png2 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    )

    class TextOnlyAdapter extends LlmAdapter {
      override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
        return Promise.resolve([{ provider, id: 'text-1', name: 'Text', inputModalities: ['text'] }])
      }

      override resolveModel(provider: string, model: string) {
        return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'] as const })
      }

      override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        const sent = JSON.stringify(options.messages)
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: sent }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: sent } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }

    let ocrInvocations = 0
    const runOcrHost = async (pngBytes: Buffer, label: string): Promise<string> => {
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(MediaCache, { dbPath })
      await ctx.plugin(LocalAttachmentStore, { dshHome: home })
      await ctx.plugin(LlmRuntime)
      ctx.llm.registerAdapter(['mock'], new TextOnlyAdapter())
      const fiber = ctx.plugin({
        name: 'vision-bridge-ocr-test',
        inject: VisionBridge.inject,
        apply: (inner) => {
          VisionBridge.apply(inner, {
            provider: { get: () => '' },
            model: { get: () => '' },
            autoSelect: { get: () => false },
            maxTokens: 256,
            ocr: { get: () => true },
            descriptionDir: 'off',
          }, {
            recognizeText: () => {
              ocrInvocations += 1
              return Promise.resolve(`OCR:${label}`)
            },
          })
        },
      })
      await fiber.await()
      const ref = await ctx.get('attachments')!.saveImage({ data: pngBytes, mediaType: 'image/png', name: `${label}.png` })
      let out = ''
      for await (const chunk of ctx.llm.stream({
        provider: 'mock',
        model: 'text-1',
        messages: [{ role: 'user', content: [{ type: 'image', attachment: ref }] }],
      })) {
        if (chunk.type === 'text-delta') out += chunk.text
      }
      await ctx.fiber.dispose()
      contexts.pop()
      return out
    }

    const hit1 = await runOcrHost(png1, 'first-image')
    const hit2 = await runOcrHost(png1, 'should-not-run')
    expect(hit1).toContain('OCR:first-image')
    expect(hit2).toContain('OCR:first-image')
    expect(ocrInvocations).toBe(1)

    // Different image bytes produce a different content hash and miss the OCR cache.
    const miss = await runOcrHost(png2, 'second-image')
    expect(miss).toContain('OCR:second-image')
    expect(ocrInvocations).toBe(2)
  })

  it('calls the audio recognizer once when read_audio reads the same WAV file twice', async () => {
    const dir = await tempDir('dsh-media-cache-audio-')
    const dbPath = join(dir, 'media.sqlite')
    const wavPath = join(dir, 'memo.wav')
    const samples = new Float32Array(TARGET_SAMPLE_RATE)
    for (let i = 1600; i < 12000; i += 1) {
      samples[i] = 0.4 * Math.sin(2 * Math.PI * 440 * (i / TARGET_SAMPLE_RATE))
    }
    const wavBytes = encodePcm16Wav(samples, TARGET_SAMPLE_RATE)
    await writeFile(wavPath, wavBytes)

    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MediaCache, { dbPath })
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LocalFileSystem)
    await ctx.plugin(WorkingDirectory)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)

    let recognizerCalls = 0
    let activeWavBytes = wavBytes
    ToolAudio.apply(ctx, {
      ffmpegPath: 'ffmpeg',
      timeoutSeconds: 30,
      chunkSeconds: 25,
      language: 'en',
      modelDir: join(dir, 'models'),
    }, {
      run: async (_file, args) => {
        const out = args.at(-1)
        if (out === undefined) throw new Error('missing wav output')
        await writeFile(out, activeWavBytes)
        return { stdout: '', stderr: '' }
      },
      vad: { detect: (pcm, sr) => detectEnergySpeechIntervals(pcm, sr) },
      recognizer: {
        recognize: () => {
          recognizerCalls += 1
          return `cached voice memo #${recognizerCalls}`
        },
      },
    })

    const r1 = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('audio-cache-1'),
      name: 'read_audio',
      arguments: { file_path: wavPath },
    })
    const r2 = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('audio-cache-2'),
      name: 'read_audio',
      arguments: { file_path: wavPath },
    })
    expect(r1.isError).toBe(false)
    expect(r2.isError).toBe(false)
    expect(recognizerCalls).toBe(1)
    expect((r2.value as Partial<ToolAudio.AudioReadValue>).text).toBe('cached voice memo #1')

    // Changing language changes the cache pipeline key and triggers a miss.
    const rLang = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('audio-cache-3'),
      name: 'read_audio',
      arguments: { file_path: wavPath, language: 'fr' },
    })
    expect(rLang.isError).toBe(false)
    expect(recognizerCalls).toBe(2)

    // Changing file bytes changes the content hash and triggers a miss.
    const samples2 = new Float32Array(TARGET_SAMPLE_RATE)
    for (let i = 1600; i < 12000; i += 1) {
      samples2[i] = 0.5 * Math.sin(2 * Math.PI * 880 * (i / TARGET_SAMPLE_RATE))
    }
    activeWavBytes = encodePcm16Wav(samples2, TARGET_SAMPLE_RATE)
    await writeFile(wavPath, activeWavBytes)
    const rModified = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('audio-cache-4'),
      name: 'read_audio',
      arguments: { file_path: wavPath },
    })
    expect(rModified.isError).toBe(false)
    expect(recognizerCalls).toBe(3)
    expect((rModified.value as Partial<ToolAudio.AudioReadValue>).text).toBe('cached voice memo #3')
  })

  const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0

  it.skipIf(!hasFfmpeg)('persists real FFmpeg read_audio transcripts across two separate Cordis Hosts on the same SQLite DB', async () => {
    const dir = await tempDir('dsh-media-cache-audio-hosts-')
    const dbPath = join(dir, 'audio-hosts.sqlite')
    const mp3Path = join(dir, 'clip.mp3')
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2',
      '-c:a', 'libmp3lame', '-b:a', '128k', mp3Path,
    ], { windowsHide: true })

    let recognizerCalls = 0
    const runAudioHost = async (callId: string, args: Record<string, unknown>) => {
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(MediaCache, { dbPath })
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(LocalFileSystem)
      await ctx.plugin(WorkingDirectory)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ToolAudio.apply(ctx, {
        ffmpegPath: 'ffmpeg',
        timeoutSeconds: 30,
        chunkSeconds: 25,
        language: '',
        modelDir: join(dir, 'models'),
      }, {
        // Real FFmpeg decode (no `run` seam), real energy VAD, faked recognizer.
        vad: { detect: (pcm, sr) => detectEnergySpeechIntervals(pcm, sr) },
        recognizer: {
          recognize: () => {
            recognizerCalls += 1
            return `persistent transcript #${recognizerCalls}`
          },
        },
      })
      const out = await executeToolFixture(ctx, {
        signal: new AbortController().signal,
        callId: brandString<ToolCallId>(callId),
        name: 'read_audio',
        arguments: args,
      })
      await ctx.fiber.dispose()
      contexts.pop()
      return out
    }

    const host1 = await runAudioHost('host-audio-1', { file_path: mp3Path })
    expect(host1.isError).toBe(false)
    expect(recognizerCalls).toBe(1)

    // Host 2 opens the same SQLite file and gets the cached transcript without invoking FFmpeg/recognizer again.
    const host2 = await runAudioHost('host-audio-2', { file_path: mp3Path })
    expect(host2.isError).toBe(false)
    expect(recognizerCalls).toBe(1)
    expect((host2.value as Partial<ToolAudio.AudioReadValue>).text).toBe('persistent transcript #1')

    // Re-encoding with different frequency changes file bytes -> cache miss -> recomputes cleanly.
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100:duration=2',
      '-c:a', 'libmp3lame', '-b:a', '128k', mp3Path,
    ], { windowsHide: true })
    const host3 = await runAudioHost('host-audio-3', { file_path: mp3Path })
    expect(host3.isError).toBe(false)
    expect(recognizerCalls).toBe(2)
    expect((host3.value as Partial<ToolAudio.AudioReadValue>).text).toBe('persistent transcript #2')
  })
})
