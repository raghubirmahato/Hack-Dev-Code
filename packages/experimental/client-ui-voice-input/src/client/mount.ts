/** Source-safe lifecycle for the optional speech Remote and browser UI. */
import type { Context, FiberState } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-api-remotes/client'
import type { ISessions } from '@hackdevcode/dsh-api-session-controller/client'
import type {} from '@hackdevcode/dsh-experimental-api-speech-to-text/remote'
import type {} from '@hackdevcode/dsh-live-talk/remote'
import type {} from '@hackdevcode/dsh-read-aloud/remote'
import type {} from '@hackdevcode/dsh-client-locale/client'
import type {} from '@hackdevcode/dsh-client-ui-renderer/client'
import type {} from '@hackdevcode/dsh-client-ui-conversation/client'
import type { SessionRequestId } from '@hackdevcode/dsh-api-session-controller/types'
import type { SessionId } from '@hackdevcode/dsh-session/types'
import type { SpeechProviderId } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import type { TypertRemoteContribution } from '@hackdevcode/dsh-typert-protocol'
import { randomUUID } from '@hackdevcode/dsh-util-crypto'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { LiveTalkController, silentWave, type LivePcmPlayer } from '@hackdevcode/dsh-live-talk/client'
import type { LiveTalkOverlaySnapshot } from '@hackdevcode/dsh-live-talk/types'
import { VoiceInput, type VoiceInputInjected, type VoiceLiveTalkView } from './VoiceInput.tsx'
import { LiveOverlaySync, type LiveOverlayUiState } from './live-overlay.ts'
import { audioBase64, Recording, RecordingError } from './audio.ts'
import type { PhraseSegmenterOptions } from './phrase-segmenter.ts'
import { createMicrophoneDeviceStore } from './microphone-device.ts'
import { en, NS } from './locales.ts'
import { findSystemVoice, systemVoiceLanguageTag } from './system-voice.ts'
import type {} from '@hackdevcode/dsh-client-ui-plugin-manager/client'
import type {} from '@hackdevcode/dsh-client-ui-settings-account/client'
import { observeReadiness } from './readiness.ts'
import { VoicePreparation } from './PreparationCard.tsx'
import { VoiceSetupPrompt } from './VoiceSetupPrompt.tsx'

/** Value mirror of the `FiberState.FAILED` const enum member, which has no runtime object to import. */
const FIBER_FAILED = 3 as FiberState.FAILED

/** The Desktop bridge's dictation part, as this plugin uses it. */
interface DesktopGlobalDictation {
  subscribe(listener: (command: 'start' | 'stop' | 'cancel') => void): () => void
  paste(text: string): Promise<boolean>
  status(state: 'idle' | 'listening' | 'transcribing' | 'error', detail?: string): void
}

/** Longest desktop-wide dictation kept when no speech catalog states a limit. */
const DESKTOP_DICTATION_MAX_SECONDS = 120

export const inject = ['remote', 'slots', 'locale']

/** The part of the optional workspace list read here; this package does not depend on its package. */
interface ArchivedSessions {
  getSnapshot(): { readonly archivedSessionIds: readonly SessionId[] }
  subscribe(listener: () => void): () => void
}

function createLivePcmPlayer(): LivePcmPlayer {
  const context = new AudioContext()
  // One gain node in front of the speakers lets Live talk duck its voice while it checks who is talking.
  const gain = context.createGain()
  gain.connect(context.destination)
  const playing = new Set<AudioBufferSourceNode>()
  let end = 0
  return {
    enqueue(pcm, sampleRate) {
      if (context.state === 'suspended') void context.resume()
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
      const buffer = context.createBuffer(1, pcm.byteLength >> 1, sampleRate)
      const channel = buffer.getChannelData(0)
      for (let i = 0; i < channel.length; i++) channel[i] = view.getInt16(i * 2, true) / 32_768
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(gain)
      const start = Math.max(end, context.currentTime + 0.03)
      source.start(start)
      end = start + buffer.duration
      playing.add(source)
      source.addEventListener('ended', () => { playing.delete(source) }, { once: true })
    },
    bufferedSeconds: () => Math.max(0, end - context.currentTime),
    setVolume(volume) { gain.gain.setTargetAtTime(Math.min(1, Math.max(0, volume)), context.currentTime, 0.05) },
    close() {
      for (const source of playing) {
        try { source.stop() } catch (_alreadyStopped) {
          // A buffer source that finished naturally before close throws InvalidStateError.
        }
      }
      playing.clear()
      void context.close()
    },
  }
}

