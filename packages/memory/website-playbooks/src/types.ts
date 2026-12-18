/**
 * Shared Host and Client types for self-improving website playbooks.
 * Keep this module browser-safe (no Node built-ins or Host-only imports).
 * @module @hackdevcode/dsh-website-playbooks/types
 */

/** Configuration for {@link WebsitePlaybooksService}. */
export interface Config {
  /** Default tool name recorded on website failure signals when omitted by callers. */
  defaultToolName?: string
  /**
   * Optional SQLite path for experience metrics and playbook version history.
   * Defaults to the `ctx.memoryStore` database file so no additional store root is introduced.
   */
  metricsDbPath?: string
  /** Consecutive cumulative failure count interval at which a failing playbook auto-heals (default 5). */
  autoHealAfterFailures?: number
  /** Post-promotion failure count that triggers automatic rollback when failures outnumber successes (default 2). */
  degradationFailureThreshold?: number
}

/** Supported fallback anchor families for one website interaction step. */
export type WebsitePlaybookAnchorKind = 'selector' | 'role' | 'text' | 'visual' | 'shortcut' | 'cli'

/**
 * One fallback strategy tried after a step's primary selector fails.
 * Kinds cover alternate UI/accessibility selectors, semantic role/name anchors,
 * visible text or visual anchors, keyboard shortcuts, and CLI equivalents.
 */
export interface WebsitePlaybookAnchor {
  /** Anchor family determining how the fallback is resolved. */
  readonly kind: WebsitePlaybookAnchorKind
  /** Primary anchor value (CSS/ARIA selector, role, visible text, shortcut, or CLI command). */
  readonly value: string
  /** Optional accessible name or semantic label paired with a role anchor. */
  readonly label?: string
  /** Optional human-readable explanation of when to use this fallback. */
  readonly description?: string
}

/** One structured interaction step in a domain-specific website playbook. */
export interface WebsitePlaybookStep {
  /** Action verb describing the browser step (for example `"click"`, `"wait"`, `"fill"`, or `"navigate"`). */
  readonly action: string
  /** Optional CSS, ARIA, or text selector identifying the target element. */
  readonly selector?: string
  /** Concise site-specific note or recovery instruction for this step. */
  readonly notes: string
  /** Ordered fallback anchors tried when the primary selector or action fails. */
  readonly fallbacks?: readonly WebsitePlaybookAnchor[]
}

/** Latency summary computed from bounded timing samples. */
export interface ExperienceLatencySummary {
  /** Number of finite non-negative latency samples represented. */
  readonly count: number
  /** Median latency in milliseconds (linear interpolation, 0 when no samples). */
  readonly p50Ms: number
  /** 95th percentile latency in milliseconds (linear interpolation, 0 when no samples). */
  readonly p95Ms: number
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
  /** Smoothed success confidence in `[0, 1]` derived deterministically from outcome counts. */
  readonly confidence: number
  /** Recent latency summary for this domain when timing samples exist. */
  readonly latencySummary?: ExperienceLatencySummary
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
  /** Optional observed latency in milliseconds for this site interaction. */
  readonly latencyMs?: number
  /** Optional retry attempts spent before the recorded outcome. */
  readonly retries?: number
  /** True when a takeover was required for this interaction. */
  readonly takeover?: boolean
  /** True when the interaction was aborted. */
  readonly aborted?: boolean
  /** True when a user correction was needed for this interaction. */
  readonly corrected?: boolean
  /** Optional token cost attributed to this interaction. */
  readonly tokenCost?: number
  /** Optional fallback anchors supplied with an explicit failure signal. */
  readonly fallbackAnchors?: readonly WebsitePlaybookAnchor[]
  /** Optional explicit idempotency key for the associated metrics sample. */
  readonly metricsIdempotencyKey?: string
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
  /** Outcome of the deterministic auto-heal attempt triggered on repeated failures. */
  readonly healing?: HealWebsitePlaybookResult
  /** Outcome of an automatic rollback triggered when post-promotion metrics degraded. */
  readonly rollback?: RollbackWebsitePlaybookResult
  /** Visible diagnostic when an automatic heal attempt threw instead of returning an eval outcome. */
  readonly healingError?: string
  /** Visible diagnostic when an automatic rollback attempt threw instead of returning an eval outcome. */
  readonly rollbackError?: string
}

