/** Settings Learning page presenting open known pitfalls and stored procedural playbooks. */
import { useCallback, useState, type ReactNode } from 'react'
import { Button, StateDot } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@hackdevcode/dsh-client-ui-slots/client'
import type { LearningPlaybookView, LearningProposalView } from '../types.ts'
import type { LearningSectionInjected } from './controller.ts'
import css from './LearningSection.module.css'

/** Renderer-derived props for {@link LearningSection}. */
export type LearningSectionProps = Pick<PropsRuntime<'settings.section'>, 'close'>
  & PropsLocale<'settings.learning'>
  & InjectFace<LearningSectionInjected>

type Translate = LearningSectionProps['t']

function ProposalRow({
  proposal, busy, onResolve, onDismiss, t,
}: {
  readonly proposal: LearningProposalView
  readonly busy: boolean
  readonly onResolve: (id: string) => void
  readonly onDismiss: (id: string) => void
  readonly t: Translate
}): ReactNode {
  const handleResolve = useCallback((): void => { onResolve(proposal.id) }, [onResolve, proposal.id])
  const handleDismiss = useCallback((): void => { onDismiss(proposal.id) }, [onDismiss, proposal.id])
  const occurrenceText = proposal.evidenceCount === 1
    ? t('pitfalls.evidence.one')
    : t('pitfalls.evidence.other', { n: String(proposal.evidenceCount) })
  const subtitle = proposal.domain !== undefined
    ? `${proposal.domain} · ${occurrenceText}`
    : occurrenceText
  return (
    <li className={css.item}>
      <div className={css.itemHeader}>
        <div className={css.itemMeta}>
          <h4 className={css.itemTitle}>{proposal.title}</h4>
          <p className={css.itemSub}>{subtitle}</p>
          <p className={css.itemSub}>{proposal.summary}</p>
          {proposal.proposedAction.trim().length > 0 && (
            <p className={css.itemSub}>{t('pitfalls.action', { action: proposal.proposedAction })}</p>
          )}
        </div>
        <div className={css.actions}>
          <Button variant="primary" size="sm" disabled={busy} onClick={handleResolve}>
            {t('pitfalls.resolve')}
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={handleDismiss}>
            {t('pitfalls.dismiss')}
          </Button>
        </div>
      </div>
      {proposal.evidenceExcerpts.length > 0 && (
        <ul className={css.excerpts}>
          {proposal.evidenceExcerpts.map((excerpt, index) => (
            <li key={`${proposal.id}-ev-${String(index)}`}>{excerpt}</li>
          ))}
        </ul>
      )}
    </li>
  )
}

function PlaybookRow({
  playbook, busy, confirming, onStartConfirm, onCancelConfirm, onConfirmDelete, t,
}: {
  readonly playbook: LearningPlaybookView
  readonly busy: boolean
  readonly confirming: boolean
  readonly onStartConfirm: (name: string) => void
  readonly onCancelConfirm: () => void
  readonly onConfirmDelete: (name: string) => void
  readonly t: Translate
}): ReactNode {
  const handleStart = useCallback((): void => { onStartConfirm(playbook.name) }, [onStartConfirm, playbook.name])
  const handleConfirm = useCallback((): void => { onConfirmDelete(playbook.name) }, [onConfirmDelete, playbook.name])
  const outcomes = t('playbooks.outcomes', {
    ok: String(playbook.successCount),
    fail: String(playbook.failureCount),
  })
  return (
    <li className={css.item}>
      <div className={css.itemHeader}>
        <div className={css.itemMeta}>
          <h4 className={css.itemTitle}>{playbook.name}</h4>
          <p className={css.itemSub}>{`${playbook.domain} · ${outcomes}`}</p>
          <p className={css.itemSub}>{t('playbooks.trigger', { trigger: playbook.trigger })}</p>
        </div>
        <div className={css.actions}>
          {confirming
            ? (
              <>
                <Button variant="primary" size="sm" disabled={busy} onClick={handleConfirm}>
                  {t('playbooks.confirmDelete')}
                </Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={onCancelConfirm}>
                  {t('playbooks.cancelDelete')}
                </Button>
              </>
            )
            : (
              <Button variant="outline" size="sm" disabled={busy} onClick={handleStart}>
                {t('playbooks.delete')}
              </Button>
            )}
        </div>
      </div>
      {playbook.steps.length > 0 && (
        <ol className={css.steps}>
          {playbook.steps.map((step, index) => (
            <li key={`${playbook.id}-step-${String(index)}`}>{step}</li>
          ))}
        </ol>
      )}
    </li>
  )
}

