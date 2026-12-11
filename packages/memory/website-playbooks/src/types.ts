/**
 * Shared Host and Client types for self-improving website playbooks.
 * Keep this module browser-safe (no Node built-ins or Host-only imports).
 * @module @hackdevcode/dsh-website-playbooks/types
 */

/** Configuration for {@link WebsitePlaybooksService}. */
export interface Config {
  /** Default tool name recorded on website failure signals when omitted by callers. */
  defaultToolName?: string
}

/** One structured interaction step in a domain-specific website playbook. */
export interface WebsitePlaybookStep {
  /** Action verb describing the browser step (for example `"click"`, `"wait"`, `"fill"`, or `"navigate"`). */
  readonly action: string
  /** Optional CSS, ARIA, or text selector identifying the target element. */
  readonly selector?: string
  /** Concise site-specific note or recovery instruction for this step. */
  readonly notes: string
}

/** Persisted per-domain website playbook stored in `ctx.memoryStore`. */
export interface WebsitePlaybook {
  /** Normalized lowercase hostname (for example `"shop.example"`). */
  readonly domain: string
  /** Backing procedural playbook name in `memoryStore` (`"website:<domain>"`). */
  readonly name: string
  /** Short title summarizing the website workflow. */
  readonly title: string
  /** Ordered website interaction steps. */
  readonly steps: readonly WebsitePlaybookStep[]
  /** Monotonic positive version incremented each time a change applies. */
  readonly version: number
  /** Cumulative successful applications tracked by `memoryStore`. */
  readonly successCount: number
  /** Cumulative failed applications tracked by `memoryStore`. */
  readonly failureCount: number
  /** Unix epoch milliseconds when the playbook was last updated. */
  readonly updatedAt: number
}

/** Input accepted by `savePlaybook`. */
export interface SaveWebsitePlaybookInput {
  /** Target website hostname or URL (normalized to lowercase hostname). */
  readonly domain: string
  /** Short human-readable title for the site playbook. */
  readonly title: string
  /** Non-empty ordered list of website steps. */
  readonly steps: readonly WebsitePlaybookStep[]
  /** Optional explicit version override; defaults to incrementing the existing version. */
  readonly version?: number
}

/** Input accepted by `recordSiteOutcome`. */
export interface RecordSiteOutcomeInput {
  /** Website hostname or URL where the interaction occurred. */
  readonly domain: string
  /** Whether the site workflow succeeded (`true`) or failed (`false`). */
  readonly succeeded: boolean
  /** Session identifier where the site interaction ran. */
  readonly sessionId: string
  /** Tool name involved in the failure; defaults to config `defaultToolName`. */
  readonly tool?: string
  /** Action attempted on the website (for example `"click"` or `"submit"`). */
  readonly action?: string
  /** Optional selector that failed or needs replacement. */
  readonly selector?: string
  /** Optional machine-routable error code. */
  readonly errorCode?: string
  /** Failure description when `succeeded` is `false`. */
  readonly errorMessage?: string
  /** Optional negative user remark when mining from user thumbs-down feedback. */
  readonly userComment?: string
  /** Optional candidate playbook title for the mined proposal. */
  readonly proposedTitle?: string
  /** Optional explicit candidate steps for the mined proposal. */
  readonly proposedSteps?: readonly WebsitePlaybookStep[]
  /** Optional human-readable rationale explaining the proposed fix. */
  readonly rationale?: string
}

/** Concise evidence snippet surfaced on a website playbook proposal card. */
export interface WebsitePlaybookEvidenceView {
  /** Underlying signal identifier. */
  readonly signalId: string
  /** Signal category (`thumbs-down`, `undo-fork`, or `tool-error`). */
  readonly signalKind: 'thumbs-down' | 'undo-fork' | 'tool-error'
  /** Session identifier where the failure occurred. */
  readonly sessionId: string
  /** Unix epoch milliseconds when the signal was recorded. */
  readonly timestamp: number
  /** Bounded human-readable excerpt of the failure or user feedback. */
  readonly excerpt: string
}

/** Reviewable website playbook update proposal surfaced for one-click acceptance. */
export interface WebsitePlaybookProposal {
  /** Underlying `feedbackMiner` proposal card identifier. */
  readonly id: string
  /** Normalized target website domain. */
  readonly domain: string
  /** Short human-readable proposal title. */
  readonly title: string
  /** Summary describing the recurring failure and supporting evidence. */
  readonly summary: string
  /** Candidate playbook title applied if accepted. */
  readonly proposedTitle: string
  /** Candidate steps that will replace the active playbook if accepted. */
  readonly proposedSteps: readonly WebsitePlaybookStep[]
  /** Current active playbook steps before applying this proposal. */
  readonly currentSteps: readonly WebsitePlaybookStep[]
  /** Actionable rationale explaining why this update fixes the observed issue. */
  readonly rationale: string
  /** Evidence excerpts collected from feedback signals. */
  readonly evidence: readonly WebsitePlaybookEvidenceView[]
  /** Current approval status (`pending`, `approved`, or `rejected`). */
  readonly status: 'pending' | 'approved' | 'rejected'
  /** Actionable explanation when a previous accept attempt rolled back on eval regression. */
  readonly lastRollbackReason?: string
}

/** Outcome returned by `recordSiteOutcome`. */
export interface RecordSiteOutcomeResult {
  /** Normalized website domain. */
  readonly domain: string
  /** Updated website playbook when one already existed in `memoryStore`. */
  readonly playbook?: WebsitePlaybook
  /** Identifier of the mined feedback signal when `succeeded` is `false`. */
  readonly signalId?: string
  /** Pending website playbook proposal once failure mining creates or updates a card. */
  readonly proposal?: WebsitePlaybookProposal
}

/** Evaluation outcome structure shared between Host eval gating and Client status display. */
export interface WebsitePlaybookEvalOutcome {
  /** Whether the evaluation suite passed. */
  readonly passed: boolean
  /** Baseline benchmark score before applying the candidate playbook. */
  readonly baselineScore: number
  /** Candidate benchmark score after applying the candidate playbook. */
  readonly candidateScore: number
  /** Regression summaries; any non-empty list triggers automatic rollback. */
  readonly regressions: readonly string[]
  /** Optional diagnostic detail text. */
  readonly details?: string
}

/** Result returned by one-click `acceptProposal`. */
export type AcceptWebsitePlaybookResult =
  | {
    /** Proposal passed evals and the updated playbook is now live. */
    readonly status: 'applied'
    /** Always true when applied. */
    readonly applied: true
    /** Approved proposal snapshot. */
    readonly proposal: WebsitePlaybookProposal
    /** Newly applied website playbook with incremented version. */
    readonly playbook: WebsitePlaybook
    /** Passing evaluation outcome. */
    readonly evalOutcome: WebsitePlaybookEvalOutcome
  }
  | {
    /** Proposal regressed in evals and the playbook was automatically rolled back. */
    readonly status: 'rolled-back'
    /** Always false when rolled back. */
    readonly applied: false
    /** Pending proposal annotated with `lastRollbackReason`. */
    readonly proposal: WebsitePlaybookProposal
    /** Restored pre-change website playbook (or `undefined` if none existed before). */
    readonly playbook: WebsitePlaybook | undefined
    /** Failing or regressing evaluation outcome. */
    readonly evalOutcome: WebsitePlaybookEvalOutcome
    /** Actionable explanation of why rollback occurred. */
    readonly reason: string
  }
