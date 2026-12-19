/** Click-to-record toolbar activity; transcripts remain in the original Session draft. */
import { isNonSpeechTranscript } from '@hackdevcode/dsh-live-talk/client'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@hackdevcode/dsh-client-ui-slots/client'
import type { TokenSpan } from '@hackdevcode/dsh-client-ui-conversation/client'
import type { PhraseTranscriptionRequest, TranscriptionRequest } from '@hackdevcode/dsh-experimental-api-speech-to-text/types'
import type {
  SpeechPreparationOptions, SpeechProviderId, SpeechProviderView, SpeechSelection, SpeechSelectionPatch, Transcript,
} from '@hackdevcode/dsh-experimental-speech-to-text/types'
import type { RemoteResult } from '@hackdevcode/dsh-typert-protocol'
import { audioBase64, RecordingError, type Recording } from './audio.ts'
import { detectVocabularyCorrections } from './correction-detector.ts'
import { boundAlertText, failureText } from './failure-text.ts'
import { canRecord, localProvider, selectedProvider, voiceGuidance } from './guidance.ts'
import type { MicrophoneDevice } from './microphone-device.ts'
import type { SpeechReadiness } from './readiness.ts'
import { Waveform } from './Waveform.tsx'
import { VoiceSetupDialog } from './VoiceSetupDialog.tsx'
import { NS } from './locales.ts'
import { Button, IconCloseOutlineRegular, IconStopFillRegular, IconMicrophoneOutlineRegular, StateDot, Tooltip } from '@hackdevcode/dsh-client-ui-primitives/client'
import css from './VoiceInput.module.css'

/** Live talk state mirrored into the composer when two-way voice control is mounted. */
export interface VoiceLiveTalkView {
  readonly active: boolean
  readonly phase: 'idle' | 'listening' | 'thinking' | 'working' | 'speaking'
  readonly sessionId?: string | undefined
  readonly error?: string | undefined
  /** True while paused or taken over; the microphone and voice output stay silent. */
  readonly paused?: boolean | undefined
  /** True when the person took over control from the voice agent. */
  readonly takeover?: boolean | undefined
  /** True when Live talk was stopped and Computer Use remains gated until resume or dismissal. */
  readonly stopped?: boolean | undefined
  /** Optional read-only preflight status for the utterance currently being spoken. */
  readonly speculation?: 'idle' | 'running' | 'ready' | 'stale' | 'failed' | undefined
  /** Status line from the Host overlay contract (action progress, error, or interim transcript). */
  readonly statusText?: string | undefined
  /** Latest interim transcript reported before an utterance is finalized. */
  readonly interimTranscript?: string | undefined
  /** Bounded read-only summary prepared on speech onset. */
  readonly prefetchSummary?: string | undefined
}

/** Host calls injected without exposing a Cordis Context to React. */
export interface VoiceInputActions {
  /** Open the voice bundle details without starting preparation. */
  openSettings: () => void
  /** @returns one microphone operation owned by the plugin lifecycle. */
  createRecording: () => Recording
  /** Remember the browser microphone used by previews and subsequent recordings. */
  selectMicrophone: (device: MicrophoneDevice) => void
  transcribe: (request: TranscriptionRequest, signal: AbortSignal) => Promise<RemoteResult<Transcript>>
  /** Optional phrase-level call used for live partial dictation on VAD pauses while recording. */
  transcribePhrase?: ((request: PhraseTranscriptionRequest, signal: AbortSignal) => Promise<RemoteResult<Transcript>>) | undefined
  /** Optional toggle starting or stopping two-way Live talk for the current Session. */
  toggleLiveTalk?: ((sessionId: string) => Promise<void>) | undefined
  prepare: (providerId: SpeechProviderId, options?: SpeechPreparationOptions) => Promise<void>
  cancelPreparation: (providerId: SpeechProviderId) => Promise<void>
  configure: (patch: SpeechSelectionPatch) => Promise<void>
  /** Open account sign-in from the current click; does nothing while the account UI offers no entry. */
  signIn: () => void
}

