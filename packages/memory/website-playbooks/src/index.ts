/**
 * Self-improving website playbooks service built on `@hackdevcode/dsh-memory-store`,
 * `@hackdevcode/dsh-feedback-miner`, and `@hackdevcode/dsh-self-improve` with
 * one-click proposal acceptance and automatic eval-gated rollback.
 * @module @hackdevcode/dsh-website-playbooks
 */

import { Context, Service } from '@hackdevcode/cordis'
import s from '@hackdevcode/schemastery'
import type {} from '@hackdevcode/dsh-memory-store'
import type { ProposalCard } from '@hackdevcode/dsh-feedback-miner'
import type {} from '@hackdevcode/dsh-feedback-miner'
import type { EvalContext, EvalOutcome } from '@hackdevcode/dsh-self-improve'
import type {} from '@hackdevcode/dsh-self-improve'
import {
  decodeWebsitePlaybook,
  encodeWebsiteStep,
  encodeWebsiteTrigger,
  normalizeWebsiteDomain,
  websitePlaybookName,
} from './codec.ts'
import { WebsitePlaybooksError } from './errors.ts'
import type { WebsitePlaybooksErrorCode } from './errors.ts'
import type {
  AcceptWebsitePlaybookResult,
  Config,
  RecordSiteOutcomeInput,
  RecordSiteOutcomeResult,
  SaveWebsitePlaybookInput,
  WebsitePlaybook,
  WebsitePlaybookEvidenceView,
  WebsitePlaybookProposal,
  WebsitePlaybookStep,
} from './types.ts'

export {
  decodeWebsitePlaybook,
  decodeWebsiteStep,
  encodeWebsiteStep,
  encodeWebsiteTrigger,
  normalizeWebsiteDomain,
  WEBSITE_PLAYBOOK_PREFIX,
  websitePlaybookName,
} from './codec.ts'
export { WebsitePlaybooksError } from './errors.ts'
export type { WebsitePlaybooksErrorCode }
export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    websitePlaybooks: WebsitePlaybooksService
  }
}

/** Injectable evaluation callback verifying a candidate website playbook before committing it. */
export type WebsitePlaybookEvalRunner = (
  candidate: WebsitePlaybook,
  previous: WebsitePlaybook | undefined,
  context: EvalContext,
) => Promise<EvalOutcome>

interface CandidatePlaybookPatch {
  readonly domain: string
  readonly proposedTitle: string
  readonly proposedSteps: readonly WebsitePlaybookStep[]
  readonly rationale: string
}

function defaultEvalRunner(
  candidate: WebsitePlaybook,
  _previous: WebsitePlaybook | undefined,
): Promise<EvalOutcome> {
  const valid = candidate.steps.length > 0
    && candidate.steps.every(step => step.action.trim().length > 0 && step.notes.trim().length > 0)
  return Promise.resolve({
    passed: valid,
    baselineScore: 1,
    candidateScore: valid ? 1 : 0,
    regressions: valid ? [] : ['invalid-playbook-steps'],
    details: valid ? 'Website playbook structural checks passed.' : 'Playbook must have valid non-empty steps.',
  })
}

function deriveProposedSteps(
  current: WebsitePlaybook | undefined,
  input: RecordSiteOutcomeInput,
): WebsitePlaybookStep[] {
  if (input.proposedSteps !== undefined && input.proposedSteps.length > 0) {
    return input.proposedSteps.map(step => ({
      action: step.action.trim(),
      ...step.selector !== undefined && step.selector.trim().length > 0 ? { selector: step.selector.trim() } : {},
      notes: step.notes.trim(),
    }))
  }
  const baseSteps = current === undefined ? [] : [...current.steps]
  const action = input.action?.trim() || 'recover'
  const selector = input.selector?.trim()
  const detail = input.rationale?.trim()
    || input.userComment?.trim()
    || input.errorMessage?.trim()
    || `Adjust interaction on ${normalizeWebsiteDomain(input.domain)}`
  const nextStep: WebsitePlaybookStep = {
    action,
    ...selector !== undefined && selector.length > 0 ? { selector } : {},
    notes: detail,
  }
  const duplicate = baseSteps.some(
    step => step.action === nextStep.action && step.selector === nextStep.selector && step.notes === nextStep.notes,
  )
  return duplicate ? baseSteps : [...baseSteps, nextStep]
}