interface CommandUiRegistry {
  register(spec: {
    readonly name: string
    readonly label: () => string
    /** Required by the command registry, which calls it for every menu pass. */
    readonly available: (session: { readonly sessionId: SessionId }) => boolean
    readonly ui: { readonly kind: 'action'; readonly run: (session: { readonly sessionId: SessionId }) => void }
  }): () => void
}

/** Longest time the system voice may take: a start, and slow reading of every character. */
const SYSTEM_VOICE_BASE_MS = 4_000
const SYSTEM_VOICE_CHAR_MS = 130

/**
 * Speak with the operating system's voice through the browser's speech synthesis; needs no download.
 * @param text - plain text to read.
 * @param languageHint - detected language of the person's speech, when known.
 * @param signal - stops speaking when aborted, as when the person talks over it.
 * @returns when speech ends, fails or is stopped.
 */
async function speakWithSystemVoice(text: string, languageHint: string | undefined, signal: AbortSignal): Promise<void> {
  const synthesis = globalThis.speechSynthesis as SpeechSynthesis | undefined
  if (synthesis === undefined || typeof SpeechSynthesisUtterance !== 'function' || text.length === 0 || signal.aborted) return
  const voices = synthesis.getVoices()
  // The voice has to read the script of the text, whatever language the person spoke last.
  const devanagari = /[\u0900-\u097f]/u.test(text)
  const spokenDevanagari = languageHint?.startsWith('hi') === true ? ['hi-IN', 'ne-NP', 'mr-IN'] : ['ne-NP', 'hi-IN', 'mr-IN']
  const wanted = systemVoiceLanguageTag(languageHint)
  const latin = wanted === undefined || /^(?:hi|ne)/u.test(wanted) ? 'en-US' : wanted
  const lang = devanagari ? spokenDevanagari.find(tag => findSystemVoice(voices, tag) !== undefined) : latin
  const readable = lang === undefined && voices.length > 0 ? 'The answer is on the screen.' : text
  const utterance = new SpeechSynthesisUtterance(readable)
  utterance.lang = lang ?? (readable === text ? 'hi-IN' : 'en-US')
  const voice = findSystemVoice(voices, utterance.lang)
  if (voice !== undefined) utterance.voice = voice
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(limit)
      signal.removeEventListener('abort', stop)
      resolve()
    }
    const stop = (): void => { synthesis.cancel(); finish() }
    // Some systems accept the text and never speak or report anything; Live talk must not wait for them.
    const limit = setTimeout(stop, SYSTEM_VOICE_BASE_MS + readable.length * SYSTEM_VOICE_CHAR_MS)
    signal.addEventListener('abort', stop, { once: true })
    utterance.onend = finish
    utterance.onerror = finish
    synthesis.speak(utterance)
  })
}

/** The recognizer Live talk prefers: the most accurate one this app ships for many languages. */
const LIVE_RECOGNIZER = 'whisper-local'
/** Pause after which Live talk starts recognizing the phrase so far, before the 650 ms pause that ends it. */
const LIVE_EARLY_PAUSE_MS = 300
/** How Live talk listens: short answers and quiet speech count, and long requests are cut between words. */
const LIVE_SEGMENTER: PhraseSegmenterOptions = {
  earlyPauseMs: LIVE_EARLY_PAUSE_MS,
  minSpeechMs: 140,
  minSpeechThreshold: 0.003,
  preRollMs: 350,
  maxPhraseMs: 28_000,
  carryOver: true,
}
/** Phases in which local Whisper takes a recording; while it loads, the recording waits. */
const LIVE_READY_PHASES: ReadonlySet<string> = new Set(['ready', 'standby', 'waking'])

/** The parts of the speech catalog Live talk reads to pick its recognizer. */
interface LiveCatalogView {
  readonly selection: { readonly providerId: string; readonly language: string }
  readonly providers: readonly { readonly id: string; readonly preparation: { readonly phase: string } }[]
}

