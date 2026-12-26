/**
 * Websites the person signed in to, on the Connectors page: add one by its address, sign in once in the window that
 * opens, and see for each whether that sign-in still holds. Each website keeps a browser profile of its own.
 */

import { useCallback, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { Button, Input, Modal, Switch, Tag } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { CustomizeSectionInjected, CustomizeSectionProps } from './CustomizeSection.tsx'
import type { SiteRow } from './forms.ts'
import type { CustomizeLocaleKey } from './locales.ts'
import css from './CustomizeSection.module.css'

type Translate = CustomizeSectionProps['t']

/** Props of {@link SitesPanel}. */
export interface SitesPanelProps {
  readonly t: Translate
  readonly busy: boolean
  /** Runs one change with the page's busy state, error bar and refresh. */
  readonly run: (change: () => Promise<void>) => void
  readonly face: Pick<CustomizeSectionInjected, 'addSite' | 'openSite' | 'setSite' | 'setSiteProfile' | 'removeSite'>
  /** The websites the search leaves. */
  readonly rows: readonly SiteRow[]
  /** Shows a message on the page. */
  readonly note: (message: string) => void
}

/** What the person is asked before something happens to one website. */
type Question = { readonly kind: 'remove' | 'rename' | 'account'; readonly site: SiteRow }

/** What is known about the sign-in, as a label. */
function SignInTag({ t, site }: { readonly t: Translate; readonly site: SiteRow }) {
  if (!site.enabled) return <Tag tone="neutral">{t('siteOff')}</Tag>
  if (site.note !== '') return <Tag tone="warning">{t('siteProblem')}</Tag>
  if (site.signIn === undefined) return <Tag tone="neutral">{t('siteUnconfirmed')}</Tag>
  if (site.signIn.state === 'needed') return <Tag tone="warning">{t('siteSignInNeeded')}</Tag>
  return <Tag tone="success">{t('siteSignedIn')}</Tag>
}

function SiteCard({
  t, busy, site, onOpen, onAsk, onEnable, onConfirm, onOwnProfile,
}: {
  readonly t: Translate
  readonly busy: boolean
  readonly site: SiteRow
  readonly onOpen: (site: SiteRow) => void
  readonly onAsk: (question: Question) => void
  readonly onEnable: (site: SiteRow, enabled: boolean) => void
  readonly onConfirm: (site: SiteRow) => void
  readonly onOwnProfile: (site: SiteRow) => void
}) {
  const handleOpen = useCallback(() => { onOpen(site) }, [onOpen, site])
  const handleEnable = useCallback((enabled: boolean) => { onEnable(site, enabled) }, [onEnable, site])
  const handleConfirm = useCallback(() => { onConfirm(site) }, [onConfirm, site])
  const handleOwnProfile = useCallback(() => { onOwnProfile(site) }, [onOwnProfile, site])
  const handleRename = useCallback(() => { onAsk({ kind: 'rename', site }) }, [onAsk, site])
  const handleAccount = useCallback(() => { onAsk({ kind: 'account', site }) }, [onAsk, site])
  const handleRemove = useCallback(() => { onAsk({ kind: 'remove', site }) }, [onAsk, site])
  const bound = site.profile?.kind === 'chrome' ? site.profile : undefined
  const signedIn = site.signIn?.state === 'signed-in'
  return (
    <li className={css.card}>
      <div className={css.head}>
        <span className={css.avatar} aria-hidden="true">{Array.from(site.title)[0]?.toUpperCase() ?? '?'}</span>
        <span className={css.name}>{site.title}</span>
        <SignInTag t={t} site={site} />
        {site.playbook && <Tag tone="neutral">{t('sitePlaybook')}</Tag>}
        <span className={css.actions}>
          <Switch checked={site.enabled} disabled={busy} label={t('siteUse', { name: site.title })} onChange={handleEnable} />
        </span>
      </div>
      <code className={css.code}>{site.url}</code>
      {site.note !== '' && <p className={css.note}>{site.note}</p>}
      {bound !== undefined && (
        <div className={css.warning}>
          <span>{t('siteOwnChrome', { profile: bound.name })}</span>
          <Button variant="outline" size="sm" disabled={busy} onClick={handleOwnProfile}>{t('siteOwnProfile')}</Button>
        </div>
      )}
      <div className={css.siteActions}>
        <Button variant="outline" size="sm" disabled={busy || !site.enabled} onClick={handleOpen}>
          {t(signedIn ? 'siteOpenAgain' : 'siteOpen')}
        </Button>
        {site.enabled && !signedIn && bound === undefined && (
          <Button variant="outline" size="sm" disabled={busy} onClick={handleConfirm}>{t('siteConfirm')}</Button>
        )}
        <Button variant="ghost" size="sm" disabled={busy} onClick={handleRename}>{t('siteRename')}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={handleAccount}>{t('siteAccount')}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={handleRemove}>{t('siteRemove')}</Button>
      </div>
      <details className={css.siteDetails}>
        <summary>{t('siteDetails')}</summary>
        <p className={css.text}>{t('siteTools', { id: site.id })}</p>
      </details>
    </li>
  )
}

/** The dialog's heading and its button, by question. */
const QUESTION_WORDS = {
  remove: { heading: 'siteRemoveTitle', confirm: 'siteRemove' },
  rename: { heading: 'siteRenameTitle', confirm: 'siteRename' },
  account: { heading: 'siteAccountTitle', confirm: 'siteAdd' },
} as const satisfies Record<Question['kind'], { heading: CustomizeLocaleKey; confirm: CustomizeLocaleKey }>

/** Asks before a website is removed, or for a name. */
function SiteQuestion({
  t, question, onClose, onAnswer,
}: {
  readonly t: Translate
  readonly question: Question
  readonly onClose: () => void
  readonly onAnswer: (question: Question, name: string) => void
}) {
  const { kind, site } = question
  const [name, setName] = useState(kind === 'rename' ? site.title : '')
  const handleName = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const ready = kind === 'remove' || name.trim() !== ''
  const answer = useCallback(() => { if (ready) onAnswer(question, name.trim()) }, [name, onAnswer, question, ready])
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Enter') answer() }, [answer])
  const words = QUESTION_WORDS[kind]
  return (
    <Modal
      open
      onClose={onClose}
      {...kind === 'remove' ? { tone: 'warning' as const } : {}}
      title={t(words.heading, { name: site.title })}
      closeLabel={t('close')}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={!ready} onClick={answer}>{t(words.confirm)}</Button>
        </>
      )}
    >
      <div className={css.modalBody}>
        {kind === 'remove'
          ? (
            <>
              <p className={css.text}>{t('siteRemoveWarning', { name: site.title })}</p>
              {site.playbook && <p className={css.warning}>{t('siteRemovePlaybook')}</p>}
              <p className={css.text}>{t('siteRemovePause')}</p>
            </>
          )
          : (
            <>
              {kind === 'account' && <p className={css.text}>{t('siteAccountHint', { name: site.title })}</p>}
              <Input aria-label={t('siteName')} placeholder={t('siteName')} value={name} onChange={handleName} onKeyDown={handleKeyDown} />
            </>
          )}
      </div>
    </Modal>
  )
}

