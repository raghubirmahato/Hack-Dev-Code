/**
 * One-click Client proposal card for accepting or rejecting self-improving
 * website playbook changes, with inline eval-pass and rolled-back (discarded) feedback.
 * @module @hackdevcode/dsh-website-playbooks/client/PlaybookProposalCard
 */

import { useEffect, useRef, useState, type ReactElement } from 'react'
import type {
  AcceptWebsitePlaybookResult,
  WebsitePlaybookProposal,
  WebsitePlaybookStep,
} from '../types.ts'
import { tPlaybookProposal } from './locales.ts'

/** Props for {@link PlaybookProposalCard}. */
export interface PlaybookProposalCardProps {
  /** Pending or decided website playbook proposal to render. */
  readonly proposal: WebsitePlaybookProposal
  /**
   * One-click accept handler invoked immediately when the user clicks `Accept change`.
   * Resolves with the E3 eval-gated outcome (`applied` or `rolled-back`).
   */
  readonly onAccept: (proposalId: string) => Promise<AcceptWebsitePlaybookResult>
  /** Optional reject handler invoked when the user clicks `Reject`. */
  readonly onReject?: (proposalId: string) => Promise<void>
}

interface CardOutcomeState {
  readonly kind: 'applied' | 'rolled-back' | 'rejected' | 'error'
  readonly message: string
}

function initialOutcomeFor(proposal: WebsitePlaybookProposal): CardOutcomeState | null {
  if (proposal.status === 'approved') {
    return { kind: 'applied', message: tPlaybookProposal('appliedInitial', { domain: proposal.domain }) }
  }
  if (proposal.status === 'rejected') {
    return { kind: 'rejected', message: tPlaybookProposal('rejectedInitial', { domain: proposal.domain }) }
  }
  if (proposal.lastRollbackReason !== undefined && proposal.lastRollbackReason.length > 0) {
    return {
      kind: 'rolled-back',
      message: tPlaybookProposal('rolledBackPrefix', { reason: proposal.lastRollbackReason }),
    }
  }
  return null
}

function formatStepSummary(step: WebsitePlaybookStep): string {
  const selectorPart = step.selector !== undefined && step.selector.length > 0
    ? ` (${step.selector})`
    : ''
  return `${step.action}${selectorPart}: ${step.notes}`
}

/**
 * Render one website playbook proposal card with evidence excerpts, current vs
 * proposed steps, and a single-click `Accept change` button (plus `Reject`).
 * @param props - proposal data and accept/reject callbacks.
 * @returns accessible React card element.
 */