/** Entry-injected Host readiness and microphone operations. */
export interface VoiceInputInjected extends VoiceInputActions {
  hooks: {
    speechReadiness: HostObservable<SpeechReadiness>
    microphoneDevice: HostObservable<MicrophoneDevice>
    /** Whether the Plugins page navigation service is present; the setup dialog offers the details only while it is. */
    pluginNavigation: HostObservable<boolean>
    /** Whether the account UI offers sign-in; sign-in actions appear only while it does. */
    accountSignIn: HostObservable<boolean>
    /** Live talk status snapshot for the composer Live button and phase indicator. */
    liveTalk: HostObservable<VoiceLiveTalkView>
  }
}

/** Composer-owned expansion and draft actions; preferences stay in plugin settings. */
export type VoiceInputProps = Pick<PropsRuntime<'conversation.input.activity'>, 'sessionId' | 'inputActions' | 'locked' | 'onActiveChange'>
  & Partial<Pick<PropsRuntime<'conversation.input.activity'>, 'useInput'>>
  & PropsLocale<typeof NS>
  & Omit<InjectFace<VoiceInputInjected>, 'useLiveTalk'>
  & Partial<Pick<InjectFace<VoiceInputInjected>, 'useLiveTalk'>>

type Phase = 'idle' | 'requesting' | 'recording' | 'transcribing' | 'feedback'
/** Recovery offered beside a classified failure; switching to local recognition names its target. */
type FeedbackAction = { readonly kind: 'sign-in' } | { readonly kind: 'use-local'; readonly provider: SpeechProviderView }
interface ActiveRecording {
  readonly capture: Recording
  readonly abort: AbortController
  span: TokenSpan
  readonly selection: SpeechSelection
  /** Whether the provider this recording was sent to processes audio in the cloud, fixed when recording starts. */
  readonly cloud: boolean
  readonly maxDurationSeconds: number
  readonly maxAudioBytes: number
  phase: 'requesting' | 'recording' | 'transcribing'
  timer?: ReturnType<typeof setTimeout> | undefined
  phraseCount: number
  liveText: string
  phraseQueue: Promise<void>
}

interface CorrectionWatcherProps {
  readonly useInput: NonNullable<VoiceInputProps['useInput']>
  readonly lastDictated: string
  readonly vocabulary: readonly string[]
  readonly dismissed: ReadonlySet<string>
  readonly onCandidate: (word: string | undefined) => void
}

function CorrectionWatcher({ useInput, lastDictated, vocabulary, dismissed, onCandidate }: CorrectionWatcherProps) {
  const draft = useInput(state => state.draft)
  useEffect(() => {
    if (lastDictated === '' || draft.trim() === '') { onCandidate(undefined); return }
    const candidates = detectVocabularyCorrections(lastDictated, draft, vocabulary)
      .filter(word => !dismissed.has(word.toLowerCase()))
    onCandidate(candidates[0])
  }, [lastDictated, draft, vocabulary, dismissed, onCandidate])
  return null
}

async function disposeRecording(capture: Recording): Promise<void> {
  try { await capture.dispose() } catch (_error) {
    // Tracks stop before AudioContext.close(); a close failure must not hide the recording result.
  }
}

interface LiveTalkControlProps {
  readonly sessionId: string
  readonly usable: boolean
  readonly locked: boolean
  readonly useLiveTalk: NonNullable<VoiceInputProps['useLiveTalk']>
  readonly toggleLiveTalk: (sessionId: string) => Promise<void>
  readonly t: VoiceInputProps['t']
}

function livePhaseLabel(phase: VoiceLiveTalkView['phase'], t: VoiceInputProps['t']): string {
  switch (phase) {
    case 'listening': return t('live.phase.listening')
    case 'thinking': return t('live.phase.thinking')
    case 'working': return t('live.phase.working')
    case 'speaking': return t('live.phase.speaking')
    default: return t('live.button')
  }
}

function liveErrorText(error: string, t: VoiceInputProps['t']): string {
  switch (error) {
    case 'unavailable':
    case 'permission':
    case 'empty':
    case 'cancelled':
    case 'interrupted':
    case 'deviceMissing':
      return failureText(new RecordingError(error), t)
    default:
      return boundAlertText(error)
  }
}

