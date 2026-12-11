/**
 * Shapes of the token-usage ledger: counted totals, USD pricing, per-model rows, session/subagent roll-ups and the
 * summary the Client reads.
 * @module @hackdevcode/dsh-llm-usage-ledger/types
 */

/** USD rates per 1,000,000 tokens for one provider route and model id. */
export interface LlmModelPrice {
  /** USD per 1,000,000 uncached input tokens. */
  readonly inputPerMillionUsd: number
  /** USD per 1,000,000 output tokens (reasoning tokens are part of output). */
  readonly outputPerMillionUsd: number
  /**
   * USD per 1,000,000 prompt-cache read tokens. Optional when replies on this model report no cache reads;
   * if omitted and a reply reports `cacheReadTokens > 0`, that reply is treated as unpriced.
   */
  readonly cacheReadPerMillionUsd?: number
  /**
   * USD per 1,000,000 prompt-cache write tokens. Optional when replies on this model report no cache writes;
   * if omitted and a reply reports `cacheWriteTokens > 0`, that reply is treated as unpriced.
   */
  readonly cacheWritePerMillionUsd?: number
}

/** USD pricing table keyed by provider route, then model id. Empty by default. */
export type LlmPricingTable = Readonly<Record<string, Readonly<Record<string, LlmModelPrice>>>>

/** Token counts and optional USD cost summed over some set of model replies. */
export interface LlmUsageCounts {
  /** Model replies that reported usage. */
  readonly requests: number
  /** Input tokens read without the provider's prompt cache. */
  readonly inputTokens: number
  /** Output tokens, reasoning included. */
  readonly outputTokens: number
  /** Input tokens served from the provider's prompt cache. */
  readonly cacheReadTokens: number
  /** Input tokens written to the provider's prompt cache. */
  readonly cacheWriteTokens: number
  /** The part of the output tokens the provider reported as reasoning. */
  readonly reasoningTokens: number
  /** Every input and output token: input, cache reads, cache writes and output. */
  readonly totalTokens: number
  /** USD cost of priced replies, rounded to 6 decimals; absent when unpriced (`0` only for explicit `$0` rates). */
  readonly costUsd?: number
  /** Replies without an applicable price entry; absent when 0. */
  readonly unpricedRequests?: number
}

/** Optional session, subagent-lineage, goal, and schedule attribution for one recorded model reply. */
export interface LlmUsageAttribution {
  /** Session that made the model call. */
  readonly sessionId?: string
  /** Direct parent session id when `sessionId` is a subagent child. */
  readonly parentSessionId?: string
  /** Active goal id attributed to this reply, when running under a goal. */
  readonly goalId?: string
  /** Scheduled task id attributed to this reply, when triggered by a schedule delivery. */
  readonly scheduleId?: string
}

/** Recorded token counts and computed USD cost of one model reply. */
export interface LlmUsageEntry extends LlmUsageCounts {
  /** Provider route, such as `deepseek-official`. */
  readonly provider: string
  /** Model id on that route. */
  readonly model: string
  /** Session that made the model call, when known. */
  readonly sessionId?: string
  /** Direct parent session id when attributed to a subagent child. */
  readonly parentSessionId?: string
  /** Active goal id attributed to this reply, when known. */
  readonly goalId?: string
  /** Scheduled task id attributed to this reply, when known. */
  readonly scheduleId?: string
}

/** All-time counts of one provider route and model. */
export interface LlmUsageModelRow extends LlmUsageCounts {
  /** Provider route, such as `deepseek-official`. */
  readonly provider: string
  /** Model id on that route. */
  readonly model: string
}

/** Counts of one calendar day on the Host's clock. */
export interface LlmUsageDay extends LlmUsageCounts {
  /** The day as `YYYY-MM-DD` in the Host's local time zone. */
  readonly date: string
}

/**
 * Token usage and USD cost attributed to one session, including both its own direct replies
 * and the roll-up across its transitive subagent descendants.
 */
export interface LlmSessionUsage {
  /** Session id queried. */
  readonly sessionId: string
  /** Direct parent session id when this session is a subagent child. */
  readonly parentSessionId?: string
  /** Replies made directly by this session (excluding subagent children). */
  readonly own: LlmUsageCounts
  /** Replies made by this session plus all transitive subagent descendants. */
  readonly total: LlmUsageCounts
  /** Per-model breakdown of `total`, most tokens first; at most 50 rows. */
  readonly models: readonly LlmUsageModelRow[]
  /** Direct subagent child session ids included in `total`, sorted lexically. */
  readonly children: readonly string[]
  /** Number of transitive subagent descendants rolled into `total`. */
  readonly descendantCount: number
}

/** Token usage and USD cost attributed to one goal across its direct and subagent replies. */
export interface LlmGoalUsage {
  /** Goal id queried. */
  readonly goalId: string
  /** Summed token counts and USD cost attributed to this goal. */
  readonly total: LlmUsageCounts
  /** Per-model breakdown of `total`, most tokens first; at most 50 rows. */
  readonly models: readonly LlmUsageModelRow[]
}

/** Token usage and USD cost attributed to one scheduled task across its deliveries and subagent replies. */
export interface LlmScheduleUsage {
  /** Scheduled task id queried. */
  readonly scheduleId: string
  /** Summed token counts and USD cost attributed to this scheduled task. */
  readonly total: LlmUsageCounts
  /** Per-model breakdown of `total`, most tokens first; at most 50 rows. */
  readonly models: readonly LlmUsageModelRow[]
}

/** What the Client shows: totals over the usual windows, the busiest models, and recent days. */
export interface LlmUsageSummary {
  /** First day the ledger counted, as `YYYY-MM-DD`; null before the first reply. */
  readonly since: string | null
  /** Today so far. */
  readonly today: LlmUsageCounts
  /** Today and the six days before it. */
  readonly last7Days: LlmUsageCounts
  /** Today and the 29 days before it. */
  readonly last30Days: LlmUsageCounts
  /** Everything counted since {@link since}. */
  readonly allTime: LlmUsageCounts
  /** All-time counts per model, most tokens first; at most 50 rows. */
  readonly models: readonly LlmUsageModelRow[]
  /** Today and the 29 days before it, oldest first, days without usage included. */
  readonly days: readonly LlmUsageDay[]
}

/** Plugin configuration: optional USD pricing table plus test seams. */
export interface LlmUsageLedgerConfig {
  /** Folder that holds `usage/llm-usage.json`; the Hack Dev Code home when unset. */
  readonly home?: string
  /** Milliseconds between a counted reply and the write that saves it; 1,500 when unset. */
  readonly saveDelayMs?: number
  /**
   * USD prices per 1,000,000 tokens, keyed by provider route then model id.
   * Empty by default; models absent from this table stay unpriced (`costUsd: undefined`).
   */
  readonly pricing?: LlmPricingTable
}
