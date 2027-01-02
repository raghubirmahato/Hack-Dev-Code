/**
 * Authenticated, cancellation-aware Client access to paced read-aloud. The Client asks for one segment of a reply at
 * a time, so text the listener has not reached is never submitted for synthesis.
 * @module @hackdevcode/dsh-read-aloud
 */
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-session'
import type {} from '@hackdevcode/dsh-session-persistence'
import { SpeechSynthesisError } from '@hackdevcode/dsh-text-to-speech'
import type { SynthesisProviderView, SynthesisSnapshot, VoiceState } from '@hackdevcode/dsh-text-to-speech/types'
import { Remote, RemoteError, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import { pcmFrames } from './frames.ts'
import { quickVoice, selectVoiceForText, spokenSentences, summarizeForSpeech, type ResolvedVoiceRoute, type SpeechLanguageHint } from './language-routing.ts'
import { findReply, replyAt, type StoredReply } from './message.ts'
import { segmentSpeech, type SegmentRule } from './segments.ts'
import { speechText } from './speech-text.ts'
import type {
  AudioFrame, ReadAloudStatus, ReadingPlan, ReadingTarget, SampleRequest, SegmentRequest, SpeakTextRequest, VoiceSelection,
} from './types.ts'

export type * from './types.ts'
export { detectSpeechLanguage, detectSpeechScript, selectVoiceForText, summarizeForSpeech } from './language-routing.ts'
export type { ResolvedVoiceRoute, RoutedSpeechLanguage, SpeechLanguageHint, SpeechScript } from './language-routing.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Experimental read-aloud Remote controller. */
    readAloud: ReadAloudController
  }
}

/** Pacing of one reading; both values trade cost after an early stop against the number of requests. */
export interface Config {
  /** Estimated spoken length, in seconds, of the text one synthesis request carries. */
  segmentSeconds: number
  /** The Client requests the next segment once this many seconds of received audio, or fewer, remain unplayed. */
  dispatchBelowSeconds: number
}

/** Longest wait of a Live talk reply for a voice that is being loaded from disk. */
const VOICE_LOAD_WAIT_MS = 2500
/** How often that wait looks again. */
const VOICE_LOAD_POLL_MS = 50
/** Text whose routing gives the voice of each language, for loading voices ahead. */
const VOICE_PROBES: readonly (readonly [text: string, language: string])[] = [['a', 'en'], ['\u0915', 'hi'], ['\u0915', 'ne']]

/** Audio in one frame sent to the Client, in milliseconds. */
const FRAME_MS = 200
/** Bytes per sample of 16-bit mono PCM. */
const SAMPLE_BYTES = 2
/** The sentence `sample` speaks, by language. The Host owns the text, so a Client cannot have other text spoken. */
const SAMPLE_TEXT: ReadonlyMap<string, string> = new Map([
  ['en', 'Hello, this is how read aloud sounds.'],
  ['hi', '\u0928\u092e\u0938\u094d\u0924\u0947, \u092f\u0939 \u0939\u093f\u0902\u0926\u0940 \u0906\u0935\u093e\u091c\u093c \u0915\u093e \u0928\u092e\u0942\u0928\u093e \u0939\u0948\u0964'],
  ['ne', '\u0928\u092e\u0938\u094d\u0924\u0947, \u092f\u094b \u0928\u0947\u092a\u093e\u0932\u0940 \u0906\u0935\u093e\u091c\u0915\u094b \u0928\u092e\u0941\u0928\u093e \u0939\u094b\u0964'],
])
/** Spoken for a language without a sentence of its own. */
const FALLBACK_SAMPLE = 'Hello, this is how read aloud sounds.'

function selected(snapshot: SynthesisSnapshot): SynthesisProviderView | undefined {
  return snapshot.providers.find(provider => provider.id === snapshot.selected)
}

function stateOf(provider: SynthesisProviderView): ReadAloudStatus['state'] {
  if (provider.availability.phase === 'ready') return 'ready'
  return provider.availability.phase === 'unavailable' ? 'sign-in-required' : 'unavailable'
}

function statusOf(snapshot: SynthesisSnapshot): ReadAloudStatus {
  const provider = selected(snapshot)
  if (provider === undefined) return { state: 'unavailable' }
  const allVoices = snapshot.providers.length > 1
    ? snapshot.providers.flatMap(entry => entry.voices)
    : undefined
  return {
    state: stateOf(provider),
    synthesis: {
      voices: provider.voices,
      voice: provider.voice,
      sampleRate: provider.audio.sampleRate,
      ...snapshot.voiceByLanguage === undefined ? {} : { voiceByLanguage: snapshot.voiceByLanguage },
      ...allVoices === undefined ? {} : { allVoices },
    },
  }
}