/**
 * Pick the recognizer and language for one Live talk utterance. Live talk uses local Whisper whenever it is installed,
 * whatever dictation is set to: Whisper detects the language itself and stays accurate in Hindi and Nepali, where
 * SenseVoice returns other-language text. Otherwise it follows the dictation selection.
 * @param catalog - the current speech catalog, or null before it loads.
 * @returns the provider and language fields of the transcription request.
 */
function liveRecognizer(catalog: LiveCatalogView | null): { providerId?: SpeechProviderId; language?: string } {
  if (catalog === null) return {}
  const whisper = catalog.providers.find(provider => provider.id === LIVE_RECOGNIZER)
  if (whisper !== undefined && LIVE_READY_PHASES.has(whisper.preparation.phase)) {
    return { providerId: LIVE_RECOGNIZER as SpeechProviderId, language: 'auto' }
  }
  return { providerId: catalog.selection.providerId as SpeechProviderId, language: catalog.selection.language }
}

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en }))
  const t = ctx.locale.bind(NS)
  const recordings = new Set<Recording>()
  const microphone = createMicrophoneDeviceStore()
  const readiness = observeReadiness(ctx)
  ctx.effect(() => readiness.dispose)
  ctx.effect(() => async () => { await Promise.all([...recordings].map(recording => recording.dispose())) })
  const liveTalkView = createSnapshotStore<VoiceLiveTalkView>({ active: false, phase: 'idle' })
  /** The Client Session list, when this app has one; live talk reads each Session's running state from it. */
  const sessionList = (): ISessions['list'] | undefined => ctx.get('sessions')?.list
  const sessionRunning = (sessionId: SessionId): boolean => sessionList()?.getSnapshot().byId[sessionId]?.running === true
  // Live talk talks to three Remotes this plugin does not require; each is read only while it is mounted, because
  // the framework refuses a service the plugin has not declared.
  const remotes: {
    liveTalk?: typeof ctx.remote.liveTalk
    readAloud?: typeof ctx.remote.readAloud
    session?: typeof ctx.remote.session
  } = {}
  ctx.inject(['remote:liveTalk'], (scope) => {
    scope.effect(() => {
      remotes.liveTalk = scope.remote.liveTalk
      return () => { delete remotes.liveTalk }
    }, 'voice-input: live talk Remote')
  })
  ctx.inject(['remote:readAloud'], (scope) => {
    scope.effect(() => {
      remotes.readAloud = scope.remote.readAloud
      return () => { delete remotes.readAloud }
    }, 'voice-input: read aloud Remote')
  })
  ctx.inject(['remote:session'], (scope) => {
    scope.effect(() => {
      remotes.session = scope.remote.session
      return () => { delete remotes.session }
    }, 'voice-input: session Remote')
  })
  // Read through a function so the check after an await sees the current value, not the one assigned before it.
  const currentLive = (): typeof activeLive => activeLive
  let activeLive: {
    readonly sessionId: string
    readonly controller: LiveTalkController
    readonly unsubscribe: () => void
    readonly coordinator: LiveOverlaySync
  } | undefined
  const publishLiveView = (rawSessionId: string, view: LiveOverlayUiState): void => {
    liveTalkView.set({
      active: view.active,
      phase: view.phase,
      ...(view.active ? { sessionId: rawSessionId } : {}),
      paused: view.paused,
      takeover: view.takeover,
      stopped: view.stopped,
      speculation: view.speculation,
      ...(view.statusText === undefined ? {} : { statusText: view.statusText }),
      ...(view.interimTranscript === undefined ? {} : { interimTranscript: view.interimTranscript }),
      ...(view.prefetchSummary === undefined ? {} : { prefetchSummary: view.prefetchSummary }),
      ...(view.error === undefined ? {} : { error: view.error }),
    })
  }
  const stopLive = async (): Promise<void> => {
    const running = activeLive
    activeLive = undefined
    let failure: string | undefined
    if (running !== undefined) {
      const snapshot = running.controller.state.getSnapshot()
      if (!snapshot.active && snapshot.error !== undefined) failure = snapshot.error
      running.unsubscribe()
      await running.coordinator.stop()
      if (running.controller.state.getSnapshot().active) await running.controller.stop()
    }
    liveTalkView.set({
      active: false, phase: 'idle', paused: false, speculation: 'idle',
      ...(failure === undefined ? {} : { error: failure }),
    })
  }
  ctx.effect(() => async () => { await stopLive() }, 'voice-input: stop live talk')
  const toggleLiveTalk = async (rawSessionId: string): Promise<void> => {
    const sessionId = rawSessionId as SessionId
    if (activeLive !== undefined && activeLive.sessionId === rawSessionId) {
      await stopLive()
      return
    }
    if (activeLive !== undefined) await stopLive()
    const liveRemote = remotes.liveTalk
    const readAloudRemote = remotes.readAloud
    const sessionRemote = remotes.session
    const warmVoices = (): void => {
      if (readAloudRemote === undefined || typeof readAloudRemote.warmVoices !== 'function') return
      readAloudRemote.warmVoices().catch((error: unknown) => { console.warn('live talk: the voices could not be loaded ahead:', error) })
    }
    const controller = new LiveTalkController({
      sessionId,
      setHostActive: async (id, active) => {
        if (liveRemote !== undefined) await liveRemote.setActive({ sessionId: id, active })
      },
      startCapture: async (callbacks) => {
        const open = async (deviceId: string): Promise<Recording> => {
          const recording = new Recording(() => { recordings.delete(recording) }, deviceId)
          recordings.add(recording)
          await recording.start((err) => { callbacks.onError(err) }, {
            onPhrase: (wav, continues) => { callbacks.onUtterance(wav, continues) },
            ...callbacks.onEarlyPause === undefined ? {} : { onEarlyPause: callbacks.onEarlyPause },
            ...callbacks.onEarlyPauseCancelled === undefined ? {} : { onEarlyPauseCancelled: callbacks.onEarlyPauseCancelled },
            // Recognition starts at a 300 ms pause and is kept when the pause reaches 650 ms, so a reply starts sooner.
            segmenter: {
              ...LIVE_SEGMENTER,
              onSpeechStart: callbacks.onSpeechStart,
              ...callbacks.onSpeechDropped === undefined ? {} : { onPhraseDropped: callbacks.onSpeechDropped },
            },
            echoCancellation: true,
            raiseQuietSpeech: true,
          })
          return recording
        }
        const chosen = microphone.getSnapshot().id
        let rec: Recording
        try {
          rec = await open(chosen)
        } catch (error) {
          // The chosen headset is gone; the computer's own microphone keeps the conversation going.
          if (chosen === '' || !(error instanceof RecordingError) || error.kind !== 'deviceMissing') throw error
          rec = await open('')
        }
        return async () => { await rec.dispose() }
      },
      // A short silent clip loads the recognizer without producing text, so speech after a pause is not slowed.
      warmRecognizer: async (signal) => {
        warmVoices()
        const catalog = readiness.state.getSnapshot().catalog
        await ctx.remote.speech.transcribe({
          audioBase64: audioBase64(silentWave(300)),
          ...liveRecognizer(catalog),
          cleanup: false,
        }, signal)
      },
      transcribe: async (wav, signal, context) => {
        const catalog = readiness.state.getSnapshot().catalog
        const result = await ctx.remote.speech.transcribe({
          audioBase64: audioBase64(wav),
          ...liveRecognizer(catalog),
          // The previous phrase goes to the recognizer as its prompt. The bundled Whisper build ignores the prompt; a
          // recognizer that uses it keeps names and topic continuous across phrases.
          ...context?.previousText === undefined ? {} : { initialPrompt: context.previousText },
          cleanup: false,
        }, signal)
        if (!result.ok) throw result.error
        return { text: result.value.text, ...result.value.language === undefined ? {} : { language: result.value.language } }
      },
      sendMessage: async (text, mode) => {
        if (sessionRemote === undefined) return
        const requestId = randomUUID() as SessionRequestId
        const result = await sessionRemote.prompt({
          requestId,
          sessionId,
          mode,
          content: [{ type: 'text', text }],
        })
        if (!result.ok) throw /* plain-error: Client RPC unwrap for live-talk prompt send failure. */ new Error(result.error.message)
      },
      isTurnRunning: () => sessionRunning(sessionId),
      cancelTurn: async () => {
        const result = await sessionRemote?.cancel({ sessionId })
        if (result?.ok === false) throw /* plain-error: Client RPC unwrap for live-talk cancellation. */ new Error(result.error.message)
      },
      async* speak(text, languageHint, signal) {
        if (readAloudRemote === undefined) return
        yield* readAloudRemote.speakText({
          text,
          summarize: true,
          ...languageHint === undefined ? {} : { languageHint },
        }, signal)
      },
      createPlayer: createLivePcmPlayer,
      speakFallback: speakWithSystemVoice,
      ...(liveRemote === undefined ? {} : {
        reportOutcome: async (outcome) => { await liveRemote.reportTurnOutcome(outcome) },
        outputPeak: async (from: number, to: number) => {
          // An older Host without the meter, or one that cannot read the level, leaves media detection off.
          if (typeof liveRemote.outputPeak !== 'function') return undefined
          const result = await liveRemote.outputPeak({ sessionId, from, to })
          return result.ok && result.value.peak !== null ? result.value.peak : undefined
        },
        prefetch: async (signal: AbortSignal) => {
          const isAborted = (): boolean => signal.aborted
          if (isAborted() || typeof liveRemote.prefetch !== 'function') return undefined
          const result = await liveRemote.prefetch({ sessionId })
          if (isAborted() || !result.ok) return undefined
          return { summary: result.value.summary }
        },
      }),
    })
    const coordinatorRef: { current?: LiveOverlaySync } = {}
    let coordinatorStarted = false
    const unsubscribeState = controller.state.subscribe(() => {
      const snap = controller.state.getSnapshot()
      const coordinator = coordinatorRef.current
      if (coordinator !== undefined && coordinatorStarted) {
        if (!snap.active && activeLive?.controller === controller) {
          void stopLive()
          return
        }
        coordinator.sync()
        return
      }
      liveTalkView.set({
        active: snap.active,
        phase: snap.phase,
        sessionId: snap.active ? rawSessionId : undefined,
        paused: snap.paused,
        speculation: snap.speculation,
        ...snap.error === undefined ? {} : { error: snap.error },
        ...snap.interimTranscript === undefined ? {} : { interimTranscript: snap.interimTranscript },
        ...snap.prefetchSummary === undefined ? {} : { prefetchSummary: snap.prefetchSummary },
      })
    })
    // The Host lists what there is to say: replies, also in the middle of a turn, failures and permission requests.
    let wasRunning = sessionRunning(sessionId)
    let spokenId = 0
    let fetching = false
    const speakNew = async (): Promise<void> => {
      if (liveRemote === undefined || fetching) return
      fetching = true
      try {
        const result = await liveRemote.announcementsAfter({ sessionId, after: spokenId })
        if (!result.ok) return
        for (const announcement of result.value) {
          spokenId = Math.max(spokenId, announcement.id)
          void controller.onAnnouncement(announcement)
        }
      } catch (error) {
        console.warn('live talk: the reply could not be spoken:', error)
      } finally {
        fetching = false
      }
    }
    let reactivating = false
    const followHost = (snapshot: LiveTalkOverlaySnapshot): void => {
      if (!controller.state.getSnapshot().active || currentLive()?.controller !== controller) return
      if (snapshot.announced > spokenId) void speakNew()
      if (snapshot.active || snapshot.control.stopped || reactivating) return
      // The Host restarted and forgot that Live talk is on; without this it would never speak again.
      reactivating = true
      const restore = async (): Promise<void> => {
        if (liveRemote === undefined) return
        await liveRemote.setActive({ sessionId, active: true })
        // While the person has control, the assistant must not click or type either.
        if (controller.state.getSnapshot().paused) await liveRemote.controlOverlay({ sessionId, action: 'pause', source: 'client' })
      }
      void restore()
        .catch((error: unknown) => { console.warn('live talk: the Host could not be told that Live talk is on:', error) })
        .finally(() => { reactivating = false })
    }
    // A chat that is archived, which undoing its last prompt does too, or deleted hears nothing any more.
    const gone = (): boolean => {
      const workspaces = ctx.get('workspaces') as { readonly list: ArchivedSessions } | undefined
      if (workspaces?.list.getSnapshot().archivedSessionIds.includes(sessionId) === true) return true
      return seen && sessionList()?.getSnapshot().byId[sessionId] === undefined
    }
    const endWhenGone = (): void => {
      if (gone() && currentLive()?.controller === controller) void stopLive()
    }
    let seen = sessionList()?.getSnapshot().byId[sessionId] !== undefined
    const unsubscribeArchive = (ctx.get('workspaces') as { readonly list: ArchivedSessions } | undefined)?.list.subscribe(endWhenGone)
    const unsubscribeReplies = sessionList()?.subscribe(() => {
      seen ||= sessionList()?.getSnapshot().byId[sessionId] !== undefined
      endWhenGone()
      const running = sessionRunning(sessionId)
      controller.notifyTurnState(running)
      const ended = wasRunning && !running
      wasRunning = running
      if (ended) void speakNew()
    })
    const unsubscribe = (): void => { unsubscribeState(); unsubscribeReplies?.(); unsubscribeArchive?.() }
    const liveCoordinator = new LiveOverlaySync({
      sessionId,
      controller,
      // No floating overlay window: the Live button shows the phase and stops Live talk, and "stop" ends it by voice.
      ...(liveRemote === undefined ? {} : { remote: liveRemote }),
      onView: (view) => { publishLiveView(rawSessionId, view) },
      onHostState: followHost,
      onStopRequested: async () => {
        if (currentLive()?.controller === controller) await stopLive()
      },
    })
    coordinatorRef.current = liveCoordinator
    activeLive = { sessionId: rawSessionId, controller, unsubscribe, coordinator: liveCoordinator }
    try {
      await controller.start()
      coordinatorStarted = true
      await liveCoordinator.start()
    } catch (error) {
      // A failed start leaves nothing running; keep its error on the button so the next click starts afresh.
      coordinatorStarted = false
      const staleStart = currentLive()?.controller !== controller
      if (!staleStart) activeLive = undefined
      unsubscribe()
      await liveCoordinator.stop().catch(() => {
        // Coordinator teardown after a failed start has no remaining overlay to hide.
      })
      // A newer toggle or disposal already stopped this start; its late failure must not appear on the button.
      if (staleStart) return
      throw error
    }
  }
  /** The composer's Live toggle: every failure ends on the button as text, never as an unhandled rejection. */
  const toggleLiveTalkSafely = async (rawSessionId: string): Promise<void> => {
    try {
      await toggleLiveTalk(rawSessionId)
    } catch (error) {
      console.warn('live talk: could not start or stop:', error)
      liveTalkView.set({ active: false, phase: 'idle', error: error instanceof Error ? error.message : String(error) })
    }
  }
  ctx.effect(() => () => { void stopLive() }, 'voice-input: live talk teardown')
  // Desktop-wide dictation: the Desktop shortcut starts and stops a recording here, and the finished, cleaned-up
  // transcript is pasted into whatever app has focus.
  const desktopDictation = (globalThis as { dshDesktop?: { globalDictation?: DesktopGlobalDictation } }).dshDesktop?.globalDictation
  if (desktopDictation !== undefined) {
    let dictating: Recording | undefined
    const failed = (error: unknown): void => { desktopDictation.status('error', error instanceof Error ? error.message : String(error)) }
    const finish = async (recording: Recording): Promise<void> => {
      desktopDictation.status('transcribing')
      const catalog = readiness.state.getSnapshot().catalog
      try {
        const wav = await recording.stop(catalog?.maxDurationSeconds ?? DESKTOP_DICTATION_MAX_SECONDS)
        const result = await ctx.remote.speech.transcribe({
          audioBase64: audioBase64(wav),
          ...catalog === null ? {} : { providerId: catalog.selection.providerId, language: catalog.selection.language },
          cleanup: true,
        })
        if (!result.ok) throw result.error
        const text = result.value.text.trim()
        if (text.length > 0) await desktopDictation.paste(text)
        else desktopDictation.status('idle')
      } catch (error) {
        failed(error)
      } finally {
        await recording.dispose()
      }
    }
    const unsubscribeDictation = desktopDictation.subscribe((command) => {
      if (command === 'start') {
        if (dictating !== undefined) return
        const recording = new Recording(() => { recordings.delete(recording) }, microphone.getSnapshot().id)
        recordings.add(recording)
        dictating = recording
        recording.start(failed).catch((error: unknown) => {
          dictating = undefined
          failed(error)
          void recording.dispose()
        })
        return
      }
      const recording = dictating
      dictating = undefined
      if (recording === undefined) return
      if (command === 'cancel') {
        desktopDictation.status('idle')
        void recording.dispose()
        return
      }
      void finish(recording)
    })
    ctx.effect(() => () => { unsubscribeDictation() }, 'voice-input: desktop dictation')
  }
  ctx.inject(['commandUi'], (scope) => {
    const commands = scope.get('commandUi') as CommandUiRegistry | undefined
    if (commands === undefined) return
    scope.effect(() => commands.register({
      name: 'live',
      label: () => t('live.start'),
      available: () => true,
      ui: { kind: 'action', run: (session) => { void toggleLiveTalkSafely(session.sessionId) } },
    }), 'voice-input: Start live talk command')
  })
  // The Plugins page provides its navigation only while the current Peer may use it.
  const pluginNavigation = createSnapshotStore(false)
  ctx.inject(['pluginNavigation'], (scope: Context) => {
    scope.effect(() => {
      pluginNavigation.set(true)
      return () => { pluginNavigation.set(false) }
    }, 'voice-input: plugin navigation presence')
  })
  // The account UI provides sign-in only while the current Peer may watch the account.
  const accountSignIn = createSnapshotStore(false)
  ctx.inject(['accountSignIn'], (scope: Context) => {
    scope.effect(() => {
      accountSignIn.set(true)
      return () => { accountSignIn.set(false) }
    }, 'voice-input: account sign-in presence')
  })
  const actions: VoiceInputInjected = {
    openSettings: () => { ctx.get('pluginNavigation')?.openBundle('@hackdevcode/dsh-experimental-voice-input-bundle') },
    signIn: () => { ctx.get('accountSignIn')?.open() },
    hooks: { speechReadiness: readiness.state, microphoneDevice: microphone, pluginNavigation, accountSignIn, liveTalk: liveTalkView },
    selectMicrophone: (device) => { microphone.set(device) },
    createRecording: () => {
      const recording = new Recording(() => { recordings.delete(recording) }, microphone.getSnapshot().id)
      recordings.add(recording)
      return recording
    },
    transcribe: async (request, signal) =>
      await ctx.remote.speech.transcribe(request, signal),
    transcribePhrase: async (request, signal) =>
      await ctx.remote.speech.transcribePhrase(request, signal),
    toggleLiveTalk: toggleLiveTalkSafely,
    configure: async (patch) => { const result = await ctx.remote.speech.configure(patch); if (!result.ok) throw result.error },
    prepare: async (providerId, options) => {
      const result = await ctx.remote.speech.prepare(providerId, options); if (!result.ok) throw result.error
    },
    cancelPreparation: async (providerId) => {
      const result = await ctx.remote.speech.cancelPreparation(providerId); if (!result.ok) throw result.error
    },
  }
  ctx.slots.inject('conversation.input.activity', () => ctx.slots.register({
    name: 'conversation.input.activity', locale: NS, inject: () => actions,
  }, VoiceInput))
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config',
    key: '@hackdevcode/dsh-experimental-voice-input-bundle', locale: NS, inject: () => actions,
  }, VoicePreparation))
  ctx.slots.inject('plugins.bundle.activation', () => ctx.slots.register({ name: 'plugins.bundle.activation',
    key: '@hackdevcode/dsh-experimental-voice-input-bundle', locale: NS, inject: () => actions,
  }, VoiceSetupPrompt))

}

/**
 * Mount this experimental namespace without adding it to stable API Remotes.
 * @param ctx - Client runtime owning the Remote, dictionaries and slots.
 * @param contribution - generated speech Remote definitions.
 * @param liveTalkContribution - optional generated Live talk Remote definitions.
 * @returns disposer joining UI and Remote withdrawal.
 */
export async function mountVoiceInput(
  ctx: Context,
  contribution: TypertRemoteContribution,
  liveTalkContribution?: TypertRemoteContribution,
): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(contribution)
  const disposeLiveRemote = liveTalkContribution === undefined ? undefined : await ctx.remote.$mount(liveTalkContribution)
  const ui = ctx.inject(['remote:speech', 'slots', 'locale'], registerUi)
  const settled = await ui.settle()
  if (settled.state === FIBER_FAILED) { await ui.dispose(); await disposeLiveRemote?.(); await disposeRemote(); throw settled.reason }
  return async () => { await ui.dispose(); await disposeLiveRemote?.(); await disposeRemote() }
}
