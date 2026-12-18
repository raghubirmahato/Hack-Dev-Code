// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlaybookProposalCard } from '../src/client/index.ts'
import type { AcceptWebsitePlaybookResult, WebsitePlaybookProposal } from '../src/client/index.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeProposal(overrides: Partial<WebsitePlaybookProposal> = {}): WebsitePlaybookProposal {
  return {
    id: 'prop-shop-1',
    domain: 'shop.example',
    title: 'Guard recurring browser_click failure (ELEMENT_NOT_FOUND)',
    summary: 'Clustered 2 recurring "browser_click" errors on shop.example.',
    proposedTitle: 'Checkout flow',
    currentSteps: [
      { action: 'click', selector: '#old-checkout', notes: 'Click primary checkout button' },
    ],
    proposedSteps: [
      { action: 'wait', selector: '[data-testid="checkout-cta"]', notes: 'Wait for lazy-loaded checkout button' },
      { action: 'click', selector: '[data-testid="checkout-cta"]', notes: 'Click updated checkout CTA' },
    ],
    rationale: 'Checkout button selector changed.',
    evidence: [
      {
        signalId: 'sig-1',
        signalKind: 'tool-error',
        sessionId: 'sess-1',
        timestamp: 1_700_000_000_000,
        excerpt: 'browser_click [ELEMENT_NOT_FOUND]: Selector #old-checkout timed out',
      },
      {
        signalId: 'sig-2',
        signalKind: 'tool-error',
        sessionId: 'sess-2',
        timestamp: 1_700_000_010_000,
        excerpt: 'browser_click [ELEMENT_NOT_FOUND]: Selector #old-checkout timed out again',
      },
    ],
    status: 'pending',
    ...overrides,
  }
}

