/** Source-safe lifecycle for the optional speech Remote and browser UI. */
import type { Context } from '@hackdevcode/cordis'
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
import type { TypertRemoteContribution } from '@hackdevcode/dsh-typert-protocol'
import { randomUUID } from '@hackdevcode/dsh-util-crypto'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { LiveTalkController, type LivePcmPlayer } from '@hackdevcode/dsh-live-talk/client'
import { VoiceInput, type VoiceInputInjected, type VoiceLiveTalkView } from './VoiceInput.tsx'
import { audioBase64, Recording } from './audio.ts'
import { createMicrophoneDeviceStore } from './microphone-device.ts'
import { en, NS } from './locales.ts'
import type {} from '@hackdevcode/dsh-client-ui-plugin-manager/client'
import type {} from '@hackdevcode/dsh-client-ui-settings-account/client'
import { observeReadiness } from './readiness.ts'
import { VoicePreparation } from './PreparationCard.tsx'
import { VoiceSetupPrompt } from './VoiceSetupPrompt.tsx'

/** The Desktop bridge's dictation part, as this plugin uses it. */
interface DesktopGlobalDictation {
  subscribe(listener: (command: 'start' | 'stop' | 'cancel') => void): () => void
  paste(text: string): Promise<boolean>
  status(state: 'idle' | 'listening' | 'transcribing' | 'error', detail?: string): void
}

/** Longest desktop-wide dictation kept when no speech catalog states a limit. */
const DESKTOP_DICTATION_MAX_SECONDS = 120

export const inject = ['remote', 'slots', 'locale']

function createLivePcmPlayer(): LivePcmPlayer {
  const context = new AudioContext()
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
      source.connect(context.destination)
      const start = Math.max(end, context.currentTime + 0.03)
      source.start(start)
      end = start + buffer.duration
      playing.add(source)
      source.addEventListener('ended', () => { playing.delete(source) }, { once: true })
    },
    bufferedSeconds: () => Math.max(0, end - context.currentTime),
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
    readonly available?: (session: { readonly sessionId: SessionId }) => boolean
    readonly ui: { readonly kind: 'action'; readonly run: (session: { readonly sessionId: SessionId }) => void }
  }): () => void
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
  let activeLive: { readonly sessionId: string; readonly controller: LiveTalkController; readonly unsubscribe: () => void } | undefined
  const stopLive = async (): Promise<void> => {
    const running = activeLive
    activeLive = undefined
    if (running !== undefined) {
      running.unsubscribe()
      await running.controller.stop()
    }
    liveTalkView.set({ active: false, phase: 'idle' })
  }
  const toggleLiveTalk = async (rawSessionId: string): Promise<void> => {
    const sessionId = rawSessionId as SessionId
    if (activeLive !== undefined && activeLive.sessionId === rawSessionId) {
      await stopLive()
      return
    }
    if (activeLive !== undefined) await stopLive()
    const liveRemote = ctx.remote.liveTalk as typeof ctx.remote.liveTalk | undefined
    const readAloudRemote = ctx.remote.readAloud as typeof ctx.remote.readAloud | undefined
    const sessionRemote = ctx.remote.session as typeof ctx.remote.session | undefined
    const controller = new LiveTalkController({
      sessionId,
      setHostActive: async (id, active) => {
        if (liveRemote !== undefined) await liveRemote.setActive({ sessionId: id, active })
      },
      startCapture: async (callbacks) => {
        const rec = new Recording(() => { recordings.delete(rec) }, microphone.getSnapshot().id)
        recordings.add(rec)
        await rec.start((err) => { callbacks.onError(err) }, {
          onPhrase: (wav) => { callbacks.onUtterance(wav) },
          segmenter: { onSpeechStart: callbacks.onSpeechStart },
        })
        return async () => { await rec.dispose() }
      },
      transcribe: async (wav, signal) => {
        const catalog = readiness.state.getSnapshot().catalog
        const result = await ctx.remote.speech.transcribe({
          audioBase64: audioBase64(wav),
          ...catalog === null ? {} : { providerId: catalog.selection.providerId, language: catalog.selection.language },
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
        if (!result.ok) throw new Error(result.error.message)
      },
      isTurnRunning: () => sessionRunning(sessionId),
      async* speak(text, languageHint, signal) {
        if (readAloudRemote === undefined) return
        yield* readAloudRemote.speakText({
          text,
          summarize: true,
          ...languageHint === undefined ? {} : { languageHint },
        }, signal)
      },
      createPlayer: createLivePcmPlayer,
      ...(liveRemote === undefined ? {} : {
        reportOutcome: async (outcome) => { await liveRemote.reportTurnOutcome(outcome) },
      }),
    })
    const unsubscribeState = controller.state.subscribe(() => {
      const snap = controller.state.getSnapshot()
      liveTalkView.set({
        active: snap.active,
        phase: snap.phase,
        sessionId: snap.active ? rawSessionId : undefined,
        ...snap.error === undefined ? {} : { error: snap.error },
      })
    })
    // Each turn that ends speaks the reply it produced, once: the Host names the newest reply by its log position.
    let wasRunning = sessionRunning(sessionId)
    let spokenSeq = -1
    const speakLatestIfNew = (): void => {
      if (liveRemote === undefined) return
      void liveRemote.latestReply({ sessionId }).then((result) => {
        if (!result.ok || result.value === null || result.value.seq <= spokenSeq) return
        spokenSeq = result.value.seq
        return controller.onAssistantReply(String(result.value.seq), result.value.text)
      }).catch((error: unknown) => { console.warn('live talk: the reply could not be spoken:', error) })
    }
    const unsubscribeReplies = sessionList()?.subscribe(() => {
      const running = sessionRunning(sessionId)
      controller.notifyTurnState(running)
      const ended = wasRunning && !running
      wasRunning = running
      if (ended) speakLatestIfNew()
    })
    const unsubscribe = (): void => { unsubscribeState(); unsubscribeReplies?.() }
    activeLive = { sessionId: rawSessionId, controller, unsubscribe }
    await controller.start()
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
      ui: { kind: 'action', run: (session) => { void toggleLiveTalk(session.sessionId) } },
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
    toggleLiveTalk,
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
  const ui = ctx.inject(['remote.speech', 'slots', 'locale'], registerUi)
  try { await ui } catch (error) { await ui.dispose(); await disposeLiveRemote?.(); await disposeRemote(); throw error }
  return async () => { await ui.dispose(); await disposeLiveRemote?.(); await disposeRemote() }
}
