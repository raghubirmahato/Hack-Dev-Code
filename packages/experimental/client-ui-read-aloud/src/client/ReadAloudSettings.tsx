/**
 * Bundle details: the voice preference with its audition, what keeps the read-aloud control hidden, how reading is
 * billed, which languages are read, and where the service is documented.
 */
import { useCallback, useEffect, useId, useState } from 'react'
import { Button, IconWarningOutlineRegular, Toast } from '@hackdevcode/dsh-client-ui-primitives/client'
import type {} from '@hackdevcode/dsh-client-ui-plugin-manager/client'
import type { HostObservable, InjectFace, PropsLocale } from '@hackdevcode/dsh-client-ui-slots/client'
import type { ReadAloudStatus } from '@hackdevcode/dsh-read-aloud/types'
import type { NS, ReadAloudKey } from './locales.ts'
import { ReadControl } from './ReadControl.tsx'
import type { ReaderState, ReadingNotice, SampleTarget } from './reader.ts'
import css from './ReadAloud.module.css'

/** Entry-injected availability, audition state, and the verbs of the section. */
export interface ReadAloudSettingsInjected {
  hooks: {
    readAloudStatus: HostObservable<ReadAloudStatus>
    reader: HostObservable<ReaderState>
    /** Whether the account sign-in service is present; the sign-in action is offered only while it is. */
    accountSignIn: HostObservable<boolean>
  }
  /** Open the DeepSeek account sign-in. */
  signIn: () => void
  /**
   * Save the voice that later readings use.
   * @param voice - one of the voices the status lists.
   * @returns after the Host saved it; rejects when the Host refuses it or cannot be reached.
   */
  configure: (voice: string) => Promise<void>
  /**
   * Save per-language voice overrides (e.g. `{ hi: 'hi_IN-rohan-medium', ne: 'ne_NP-google-medium' }`).
   * @param voiceByLanguage - updated per-language override map.
   */
  configureLanguageVoices?: ((voiceByLanguage: Readonly<Record<string, string>>) => Promise<void>) | undefined
  /**
   * Start the audition of one voice, or stop it while it loads or plays.
   * @param sample - voice, sentence language, and audio rate.
   */
  toggleSample: (sample: SampleTarget) => void
  /** Stop the audition in progress. */
  stopSample: () => void
  /**
   * Retire the audition failure the toast finished showing.
   * @param seq - sequence of that failure.
   */
  dismissSampleNotice: (seq: number) => void
}

/** Props of the bundle details section. */
export type ReadAloudSettingsProps = InjectFace<ReadAloudSettingsInjected> & PropsLocale<typeof NS>

/** Display names of the voices this Client knows; another id is shown as written. */
const VOICE_NAMES: ReadonlyMap<string, ReadAloudKey> = new Map<string, ReadAloudKey>([['stella', 'voice.stella'], ['tide', 'voice.tide']])
/** Audition failures that a sign-in, another API key, or a restored balance resolves; any other is a service failure. */
const CREDENTIAL: ReadonlySet<ReadingNotice> = new Set<ReadingNotice>(['sign-in-required', 'api-key-invalid', 'quota-exceeded'])
/** A failure names what to check, so it stays longer than the default three seconds. */
const HOLD_MS = 6000

/** The toast of one audition failure, retiring it once it has been shown. */
function SampleNoticeToast({ notice, t, dismiss }: {
  readonly notice: NonNullable<ReaderState['sampleNotice']>
  readonly t: ReadAloudSettingsProps['t']
  readonly dismiss: (seq: number) => void
}) {
  const { seq } = notice
  const done = useCallback((): void => { dismiss(seq) }, [dismiss, seq])
  return (
    <Toast
      text={t(CREDENTIAL.has(notice.kind) ? 'sample.credential' : 'sample.unavailable')}
      icon={<IconWarningOutlineRegular />}
      holdMs={HOLD_MS}
      onDone={done}
    />
  )
}

/**
 * Render the read-aloud section of the bundle's details.
 * @param props - the injected state hooks and verbs, and the translator.
 * @returns the voice preference while the Host reports voices, the availability line while the control is hidden, then
 * the billing and language notes with the guide link.
 */