function deriveFallbackPatch(card: ProposalCard, current: WebsitePlaybook | undefined): CandidatePlaybookPatch {
  const domain = card.domain !== undefined && card.domain.trim().length > 0
    ? normalizeWebsiteDomain(card.domain)
    : ''
  const actionDetail = card.proposedChange.action.trim() || card.summary
  const fallbackStep: WebsitePlaybookStep = {
    action: 'guard',
    notes: actionDetail,
  }
  const steps = current !== undefined && current.steps.length > 0
    ? [...current.steps, fallbackStep]
    : [fallbackStep]
  return {
    domain,
    proposedTitle: current?.title ?? `${domain || 'Website'} workflow`,
    proposedSteps: steps,
    rationale: actionDetail,
  }
}

function mapEvidence(card: ProposalCard): WebsitePlaybookEvidenceView[] {
  return card.evidence.map(item => ({
    signalId: item.signalId,
    signalKind: item.signalKind,
    sessionId: item.sessionId,
    timestamp: item.timestamp,
    excerpt: item.excerpt,
  }))
}

/**
 * Cordis Host service managing self-improving per-domain website playbooks on top of
 * `ctx.memoryStore`, `ctx.feedbackMiner`, and `ctx.selfImprove`.
 */
export class WebsitePlaybooksService extends Service {
  /** Required backing services for persistence, failure mining, and eval-gated rollback. */
  static inject = ['memoryStore', 'feedbackMiner', 'selfImprove']

  /** Plugin configuration schema validated by the Cordis loader. */
  static Config: s<Config> = s.object({
    defaultToolName: s.string().default('browser_action').description('Default tool name used when recording website failures without an explicit tool.'),
  })

  private readonly defaultToolName: string
  private readonly patches = new Map<string, CandidatePlaybookPatch>()
  private readonly rollbackReasons = new Map<string, string>()
  private readonly inFlightAccepts = new Map<string, Promise<AcceptWebsitePlaybookResult>>()
  private readonly domainQueues = new Map<string, Promise<void>>()

  /**
   * Create the website playbooks service.
   * @param ctx - Host Cordis context providing `memoryStore`, `feedbackMiner`, and `selfImprove`.
   * @param config - optional service settings.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'websitePlaybooks')
    this.defaultToolName = config.defaultToolName !== undefined && config.defaultToolName.trim().length > 0
      ? config.defaultToolName.trim()
      : 'browser_action'
  }

  protected [Service.init](): void {
    this.ctx.effect(() => () => {
      this.patches.clear()
      this.rollbackReasons.clear()
      this.inFlightAccepts.clear()
      this.domainQueues.clear()
    }, 'website-playbooks: clear in-memory caches')
  }

  private enqueueDomain<T>(domain: string, task: () => Promise<T>): Promise<T> {
    const previous = this.domainQueues.get(domain) ?? Promise.resolve()
    const run = previous.then(task)
    const tail = run.then(
      () => undefined,
      () => undefined,
    )
    this.domainQueues.set(domain, tail)
    void tail.finally(() => {
      if (this.domainQueues.get(domain) === tail) {
        this.domainQueues.delete(domain)
      }
    })
    return run
  }

  private async savePlaybookUnlocked(domain: string, input: SaveWebsitePlaybookInput): Promise<WebsitePlaybook> {
    if (input.steps.length === 0) {
      throw new WebsitePlaybooksError('Website playbook must contain at least one step', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
    }
    const existing = await this.getPlaybook(domain)
    const version = input.version ?? (existing === undefined ? 1 : existing.version + 1)
    const trigger = encodeWebsiteTrigger(input.title, version)
    const encodedSteps = input.steps.map(encodeWebsiteStep)

    const saved = await this.ctx.memoryStore.upsertPlaybook({
      name: websitePlaybookName(domain),
      domain,
      trigger,
      steps: encodedSteps,
    })
    const decoded = decodeWebsitePlaybook(saved)
    if (decoded === undefined) {
      throw new WebsitePlaybooksError(`Failed to decode saved playbook for "${domain}"`, 'WEBSITE_PLAYBOOK_INVALID_DOMAIN')
    }
    return decoded
  }

  /**
   * Create or update a per-domain website playbook in `ctx.memoryStore`.
   * @param input - domain, title, ordered steps, and optional explicit version.
   * @returns the persisted website playbook.
   */
  async savePlaybook(input: SaveWebsitePlaybookInput): Promise<WebsitePlaybook> {
    const domain = normalizeWebsiteDomain(input.domain)
    return this.enqueueDomain(domain, () => this.savePlaybookUnlocked(domain, input))
  }

  /**
   * Look up the active website playbook for a domain.
   * @param domain - website hostname or URL.
   * @returns the active website playbook, or `undefined` if none exists.
   */
  async getPlaybook(domain: string): Promise<WebsitePlaybook | undefined> {
    const normalized = normalizeWebsiteDomain(domain)
    const stored = await this.ctx.memoryStore.getPlaybook(websitePlaybookName(normalized))
    return stored === undefined ? undefined : decodeWebsitePlaybook(stored)
  }

