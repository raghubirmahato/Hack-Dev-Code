/** Provider-owned preparation steps and persisted recognition preferences. */
import { useCallback, useEffect, useState } from 'react'
import { Button, DisclosureRow, IconChevronDownOutlineRegular, StateDot, type StateDotState } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@hackdevcode/dsh-client-ui-slots/client'
import type { SpeechPreparationState, SpeechProviderId, SpeechProviderView, SpeechSelectionPatch } from '@hackdevcode/dsh-experimental-speech-to-text/types'
import type { VoiceInputInjected } from './VoiceInput.tsx'
import { offeredLanguages, providerLabel, selectedProvider } from './guidance.ts'
import { MicrophonePicker } from './MicrophonePicker.tsx'
import { NS } from './locales.ts'
import css from './VoiceInput.module.css'

/** One recognizer's resource readiness and explicit preparation controls. */
export type PreparationCardProps = Pick<InjectFace<VoiceInputInjected>, 'prepare' | 'cancelPreparation'>
  & PropsLocale<typeof NS> & {
    readonly provider: SpeechProviderView
    readonly connected: boolean
    /** Open account sign-in; absent while the account UI offers no entry. */
    readonly signIn?: (() => void) | undefined
  }

function preparationTone(state: SpeechPreparationState): StateDotState {
  if (state.phase === 'ready' || state.phase === 'standby') return 'done'
  if (state.phase === 'failed') return 'error'
  if (state.phase === 'unprepared' || state.phase === 'cancelled' || state.phase === 'unavailable') return 'idle'
  return 'ongoing'
}

function byteText(state: Extract<SpeechPreparationState, { phase: 'downloading' }>, t: PropsLocale<typeof NS>['t']): string {
  return state.totalBytes === undefined ? t('downloadUnknown', { completed: (state.completedBytes / 1_000_000).toFixed(1) })
    : t('downloadBytes', { completed: (state.completedBytes / 1_000_000).toFixed(1),
      total: (state.totalBytes / 1_000_000).toFixed(1), percent: String(Math.floor(state.completedBytes / state.totalBytes * 100)) })
}

function DownloadProgress({ state, t }: { state: SpeechPreparationState } & PropsLocale<typeof NS>) {
  return state.phase === 'downloading' && state.totalBytes !== undefined
    ? <progress className={css.progress} aria-label={t('downloadProgress')} value={state.completedBytes} max={state.totalBytes} /> : null
}

function PreparationFailure({ state, t }: { state: Extract<SpeechPreparationState, { phase: 'failed' }> } & PropsLocale<typeof NS>) {
  const failure = state.download
  if (!failure) return <p className={css.preparationError} role="alert">{t('preparationFailed', { message: state.message })}</p>
  return <div className={css.downloadFailure} role="alert">
    <p className={css.preparationError}>{t(`download.${failure.reason}`, { resource: failure.resource, status: String(failure.status) })}</p>
    <p>{t(`downloadAdvice.${failure.reason}`)}</p>
    <small className={css.metric}>{t('downloadSource', { source: failure.source })}</small>
    {failure.code && <small className={css.metric}>{t('downloadCode', { code: failure.code })}</small>}
  </div>
}