/** Evaluation outcome structure shared between Host eval gating and Client status display. */
export interface WebsitePlaybookEvalOutcome {
  /** Whether the evaluation suite passed. */
  readonly passed: boolean
  /** Baseline benchmark score before applying the candidate playbook. */
  readonly baselineScore: number
  /** Candidate benchmark score after applying the candidate playbook. */
  readonly candidateScore: number
  /** Regression summaries; any non-empty list rejects the candidate without committing it live. */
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
    /** Proposal regressed in evals; the staged candidate was discarded and the live playbook is unchanged. */
    readonly status: 'rolled-back'
    /** Always false when rolled back. */
    readonly applied: false
    /** Pending proposal annotated with `lastRollbackReason`. */
    readonly proposal: WebsitePlaybookProposal
    /** Pre-change website playbook that stayed live (or `undefined` if none existed before). */
    readonly playbook: WebsitePlaybook | undefined
    /** Failing or regressing evaluation outcome. */
    readonly evalOutcome: WebsitePlaybookEvalOutcome
    /** Actionable explanation of why the staged candidate was discarded. */
    readonly reason: string
  }

/** One persisted version snapshot of a website playbook kept for inspection and rollback. */
export interface WebsitePlaybookVersionEntry {
  /** Normalized website domain. */
  readonly domain: string
  /** Version number recorded when this snapshot was promoted. */
  readonly version: number
  /** Playbook title at this version. */
  readonly title: string
  /** Smoothed confidence score at this version. */
  readonly confidence: number
  /** Cumulative success count at promotion time. */
  readonly successCount: number
  /** Cumulative failure count at promotion time. */
  readonly failureCount: number
  /** Optional latency summary observed for the domain at promotion time. */
  readonly latencySummary?: ExperienceLatencySummary
  /** Ordered steps (including fallback anchors) captured at this version. */
  readonly steps: readonly WebsitePlaybookStep[]
  /** Change source that produced this version. */
  readonly source: 'save' | 'accept' | 'heal' | 'rollback'
  /** Target version restored when `source` is `"rollback"`. */
  readonly restoredFromVersion?: number
  /** Optional human-readable reason or note recorded with the version. */
  readonly note?: string
  /** Outcome counters captured at promotion time, used to detect post-promotion degradation. */
  readonly promotionBaseline?: {
    /** Cumulative success count when this version was promoted. */
    readonly successCount: number
    /** Cumulative failure count when this version was promoted. */
    readonly failureCount: number
  }
  /** Unix epoch milliseconds when this version snapshot was recorded. */
  readonly createdAt: number
}

/** Input to the deterministic website playbook self-heal flow. */
export interface HealWebsitePlaybookInput {
  /** Website hostname or URL whose playbook should be healed. */
  readonly domain: string
  /** Optional action of the step that failed, used to pick the target step. */
  readonly failedAction?: string
  /** Optional selector of the step that failed, preferred over `failedAction` when both match. */
  readonly failedSelector?: string
  /** Optional explicit fallback anchors ordered ahead of inferred anchors. */
  readonly fallbackAnchors?: readonly WebsitePlaybookAnchor[]
  /** Optional replacement steps forming the base of the staged candidate. */
  readonly proposedSteps?: readonly WebsitePlaybookStep[]
  /** Optional human-readable healing rationale recorded on the version entry. */
  readonly reason?: string
}

/** Result returned by `healPlaybook` or an automatic repeated-failure heal attempt. */
export type HealWebsitePlaybookResult =
  | {
    /** Staged candidate passed shadow validation and is now the active version. */
    readonly status: 'applied'
    /** Always true when applied. */
    readonly applied: true
    /** Newly promoted playbook. */
    readonly playbook: WebsitePlaybook
    /** Version that was live before this heal. */
    readonly previousVersion: number
    /** Passing shadow evaluation outcome. */
    readonly evalOutcome: WebsitePlaybookEvalOutcome
    /** Number of fallback anchors added across steps. */
    readonly addedFallbacks: number
  }
  | {
    /** Staged candidate was discarded; the previous playbook stays live. */
    readonly status: 'rolled-back'
    /** Always false when rolled back. */
    readonly applied: false
    /** Live playbook observed after discarding the candidate. */
    readonly playbook: WebsitePlaybook | undefined
    /** Version that stayed live. */
    readonly previousVersion: number
    /** Failing evaluation outcome explaining the discard. */
    readonly evalOutcome: WebsitePlaybookEvalOutcome
    /** Actionable reason the candidate was discarded. */
    readonly reason: string
    /** Number of fallback anchors the discarded candidate would have added. */
    readonly addedFallbacks: number
  }

/** Options for explicit website playbook rollback. */
export interface RollbackWebsitePlaybookOptions {
  /** Specific prior version to restore; defaults to the newest version older than the active one. */
  readonly toVersion?: number
  /** Optional human-readable reason recorded on the restored version entry. */
  readonly reason?: string
}

