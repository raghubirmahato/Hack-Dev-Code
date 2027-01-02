/**
 * Tests for V5 Live talk two-way voice control:
 * 1. Client state machine: listening, sending into a running turn via inbox (`steer`), speaking, instant barge-in, stop phrases
 * 2. Fixed system-prompt guidance section and byte-for-byte KV cache stability across repeated turns
 * 3. Auto-speak of replies (short spoken summary for long replies, language-aware voice routing)
 * 4. End-to-end scripted-agent test with fake speech provider & TTS: two utterances, the second arriving during
 *    the first running turn, and two auto-spoken replies.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import AgentRegistry from '@hackdevcode/dsh-agent'
import AgentLoop from '@hackdevcode/dsh-agent-loop'
import { brandString } from '@hackdevcode/dsh-brand'
import LlmRuntime, {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  LlmAdapter,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
  type ToolCallId,
} from '@hackdevcode/dsh-llm'
import ReadAloudController from '@hackdevcode/dsh-read-aloud'
import { type SessionId } from '@hackdevcode/dsh-session'
import type { ReasoningEffortId } from '@hackdevcode/dsh-llm/types'
import SessionStore from '@hackdevcode/dsh-session-store'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPromptService from '@hackdevcode/dsh-system-prompt'
import TextToSpeech from '@hackdevcode/dsh-text-to-speech'
import type { SynthesisProviderId } from '@hackdevcode/dsh-text-to-speech/types'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime, { defineTool } from '@hackdevcode/dsh-tools'
import LiveTalkService, {
  Config as LiveTalkConfig,
  LIVE_TALK_GUIDANCE_SECTION,
  LIVE_TALK_GUIDANCE_TEXT,
} from '../src/index.ts'
import { LIVE_TALK_PREFERENCES_SECTION } from '../src/guidance.ts'
import {
  DUCK_VOLUME,
  FIRST_AUDIO_TIMEOUT_MS,
  isNonSpeechTranscript,
  isOwnVoice,
  isStopPhrase,
  LiveTalkController,
  speakableText,
  type LiveCaptureCallbacks,
  type LivePcmPlayer,
} from '../src/client/index.ts'
import { classifyLiveCorrection } from '../src/client/controller.ts'

const roots: Context[] = []
afterEach(async () => {
  for (const ctx of roots.splice(0)) await ctx.fiber.dispose()
})

function makePlayer(): LivePcmPlayer & { closed: boolean; chunks: Array<{ bytes: number; sampleRate: number }> } {
  const player = {
    closed: false,
    chunks: [] as Array<{ bytes: number; sampleRate: number }>,
    enqueue(pcm: Uint8Array, sampleRate: number) {
      player.chunks.push({ bytes: pcm.byteLength, sampleRate })
    },
    bufferedSeconds() { return 0 },
    close() { player.closed = true },
  }
  return player
}

describe('Live talk fallback voice', () => {
  const basePorts = (sid: SessionId) => ({
    sessionId: sid,
    setHostActive: async () => {},
    startCapture: async () => async () => {},
    transcribe: async () => ({ text: '' }),
    sendMessage: async () => {},
    isTurnRunning: () => false,
    createPlayer: () => makePlayer(),
  })

  it('speaks with the fallback voice when the Host voice fails or stays silent, and not when it plays', async () => {
    const fallbackCalls: Array<{ text: string; lang: string | undefined }> = []
    const speakFallback = async (text: string, lang: string | undefined) => { fallbackCalls.push({ text, lang }) }

    const failing = new LiveTalkController({
      ...basePorts(brandString<SessionId>('fb-1')),
      // A Host voice that fails before any audio.
      async* speak() { throw new Error('voice not downloaded') },
      speakFallback,
    })
    await failing.start()
    await failing.onAssistantReply('m-1', 'Done — **YouTube** is playing `River Flows in You`.')
    expect(fallbackCalls).toEqual([{ text: 'Done — YouTube is playing River Flows in You.', lang: undefined }])
    expect(failing.state.getSnapshot().phase).toBe('listening')

    const silent = new LiveTalkController({
      ...basePorts(brandString<SessionId>('fb-2')),
      async* speak() { /* no audio at all */ },
      speakFallback,
    })
    await silent.start()
    await silent.onAssistantReply('m-2', 'Done, Notepad is open.')
    expect(fallbackCalls.at(-1)?.text).toBe('Done, Notepad is open.')

    const playing = new LiveTalkController({
      ...basePorts(brandString<SessionId>('fb-3')),
      async* speak() { yield { pcm: Buffer.from(new Uint8Array(64)).toString('base64'), sampleRate: 24_000 } },
      speakFallback,
    })
    await playing.start()
    await playing.onAssistantReply('m-3', 'Done, the file is saved.')
    expect(fallbackCalls).toHaveLength(2)
  })

  it('gives up on a Host voice that has not produced audio in time', async () => {
    vi.useFakeTimers()
    try {
      let hostAborted = false
      const fallbackCalls: string[] = []
      const controller = new LiveTalkController({
        ...basePorts(brandString<SessionId>('fb-4')),
        async* speak(_text, _lang, signal) {
          // A first-use download that outlasts the wait.
          await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { hostAborted = true; resolve() }, { once: true }) })
        },
        speakFallback: async (text) => { fallbackCalls.push(text) },
      })
      await controller.start()
      const speaking = controller.onAssistantReply('m-4', 'Done, YouTube is playing the song.')
      await vi.advanceTimersByTimeAsync(FIRST_AUDIO_TIMEOUT_MS + 10)
      await speaking
      expect(fallbackCalls).toEqual(['Done, YouTube is playing the song.'])
      expect(hostAborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds remembered spoken reply ids so long Live talk sessions do not grow without limit', async () => {
    let spoken = 0
    const controller = new LiveTalkController({
      ...basePorts(brandString<SessionId>('fb-dedupe-bound')),
      async* speak() { spoken += 1 },
      speakFallback: async () => {},
    })
    await controller.start()
    for (let index = 0; index < 65; index += 1) {
      await controller.onAssistantReply(`m-${index}`, `Reply ${index}`)
    }
    expect(spoken).toBe(65)
    await controller.onAssistantReply('m-64', 'Reply 64')
    expect(spoken).toBe(65)
    // The oldest id is the one forgotten once the 64-entry window moves on.
    await controller.onAssistantReply('m-0', 'Reply 0 again')
    expect(spoken).toBe(66)
    await controller.stop()
  })

  it('drops its own system voice coming back through the microphone, and stops when the person talks', async () => {
    let release: (() => void) | undefined
    const heard = ['YouTube is playing the song', 'Open Notepad instead']
    const sent: string[] = []
    const controller = new LiveTalkController({
      ...basePorts(brandString<SessionId>('fb-5')),
      transcribe: async () => ({ text: heard.shift() ?? '' }),
      sendMessage: async (text) => { sent.push(text) },
      async* speak() { /* no Host voice */ },
      speakFallback: async (_text, _lang, signal) => {
        await new Promise<void>((resolve) => { release = resolve; signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      },
    })
    await controller.start()
    const speaking = controller.onAssistantReply('m-5', 'Done, YouTube is playing the song.')
    await vi.waitFor(() => { expect(release).toBeDefined() })
    // Its own words: dropped, and it keeps speaking.
    await controller.enqueueUtterance(new Uint8Array(48))
    expect(sent).toEqual([])
    expect(controller.state.getSnapshot().phase).toBe('speaking')
    // The person: the voice stops and the words are sent.
    await controller.enqueueUtterance(new Uint8Array(48))
    await speaking
    expect(sent).toEqual(['Open Notepad instead'])
  })

  it('ducks its Host voice on speech, restores it for its own echo, and stops for the person', async () => {
    const volumes: number[] = []
    let closed = 0
    const heard = ['the song is playing on YouTube', 'wait, play something else']
    const sent: string[] = []
    const controller = new LiveTalkController({
      ...basePorts(brandString<SessionId>('duck-1')),
      transcribe: async () => ({ text: heard.shift() ?? '' }),
      sendMessage: async (text) => { sent.push(text) },
      async* speak(_text, _lang, signal) {
        yield { pcm: Buffer.from(new Uint8Array(64)).toString('base64'), sampleRate: 24_000 }
        await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      },
      createPlayer: () => ({
        ...makePlayer(),
        bufferedSeconds: () => 30,
        setVolume: (volume: number) => { volumes.push(volume) },
        close: () => { closed++ },
      }),
    })
    await controller.start()
    const speaking = controller.onAssistantReply('m-6', 'Done, the song is playing on YouTube.')
    await vi.waitFor(() => { expect(controller.state.getSnapshot().phase).toBe('speaking') })
    controller.bargeIn()
    expect(volumes).toEqual([DUCK_VOLUME])
    expect(controller.state.getSnapshot().phase).toBe('speaking')
    await controller.enqueueUtterance(new Uint8Array(48))
    expect(volumes).toEqual([DUCK_VOLUME, 1])
    expect(sent).toEqual([])
    controller.bargeIn()
    await controller.enqueueUtterance(new Uint8Array(48))
    await speaking
    expect(closed).toBeGreaterThan(0)
    expect(sent).toEqual(['wait, play something else'])
  })

  it('reuses the recognition started at a short pause, and recognizes afresh when speech resumed', async () => {
    let callbacks: LiveCaptureCallbacks | undefined
    const recognized: number[] = []
    const sent: string[] = []
    const controller = new LiveTalkController({
      ...basePorts(brandString<SessionId>('fb-early')),
      startCapture: async (cb) => { callbacks = cb; return async () => {} },
      transcribe: async (wav) => { recognized.push(wav.length); return { text: `heard ${String(wav.length)}` } },
      sendMessage: async (text) => { sent.push(text) },
      async* speak() { /* no Host voice */ },
    })
    await controller.start()
    // The pause continued: the early result is the utterance's result, recognized once.
    callbacks!.onEarlyPause!(new Uint8Array(100))
    await controller.enqueueUtterance(new Uint8Array(140))
    expect(recognized).toEqual([100])
    expect(sent).toEqual(['heard 100'])
    // Speech resumed: the early copy was incomplete, so the whole utterance is recognized.
    callbacks!.onEarlyPause!(new Uint8Array(60))
    callbacks!.onEarlyPauseCancelled!()
    await controller.enqueueUtterance(new Uint8Array(200))
    expect(recognized).toEqual([100, 60, 200])
    expect(sent).toEqual(['heard 100', 'heard 200'])
    await controller.stop()
  })

  it('warms the recognizer when it starts and keeps it warm until it stops', async () => {
    vi.useFakeTimers()
    try {
      const warmed: AbortSignal[] = []
      const controller = new LiveTalkController({
        ...basePorts(brandString<SessionId>('fb-warm')),
        warmRecognizer: async (signal) => { warmed.push(signal) },
        async* speak() { /* no Host voice */ },
      })
      await controller.start()
      expect(warmed).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(4 * 60_000)
      expect(warmed).toHaveLength(2)
      await controller.stop()
      expect(warmed[0]!.aborted).toBe(true)
      await vi.advanceTimersByTimeAsync(8 * 60_000)
      expect(warmed).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells recognizer output for music and noise from speech', () => {
    for (const noise of ['[Music]', '(applause)', '\u266a\u266a\u266a', '*soft music*', 'Um...', 'Thank you.',
      'Thanks for watching!', 'Subtitles by the Amara.org community', '  ']) {
      expect(isNonSpeechTranscript(noise)).toBe(true)
    }
    for (const speech of ['Open Notepad', 'Play some music', 'Thank you, now open YouTube', 'no', 'stop',
      '[Music] open Notepad', 'Bye']) {
      expect(isNonSpeechTranscript(speech)).toBe(false)
    }
  })

  it('ignores music and phantom transcripts while it works, and still stops on a stop phrase', async () => {
    const heard = ['[Music]', '\u266a la la la \u266a', 'Thanks for watching!', 'open Notepad next', 'bye']
    const sent: string[] = []
    const controller = new LiveTalkController({
      ...basePorts(brandString<SessionId>('fb-music')),
      transcribe: async () => ({ text: heard.shift() ?? '' }),
      sendMessage: async (text) => { sent.push(text) },
      async* speak() { /* no Host voice */ },
    })
    await controller.start()
    for (let index = 0; index < 4; index += 1) await controller.enqueueUtterance(new Uint8Array(48))
    expect(sent).toEqual(['open Notepad next'])
    await controller.enqueueUtterance(new Uint8Array(48))
    expect(controller.state.getSnapshot().active).toBe(false)
  })

  it('tells its own words from the person by shared words', () => {
    expect(isOwnVoice('YouTube is playing the song', 'Done, YouTube is playing the song.')).toBe(true)
    expect(isOwnVoice('Open Notepad instead', 'Done, YouTube is playing the song.')).toBe(false)
    expect(isOwnVoice('', 'anything')).toBe(false)
  })

  it('shortens long Markdown replies to whole sentences of plain text', () => {
    const long = `${'This sentence is part of a long reply. '.repeat(20)}\n\n\`\`\`ts\nconst x = 1\n\`\`\``
    const text = speakableText(long)
    expect(text.length).toBeLessThanOrEqual(400)
    expect(text.endsWith('.')).toBe(true)
    expect(text).not.toContain('const x')
    expect(speakableText('# Title\n- [Open the page](https://example.com) now')).toBe('Title Open the page now')
  })

  it('keeps fallback speech truncation on code-point boundaries', () => {
    const spoken = speakableText(`${'a'.repeat(399)}\uD840\uDC00tail`)
    expect(spoken.isWellFormed()).toBe(true)
    expect(spoken).toBe(`${'a'.repeat(399)}...`)
    expect(speakableText(`${'b'.repeat(399)}. tail`)).toBe(`${'b'.repeat(399)}.`)
    expect(speakableText(`${'c'.repeat(398)}? tail`)).toBe(`${'c'.repeat(398)}?`)
  })
})

describe('V5 Live talk client state machine', () => {
  it('recognizes polite and Romanized Hindi/Nepali stop phrases without matching ordinary requests', () => {
    for (const phrase of [
      'Please stop listening now.',
      'Stop listening, please.',
      'Stop listening\u2026',
      'OK, goodbye!',
      'Good-bye!',
      'Bye',
      'ruko',
      'Ruk jao!',
      'band karo please',
      'bas karo',
      'na band karo',
      '\u092c\u0902\u0926 \u0917\u0930',
      '\u092c\u0928\u094d\u0926 \u0915\u0940\u091c\u093f\u092f\u0947',
      '\u0915\u0943\u092a\u092f\u093e \u0930\u0941\u0915\u094b',
      '\u0930\u0941\u0915\u094b \u0928\u093e',
      '\u0920\u0940\u0915 \u0939\u0948, \u0930\u0941\u0915\u093f\u090f\u0965',
    ]) expect(isStopPhrase(phrase), phrase).toBe(true)
    for (const phrase of ['stop', 'okay', 'bas', 'please stop listening to the music', 'ruko mat']) {
      expect(isStopPhrase(phrase), phrase).toBe(false)
    }
  })

  it('handles listening, steering into a running turn, auto-speak, instant barge-in, and stop phrases', async () => {
    const sid = brandString<SessionId>('live-1')
    let captureCallbacks: LiveCaptureCallbacks | undefined
    const hostToggles: boolean[] = []
    const sent: Array<{ text: string; mode: 'queue' | 'steer' }> = []
    const players: ReturnType<typeof makePlayer>[] = []
    let turnRunning = false
    let speakRelease: (() => void) | undefined

    const transcripts = [
      { text: 'Open YouTube and play a song by Arijit Singh', language: 'en' },
      { text: 'Make it louder', language: 'en' },
      { text: 'Stop listening.', language: 'en' },
    ]
    const controller = new LiveTalkController({
      sessionId: sid,
      setHostActive: async (_id, active) => { hostToggles.push(active) },
      startCapture: async (cb) => {
        captureCallbacks = cb
        return async () => { captureCallbacks = undefined }
      },
      transcribe: async () => transcripts.shift() ?? { text: '' },
      sendMessage: async (text, mode) => { sent.push({ text, mode }) },
      isTurnRunning: () => turnRunning,
      async* speak(_text, _lang, signal) {
        yield { pcm: Buffer.from(new Uint8Array(64)).toString('base64'), sampleRate: 24_000 }
        await new Promise<void>((resolve) => {
          speakRelease = resolve
          signal.addEventListener('abort', () => { resolve() }, { once: true })
        })
      },
      createPlayer: () => {
        const p = makePlayer()
        players.push(p)
        return p
      },
    })

    // Start Live talk -> listening.
    await controller.start()
    expect(controller.state.getSnapshot()).toMatchObject({ active: true, phase: 'listening' })
    expect(hostToggles).toEqual([true])

    // Utterance 1 while idle -> queued.
    await controller.enqueueUtterance(new Uint8Array(48))
    expect(sent).toEqual([{ text: 'Open YouTube and play a song by Arijit Singh', mode: 'queue' }])
    expect(controller.state.getSnapshot().phase).toBe('working')

    // Utterance 2 while agent is busy -> steered directly into running turn.
    turnRunning = true
    await controller.enqueueUtterance(new Uint8Array(48))
    expect(sent[1]).toEqual({ text: 'Make it louder', mode: 'steer' })

    // Assistant reply starts speaking -> barge-in on speech onset stops audio immediately!
    turnRunning = false
    const speakingPromise = controller.onAssistantReply('m-1', 'Done, YouTube is playing the song.')
    await vi.waitFor(() => {
      expect(controller.state.getSnapshot().phase).toBe('speaking')
      expect(players[0]?.chunks.length).toBeGreaterThanOrEqual(1)
    })

    captureCallbacks?.onSpeechStart()
    expect(players[0]?.closed).toBe(true)
    expect(controller.state.getSnapshot().phase).toBe('listening')
    speakRelease?.()
    await speakingPromise

    // Stop phrase ("Stop listening.") ends Live talk without sending a message.
    expect(isStopPhrase('Stop listening.')).toBe(true)
    expect(isStopPhrase('Goodbye!')).toBe(true)
    expect(isStopPhrase('\u0930\u0941\u0915\u094b')).toBe(true)
    expect(isStopPhrase('\u0930\u094b\u0915\u094d\u0928\u0941\u0939\u094b\u0938\u094d')).toBe(true)
    await controller.enqueueUtterance(new Uint8Array(48))
    expect(sent).toHaveLength(2)
    expect(controller.state.getSnapshot()).toMatchObject({ active: false, phase: 'idle' })
    expect(hostToggles).toEqual([true, false])
  })
})

describe('V5 Live talk guidance & KV cache stability', () => {
  it('adds a fixed byte-identical prompt section only for active Live talk Sessions', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    const liveTalk = new LiveTalkService(ctx)
    const promptSvc = ctx.systemPrompt

    const liveSid = brandString<SessionId>('s-live')
    const plainSid = brandString<SessionId>('s-plain')
    const liveSession = await createUnpublishedSession(ctx, { id: liveSid })
    const plainSession = await createUnpublishedSession(ctx, { id: plainSid })

    // Inactive by default: neither Session receives the live-talk section.
    const before = await promptSvc.assemble({ session: liveSession })
    expect(before.sections.some(section => section.name === LIVE_TALK_GUIDANCE_SECTION)).toBe(false)

    // Activating Live talk adds the exact fixed section only for `liveSid`.
    liveTalk.setActive({ sessionId: liveSid, active: true })
    const turn1 = await promptSvc.assemble({ session: liveSession })
    const turn2 = await promptSvc.assemble({ session: liveSession })
    const turn3 = await promptSvc.assemble({ session: liveSession })
    const plain = await promptSvc.assemble({ session: plainSession })

    expect(plain.sections.some(section => section.name === LIVE_TALK_GUIDANCE_SECTION)).toBe(false)
    const section1 = turn1.sections.find(section => section.name === LIVE_TALK_GUIDANCE_SECTION)
    const section2 = turn2.sections.find(section => section.name === LIVE_TALK_GUIDANCE_SECTION)
    const section3 = turn3.sections.find(section => section.name === LIVE_TALK_GUIDANCE_SECTION)
    expect(section1?.text).toBe(LIVE_TALK_GUIDANCE_TEXT)
    expect(section1?.text).toBe(section2?.text)
    expect(section2?.text).toBe(section3?.text)
    expect(section1?.text).toContain('desktop (`desktop_*`)')
    expect(section1?.text).toContain('browser / Chrome tools')
    expect(section1?.text).toContain('destructive')
    expect(section1?.text).toContain('one short sentence')
    expect(section1?.text).toContain('same language')

    // Deactivating removes it cleanly.
    liveTalk.setActive({ sessionId: liveSid, active: false })
    const after = await promptSvc.assemble({ session: liveSession })
    expect(after.sections.some(section => section.name === LIVE_TALK_GUIDANCE_SECTION)).toBe(false)
  })

  it('snapshots learned voice preferences once per active Session and refreshes on the next activation', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    let guidance = '# Live talk learned preferences\n\n- Keep spoken replies concise.'
    const voiceGuidance = vi.fn(async () => guidance)
    ctx.provide('websitePlaybooks', { voiceGuidance } as never)
    const liveTalk = new LiveTalkService(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    const promptSvc = ctx.systemPrompt
    const sessionId = brandString<SessionId>('s-voice-preferences')
    const session = await createUnpublishedSession(ctx, { id: sessionId })
    const otherId = brandString<SessionId>('s-other')
    const other = await createUnpublishedSession(ctx, { id: otherId })

    liveTalk.setActive({ sessionId, active: true })
    const first = await promptSvc.assemble({ session })
    const firstSection = first.sections.find(section => section.name === LIVE_TALK_PREFERENCES_SECTION)
    expect(firstSection?.text).toBe(guidance)
    expect(voiceGuidance).toHaveBeenCalledTimes(1)
    const otherSections = (await promptSvc.assemble({ session: other })).sections
    expect(otherSections.some(section => section.name === LIVE_TALK_PREFERENCES_SECTION)).toBe(false)

    guidance = '# Live talk learned preferences\n\n- Reply in Nepali (ne) during Live talk.'
    const second = await promptSvc.assemble({ session })
    expect(second.sections.find(section => section.name === LIVE_TALK_PREFERENCES_SECTION)?.text)
      .toBe('# Live talk learned preferences\n\n- Keep spoken replies concise.')
    expect(voiceGuidance).toHaveBeenCalledTimes(1)

    liveTalk.setActive({ sessionId, active: false })
    liveTalk.setActive({ sessionId, active: true })
    const third = await promptSvc.assemble({ session })
    expect(third.sections.find(section => section.name === LIVE_TALK_PREFERENCES_SECTION)?.text).toBe(guidance)
    expect(voiceGuidance).toHaveBeenCalledTimes(2)
  })

  it('keeps Live talk guidance when learned voice preferences cannot be read', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    ctx.provide('websitePlaybooks', {
      voiceGuidance: async () => {
        throw new Error('metrics database unavailable')
      },
    } as never)
    const liveTalk = new LiveTalkService(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    const sessionId = brandString<SessionId>('s-voice-error')
    liveTalk.setActive({ sessionId, active: true })
    const result = await ctx.systemPrompt.assemble({ session: await createUnpublishedSession(ctx, { id: sessionId }) })
    expect(result.sections.find(section => section.name === LIVE_TALK_GUIDANCE_SECTION)?.text).toBe(LIVE_TALK_GUIDANCE_TEXT)
    expect(result.sections.some(section => section.name === LIVE_TALK_PREFERENCES_SECTION)).toBe(false)
  })

  it('reports standalone spoken preference instructions as corrections for learning', () => {
    expect(classifyLiveCorrection('Be brief.')).toBe('user-correction')
    expect(classifyLiveCorrection('Speak in Nepali.')).toBe('user-correction')
    expect(classifyLiveCorrection('\u0939\u093f\u0902\u0926\u0940 \u092e\u0947\u0902 \u092c\u094b\u0932\u094b'))
      .toBe('user-correction')
    expect(classifyLiveCorrection('nepali ma kura gara')).toBe('user-correction')
    expect(classifyLiveCorrection('\u0935\u093f\u0938\u094d\u0924\u093e\u0930 \u0938\u0947 \u092c\u0924\u093e\u0913'))
      .toBe('user-correction')
    expect(classifyLiveCorrection('Stop listening.')).toBe('user-correction')
    expect(classifyLiveCorrection('Open YouTube.')).toBeUndefined()
  })

  it('recognizes Hindi, Nepali, and Romanized correction signals without flagging questions', () => {
    expect(classifyLiveCorrection('That is wrong, I meant the build command.')).toBe('user-correction')
    expect(classifyLiveCorrection('No, that\u2019s wrong.')).toBe('user-correction')
    expect(classifyLiveCorrection('That\u2019s not right')).toBe('user-correction')
    expect(classifyLiveCorrection('No, I said three files.')).toBe('user-correction')
    expect(classifyLiveCorrection('Ye galat hai.')).toBe('user-correction')
    expect(classifyLiveCorrection('Sahi nahi hai')).toBe('user-correction')
    expect(classifyLiveCorrection('Yo galat cha')).toBe('user-correction')
    expect(classifyLiveCorrection('Tyo hoina')).toBe('user-correction')
    expect(classifyLiveCorrection('Maile bhaneko hoina')).toBe('user-correction')
    expect(classifyLiveCorrection('\u092f\u0947 \u0917\u0932\u0924 \u0939\u0948'))
      .toBe('user-correction')
    expect(classifyLiveCorrection('\u0938\u0939\u0940 \u0928\u0939\u0940\u0902 \u0939\u0948'))
      .toBe('user-correction')
    expect(classifyLiveCorrection('\u092f\u094b \u0917\u0932\u0924 \u091b'))
      .toBe('user-correction')
    expect(classifyLiveCorrection('\u0924\u094d\u092f\u094b \u0939\u094b\u0907\u0928'))
      .toBe('user-correction')
    expect(classifyLiveCorrection('\u092e\u0948\u0932\u0947 \u092d\u0928\u0947\u0915\u094b \u0939\u094b\u0907\u0928'))
      .toBe('user-correction')
    expect(classifyLiveCorrection('Is code mein galat kya hai?')).toBeUndefined()
  })

  it('recognizes corrections and preference requests after conversational lead-ins', () => {
    expect(classifyLiveCorrection('Wait, that is wrong.')).toBe('user-correction')
    expect(classifyLiveCorrection('Actually, that\u2019s not right.')).toBe('user-correction')
    expect(classifyLiveCorrection('Sorry, I meant the build command.')).toBe('user-correction')
    expect(classifyLiveCorrection('Hold on, what I meant was the second file.')).toBe('user-correction')
    expect(classifyLiveCorrection('Actually, be brief.')).toBe('user-correction')
    expect(classifyLiveCorrection('Well, speak in Nepali.')).toBe('user-correction')
    expect(classifyLiveCorrection('Wait \u2014 that is wrong.')).toBe('user-correction')
    expect(classifyLiveCorrection('Hold on... what I meant was the second file.')).toBe('user-correction')
    expect(classifyLiveCorrection('Sorry\u2026 I meant the build command.')).toBe('user-correction')
    expect(classifyLiveCorrection('\u2014 Actually, be brief.')).toBe('user-correction')
    expect(classifyLiveCorrection('Wait, is that wrong?')).toBeUndefined()
    expect(classifyLiveCorrection('Oh, what does this flag mean?')).toBeUndefined()
    expect(classifyLiveCorrection('Wait \u2014 is that wrong?')).toBeUndefined()
    expect(classifyLiveCorrection('Oh\u2026 what does this flag mean?')).toBeUndefined()
  })

  it('recognizes stop phrases across additional languages without matching ordinary requests', () => {
    for (const phrase of [
      'Deja de escuchar', 'Arr\u00eate d\'\u00e9couter', 'H\u00f6r auf', 'Pare de ouvir',
      'Stopp', 'Detente', 'Berhenti', 'Dinlemeyi b\u0131rak',
      '\u09a5\u09be\u09ae\u09c1\u09a8', '\u0ba8\u0bbf\u0bb1\u0bc1\u0ba4\u0bcd\u0ba4\u0bc1',
      '\u505c\u6b62\u3002', '\u6b62\u3081\u3066\u3002', '\uba48\uccd0',
      '\u062a\u0648\u0642\u0641', '\u0441\u0442\u043e\u043f',
    ]) expect(isStopPhrase(phrase), phrase).toBe(true)
    for (const phrase of ['Stop the server.', 'Open YouTube.', 'Continue with the fix.', 'Alto nivel']) {
      expect(isStopPhrase(phrase), phrase).toBe(false)
    }
  })

  it('recognizes correction signals in additional languages', () => {
    for (const phrase of [
      'Eso est\u00e1 mal', 'Eso es incorrecto', 'No dije eso',
      'C\'est faux', 'Ce n\'est pas \u00e7a',
      'Das ist falsch', 'Das habe ich nicht gesagt',
      'Isso est\u00e1 errado', 'N\u00e3o disse isso',
      '\u098f\u099f\u09be \u09ad\u09c1\u09b2', '\u0b87\u0ba4\u0bc1 \u0ba4\u0bb5\u0bb1\u0bc1',
      '\u4e0d\u5bf9', '\u305d\u308c\u306f\u9593\u9055\u3044', '\ud2c0\ub838\uc5b4',
      '\u0647\u0630\u0627 \u062e\u0637\u0623', '\u044d\u0442\u043e \u043d\u0435\u043f\u0440\u0430\u0432\u0438\u043b\u044c\u043d\u043e',
      'Itu salah', 'Bu yanl\u0131\u015f', '\u00c8 sbagliato',
    ]) expect(classifyLiveCorrection(phrase), phrase).toBe('user-correction')
    expect(classifyLiveCorrection('Est\u00e1 mal el c\u00f3digo?')).toBeUndefined()
  })
})