/**
 * The websites of the Connectors page.
 * @param props - the page's shared state and the websites to show.
 * @returns the form to add one, and a card for each.
 */
export function SitesPanel({ t, busy, run, face, rows, note }: SitesPanelProps) {
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [question, setQuestion] = useState<Question>()
  const add = useCallback(() => {
    const address = url.trim(), title = name.trim()
    if (address === '') return
    run(async () => {
      note(t('siteOpening'))
      await face.addSite({ url: address, ...title === '' ? {} : { title } })
      note(t('siteOpened', { name: title === '' ? address : title }))
      setUrl('')
      setName('')
    })
  }, [face, name, note, run, t, url])
  const handleUrl = useCallback((event: ChangeEvent<HTMLInputElement>) => { setUrl(event.target.value) }, [])
  const handleName = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Enter' && !busy) add() }, [add, busy])
  const open = useCallback((site: SiteRow) => {
    run(async () => {
      note(t('siteOpening'))
      await face.openSite(site.id)
      note(t('siteOpened', { name: site.title }))
    })
  }, [face, note, run, t])
  const enable = useCallback((site: SiteRow, enabled: boolean) => { run(() => face.setSite(site.id, { enabled })) }, [face, run])
  const confirm = useCallback((site: SiteRow) => { run(() => face.setSite(site.id, { signedIn: true })) }, [face, run])
  const ownProfile = useCallback((site: SiteRow) => {
    run(async () => {
      await face.setSiteProfile(site.id, { kind: 'dedicated' })
      await face.openSite(site.id)
      note(t('siteOpened', { name: site.title }))
    })
  }, [face, note, run, t])
  const closeQuestion = useCallback(() => { setQuestion(undefined) }, [])
  const answer = useCallback(({ kind, site }: Question, given: string) => {
    setQuestion(undefined)
    if (kind === 'remove') run(() => face.removeSite(site.id))
    else if (kind === 'rename') run(() => face.setSite(site.id, { title: given }))
    else {
      run(async () => {
        note(t('siteOpening'))
        await face.addSite({ url: site.url, title: given, newAccount: true })
        note(t('siteOpened', { name: given }))
      })
    }
  }, [face, note, run, t])
  return (
    <>
      <h3 className={css.subheading}>{t('sitesTitle')}</h3>
      <p className={css.intro}>{t('sitesIntro')}</p>
      <div className={css.form}>
        <Input
          className={css.wide as string} aria-label={t('siteUrl')} placeholder={t('siteUrl')}
          value={url} onChange={handleUrl} onKeyDown={handleKeyDown}
        />
        <Input aria-label={t('siteName')} placeholder={t('siteNameOptional')} value={name} onChange={handleName} onKeyDown={handleKeyDown} />
        <Button variant="primary" size="sm" disabled={busy || url.trim() === ''} onClick={add}>{t('siteAdd')}</Button>
      </div>
      {rows.length > 0 && (
        <ul className={css.cards}>
          {rows.map(site => (
            <SiteCard
              key={site.id} t={t} busy={busy} site={site}
              onOpen={open} onAsk={setQuestion} onEnable={enable} onConfirm={confirm} onOwnProfile={ownProfile}
            />
          ))}
        </ul>
      )}
      {question !== undefined && (
        <SiteQuestion key={`${question.kind}:${question.site.id}`} t={t} question={question} onClose={closeQuestion} onAnswer={answer} />
      )}
    </>
  )
}