/** Read-aloud calls never activate, read from, or submit to an Agent, and append no Session event. */
export default class ReadAloudController extends TypertRemoteService {
  static inject = ['textToSpeech', 'typert', 'sessions', 'sessionPersistence']
  static Config: z<Config> = z.object({
    segmentSeconds: z.number().min(5).max(300).default(30),
    dispatchBelowSeconds: z.number().min(1).max(300).default(15),
  })

  /** The English voices being fetched, one after the other. */
  private warming: Promise<void> | undefined

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'readAloud')
  }

  /**
   * Follow whether a reading can start and which voices exist, so the Client offers the action only while it can and
   * shows the saved voice.
   * @param signal - Client observation lifetime.
   * @returns the current status, then each change of it.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<ReadAloudStatus> {
    let last: string | undefined
    for await (const snapshot of this.ctx.textToSpeech.follow(signal)) {
      const status = statusOf(snapshot), key = JSON.stringify(status)
      if (key === last) continue
      last = key
      yield status
    }
  }

  /**
   * Save the voice or per-language voice overrides that readings started afterwards use.
   * @param selection - default voice and/or per-language overrides.
   */
  @Remote
  async configure(selection: VoiceSelection): Promise<void> {
    await this.ctx.textToSpeech.configure({
      ...selection.voice === undefined ? {} : { voice: selection.voice },
      ...selection.voiceByLanguage === undefined ? {} : { voiceByLanguage: selection.voiceByLanguage },
    })
  }

  /**
   * Locate one finalized assistant message and cut its readable text into segments, picking the voice
   * automatically by script/language (Devanagari -> Piper Hindi/Nepali, Latin -> Kokoro English) with overrides.
   * @param target - Session, message, and optional language hint.
   * @param signal - Client cancellation.
   * @returns the message's log position, its segments, the voice, and the pacing and audio facts; no text leaves the Host.
   */
  @Remote({ resources: { session: target => target.sessionId } })
  async plan(target: ReadingTarget, signal: AbortSignal): Promise<ReadingPlan> {
    signal.throwIfAborted()
    const snapshot = this.ctx.textToSpeech.snapshot()
    const fallbackProvider = this.provider()
    const reply = await this.reply(target, undefined, signal)
    const spoken = speechText(reply.markdown)
    const route = selectVoiceForText(snapshot, spoken, {
      ...target.languageHint === undefined ? {} : { conversationLanguage: target.languageHint },
    })
    const provider = route?.provider ?? fallbackProvider
    return {
      seq: reply.seq,
      segments: segmentSpeech(spoken, this.rule(provider)),
      dispatchBelowMs: this.config.dispatchBelowSeconds * 1000,
      sampleRate: provider.audio.sampleRate,
      voice: route?.voice ?? provider.voice,
    }
  }

  /**
   * Synthesize one planned segment in the plan's voice. The range must be a segment of the message under the current
   * configuration, so a Client cannot have other text spoken.
   * @param request - message position, one segment of its plan, and the plan's voice.
   * @param signal - Client cancellation; it ends the provider request.
   * @returns frames of whole PCM samples in playback order.
   */
  @Remote({ mode: 'stream', resources: { session: request => request.sessionId } })
  async *synthesize(request: SegmentRequest, signal: AbortSignal): AsyncIterable<AudioFrame> {
    signal.throwIfAborted()
    const snapshot = this.ctx.textToSpeech.snapshot()
    const provider = snapshot.providers.find(entry => entry.voices.includes(request.voice)) ?? this.provider()
    const text = speechText((await this.reply(request, request.seq, signal)).markdown)
    if (!segmentSpeech(text, this.rule(provider)).some(segment => segment.start === request.start && segment.end === request.end)) {
      throw new RemoteError('readAloud/stale-plan', 'The range is not a segment of this message', { reason: 'range-mismatch' })
    }
    if (!provider.voices.includes(request.voice)) {
      throw new RemoteError('readAloud/stale-plan', 'The provider does not offer the voice of this plan', { reason: 'voice-not-offered' })
    }
    yield* this.speak(provider, text.slice(request.start, request.end), request.voice, signal)
  }

  /**
   * Speak the Host's sample sentence in one voice, so a listener can choose between voices.
   * @param request - voice to hear and the language of the sentence.
   * @param signal - Client cancellation; it ends the provider request.
   * @returns frames of whole PCM samples in playback order, at the provider's sample rate.
   */
  @Remote({ mode: 'stream' })
  async *sample(request: SampleRequest, signal: AbortSignal): AsyncIterable<AudioFrame> {
    signal.throwIfAborted()
    const snapshot = this.ctx.textToSpeech.snapshot()
    const provider = snapshot.providers.find(entry => entry.voices.includes(request.voice)) ?? this.provider()
    for await (const frame of this.speak(provider, SAMPLE_TEXT.get(request.language) ?? FALLBACK_SAMPLE, request.voice, signal)) {
      yield { ...frame, sampleRate: provider.audio.sampleRate }
    }
  }

  /**
   * Synthesize a short spoken reply directly for Live talk using script/language-aware voice routing.
   * @param request - reply text, optional language hint, and optional summarization flag.
   * @param signal - Client cancellation (e.g. barge-in stops synthesis immediately).
   * @returns PCM audio frames annotated with their provider's `sampleRate`.
   */
  @Remote({ mode: 'stream' })
  async *speakText(request: SpeakTextRequest, signal: AbortSignal): AsyncIterable<AudioFrame> {
    signal.throwIfAborted()
    const hint: SpeechLanguageHint = request.languageHint === undefined ? {} : { lastDetectedSpeechLanguage: request.languageHint }
    const spoken = request.summarize === true ? summarizeForSpeech(request.text, undefined, hint) : speechText(request.text)
    if (spoken.trim().length === 0) return
    const snapshot = this.ctx.textToSpeech.snapshot()
    const route = selectVoiceForText(snapshot, spoken, hint)
    const { provider, voice } = route === undefined ? { provider: this.provider(), voice: this.provider().voice }
      : await this.loadedVoice(snapshot, route, signal)
    if (route === undefined) await this.voiceLoaded(provider, voice, signal)
    for (const sentence of spokenSentences(spoken.slice(0, provider.maxCharacters))) {
      for await (const frame of this.speak(provider, sentence, voice, signal)) {
        yield { ...frame, sampleRate: provider.audio.sampleRate }
      }
    }
  }

  /** The preferred voice, or the small one while the preferred one is still being downloaded. */
  private async loadedVoice(snapshot: SynthesisSnapshot, route: ResolvedVoiceRoute, signal: AbortSignal): Promise<ResolvedVoiceRoute> {
    const quick = quickVoice(snapshot, route)
    try {
      // With a small voice at hand, downloading the large one is left to `warmEnglish`, which fetches the small one first.
      await this.voiceLoaded(route.provider, route.voice, signal, quick !== undefined)
      return route
    } catch (error) {
      signal.throwIfAborted()
      if (quick === undefined) throw error
      await this.voiceLoaded(quick.provider, quick.voice, signal)
      void this.warmEnglish(snapshot, route)
      return quick
    }
  }

  /**
   * Load the voices that are already on this computer, so the first Live talk reply does not wait for them. Without an
   * English voice, the small one is downloaded first, so that it speaks within seconds, and then the preferred one;
   * Hindi and Nepali voices are downloaded with their first reply.
   */
  @Remote
  warmVoices(): Promise<void> {
    void this.warm(this.ctx.textToSpeech.snapshot())
    return Promise.resolve()
  }

  /** One voice after the other: loading several at once makes the first answer wait for all of them. */
  private async warm(snapshot: SynthesisSnapshot): Promise<void> {
    const routes = VOICE_PROBES.flatMap(([text, language]) => {
      const route = selectVoiceForText(snapshot, text, { conversationLanguage: language })
      return route?.language === language ? [route] : []
    })
    const english = routes.find(route => route.language === 'en')
    if (english !== undefined) await this.prepareSpeakingEnglish(snapshot, english)
    for (const route of routes) {
      if (route !== english) await this.prepareVoice(route.provider, route.voice, true)
    }
    if (english !== undefined) await this.warmEnglish(snapshot, english)
  }

  /** Load the preferred English voice when it is installed, otherwise the small one, downloading it when needed. */
  private async prepareSpeakingEnglish(snapshot: SynthesisSnapshot, route: ResolvedVoiceRoute): Promise<void> {
    await this.prepareVoice(route.provider, route.voice, true)
    if (this.ctx.textToSpeech.voiceState(route.provider.id, route.voice) === 'ready') return
    const quick = quickVoice(snapshot, route)
    if (quick !== undefined) await this.prepareVoice(quick.provider, quick.voice, false)
  }

  private warmEnglish(snapshot: SynthesisSnapshot, route: ResolvedVoiceRoute): Promise<void> {
    this.warming ??= this.fetchEnglish(snapshot, route).finally(() => { this.warming = undefined })
    return this.warming
  }

  private async fetchEnglish(snapshot: SynthesisSnapshot, route: ResolvedVoiceRoute): Promise<void> {
    await this.prepareSpeakingEnglish(snapshot, route)
    await this.prepareVoice(route.provider, route.voice, false)
  }

  /** Load a voice and tell whether that worked; the reply that needs the voice reports a failure. */
  private async prepareVoice(provider: SynthesisProviderView, voice: string, installedOnly: boolean): Promise<boolean> {
    try {
      await this.ctx.textToSpeech.prepareVoice(provider.id, voice, installedOnly)
      return true
    } catch (error) {
      this.ctx.logger.warn('read-aloud: voice %s could not be prepared: %s', voice, error)
      return false
    }
  }

  /**
   * Wait briefly for a voice that loads from disk. A voice that is still being downloaded fails at once, so the caller
   * speaks with the system voice instead of staying silent; the download goes on. So does one that cannot be prepared,
   * for example without a network.
   */
  private async voiceLoaded(
    provider: SynthesisProviderView, voice: string, signal: AbortSignal, installedOnly = false,
  ): Promise<void> {
    const state = (): VoiceState => this.ctx.textToSpeech.voiceState(provider.id, voice)
    if (state() === 'ready') return
    let failed = false
    if (state() === 'loading') {
      void this.prepareVoice(provider, voice, installedOnly).then((prepared) => { failed = !prepared || (installedOnly && state() !== 'ready') })
    }
    const deadline = Date.now() + VOICE_LOAD_WAIT_MS
    const waiting = (): boolean => !failed && state() === 'loading' && Date.now() < deadline
    while (waiting()) {
      await delay(VOICE_LOAD_POLL_MS, undefined, { signal })
    }
    if (state() !== 'ready') {
      throw synthesisFailure(new SpeechSynthesisError('service-unavailable', `The voice ${voice} is still being prepared`))
    }
  }

  /** One synthesis as frames; every failure but the caller's cancellation is reported as a synthesis failure. */
  private async *speak(provider: SynthesisProviderView, text: string, voice: string, signal: AbortSignal): AsyncIterable<AudioFrame> {
    const frameBytes = Math.round(provider.audio.sampleRate * FRAME_MS / 1000) * SAMPLE_BYTES
    try {
      const spec = this.ctx.textToSpeech.resolve({ providerId: provider.id, text, voice })
      for await (const frame of pcmFrames(this.ctx.textToSpeech.synthesize(spec, signal), frameBytes)) {
        yield { pcm: Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength).toString('base64') }
      }
    } catch (error) {
      signal.throwIfAborted()
      throw synthesisFailure(error)
    }
  }

  private rule(provider: SynthesisProviderView): SegmentRule {
    return { targetMs: this.config.segmentSeconds * 1000, maxCharacters: provider.maxCharacters }
  }

  /** The configured provider's facts and current voice; segmentation and audio decoding depend on the facts. */
  private provider(): SynthesisProviderView {
    const snapshot = this.ctx.textToSpeech.snapshot(), provider = selected(snapshot)
    if (provider === undefined) {
      const unavailable = `Speech synthesis provider is unavailable: ${snapshot.selected}`
      throw synthesisFailure(new SpeechSynthesisError('service-unavailable', unavailable))
    }
    return provider
  }

  /**
   * Read the message from storage. A live Session is flushed first, because its newest events may not be stored yet,
   * and reports its own log length; a stored one reports the length its backend has at hand.
   */
  private async reply(target: ReadingTarget, seq: number | undefined, signal: AbortSignal): Promise<StoredReply> {
    const live = this.ctx.sessions.get(target.sessionId)
    const stored = live === undefined ? await this.ctx.sessionPersistence.stat(target.sessionId) : undefined
    let reply: StoredReply | undefined
    if (live !== undefined || stored !== undefined) {
      if (live !== undefined) await this.ctx.sessions.flush(live)
      await using handle = await this.ctx.sessionPersistence.open(target.sessionId, 'read')
      reply = seq === undefined
        ? await findReply(handle, target.messageId, live?.seq ?? stored?.eventCount, signal)
        : await replyAt(handle, target.messageId, seq, signal)
    }
    if (reply === undefined) {
      throw new RemoteError('readAloud/message-not-found', 'The Session holds no such assistant message', { reason: 'message-not-found' })
    }
    return reply
  }
}

function synthesisFailure(error: unknown): RemoteError<'readAloud/synthesis-failed'> {
  const reason = error instanceof Error ? error.message : String(error)
  const details = error instanceof SpeechSynthesisError ? { reason, code: error.code } : { reason }
  return new RemoteError('readAloud/synthesis-failed', reason, details)
}