/**
 * Render the Settings Learning page with open known pitfalls (Resolve / Dismiss)
 * and stored procedural playbooks (Delete with inline confirmation).
 * @param props - injected snapshot hook, action callbacks, and locale translator.
 * @returns the Learning settings section element.
 */
export function LearningSection({
  useLearning, refresh, resolveProposal, dismissProposal, deletePlaybook, t,
}: LearningSectionProps) {
  const { phase, proposals, playbooks, feedbackAvailable, memoryAvailable, busyKeys, error } = useLearning(state => state)
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null)
  const cancelConfirm = useCallback((): void => { setConfirmingDelete(null) }, [])
  const confirmDeletePlaybook = useCallback((name: string): void => {
    setConfirmingDelete(null)
    deletePlaybook(name)
  }, [deletePlaybook])

  if (phase === 'loading') {
    return (
      <section className={css.section} aria-label={t('title')}>
        <h2 className={css.title}>{t('title')}</h2>
        <div className={css.loading} role="status" aria-label={t('loading')}>
          <StateDot state="ongoing" size={20} />
        </div>
      </section>
    )
  }

  let pitfallsBody: ReactNode
  if (!feedbackAvailable) {
    pitfallsBody = <p className={css.empty}>{t('pitfalls.unavailable')}</p>
  } else if (proposals.length === 0) {
    pitfallsBody = <p className={css.empty}>{t('pitfalls.empty')}</p>
  } else {
    pitfallsBody = (
      <ul className={css.list}>
        {proposals.map(proposal => (
          <ProposalRow
            key={proposal.id}
            proposal={proposal}
            busy={busyKeys.includes(`proposal:${proposal.id}`)}
            onResolve={resolveProposal}
            onDismiss={dismissProposal}
            t={t}
          />
        ))}
      </ul>
    )
  }

  let playbooksBody: ReactNode
  if (!memoryAvailable) {
    playbooksBody = <p className={css.empty}>{t('playbooks.unavailable')}</p>
  } else if (playbooks.length === 0) {
    playbooksBody = <p className={css.empty}>{t('playbooks.empty')}</p>
  } else {
    playbooksBody = (
      <ul className={css.list}>
        {playbooks.map(playbook => (
          <PlaybookRow
            key={playbook.id}
            playbook={playbook}
            busy={busyKeys.includes(`playbook:${playbook.name}`)}
            confirming={confirmingDelete === playbook.name}
            onStartConfirm={setConfirmingDelete}
            onCancelConfirm={cancelConfirm}
            onConfirmDelete={confirmDeletePlaybook}
            t={t}
          />
        ))}
      </ul>
    )
  }

  return (
    <section className={css.section} aria-label={t('title')}>
      <div className={css.headerRow}>
        <h2 className={css.title}>{t('title')}</h2>
        <Button variant="outline" size="sm" onClick={refresh}>{t('refresh')}</Button>
      </div>
      <p className={css.intro}>{t('intro')}</p>
      {error !== null && (
        <p className={css.error} role="alert">{t('error.action', { message: error })}</p>
      )}

      <section className={css.card} aria-label={t('pitfalls.title')}>
        <header className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t('pitfalls.title')}</h3>
          <span className={css.count}>{proposals.length}</span>
        </header>
        {pitfallsBody}
      </section>

      <section className={css.card} aria-label={t('playbooks.title')}>
        <header className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t('playbooks.title')}</h3>
          <span className={css.count}>{playbooks.length}</span>
        </header>
        {playbooksBody}
      </section>
    </section>
  )
}