export function ReadAloudSettings(props: ReadAloudSettingsProps) {
  const {
    useReadAloudStatus, useReader, useAccountSignIn, signIn, configure, configureLanguageVoices,
    toggleSample, stopSample, dismissSampleNotice, t,
  } = props
  const state = useReadAloudStatus(status => status.state)
  const synthesis = useReadAloudStatus(status => status.synthesis)
  const sample = useReader(reader => reader.sample)
  const notice = useReader(reader => reader.sampleNotice)
  const canSignIn = useAccountSignIn(present => present)
  const [saving, setSaving] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  const field = useId()
  const hiField = useId()
  const neField = useId()
  // Leaving the details ends the audition: no control for it remains on screen.
  useEffect(() => stopSample, [stopSample])
  const choose = async (voice: string): Promise<void> => {
    setSaving(true)
    setUnsaved(false)
    try {
      await configure(voice)
    } catch (_refused) {
      // The Host kept the earlier voice and the status stream still reports it; the line below says so.
      setUnsaved(true)
    } finally {
      setSaving(false)
    }
  }
  const chooseLanguageVoice = async (language: 'hi' | 'ne', voice: string): Promise<void> => {
    if (configureLanguageVoices === undefined) return
    setSaving(true)
    setUnsaved(false)
    const entries = Object.entries(synthesis?.voiceByLanguage ?? {}).filter(([key]) => key !== language)
    if (voice !== '') entries.push([language, voice])
    const next: Record<string, string> = Object.fromEntries(entries)
    try {
      await configureLanguageVoices(next)
    } catch (_refused) {
      // The Host kept the earlier language override; surface the retry message.
      setUnsaved(true)
    } finally {
      setSaving(false)
    }
  }
  const allVoices = synthesis?.allVoices ?? []
  const hindiVoices = allVoices.filter(voice => voice.startsWith('hi_IN-'))
  const nepaliVoices = allVoices.filter(voice => voice.startsWith('ne_NP-'))
  const hindiSampleVoice = synthesis?.voiceByLanguage?.hi ?? hindiVoices[0]
  const nepaliSampleVoice = synthesis?.voiceByLanguage?.ne ?? nepaliVoices[0]
  const audition = useCallback((): void => {
    /* v8 ignore next -- the audition control renders only while the Host reports voices */
    if (synthesis === undefined) return
    toggleSample({ voice: synthesis.voice, language: t('settings.sampleLanguage'), sampleRate: synthesis.sampleRate })
  }, [synthesis, t, toggleSample])
  const auditionHindi = useCallback((): void => {
    if (hindiSampleVoice !== undefined) toggleSample({ voice: hindiSampleVoice, language: 'hi', sampleRate: 22_050 })
  }, [hindiSampleVoice, toggleSample])
  const auditionNepali = useCallback((): void => {
    if (nepaliSampleVoice !== undefined) toggleSample({ voice: nepaliSampleVoice, language: 'ne', sampleRate: 22_050 })
  }, [nepaliSampleVoice, toggleSample])
  // Only the control whose voice is being auditioned shows the busy state; the others stay ready to start their own.
  const phaseFor = (voice: string | undefined): 'loading' | 'playing' | undefined =>
    voice !== undefined && sample?.voice === voice ? sample.phase : undefined
  return (
    <div className={css.settings}>
      {state === 'sign-in-required' && (
        <p className={css.status} role="status">
          <span>{t('settings.signInRequired')}</span>
          {canSignIn && <Button size="sm" onClick={signIn}>{t('settings.signIn')}</Button>}
        </p>
      )}
      {state === 'unavailable' && <p className={css.status} role="status">{t('settings.unavailable')}</p>}
      {synthesis !== undefined && (
        <div className={css.voice}>
          <label htmlFor={field}>{t('settings.voice')}</label>
          <select id={field} value={synthesis.voice} disabled={saving} onChange={(event) => { void choose(event.target.value) }}>
            {synthesis.voices.map((voice) => {
              const name = VOICE_NAMES.get(voice)
              return <option key={voice} value={voice}>{name === undefined ? voice : t(name)}</option>
            })}
          </select>
          <ReadControl
            phase={phaseFor(synthesis.voice)}
            idleLabel={t('settings.sample')}
            busyLabel={t('settings.sampleStop')}
            disabled={state !== 'ready'}
            onToggle={audition}
          />
          {unsaved && <p className={css.voiceError} role="alert">{t('settings.voiceFailed')}</p>}
        </div>
      )}
      {synthesis !== undefined && configureLanguageVoices !== undefined && hindiVoices.length > 0 && (
        <div className={css.voice}>
          <label htmlFor={hiField}>{t('settings.voiceHindi')}</label>
          <select id={hiField} value={synthesis.voiceByLanguage?.hi ?? ''} disabled={saving}
            onChange={(event) => { void chooseLanguageVoice('hi', event.target.value) }}>
            <option value="">{t('settings.voiceAutomatic')}</option>
            {hindiVoices.map(voice => <option key={voice} value={voice}>{voice}</option>)}
          </select>
          <ReadControl
            phase={phaseFor(synthesis.voiceByLanguage?.hi ?? hindiVoices[0])}
            idleLabel={t('settings.sample')}
            busyLabel={t('settings.sampleStop')}
            disabled={state !== 'ready'}
            onToggle={auditionHindi}
          />
        </div>
      )}
      {synthesis !== undefined && configureLanguageVoices !== undefined && nepaliVoices.length > 0 && (
        <div className={css.voice}>
          <label htmlFor={neField}>{t('settings.voiceNepali')}</label>
          <select id={neField} value={synthesis.voiceByLanguage?.ne ?? ''} disabled={saving}
            onChange={(event) => { void chooseLanguageVoice('ne', event.target.value) }}>
            <option value="">{t('settings.voiceAutomatic')}</option>
            {nepaliVoices.map(voice => <option key={voice} value={voice}>{voice}</option>)}
          </select>
          <ReadControl
            phase={phaseFor(synthesis.voiceByLanguage?.ne ?? nepaliVoices[0])}
            idleLabel={t('settings.sample')}
            busyLabel={t('settings.sampleStop')}
            disabled={state !== 'ready'}
            onToggle={auditionNepali}
          />
        </div>
      )}
      <p className={css.billing}>
        <span>{t('settings.billing')}</span>
        <span>{t('settings.languages')}</span>
      </p>
      {notice !== null && (
        <SampleNoticeToast key={notice.seq} notice={notice} t={t} dismiss={dismissSampleNotice} />
      )}
    </div>
  )
}
