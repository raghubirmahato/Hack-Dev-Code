/** Settings Learning page presenting live experience metrics, open pitfalls, and versioned self-healing playbooks. */
import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from 'react'
import { Button, Input, StateDot } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@hackdevcode/dsh-client-ui-slots/client'
import type { LearningSectionInjected, LearningSettingsState } from './controller.ts'
import type { LearningListErrorView, LearningVoicePreferenceView } from '../types.ts'
import type { LearningSettingsLocaleKey } from './locales.ts'
import css from './LearningSection.module.css'

/** Renderer-derived props for {@link LearningSection}. */
export type LearningSectionProps = Pick<PropsRuntime<'settings.section'>, 'close'>
  & PropsLocale<'settings.learning'>
  & InjectFace<LearningSectionInjected>

const SOURCE_KEYS: Readonly<Record<string, LearningSettingsLocaleKey>> = {
  save: 'playbooks.source.save',
  accept: 'playbooks.source.accept',
  heal: 'playbooks.source.heal',
  rollback: 'playbooks.source.rollback',
}

const VOICE_PREFERENCE_TITLE_KEYS: Readonly<Record<LearningVoicePreferenceView['key'], LearningSettingsLocaleKey>> = {
  brevity: 'voicePreferences.brevity',
  language: 'voicePreferences.language',
  'confirm-before-action': 'voicePreferences.confirm',
}

function formatPercent(rate: number): string {
  const clamped = Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : 0
  return `${String(Math.round(clamped * 1000) / 10)}%`
}

function formatMs(value: number): string {
  const rounded = Number.isFinite(value) ? Math.round(value * 10) / 10 : 0
  return `${String(rounded)} ms`
}

function formatAnchor(kind: string, value: string, label?: string, description?: string): string {
  const labelPart = label === undefined || label.length === 0 ? '' : `[${label}]`
  const descriptionPart = description === undefined || description.length === 0 ? '' : ` (${description})`
  return `${kind}:${value}${labelPart}${descriptionPart}`
}

/**
 * Render the Settings Learning page with cross-domain experience metrics cards, learned Live voice preferences,
 * open known pitfalls (Resolve / Dismiss), stored playbooks (Inspect history,
 * Rollback, Delete with inline confirmation), and pending website playbook
 * changes (Approve with inline eval rollback feedback).
 * @param props - injected snapshot hook, action callbacks, and locale translator.
 * @returns the Learning settings section element.
 */
/** A row button that hands its row's value to a shared handler, so list rows create no per-row closures. */
function ValueButton<T>({ value, onPress, variant, disabled, children }: {
  readonly value: T
  readonly onPress: (value: T) => void
  readonly variant: 'primary' | 'outline'
  readonly disabled: boolean
  readonly children: ReactNode
}) {
  const handleClick = useCallback(() => { onPress(value) }, [onPress, value])
  return <Button variant={variant} size="sm" disabled={disabled} onClick={handleClick}>{children}</Button>
}

/** Saving everything learned to a file, and bringing such a file in. */
function TransferCard({ t, busy, transfer, saveAll, bringIn }: Pick<LearningSectionProps, 't' | 'saveAll' | 'bringIn'> & {
  readonly busy: boolean
  readonly transfer: LearningSettingsState['transfer']
}) {
  const [path, setPath] = useState('')
  const handlePath = useCallback((event: ChangeEvent<HTMLInputElement>) => { setPath(event.target.value) }, [])
  const handleBringIn = useCallback(() => { bringIn(path.trim()) }, [bringIn, path])
  return (
    <section className={css.card} aria-label={t('transfer.title')}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('transfer.title')}</h3>
      </header>
      <p className={css.itemSub}>{t('transfer.intro')}</p>
      <div className={css.actions}>
        <Button variant="primary" size="sm" disabled={busy} onClick={saveAll}>{t('transfer.save')}</Button>
      </div>
      <div className={css.actions}>
        <Input aria-label={t('transfer.path')} placeholder={t('transfer.path')} value={path} onChange={handlePath} />
        <Button variant="outline" size="sm" disabled={busy || path.trim() === ''} onClick={handleBringIn}>{t('transfer.bringIn')}</Button>
      </div>
      {busy && <p role="status" className={css.itemSub}>{t('transfer.busy')}</p>}
      {!busy && transfer !== null && (
        <p role="status" className={css.itemSub}>
          {'saved' in transfer
            ? t('transfer.saved', { ...transfer.saved })
            : t('transfer.added', { ...transfer.added })}
        </p>
      )}
    </section>
  )
}