/** Result returned by explicit or automatic website playbook rollback. */
export type RollbackWebsitePlaybookResult =
  | {
    /** Restored snapshot passed validation and is now live as a new monotonic version. */
    readonly status: 'applied'
    /** Always true when applied. */
    readonly applied: true
    /** Newly promoted restored playbook. */
    readonly playbook: WebsitePlaybook
    /** Version that was live before the rollback. */
    readonly previousVersion: number
    /** Prior version whose content was restored. */
    readonly restoredFromVersion: number
    /** Passing verification outcome. */
    readonly evalOutcome: WebsitePlaybookEvalOutcome
  }
  | {
    /** Restore candidate was discarded; the previous playbook stayed live. */
    readonly status: 'rolled-back'
    /** Always false when rolled back. */
    readonly applied: false
    /** Live playbook observed after discarding the restore candidate. */
    readonly playbook: WebsitePlaybook | undefined
    /** Version that stayed live. */
    readonly previousVersion: number
    /** Prior version whose content was attempted to be restored. */
    readonly restoredFromVersion: number
    /** Failing verification outcome. */
    readonly evalOutcome: WebsitePlaybookEvalOutcome
    /** Actionable reason the restore was discarded. */
    readonly reason: string
  }

/** Result of deleting a website playbook and its version history. */
export interface DeleteWebsitePlaybookResult {
  /** Normalized website domain. */
  readonly domain: string
  /** Deleted `memoryStore` playbook name. */
  readonly name: string
  /** True once the record is removed. */
  readonly deleted: boolean
  /** Number of version history snapshots removed alongside the active playbook. */
  readonly deletedVersions: number
}

/** Full inspection view for one website domain. */
export interface WebsitePlaybookInspection {
  /** Normalized website domain. */
  readonly domain: string
  /** Active website playbook when one exists. */
  readonly playbook?: WebsitePlaybook
  /** Recorded version history newest first. */
  readonly versions: readonly WebsitePlaybookVersionEntry[]
  /** Per-key metrics rows recorded for this domain. */
  readonly metrics: readonly ExperienceMetricsSummary[]
  /** Aggregated metrics summary for this domain. */
  readonly summary: ExperienceMetricsSummary
}

/** Dimension keys grouping experience metrics. */
export interface ExperienceMetricKey {
  /** Domain tag such as `"web"`, `"voice"`, `"computer-use"`, or a website hostname. */
  readonly domain?: string
  /** Site or hostname the interaction targeted. */
  readonly site?: string
  /** Application name or window label. */
  readonly app?: string
  /** Tool or action name executed. */
  readonly tool?: string
  /** Task family such as a website action or voice failure reason. */
  readonly taskFamily?: string
}

/** Outcome of one experience sample. */
export type ExperienceMetricOutcome = 'success' | 'failure'

/** One experience metrics sample recorded for a metric key. */
export interface ExperienceMetricSample extends ExperienceMetricKey {
  /** Whether the interaction succeeded or failed. */
  readonly outcome: ExperienceMetricOutcome
  /** Optional observed latency in milliseconds (finite, non-negative). */
  readonly latencyMs?: number
  /** Optional retry count spent before this outcome (non-negative integer). */
  readonly retries?: number
  /** True when a takeover was needed. */
  readonly takeover?: boolean
  /** True when the interaction was aborted. */
  readonly aborted?: boolean
  /** True when a user correction was needed. */
  readonly corrected?: boolean
  /** Optional token cost attributed to the interaction (finite, non-negative). */
  readonly tokenCost?: number
  /** Optional human-readable last error message when the outcome failed. */
  readonly errorMessage?: string
  /** Optional machine error code when the outcome failed. */
  readonly errorCode?: string
  /** Optional event timestamp in Unix epoch milliseconds; defaults to now. */
  readonly timestamp?: number
  /** Optional idempotency key; repeating the same key records nothing new. */
  readonly idempotencyKey?: string
}