function LiveTalkControl({ sessionId, usable, locked, useLiveTalk, toggleLiveTalk, t }: LiveTalkControlProps) {
  const live = useLiveTalk(value => value)
  const activeHere = live.active && (live.sessionId === undefined || live.sessionId === sessionId)
  const errorText = live.error !== undefined && live.error.length > 0 ? liveErrorText(live.error, t) : undefined
  const phaseLabel = livePhaseLabel(live.phase, t)
  const actionLabel = t(activeHere ? 'live.stop' : 'live.start')
  const tooltipText = errorText ?? actionLabel
  const preventMouseDown = useCallback((event: MouseEvent<HTMLButtonElement>): void => { event.preventDefault() }, [])
  const handleToggle = useCallback((): void => { void toggleLiveTalk(sessionId) }, [sessionId, toggleLiveTalk])
  return <Tooltip label={tooltipText} disabled={!usable && !activeHere && errorText === undefined} side="top" portal>
    <span className={css.triggerAnchor}>
      <Button
        type="button"
        className={css.liveButton}
        size="sm"
        variant={activeHere ? 'primary' : 'ghost'}
        disabled={locked || (!usable && !activeHere)}
        aria-label={t(activeHere ? 'live.stop' : 'live.start')}
        aria-pressed={activeHere}
        data-live-phase={activeHere ? live.phase : 'idle'}
        onMouseDown={preventMouseDown}
        onClick={handleToggle}
      >
        {activeHere && <StateDot state="ongoing" />}
        <span>{activeHere ? phaseLabel : t('live.button')}</span>
      </Button>
      {errorText !== undefined && (
        <span className={css.feedbackText} role="alert">{errorText}</span>
      )}
    </span>
  </Tooltip>
}