export function LearningSection({
  useLearning,
  ensure,
  refresh,
  resolveProposal,
  dismissProposal,
  deletePlaybook,
  deleteVoicePreference,
  inspectPlaybook,
  approvePlaybookProposal,
  rollbackPlaybook,
  forgetFact,
  saveAll,
  bringIn,
  t,
}: LearningSectionProps) {
  const {
    phase,
    proposals,
    playbooks,
    metrics,
    websiteProposals,
    voicePreferences,
    sourceErrors,
    websitePlaybooksAvailable,
    inspections,
    feedbackAvailable,
    memoryAvailable,
    busyKeys,
    error,
    facts,
    transfer,
  } = useLearning(state => state)
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null)
  const deletePreference = useCallback((preference: LearningVoicePreferenceView) => {
    deleteVoicePreference(preference.key, preference.value)
  }, [deleteVoicePreference])
  const confirmDelete = useCallback((name: string) => {
    setConfirmingDelete(null)
    deletePlaybook(name)
  }, [deletePlaybook])
  const cancelDelete = useCallback(() => { setConfirmingDelete(null) }, [])

  useEffect(() => { ensure() }, [ensure])

  if (phase === 'idle' || phase === 'loading') {
    return (
      <section className={css.section} aria-label={t('title')}>
        <h2 className={css.title}>{t('title')}</h2>
        <div className={css.loading} role="status" aria-label={t('loading')}>
          <StateDot state="ongoing" size={20} />
        </div>
      </section>
    )
  }

  if (phase === 'error') {
    return (
      <section className={css.section} aria-label={t('title')}>
        <div className={css.headerRow}>
          <h2 className={css.title}>{t('title')}</h2>
        </div>
        <div className={css.errorRow} role="alert">
          <p className={css.error}>
            {error === null ? t('error.load') : t('error.loadDetail', { message: error })}
          </p>
          <Button variant="outline" size="sm" onClick={refresh}>{t('retry')}</Button>
        </div>
      </section>
    )
  }

  const metricsErrors = sourceErrors.filter(item => item.source === 'metrics')
  const voicePreferenceErrors = sourceErrors.filter(item => item.source === 'voicePreferences')
  const feedbackErrors = sourceErrors.filter(item => item.source === 'feedback')
  const websiteProposalErrors = sourceErrors.filter(item => item.source === 'websiteProposals')
  const playbookErrors = sourceErrors.filter(item => item.source === 'memory' || item.source === 'websitePlaybooks')
  const renderSourceErrors = (errors: readonly LearningListErrorView[]) => errors.map((item, index) => (
    <p key={`${item.source}:${String(index)}`} className={css.errorText}>
      {t('error.source', { message: item.message })}
    </p>
  ))

  return (
    <section className={css.section} aria-label={t('title')}>
      <div className={css.headerRow}>
        <h2 className={css.title}>{t('title')}</h2>
        <Button variant="outline" size="sm" onClick={refresh}>{t('refresh')}</Button>
      </div>
      <p className={css.intro}>{t('intro')}</p>
      {error !== null && (
        <div className={css.errorRow} role="alert">
          <p className={css.error}>{t('error.action', { message: error })}</p>
          <Button variant="outline" size="sm" onClick={refresh}>{t('reload')}</Button>
        </div>
      )}

      <section className={css.card} aria-label={t('facts.title')}>
        <header className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t('facts.title')}</h3>
          <span className={css.count}>{facts.length}</span>
        </header>
        {!memoryAvailable && <p className={css.empty}>{t('playbooks.unavailable')}</p>}
        {memoryAvailable && facts.length === 0 && <p className={css.empty}>{t('facts.empty')}</p>}
        {facts.length > 0 && (
          <ul className={css.list}>
            {facts.map(fact => (
              <li key={fact.id} className={css.item}>
                <div className={css.itemHeader}>
                  <p className={css.itemSub}>{fact.text}</p>
                  <div className={css.actions}>
                    <ValueButton variant="outline" disabled={busyKeys.includes(`fact:${fact.id}`)} value={fact.id} onPress={forgetFact}>
                      {t('facts.forget')}
                    </ValueButton>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {memoryAvailable && (
        <TransferCard t={t} busy={busyKeys.includes('transfer')} transfer={transfer} saveAll={saveAll} bringIn={bringIn} />
      )}

      <section className={css.card} aria-label={t('metrics.title')}>
        <header className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t('metrics.title')}</h3>
          <span className={css.count}>{metrics.length}</span>
        </header>
        {!websitePlaybooksAvailable && <p className={css.empty}>{t('metrics.unavailable')}</p>}
        {websitePlaybooksAvailable && renderSourceErrors(metricsErrors)}
        {websitePlaybooksAvailable && metrics.length === 0 && metricsErrors.length === 0 && (
          <p className={css.empty}>{t('metrics.empty')}</p>
        )}
        {websitePlaybooksAvailable && metrics.length > 0 && (
          <ul className={css.metricGrid}>
            {metrics.map((metric) => {
              const keyParts: string[] = []
              if (metric.domain !== undefined) keyParts.push(t('metrics.domain', { value: metric.domain }))
              if (metric.site !== undefined) keyParts.push(t('metrics.site', { value: metric.site }))
              if (metric.app !== undefined) keyParts.push(t('metrics.app', { value: metric.app }))
              if (metric.tool !== undefined) keyParts.push(t('metrics.tool', { value: metric.tool }))
              if (metric.taskFamily !== undefined) keyParts.push(t('metrics.taskFamily', { value: metric.taskFamily }))
              const lastErrorKey = metric.lastErrorCode === undefined ? 'metrics.lastError' : 'metrics.lastErrorCode'
              return (
                <li key={metric.id} className={css.metricCard}>
                  <div className={css.metricHeader}>
                    <h4 className={css.itemTitle}>{keyParts.join(' · ')}</h4>
                    <span className={css.metricRate}>{formatPercent(metric.successRate)}</span>
                  </div>
                  <p className={css.itemSub}>
                    {t('metrics.outcomes', {
                      attempts: String(metric.attempts),
                      successes: String(metric.successes),
                      failures: String(metric.failures),
                      rate: formatPercent(metric.successRate),
                    })}
                  </p>
                  <p className={css.itemSub}>
                    {t('metrics.latency', {
                      p50: formatMs(metric.latency.p50Ms),
                      p95: formatMs(metric.latency.p95Ms),
                      count: String(metric.latency.count),
                    })}
                  </p>
                  <p className={css.itemSub}>
                    {t('metrics.handoffs', {
                      retries: String(metric.retries),
                      takeovers: String(metric.takeovers),
                      aborts: String(metric.aborts),
                      corrections: String(metric.corrections),
                    })}
                  </p>
                  {metric.tokenCost > 0 && (
                    <p className={css.itemSub}>{t('metrics.tokenCost', { value: String(metric.tokenCost) })}</p>
                  )}
                  {metric.lastError !== undefined && (
                    <p className={css.errorText}>
                      {t(lastErrorKey, {
                        ...metric.lastErrorCode === undefined ? {} : { code: metric.lastErrorCode },
                        message: metric.lastError,
                      })}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className={css.card} aria-label={t('voicePreferences.title')}>
        <header className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t('voicePreferences.title')}</h3>
          <span className={css.count}>{voicePreferences.length}</span>
        </header>
        {!websitePlaybooksAvailable && <p className={css.empty}>{t('voicePreferences.unavailable')}</p>}
        {websitePlaybooksAvailable && renderSourceErrors(voicePreferenceErrors)}
        {websitePlaybooksAvailable && voicePreferences.length === 0 && voicePreferenceErrors.length === 0 && (
          <p className={css.empty}>{t('voicePreferences.empty')}</p>
        )}
        {websitePlaybooksAvailable && voicePreferences.length > 0 && (
          <ul className={css.list}>
            {voicePreferences.map((preference) => {
              const busy = busyKeys.includes(`voice:${preference.key}:${preference.value}`)
              return (
                <li key={`${preference.key}:${preference.value}`} className={css.item}>
                  <div className={css.itemHeader}>
                    <div className={css.itemMeta}>
                      <h4 className={css.itemTitle}>
                        {t(VOICE_PREFERENCE_TITLE_KEYS[preference.key], { value: preference.value })}
                      </h4>
                      <p className={css.itemSub}>
                        {t('voicePreferences.evidence', {
                          evidence: String(preference.evidenceCount),
                          confidence: formatPercent(preference.confidence),
                        })}
                      </p>
                      {preference.sample.length > 0 && (
                        <p className={css.itemSub}>{t('voicePreferences.sample', { sample: preference.sample })}</p>
                      )}
                    </div>
                    <div className={css.actions}>
                      <ValueButton
                        variant="outline"
                        disabled={busy}
                        value={preference}
                        onPress={deletePreference}
                      >
                        {busy ? t('voicePreferences.deleting') : t('voicePreferences.delete')}
                      </ValueButton>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className={css.card} aria-label={t('pitfalls.title')}>
        <header className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t('pitfalls.title')}</h3>
          <span className={css.count}>{proposals.length}</span>
        </header>
        {!feedbackAvailable && <p className={css.empty}>{t('pitfalls.unavailable')}</p>}
        {feedbackAvailable && renderSourceErrors(feedbackErrors)}
        {feedbackAvailable && proposals.length === 0 && feedbackErrors.length === 0 && (
          <p className={css.empty}>{t('pitfalls.empty')}</p>
        )}
        {feedbackAvailable && proposals.length > 0 && (
          <ul className={css.list}>
            {proposals.map((proposal) => {
              const busy = busyKeys.includes(`proposal:${proposal.id}`)
              const occurrenceText = proposal.evidenceCount === 1
                ? t('pitfalls.evidence.one')
                : t('pitfalls.evidence.other', { n: String(proposal.evidenceCount) })
              const subtitle = proposal.domain !== undefined
                ? `${proposal.domain} · ${occurrenceText}`
                : occurrenceText
              return (
                <li key={proposal.id} className={css.item}>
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
                      <ValueButton
                        variant="primary"
                        disabled={busy}
                        value={proposal.id}
                        onPress={resolveProposal}
                      >
                        {t('pitfalls.resolve')}
                      </ValueButton>
                      <ValueButton
                        variant="outline"
                        disabled={busy}
                        value={proposal.id}
                        onPress={dismissProposal}
                      >
                        {t('pitfalls.dismiss')}
                      </ValueButton>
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
            })}
          </ul>
        )}
      </section>

      <section className={css.card} aria-label={t('playbookProposals.title')}>
        <header className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t('playbookProposals.title')}</h3>
          <span className={css.count}>{websiteProposals.length}</span>
        </header>
        {!websitePlaybooksAvailable && <p className={css.empty}>{t('playbookProposals.unavailable')}</p>}
        {websitePlaybooksAvailable && renderSourceErrors(websiteProposalErrors)}
        {websitePlaybooksAvailable && websiteProposals.length === 0 && websiteProposalErrors.length === 0 && (
          <p className={css.empty}>{t('playbookProposals.empty')}</p>
        )}
        {websitePlaybooksAvailable && websiteProposals.length > 0 && (
          <ul className={css.list}>
            {websiteProposals.map((proposal) => {
              const busy = busyKeys.includes(`apply:${proposal.id}`)
              const evidenceText = proposal.evidenceCount === 1
                ? t('playbookProposals.evidence.one')
                : t('playbookProposals.evidence.other', { n: String(proposal.evidenceCount) })
              return (
                <li key={proposal.id} className={css.item}>
                  <div className={css.itemHeader}>
                    <div className={css.itemMeta}>
                      <h4 className={css.itemTitle}>{proposal.title}</h4>
                      <p className={css.itemSub}>{`${proposal.domain} · ${evidenceText}`}</p>
                      <p className={css.itemSub}>{proposal.summary}</p>
                      <p className={css.itemSub}>{t('playbookProposals.rationale', { rationale: proposal.rationale })}</p>
                    </div>
                    <div className={css.actions}>
                      <ValueButton
                        variant="primary"
                        disabled={busy}
                        value={proposal.id}
                        onPress={approvePlaybookProposal}
                      >
                        {busy ? t('playbookProposals.approving') : t('playbookProposals.approve')}
                      </ValueButton>
                    </div>
                  </div>
                  {proposal.lastRollbackReason !== undefined && (
                    <p className={css.errorText}>
                      {t('playbookProposals.rolledBack', { reason: proposal.lastRollbackReason })}
                    </p>
                  )}
                  <h5 className={css.subTitle}>{t('playbookProposals.steps')}</h5>
                  <ol className={css.steps}>
                    {proposal.proposedSteps.map((step, index) => (
                      <li key={`${proposal.id}-proposed-${String(index)}`}>
                        <span className={css.stepLine}>
                          {`${step.action}${step.selector === undefined ? '' : ` (${step.selector})`}: ${step.notes}`}
                        </span>
                        {step.fallbacks.length > 0 && (
                          <p className={css.stepFallbacks}>
                            {t('playbooks.fallbacks', {
                              anchors: step.fallbacks
                                .map(anchor => formatAnchor(anchor.kind, anchor.value, anchor.label, anchor.description))
                                .join(', '),
                            })}
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className={css.card} aria-label={t('playbooks.title')}>
        <header className={css.cardHeader}>
          <h3 className={css.cardTitle}>{t('playbooks.title')}</h3>
          <span className={css.count}>{playbooks.length}</span>
        </header>
        {!memoryAvailable && !websitePlaybooksAvailable && <p className={css.empty}>{t('playbooks.unavailable')}</p>}
        {(memoryAvailable || websitePlaybooksAvailable) && renderSourceErrors(playbookErrors)}
        {(memoryAvailable || websitePlaybooksAvailable) && playbooks.length === 0 && playbookErrors.length === 0 && (
          <p className={css.empty}>{t('playbooks.empty')}</p>
        )}
        {(memoryAvailable || websitePlaybooksAvailable) && playbooks.length > 0 && (
          <ul className={css.list}>
            {playbooks.map((playbook) => {
              const busyDelete = busyKeys.includes(`playbook:${playbook.name}`)
              const busyInspect = busyKeys.includes(`inspect:${playbook.domain}`)
              const busyRollback = busyKeys.includes(`rollback:${playbook.domain}`)
              const confirming = confirmingDelete === playbook.name
              const version = playbook.version ?? 1
              const confidence = playbook.confidence ?? 0
              const inspection = inspections[playbook.domain]
              const stepDetails = playbook.stepDetails ?? []
              const hasStructuredSteps = stepDetails.length > 0
              const outcomes = t('playbooks.outcomes', {
                ok: String(playbook.successCount),
                fail: String(playbook.failureCount),
              })
              return (
                <li key={playbook.id} className={css.item}>
                  <div className={css.itemHeader}>
                    <div className={css.itemMeta}>
                      <h4 className={css.itemTitle}>{playbook.name}</h4>
                      <p className={css.itemSub}>
                        {t(playbook.source === 'website' ? 'playbooks.source.website' : 'playbooks.source.memory')}
                      </p>
                      <p className={css.itemSub}>
                        {t('playbooks.insights', {
                          domain: playbook.domain,
                          version: String(version),
                          confidence: formatPercent(confidence),
                        })}
                      </p>
                      <p className={css.itemSub}>{outcomes}</p>
                      <p className={css.itemSub}>{t('playbooks.trigger', { trigger: playbook.trigger })}</p>
                      {playbook.latency !== undefined && playbook.latency.count > 0 && (
                        <p className={css.itemSub}>
                          {t('playbooks.latency', {
                            p50: formatMs(playbook.latency.p50Ms),
                            p95: formatMs(playbook.latency.p95Ms),
                            count: String(playbook.latency.count),
                          })}
                        </p>
                      )}
                    </div>
                    <div className={css.actions}>
                      {confirming && (
                        <>
                          <ValueButton
                            variant="primary"
                            disabled={busyDelete}
                            value={playbook.name}
                            onPress={confirmDelete}
                          >
                            {t('playbooks.confirmDelete')}
                          </ValueButton>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busyDelete}
                            onClick={cancelDelete}
                          >
                            {t('playbooks.cancelDelete')}
                          </Button>
                        </>
                      )}
                      {!confirming && (
                        <>
                          {playbook.source === 'website' && (
                            <>
                              <ValueButton
                                variant="outline"
                                disabled={busyInspect}
                                value={playbook.domain}
                                onPress={inspectPlaybook}
                              >
                                {busyInspect ? t('playbooks.inspecting') : t('playbooks.inspect')}
                              </ValueButton>
                              <ValueButton
                                variant="outline"
                                disabled={busyRollback || version <= 1}
                                value={playbook.domain}
                                onPress={rollbackPlaybook}
                              >
                                {busyRollback ? t('playbooks.rollingBack') : t('playbooks.rollback')}
                              </ValueButton>
                            </>
                          )}
                          <ValueButton
                            variant="outline"
                            disabled={busyDelete}
                            value={playbook.name}
                            onPress={setConfirmingDelete}
                          >
                            {t('playbooks.delete')}
                          </ValueButton>
                        </>
                      )}
                    </div>
                  </div>
                  {hasStructuredSteps && (
                    <ol className={css.steps}>
                      {stepDetails.map((step, index) => (
                        <li key={`${playbook.id}-step-${String(index)}`}>
                          <span className={css.stepLine}>
                            {`${step.action}${step.selector === undefined ? '' : ` (${step.selector})`}: ${step.notes}`}
                          </span>
                          {step.fallbacks.length > 0 && (
                            <p className={css.stepFallbacks}>
                              {t('playbooks.fallbacks', {
                                anchors: step.fallbacks
                                  .map(anchor => formatAnchor(anchor.kind, anchor.value, anchor.label, anchor.description))
                                  .join(', '),
                              })}
                            </p>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                  {!hasStructuredSteps && playbook.steps.length > 0 && (
                    <ol className={css.steps}>
                      {playbook.steps.map((step, index) => (
                        <li key={`${playbook.id}-step-${String(index)}`}>{step}</li>
                      ))}
                    </ol>
                  )}
                  {playbook.source === 'website' && inspection !== undefined && (
                    <div className={css.inspection}>
                      <h5 className={css.subTitle}>{t('playbooks.history.title')}</h5>
                      {inspection.versions.length === 0 && (
                        <p className={css.empty}>{t('playbooks.history.empty')}</p>
                      )}
                      {inspection.versions.length > 0 && (
                        <ol className={css.historyList}>
                          {inspection.versions.map((entry) => {
                            const sourceKey = SOURCE_KEYS[entry.source] ?? 'playbooks.source.save'
                            return (
                              <li key={entry.version} className={css.historyItem}>
                                <p className={css.itemSub}>
                                  {t('playbooks.history.entry', {
                                    version: String(entry.version),
                                    source: t(sourceKey),
                                    confidence: formatPercent(entry.confidence),
                                    success: String(entry.successCount),
                                    fail: String(entry.failureCount),
                                  })}
                                </p>
                                {entry.restoredFromVersion !== undefined && (
                                  <p className={css.itemSub}>
                                    {t('playbooks.history.restored', { version: String(entry.restoredFromVersion) })}
                                  </p>
                                )}
                                {entry.note !== undefined && entry.note.length > 0 && (
                                  <p className={css.itemSub}>{t('playbooks.history.note', { note: entry.note })}</p>
                                )}
                              </li>
                            )
                          })}
                        </ol>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </section>
  )
}
