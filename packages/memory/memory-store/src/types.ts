/**
 * Public configuration and record types for the episodic and procedural memory store.
 * @module @hackdevcode/dsh-memory-store/types
 */

/** Callback that computes a numeric embedding vector for optional vector recall. */
/** Tells how near texts are to a question in meaning, whatever words they use. */
export interface MeaningReader {
  /**
   * @param question - what is looked for.
   * @param texts - the texts to judge.
   * @returns for each text its nearness: 0 for unrelated, about 1 for the same.
   */
  nearness: (question: string, texts: readonly string[]) => readonly number[]
}

export type MemoryEmbedder = (text: string) => Promise<readonly number[]> | readonly number[]

/** Configuration for {@link MemoryStoreService}. */
export interface Config {
  /** Path to the SQLite database file; defaults to `<DSH_HOME>/memory/memory-store.sqlite`. */
  dbPath?: string
  /** Test seam: overrides the Hack Dev Code home directory when `dbPath` is omitted. */
  home?: string
  /** Enable optional cosine vector scoring blended with FTS5 (off by default). */
  vectors?: boolean
  /** Blending weight for vector cosine similarity when `vectors` is enabled (0 to 1, default 0.5). */
  vectorWeight?: number
  /** Maximum number of episodic facts included in a Session's fixed prompt digest (default 24). */
  digestMaxEpisodes?: number
  /** Maximum number of procedural playbooks included in a Session's fixed prompt digest (default 8). */
  digestMaxPlaybooks?: number
  /** Maximum character budget for a Session's fixed prompt digest (default 3600). */
  digestMaxChars?: number
  /** Hours between automatic memory tidies (merge duplicates, drop stale entries); 0 turns them off. Default 24. */
  tidyIntervalHours?: number
  /** Days without recall after which the tidy sets a low-importance memory aside (default 180). */
  staleDays?: number
  /** Let the Session's model store what a finished task found out as a playbook (default true). */
  learnFromTasks?: boolean
  /** Let the Session's model remember lasting preferences and corrections the person states (default true). */
  learnPreferences?: boolean
  /** Quiet seconds after which one call looks back on a conversation (default 45); 0 looks back after every turn. */
  reflectAfterSeconds?: number
  /** Tool calls a task needs before a lesson is looked for (default 3). */
  lessonMinToolCalls?: number
  /** Most episodic memories that come up by themselves; the tidy sets the least important beyond it aside (default 5000). */
  maxEpisodes?: number
}

/** What one memory tidy removed. */
export interface TidyMemoryResult {
  /** Exact duplicates merged into the copy kept, and playbooks for the same job merged into the better one. */
  readonly mergedDuplicates: number
  /** Stale or excess memories set aside. */
  readonly droppedStale: number
  /** Episodic memories that are not set aside. */
  readonly remaining: number
}

/** One persisted episodic memory record. */
export interface EpisodicMemory {
  /** Stable unique identifier for this episodic fact. */
  readonly id: string
  /** Concise fact or observation text indexed by FTS5. */
  readonly content: string
  /** Normalized keyword tags associated with the fact. */
  readonly tags: readonly string[]
  /** Logical scope or workspace identifier (defaults to `"global"`). */
  readonly scope: string
  /** Originating Session identifier, when known. */
  readonly sessionId?: string
  /** Priority weight from `0` to `1` used for ranking and digest selection. */
  readonly importance: number
  /** Optional persisted embedding vector when vector scoring is used. */
  readonly embedding?: readonly number[]
  /** Unix epoch milliseconds when the record was first created. */
  readonly createdAt: number
  /** Unix epoch milliseconds when the record was last updated. */
  readonly updatedAt: number
  /** Unix epoch milliseconds when the record was last recalled. */
  readonly accessedAt: number
  /** Number of times this record has been returned by recall queries. */
  readonly accessCount: number
  /** Unix epoch milliseconds when it was set aside, because it no longer holds or was not needed for long. */
  readonly archivedAt?: number
}

/** Input accepted by `storeEpisode`. */
export interface StoreEpisodeInput {
  /** Optional explicit identifier; a UUID is generated when omitted. */
  readonly id?: string
  /** Non-empty fact or observation text to store. */
  readonly content: string
  /** Optional keyword tags for filtering and FTS5 recall. */
  readonly tags?: readonly string[]
  /** Optional scope or workspace identifier; defaults to `"global"`. */
  readonly scope?: string
  /** Optional Session identifier that produced this memory. */
  readonly sessionId?: string
  /** Optional importance priority from `0` to `1`; defaults to `0.5`. */
  readonly importance?: number
  /** Optional precomputed embedding vector for vector recall mode. */
  readonly embedding?: readonly number[]
}