describe('V5 Live talk reply hand-off', () => {
  it('names the newest assistant reply with text of an active Live talk Session, and nothing otherwise', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    const liveTalk = new LiveTalkService(ctx)
    const sessionId = brandString<SessionId>('s-reply')
    const session = await createLiveSession(ctx, { id: sessionId, meta: { cwd: '/work' } })
    const reply = (text: string) => createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'test', model: 'test' } })

    // A reply before Live talk starts is not offered for speech.
    session.append('turn/start', { turn: 1 })
    session.append('assistant/message', { turn: 1, step: 1, stream: [], message: reply('Earlier answer.') }, { surfaceOp: 'append' })
    expect(liveTalk.latestReply({ sessionId })).toBeNull()

    liveTalk.setActive({ sessionId, active: true })
    session.append('assistant/message', { turn: 1, step: 2, stream: [], message: reply('Opening YouTube.') }, { surfaceOp: 'append' })
    session.append('assistant/message', { turn: 1, step: 3, stream: [], message: reply('Done, YouTube is playing the song.') }, { surfaceOp: 'append' })
    const latest = liveTalk.latestReply({ sessionId })
    expect(latest?.text).toBe('Done, YouTube is playing the song.')
    expect(latest?.seq).toBe(Number(session.seq) - 1)
    expect(liveTalk.latestReply({ sessionId: brandString<SessionId>('s-unknown') })).toBeNull()

    // Leaving Live talk forgets the reply.
    liveTalk.setActive({ sessionId, active: false })
    expect(liveTalk.latestReply({ sessionId })).toBeNull()
  })
})

