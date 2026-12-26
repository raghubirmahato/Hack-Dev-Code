/**
 * Browser-safe request and view types for the `learning` Remote namespace backing
 * the Settings Learning page (known pitfalls and stored procedural playbooks).
 */

declare module '@hackdevcode/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The requested learning store (`feedback-miner`, `memory-store`, or `website-playbooks`) is not mounted on the Host. */
    'learning/unavailable': { readonly store: 'feedback' | 'memory' | 'website' }
    /** The named pitfall proposal, playbook, or version does not exist. */
    'learning/not-found': { readonly kind: 'proposal' | 'playbook' | 'version'; readonly id: string }
    /** A website playbook action failed with a machine-routable code or rolled-back evaluation. */
    'learning/action-failed': { readonly action: string; readonly code: string }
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

/** One fallback anchor attached to a playbook step for Settings inspection. */
export interface LearningPlaybookAnchorView {
  /** Anchor family (`selector`, `role`, `text`, `visual`, `shortcut`, or `cli`). */
  readonly kind: string
  /** Anchor value used when the primary selector fails. */
  readonly value: string
  /** Optional accessible label paired with a role anchor. */
  readonly label?: string
  /** Optional explanation of the fallback. */
  readonly description?: string
}

/** One structured step (including fallback anchors) in a stored playbook. */
export interface LearningPlaybookStepView {
  /** Action verb for the step. */
  readonly action: string
  /** Optional primary selector. */
  readonly selector?: string
  /** Human-readable step note. */
  readonly notes: string
  /** Ordered fallback anchors tried after the primary selector fails. */
  readonly fallbacks: readonly LearningPlaybookAnchorView[]
}

/** Latency summary displayed on metrics and playbook cards. */
export interface LearningLatencyView {
  /** Number of retained latency samples. */
  readonly count: number
  /** Median latency in milliseconds. */
  readonly p50Ms: number
  /** 95th percentile latency in milliseconds. */
  readonly p95Ms: number
}

/** One stored procedural playbook projected for Settings review. */
export interface LearningPlaybookView {
  readonly id: string
  readonly name: string
  readonly domain: string
  /** Which backing store owns this row: `memory-store` or `website-playbooks`. */
  readonly source: LearningPlaybookSource
  readonly trigger: string
  readonly steps: readonly string[]
  readonly successCount: number
  readonly failureCount: number
  readonly updatedAt: number
  /** Monotonic playbook version when versioned persistence is available. */
  readonly version?: number
  /** Smoothed confidence in `[0, 1]`. */
  readonly confidence?: number
  /** Recent domain latency summary when timing samples exist. */
  readonly latency?: LearningLatencyView
  /** Structured steps with fallback anchors when available. */
  readonly stepDetails?: readonly LearningPlaybookStepView[]
  /** Source of the latest version (`save`, `accept`, `heal`, or `rollback`). */
  readonly latestSource?: string
}

/** Backing store that supplied a stored playbook row. */
export type LearningPlaybookSource = 'memory' | 'website'

/** One list section whose backing-store read failed while other sections succeeded. */
export interface LearningListErrorView {
  /** Section or store whose read failed. */
  readonly source: LearningListSource
  /** Backing-store operation that failed. */
  readonly action: string
  /** Original backing-store code, or `UNKNOWN` when the failure had none. */
  readonly code: string
  /** Human-readable failure message from the backing store. */
  readonly message: string
}

/** List sections that can fail independently in `learning.list`. */
export type LearningListSource =
  | 'feedback'
  | 'memory'
  | 'websitePlaybooks'
  | 'metrics'
  | 'websiteProposals'
  | 'voicePreferences'

/** One recorded version snapshot in playbook history. */
export interface LearningPlaybookVersionView {
  /** Version number. */
  readonly version: number
  /** Title at this version. */
  readonly title: string
  /** Confidence at this version. */
  readonly confidence: number
  /** Cumulative success count at promotion time. */
  readonly successCount: number
  /** Cumulative failure count at promotion time. */
  readonly failureCount: number
  /** Version source (`save`, `accept`, `heal`, or `rollback`). */
  readonly source: string
  /** Target version restored when `source` is `rollback`. */
  readonly restoredFromVersion?: number
  /** Optional rationale or note recorded with the version. */
  readonly note?: string
  /** Unix epoch milliseconds when the snapshot was recorded. */
  readonly createdAt: number
}

/** One per-domain/site/tool metrics summary card. */
export interface LearningMetricCardView {
  /** Stable identifier composed from the metric key dimensions. */
  readonly id: string
  /** Domain tag. */
  readonly domain?: string
  /** Site or hostname. */
  readonly site?: string
  /** Application or window label. */
  readonly app?: string
  /** Tool or action name. */
  readonly tool?: string
  /** Task family. */
  readonly taskFamily?: string
  /** Total attempts. */
  readonly attempts: number
  /** Successful outcomes. */
  readonly successes: number
  /** Failed outcomes. */
  readonly failures: number
  /** Success rate in `[0, 1]`. */
  readonly successRate: number
  /** Total retries. */
  readonly retries: number
  /** Latency summary. */
  readonly latency: LearningLatencyView
  /** Takeover count. */
  readonly takeovers: number
  /** Aborted interaction count. */
  readonly aborts: number
  /** User correction count. */
  readonly corrections: number
  /** Total token cost. */
  readonly tokenCost: number
  /** Most recent error message. */
  readonly lastError?: string
  /** Most recent error code. */
  readonly lastErrorCode?: string
  /** Unix epoch milliseconds of the last update. */
  readonly updatedAt: number
}