export function PlaybookProposalCard({
  proposal,
  onAccept,
  onReject,
}: PlaybookProposalCardProps): ReactElement {
  const [busyAction, setBusyAction] = useState<'accept' | 'reject' | null>(null)
  const [outcome, setOutcome] = useState<CardOutcomeState | null>(() => initialOutcomeFor(proposal))
  const inFlightRef = useRef(false)
  const mountedRef = useRef(true)
  const activeProposalIdRef = useRef(proposal.id)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (activeProposalIdRef.current !== proposal.id) {
      activeProposalIdRef.current = proposal.id
      inFlightRef.current = false
      setBusyAction(null)
      setOutcome(initialOutcomeFor(proposal))
      return
    }
    if (inFlightRef.current) return
    const nextOutcome = initialOutcomeFor(proposal)
    setOutcome((prev) => {
      if (nextOutcome === null) return prev
      if (prev?.kind === 'applied' && nextOutcome.kind === 'applied') return prev
      if (
        prev?.kind === 'rolled-back'
        && nextOutcome.kind === 'rolled-back'
        && proposal.lastRollbackReason !== undefined
        && prev.message.includes(proposal.lastRollbackReason)
      ) {
        return prev
      }
      return nextOutcome
    })
  }, [proposal.id, proposal.status, proposal.lastRollbackReason, proposal.domain])

  const settled = outcome?.kind === 'applied' || outcome?.kind === 'rejected'
    || proposal.status === 'approved' || proposal.status === 'rejected'
  const isBusy = busyAction !== null

  const handleAccept = (): void => {
    if (inFlightRef.current || isBusy || settled) return
    const targetId = proposal.id
    inFlightRef.current = true
    setBusyAction('accept')
    void onAccept(targetId)
      .then((result) => {
        if (!mountedRef.current || activeProposalIdRef.current !== targetId) return
        if (result.status === 'applied') {
          setOutcome({
            kind: 'applied',
            message: tPlaybookProposal('appliedVersion', {
              version: String(result.playbook.version),
              domain: result.playbook.domain,
            }),
          })
        } else {
          setOutcome({
            kind: 'rolled-back',
            message: tPlaybookProposal('rolledBackEval', { reason: result.reason }),
          })
        }
      })
      .catch((error: unknown) => {
        if (!mountedRef.current || activeProposalIdRef.current !== targetId) return
        setOutcome({
          kind: 'error',
          message: error instanceof Error ? error.message : tPlaybookProposal('applyFailed'),
        })
      })
      .finally(() => {
        if (activeProposalIdRef.current === targetId) {
          inFlightRef.current = false
          if (mountedRef.current) setBusyAction(null)
        }
      })
  }

  const handleReject = (): void => {
    if (inFlightRef.current || isBusy || settled || onReject === undefined) return
    const targetId = proposal.id
    inFlightRef.current = true
    setBusyAction('reject')
    void onReject(targetId)
      .then(() => {
        if (!mountedRef.current || activeProposalIdRef.current !== targetId) return
        setOutcome({
          kind: 'rejected',
          message: tPlaybookProposal('rejected', { domain: proposal.domain }),
        })
      })
      .catch((error: unknown) => {
        if (!mountedRef.current || activeProposalIdRef.current !== targetId) return
        setOutcome({
          kind: 'error',
          message: error instanceof Error ? error.message : tPlaybookProposal('rejectFailed'),
        })
      })
      .finally(() => {
        if (activeProposalIdRef.current === targetId) {
          inFlightRef.current = false
          if (mountedRef.current) setBusyAction(null)
        }
      })
  }

  const remainingEvidence = Math.max(0, proposal.evidence.length - 3)
  const evidenceCount = String(proposal.evidence.length)
  const evidenceLabelKey = proposal.evidence.length === 1 ? 'evidenceOne' : 'evidenceOther'

  return (
    <section
      role="region"
      aria-label={tPlaybookProposal('regionLabel', { domain: proposal.domain })}
      aria-busy={isBusy}
      data-proposal-id={proposal.id}
      data-domain={proposal.domain}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '12px 14px',
        borderRadius: '10px',
        border: '1px solid var(--dsh-border-subtle, rgba(128, 128, 128, 0.24))',
        background: 'var(--dsh-surface-card, transparent)',
        color: 'var(--dsh-text-primary, inherit)',
        fontSize: '13px',
        lineHeight: 1.45,
      }}
    >
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <span
            data-testid="playbook-domain"
            style={{
              padding: '2px 8px',
              borderRadius: '999px',
              fontSize: '12px',
              fontWeight: 500,
              background: 'var(--dsh-surface-subtle, rgba(128, 128, 128, 0.14))',
            }}
          >
            {proposal.domain}
          </span>
          <span style={{ fontWeight: 500 }}>{proposal.title}</span>
        </div>
        <span style={{ fontSize: '12px', opacity: 0.75 }}>
          {tPlaybookProposal(evidenceLabelKey, { count: evidenceCount })}
        </span>
      </header>

      <p style={{ margin: 0, opacity: 0.9 }}>{proposal.summary}</p>

      {proposal.currentSteps.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '12px', fontWeight: 500, opacity: 0.75 }}>
            {tPlaybookProposal('currentSteps')}
          </span>
          <ol style={{ margin: 0, paddingLeft: '18px' }}>
            {proposal.currentSteps.map((step, index) => (
              <li key={`current-${index}-${step.action}`}>{formatStepSummary(step)}</li>
            ))}
          </ol>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <span style={{ fontSize: '12px', fontWeight: 500, opacity: 0.75 }}>
          {tPlaybookProposal('proposedSteps')}
        </span>
        <ol style={{ margin: 0, paddingLeft: '18px' }}>
          {proposal.proposedSteps.map((step, index) => (
            <li key={`proposed-${index}-${step.action}`}>{formatStepSummary(step)}</li>
          ))}
        </ol>
      </div>

      {proposal.evidence.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '12px', fontWeight: 500, opacity: 0.75 }}>
            {tPlaybookProposal('evidence')}
          </span>
          <ul style={{ margin: 0, paddingLeft: '18px' }}>
            {proposal.evidence.slice(0, 3).map(item => (
              <li key={item.signalId}>{item.excerpt}</li>
            ))}
          </ul>
          {remainingEvidence > 0 && (
            <span style={{ fontSize: '12px', opacity: 0.75 }}>
              {tPlaybookProposal('moreEvidence', { count: String(remainingEvidence) })}
            </span>
          )}
        </div>
      )}

      {outcome !== null && (
        <div
          role={outcome.kind === 'error' ? 'alert' : 'status'}
          aria-live={outcome.kind === 'error' ? 'assertive' : 'polite'}
          aria-atomic="true"
          data-outcome={outcome.kind}
          style={{
            padding: '8px 10px',
            borderRadius: '6px',
            fontSize: '12px',
            fontWeight: 500,
            background: 'var(--dsh-surface-subtle, rgba(128, 128, 128, 0.12))',
          }}
        >
          {outcome.message}
        </div>
      )}

      <footer style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={handleAccept}
          disabled={isBusy || settled}
          style={{
            padding: '6px 12px',
            borderRadius: '6px',
            border: '1px solid var(--dsh-border-strong, currentColor)',
            fontSize: '13px',
            fontWeight: 500,
            opacity: isBusy || settled ? 0.55 : 1,
            cursor: isBusy || settled ? 'not-allowed' : 'pointer',
          }}
        >
          {busyAction === 'accept' ? tPlaybookProposal('applying') : tPlaybookProposal('accept')}
        </button>
        {onReject !== undefined && (
          <button
            type="button"
            onClick={handleReject}
            disabled={isBusy || settled}
            style={{
              padding: '6px 12px',
              borderRadius: '6px',
              border: '1px solid var(--dsh-border-subtle, rgba(128, 128, 128, 0.35))',
              background: 'transparent',
              fontSize: '13px',
              fontWeight: 500,
              opacity: isBusy || settled ? 0.55 : 1,
              cursor: isBusy || settled ? 'not-allowed' : 'pointer',
            }}
          >
            {busyAction === 'reject' ? tPlaybookProposal('rejecting') : tPlaybookProposal('reject')}
          </button>
        )}
      </footer>
    </section>
  )
}
