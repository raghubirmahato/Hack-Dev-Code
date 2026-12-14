/**
 * Host Remote service (`learning`) exposing open known pitfalls from `feedback-miner`
 * and stored procedural playbooks from `memory-store` for the Settings Learning page.
 * @module @hackdevcode/dsh-client-ui-settings-learning
 */

import { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-feedback-miner'
import type {} from '@hackdevcode/dsh-memory-store'
import { Remote, RemoteError, TypertRemoteService } from '@hackdevcode/dsh-typert-protocol'
import type {
  LearningDeletePlaybookRequest,
  LearningDeletePlaybookValue,
  LearningOverview,
  LearningPlaybookView,
  LearningProposalDecisionRequest,
  LearningProposalDecisionValue,
  LearningProposalView,
} from './types.ts'

export type * from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    /** Host Learning Remote service for inspecting and managing pitfalls and playbooks. */
    learningController: LearningController
  }
}

const MAX_LIST_ITEMS = 100
const MAX_EXCERPTS_PER_PROPOSAL = 3

/** Host service backing the `ctx.remote.learning` namespace. */
export class LearningController extends TypertRemoteService {
  static inject = ['typert']

  /** @param ctx - Host Cordis context carrying `typert` and optional `feedbackMiner` / `memoryStore`. */
  constructor(ctx: Context) {
    super(ctx, 'learningController', { namespace: 'learning' })
  }

  /**
   * Read open known pitfalls (pending proposals) and stored procedural playbooks.
   * @returns current pitfalls, playbooks, and availability flags for each backing store.
   */
  @Remote('list')
  async list(): Promise<LearningOverview> {
    const feedback = this.ctx.get('feedbackMiner')
    const memory = this.ctx.get('memoryStore')

    const proposals: LearningProposalView[] = feedback === undefined
      ? []
      : (await feedback.listProposals({ status: 'pending', limit: MAX_LIST_ITEMS })).map((card): LearningProposalView => ({
        id: card.id,
        kind: card.kind,
        title: card.title,
        summary: card.summary,
        ...card.domain === undefined ? {} : { domain: card.domain },
        evidenceCount: card.evidence.length,
        evidenceExcerpts: card.evidence
          .slice(-MAX_EXCERPTS_PER_PROPOSAL)
          .map(item => item.excerpt)
          .filter(excerpt => excerpt.trim().length > 0),
        proposedAction: card.proposedChange.action,
        createdAt: card.createdAt,
        updatedAt: card.updatedAt,
      }))

    const playbooks: LearningPlaybookView[] = memory === undefined
      ? []
      : (await memory.listPlaybooks({ limit: MAX_LIST_ITEMS })).map((playbook): LearningPlaybookView => ({
        id: playbook.id,
        name: playbook.name,
        domain: playbook.domain,
        trigger: playbook.trigger,
        steps: [...playbook.steps],
        successCount: playbook.successCount,
        failureCount: playbook.failureCount,
        updatedAt: playbook.updatedAt,
      }))

    return {
      proposals,
      playbooks,
      feedbackAvailable: feedback !== undefined,
      memoryAvailable: memory !== undefined,
    }
  }

  /**
   * Mark an open known pitfall proposal as resolved (approved), removing it from open pitfalls.
   * @param request - proposal id and optional resolution note.
   * @returns the updated proposal status.
   */
  @Remote('resolveProposal')
  async resolveProposal(request: LearningProposalDecisionRequest): Promise<LearningProposalDecisionValue> {
    const feedback = this.ctx.get('feedbackMiner')
    if (feedback === undefined) {
      throw new RemoteError('learning/unavailable', 'Feedback miner is not mounted on this Host', { store: 'feedback' })
    }
    try {
      const updated = await feedback.approveProposal(request.id, request.note)
      return { id: updated.id, status: 'approved' }
    } catch (error) {
      if (isNotFoundError(error, 'FEEDBACK_PROPOSAL_NOT_FOUND')) {
        throw new RemoteError('learning/not-found', `Proposal "${request.id}" was not found`, { kind: 'proposal', id: request.id }, { cause: error })
      }
      throw error
    }
  }

  /**
   * Dismiss an open known pitfall proposal (rejected), removing it from open pitfalls.
   * @param request - proposal id and optional dismissal note.
   * @returns the updated proposal status.
   */
  @Remote('dismissProposal')
  async dismissProposal(request: LearningProposalDecisionRequest): Promise<LearningProposalDecisionValue> {
    const feedback = this.ctx.get('feedbackMiner')
    if (feedback === undefined) {
      throw new RemoteError('learning/unavailable', 'Feedback miner is not mounted on this Host', { store: 'feedback' })
    }
    try {
      const updated = await feedback.rejectProposal(request.id, request.note)
      return { id: updated.id, status: 'rejected' }
    } catch (error) {
      if (isNotFoundError(error, 'FEEDBACK_PROPOSAL_NOT_FOUND')) {
        throw new RemoteError('learning/not-found', `Proposal "${request.id}" was not found`, { kind: 'proposal', id: request.id }, { cause: error })
      }
      throw error
    }
  }

  /**
   * Permanently delete a stored procedural playbook by unique name.
   * @param request - playbook name to delete.
   * @returns deletion result.
   */
  @Remote('deletePlaybook')
  async deletePlaybook(request: LearningDeletePlaybookRequest): Promise<LearningDeletePlaybookValue> {
    const memory = this.ctx.get('memoryStore')
    if (memory === undefined) {
      throw new RemoteError('learning/unavailable', 'Memory store is not mounted on this Host', { store: 'memory' })
    }
    const deleted = await memory.deletePlaybook(request.name)
    if (!deleted) {
      throw new RemoteError('learning/not-found', `Playbook "${request.name}" was not found`, { kind: 'playbook', id: request.name })
    }
    return { name: request.name, deleted: true }
  }
}

function isNotFoundError(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && (error as { code?: unknown }).code === code
}

export default LearningController
