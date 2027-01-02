/**
 * The model-facing `create_speech` tool speaks text with the mounted speech provider and stores it as a WAV file, so a
 * video, a presentation or an app can have a narrator.
 * @module @hackdevcode/dsh-tool-audio/speech
 */

import type { Context } from '@hackdevcode/cordis'
import type { FsTarget } from '@hackdevcode/dsh-fs'
import { defineTool, ToolArgsError } from '@hackdevcode/dsh-tools'
import { AudioError } from './error.ts'

/** The provider facts `create_speech` reads. */
interface SpeechProvider {
  readonly id: string
  readonly voices: readonly string[]
  readonly voice: string
  readonly maxCharacters: number
  readonly audio: { readonly sampleRate: number }
  readonly availability: { readonly phase: string }
}

/** The part of the optional `textToSpeech` service this tool uses; the service itself is an experimental plugin. */
export interface SpeechService<Spec = unknown> {
  snapshot(): {
    readonly providers: readonly SpeechProvider[]
    readonly selected: string
    readonly voiceByLanguage?: Readonly<Record<string, string>>
  }
  resolve(request: { text: string; voice?: string; providerId?: string }): Spec
  synthesize(spec: Spec, signal: AbortSignal): AsyncIterable<Uint8Array>
}

/** Structured output returned by `create_speech`. */
export interface SpeechValue {
  readonly path: string
  readonly seconds: number
  readonly voice: string
  readonly lines: readonly { readonly start: number; readonly end: number; readonly text: string }[]
}

/** Seconds of silence between two lines. */
const PAUSE = 0.35

/** English voice ids start with an accent and a gender, such as `af_bella`. */
const ENGLISH_VOICE = /^[ab][fm](_|$)|^en([_-]|$)/i

function speaks(voice: string, language: string): boolean {
  return language === 'en' ? ENGLISH_VOICE.test(voice) : [`${language}_`, `${language}-`].some(start => voice.toLowerCase().startsWith(start))
}

/**
 * Pick who speaks: the named voice, else the person's choice for the language, else any voice of that language.
 * @param service - mounted speech providers.
 * @param text - text to speak; Devanagari letters mean Hindi unless a language says otherwise.
 * @param voice - requested voice id.
 * @param language - requested ISO language code.
 * @returns the provider and its voice.
 */
export function chooseVoice(
  service: SpeechService, text: string, voice?: string, language?: string,
): { provider: SpeechProvider; voice: string } {
  const state = service.snapshot()
  const ready = state.providers.filter(provider => provider.availability.phase === 'ready')
  const all = ready.flatMap(provider => provider.voices.map(id => ({ provider, voice: id })))
  const wanted = (language ?? (/[\u0900-\u097f]/.test(text) ? 'hi' : 'en')).trim().toLowerCase().split(/[-_]/)[0] ?? 'en'
  if (voice !== undefined) {
    const named = all.find(candidate => candidate.voice === voice)
    if (named !== undefined) return named
    throw new ToolArgsError([`voice "${voice}" is not offered; voices: ${all.map(candidate => candidate.voice).join(', ') || 'none'}`])
  }
  const saved = state.voiceByLanguage?.[wanted]
  const selected = ready.find(provider => provider.id === state.selected)
  const found = all.find(candidate => candidate.voice === saved)
    ?? (selected !== undefined && speaks(selected.voice, wanted) ? { provider: selected, voice: selected.voice } : undefined)
    ?? all.find(candidate => speaks(candidate.voice, wanted))
  if (found !== undefined) return found
  throw new AudioError(
    `No voice speaks "${wanted}". Voices: ${all.map(candidate => candidate.voice).join(', ') || 'none ready'}.`,
    'AUDIO_VOICE_UNAVAILABLE',
  )
}

/** Wrap mono 16-bit samples as a WAV file. */
function wav(chunks: readonly Uint8Array[], sampleRate: number): Uint8Array {
  const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const file = Buffer.alloc(44 + size)
  file.write('RIFF', 0, 'latin1')
  file.writeUInt32LE(36 + size, 4)
  file.write('WAVEfmt ', 8, 'latin1')
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(1, 22)
  file.writeUInt32LE(sampleRate, 24)
  file.writeUInt32LE(sampleRate * 2, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36, 'latin1')
  file.writeUInt32LE(size, 40)
  let at = 44
  for (const chunk of chunks) {
    file.set(chunk, at)
    at += chunk.byteLength
  }
  return file
}

