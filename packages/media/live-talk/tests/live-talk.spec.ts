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
import SessionStore, { Session, type SessionId } from '@hackdevcode/dsh-session'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SystemPromptService from '@hackdevcode/dsh-system-prompt'
import TextToSpeech from '@hackdevcode/dsh-text-to-speech'
import type { SynthesisProviderId } from '@hackdevcode/dsh-text-to-speech/types'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import LiveTalkService, { LIVE_TALK_GUIDANCE_SECTION, LIVE_TALK_GUIDANCE_TEXT } from '../src/index.ts'
import {
  isStopPhrase,
  LiveTalkController,
  type LiveCaptureCallbacks,
  type LivePcmPlayer,
} from '../src/client/index.ts'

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

describe('V5 Live talk client state machine', () => {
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
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    const liveTalk = new LiveTalkService(ctx)
    const promptSvc = ctx.systemPrompt

    const liveSid = brandString<SessionId>('s-live')
    const plainSid = brandString<SessionId>('s-plain')
    const liveSession = Session.create(liveSid)
    const plainSession = Session.create(plainSid)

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
})

describe('V5 Live talk reply hand-off', () => {
  it('names the newest assistant reply with text of an active Live talk Session, and nothing otherwise', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPromptService)
    const liveTalk = new LiveTalkService(ctx)
    const sessionId = brandString<SessionId>('s-reply')
    const session = ctx.sessions.create(sessionId, { meta: { cwd: '/work' } })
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
    await ctx.plugin(SessionProjectionRegistry)
    const liveTalkSvc = new LiveTalkService(ctx)

    const completed: Array<{ sessionId: string; utterance: string; toolNames?: readonly string[] }> = []
    const failed: Array<{ sessionId: string; utterance: string; reason?: string; toolNames?: readonly string[]; detail?: string }> = []
    ctx.on('live-talk/task-completed', (outcome) => {
      completed.push({
        sessionId: outcome.sessionId,
        utterance: outcome.utterance,
        ...outcome.toolNames === undefined ? {} : { toolNames: outcome.toolNames },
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

    const session = ctx.sessions.create()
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

    expect(completed).toEqual([{
      sessionId: session.id,
      utterance: 'Open YouTube and play a song by Arijit Singh',
      toolNames: ['chrome_navigate', 'desktop_click'],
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
    const controller = new LiveTalkController({
      sessionId: sid,
      setHostActive: async () => {},
      startCapture: async () => async () => {},
      transcribe: async () => {
        if (shouldFailTranscribe) throw new Error('ASR timeout')
        return { text: 'Open Notepad', language: 'en' }
      },
      sendMessage: async () => { throw new Error('Prompt rejected') },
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

    await controller.stop()
  })
})