describe('PlaybookProposalCard', () => {
  it('invokes onAccept in a single click and renders applied status', async () => {
    const proposal = makeProposal()
    const onAccept = vi.fn(async (id: string): Promise<AcceptWebsitePlaybookResult> => ({
      status: 'applied',
      applied: true,
      proposal: { ...proposal, id, status: 'approved' },
      playbook: {
        domain: 'shop.example',
        name: 'website:shop.example',
        title: 'Checkout flow',
        steps: proposal.proposedSteps,
        version: 2,
        successCount: 0,
        failureCount: 2,
        confidence: 0.6,
        updatedAt: Date.now(),
      },
      evalOutcome: {
        passed: true,
        baselineScore: 0.5,
        candidateScore: 1,
        regressions: [],
      },
    }))

    render(<PlaybookProposalCard proposal={proposal} onAccept={onAccept} />)

    expect(screen.getByTestId('playbook-domain').textContent).toBe('shop.example')
    expect(screen.getByText(/2 evidence items/u)).toBeTruthy()
    expect(screen.getAllByText(/\[data-testid="checkout-cta"\]/u)).toHaveLength(2)

    const acceptBtn = screen.getByRole('button', { name: 'Accept change' })
    fireEvent.click(acceptBtn)

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Applied v2 for shop.example')
    })
    expect(onAccept).toHaveBeenCalledTimes(1)
    expect(onAccept).toHaveBeenCalledWith('prop-shop-1')
    expect((acceptBtn as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows automatic rollback feedback when evals regress after one-click accept', async () => {
    const proposal = makeProposal({ id: 'prop-shop-2' })
    const onAccept = vi.fn(async (): Promise<AcceptWebsitePlaybookResult> => ({
      status: 'rolled-back',
      applied: false,
      proposal: { ...proposal, lastRollbackReason: 'Candidate score regressed below baseline.' },
      playbook: undefined,
      evalOutcome: {
        passed: false,
        baselineScore: 0.9,
        candidateScore: 0.2,
        regressions: ['checkout-submit-failed'],
      },
      reason: 'Candidate score regressed below baseline.',
    }))
    const onReject = vi.fn(async () => undefined)

    render(<PlaybookProposalCard proposal={proposal} onAccept={onAccept} onReject={onReject} />)

    fireEvent.click(screen.getByRole('button', { name: 'Accept change' }))

    await waitFor(() => {
      const status = screen.getByRole('status')
      expect(status.getAttribute('data-outcome')).toBe('rolled-back')
      expect(status.textContent).toContain('Candidate score regressed below baseline.')
    })

    // User can still reject the rolled-back pending proposal cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Rejected proposal for shop.example')
    })
    expect(onReject).toHaveBeenCalledTimes(1)
    expect(onReject).toHaveBeenCalledWith('prop-shop-2')
  })

  it('disables buttons during pending submission, blocks double-clicks, and exposes alert aria-live on rejection error', async () => {
    const proposal = makeProposal({ id: 'prop-shop-3' })
    let rejectPromise!: (err: Error) => void
    const onAccept = vi.fn(
      () => new Promise<AcceptWebsitePlaybookResult>((_resolve, reject) => {
        rejectPromise = reject
      }),
    )

    render(<PlaybookProposalCard proposal={proposal} onAccept={onAccept} onReject={vi.fn(async () => undefined)} />)

    const acceptBtn = screen.getByRole('button', { name: 'Accept change' }) as HTMLButtonElement
    const rejectBtn = screen.getByRole('button', { name: 'Reject' }) as HTMLButtonElement

    // Synchronous double-click triggers only ONE onAccept call and disables both buttons while pending.
    fireEvent.click(acceptBtn)
    fireEvent.click(acceptBtn)
    expect(onAccept).toHaveBeenCalledTimes(1)
    expect(acceptBtn.disabled).toBe(true)
    expect(rejectBtn.disabled).toBe(true)
    expect(acceptBtn.textContent).toBe('Applying...')
    expect(screen.getByRole('region').getAttribute('aria-busy')).toBe('true')

    rejectPromise(new Error('Network timeout while evaluating playbook'))

    await waitFor(() => {
      const alert = screen.getByRole('alert')
      expect(alert.getAttribute('aria-live')).toBe('assertive')
      expect(alert.getAttribute('data-outcome')).toBe('error')
      expect(alert.textContent).toContain('Network timeout while evaluating playbook')
    })
    // After an error (still pending), user can retry.
    expect(acceptBtn.disabled).toBe(false)
    expect(rejectBtn.disabled).toBe(false)
  })

  it('preserves in-flight lock and specific applied version text across parent prop rerenders and renders special step characters safely', async () => {
    const specialSteps = [
      {
        action: 'click[primary]',
        selector: '[data-cta="cart\\submit"]',
        notes: 'Wait — click updated cart button\nConfirm total',
      },
    ] as const
    const proposal = makeProposal({
      id: 'prop-shop-4',
      domain: 'shop.example.com',
      proposedSteps: specialSteps,
    })

    let resolveAccept!: (res: AcceptWebsitePlaybookResult) => void
    const onAccept = vi.fn(
      () => new Promise<AcceptWebsitePlaybookResult>((resolve) => {
        resolveAccept = resolve
      }),
    )

    const { rerender } = render(<PlaybookProposalCard proposal={proposal} onAccept={onAccept} />)

    expect(screen.getByTestId('playbook-domain').textContent).toBe('shop.example.com')
    expect(screen.getByText(/\[data-cta="cart\\submit"\]/u)).toBeTruthy()

    const acceptBtn = screen.getByRole('button', { name: 'Accept change' }) as HTMLButtonElement
    fireEvent.click(acceptBtn)
    expect(acceptBtn.disabled).toBe(true)

    // Parent re-renders with updated lastRollbackReason while submission is still in flight -> button MUST stay locked!
    rerender(
      <PlaybookProposalCard
        proposal={{ ...proposal, lastRollbackReason: 'Prior attempt rolled back.' }}
        onAccept={onAccept}
      />,
    )
    expect(acceptBtn.disabled).toBe(true)
    fireEvent.click(acceptBtn)
    expect(onAccept).toHaveBeenCalledTimes(1)

    resolveAccept({
      status: 'applied',
      applied: true,
      proposal: { ...proposal, status: 'approved' },
      playbook: {
        domain: 'shop.example.com',
        name: 'website:shop.example.com',
        title: 'Cart checkout',
        steps: specialSteps,
        version: 2,
        successCount: 0,
        failureCount: 2,
        confidence: 0.6,
        updatedAt: Date.now(),
      },
      evalOutcome: {
        passed: true,
        baselineScore: 0.5,
        candidateScore: 1,
        regressions: [],
      },
    })

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Applied v2 for shop.example.com')
    })

    // Parent re-rendering with status: 'approved' preserves the richer Applied v2 message.
    rerender(
      <PlaybookProposalCard
        proposal={{ ...proposal, status: 'approved' }}
        onAccept={onAccept}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('Applied v2 for shop.example.com')
    expect(acceptBtn.disabled).toBe(true)
  })
})
