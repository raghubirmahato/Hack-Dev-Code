/** What Live talk says of a reply, and how it copes with a voice that is not ready. */
import { Context } from '@hackdevcode/cordis'
import TextToSpeech from '@hackdevcode/dsh-text-to-speech'
import type { SynthesisProviderId, VoiceState } from '@hackdevcode/dsh-text-to-speech/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ReadAloudController, { summarizeForSpeech } from '../src/index.ts'
import { spokenSentences } from '../src/language-routing.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => root.fiber.dispose())) })

function setUp(state: () => VoiceState): { api: ReadAloudController; texts: string[]; prepare: ReturnType<typeof vi.fn> } {
  const ctx = new Context()
  roots.push(ctx)
  const tts = new TextToSpeech(ctx, TextToSpeech.Config({ defaultProvider: 'local' }))
  const texts: string[] = []
  const prepare = vi.fn(async () => {})
  tts.register({
    info: {
      id: 'local' as SynthesisProviderId, name: 'Local', location: 'host-local', audio: { encoding: 'pcm-s16le', sampleRate: 24_000 },
      maxCharacters: 1000, voices: ['af', 'hi_IN-a', 'ne_NP-a'],
    },
    voiceState: state,
    prepare,
    async* synthesize({ text }) {
      texts.push(text)
      yield new Uint8Array(9_600)
    },
  })
  ctx.provide('sessions', { get: () => undefined } as never)
  ctx.provide('sessionPersistence', {} as never)
  return { api: new ReadAloudController(ctx, { segmentSeconds: 30, dispatchBelowSeconds: 15 }), texts, prepare }
}

async function speak(api: ReadAloudController, text: string): Promise<number> {
  let frames = 0
  for await (const _frame of api.speakText({ text, summarize: true }, new AbortController().signal)) frames += 1
  return frames
}

describe('what is said of a reply', () => {
  it('keeps the sentences that fit and the question at the end', () => {
    const reply = 'I looked through your Downloads folder. There are three copies of the report, from March, May and June. '
      + 'The June one is the newest, and the other two take up 400 MB together although nothing has opened them this year. '
      + 'They were saved by the same program. Should I delete the two old ones?'
    const said = summarizeForSpeech(reply, 220)
    expect(said.length).toBeLessThanOrEqual(220)
    expect(said).toContain('three copies of the report')
    expect(said.endsWith('Should I delete the two old ones?')).toBe(true)
  })

  it('says a site and a file by name, and pauses between list items', () => {
    expect(summarizeForSpeech('Saved to `C:\\Users\\Me\\Documents\\q4-final.docx`.')).toBe('Saved to q4-final.docx.')
    expect(summarizeForSpeech('Open https://www.youtube.com/watch?v=dQw4w9WgXcQ to see it.')).toBe('Open youtube.com to see it.')
    expect(summarizeForSpeech('Three files:\n\n- one\n- two\n- three')).toBe('Three files: one. two. three')
    expect(summarizeForSpeech('Great, coffee it is. \u2615\ufe0f')).toBe('Great, coffee it is.')
    expect(summarizeForSpeech('It is 3/4 done and/or late.')).toBe('It is 3/4 done and/or late.')
  })

  it('says that an answer without prose is on the screen', () => {
    expect(summarizeForSpeech('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('The answer is on the screen.')
    expect(summarizeForSpeech('   ')).toBe('')
  })

  it('cuts sentences without splitting numbers, and joins very short ones', () => {
    expect(spokenSentences('Yes. It costs 4.50 dollars at the shop. Shall I buy it?'))
      .toEqual(['Yes. It costs 4.50 dollars at the shop.', 'Shall I buy it?'])
    expect(spokenSentences('Done.')).toEqual(['Done.'])
  })
})

describe('Live talk speech', () => {
  it('synthesizes sentence by sentence, so the first is heard early', async () => {
    const { api, texts } = setUp(() => 'ready')
    expect(await speak(api, 'The build passed on both systems. The page is open now.')).toBeGreaterThan(0)
    expect(texts).toEqual(['The build passed on both systems.', 'The page is open now.'])
  })

  it('fails at once while the voice is downloaded, so the system voice can speak', async () => {
    const { api, texts } = setUp(() => 'downloading')
    const started = Date.now()
    await expect(speak(api, 'The build passed.')).rejects.toMatchObject({ code: 'readAloud/synthesis-failed' })
    expect(Date.now() - started).toBeLessThan(500)
    expect(texts).toEqual([])
  })

  it('waits for a voice that is loaded from disk', async () => {
    let state: VoiceState = 'loading'
    const { api, texts, prepare } = setUp(() => state)
    setTimeout(() => { state = 'ready' }, 120)
    await speak(api, 'The build passed.')
    expect(prepare).toHaveBeenCalledWith('af', false)
    expect(texts).toEqual(['The build passed.'])
  })

  it('does not wait for a voice that cannot be prepared', async () => {
    const { api, prepare } = setUp(() => 'loading')
    prepare.mockRejectedValue(new Error('no network'))
    const started = Date.now()
    await expect(speak(api, 'The build passed.')).rejects.toMatchObject({ code: 'readAloud/synthesis-failed' })
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('loads installed voices ahead and downloads only the English one', async () => {
    const { api, prepare } = setUp(() => 'loading')
    await api.warmVoices()
    await vi.waitFor(() => { expect(prepare).toHaveBeenLastCalledWith('af', false) })
    expect(prepare.mock.calls).toEqual([['af', true], ['hi_IN-a', true], ['ne_NP-a', true], ['af', true], ['af', false]])
  })

  it('speaks with the small English voice until the large one is here, and fetches the small one first', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const tts = new TextToSpeech(ctx, TextToSpeech.Config({ defaultProvider: 'large' }))
    const states = new Map<string, VoiceState>([['af', 'downloading'], ['en_US-small', 'loading']])
    const prepared: [string, boolean][] = []
    const spoken: string[] = []
    for (const [id, voices] of [['large', ['af']], ['small', ['hi_IN-a', 'ne_NP-a', 'en_US-small']]] as const) {
      tts.register({
        info: {
          id: id as SynthesisProviderId, name: id, location: 'host-local', audio: { encoding: 'pcm-s16le', sampleRate: 24_000 },
          maxCharacters: 1000, voices,
        },
        voiceState: voice => states.get(voice) ?? 'ready',
        prepare: async (voice, installedOnly) => {
          prepared.push([voice, installedOnly])
          if (!installedOnly && voice === 'en_US-small') states.set(voice, 'ready')
        },
        async* synthesize({ voice }) {
          spoken.push(voice)
          yield new Uint8Array(9_600)
        },
      })
    }
    ctx.provide('sessions', { get: () => undefined } as never)
    ctx.provide('sessionPersistence', {} as never)
    const api = new ReadAloudController(ctx, { segmentSeconds: 30, dispatchBelowSeconds: 15 })
    await api.warmVoices()
    await vi.waitFor(() => { expect(prepared.at(-1)).toEqual(['af', false]) })
    expect(prepared.slice(0, 4)).toEqual([['af', true], ['en_US-small', false], ['hi_IN-a', true], ['ne_NP-a', true]])
    await speak(api, 'The build passed.')
    states.set('af', 'ready')
    await speak(api, 'The page is open.')
    expect(spoken).toEqual(['en_US-small', 'af'])
  })
})