/** Full Host inspection detail for one website domain. */
export interface LearningPlaybookInspection {
  /** Normalized domain inspected. */
  readonly domain: string
  /** Active playbook when present. */
  readonly playbook?: LearningPlaybookView
  /** Version history newest first. */
  readonly versions: readonly LearningPlaybookVersionView[]
  /** Metrics rows recorded for this domain. */
  readonly metrics: readonly LearningMetricCardView[]
}

/** Pending website playbook update proposal shown for one-click approval. */
export interface LearningWebsiteProposalView {
  /** Proposal card identifier. */
  readonly id: string
  /** Target website domain. */
  readonly domain: string
  /** Proposal title. */
  readonly title: string
  /** Summary of the recurring failure. */
  readonly summary: string
  /** Candidate playbook title. */
  readonly proposedTitle: string
  /** Candidate structured steps. */
  readonly proposedSteps: readonly LearningPlaybookStepView[]
  /** Human-readable rationale. */
  readonly rationale: string
  /** Number of supporting evidence excerpts. */
  readonly evidenceCount: number
  /** Current proposal status. */
  readonly status: 'pending' | 'approved' | 'rejected'
  /** Last automatic rollback reason when a prior acceptance regressed. */
  readonly lastRollbackReason?: string
}

/** One learned Live voice preference projected for Settings inspection. */
export interface LearningVoicePreferenceView {
  /** Preference family: reply brevity, reply language, or action confirmation. */
  readonly key: 'brevity' | 'language' | 'confirm-before-action'
  /** Normalized value such as `concise`, `ne`, or `always`. */
  readonly value: string
  /** Number of explicit corrections supporting the value. */
  readonly evidenceCount: number
  /** Smoothed confidence in `[0, 1]`. */
  readonly confidence: number
  /** Bounded excerpt of the latest correction that supplied evidence. */
  readonly sample: string
  /** Unix epoch milliseconds of the last update. */
  readonly updatedAt: number
}

/** Complete Settings Learning overview returned by `learning.list`. */
export interface LearningOverview {
  readonly proposals: readonly LearningProposalView[]
  readonly playbooks: readonly LearningPlaybookView[]
  readonly feedbackAvailable: boolean
  readonly memoryAvailable: boolean
  /** Aggregated per-key experience metrics cards when the metrics service is mounted. */
  readonly metrics?: readonly LearningMetricCardView[]
  /** Pending website playbook proposals when the website playbooks service is mounted. */
  readonly websiteProposals?: readonly LearningWebsiteProposalView[]
  /** Whether the self-improving website playbooks service is mounted on the Host. */
  readonly websitePlaybooksAvailable?: boolean
  /** Learned Live voice preferences when the website playbooks service is mounted. */
  readonly voicePreferences?: readonly LearningVoicePreferenceView[]
  /** Per-section failures contained by `list`; other sections still return their data. */
  readonly errors?: readonly LearningListErrorView[]
  /** What is remembered about the person, the most important first; absent from an older Host. */
  readonly facts?: readonly LearningFactView[]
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

/** Request to forget one learned Live voice preference value. */
export interface LearningDeleteVoicePreferenceRequest {
  /** Preference family to update. */
  readonly key: LearningVoicePreferenceView['key']
  /** Exact value to forget. */
  readonly value: string
}

/** Confirmation after forgetting a learned Live voice preference value. */
export interface LearningDeleteVoicePreferenceValue {
  /** Preference family addressed. */
  readonly key: LearningVoicePreferenceView['key']
  /** Exact value addressed. */
  readonly value: string
  /** True when a stored preference row was removed. */
  readonly removed: boolean
}

/** Request to inspect one website playbook domain's versions and metrics. */
export interface LearningInspectPlaybookRequest {
  readonly domain: string
}

/** Request to accept one pending website playbook proposal through the staged eval gate. */
export interface LearningApprovePlaybookProposalRequest {
  readonly id: string
}

/** Result of accepting or discarding a pending website playbook proposal. */
export interface LearningApprovePlaybookProposalValue {
  readonly id: string
  readonly status: 'applied' | 'rolled-back'
  /** Active playbook after the action when applied. */
  readonly playbook?: LearningPlaybookView
  /** Actionable rollback reason when evaluation rejected the candidate. */
  readonly reason?: string
}

/** Request to roll back one website playbook to a prior version. */
export interface LearningRollbackPlaybookRequest {
  readonly domain: string
  readonly toVersion?: number
  readonly reason?: string
}

/** Result of rolling back a website playbook through the staged eval gate. */
export interface LearningRollbackPlaybookValue {
  readonly domain: string
  readonly status: 'applied' | 'rolled-back'
  /** Restored playbook after the action when applied. */
  readonly playbook?: LearningPlaybookView
  /** Prior version whose content was restored or attempted. */
  readonly restoredFromVersion?: number
  /** Actionable reason when the restore candidate was discarded. */
  readonly reason?: string
}

/** One thing remembered about the person. */
export interface LearningFactView {
  readonly id: string
  readonly text: string
}

/** Request to forget one remembered fact for good. */
export interface LearningForgetFactRequest {
  readonly id: string
}

/** Confirmation after forgetting a fact. */
export interface LearningForgetFactValue {
  readonly id: string
  /** False when it was gone already. */
  readonly removed: boolean
}

/** Where everything learned was saved, and how much it is. */
export interface LearningSaveValue {
  /** The file on the Host's machine. */
  readonly path: string
  readonly facts: number
  readonly lessons: number
  /** Studied books, pages and videos. */
  readonly sources: number
}

/** Request to bring in a file another computer saved. */
export interface LearningBringInRequest {
  /** Full path of the file on the Host's machine. */
  readonly path: string
}

/** How much of a file was new here. */
export interface LearningBringInValue {
  readonly facts: number
  readonly lessons: number
  readonly sources: number
}