/** Render a collapsed current-step summary or all Host-owned preparation steps. */
export function PreparationCard({ provider, connected, prepare, cancelPreparation, signIn, t }: PreparationCardProps) {
  const state = provider.preparation
  const [expanded, setExpanded] = useState(false), [now, setNow] = useState(Date.now), [error, setError] = useState('')
  const [source, setSource] = useState(''), [submitting, setSubmitting] = useState(false)
  const sources = provider.downloadSources ?? []
  const [firstSource = ''] = sources
  const selectedSource = sources.includes(source) ? source : sources.length === 1 ? firstSource : ''
  const canPrepare = ['unprepared', 'cancelled', 'failed'].includes(state.phase)
  const current = state.steps?.find(step => step.status === 'running' || step.status === 'failed' || step.status === 'cancelled')
  const preparing = preparationTone(state) === 'ongoing'
  const startedAt = current?.startedAt ?? ('startedAt' in state ? state.startedAt : undefined)
  useEffect(() => {
    if (!preparing || startedAt === undefined) return
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [preparing, startedAt])
  const run = useCallback(async (action: () => Promise<unknown>): Promise<void> => {
    setError(''); setSubmitting(true)
    try { await action() } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setSubmitting(false) }
  }, [])
  const toggleExpanded = useCallback(() => { setExpanded(value => !value) }, [])
  const prepareProvider = useCallback(() => {
    void run(() => selectedSource === '' ? prepare(provider.id) : prepare(provider.id, { downloadSource: selectedSource }))
  }, [prepare, provider.id, run, selectedSource])
  const cancelPrepare = useCallback(() => { void run(() => cancelPreparation(provider.id)) }, [cancelPreparation, provider.id, run])
  const metric = state.phase === 'downloading' ? byteText(state, t)
    : preparing && startedAt !== undefined ? t('elapsed', { seconds: String(Math.max(0, Math.floor((now - startedAt) / 1000))) }) : ''
  const summary = !connected ? t('reconnecting') : preparing && current ? t(`step.${current.kind}`, { name: provider.name })
    : state.phase === 'downloading' ? t('short.downloading')
      : state.phase === 'failed' ? t('short.failed')
        : state.phase === 'ready' && provider.location === 'cloud' ? t('cloudReady')
          : state.phase === 'unavailable' ? t(`unavailable.${state.reason}`)
            : t(`preparation.${state.phase}`, { name: provider.name })
  return <section className={css.preparation} data-speech-provider={provider.id}>
    <strong>{providerLabel(provider, t)}</strong>
    {state.phase === 'unprepared' && provider.location === 'host-local' && provider.setupEstimate && <div className={css.setupEstimate}>
      <p>{t('setup.local')}</p>
      <dl>
        <div><dt>{t('setup.disk')}</dt><dd>{t('setup.diskValue', {
          gb: String(Number((provider.setupEstimate.recommendedDiskBytes / 1_000_000_000).toFixed(1))),
        })}</dd></div>
        <div><dt>{t('setup.memory')}</dt><dd>{t('setup.memoryValue', {
          gb: String(Number((provider.setupEstimate.expectedMemoryBytes / 1_000_000_000).toFixed(1))),
        })}</dd></div>
        <div><dt>{t('setup.time')}</dt><dd>{t('setup.timeValue', {
          min: String(provider.setupEstimate.minimumMinutes), max: String(provider.setupEstimate.maximumMinutes),
        })}</dd></div>
      </dl>
      <small>{t('setup.estimateNote')}</small>
    </div>}
    <DisclosureRow icon={<StateDot state={preparationTone(state)} size={16} appearance="step" />}
      title={expanded ? t('preparationSteps') : summary} open={expanded} expandable={(state.steps?.length ?? 0) > 0} expandOnRowClick previewChevron={false}
      onToggle={toggleExpanded} rowClassName={css.summaryRow} titleClassName={css.summaryTitle}
      collapsedContent={<><span className={css.metric} role="status">{metric}</span>{state.steps && <IconChevronDownOutlineRegular />}</>}>
      <ol className={css.steps}>
        {state.steps?.map(step => <li key={step.kind} data-step={step.kind} data-step-state={step.status}
          aria-label={`${t(`step.${step.kind}`, { name: provider.name })} · ${t(`stepStatus.${step.status}`)}`}>
          <StateDot appearance="step" size={16} state={step.status === 'complete' ? 'done' : step.status === 'running' ? 'ongoing'
            : step.status === 'failed' ? 'error' : 'idle'} />
          <div className={css.stepBody}><span>{t(`step.${step.kind}`, { name: provider.name })}</span>
            {step.status === 'running' && <div className={css.stepProgress}>
              <span className={css.metric} role="status">{metric}</span><DownloadProgress state={state} t={t} />
              {state.phase === 'downloading' && <small>{state.resource}</small>}
            </div>}
          </div>
        </li>)}
      </ol>
    </DisclosureRow>
    {!expanded && <DownloadProgress state={state} t={t} />}
    {state.phase === 'failed' && <PreparationFailure state={state} t={t} />}
    {canPrepare && sources.length > 0 && <div className={css.sourceChoice}>
      <label>{t('sourceChoice')}<select aria-label={t('sourceChoice')} value={selectedSource} disabled={!connected || submitting || sources.length === 1}
        onChange={(event) => { setSource(event.target.value) }}>
        {sources.length > 1 && <option value="">{t('sourceAuto')}</option>}
        {sources.map(origin => <option key={origin} value={origin}>
          {origin === 'https://huggingface.co' ? t('sourceHuggingFace')
            : origin === 'https://hf-mirror.com' ? t('sourceMirror') : origin}
        </option>)}
      </select></label>
      <small className={css.metric}>{t(selectedSource === '' ? 'sourceAutoHelp' : 'sourceManualHelp')}</small>
    </div>}
    <div className={css.preparationActions}>
      {state.phase === 'unavailable' && signIn !== undefined
        && <Button variant="outline" size="sm" disabled={!connected} onClick={signIn}>{t('signIn')}</Button>}
      {canPrepare && <Button variant="outline" size="sm" disabled={!connected || submitting}
        onClick={prepareProvider}>{t(state.phase === 'unprepared' ? 'prepare' : 'retryPrepare')}</Button>}
      {preparing && state.phase !== 'waking' && <Button variant="ghost" size="sm" disabled={!connected || submitting || state.phase === 'cancelling'}
        onClick={cancelPrepare}>{t('cancelPrepare')}</Button>}
    </div>
    {error && <p className={css.preparationError} role="alert">{t('failed', { message: error })}</p>}
  </section>
}

