/**
 * Browser-safe request and view types for the `learning` Remote namespace backing
 * the Settings Learning page (known pitfalls and stored procedural playbooks).
 */

declare module '@hackdevcode/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The requested learning store (`feedback-miner` or `memory-store`) is not mounted on the Host. */
    'learning/unavailable': { readonly store: 'feedback' | 'memory' }
    /** The named pitfall proposal or playbook does not exist. */
    'learning/not-found': { readonly kind: 'proposal' | 'playbook'; readonly id: string }
  }
}

/** One open known pitfall (pending proposal card) projected for Settings review. */
export interface LearningProposalView {
  readonly id: string
  readonly kind: string
  readonly title: string
  readonly summary: string
  readonly domain?: string
  readonly evidenceCount: number
  readonly evidenceExcerpts: readonly string[]
  readonly proposedAction: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** One stored procedural playbook projected for Settings review. */
export interface LearningPlaybookView {
  readonly id: string
  readonly name: string
  readonly domain: string
  readonly trigger: string
  readonly steps: readonly string[]
  readonly successCount: number
  readonly failureCount: number
  readonly updatedAt: number
}

/** Complete Settings Learning overview returned by `learning.list`. */
export interface LearningOverview {
  readonly proposals: readonly LearningProposalView[]
  readonly playbooks: readonly LearningPlaybookView[]
  readonly feedbackAvailable: boolean
  readonly memoryAvailable: boolean
}

/** Request to resolve or dismiss one open known pitfall proposal. */
export interface LearningProposalDecisionRequest {
  readonly id: string
  readonly note?: string
}

/** Updated status after resolving or dismissing a pitfall proposal. */
export interface LearningProposalDecisionValue {
  readonly id: string
  readonly status: 'approved' | 'rejected'
}

/** Request to permanently delete one stored procedural playbook by name. */
export interface LearningDeletePlaybookRequest {
  readonly name: string
}

/** Confirmation after deleting a stored procedural playbook. */
export interface LearningDeletePlaybookValue {
  readonly name: string
  readonly deleted: boolean
}