/** Options controlling episodic recall search and ranking. */
export interface RecallEpisodesOptions {
  /** Maximum number of matching episodes to return (default 10). */
  readonly limit?: number
  /** Restrict recall to episodes matching this scope. */
  readonly scope?: string
  /** Restrict recall to episodes containing every listed tag. */
  readonly tags?: readonly string[]
  /** Minimum importance threshold (inclusive). */
  readonly minImportance?: number
  /** Optional precomputed query embedding vector when vector scoring is enabled. */
  readonly embedding?: readonly number[]
  /** Override whether vector similarity is blended into ranking; defaults to config `vectors`. */
  readonly useVectors?: boolean
  /** Also find facts that were set aside. */
  readonly archived?: boolean
  /** Do not count this as a use of the facts it finds. */
  readonly silent?: boolean
}

/** One ranked episodic recall hit. */
export interface EpisodicRecallHit {
  /** The recalled episodic memory record. */
  readonly memory: EpisodicMemory
  /** Final combined relevance score in `[0, 1]` (higher is more relevant). */
  readonly score: number
  /** Normalized FTS5 BM25 relevance component in `[0, 1]`. */
  readonly ftsScore: number
  /** Optional normalized cosine similarity component in `[0, 1]` when vectors are enabled. */
  readonly vectorScore?: number
}

/** Options controlling episodic compaction and pruning. */
export interface CompactEpisodesOptions {
  /** Maximum number of episodes to retain (evicts lowest-importance, oldest-accessed rows first). */
  readonly maxEntries?: number
  /** Delete episodes whose `accessedAt` timestamp is older than `now - olderThanMs`. */
  readonly olderThanMs?: number
  /** Protect episodes at or above this importance threshold from age-based deletion. */
  readonly minImportance?: number
  /** Restrict compaction to a single scope when provided. */
  readonly scope?: string
  /** Set the facts aside instead of deleting them. */
  readonly archive?: boolean
}

/** Summary returned after compacting episodic memories. */
export interface CompactEpisodesResult {
  /** Number of episodic records removed or set aside. */
  readonly deletedCount: number
  /** Number of episodic records remaining in the targeted scope (or store). */
  readonly remainingCount: number
}

/** One persisted procedural playbook with tracked outcome counters. */
export interface ProceduralPlaybook {
  /** Stable unique identifier for this playbook. */
  readonly id: string
  /** Unique playbook name used for lookup and outcome recording. */
  readonly name: string
  /** Domain or category (for example `"web"`, `"git"`, or `"general"`). */
  readonly domain: string
  /** Condition describing when this playbook should be applied. */
  readonly trigger: string
  /** Ordered procedure steps. */
  readonly steps: readonly string[]
  /** Count of recorded successful applications. */
  readonly successCount: number
  /** Count of recorded failed applications. */
  readonly failureCount: number
  /** Fewest tool calls of a finished task that followed this playbook, once one was measured. */
  readonly bestCalls?: number
  /** Unix epoch milliseconds when an outcome was last recorded, if ever. */
  readonly lastUsedAt?: number
  /** Unix epoch milliseconds when the playbook was created. */
  readonly createdAt: number
  /** Unix epoch milliseconds when the playbook was last updated. */
  readonly updatedAt: number
  /** How near its name and trigger are to the query in meaning, from 0 to about 1, when that could be judged. */
  readonly nearness?: number
}

/** Input accepted by `upsertPlaybook`. */
export interface UpsertPlaybookInput {
  /** Unique playbook name. */
  readonly name: string
  /** Domain or category; defaults to `"general"`. */
  readonly domain?: string
  /** Condition describing when to apply the playbook. */
  readonly trigger: string
  /** Non-empty ordered list of procedure steps. */
  readonly steps: readonly string[]
  /** Keep the failures of the steps before, for a caller that measures its versions itself. */
  readonly keepFailures?: boolean
  /** Set when these steps correct what was found wrong in the old ones, so that their failures no longer hide it. */
  readonly corrects?: boolean
}

/** Filter accepted by `listPlaybooks`. */
export interface PlaybookFilter {
  /** Restrict results to playbooks in this exact domain. */
  readonly domain?: string
  /** Optional query whose telling words are looked for, as whole words, in name, domain, trigger and steps. */
  readonly query?: string
  /** Maximum number of playbooks to return (default 20). */
  readonly limit?: number
  /** Also give lessons that are a little less near in meaning than a match, last, so that a caller sees whether one stands out. */
  readonly rivals?: boolean
}

/** Combined recall response across episodic facts and procedural playbooks. */
export interface MemoryRecallResult {
  /** Matching episodic memories ordered by relevance. */
  readonly episodes: readonly EpisodicRecallHit[]
  /** Matching procedural playbooks ordered by effectiveness and relevance. */
  readonly playbooks: readonly ProceduralPlaybook[]
}