/** The sandbox policy service shape, present when the filesystem confines writes. */
interface WritePolicies {
  resolve(request: { session: unknown }): Parameters<Context['fs']['writeBytes']>[4]
}

/**
 * Register `create_speech` while a speech service is mounted.
 * @param ctx - scope that carries `tools`, `fs`, `workingDirectory` and `textToSpeech`.
 * @param service - the mounted speech service.
 */
export function registerSpeechTool(ctx: Context, service: SpeechService): void {
  ctx.tools.register(defineTool({
    name: 'create_speech',
    description: 'Speak text and save it as a WAV file: a narrator or dialogue for a video, a presentation or an app. '
      + 'Put each sentence or caption on its own line: the result gives the start and end second of every line, for captions and cuts. '
      + 'Speaks English, Hindi and Nepali on this computer; the first use of a voice downloads it.',
    parameters: {
      text: { type: 'string', required: true, description: 'What to say, one line per sentence or caption. Write numbers and abbreviations the way they are spoken.' },
      file_path: { type: 'string', required: true, description: 'Where to save the .wav file.' },
      language: { type: 'string', description: 'ISO language such as "en", "hi" or "ne"; Devanagari text without one is spoken as Hindi.' },
      voice: { type: 'string', description: 'A voice id. Omit it to use the voice chosen in Settings.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          seconds: { type: 'number', required: true },
          voice: { type: 'string', required: true },
          lines: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                start: { type: 'number', required: true },
                end: { type: 'number', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Saved ${value.seconds} s of speech (${value.voice}) to ${value.path}\n`
          + value.lines.map(line => `${line.start}-${line.end} ${line.text}`).join('\n'),
      }],
      presentationMeta: (_args, value) => ({ path: value.path }),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const lines = args.text.split('\n').map(line => line.trim()).filter(line => line !== '')
      const problems = [
        ...lines.length === 0 ? ['text must contain something to say'] : [],
        ...args.file_path.toLowerCase().endsWith('.wav') ? [] : ['file_path must end in .wav'],
      ]
      if (problems.length > 0) throw new ToolArgsError(problems)
      const chosen = chooseVoice(service, args.text, args.voice, args.language)
      const long = lines.find(line => line.length > chosen.provider.maxCharacters)
      if (long !== undefined) throw new ToolArgsError([`a line is longer than ${chosen.provider.maxCharacters} characters; split it`])
      const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const target: FsTarget = await ctx.fs.resolve(args.file_path, { ...cwd === undefined ? {} : { cwd }, signal: exec.signal })
      const rate = chosen.provider.audio.sampleRate
      const silence = new Uint8Array(Math.round(PAUSE * rate) * 2)
      const chunks: Uint8Array[] = []
      const times: { start: number; end: number; text: string }[] = []
      const second = (bytes: number): number => Math.round(bytes / 2 / rate * 100) / 100
      let bytes = 0
      for (const [index, line] of lines.entries()) {
        if (index > 0) {
          chunks.push(silence)
          bytes += silence.byteLength
        }
        const start = bytes
        const spec = service.resolve({ text: line, voice: chosen.voice, providerId: chosen.provider.id })
        for await (const chunk of service.synthesize(spec, exec.signal)) {
          chunks.push(chunk)
          bytes += chunk.byteLength
        }
        times.push({ start: second(start), end: second(bytes), text: line })
      }
      const policies = ctx.fs.sandboxMode === undefined
        ? undefined
        : (ctx.get as (name: string) => unknown)('sandboxPolicy') as WritePolicies | undefined
      if (ctx.fs.sandboxMode !== undefined && policies === undefined) {
        throw new AudioError('create_speech cannot save: writes are confined, and no sandbox policy is mounted.', 'AUDIO_NOT_SAVED')
      }
      const policy = exec.agent === undefined ? undefined : policies?.resolve({ session: exec.agent.session })
      await ctx.fs.writeBytes(target, wav(chunks, rate), { createMode: 0o644 }, exec.signal, policy)
      return { path: ctx.fs.processPath(target), seconds: second(bytes), voice: chosen.voice, lines: times } satisfies SpeechValue
    },
  }))
}
