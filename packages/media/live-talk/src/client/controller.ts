/** Framework-neutral Live talk client state machine: hands-free VAD, inbox steering, auto-speak, barge-in, and stop phrases. */
import { createSnapshotStore, type SnapshotStore } from '@hackdevcode/dsh-client-store'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type { LiveTalkOutcomeRequest, LiveTalkPhase } from '../types.ts'

/** Observable snapshot rendered by the composer Live button and status indicator. */
export interface LiveTalkState {
  readonly active: boolean
  readonly phase: LiveTalkPhase
  readonly lastLanguage?: string
  readonly lastTranscript?: string
  readonly error?: string
}

/** Minimal PCM player interface supporting immediate barge-in shutdown. */
export interface LivePcmPlayer {
  enqueue(pcm: Uint8Array, sampleRate: number): void
  bufferedSeconds(): number
  close(): void
}

/** Callbacks invoked by hands-free microphone capture while Live talk is active. */
export interface LiveCaptureCallbacks {
  /** Fired as soon as VAD detects speech onset; triggers immediate barge-in if speaking. */
  readonly onSpeechStart: () => void
  /** Fired when VAD detects end of an utterance, yielding canonical 16 kHz mono WAV bytes. */
  readonly onUtterance: (wav: Uint8Array) => void
  /** Fired if microphone capture is interrupted. */
  readonly onError: (error: Error) => void
}

/** Audio frame yielded by Host speech synthesis for live playback. */
export interface LiveAudioFrame {
  readonly pcm: string
  readonly sampleRate?: number
}

/** Injectable browser & Remote ports driving {@link LiveTalkController}. */
export interface LiveTalkPorts {
  readonly sessionId: SessionId
  setHostActive(sessionId: SessionId, active: boolean): Promise<void>
  startCapture(callbacks: LiveCaptureCallbacks): Promise<() => Promise<void>>
  /** Transcribe one utterance with dictation clean-up turned OFF for minimum latency. */
  transcribe(wav: Uint8Array, signal: AbortSignal): Promise<{ readonly text: string; readonly language?: string }>
  /** Send transcribed speech into the active conversation (`steer` when running, `queue` when idle). */
  sendMessage(text: string, mode: 'queue' | 'steer'): Promise<void>
  /** Whether the active conversation currently has a running agent turn. */
  isTurnRunning(): boolean
  /** Stream synthesized speech for an assistant reply (summarized for long replies, routed by language). */
  speak(text: string, languageHint: string | undefined, signal: AbortSignal): AsyncIterable<LiveAudioFrame>
  createPlayer(): LivePcmPlayer
  /**
   * Speak plain text with a voice that needs no download, such as the system voice. Used when the Host voice gives
   * no audio in time (still downloading, not set up, failed). Resolves when speech ends or `signal` aborts.
   */
  speakFallback?: (text: string, languageHint: string | undefined, signal: AbortSignal) => Promise<void>
  /** Optional outcome reporter for V7 self-improvement ingestion. */
  reportOutcome?: (outcome: LiveTalkOutcomeRequest) => Promise<void>
}

/** How long Live talk waits for the Host voice's first audio before speaking with the fallback voice. */
export const FIRST_AUDIO_TIMEOUT_MS = 6_000

/** How long after the system voice stops the microphone still counts what it hears as that voice. */
const SYSTEM_VOICE_TAIL_MS = 1_500

/** Longest reply text the fallback voice reads; the full reply stays on screen. */
const FALLBACK_SPEECH_CHARS = 400

/**
 * Turn a Markdown reply into short plain text for a voice that cannot summarize: drops code, links and markup, and
 * keeps whole sentences up to {@link FALLBACK_SPEECH_CHARS}.
 * @param markdown - the reply as shown.
 * @returns text to speak.
 */