describe('what the Host announces', () => {
  async function liveSession(id: string) {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    const liveTalk = new LiveTalkService(ctx)
    const sessionId = brandString<SessionId>(id)
    const session = await createLiveSession(ctx, { id: sessionId, meta: { cwd: '/work' } })
    liveTalk.setActive({ sessionId, active: true })
    const source = { provider: 'test', model: 'test' }
    return {
      ctx, liveTalk, sessionId, session,
      say: (step: number, text: string, tool = false) => {
        const call = { type: 'tool-call', toolCallId: brandString<ToolCallId>(`call-${step}`), name: 'shell', arguments: {} }
        const message = createAssistantMessage({ content: [{ type: 'text', text }, ...tool ? [call] : []] as never, source })
        session.append('assistant/message', { turn: 1, step, stream: [], message }, { surfaceOp: 'append' })
      },
      heard: () => liveTalk.announcementsAfter({ sessionId, after: 0 }).map(({ kind, text }) => [kind, text]),
    }
  }

  it('keeps every final reply of a turn that goes on, and leaves progress lines out', async () => {
    const { liveTalk, sessionId, session, say, heard } = await liveSession('s-several')
    session.append('turn/start', { turn: 1 })
    say(1, 'I will look it up now.', true)
    say(2, 'It is sunny in Kathmandu.')
    say(3, 'Notepad is open.')
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(heard()).toEqual([['reply', 'It is sunny in Kathmandu.'], ['reply', 'Notepad is open.']])
    const [first] = liveTalk.announcementsAfter({ sessionId, after: 0 })
    expect(liveTalk.announcementsAfter({ sessionId, after: first?.id ?? 0 }).map(item => item.text)).toEqual(['Notepad is open.'])
    expect(liveTalk.overlayState({ sessionId }).announced).toBeGreaterThan(first?.id ?? 0)
  })

  it('tells of a failed turn instead of repeating its progress line', async () => {
    const { session, say, heard } = await liveSession('s-failed')
    session.append('turn/start', { turn: 1 })
    say(1, 'I will send it now.', true)
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'offline', code: 'UNKNOWN' } } } as never)
    expect(heard()).toEqual([['failed', '']])
  })

  it('names a used-up credit, which the person can do something about', async () => {
    const { liveTalk, sessionId, session } = await liveSession('s-credit')
    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'no balance', code: 'QUOTA' } } })
    expect(liveTalk.announcementsAfter({ sessionId, after: 0 })).toMatchObject([{ kind: 'failed', reason: 'credit' }])
  })

  it('does not read out the beginning of an answer that was stopped, nor old replies to a new window', async () => {
    const { liveTalk, sessionId, session, say, heard } = await liveSession('s-cut')
    session.append('turn/start', { turn: 1 })
    say(1, 'It is noon.')
    const message = createAssistantMessage({ content: [{ type: 'text', text: 'Once upon a' }], source: { provider: 'test', model: 'test' } })
    session.append('assistant/message', { turn: 1, step: 2, stream: [], message, interrupted: true }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(heard()).toEqual([['reply', 'It is noon.']])
    liveTalk.setActive({ sessionId, active: true })
    expect(heard()).toEqual([])
  })

  it('tells the agent once that the stopped request is cancelled', async () => {
    const { ctx, sessionId, session } = await liveSession('s-stopped')
    const user = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', user('Write a long story.'), { surfaceOp: 'append' })
    session.append('user/message', user('Give it a blue title.'), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    const dispatch: (name: string, payload: object, next: () => Promise<unknown>) => Promise<unknown> = ctx.waterfall.bind(ctx)
    const step = () => dispatch('agent/pre-step', { agent: { session: { id: sessionId } }, signal: new AbortController().signal },
      async () => ({ kind: 'continue', messages: [user('What is the capital of Japan?')] }))
    const first = JSON.stringify(await step())
    expect(first).toContain('cancelled what they asked for earlier')
    expect(first).toContain('Write a long story.')
    expect(first).toContain('Give it a blue title.')
    expect(JSON.stringify(await step())).not.toContain('cancelled')
  })

  it('has the agent ask aloud instead of showing a question card', async () => {
    const { ctx, sessionId } = await liveSession('s-question')
    const dispatch: (name: string, exec: object, next: () => Promise<unknown>) => Promise<unknown> = ctx.waterfall.bind(ctx)
    const run = (id: SessionId) => dispatch('tools/execute', { name: 'ask_user_question', agent: { session: { id } } }, async () => 'card shown')
    expect(await run(sessionId)).toMatchObject({ isError: true, error: { info: { code: 'LIVE_TALK_ASK_BY_VOICE' } } })
    expect(await run(brandString<SessionId>('s-typed'))).toBe('card shown')
  })
})

