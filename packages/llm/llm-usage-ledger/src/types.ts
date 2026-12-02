/**
 * Shapes of the token-usage ledger: counted totals, per-model rows and the summary the Client reads.
 * @module @hackdevcode/dsh-llm-usage-ledger/types
 */

/** Token counts the providers reported, summed over some set of model replies. */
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

/** Plugin configuration; every field is a test seam. */
export interface LlmUsageLedgerConfig {
  /** Folder that holds `usage/llm-usage.json`; the Hack Dev Code home when unset. */
  readonly home?: string
  /** Milliseconds between a counted reply and the write that saves it; 1,500 when unset. */
  readonly saveDelayMs?: number
}