export function speakableText(markdown: string): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/^\s*(?:[#>*+-]|\d+\.)\s+/gmu, '')
    .replace(/[*_~]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (plain.length <= FALLBACK_SPEECH_CHARS) return plain
  const cut = plain.slice(0, FALLBACK_SPEECH_CHARS)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
  return end > 40 ? cut.slice(0, end + 1) : `${cut.trimEnd()}...`
}

const STOP_PHRASES: readonly string[] = [
  'stop listening',
  'goodbye',
  'good bye',
  'bye bye',
  'stop live talk',
  'end live talk',
  'exit live talk',
]

const CORRECTION_PHRASES: readonly string[] = [
  "no that's wrong",
  'no thats wrong',
  "that's wrong",
  'thats wrong',
  'no not that',
  'wrong one',
  'stop',
]

function normalizeSpoken(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[.,!?;:"\u0964]+/gu, '')
    .replace(/\s+/gu, ' ')
}

/**
 * Determine whether a spoken utterance asks to end Live talk mode.
 * @param text - raw transcribed utterance.
 * @returns true for phrases like `"stop listening"` or `"goodbye"`.
 */
export function isStopPhrase(text: string): boolean {
  const normalized = normalizeSpoken(text)
  return STOP_PHRASES.includes(normalized)
}

/**
 * Determine whether a spoken utterance signals a live-talk failure or user correction for self-improvement tracking.
 * @param text - raw transcribed utterance.
 * @returns `'user-stop'`, `'user-correction'`, or `undefined`.
 */
export function classifyLiveCorrection(text: string): 'user-stop' | 'user-correction' | undefined {
  const normalized = normalizeSpoken(text)
  if (normalized === 'stop') return 'user-stop'
  if (CORRECTION_PHRASES.some(phrase => normalized === phrase || normalized.startsWith(`${phrase} `))) {
    return 'user-correction'
  }
  return undefined
}

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/**
 * Coordinates continuous hands-free listening, fast `cleanup: false` transcription, inbox steering into
 * running turns, auto-spoken summarized replies, instant barge-in on speech onset, and voice stop phrases.
 */
export class LiveTalkController {
  /** Observable snapshot for React composer indicators and tests. */
  readonly state: SnapshotStore<LiveTalkState> = createSnapshotStore<LiveTalkState>({
    active: false,
    phase: 'idle',
  })

  private stopCapture: (() => Promise<void>) | undefined
  private sessionAbort: AbortController | undefined
  private speakAbort: AbortController | undefined
  /** True while the system voice speaks; browser echo cancellation does not cover it, so the microphone hears it. */
  private systemVoiceSpeaking = false
  /** Utterances ending before this time are the system voice's own tail and are dropped. */
  private deafUntil = 0
  private activePlayer: LivePcmPlayer | undefined
  private drainTimer: ReturnType<typeof setTimeout> | undefined
  private spokenMessages = new Set<string>()
  private utteranceQueue: Promise<void> = Promise.resolve()
  private lastUserUtterance = ''
  private lastSpokenLanguage: string | undefined

  /** @param ports - injected capture, transcription, inbox submission, TTS, and playback seams. */
  constructor(private readonly ports: LiveTalkPorts) {}

  /**
   * Enter Live talk mode: enable Host guidance and open continuous hands-free microphone capture.
   */
  async start(): Promise<void> {
    if (this.state.getSnapshot().active) return
    const abort = new AbortController()
    this.sessionAbort = abort
    this.state.set({ active: true, phase: 'listening' })
    try {
      await this.ports.setHostActive(this.ports.sessionId, true)
      if (abort.signal.aborted) return
      const disposer = await this.ports.startCapture({
        onSpeechStart: () => { this.bargeIn() },
        onUtterance: (wav) => { void this.enqueueUtterance(wav) },
        onError: (error) => {
          this.state.set({ active: false, phase: 'idle', error: error.message })
          void this.stop()
        },
      })
      if (isAborted(abort.signal)) {
        await disposer()
        return
      }
      this.stopCapture = disposer
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.state.set({ active: false, phase: 'idle', error: message })
      this.sessionAbort = undefined
      await this.ports.setHostActive(this.ports.sessionId, false).catch(() => {
        // Best-effort Host cleanup when Live talk failed to start.
      })
      throw error
    }
  }

  /**
   * Leave Live talk mode cleanly: stop microphone, silence any playing speech, and disable Host guidance.
   */
  async stop(): Promise<void> {
    this.sessionAbort?.abort(
      /* plain-error: AbortSignal cancellation reason for stopping Live talk. */ new Error('Live talk ended'),
    )
    this.sessionAbort = undefined
    this.stopSpeaking()
    const disposer = this.stopCapture
    this.stopCapture = undefined
    this.state.set({ active: false, phase: 'idle' })
    if (disposer !== undefined) {
      try { await disposer() } catch (_captureDisposeError) {
        // Microphone teardown errors must not prevent exiting Live talk cleanly.
      }
    }
    try { await this.ports.setHostActive(this.ports.sessionId, false) } catch (_hostCleanupError) {
      // Disconnected Host will reset Live talk guidance on reconnect or disposal.
    }
  }

  /** Toggle Live talk on or off. */
  async toggle(): Promise<void> {
    if (this.state.getSnapshot().active) await this.stop()
    else await this.start()
  }

  /**
   * Barge-in handler: if the agent is currently speaking, stop audio playback and cancel TTS synthesis at once.
   */
  bargeIn(): void {
    const snap = this.state.getSnapshot()
    if (!snap.active) return
    // Speech heard while the system voice talks is most likely that voice itself.
    if (this.systemVoiceSpeaking) return
    if (this.speakAbort !== undefined || this.activePlayer !== undefined || snap.phase === 'speaking') {
      this.stopSpeaking()
      this.state.set({ ...snap, phase: 'listening' })
    }
  }

  /**
   * Reflect active turn execution status in the visible composer state (`working` vs `listening`).
   * @param running - whether the Session currently has an in-flight turn.
   */
  notifyTurnState(running: boolean): void {
    const snap = this.state.getSnapshot()
    if (!snap.active || snap.phase === 'speaking') return
    const nextPhase: LiveTalkPhase = running ? 'working' : 'listening'
    if (snap.phase !== nextPhase) this.state.set({ ...snap, phase: nextPhase })
  }

  /**
   * Automatically speak a finished assistant reply while Live talk is active.
   * Deduplicates by `messageId`, uses the last detected spoken language as a hint, and returns to
   * `listening` once playback completes or immediately upon barge-in.
   * @param messageId - stable assistant message identifier.
   * @param markdown - assistant reply text (summarized by the Host for speech while full text stays on screen).
   */
  async onAssistantReply(messageId: string, markdown: string): Promise<void> {
    const snap = this.state.getSnapshot()
    if (!snap.active || this.spokenMessages.has(messageId) || markdown.trim().length === 0) return
    this.spokenMessages.add(messageId)
    this.stopSpeaking()

    const abort = new AbortController()
    this.speakAbort = abort
    const player = this.ports.createPlayer()
    this.activePlayer = player
    this.state.set({ ...this.state.getSnapshot(), phase: 'speaking' })

    try {
      await this.streamAndDrainSpeech(markdown, player, abort)
    } catch (_speakError) {
      // Speech playback errors or barge-in aborts cleanly return Live talk to hands-free listening.
    } finally {
      if (this.activePlayer === player) {
        this.activePlayer = undefined
        try { player.close() } catch (_closeError) {
          // Closing an already stopped audio output is a safe no-op.
        }
      }
      if (this.speakAbort === abort) this.speakAbort = undefined
      const current = this.state.getSnapshot()
      if (current.active && current.phase === 'speaking') {
        this.state.set({ ...current, phase: this.ports.isTurnRunning() ? 'working' : 'listening' })
      }
    }
  }

  /**
   * Play Host speech frames; gives up when the first audible frame takes longer than `firstFrameMs`.
   * @returns whether any audio played.
   */
  private async playFrames(frames: AsyncIterable<LiveAudioFrame>, player: LivePcmPlayer, signal: AbortSignal,
    firstFrameMs: number): Promise<boolean> {
    const iterator = frames[Symbol.asyncIterator]()
    let heard = false
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      for (;;) {
        const next = iterator.next()
        const step = heard ? await next : await Promise.race([
          next,
          new Promise<'timeout'>((resolve) => { timer = setTimeout(() => { resolve('timeout') }, firstFrameMs) }),
        ])
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        if (step === 'timeout') {
          void next.catch((_lateFrameError: unknown) => undefined)
          return false
        }
        if (step.done === true || signal.aborted) return heard
        const pcm = decodeBase64(step.value.pcm)
        if (pcm.byteLength > 0) {
          player.enqueue(pcm, step.value.sampleRate ?? 24_000)
          heard = true
        }
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (!heard) void iterator.return?.().catch((_closeError: unknown) => undefined)
    }
  }

  private async streamAndDrainSpeech(markdown: string, player: LivePcmPlayer, abort: AbortController): Promise<void> {
    const fallback = this.ports.speakFallback
    if (fallback === undefined) {
      for await (const frame of this.ports.speak(markdown, this.lastSpokenLanguage, abort.signal)) {
        if (abort.signal.aborted) break
        const pcm = decodeBase64(frame.pcm)
        if (pcm.byteLength > 0) player.enqueue(pcm, frame.sampleRate ?? 24_000)
      }
    } else {
      // The Host voice may still be downloading on first use; a reply is never held back for it.
      const hostSpeech = new AbortController()
      const forward = (): void => { hostSpeech.abort(abort.signal.reason) }
      abort.signal.addEventListener('abort', forward, { once: true })
      let heard = false
      try {
        const frames = this.ports.speak(markdown, this.lastSpokenLanguage, AbortSignal.any([abort.signal, hostSpeech.signal]))
        heard = await this.playFrames(frames, player, abort.signal, FIRST_AUDIO_TIMEOUT_MS)
      } catch (_hostSpeechError) {
        // A Host voice that is missing or failing is replaced by the fallback below.
        heard = false
      } finally {
        abort.signal.removeEventListener('abort', forward)
        if (!heard) {
          hostSpeech.abort(
            /* plain-error: AbortSignal cancellation reason for Host TTS fallback timeout. */ new Error(
              'Host voice gave no audio in time',
            ),
          )
        }
      }
      if (!heard && !abort.signal.aborted) {
        this.systemVoiceSpeaking = true
        try {
          await fallback(speakableText(markdown), this.lastSpokenLanguage, abort.signal)
        } finally {
          this.systemVoiceSpeaking = false
          this.deafUntil = Date.now() + SYSTEM_VOICE_TAIL_MS
        }
        return
      }
    }
    if (abort.signal.aborted) return
    const remainingMs = Math.max(0, Math.ceil(player.bufferedSeconds() * 1000))
    if (remainingMs <= 0) return
    await new Promise<void>((resolve) => {
      const onAbort = (): void => {
        if (this.drainTimer !== undefined) { clearTimeout(this.drainTimer); this.drainTimer = undefined }
        resolve()
      }
      abort.signal.addEventListener('abort', onAbort, { once: true })
      this.drainTimer = setTimeout(() => {
        this.drainTimer = undefined
        abort.signal.removeEventListener('abort', onAbort)
        resolve()
      }, remainingMs)
    })
  }

  /**
   * Process one finalized spoken utterance WAV synchronously in queue order.
   * Exposed for deterministic tests alongside automatic VAD capture callbacks.
   * @param wav - canonical 16 kHz mono PCM16 WAV bytes.
   * @returns promise settling after the utterance has been transcribed and handled.
   */
  enqueueUtterance(wav: Uint8Array): Promise<void> {
    if (this.systemVoiceSpeaking || Date.now() < this.deafUntil) return this.utteranceQueue
    this.utteranceQueue = this.utteranceQueue.then(() => this.processUtterance(wav)).catch(() => {
      // Keep the serialized utterance queue alive after an individual transcription failure.
    })
    return this.utteranceQueue
  }

  private async processUtterance(wav: Uint8Array): Promise<void> {
    const signal = this.sessionAbort?.signal
    if (signal === undefined || signal.aborted || !this.state.getSnapshot().active) return
    const prev = this.state.getSnapshot()
    this.state.set({
      active: true,
      phase: 'thinking',
      ...prev.lastLanguage === undefined ? {} : { lastLanguage: prev.lastLanguage },
      ...prev.lastTranscript === undefined ? {} : { lastTranscript: prev.lastTranscript },
    })
    let transcript: { readonly text: string; readonly language?: string }
    try {
      transcript = await this.ports.transcribe(wav, signal)
    } catch (error) {
      if (isAborted(signal) || !this.state.getSnapshot().active) return
      const message = error instanceof Error ? error.message : String(error)
      this.state.set({
        ...this.state.getSnapshot(),
        phase: this.ports.isTurnRunning() ? 'working' : 'listening',
        error: message,
      })
      return
    }
    if (isAborted(signal) || !this.state.getSnapshot().active) return
    const text = transcript.text.trim()
    if (text.length === 0) {
      this.state.set({ ...this.state.getSnapshot(), phase: this.ports.isTurnRunning() ? 'working' : 'listening' })
      return
    }
    if (transcript.language !== undefined && transcript.language.length > 0) {
      this.lastSpokenLanguage = transcript.language
    }

    if (isStopPhrase(text)) {
      await this.stop()
      return
    }

    // Detect live correction or repeated request signals for V7 self-improvement.
    const correction = classifyLiveCorrection(text)
    const normalizedCurrent = normalizeSpoken(text)
    const isRepeat = normalizedCurrent.length >= 6 && normalizedCurrent === normalizeSpoken(this.lastUserUtterance)
    if (this.ports.reportOutcome !== undefined && (correction !== undefined || isRepeat)) {
      void this.ports.reportOutcome({
        sessionId: this.ports.sessionId,
        kind: 'failed',
        utterance: text,
        reason: correction ?? 'repeated-request',
        ...this.lastSpokenLanguage === undefined ? {} : { language: this.lastSpokenLanguage },
      }).catch(() => {
        // Outcome telemetry failures never interrupt live voice conversation.
      })
    }
    this.lastUserUtterance = text

    const mode: 'steer' | 'queue' = this.ports.isTurnRunning() ? 'steer' : 'queue'
    this.state.set({
      active: true,
      phase: 'working',
      lastTranscript: text,
      ...this.lastSpokenLanguage === undefined ? {} : { lastLanguage: this.lastSpokenLanguage },
    })
    try {
      await this.ports.sendMessage(text, mode)
    } catch (error) {
      if (isAborted(signal) || !this.state.getSnapshot().active) return
      const message = error instanceof Error ? error.message : String(error)
      this.state.set({
        ...this.state.getSnapshot(),
        phase: this.ports.isTurnRunning() ? 'working' : 'listening',
        error: message,
      })
    }
  }

  private stopSpeaking(): void {
    if (this.drainTimer !== undefined) {
      clearTimeout(this.drainTimer)
      this.drainTimer = undefined
    }
    if (this.speakAbort !== undefined) {
      this.speakAbort.abort(
        /* plain-error: AbortSignal cancellation reason for barge-in playback stop. */ new Error(
          'Barge-in stopped speech playback',
        ),
      )
      this.speakAbort = undefined
    }
    if (this.activePlayer !== undefined) {
      const player = this.activePlayer
      this.activePlayer = undefined
      try { player.close() } catch (_closeError) {
        // Closing an already closed player during barge-in is a safe no-op.
      }
    }
  }
}