class ScriptedLiveTalkAdapter extends LlmAdapter {
  callCount = 0
  private firstTurnEntered = Promise.withResolvers<undefined>()
  private allowFirstTurnFinish = Promise.withResolvers<undefined>()

  readonly onFirstTurnEntered = this.firstTurnEntered.promise

  releaseFirstTurn(): void {
    this.allowFirstTurnFinish.resolve(undefined)
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ id: model, provider, name: 'Scripted' })
  }

  async* stream(_options: GenerateOptions): AsyncGenerator<StreamChunk> {
    this.callCount += 1
    const turn = this.callCount
    if (turn === 1) {
      this.firstTurnEntered.resolve(undefined)
      await this.allowFirstTurnFinish.promise
      const text = 'Done, YouTube is playing the song now.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const text = 'Volume turned up to 80 percent.'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('V5 end-to-end scripted agent with two utterances (second mid-turn) and two spoken replies', () => {
  it('steers the second utterance into the running first turn and auto-speaks both replies', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    const adapter = new ScriptedLiveTalkAdapter()
    ctx.llm.registerAdapter(['mock'], adapter)

    const tts = new TextToSpeech(ctx, TextToSpeech.Config({ defaultProvider: 'kokoro-local' }))
    const spokenTexts: string[] = []
    tts.register({
      info: {
        id: 'kokoro-local' as SynthesisProviderId,
        name: 'Kokoro',
        location: 'host-local',
        audio: { encoding: 'pcm-s16le', sampleRate: 24_000 },
        maxCharacters: 5000,
        voices: ['af'],
      },
      async* synthesize(input) {
        spokenTexts.push(input.text)
        yield new Uint8Array(480)
      },
    })
    const readAloud = new ReadAloudController(ctx, { segmentSeconds: 30, dispatchBelowSeconds: 15 })
    const liveTalkSvc = new LiveTalkService(ctx)

    const sid = brandString<SessionId>('e2e-live-1')
    const agent = await ctx.agentLoop.create(sid, { provider: 'mock', model: 'scripted' })
    const session = agent.session

    const fakeAsrQueue = [
      { text: 'Open YouTube and play a song', language: 'en' },
      { text: 'Make it louder', language: 'en' },
    ]
    const repliesSpoken: Promise<void>[] = []
    const controller = new LiveTalkController({
      sessionId: sid,
      setHostActive: async (id, active) => { liveTalkSvc.setActive({ sessionId: id, active }) },
      startCapture: async () => async () => {},
      transcribe: async () => fakeAsrQueue.shift() ?? { text: '' },
      sendMessage: async (text, mode) => {
        const msg = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
        if (mode === 'steer') agent.steer(msg)
        else agent.followup(msg)
      },
      isTurnRunning: () => agent.status === 'running',
      speak: (text, languageHint, signal) => readAloud.speakText({
        text,
        summarize: true,
        ...languageHint === undefined ? {} : { languageHint },
      }, signal),
      createPlayer: () => makePlayer(),
    })

    // Watch assistant messages produced by the real Agent loop and auto-speak each reply.
    let replySeq = 0
    const off = ctx.on('session/event', (evSession, event) => {
      if (evSession.id !== session.id || event.type !== 'assistant/message') return
      const last = evSession.deriveMessages().at(-1)
      if (last?.role !== 'assistant') return
      const text = last.content.filter(block => block.type === 'text').map(block => block.text).join(' ').trim()
      if (text.length > 0) {
        replySeq += 1
        repliesSpoken.push(controller.onAssistantReply(`reply-${replySeq}`, text))
      }
    })

    await controller.start()
    expect(liveTalkSvc.hasActiveSession(sid)).toBe(true)

    // 1st spoken utterance starts the first turn.
    await controller.enqueueUtterance(new Uint8Array(64))
    await adapter.onFirstTurnEntered
    expect(agent.status).toBe('running')

    // 2nd spoken utterance arrives DURING the first running turn and enters via `agent.steer` inbox!
    await controller.enqueueUtterance(new Uint8Array(64))
    adapter.releaseFirstTurn()

    // Wait for the agent to finish both turns and both replies to be auto-spoken.
    await agent.whenIdle()
    await vi.waitFor(() => { expect(spokenTexts).toHaveLength(2) }, { timeout: 5_000 })
    await Promise.all(repliesSpoken)

    expect(spokenTexts).toEqual([
      'Done, YouTube is playing the song now.',
      'Volume turned up to 80 percent.',
    ])

    off()
    await controller.stop()
    expect(liveTalkSvc.hasActiveSession(sid)).toBe(false)
  })

  it('emits live-talk/task-completed automatically after a successful multi-step Live talk turn', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const liveTalkSvc = new LiveTalkService(ctx)

    const completed: Array<{
      sessionId: string
      utterance: string
      toolNames?: readonly string[]
      signals?: readonly string[]
      detail?: string
    }> = []
    const failed: Array<{ sessionId: string; utterance: string; reason?: string; toolNames?: readonly string[]; detail?: string }> = []
    ctx.on('live-talk/task-completed', (outcome) => {
      completed.push({
        sessionId: outcome.sessionId,
        utterance: outcome.utterance,
        ...outcome.toolNames === undefined ? {} : { toolNames: outcome.toolNames },
        ...outcome.signals === undefined ? {} : { signals: outcome.signals },
        ...outcome.detail === undefined ? {} : { detail: outcome.detail },
      })
    })
    ctx.on('live-talk/turn-failed', (outcome) => {
      failed.push({
        sessionId: outcome.sessionId,
        utterance: outcome.utterance,
        ...outcome.reason === undefined ? {} : { reason: outcome.reason },
        ...outcome.toolNames === undefined ? {} : { toolNames: outcome.toolNames },
        ...outcome.detail === undefined ? {} : { detail: outcome.detail },
      })
    })

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('live-talk-outcome') })
    liveTalkSvc.setActive({ sessionId: session.id, active: true })

    // Turn 1: two successful tool calls -> emits playbook candidate event.
    const c1 = brandString<ToolCallId>('c-1')
    const c2 = brandString<ToolCallId>('c-2')
    const c3 = brandString<ToolCallId>('c-3')
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Open YouTube and play a song by Arijit Singh' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId: c1, name: 'chrome_navigate', arguments: '{}' })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({ callId: c1, isError: false, content: [{ type: 'text', text: 'navigated' }] }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 2, callId: c2, name: 'desktop_click', arguments: '{}' })
    session.append('tool/result', {
      turn: 1,
      step: 2,
      message: createToolResultMessage({ callId: c2, isError: false, content: [{ type: 'text', text: 'clicked play' }] }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Turn 2: tool errored -> must NOT emit task-completed.
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Open broken app' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('tool/call', { turn: 2, step: 1, callId: c3, name: 'desktop_click', arguments: '{}' })
    session.append('tool/result', {
      turn: 2,
      step: 1,
      message: createToolResultMessage({ callId: c3, isError: true, content: [{ type: 'text', text: 'not found' }] }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

    // Turn 3: a step fails, the next one works around it and the turn finishes -> a recovered success.
    const c4 = brandString<ToolCallId>('c-4')
    const c5 = brandString<ToolCallId>('c-5')
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Open Calculator' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('tool/call', { turn: 3, step: 1, callId: c4, name: 'desktop_element', arguments: '{}' })
    session.append('tool/result', {
      turn: 3,
      step: 1,
      message: createToolResultMessage({ callId: c4, isError: true, content: [{ type: 'text', text: 'no window' }] }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 3, step: 2, callId: c5, name: 'desktop_open', arguments: '{}' })
    session.append('tool/result', {
      turn: 3,
      step: 2,
      message: createToolResultMessage({ callId: c5, isError: false, content: [{ type: 'text', text: 'opened' }] }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

    expect(completed).toEqual([{
      sessionId: session.id,
      utterance: 'Open YouTube and play a song by Arijit Singh',
      toolNames: ['chrome_navigate', 'desktop_click'],
    }, {
      sessionId: session.id,
      utterance: 'Open Calculator',
      toolNames: ['desktop_open'],
      signals: ['recovered-after-error'],
      detail: 'Recovered after desktop_element failed: no window',
    }])
    expect(failed).toEqual([{
      sessionId: session.id,
      utterance: 'Open broken app',
      reason: 'tool-error',
      toolNames: ['desktop_click'],
      detail: 'not found',
    }])
  })

  it('recovers phase from transcribe and sendMessage failures without getting stuck', async () => {
    const sid = brandString<SessionId>('live-recover')
    let shouldFailTranscribe = true
    let shouldFailSend = true
    const sent: string[] = []
    const controller = new LiveTalkController({
      sessionId: sid,
      setHostActive: async () => {},
      startCapture: async () => async () => {},
      transcribe: async () => {
        if (shouldFailTranscribe) throw new Error('ASR timeout')
        return { text: 'Open Notepad', language: 'en' }
      },
      sendMessage: async (text) => {
        if (shouldFailSend) throw new Error('Prompt rejected')
        sent.push(text)
      },
      isTurnRunning: () => false,
      async* speak() { /* unused */ },
      createPlayer: () => makePlayer(),
    })

    await controller.start()
    await controller.enqueueUtterance(new Uint8Array(32))
    expect(controller.state.getSnapshot()).toMatchObject({ active: true, phase: 'listening', error: 'ASR timeout' })

    shouldFailTranscribe = false
    await controller.enqueueUtterance(new Uint8Array(32))
    expect(controller.state.getSnapshot()).toMatchObject({ active: true, phase: 'listening', error: 'Prompt rejected' })

    shouldFailSend = false
    await controller.enqueueUtterance(new Uint8Array(32))
    expect(sent).toEqual(['Open Notepad'])
    expect(controller.state.getSnapshot()).toMatchObject({ active: true, phase: 'working', lastTranscript: 'Open Notepad' })
    expect(controller.state.getSnapshot().error).toBeUndefined()

    await controller.stop()
  })
})

describe('making a Session quick to answer by voice', () => {
  it('lowers the reasoning effort and loads the desktop tools while Live talk is on, then restores the effort', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    // A model that offers low and high reasoning effort.
    class ReasoningAdapter extends ScriptedLiveTalkAdapter {
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({
          id: model, provider, name: 'Scripted',
          reasoning: { efforts: ['low', 'high'].map(id => ({ id: brandString<ReasoningEffortId>(id), name: id })) },
        } as LlmResolvedModelInfo)
      }
    }
    ctx.llm.registerAdapter(['mock'], new ReasoningAdapter())
    ctx.tools.register(defineTool({
      name: 'screen', description: 'The screen operation.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute() { return Promise.resolve('ran') },
    }), { group: { name: 'desktop', description: 'operate the desktop' } })
    const liveTalk = new LiveTalkService(ctx, LiveTalkConfig({ outputMeter: false }))
    const sid = brandString<SessionId>('quick-voice')
    const agent = await ctx.agentLoop.create(sid, { provider: 'mock', model: 'scripted' })
    agent.model.select({ provider: 'mock', model: 'scripted', reasoningEffort: brandString<ReasoningEffortId>('high') })

    liveTalk.setActive({ sessionId: sid, active: true })
    await vi.waitFor(() => { expect(agent.model.current()?.reasoningEffort).toBe('low') })
    expect(ctx.tools.groups.isLoaded(agent, 'desktop')).toBe(true)

    liveTalk.setActive({ sessionId: sid, active: false })
    expect(agent.model.current()?.reasoningEffort).toBe('high')
  })
})
