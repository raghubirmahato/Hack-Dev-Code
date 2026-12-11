/**
 * Public signal, proposal card, and configuration types for the feedback miner.
 * @module @hackdevcode/dsh-feedback-miner/types
 */

/** Configuration for {@link FeedbackMinerService}. */
export interface Config {
  /** Path to the SQLite database file; defaults to `<DSH_HOME>/memory/feedback-miner.sqlite`. */
  dbPath?: string
  /** Test seam: overrides the Hack Dev Code home directory when `dbPath` is omitted. */
  home?: string
  /** Minimum matching recurring tool errors required to raise a proposal card (default 2). */
  minErrorClusterSize?: number
  /** Maximum evidence records retained on a single proposal card (default 20). */
  maxEvidencePerProposal?: number
}

/** Source signal categories ingested by {@link FeedbackMinerService}. */
export type FeedbackSignalKind = 'thumbs-down' | 'undo-fork' | 'tool-error'

/** Negative user rating attached to an assistant message. */
export interface ThumbsDownSignal {
  /** Session identifier where the negative feedback occurred. */
  readonly sessionId: string
  /** Rated assistant message identifier. */
  readonly messageId: string
  /** Optional user comment explaining what went wrong. */
  readonly comment?: string
  /** Optional feedback category label. */
  readonly category?: string
  /** Optional short surrounding prompt or reply context excerpt. */
  readonly context?: string
  /** Optional domain tag (for example `"web"` or `"git"`). */
  readonly domain?: string
  /** Optional event timestamp in Unix epoch milliseconds; defaults to `Date.now()`. */
  readonly timestamp?: number
}

/** User undo or fork reversing a prior turn. */
export interface UndoForkSignal {
  /** Session identifier where the undo/fork happened. */
  readonly sessionId: string
  /** Identifier or number string of the undone/forked turn. */
  readonly turnId: string
  /** Optional reason or undone prompt excerpt. */
  readonly reason?: string
  /** Optional tool names whose work was reverted by the undo/fork. */
  readonly revertedTools?: readonly string[]
  /** Optional domain tag associated with the undone task. */
  readonly domain?: string
  /** Optional event timestamp in Unix epoch milliseconds; defaults to `Date.now()`. */
  readonly timestamp?: number
}

/** Tool execution failure observed during an agent run. */
export interface ToolErrorSignal {
  /** Session identifier where the tool failure occurred. */
  readonly sessionId: string
  /** Failing tool name. */
  readonly tool: string
  /** Optional machine-routable tool error code. */
  readonly errorCode?: string
  /** Human-readable tool error message. */
  readonly errorMessage: string
  /** Optional concise summary of the tool arguments. */
  readonly argsSummary?: string
  /** Optional domain tag (for example a website hostname or subsystem). */
  readonly domain?: string
  /** Optional event timestamp in Unix epoch milliseconds; defaults to `Date.now()`. */
  readonly timestamp?: number
}

/** Structured improvement categories represented by proposal cards. */
export type ProposalKind = 'playbook-update' | 'prompt-tweak' | 'tool-guard' | 'workflow-fix'

/** Human review lifecycle state of a proposal card. */
export type ProposalStatus = 'pending' | 'approved' | 'rejected'

/** JSON-safe metadata scalar or string list attached to evidence or change payloads. */
export type ProposalMetadataValue = string | number | boolean | readonly string[]

/** One concrete source signal attached as evidence on a proposal card. */
export interface ProposalEvidence {
  /** Identifier of the stored source signal row. */
  readonly signalId: string
  /** Kind of signal (`thumbs-down`, `undo-fork`, or `tool-error`). */
  readonly signalKind: FeedbackSignalKind
  /** Session identifier where the signal originated. */
  readonly sessionId: string
  /** Unix epoch milliseconds when the signal occurred. */
  readonly timestamp: number
  /** Concise human-readable excerpt summarizing the failure or user feedback. */
  readonly excerpt: string
  /** Optional structured attributes from the source signal. */
  readonly metadata?: Readonly<Record<string, ProposalMetadataValue>>
}

/** Structured change payload proposed for human approval. */
export interface ProposedChange {
  /** Proposal improvement category. */
  readonly kind: ProposalKind
  /** Target component, tool, domain, or prompt section affected. */
  readonly target: string
  /** Concise actionable recommendation to apply upon approval. */
  readonly action: string
  /** Structured details supporting automated or manual application. */
  readonly details: Readonly<Record<string, ProposalMetadataValue>>
}

/** Persisted proposal card awaiting or recording human review. */
export interface ProposalCard {
  /** Stable unique identifier for this proposal card. */
  readonly id: string
  /** Proposal improvement category. */
  readonly kind: ProposalKind
  /** Short human-readable title shown in review lists. */
  readonly title: string
  /** Summary explaining the recurring issue and supporting evidence count. */
  readonly summary: string
  /** Optional domain tag for scoping playbook or workflow proposals. */
  readonly domain?: string
  /** Structured proposed change payload. */
  readonly proposedChange: ProposedChange
  /** Ordered evidence records derived from the underlying signals. */
  readonly evidence: readonly ProposalEvidence[]
  /** Deterministic deduplication key grouping repeated signals into one pending card. */
  readonly fingerprint: string
  /** Current human approval status. */
  readonly status: ProposalStatus
  /** Unix epoch milliseconds when a person approved or rejected this card. */
  readonly decidedAt?: number
  /** Optional reviewer note recorded alongside approval or rejection. */
  readonly decisionNote?: string
  /** Unix epoch milliseconds when this proposal card was created. */
  readonly createdAt: number
  /** Unix epoch milliseconds when this proposal card was last modified. */
  readonly updatedAt: number
}

/** Filter accepted by `listProposals`. */
export interface ProposalFilter {
  /** Filter by approval status (`pending`, `approved`, or `rejected`). */
  readonly status?: ProposalStatus
  /** Filter by proposal kind. */
  readonly kind?: ProposalKind
  /** Filter by exact domain. */
  readonly domain?: string
  /** Maximum number of proposal cards to return (default 50). */
  readonly limit?: number
}

/** Result returned after ingesting one feedback or failure signal. */
export interface IngestSignalResult {
  /** Identifier of the persisted source signal. */
  readonly signalId: string
  /** Created or updated pending proposal card, or `undefined` when below clustering threshold. */
  readonly proposal?: ProposalCard
  /** `true` when this signal created a brand new proposal card. */
  readonly created: boolean
}
