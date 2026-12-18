import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import MemoryStoreService from '@hackdevcode/dsh-memory-store'
import FeedbackMinerService from '@hackdevcode/dsh-feedback-miner'
import SelfImproveService from '@hackdevcode/dsh-self-improve'
import WebsitePlaybooksService, {
  decodeWebsiteStep,
  encodeWebsiteStep,
  normalizeWebsiteDomain,
  WebsitePlaybooksError,
} from '../src/index.ts'

const tempDirs: string[] = []

async function createWebsitePlaybooksHost() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-website-playbooks-'))
  tempDirs.push(dir)
  const ctx = new Context()
  await ctx.plugin(MemoryStoreService, { dbPath: join(dir, 'memory-store.sqlite') })
  await ctx.plugin(FeedbackMinerService, {
    dbPath: join(dir, 'feedback-miner.sqlite'),
    minErrorClusterSize: 2,
  })
  await ctx.plugin(SelfImproveService, { repoRoot: dir })
  await ctx.plugin(WebsitePlaybooksService)
  return ctx
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

describe('WebsitePlaybooksService', () => {
  it('mines recurring website failures into a pending proposal and applies the updated playbook on one-click accept when evals pass', async () => {
    const ctx = await createWebsitePlaybooksHost()
    try {
      // Seed initial v1 playbook for shop.example.
      const initial = await ctx.websitePlaybooks.savePlaybook({
        domain: 'https://Shop.Example/checkout',
        title: 'Checkout flow',
        steps: [
          { action: 'click', selector: '#old-checkout', notes: 'Click primary checkout button' },
        ],
      })
      expect(initial.domain).toBe('shop.example')
      expect(initial.version).toBe(1)

      // Seed recurring browser failures on shop.example (cluster size 2 via E2).
      const fail1 = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'shop.example',
        succeeded: false,
        sessionId: 'sess-shop-1',
        tool: 'browser_click',
        action: 'click',
        selector: '#old-checkout',
        errorCode: 'ELEMENT_NOT_FOUND',
        errorMessage: 'Selector #old-checkout timed out after 5000ms',
        proposedSteps: [
          { action: 'wait', selector: '[data-testid="checkout-cta"]', notes: 'Wait for lazy-loaded checkout button' },
          { action: 'click', selector: '[data-testid="checkout-cta"]', notes: 'Click updated checkout CTA' },
        ],
        rationale: 'Checkout button selector changed to [data-testid="checkout-cta"].',
      })
      expect(fail1.proposal).toBeUndefined()
      expect(fail1.playbook?.failureCount).toBe(1)

      const fail2 = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'shop.example',
        succeeded: false,
        sessionId: 'sess-shop-2',
        tool: 'browser_click',
        action: 'click',
        selector: '#old-checkout',
        errorCode: 'ELEMENT_NOT_FOUND',
        errorMessage: 'Selector #old-checkout timed out after 8000ms',
        proposedSteps: [
          { action: 'wait', selector: '[data-testid="checkout-cta"]', notes: 'Wait for lazy-loaded checkout button' },
          { action: 'click', selector: '[data-testid="checkout-cta"]', notes: 'Click updated checkout CTA' },
        ],
        rationale: 'Checkout button selector changed to [data-testid="checkout-cta"].',
      })
      expect(fail2.playbook?.failureCount).toBe(2)
      expect(fail2.proposal).toBeDefined()
      const minedProposal = fail2.proposal
      if (minedProposal === undefined) throw new Error('expected mined website playbook proposal')
      expect(minedProposal.domain).toBe('shop.example')
      expect(minedProposal.evidence).toHaveLength(2)
      expect(minedProposal.currentSteps).toHaveLength(1)
      expect(minedProposal.proposedSteps).toHaveLength(2)

      const pending = await ctx.websitePlaybooks.listPendingProposals('shop.example')
      expect(pending.map(p => p.id)).toEqual([minedProposal.id])

      // One-click accept with passing eval applies v2 to memoryStore and approves the E2 proposal.
      const accepted = await ctx.websitePlaybooks.acceptProposal(minedProposal.id, async (candidate, previous) => {
        expect(previous?.version).toBe(1)
        expect(candidate.version).toBe(2)
        expect(candidate.steps[1]?.selector).toBe('[data-testid="checkout-cta"]')
        // Live playbook in memoryStore remains at v1 for the whole evaluation window.
        expect((await ctx.websitePlaybooks.getPlaybook('shop.example'))?.version).toBe(1)
        return {
          passed: true,
          baselineScore: 0.5,
          candidateScore: 1.0,
          regressions: [],
          details: 'Checkout flow passed on staging fixture.',
        }
      })

      expect(accepted.status).toBe('applied')
      expect(accepted.applied).toBe(true)
      if (accepted.status !== 'applied') throw new Error('expected applied status')
      expect(accepted.playbook.version).toBe(2)
      expect(accepted.playbook.steps).toHaveLength(2)
      expect(accepted.proposal.status).toBe('approved')

      // Verify updated playbook is persisted in memoryStore and discoverable via memory recall.
      const persisted = await ctx.websitePlaybooks.getPlaybook('shop.example')
      expect(persisted?.version).toBe(2)
      expect(persisted?.steps[0]?.selector).toBe('[data-testid="checkout-cta"]')
      const recalled = await ctx.memoryStore.recall('shop.example checkout')
      expect(recalled.playbooks.some(p => p.name === 'website:shop.example')).toBe(true)

      const e2Card = await ctx.feedbackMiner.getProposal(minedProposal.id)
      expect(e2Card?.status).toBe('approved')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('discards the staged playbook candidate via E3 when one-click accept hits an injected eval regression', async () => {
    const ctx = await createWebsitePlaybooksHost()
    try {
      const v1 = await ctx.websitePlaybooks.savePlaybook({
        domain: 'shop.example',
        title: 'Checkout flow',
        steps: [
          { action: 'click', selector: '#stable-checkout', notes: 'Known working checkout trigger' },
        ],
      })
      expect(v1.version).toBe(1)

      // Seed a thumbs-down site failure proposing a bad selector.
      const mined = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'shop.example',
        succeeded: false,
        sessionId: 'sess-regress-1',
        userComment: 'Try clicking #broken-modal-btn instead',
        proposedSteps: [
          { action: 'click', selector: '#broken-modal-btn', notes: 'Untested experimental button' },
        ],
      })
      expect(mined.proposal).toBeDefined()
      const proposal = mined.proposal
      if (proposal === undefined) throw new Error('expected proposal from thumbs-down outcome')

      // Inject an eval regression during one-click accept -> E3 must discard the staged candidate and keep live v1!
      const result = await ctx.websitePlaybooks.acceptProposal(proposal.id, async (candidate) => {
        // Candidate is isolated staged state; live memoryStore playbook is still v1 during evaluation.
        expect(candidate.version).toBe(2)
        expect(candidate.steps[0]?.selector).toBe('#broken-modal-btn')
        expect((await ctx.websitePlaybooks.getPlaybook('shop.example'))?.version).toBe(1)
        return {
          passed: false,
          baselineScore: 0.9,
          candidateScore: 0.2,
          regressions: ['checkout-submit-failed'],
          details: 'Candidate selector #broken-modal-btn failed checkout replay.',
        }
      })

      expect(result.status).toBe('rolled-back')
      expect(result.applied).toBe(false)
      if (result.status !== 'rolled-back') throw new Error('expected rolled-back status')
      expect(result.reason).toContain('#broken-modal-btn')
      expect(result.proposal.status).toBe('pending')
      expect(result.proposal.lastRollbackReason).toContain('#broken-modal-btn')

      // Live playbook in memoryStore must be restored verbatim to v1.
      const live = await ctx.websitePlaybooks.getPlaybook('shop.example')
      expect(live?.version).toBe(1)
      expect(live?.steps).toEqual([
        { action: 'click', selector: '#stable-checkout', notes: 'Known working checkout trigger' },
      ])

      // E2 proposal remains pending so the user can inspect or reject it.
      const card = await ctx.feedbackMiner.getProposal(proposal.id)
      expect(card?.status).toBe('pending')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects a proposal without modifying the active playbook and validates domains/ids', async () => {
    const ctx = await createWebsitePlaybooksHost()
    try {
      expect(normalizeWebsiteDomain('https://Docs.Example.ORG:443/guide')).toBe('docs.example.org')
      expect(() => normalizeWebsiteDomain('   ')).toThrow(WebsitePlaybooksError)

      await ctx.websitePlaybooks.savePlaybook({
        domain: 'docs.example.org',
        title: 'Docs search',
        steps: [{ action: 'fill', selector: 'input[type="search"]', notes: 'Focus global search box' }],
      })

      const mined = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'docs.example.org',
        succeeded: false,
        sessionId: 'sess-reject-1',
        userComment: 'Search box shortcut changed',
        proposedSteps: [{ action: 'press', notes: 'Press slash key instead of clicking search' }],
      })
      const proposal = mined.proposal
      if (proposal === undefined) throw new Error('expected mined proposal')

      const rejected = await ctx.websitePlaybooks.rejectProposal(proposal.id, 'Keep explicit input selector.')
      expect(rejected.status).toBe('rejected')

      const live = await ctx.websitePlaybooks.getPlaybook('docs.example.org')
      expect(live?.version).toBe(1)
      expect(live?.steps[0]?.selector).toBe('input[type="search"]')

      const listed = await ctx.websitePlaybooks.listPlaybooks('docs.example.org')
      expect(listed).toHaveLength(1)

      await expect(ctx.websitePlaybooks.acceptProposal('nonexistent'))
        .rejects.toMatchObject({ name: 'WebsitePlaybooksError', code: 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps the live playbook untouched during evaluation and when evaluation throws mid-accept', async () => {
    const ctx = await createWebsitePlaybooksHost()
    try {
      await ctx.websitePlaybooks.savePlaybook({
        domain: 'shop.example',
        title: 'Checkout flow',
        steps: [{ action: 'click', selector: '#v1-checkout', notes: 'Known working checkout trigger' }],
      })
      const mined = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'shop.example',
        succeeded: false,
        sessionId: 'sess-eval-throw',
        userComment: 'Try #v2-checkout',
        proposedSteps: [{ action: 'click', selector: '#v2-checkout', notes: 'Candidate selector under evaluation' }],
      })
      const proposal = mined.proposal
      if (proposal === undefined) throw new Error('expected mined proposal')

      let evalEntered!: () => void
      let releaseEval!: () => void
      const entered = new Promise<void>((resolve) => {
        evalEntered = resolve
      })
      const gate = new Promise<void>((resolve) => {
        releaseEval = resolve
      })

      const acceptPromise = ctx.websitePlaybooks.acceptProposal(proposal.id, async (candidate) => {
        expect(candidate.steps[0]?.selector).toBe('#v2-checkout')
        // A crash or stall mid-evaluation can only leave this untouched v1 live state.
        expect((await ctx.websitePlaybooks.getPlaybook('shop.example'))?.version).toBe(1)
        evalEntered()
        await gate
        throw new Error('site evaluation crashed')
      })

      await entered
      // While the evaluation is suspended, no candidate version is visible in live storage.
      const duringEval = await ctx.websitePlaybooks.getPlaybook('shop.example')
      expect(duringEval?.version).toBe(1)
      expect(duringEval?.steps[0]?.selector).toBe('#v1-checkout')

      releaseEval()
      await expect(acceptPromise).rejects.toMatchObject({
        name: 'SelfImproveError',
        code: 'SELF_IMPROVE_EVAL_FAILED',
      })

      const afterThrow = await ctx.websitePlaybooks.getPlaybook('shop.example')
      expect(afterThrow?.version).toBe(1)
      expect(afterThrow?.steps).toEqual([
        { action: 'click', selector: '#v1-checkout', notes: 'Known working checkout trigger' },
      ])
      const card = await ctx.feedbackMiner.getProposal(proposal.id)
      expect(card?.status).toBe('pending')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('normalizes valid domains/URLs strictly, rejects malformed domains, and round-trips steps losslessly', async () => {
    expect(normalizeWebsiteDomain('https://Shop.Example.com:443/path?a=1#top')).toBe('shop.example.com')
    expect(normalizeWebsiteDomain('shop.example.com:8443/checkout')).toBe('shop.example.com')
    expect(normalizeWebsiteDomain('example.com.')).toBe('example.com')

    for (const bad of ['', '   ', 'ftp://example.com', 'https://', '/relative/path', 'bad host.com', 'example.com:notaport', 'example.com:99999', '-leading.example']) {
      expect(() => normalizeWebsiteDomain(bad), `expected "${bad}" to fail domain normalization`).toThrow(WebsitePlaybooksError)
    }

    // Lossless step round-trip with special characters: newlines, brackets, parens, em-dashes, backslashes, and missing selector.
    const trickySteps = [
      {
        action: 'click[primary]',
        selector: 'button:has-text("Save (v2)") [data-role="cta\\main"]',
        notes: 'Line 1 — press button\nLine 2: wait for confirmation\\done',
      },
      {
        action: 'wait',
        notes: 'Wait [500ms] (no selector) — verify toast',
      },
    ] as const
    for (const step of trickySteps) {
      const encoded = encodeWebsiteStep(step)
      expect(encoded).not.toContain('\n')
      expect(decodeWebsiteStep(encoded)).toEqual(step)
    }

    // Also verify PlaybookProposalCard.tsx has zero Host/Node imports.
    const cardSource = await readFile(join(import.meta.dirname, '..', 'src', 'client', 'PlaybookProposalCard.tsx'), 'utf8')
    expect(cardSource).not.toMatch(/['"]node:/u)
    expect(cardSource).not.toContain('@hackdevcode/dsh-memory-store')
    expect(cardSource).not.toContain('@hackdevcode/dsh-feedback-miner')
    expect(cardSource).not.toContain('@hackdevcode/dsh-self-improve')
  })

  it('deduplicates concurrent acceptProposal calls, prevents double-accept, and recovers cleanly if approval throws', async () => {
    const ctx = await createWebsitePlaybooksHost()
    try {
      const v1 = await ctx.websitePlaybooks.savePlaybook({
        domain: 'shop.example',
        title: 'Checkout flow',
        steps: [{ action: 'click', selector: '#v1', notes: 'Initial v1 step' }],
      })
      expect(v1.version).toBe(1)

      const mined = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'shop.example',
        succeeded: false,
        sessionId: 'sess-conc-accept',
        userComment: 'Use #v2 checkout button',
        proposedSteps: [{ action: 'click', selector: '#v2', notes: 'Updated v2 step' }],
      })
      const proposal = mined.proposal
      if (proposal === undefined) throw new Error('expected mined proposal')

      let evalCount = 0
      let releaseEval!: () => void
      const evalGate = new Promise<void>((resolve) => {
        releaseEval = resolve
      })

      // Fire two concurrent acceptProposal clicks for the same proposal id.
      const p1 = ctx.websitePlaybooks.acceptProposal(proposal.id, async () => {
        evalCount += 1
        await evalGate
        return { passed: true, baselineScore: 0.5, candidateScore: 0.9, regressions: [] }
      })
      const p2 = ctx.websitePlaybooks.acceptProposal(proposal.id, async () => {
        evalCount += 1
        return { passed: true, baselineScore: 0.5, candidateScore: 0.9, regressions: [] }
      })

      releaseEval()
      const [r1, r2] = await Promise.all([p1, p2])
      expect(evalCount).toBe(1)
      expect(r1.status).toBe('applied')
      expect(r2.status).toBe('applied')
      if (r1.status === 'applied') expect(r1.playbook.version).toBe(2)

      // A sequential second accept after approval MUST throw WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING.
      await expect(ctx.websitePlaybooks.acceptProposal(proposal.id))
        .rejects.toMatchObject({ name: 'WebsitePlaybooksError', code: 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING' })

      // Verify rollback occurs if feedbackMiner.approveProposal fails after eval passes.
      const mined2 = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'shop.example',
        succeeded: false,
        sessionId: 'sess-approve-fail',
        userComment: 'Try #v3 checkout button',
        proposedSteps: [{ action: 'click', selector: '#v3', notes: 'Broken approve test' }],
      })
      const prop2 = mined2.proposal
      if (prop2 === undefined) throw new Error('expected second mined proposal')

      const approveSpy = vi.spyOn(ctx.feedbackMiner, 'approveProposal').mockRejectedValueOnce(new Error('DB write failure'))
      await expect(ctx.websitePlaybooks.acceptProposal(prop2.id)).rejects.toThrow('DB write failure')
      approveSpy.mockRestore()

      const stillV2 = await ctx.websitePlaybooks.getPlaybook('shop.example')
      expect(stillV2?.version).toBe(2)
      expect(stillV2?.steps[0]?.selector).toBe('#v2')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects malformed double-dot domains, persists special step characters losslessly, and serializes recordSiteOutcome behind in-flight acceptProposal', async () => {
    expect(() => normalizeWebsiteDomain('example.com..')).toThrow(WebsitePlaybooksError)
    expect(normalizeWebsiteDomain('https://Shop.Example.com:443/cart')).toBe('shop.example.com')

    const ctx = await createWebsitePlaybooksHost()
    try {
      const trickySteps = [
        {
          action: 'click[cta]',
          selector: 'button[data-id="pay\\now"] — [aria-label="Cart (2)"]',
          notes: 'Line 1 — check total\nLine 2: escape \\ and [brackets]',
        },
      ] as const
      const saved = await ctx.websitePlaybooks.savePlaybook({
        domain: 'https://Shop.Example.com:443/cart',
        title: 'Cart | checkout\nv1',
        steps: trickySteps,
      })
      expect(saved.domain).toBe('shop.example.com')
      expect(saved.steps).toEqual(trickySteps)

      const reloaded = await ctx.websitePlaybooks.getPlaybook('shop.example.com')
      expect(reloaded?.title).toBe('Cart | checkout\nv1')
      expect(reloaded?.steps).toEqual(trickySteps)

      // Seed a proposal that will regress and roll back during a slow eval.
      const mined = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'shop.example.com',
        succeeded: false,
        sessionId: 'sess-race-1',
        userComment: 'Try temporary broken selector',
        proposedSteps: [{ action: 'click', selector: '#uncommitted-v2', notes: 'Should never be observed by concurrent outcome' }],
      })
      const prop = mined.proposal
      if (prop === undefined) throw new Error('expected mined proposal')

      let evalEntered!: () => void
      let releaseEval!: () => void
      const enteredPromise = new Promise<void>((resolve) => {
        evalEntered = resolve
      })
      const evalGate = new Promise<void>((resolve) => {
        releaseEval = resolve
      })

      const acceptPromise = ctx.websitePlaybooks.acceptProposal(prop.id, async () => {
        evalEntered()
        await evalGate
        return {
          passed: false,
          baselineScore: 0.9,
          candidateScore: 0.1,
          regressions: ['cart-broken'],
          details: 'Regressed on cart replay.',
        }
      })

      await enteredPromise
      // Fire recordSiteOutcome on the SAME domain while acceptProposal is mid-eval.
      // Because both share enqueueDomain, recordSiteOutcome must wait until the staged accept discards and observe v1 (NOT uncommitted v2).
      const concurrentOutcomePromise = ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'shop.example.com',
        succeeded: true,
        sessionId: 'sess-race-2',
      })

      releaseEval()
      const [acceptResult, outcomeResult] = await Promise.all([acceptPromise, concurrentOutcomePromise])
      expect(acceptResult.status).toBe('rolled-back')
      expect(outcomeResult.playbook?.version).toBe(1)
      expect(outcomeResult.playbook?.steps).toEqual(trickySteps)
      expect(outcomeResult.playbook?.successCount).toBe(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('runs full 4-service live lifecycle on https://Shop.Example.com:443/cart: normalize -> mine -> accept v2 -> memory_recall -> injected regression rollback to v2', async () => {
    const ctx = await createWebsitePlaybooksHost()
    try {
      // 1. Seed v1 playbook on uppercase URL with explicit port and path -> normalized to shop.example.com.
      const v1 = await ctx.websitePlaybooks.savePlaybook({
        domain: 'https://Shop.Example.com:443/cart',
        title: 'Cart checkout',
        steps: [{ action: 'click', selector: '#old-cart-btn', notes: 'Click legacy cart CTA' }],
      })
      expect(v1.domain).toBe('shop.example.com')

      const v2Steps = [
        {
          action: 'click[primary]',
          selector: '[data-cta="cart\\submit"]',
          notes: 'Wait — click updated cart button\nConfirm total',
        },
      ] as const

      // 2. Record 2 failures on https://Shop.Example.com:443/cart -> mined into pending proposal with 2 evidence items.
      const f1 = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'https://Shop.Example.com:443/cart',
        succeeded: false,
        sessionId: 'sess-e2e-1',
        tool: 'browser_click',
        errorCode: 'ELEMENT_NOT_FOUND',
        errorMessage: 'Selector #old-cart-btn timed out after 3000ms',
        proposedSteps: v2Steps,
      })
      expect(f1.proposal).toBeUndefined()

      const f2 = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'https://Shop.Example.com:443/cart',
        succeeded: false,
        sessionId: 'sess-e2e-2',
        tool: 'browser_click',
        errorCode: 'ELEMENT_NOT_FOUND',
        errorMessage: 'Selector #old-cart-btn timed out after 4500ms',
        proposedSteps: v2Steps,
      })
      const prop1 = f2.proposal
      expect(prop1).toBeDefined()
      if (prop1 === undefined) throw new Error('expected mined proposal for shop.example.com')
      expect(prop1.domain).toBe('shop.example.com')
      expect(prop1.evidence).toHaveLength(2)

      // 3. Accept once with passing eval -> commits v2 into memoryStore and approves proposal.
      const applied = await ctx.websitePlaybooks.acceptProposal(prop1.id, async () => ({
        passed: true,
        baselineScore: 0.5,
        candidateScore: 1.0,
        regressions: [],
      }))
      expect(applied.status).toBe('applied')
      if (applied.status !== 'applied') throw new Error('expected applied status')
      expect(applied.playbook.version).toBe(2)
      expect(applied.playbook.steps).toEqual(v2Steps)

      const recalled = await ctx.memoryStore.recall('shop.example.com cart')
      expect(recalled.playbooks.some(p => p.name === 'website:shop.example.com')).toBe(true)
      expect((await ctx.feedbackMiner.getProposal(prop1.id))?.status).toBe('approved')

      // 4. Second failure + injected eval regression -> E3 discards the staged candidate and leaves live playbook untouched at v2.
      const badMined = await ctx.websitePlaybooks.recordSiteOutcome({
        domain: 'https://Shop.Example.com:443/cart',
        succeeded: false,
        sessionId: 'sess-e2e-3',
        userComment: 'Try clicking #bad-v3-selector instead',
        proposedSteps: [{ action: 'click', selector: '#bad-v3-selector', notes: 'Broken v3 selector' }],
      })
      const prop2 = badMined.proposal
      expect(prop2).toBeDefined()
      if (prop2 === undefined) throw new Error('expected second proposal')

      const rolledBack = await ctx.websitePlaybooks.acceptProposal(prop2.id, async () => ({
        passed: false,
        baselineScore: 1.0,
        candidateScore: 0.2,
        regressions: ['cart-checkout-failed'],
        details: 'Regression on #bad-v3-selector checkout replay.',
      }))
      expect(rolledBack.status).toBe('rolled-back')
      if (rolledBack.status !== 'rolled-back') throw new Error('expected rolled-back status')
      expect(rolledBack.reason).toContain('#bad-v3-selector')

      const stillV2 = await ctx.websitePlaybooks.getPlaybook('shop.example.com')
      expect(stillV2?.version).toBe(2)
      expect(stillV2?.steps).toEqual(v2Steps)
      expect((await ctx.feedbackMiner.getProposal(prop2.id))?.status).toBe('pending')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