  /**
   * List persisted website playbooks, optionally restricted to one domain.
   * @param domain - optional domain filter.
   * @returns active website playbooks ordered by effectiveness in `memoryStore`.
   */
  async listPlaybooks(domain?: string): Promise<WebsitePlaybook[]> {
    const normalized = domain !== undefined && domain.trim().length > 0 ? normalizeWebsiteDomain(domain) : undefined
    const rows = await this.ctx.memoryStore.listPlaybooks({
      ...normalized === undefined ? {} : { domain: normalized },
      limit: 100,
    })
    const result: WebsitePlaybook[] = []
    for (const row of rows) {
      const decoded = decodeWebsitePlaybook(row)
      if (decoded !== undefined) result.push(decoded)
    }
    return result
  }

  private async toWebsiteProposal(card: ProposalCard): Promise<WebsitePlaybookProposal> {
    const rawDomain = card.domain
    if (rawDomain === undefined || rawDomain.trim().length === 0) {
      throw new WebsitePlaybooksError(
        `Proposal "${card.id}" has no website domain attached`,
        'WEBSITE_PLAYBOOK_MISSING_DOMAIN',
      )
    }
    const domain = normalizeWebsiteDomain(rawDomain)
    const current = await this.getPlaybook(domain)
    const patch = this.patches.get(card.id) ?? deriveFallbackPatch(card, current)
    const lastRollbackReason = this.rollbackReasons.get(card.id)
    return {
      id: card.id,
      domain,
      title: card.title,
      summary: card.summary,
      proposedTitle: patch.proposedTitle,
      proposedSteps: patch.proposedSteps,
      currentSteps: current?.steps ?? [],
      rationale: patch.rationale,
      evidence: mapEvidence(card),
      status: card.status,
      ...lastRollbackReason === undefined ? {} : { lastRollbackReason },
    }
  }

