/**
 * Host tests for `@hackdevcode/dsh-text-to-speech-kokoro` and offline voice wiring in `web-app`:
 * pinned Apache-2.0 SHA-256 download/verification, PCM streaming synthesis without any DeepSeek
 * account, offline speech-to-text readiness without an account, and `web-app` bundle mount assertions.
 */

import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import SpeechToText, { type SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text'
import TextToSpeech, { SpeechSynthesisError } from '@hackdevcode/dsh-text-to-speech'
import {
  ensureKokoroModel,
  float32ToPcm16le,
  KOKORO_EN_V019_ARCHIVE,
  KOKORO_EN_VOICES,
  KOKORO_SAMPLE_RATE,
  validateArchiveEntries,
  type PinnedKokoroArchive,
} from '../src/index.ts'
import * as KokoroTts from '../src/index.ts'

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

async function writeMinimalKokoroTree(destinationDir: string, directory: string): Promise<void> {
  const target = join(destinationDir, directory)
  await mkdir(join(target, 'espeak-ng-data'), { recursive: true })
  await writeFile(join(target, 'model.onnx'), 'model')
  await writeFile(join(target, 'voices.bin'), 'voices')
  await writeFile(join(target, 'tokens.txt'), 'tokens')
}

describe('Kokoro Apache-2.0 archive verification', () => {
  it('declares an Apache-2.0 pinned SHA-256 archive', () => {
    expect(KOKORO_EN_V019_ARCHIVE.license).toBe('Apache-2.0')
    expect(KOKORO_EN_V019_ARCHIVE.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(KOKORO_EN_V019_ARCHIVE.url).toContain('kokoro-en-v0_19.tar.bz2')
  })

  it('downloads and verifies SHA-256 on first use, caches afterwards, and rejects checksum mismatches', async () => {
    const dataRoot = await tempDir('dsh-kokoro-ok-')
    const archiveBytes = new TextEncoder().encode('fake-kokoro-tar-bz2-payload')
    const archive: PinnedKokoroArchive = {
      name: 'kokoro-test.tar.bz2',
      directory: 'kokoro-test',
      url: 'https://example.invalid/kokoro-test.tar.bz2',
      bytes: archiveBytes.byteLength,
      sha256: createHash('sha256').update(archiveBytes).digest('hex'),
      license: 'Apache-2.0',
    }

    let downloads = 0
    const fetchFn: typeof fetch = () => {
      downloads += 1
      return Promise.resolve(new Response(Buffer.from(archiveBytes), { status: 200 }))
    }
    const extractArchive = (_archivePath: string, destinationDir: string): Promise<void> =>
      writeMinimalKokoroTree(destinationDir, archive.directory)

    const first = await ensureKokoroModel(dataRoot, { archive, fetchFn, extractArchive })
    expect(downloads).toBe(1)
    expect(await readFile(first.model, 'utf8')).toBe('model')

    // Second call sees extracted files on disk and skips network download.
    await ensureKokoroModel(dataRoot, { archive, fetchFn, extractArchive })
    expect(downloads).toBe(1)

    // Tampered download fails closed with a checksum mismatch error and leaves no partial/staging files behind.
    const badRoot = await tempDir('dsh-kokoro-bad-')
    await expect(ensureKokoroModel(badRoot, {
      archive,
      fetchFn: () => Promise.resolve(new Response(Buffer.from('corrupt-bytes'), { status: 200 })),
      extractArchive,
    })).rejects.toThrow(/checksum mismatch/)
    expect(await readdir(badRoot)).toEqual([])

    // Incomplete extraction (missing espeak-ng-data) fails closed and leaves no partial directory behind.
    const incompleteRoot = await tempDir('dsh-kokoro-incomplete-')
    await expect(ensureKokoroModel(incompleteRoot, {
      archive,
      fetchFn,
      extractArchive: async (_archivePath, destinationDir) => {
        const target = join(destinationDir, archive.directory)
        await mkdir(target, { recursive: true })
        await writeFile(join(target, 'model.onnx'), 'model')
        await writeFile(join(target, 'voices.bin'), 'voices')
        await writeFile(join(target, 'tokens.txt'), 'tokens')
      },
    })).rejects.toBeInstanceOf(SpeechSynthesisError)
    expect(await readdir(incompleteRoot)).toEqual([])

    // Zero-byte cached model file is treated as incomplete and re-downloaded.
    await writeFile(first.model, '')
    const callsBeforeRepair = downloads
    await ensureKokoroModel(dataRoot, { archive, fetchFn, extractArchive })
    expect(downloads).toBe(callsBeforeRepair + 1)
    expect(await readFile(first.model, 'utf8')).toBe('model')
  })

  it('rejects path traversal entries and unsafe archive directory names', async () => {
    const dest = await tempDir('dsh-kokoro-zipslip-')
    expect(() => {
      validateArchiveEntries([
        'kokoro-en-v0_19/model.onnx',
        'kokoro-en-v0_19/espeak-ng-data/phontab',
      ], dest)
    }).not.toThrow()

    for (const malicious of [
      '../escape.txt',
      'kokoro-en-v0_19/../../outside.txt',
      '/etc/passwd',
      '\\Windows\\System32\\evil.dll',
      'C:\\evil.txt',
      'kokoro\\..\\..\\escape.txt',
      'kokoro/bad\0name',
    ]) {
      expect(() => { validateArchiveEntries([malicious], dest) }, malicious).toThrow(SpeechSynthesisError)
    }

    await expect(ensureKokoroModel(dest, {
      archive: { ...KOKORO_EN_V019_ARCHIVE, directory: '../escape' },
    })).rejects.toBeInstanceOf(SpeechSynthesisError)
  })

  const hasTar = spawnSync('tar', ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0

  it.skipIf(!hasTar)('verifies SHA-256 and extracts a real tar.bz2 archive via default tar extractor', async () => {
    const work = await tempDir('dsh-kokoro-tar-')
    const srcRoot = join(work, 'src')
    const modelDir = join(srcRoot, 'kokoro-real')
    await mkdir(join(modelDir, 'espeak-ng-data', 'nested'), { recursive: true })
    await writeFile(join(modelDir, 'model.onnx'), 'real-onnx-payload')
    await writeFile(join(modelDir, 'voices.bin'), 'real-voices-payload')
    await writeFile(join(modelDir, 'tokens.txt'), 'real-tokens-payload')
    await writeFile(join(modelDir, 'espeak-ng-data', 'nested', 'phontab'), 'phoneme-table')

    const archivePath = join(work, 'kokoro-real.tar.bz2')
    // Named relative to its folder: Git for Windows' GNU tar reads `C:` in an absolute -f path as a remote host.
    execFileSync('tar', ['-cjf', basename(archivePath), '-C', srcRoot, 'kokoro-real'], { cwd: dirname(archivePath), windowsHide: true })
    const archiveBytes = await readFile(archivePath)
    const archive: PinnedKokoroArchive = {
      name: 'kokoro-real.tar.bz2',
      directory: 'kokoro-real',
      url: 'https://example.invalid/kokoro-real.tar.bz2',
      bytes: archiveBytes.byteLength,
      sha256: createHash('sha256').update(archiveBytes).digest('hex'),
      license: 'Apache-2.0',
    }

    const dataRoot = join(work, 'cache')
    const paths = await ensureKokoroModel(dataRoot, {
      archive,
      fetchFn: () => Promise.resolve(new Response(Buffer.from(archiveBytes), { status: 200 })),
    })
    expect(await readFile(paths.model, 'utf8')).toBe('real-onnx-payload')
    expect(await readFile(join(paths.dataDir, 'nested', 'phontab'), 'utf8')).toBe('phoneme-table')
    // No temporary part or staging directories remain in dataRoot.
    expect(await readdir(dataRoot)).toEqual(['kokoro-real'])
  })

  it('rejects nested symbolic links inside espeak-ng-data during staged extraction', async () => {
    const dataRoot = await tempDir('dsh-kokoro-symlink-')
    const outsideFile = join(dataRoot, 'outside-secret.txt')
    await writeFile(outsideFile, 'do-not-read')

    const archiveBytes = new TextEncoder().encode('fake-symlink-archive')
    const archive: PinnedKokoroArchive = {
      name: 'kokoro-link.tar.bz2',
      directory: 'kokoro-link',
      url: 'https://example.invalid/kokoro-link.tar.bz2',
      bytes: archiveBytes.byteLength,
      sha256: createHash('sha256').update(archiveBytes).digest('hex'),
      license: 'Apache-2.0',
    }

    let symlinkPermitted = true
    const attempt = ensureKokoroModel(join(dataRoot, 'cache'), {
      archive,
      fetchFn: () => Promise.resolve(new Response(Buffer.from(archiveBytes), { status: 200 })),
      extractArchive: async (_archivePath, destinationDir) => {
        const target = join(destinationDir, archive.directory)
        await mkdir(join(target, 'espeak-ng-data'), { recursive: true })
        await writeFile(join(target, 'model.onnx'), 'model')
        await writeFile(join(target, 'voices.bin'), 'voices')
        await writeFile(join(target, 'tokens.txt'), 'tokens')
        try {
          await symlink(outsideFile, join(target, 'espeak-ng-data', 'escape-link'))
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EPERM') {
            symlinkPermitted = false
            return
          }
          throw error
        }
      },
    })
    if (symlinkPermitted) {
      await expect(attempt).rejects.toMatchObject({ code: 'service-unavailable' })
    } else {
      await attempt
    }
  })
})

describe('local Kokoro TTS and offline voice with no DeepSeek account', () => {
  it('registers kokoro-local as ready and streams 24 kHz pcm-s16le without any account service', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(TextToSpeech, { defaultProvider: 'kokoro-local' })

    const calls: { text: string; sid: number; speed: number }[] = []
    const fiber = ctx.plugin({
      name: 'kokoro-test-provider',
      inject: KokoroTts.inject,
      apply: (inner) => {
        KokoroTts.apply(inner, { providerId: 'kokoro-local', threads: 2, speed: 1.0 }, {
          synthesizer: {
            generate(request) {
              calls.push(request)
              const samples = new Float32Array(KOKORO_SAMPLE_RATE / 2)
              samples.fill(0.25)
              return { samples, sampleRate: KOKORO_SAMPLE_RATE }
            },
          },
        })
      },
    })
    await fiber.await()

    const snapshot = ctx.textToSpeech.snapshot()
    expect(snapshot.selected).toBe('kokoro-local')
    expect(snapshot.providers[0]?.availability).toEqual({ phase: 'ready' })
    expect(snapshot.providers[0]?.location).toBe('host-local')
    expect(snapshot.providers[0]?.voices).toEqual(KOKORO_EN_VOICES)

    const spec = ctx.textToSpeech.resolve({ text: 'Hello offline world.', voice: 'am_adam' })
    const chunks: Uint8Array[] = []
    for await (const chunk of spec.provider.synthesize({ text: spec.text, voice: spec.voice }, new AbortController().signal)) {
      chunks.push(chunk)
    }
    expect(calls).toEqual([{ text: 'Hello offline world.', sid: KOKORO_EN_VOICES.indexOf('am_adam'), speed: 1.0 }])
    const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
    expect(totalBytes).toBe(KOKORO_SAMPLE_RATE) // 0.5s * 24000 samples * 2 bytes/sample
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every(chunk => chunk.byteLength % 2 === 0)).toBe(true)
    expect(float32ToPcm16le(new Float32Array([0, 0.5, -0.5])).byteLength).toBe(6)

    // Voice validation: TextToSpeech.resolve and direct provider.synthesize reject unknown voices.
    expect(() => ctx.textToSpeech.resolve({ text: 'Hello', voice: 'no_such_voice' })).toThrow(/offers no voice/)
    await expect(async () => {
      for await (const _chunk of spec.provider.synthesize({ text: 'Hello', voice: 'no_such_voice' }, new AbortController().signal)) {
        // unreachable
      }
    }).rejects.toMatchObject({ code: 'text-rejected' })

    // Mid-stream cancellation stops chunk iteration cleanly.
    const abortController = new AbortController()
    let seenBeforeAbort = 0
    await expect(async () => {
      for await (const _chunk of spec.provider.synthesize({ text: 'Cancel mid-stream', voice: 'af' }, abortController.signal)) {
        seenBeforeAbort += 1
        abortController.abort(new DOMException('stopped', 'AbortError'))
      }
    }).rejects.toMatchObject({ name: 'AbortError' })
    expect(seenBeforeAbort).toBe(1)

    // Long-text boundary: 5000 chars succeeds; 5001 chars rejects with text-rejected;
    // whitespace-only text yields 0 chunks without invoking generate().
    const callsBeforeLimits = calls.length
    const maxText = 'a'.repeat(5_000)
    const maxSpec = ctx.textToSpeech.resolve({ text: maxText, voice: 'af_bella' })
    let maxBytes = 0
    for await (const chunk of maxSpec.provider.synthesize({ text: maxSpec.text, voice: maxSpec.voice }, new AbortController().signal)) {
      maxBytes += chunk.byteLength
    }
    expect(maxBytes).toBe(KOKORO_SAMPLE_RATE)
    expect(calls.length).toBe(callsBeforeLimits + 1)

    expect(() => ctx.textToSpeech.resolve({ text: 'a'.repeat(5_001), voice: 'af' })).toThrow(/at most 5000/)
    await expect(async () => {
      for await (const _chunk of spec.provider.synthesize({ text: 'a'.repeat(5_001), voice: 'af' }, new AbortController().signal)) {
        // unreachable
      }
    }).rejects.toMatchObject({ code: 'text-rejected' })

    const blankChunks: Uint8Array[] = []
    for await (const chunk of spec.provider.synthesize({ text: '   \n\t  ', voice: 'af' }, new AbortController().signal)) {
      blankChunks.push(chunk)
    }
    expect(blankChunks).toEqual([])
    expect(calls.length).toBe(callsBeforeLimits + 1)
  })

  it('recovers cleanly when one concurrent caller aborts model preparation while another continues', async () => {
    const dataRoot = await tempDir('dsh-kokoro-race-')
    const archiveBytes = new TextEncoder().encode('race-kokoro-archive')
    const archive: PinnedKokoroArchive = {
      name: 'kokoro-race.tar.bz2',
      directory: 'kokoro-race',
      url: 'https://example.invalid/kokoro-race.tar.bz2',
      bytes: archiveBytes.byteLength,
      sha256: createHash('sha256').update(archiveBytes).digest('hex'),
      license: 'Apache-2.0',
    }
    const extractArchive = (_archivePath: string, destinationDir: string): Promise<void> =>
      writeMinimalKokoroTree(destinationDir, archive.directory)

    const firstStarted = Promise.withResolvers<undefined>()
    const fetchFn: typeof fetch = (_input, init) => {
      if (init?.signal !== undefined) {
        firstStarted.resolve(undefined)
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('caller 1 aborted', 'AbortError'))
          }, { once: true })
        })
      }
      return Promise.resolve(new Response(Buffer.from(archiveBytes), { status: 200 }))
    }

    const ctrl1 = new AbortController()
    const p1 = ensureKokoroModel(dataRoot, { archive, fetchFn, extractArchive, signal: ctrl1.signal })
    await firstStarted.promise
    const p2 = ensureKokoroModel(dataRoot, { archive, fetchFn, extractArchive })
    await new Promise<void>((resolveNow) => { setImmediate(resolveNow) })
    ctrl1.abort(new DOMException('caller 1 aborted', 'AbortError'))
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' })
    const paths = await p2
    expect(await readFile(paths.model, 'utf8')).toBe('model')
  })

  it('goes on downloading after a reply gave up, and tells how far the voice is', async () => {
    const dataRoot = await tempDir('dsh-kokoro-keep-')
    const bytes = new TextEncoder().encode('kept-kokoro-archive')
    const archive: PinnedKokoroArchive = {
      name: 'kokoro-keep.tar.bz2', directory: 'kokoro-keep', url: 'https://example.invalid/kokoro-keep.tar.bz2',
      bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'), license: 'Apache-2.0',
    }
    const arrive = Promise.withResolvers<Response>()
    const extracted = Promise.withResolvers<undefined>()
    let requests = 0
    const ctx = new Context()
    contexts.push(ctx)
    const tts = new TextToSpeech(ctx, TextToSpeech.Config({ defaultProvider: 'kokoro-local' }))
    KokoroTts.apply(ctx, KokoroTts.Config({ dataRoot }), {
      archive,
      fetchFn: () => {
        requests += 1
        return arrive.promise
      },
      extractArchive: async (_path, destination) => {
        await writeMinimalKokoroTree(destination, archive.directory)
        extracted.resolve(undefined)
      },
    })
    const spec = tts.resolve({ text: 'Hello' })
    const reply = new AbortController()
    const heard = (async () => { for await (const _chunk of tts.synthesize(spec, reply.signal)) { /* nothing plays yet */ } })()
    await expect.poll(() => tts.voiceState(spec.provider.info.id, spec.voice)).toBe('downloading')
    reply.abort(new Error('gave no audio in time'))
    await expect(heard).rejects.toThrow('gave no audio in time')
    expect(tts.voiceState(spec.provider.info.id, spec.voice)).toBe('downloading')
    arrive.resolve(new Response(Buffer.from(bytes), { status: 200 }))
    await extracted.promise
    await expect.poll(async () => await readdir(dataRoot)).toEqual(['kokoro-keep'])
    expect(requests).toBe(1)
  })

  it('keeps a verified archive that could not be unpacked, and does not download it again', async () => {
    const dataRoot = await tempDir('dsh-kokoro-full-disk-')
    const bytes = new TextEncoder().encode('verified-kokoro-archive')
    const archive: PinnedKokoroArchive = {
      name: 'kokoro-full.tar.bz2', directory: 'kokoro-full', url: 'https://example.invalid/kokoro-full.tar.bz2',
      bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'), license: 'Apache-2.0',
    }
    let requests = 0
    const fetchFn: typeof fetch = async () => {
      requests += 1
      return new Response(Buffer.from(bytes), { status: 200 })
    }
    await expect(ensureKokoroModel(dataRoot, { archive, fetchFn, extractArchive: async () => { throw new Error('disk full') } }))
      .rejects.toThrow('disk full')
    await ensureKokoroModel(dataRoot, {
      archive, fetchFn, extractArchive: (_path, destination) => writeMinimalKokoroTree(destination, archive.directory),
    })
    expect(requests).toBe(1)
    expect(await readdir(dataRoot)).toEqual(['kokoro-full'])
  })

  it('goes on with an interrupted download', async () => {
    const dataRoot = await tempDir('dsh-kokoro-resume-')
    const bytes = new TextEncoder().encode('0123456789'.repeat(10))
    const archive: PinnedKokoroArchive = {
      name: 'kokoro-resume.tar.bz2', directory: 'kokoro-resume', url: 'https://example.invalid/kokoro-resume.tar.bz2',
      bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'), license: 'Apache-2.0',
    }
    const partial = join(dataRoot, `${archive.name}.part-1-old`)
    await writeFile(partial, bytes.subarray(0, 40))
    await utimes(partial, new Date(0), new Date(0))
    const ranges: (string | null)[] = []
    const paths = await ensureKokoroModel(dataRoot, {
      archive,
      fetchFn: async (_input, init) => {
        ranges.push(new Headers(init?.headers).get('range'))
        return new Response(Buffer.from(bytes.subarray(40)), { status: 206 })
      },
      extractArchive: (_path, destination) => writeMinimalKokoroTree(destination, archive.directory),
    })
    expect(ranges).toEqual(['bytes=40-'])
    expect(await readFile(paths.model, 'utf8')).toBe('model')
    expect(await readdir(dataRoot)).toEqual(['kokoro-resume'])
  })

  it('selects local speech-to-text cleanly when no DeepSeek account is mounted', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SpeechToText, { defaultProvider: 'sensevoice-local', autoOrder: ['sensevoice-local'] })
    ctx.speechToText.register({
      info: { id: 'sensevoice-local' as SpeechProviderId, name: 'SenseVoiceSmall', location: 'host-local', languages: ['auto', 'en'] },
      transcribe: () => Promise.resolve({ text: 'offline voice dictation', audioSeconds: 1.0, inferenceSeconds: 0.1 }),
    })
    const snap = ctx.speechToText.snapshot()
    expect(snap.providers[0]?.preparation).toEqual({ phase: 'ready' })
    const resolved = ctx.speechToText.resolve({ audio: new Uint8Array(64), language: 'auto' })
    expect(resolved.provider.info.id).toBe('sensevoice-local')
    const out = await resolved.provider.transcribe({ audio: new Uint8Array(64), language: 'auto' }, new AbortController().signal)
    expect(out.text).toBe('offline voice dictation')
  })

  it('configures offline voice input and Kokoro read-aloud bundles without DeepSeek cloud providers', async () => {
    const repoRoot = resolve(import.meta.dirname, '../../../..')
    const webPatch = await readFile(join(repoRoot, 'packages/bundle/web-app/cordis.patch.yml'), 'utf8')
    expect(webPatch).not.toContain('speech-to-text-deepseek')
    expect(webPatch).not.toContain('text-to-speech-deepseek')

    // Read-aloud bundle mounts local offline Kokoro TTS with zero cloud providers.
    const readAloudPatch = await readFile(join(repoRoot, 'packages/experimental/read-aloud-bundle/cordis.patch.yml'), 'utf8')
    expect(readAloudPatch).toContain('defaultProvider: kokoro-local')
    expect(readAloudPatch).toContain('@hackdevcode/dsh-text-to-speech')
    expect(readAloudPatch).toContain('@hackdevcode/dsh-text-to-speech-kokoro')
    expect(readAloudPatch).toContain('@hackdevcode/dsh-read-aloud')
    expect(readAloudPatch).toContain('@hackdevcode/dsh-client-ui-read-aloud')
    expect(readAloudPatch).not.toContain('text-to-speech-deepseek')

    // Voice-input bundle defaults to local offline SenseVoice with zero cloud providers.
    const voiceInputPatch = await readFile(join(repoRoot, 'packages/experimental/voice-input-bundle/cordis.patch.yml'), 'utf8')
    expect(voiceInputPatch).toContain('defaultProvider: auto')
    expect(voiceInputPatch).toContain('autoOrder: [whisper-local]')
    expect(voiceInputPatch).toContain('@hackdevcode/dsh-experimental-speech-to-text')
    expect(voiceInputPatch).toContain('@hackdevcode/dsh-experimental-speech-to-text-sensevoice')
    expect(voiceInputPatch).toContain('@hackdevcode/dsh-experimental-api-speech-to-text')
    expect(voiceInputPatch).toContain('@hackdevcode/dsh-experimental-client-ui-voice-input')
    expect(voiceInputPatch).not.toContain('speech-to-text-deepseek')
  })
})