/** Render a compact microphone or an expanded capture, transcription, or retry row. */
export function VoiceInput({
  sessionId, inputActions, useInput, locked, onActiveChange, createRecording, transcribe, transcribePhrase,
  toggleLiveTalk, openSettings, configure, signIn, useSpeechReadiness, usePluginNavigation, useAccountSignIn, useLiveTalk, t,
}: VoiceInputProps) {
  const readiness = useSpeechReadiness(value => value), catalog = readiness.catalog
  const navigable = usePluginNavigation(present => present)
  const signInPresent = useAccountSignIn(present => present)
  const provider = selectedProvider(catalog), local = localProvider(catalog)
  const accountSignIn = signInPresent && provider?.authKind !== 'api-key'
  const vocabulary = catalog?.dictation?.vocabulary ?? []
  // A provider switch blocks recording until the catalog shows the new selection, so no recording reaches the old one.
  const [switching, setSwitching] = useState<SpeechProviderId>()
  useEffect(() => {
    if (switching !== undefined && catalog?.selection.providerId === switching) setSwitching(undefined)
  }, [switching, catalog])
  const usable = readiness.connected && canRecord(provider) && switching === undefined
  const cloud = provider?.location === 'cloud'
  const [phase, setPhase] = useState<Phase>('idle'), [message, setMessage] = useState(''), [pending, setPending] = useState('')
  const [action, setAction] = useState<FeedbackAction>()
  const [setupOpen, setSetupOpen] = useState(false)
  const [lastDictated, setLastDictated] = useState('')
  const [vocabularyOffer, setVocabularyOffer] = useState<string>()
  const [dismissedWords, setDismissedWords] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => { if (usable) setSetupOpen(false) }, [usable])
  const current = useRef<ActiveRecording>(undefined), generation = useRef(0)
  const expanded = phase !== 'idle'
  useLayoutEffect(() => { onActiveChange(expanded); return () => { onActiveChange(false) } }, [expanded, onActiveChange])

  const cancel = useCallback((): void => {
    generation.current++
    const active = current.current
    current.current = undefined
    if (active) { clearTimeout(active.timer); active.abort.abort(); void disposeRecording(active.capture) }
    setPending(''); setMessage(''); setAction(undefined); setPhase('idle'); setSetupOpen(false)
  }, [])
  useEffect(() => {
    setPending(''); setMessage(''); setAction(undefined); setPhase('idle'); setSetupOpen(false)
    setLastDictated(''); setVocabularyOffer(undefined); setDismissedWords(new Set())
    const blur = (): void => { if (current.current?.phase === 'recording') cancel() }
    const visibility = (): void => {
      if (document.hidden && current.current && current.current.phase !== 'transcribing') cancel()
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && current.current) { event.preventDefault(); cancel() }
    }
    window.addEventListener('blur', blur); document.addEventListener('visibilitychange', visibility)
    document.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('blur', blur); document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('keydown', escape)
      generation.current++
      const active = current.current
      current.current = undefined
      if (active) { clearTimeout(active.timer); active.abort.abort(); void disposeRecording(active.capture) }
    }
  }, [cancel, sessionId])

  const feedback = useCallback((text: string, recovery?: FeedbackAction): void => {
    setMessage(text); setAction(recovery); setPhase('feedback')
  }, [])
  const enqueuePhrase = useCallback((active: ActiveRecording, run: number, wav: Uint8Array<ArrayBuffer>): void => {
    if (transcribePhrase === undefined || wav.byteLength > active.maxAudioBytes) return
    const phraseIndex = active.phraseCount++
    active.phraseQueue = active.phraseQueue.then(async () => {
      if (run !== generation.current || active.abort.signal.aborted) return
      const result = await transcribePhrase({
        audioBase64: audioBase64(wav),
        providerId: active.selection.providerId,
        language: active.selection.language,
        phraseIndex,
        ...active.liveText === '' ? {} : { previousText: active.liveText },
      }, active.abort.signal)
      if (run !== generation.current || !result.ok) return
      const trimmed = result.value.text.trim()
      // A pause in silence or background music comes back as phantom text; never type it.
      if (trimmed === '' || isNonSpeechTranscript(trimmed)) return
      const piece = active.liveText === '' ? trimmed : ` ${trimmed}`
      if (inputActions.insertText(piece, active.span)) {
        active.span = inputActions.captureInsertion()
        active.liveText += piece
        setLastDictated(active.liveText)
      }
    }).catch((_phraseError: unknown) => {
      // A dropped partial phrase never aborts capture; the final flush or complete recording handles remaining speech.
    })
  }, [inputActions, transcribePhrase])
  const finish = useCallback(async (): Promise<void> => {
    const active = current.current
    if (!active || active.phase !== 'recording') return
    active.phase = 'transcribing'
    const run = generation.current
    clearTimeout(active.timer); setPhase('transcribing')
    const transcribeRecording = async (audio: Uint8Array<ArrayBuffer>): Promise<void> => {
      if (audio.byteLength > active.maxAudioBytes) { feedback(t('tooLarge')); return }
      const result = await transcribe({ audioBase64: audioBase64(audio), providerId: active.selection.providerId,
        language: active.selection.language }, active.abort.signal)
      if (run !== generation.current) return
      if (!result.ok) {
        const code = result.error.code === 'speech/transcription-failed' ? result.error.details.code : undefined
        if (code === undefined) { feedback(t('failed', { message: result.error.message })); return }
        feedback(t(`failure.${code}`), code === 'sign-in-required' && accountSignIn ? { kind: 'sign-in' }
          : (code === 'service-unavailable' || code === 'quota-exceeded') && local !== undefined
            ? { kind: 'use-local', provider: local } : undefined)
        return
      }
      if (result.value.text.trim() === '' || isNonSpeechTranscript(result.value.text)) { feedback(t('empty')); return }
      if (!inputActions.insertText(result.value.text, active.span)) { setPending(result.value.text); feedback(t('conflict')); return }
      setLastDictated(result.value.text)
      setPhase('idle')
    }
    try {
      if (active.phraseCount > 0 && transcribePhrase !== undefined) {
        const trailing = active.capture.flushPendingPhrase()
        if (trailing !== undefined) enqueuePhrase(active, run, trailing)
        // Stop capture while live phrases settle so a failed or empty partial result can still recover the complete recording.
        const stopped = active.capture.stop(active.maxDurationSeconds).then(
          audio => ({ ok: true as const, audio }),
          (failure: unknown) => ({ ok: false as const, failure }),
        )
        await active.phraseQueue
        if (run !== generation.current) { await stopped; return }
        if (active.liveText.trim() !== '') {
          await stopped
          setLastDictated(active.liveText.trim())
          setPhase('idle')
          return
        }
        const full = await stopped
        if (!full.ok) throw full.failure
        await transcribeRecording(full.audio)
        return
      }
      const audio = await active.capture.stop(active.maxDurationSeconds)
      if (run !== generation.current) return
      await transcribeRecording(audio)
    } catch (failure) {
      await disposeRecording(active.capture)
      if (run === generation.current) feedback(failureText(failure, t))
    } finally { if (run === generation.current) current.current = undefined }
  }, [accountSignIn, enqueuePhrase, feedback, inputActions, local, t, transcribe, transcribePhrase])
  const start = useCallback(async (): Promise<void> => {
    if (!catalog || !usable || locked || current.current) return
    const run = ++generation.current
    const active: ActiveRecording = { capture: createRecording(), abort: new AbortController(),
      span: inputActions.captureInsertion(), selection: catalog.selection, cloud,
      maxDurationSeconds: catalog.maxDurationSeconds, maxAudioBytes: catalog.maxAudioBytes, phase: 'requesting',
      phraseCount: 0, liveText: '', phraseQueue: Promise.resolve() }
    current.current = active
    setMessage(''); setPending(''); setAction(undefined); setPhase('requesting')
    try {
      await active.capture.start((failure) => {
        if (run !== generation.current || current.current !== active || active.phase === 'transcribing') return
        current.current = undefined
        clearTimeout(active.timer); active.abort.abort()
        feedback(failureText(failure, t))
      // Automatic language detection needs the complete utterance; per-phrase hints can mis-detect short or silence-padded chunks.
      }, transcribePhrase === undefined || active.selection.language === 'auto' ? undefined : {
        onPhrase: (wav) => { enqueuePhrase(active, run, wav) },
      })
      if (run !== generation.current || current.current !== active) return
      active.phase = 'recording'
      setPhase('recording')
      active.timer = setTimeout(() => { void finish() }, active.maxDurationSeconds * 1000)
    } catch (failure) {
      await disposeRecording(active.capture)
      if (run === generation.current) { current.current = undefined; feedback(failureText(failure, t)) }
    }
  }, [catalog, cloud, createRecording, enqueuePhrase, feedback, finish, inputActions, locked, t, transcribePhrase, usable])
  const acceptVocabularyOffer = useCallback((word: string): void => {
    setVocabularyOffer(undefined)
    setDismissedWords(prev => new Set([...prev, word.toLowerCase()]))
    void configure({ vocabulary: [...vocabulary, word] }).catch((_saveError: unknown) => {
      // Failed vocabulary persistence leaves the composer draft intact; settings remain editable directly.
    })
  }, [configure, vocabulary])
  const dismissVocabularyOffer = useCallback((word: string): void => {
    setVocabularyOffer(undefined)
    setDismissedWords(prev => new Set([...prev, word.toLowerCase()]))
  }, [])
  const guidance = voiceGuidance(catalog, readiness.connected)
  const applyLocalProvider = useCallback((target: SpeechProviderView): void => {
    setSetupOpen(false); setAction(undefined); setPhase('idle'); setSwitching(target.id)
    void configure({ providerId: target.id }).then(() => {
      if (target.preparation.phase === 'unprepared' && navigable) openSettings()
    }, (failure: unknown) => { setSwitching(undefined); feedback(failureText(failure, t)) })
  }, [configure, feedback, navigable, openSettings, t])
  const requestSignIn = useCallback((): void => {
    setSetupOpen(false); setAction(undefined); setPhase('idle'); signIn()
  }, [signIn])
  const acceptCurrentOffer = useCallback((): void => {
    if (vocabularyOffer !== undefined) acceptVocabularyOffer(vocabularyOffer)
  }, [acceptVocabularyOffer, vocabularyOffer])
  const dismissCurrentOffer = useCallback((): void => {
    if (vocabularyOffer !== undefined) dismissVocabularyOffer(vocabularyOffer)
  }, [dismissVocabularyOffer, vocabularyOffer])
  const preventTriggerMouseDown = useCallback((event: MouseEvent<HTMLButtonElement>): void => { event.preventDefault() }, [])
  const startOrSetup = useCallback((): void => { if (usable) void start(); else setSetupOpen(true) }, [start, usable])
  const dismissSetup = useCallback((): void => { setSetupOpen(false) }, [])
  const openSetupDetails = useCallback((): void => { setSetupOpen(false); openSettings() }, [openSettings])
  const stopRecording = useCallback((): void => { void finish() }, [finish])
  const insertPending = useCallback((): void => {
    if (inputActions.insertText(pending, inputActions.captureInsertion())) { setPending(''); setPhase('idle') }
  }, [inputActions, pending])
  const retryRecording = useCallback((): void => { void start() }, [start])
  const applyLocal = useCallback((): void => {
    /* v8 ignore next -- the setup dialog offers this only while a local provider is installed */
    if (local === undefined) return
    applyLocalProvider(local)
  }, [applyLocalProvider, local])
  const applyActionProvider = useCallback((): void => {
    /* v8 ignore next -- the button renders only for a feedback action that names a local provider */
    if (action === undefined || action.kind === 'sign-in') return
    applyLocalProvider(action.provider)
  }, [action, applyLocalProvider])
  if (!expanded) return <>
    {useInput !== undefined && lastDictated !== '' && <CorrectionWatcher useInput={useInput}
      lastDictated={lastDictated} vocabulary={vocabulary} dismissed={dismissedWords} onCandidate={setVocabularyOffer} />}
    {vocabularyOffer !== undefined && <span className={css.correctionOffer} role="status">
      <span>{t('vocabularyOffer', { word: vocabularyOffer })}</span>
      <Button type="button" size="sm" variant="ghost" onClick={acceptCurrentOffer}>
        {t('vocabularyOfferAdd')}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={dismissCurrentOffer}>
        {t('vocabularyOfferDismiss')}</Button>
    </span>}
    <Tooltip label={t(cloud ? 'dictateCloud' : 'dictate')} disabled={!usable} side="top" portal>
      <span className={css.triggerAnchor}><Button className={css.trigger} size="sm" disabled={locked}
        aria-label={t(usable ? 'start' : 'setupPrompt.trigger')} aria-haspopup={usable ? undefined : 'dialog'}
        onMouseDown={preventTriggerMouseDown}
        onClick={startOrSetup}><IconMicrophoneOutlineRegular size={18} /></Button></span>
    </Tooltip>
    {toggleLiveTalk !== undefined && useLiveTalk !== undefined && <LiveTalkControl
      sessionId={sessionId} usable={usable} locked={locked} useLiveTalk={useLiveTalk} toggleLiveTalk={toggleLiveTalk} t={t} />}
    <VoiceSetupDialog open={setupOpen && guidance !== null} kind={guidance ?? 'unavailable'}
      onDismiss={dismissSetup}
      onOpenDetails={navigable ? openSetupDetails : undefined}
      onSignIn={accountSignIn ? requestSignIn : undefined}
      onUseLocal={local === undefined ? undefined : applyLocal} t={t} />
  </>
  return <div className={css.captureRow} data-voice-activity={phase}>
    <Button type="button" className={css.roundButton} size="sm" aria-label={t(pending ? 'discard' : 'cancel')}
      onClick={cancel}><IconCloseOutlineRegular size={14} /></Button>
    {phase === 'recording' ? <Waveform recording={current.current?.capture} label={t('recording')} />
      : <span className={css.activityMessage} role="status" title={pending || message}>
        {(phase === 'requesting' || phase === 'transcribing') && <StateDot state="ongoing" />}
        {phase === 'feedback' ? message : t(phase === 'requesting' ? 'requesting'
          : provider?.preparation.phase === 'waking' ? 'wakingShort' : current.current?.cloud === true ? 'transcribingCloud' : 'transcribingShort')}</span>}
    {phase === 'recording' && <Button type="button" className={css.roundButton} size="sm" aria-label={t('stop')}
      onClick={stopRecording}><IconStopFillRegular size={14} /></Button>}
    {phase === 'feedback' && action !== undefined && <Button className={css.inlineAction} size="sm" type="button"
      onClick={action.kind === 'sign-in' ? requestSignIn : applyActionProvider}>
      {t(action.kind === 'sign-in' ? 'signIn' : 'useLocal')}</Button>}
    {phase === 'feedback' && (pending
      ? <Button className={css.inlineAction} size="sm" type="button" onClick={insertPending}>{t('insert')}</Button>
      : <Button className={css.roundButton} size="sm" type="button" aria-label={t('retryRecording')} disabled={!usable || locked}
        onClick={retryRecording}><IconMicrophoneOutlineRegular size={18} /></Button>)}
  </div>
}