  /**
   * Record a website interaction outcome: updates `successCount`/`failureCount` in
   * `ctx.memoryStore` and feeds failures into `ctx.feedbackMiner` to produce a pending
   * website playbook update proposal with evidence.
   * @param input - domain, outcome flag, sessionId, and failure/patch details.
   * @returns updated playbook (if present) and any mined signal/proposal.
   */
  async recordSiteOutcome(input: RecordSiteOutcomeInput): Promise<RecordSiteOutcomeResult> {
    const domain = normalizeWebsiteDomain(input.domain)
    const sessionId = input.sessionId.trim()
    if (sessionId.length === 0) {
      throw new WebsitePlaybooksError('recordSiteOutcome requires a non-empty sessionId', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
    }

    return this.enqueueDomain(domain, async () => {
      const existing = await this.getPlaybook(domain)
      let playbook = existing
      if (existing !== undefined) {
        const updated = await this.ctx.memoryStore.recordPlaybookOutcome(existing.name, input.succeeded)
        playbook = decodeWebsitePlaybook(updated)
      }

      if (input.succeeded) {
        return {
          domain,
          ...playbook === undefined ? {} : { playbook },
        }
      }

      const proposedSteps = deriveProposedSteps(playbook, input)
      for (const step of proposedSteps) encodeWebsiteStep(step)
      const proposedTitle = input.proposedTitle?.trim() || playbook?.title || `${domain} workflow`
      const rationale = input.rationale?.trim()
        || input.userComment?.trim()
        || input.errorMessage?.trim()
        || `Update ${domain} playbook after site interaction failure`

      const trimmedUserComment = input.userComment?.trim()
      const hasUserCommentOnly = trimmedUserComment !== undefined
        && trimmedUserComment.length > 0
        && (input.errorMessage === undefined || input.errorMessage.trim().length === 0)

      let mined
      if (hasUserCommentOnly) {
        mined = await this.ctx.feedbackMiner.ingestThumbsDown({
          sessionId,
          messageId: `${domain}:${input.action?.trim() || 'interaction'}`,
          category: 'website-playbook',
          comment: trimmedUserComment,
          domain,
        })
      } else {
        mined = await this.ctx.feedbackMiner.ingestToolError({
          sessionId,
          tool: input.tool?.trim() || this.defaultToolName,
          ...input.errorCode === undefined ? {} : { errorCode: input.errorCode },
          errorMessage: input.errorMessage?.trim() || rationale,
          ...input.selector === undefined && input.action === undefined
            ? {}
            : { argsSummary: JSON.stringify({ domain, action: input.action, selector: input.selector }) },
          domain,
        })
      }

      if (mined.proposal === undefined) {
        return {
          domain,
          ...playbook === undefined ? {} : { playbook },
          signalId: mined.signalId,
        }
      }

      this.patches.set(mined.proposal.id, {
        domain,
        proposedTitle,
        proposedSteps,
        rationale,
      })

      const proposal = await this.toWebsiteProposal(mined.proposal)
      return {
        domain,
        ...playbook === undefined ? {} : { playbook },
        signalId: mined.signalId,
        proposal,
      }
    })
  }

  /**
   * List pending website playbook proposals ready for one-click review.
   * @param domain - optional website domain filter.
   * @returns pending website playbook proposals enriched with current and proposed steps.
   */
  async listPendingProposals(domain?: string): Promise<WebsitePlaybookProposal[]> {
    const normalized = domain !== undefined && domain.trim().length > 0 ? normalizeWebsiteDomain(domain) : undefined
    const cards = await this.ctx.feedbackMiner.listProposals({
      status: 'pending',
      ...normalized === undefined ? {} : { domain: normalized },
    })
    const results: WebsitePlaybookProposal[] = []
    for (const card of cards) {
      if (card.domain === undefined || card.domain.trim().length === 0) continue
      results.push(await this.toWebsiteProposal(card))
    }
    return results
  }

  /**
   * One-click accept for a pending website playbook proposal.
   * Deduplicates concurrent calls for the same `proposalId`, serializes updates per domain,
   * and runs the candidate playbook update through `ctx.selfImprove.evaluateDataMutation`:
   * keeps the update and approves the E2 proposal only on passing evals with zero
   * regressions, or automatically rolls back to the pre-change snapshot on regression.
   * @param proposalId - pending `feedbackMiner` proposal card identifier.
   * @param evalRunner - optional site evaluation callback; defaults to structural validation.
   * @returns `{ status: 'applied', ... }` or `{ status: 'rolled-back', ... }`.
   */
  acceptProposal(
    proposalId: string,
    evalRunner: WebsitePlaybookEvalRunner = defaultEvalRunner,
  ): Promise<AcceptWebsitePlaybookResult> {
    const trimmedId = proposalId.trim()
    if (trimmedId.length === 0) {
      return Promise.reject(
        new WebsitePlaybooksError('Proposal id must be non-empty', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT'),
      )
    }

    const existingInFlight = this.inFlightAccepts.get(trimmedId)
    if (existingInFlight !== undefined) return existingInFlight

    const run = (async (): Promise<AcceptWebsitePlaybookResult> => {
      const initialCard = await this.ctx.feedbackMiner.getProposal(trimmedId)
      if (initialCard === undefined) {
        throw new WebsitePlaybooksError(`Proposal "${trimmedId}" was not found`, 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND')
      }
      if (initialCard.status !== 'pending') {
        throw new WebsitePlaybooksError(
          `Proposal "${trimmedId}" is already ${initialCard.status}`,
          'WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING',
        )
      }
      if (initialCard.domain === undefined || initialCard.domain.trim().length === 0) {
        throw new WebsitePlaybooksError(
          `Proposal "${trimmedId}" has no website domain attached`,
          'WEBSITE_PLAYBOOK_MISSING_DOMAIN',
        )
      }
      const domain = normalizeWebsiteDomain(initialCard.domain)

      return this.enqueueDomain(domain, async () => {
        const card = await this.ctx.feedbackMiner.getProposal(trimmedId)
        if (card === undefined) {
          throw new WebsitePlaybooksError(`Proposal "${trimmedId}" was not found`, 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND')
        }
        if (card.status !== 'pending') {
          throw new WebsitePlaybooksError(
            `Proposal "${trimmedId}" is already ${card.status}`,
            'WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING',
          )
        }

        const view = await this.toWebsiteProposal(card)
        let appliedCandidate: WebsitePlaybook | undefined
        let capturedPrevious: WebsitePlaybook | undefined

        const restoreSnapshot = async (snapshot: WebsitePlaybook | undefined): Promise<void> => {
          if (snapshot === undefined) {
            await this.ctx.memoryStore.deletePlaybook(websitePlaybookName(domain))
          } else {
            await this.savePlaybookUnlocked(domain, {
              domain: snapshot.domain,
              title: snapshot.title,
              steps: snapshot.steps,
              version: snapshot.version,
            })
          }
        }

        const evalResult = await this.ctx.selfImprove.evaluateDataMutation<WebsitePlaybook | undefined>({
          id: `website-playbook-${trimmedId}`,
          title: view.title,
          mutation: {
            snapshot: async () => {
              capturedPrevious = await this.getPlaybook(domain)
              return capturedPrevious
            },
            apply: async () => {
              appliedCandidate = await this.savePlaybookUnlocked(domain, {
                domain,
                title: view.proposedTitle,
                steps: view.proposedSteps,
                version: (capturedPrevious?.version ?? 0) + 1,
              })
            },
            restore: restoreSnapshot,
          },
          evaluate: async (context) => {
            const candidate = appliedCandidate ?? await this.getPlaybook(domain)
            if (candidate === undefined) {
              return {
                passed: false,
                baselineScore: 1,
                candidateScore: 0,
                regressions: ['missing-candidate-playbook'],
                details: 'Candidate website playbook was not present during evaluation.',
              }
            }
            return evalRunner(candidate, capturedPrevious, context)
          },
        })

        if (evalResult.status === 'applied') {
          let approvedCard: ProposalCard
          try {
            approvedCard = await this.ctx.feedbackMiner.approveProposal(
              trimmedId,
              `Applied website playbook update for ${domain} (score ${evalResult.evalOutcome.candidateScore}).`,
            )
          } catch (approveError) {
            await restoreSnapshot(capturedPrevious)
            throw approveError
          }
          this.rollbackReasons.delete(trimmedId)
          const finalPlaybook = appliedCandidate ?? await this.getPlaybook(domain)
          if (finalPlaybook === undefined) {
            throw new WebsitePlaybooksError(`Applied playbook for "${domain}" could not be reloaded`, 'WEBSITE_PLAYBOOK_INVALID_DOMAIN')
          }
          const approvedView = await this.toWebsiteProposal(approvedCard)
          this.patches.delete(trimmedId)
          return {
            status: 'applied',
            applied: true,
            proposal: approvedView,
            playbook: finalPlaybook,
            evalOutcome: evalResult.evalOutcome,
          }
        }

        this.rollbackReasons.set(trimmedId, evalResult.reason)
        const restoredPlaybook = await this.getPlaybook(domain)
        const pendingCard = await this.ctx.feedbackMiner.getProposal(trimmedId) ?? card
        const rolledBackView = await this.toWebsiteProposal(pendingCard)
        return {
          status: 'rolled-back',
          applied: false,
          proposal: rolledBackView,
          playbook: restoredPlaybook,
          evalOutcome: evalResult.evalOutcome,
          reason: evalResult.reason,
        }
      })
    })().finally(() => {
      if (this.inFlightAccepts.get(trimmedId) === run) {
        this.inFlightAccepts.delete(trimmedId)
      }
    })

    this.inFlightAccepts.set(trimmedId, run)
    return run
  }

  /**
   * Reject a pending website playbook proposal without modifying the active playbook.
   * @param proposalId - pending `feedbackMiner` proposal card identifier.
   * @param note - optional reviewer rejection note.
   * @returns the rejected website playbook proposal view.
   */
  async rejectProposal(proposalId: string, note?: string): Promise<WebsitePlaybookProposal> {
    const trimmedId = proposalId.trim()
    if (trimmedId.length === 0) {
      throw new WebsitePlaybooksError('Proposal id must be non-empty', 'WEBSITE_PLAYBOOK_INVALID_ARGUMENT')
    }
    const existing = await this.ctx.feedbackMiner.getProposal(trimmedId)
    if (existing === undefined) {
      throw new WebsitePlaybooksError(`Proposal "${trimmedId}" was not found`, 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND')
    }
    const domain = existing.domain !== undefined && existing.domain.trim().length > 0
      ? normalizeWebsiteDomain(existing.domain)
      : undefined
    const runReject = async (): Promise<WebsitePlaybookProposal> => {
      const current = await this.ctx.feedbackMiner.getProposal(trimmedId)
      if (current === undefined) {
        throw new WebsitePlaybooksError(`Proposal "${trimmedId}" was not found`, 'WEBSITE_PLAYBOOK_PROPOSAL_NOT_FOUND')
      }
      if (current.status !== 'pending') {
        throw new WebsitePlaybooksError(
          `Proposal "${trimmedId}" is already ${current.status}`,
          'WEBSITE_PLAYBOOK_PROPOSAL_NOT_PENDING',
        )
      }
      const rejectedCard = await this.ctx.feedbackMiner.rejectProposal(trimmedId, note)
      this.rollbackReasons.delete(trimmedId)
      const view = await this.toWebsiteProposal(rejectedCard)
      this.patches.delete(trimmedId)
      return view
    }
    return domain === undefined ? runReject() : this.enqueueDomain(domain, runReject)
  }
}

export default WebsitePlaybooksService