/** Recognition preferences and preparation cards shared by plugin details and Settings. */
export function VoicePreparation({ useSpeechReadiness, useAccountSignIn, signIn, ...props }: Pick<InjectFace<VoiceInputInjected>,
  'useSpeechReadiness' | 'useAccountSignIn' | 'signIn' | 'configure' | 'prepare' | 'cancelPreparation' | 'createRecording'
  | 'useMicrophoneDevice' | 'selectMicrophone'> & PropsLocale<typeof NS>) {
  const readiness = useSpeechReadiness(value => value), catalog = readiness.catalog
  const signInPresent = useAccountSignIn(present => present)
  const [saving, setSaving] = useState(false), [error, setError] = useState('')
  const [vocabInput, setVocabInput] = useState('')
  const configureProp = props.configure
  const configure = useCallback(async (patch: SpeechSelectionPatch): Promise<void> => {
    setSaving(true); setError('')
    try { await configureProp(patch) } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setSaving(false) }
  }, [configureProp])
  const selected = selectedProvider(catalog)
  const cleanupEnabled = catalog?.dictation?.cleanup ?? true
  const vocabulary = catalog?.dictation?.vocabulary ?? []
  const addVocabularyTerm = useCallback((): void => {
    const trimmed = vocabInput.trim()
    if (trimmed === '') return
    setVocabInput('')
    if (vocabulary.some(term => term.toLowerCase() === trimmed.toLowerCase())) return
    void configure({ vocabulary: [...vocabulary, trimmed] })
  }, [configure, vocabInput, vocabulary])
  const removeVocabularyTerm = (term: string): void => {
    void configure({ vocabulary: vocabulary.filter(item => item !== term) })
  }
  // Billing and the DeepSeek guide apply only while the provider a recording would use is cloud-hosted.
  const cloudBilled = selected?.location === 'cloud'
  const accountManagedCloud = cloudBilled && selected.authKind !== 'api-key'
  // Key order is the menu order: automatic detection, primary languages, then remaining recognition languages.
  const languageNames: Readonly<Record<string, string>> = {
    auto: props.t('auto'), zh: props.t('zh'), en: props.t('en'), ne: props.t('ne'), hi: props.t('hi'),
    ur: props.t('ur'), bn: props.t('bn'), ta: props.t('ta'), yue: props.t('yue'), ja: props.t('ja'),
    es: props.t('es'), fr: props.t('fr'), de: props.t('de'), ru: props.t('ru'), pt: props.t('pt'), ko: props.t('ko'),
    tr: props.t('tr'), pl: props.t('pl'), ca: props.t('ca'), nl: props.t('nl'), ar: props.t('ar'),
    sv: props.t('sv'), it: props.t('it'), id: props.t('id'), fi: props.t('fi'), vi: props.t('vi'),
    he: props.t('he'), uk: props.t('uk'), el: props.t('el'), ms: props.t('ms'), cs: props.t('cs'),
    ro: props.t('ro'), da: props.t('da'), hu: props.t('hu'), no: props.t('no'), th: props.t('th'),
    hr: props.t('hr'), bg: props.t('bg'), lt: props.t('lt'), la: props.t('la'), mi: props.t('mi'),
    ml: props.t('ml'), cy: props.t('cy'), sk: props.t('sk'), te: props.t('te'), fa: props.t('fa'),
    lv: props.t('lv'), sr: props.t('sr'), az: props.t('az'), sl: props.t('sl'), kn: props.t('kn'),
    et: props.t('et'), mk: props.t('mk'), br: props.t('br'), eu: props.t('eu'), is: props.t('is'),
    hy: props.t('hy'), mn: props.t('mn'), bs: props.t('bs'), kk: props.t('kk'), sq: props.t('sq'),
    sw: props.t('sw'), gl: props.t('gl'), mr: props.t('mr'), pa: props.t('pa'), si: props.t('si'),
    km: props.t('km'), sn: props.t('sn'), yo: props.t('yo'), so: props.t('so'), af: props.t('af'),
    oc: props.t('oc'), ka: props.t('ka'), be: props.t('be'), tg: props.t('tg'), sd: props.t('sd'),
    gu: props.t('gu'), am: props.t('am'), yi: props.t('yi'), lo: props.t('lo'), uz: props.t('uz'),
    fo: props.t('fo'), ht: props.t('ht'), ps: props.t('ps'), tk: props.t('tk'), nn: props.t('nn'),
    mt: props.t('mt'), sa: props.t('sa'), lb: props.t('lb'), my: props.t('my'), bo: props.t('bo'),
    tl: props.t('tl'), mg: props.t('mg'), as: props.t('as'), tt: props.t('tt'), haw: props.t('haw'),
    ln: props.t('ln'), ha: props.t('ha'), ba: props.t('ba'), jw: props.t('jw'), su: props.t('su'),
  }
  const language = catalog?.selection.language
  const languages = offeredLanguages(catalog, Object.keys(languageNames))
  const fallback = selected !== undefined && language !== undefined && !selected.languages.includes(language)
  // An explicit choice shows only its provider; Automatic lists cloud providers before Host-local ones.
  const cards = catalog === null ? []
    : catalog.selection.mode === 'explicit' ? catalog.providers.filter(provider => provider.id === catalog.selection.providerId)
      : [...catalog.providers].sort((a, b) => Number(a.location !== 'cloud') - Number(b.location !== 'cloud'))
  return <div>
    {catalog && <div className={css.preferences}>
      <MicrophonePicker {...props} />
      <label>{props.t('provider')}<select value={catalog.selection.mode === 'auto' ? 'auto' : catalog.selection.providerId}
        disabled={!readiness.connected || saving}
        onChange={(event) => { void configure({ providerId: event.target.value === 'auto' ? 'auto' : event.target.value as SpeechProviderId }) }}>
        <option value="auto">{props.t('providerAuto')}</option>
        {catalog.providers.map(provider => <option key={provider.id} value={provider.id}>{providerLabel(provider, props.t)}</option>)}
      </select></label>
      {selected && <p className={css.selectionHint} role="status">
        <span>{props.t('selection.current', { name: providerLabel(selected, props.t) })}</span>
      </p>}
      {cloudBilled && <p className={css.billing}>
        <span>{props.t('cloudBilling')}</span>
        {accountManagedCloud && <a className={css.link} href={props.t('cloudGuideUrl')} target="_blank" rel="noopener noreferrer">{props.t('cloudGuide')}</a>}
      </p>}
      <label>{props.t('language')}<select value={catalog.selection.language} disabled={!readiness.connected || saving}
        onChange={(event) => { void configure({ language: event.target.value }) }}>
        {languages.map(code => <option key={code} value={code}>{languageNames[code] ?? code}</option>)}
      </select></label>
      {fallback && <p className={css.metric} role="status">
        {props.t(`languageFallback.${selected.location}`, { language: languageNames[catalog.selection.language] ?? catalog.selection.language })}
      </p>}
      <p>{props.t(selected?.location === 'cloud' ? 'cloud' : 'local')}</p>
      {catalog.selection.mode === 'auto' && <p className={css.metric}>{props.t('selection.autoHelp')}</p>}
      <div className={css.cleanupRow}>
        <input id="voice-dictation-cleanup" type="checkbox" checked={cleanupEnabled} disabled={!readiness.connected || saving}
          onChange={(event) => { void configure({ cleanup: event.target.checked }) }} />
        <label htmlFor="voice-dictation-cleanup">{props.t('cleanupLabel')}</label>
      </div>
      <p className={css.metric}>{props.t('cleanupHelp')}</p>
      <div className={css.vocabularyBlock}>
        <strong>{props.t('vocabularyLabel')}</strong>
        <div className={css.vocabularyForm}>
          <input type="text" aria-label={props.t('vocabularyLabel')} placeholder={props.t('vocabularyPlaceholder')}
            value={vocabInput} disabled={!readiness.connected || saving}
            onChange={(event) => { setVocabInput(event.target.value) }}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addVocabularyTerm() } }} />
          <Button type="button" variant="outline" size="sm" disabled={!readiness.connected || saving || vocabInput.trim() === ''}
            onClick={addVocabularyTerm}>{props.t('vocabularyAdd')}</Button>
        </div>
        {vocabulary.length > 0 && <ul className={css.vocabularyList}>
          {vocabulary.map(term => <li key={term} className={css.vocabularyChip}>
            <span>{term}</span>
            <button type="button" aria-label={props.t('vocabularyRemove', { term })} disabled={!readiness.connected || saving}
              onClick={() => { removeVocabularyTerm(term) }}>{'\u00d7'}</button>
          </li>)}
        </ul>}
        <p className={css.metric}>{props.t('vocabularyHelp')}</p>
      </div>
      {error && <p role="alert">{props.t('failed', { message: error })}</p>}
    </div>}
    {cards.map(provider => <PreparationCard key={provider.id} provider={provider} connected={readiness.connected}
      signIn={signInPresent && provider.authKind !== 'api-key' ? signIn : undefined} {...props} />)}
    {!catalog && <p role="status">{props.t('loading')}</p>}
    {readiness.error && <p role="alert">{props.t('failed', { message: readiness.error })}</p>}
  </div>
}
