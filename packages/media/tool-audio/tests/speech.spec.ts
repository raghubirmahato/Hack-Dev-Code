/** Tests for `create_speech`: who speaks, what is saved, and when the tool exists. */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import ToolRuntime from '@hackdevcode/dsh-tools'
import WorkingDirectory from '@hackdevcode/dsh-working-directory'
import { chooseVoice, parsePcm16Wav, registerSpeechTool, type SpeechService } from '../src/index.ts'
import * as ToolAudio from '../src/index.ts'

const HINDI = '\u0928\u092e\u0938\u094d\u0924\u0947'

interface Spec { readonly text: string; readonly voice?: string }

/** Two providers; every character lasts a tenth of a second. */
function speech(saved: Record<string, string> = {}): SpeechService<Spec> & { readonly said: Spec[] } {
  const said: Spec[] = []
  const provider = (id: string, voices: string[]): ReturnType<SpeechService['snapshot']>['providers'][number] => ({
    id, voices, voice: voices[0] ?? '', maxCharacters: 40, audio: { sampleRate: 1000 }, availability: { phase: 'ready' },
  })
  return {
    said,
    snapshot: () => ({
      providers: [provider('english', ['af_bella', 'bm_george']), provider('local', ['hi_IN-rohan', 'ne_NP-google'])],
      selected: 'english',
      voiceByLanguage: saved,
    }),
    resolve: request => ({ text: request.text, ...request.voice === undefined ? {} : { voice: request.voice } }),
    async* synthesize(spec) {
      said.push(spec)
      await Promise.resolve()
      yield new Uint8Array(spec.text.length * 200)
    },
  }
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean() })

async function host(): Promise<{ ctx: Context; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-speech-'))
  const ctx = new Context()
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }), () => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(WorkingDirectory)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  return { ctx, dir }
}

function call(ctx: Context, args: Record<string, unknown>): ReturnType<typeof executeToolFixture> {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal, callId: brandString<ToolCallId>('speak'), name: 'create_speech', arguments: args,
  })
}

describe('chooseVoice', () => {
  it('follows the named voice, the saved choice, then the language of the text', () => {
    expect(chooseVoice(speech(), 'Hello').voice).toBe('af_bella')
    expect(chooseVoice(speech(), HINDI).voice).toBe('hi_IN-rohan')
    expect(chooseVoice(speech(), HINDI, undefined, 'ne').voice).toBe('ne_NP-google')
    expect(chooseVoice(speech({ en: 'bm_george' }), 'Hello').voice).toBe('bm_george')
    expect(chooseVoice(speech(), 'Hello', 'bm_george').provider.id).toBe('english')
  })

  it('says which voices exist when none fits', () => {
    expect(() => chooseVoice(speech(), 'Hola', undefined, 'es')).toThrow(/No voice speaks "es".*af_bella/)
    expect(() => chooseVoice(speech(), 'Hello', 'nobody')).toThrow(/not offered.*af_bella/)
  })
})

describe('create_speech', () => {
  it('saves one WAV and says when each line starts and ends', async () => {
    const { ctx, dir } = await host()
    const service = speech()
    registerSpeechTool(ctx, service)
    const path = join(dir, 'voice.wav')
    const outcome = await call(ctx, { text: 'Ten chars.\n\n  Five.  ', file_path: path })
    expect(outcome.isError).toBe(false)
    expect(outcome.value).toMatchObject({
      seconds: 1.85, voice: 'af_bella', lines: [{ start: 0, end: 1, text: 'Ten chars.' }, { start: 1.35, end: 1.85, text: 'Five.' }],
    })
    const file = parsePcm16Wav(await readFile(path))
    expect(file.sampleRate).toBe(1000)
    expect(file.durationSeconds).toBeCloseTo(1.85, 3)
    expect(service.said.map(spec => spec.text)).toEqual(['Ten chars.', 'Five.'])
  })

  it('refuses an empty text, another file type and an over-long line before speaking', async () => {
    const { ctx, dir } = await host()
    const service = speech()
    registerSpeechTool(ctx, service)
    expect((await call(ctx, { text: ' \n ', file_path: join(dir, 'a.mp3') })).isError).toBe(true)
    expect((await call(ctx, { text: 'x'.repeat(41), file_path: join(dir, 'a.wav') })).isError).toBe(true)
    expect(service.said).toEqual([])
  })

  it('exists only while a speech service is mounted', async () => {
    const { ctx } = await host()
    await ctx.plugin(ToolAudio)
    expect(ctx.tools.get('read_audio')).toBeDefined()
    expect(ctx.tools.get('create_speech')).toBeUndefined()
    ;(ctx.provide as (name: string, value: unknown) => void)('textToSpeech', speech())
    await expect.poll(() => ctx.tools.get('create_speech')).toBeDefined()
  })
})