/** Aggregated experience metrics for one key. */
export interface ExperienceMetricsSummary {
  /** Metric key for this summary. */
  readonly key: ExperienceMetricKey
  /** Total recorded attempts. */
  readonly attempts: number
  /** Total successful outcomes. */
  readonly successes: number
  /** Total failed outcomes. */
  readonly failures: number
  /** Success ratio in `[0, 1]` (0 when no attempts). */
  readonly successRate: number
  /** Total retry attempts recorded. */
  readonly retries: number
  /** Latency summary from retained samples. */
  readonly latency: ExperienceLatencySummary
  /** Total takeover events. */
  readonly takeovers: number
  /** Total aborted interactions. */
  readonly aborts: number
  /** Total correction events. */
  readonly corrections: number
  /** Total token cost recorded. */
  readonly tokenCost: number
  /** Most recent error message, when one was recorded. */
  readonly lastError?: string
  /** Most recent error code, when one was recorded. */
  readonly lastErrorCode?: string
  /** Unix epoch milliseconds of the most recent error. */
  readonly lastErrorAt?: number
  /** Unix epoch milliseconds when this key was last updated. */
  readonly updatedAt: number
}

/** Filter accepted by `readMetrics` and `metricsSummary`. */
export interface ExperienceMetricsFilter extends ExperienceMetricKey {
  /** Maximum rows returned by `readMetrics` (default 100, max 500). */
  readonly limit?: number
}

/** Result returned after recording one experience metrics sample. */
export interface RecordExperienceMetricsResult {
  /** True when the sample updated aggregates; false when deduplicated. */
  readonly recorded: boolean
  /** True when an identical idempotency key had already been recorded. */
  readonly duplicate: boolean
  /** Updated summary for the sample's metric key. */
  readonly summary: ExperienceMetricsSummary
}

/** Simple cross-domain experience ingestion input accepted by `recordExperience`. */
export interface RecordExperienceInput {
  /** Domain tag such as `"computer-use"`, `"voice"`, or a website hostname. */
  readonly domain: string
  /** Optional human task or task family label mapped to `taskFamily`. */
  readonly task?: string
  /** Optional explicit task family overriding `task`. */
  readonly taskFamily?: string
  /** Optional tool name. */
  readonly tool?: string
  /** Optional site or hostname. */
  readonly site?: string
  /** Optional application label. */
  readonly app?: string
  /** Whether the interaction succeeded. */
  readonly success: boolean
  /** Optional observed latency in milliseconds. */
  readonly latencyMs?: number
  /** Optional retry count. */
  readonly retries?: number
  /** Optional token cost (alias of `ExperienceMetricSample.tokenCost`). */
  readonly costTokens?: number
  /** Optional last error message. */
  readonly error?: string
  /** Optional last error code. */
  readonly errorCode?: string
  /** Optional takeover flag. */
  readonly takeover?: boolean
  /** Optional abort flag. */
  readonly aborted?: boolean
  /** Optional correction flag. */
  readonly corrected?: boolean
  /** Optional timestamp in Unix epoch milliseconds. */
  readonly timestamp?: number
  /** Optional idempotency key. */
  readonly idempotencyKey?: string
}

/** Payload emitted by Computer Use for each action start and finish. */
export interface CuaActionEvent {
  /** Tool or action name executed by Computer Use. */
  readonly tool: string
  /** Lifecycle phase; only `finish` events are recorded in metrics. */
  readonly phase: 'start' | 'finish'
  /** Unix epoch milliseconds when the event was emitted. */
  readonly at: number
  /** Optional Session identifier where the action ran. */
  readonly sessionId?: string
  /** Optional action duration in milliseconds for finish events. */
  readonly durationMs?: number
  /** Whether the action succeeded for finish events. */
  readonly ok?: boolean
  /** Optional error message for failed finish events. */
  readonly error?: string
  /** Optional semantic action label. */
  readonly action?: string
  /** Optional target coordinates and window metadata. */
  readonly target?: {
    /** Optional target x coordinate. */
    readonly x?: number
    /** Optional target y coordinate. */
    readonly y?: number
    /** Optional target width. */
    readonly width?: number
    /** Optional target height. */
    readonly height?: number
    /** Optional native window handle. */
    readonly windowHandle?: number
    /** Optional window title. */
    readonly windowTitle?: string
  }
}

/** Kind of spoken-response preference learned from Live talk corrections. */
export type VoicePreferenceKey = 'brevity' | 'language' | 'confirm-before-action'

/** One learned Live talk phrasing or preference with its evidence and confidence. */
export interface VoicePreference {
  /** Preference family. */
  readonly key: VoicePreferenceKey
  /** Learned value such as `concise`, `detailed`, a language code, or `always`. */
  readonly value: string
  /** Number of explicit corrections supporting this value. */
  readonly evidenceCount: number
  /** Smoothed confidence in `[0, 1]` derived from the evidence count. */
  readonly confidence: number
  /** Bounded excerpt of the latest correction that supplied evidence. */
  readonly sample: string
  /** Unix epoch milliseconds when the preference last gained evidence. */
  readonly updatedAt: number
}
