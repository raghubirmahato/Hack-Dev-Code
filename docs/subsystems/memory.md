# Memory and self-improvement

The services and events this area of Hack Dev Code adds to the Cordis context, generated from the source by `pnpm run gen-cordis-catalog`. The packages themselves are described in their own READMEs under `packages/`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxfeedbackminer--feedbackminerservice"></a>

### `ctx.feedbackMiner` — `FeedbackMinerService`

Cordis service that mines thumbs-down feedback, undo forks, and clusters of recurring tool errors into persisted proposal cards with evidence for human approval or rejection.

```ts cordis-catalog
/**
 * Ingest a thumbs-down user feedback signal and create or enrich a pending proposal card.
 * @param signal - negative user rating details.
 * @returns stored signal id and the created or updated proposal card.
 */
ingestThumbsDown(signal: ThumbsDownSignal): Promise<IngestSignalResult>

/**
 * Ingest an undo/fork signal and create or enrich a pending proposal card.
 * @param signal - undone or forked turn details.
 * @returns stored signal id and the created or updated proposal card.
 */
ingestUndoFork(signal: UndoForkSignal): Promise<IngestSignalResult>

/**
 * Ingest a tool error signal and cluster matching failures by `(tool, normalizedSignature)`.
 * A proposal card is created only once the active cluster reaches `minErrorClusterSize`,
 * carrying every clustered failure as evidence.
 * @param signal - tool execution failure details.
 * @returns stored signal id plus the proposal card once the cluster meets threshold.
 */
ingestToolError(signal: ToolErrorSignal): Promise<IngestSignalResult>

/**
 * The known-pitfalls section for one Session: the open proposals with the most evidence, computed once per Session.
 * @param sessionId - Session the section belongs to.
 * @returns the fixed Markdown section, or an empty string when nothing recurs.
 */
async getSessionPitfalls(sessionId: string): Promise<string>

/**
 * List persisted proposal cards matching optional status, kind, domain, and limit filters.
 * @param filter - optional filtering criteria.
 * @returns proposal cards ordered by most recently updated first.
 */
async listProposals(filter: ProposalFilter = {}): Promise<ProposalCard[]>

/**
 * Retrieve a single proposal card by identifier.
 * @param id - proposal card identifier.
 * @returns the proposal card, or `undefined` if not found.
 */
async getProposal(id: string): Promise<ProposalCard | undefined>

/**
 * Approve a pending proposal card with an optional reviewer note.
 * @param id - proposal card identifier.
 * @param note - optional approval comment recorded on the card.
 * @returns the updated proposal card with `status: "approved"`.
 */
approveProposal(id: string, note?: string): Promise<ProposalCard>

/**
 * Reject a pending proposal card with an optional reviewer note.
 * @param id - proposal card identifier.
 * @param note - optional rejection rationale recorded on the card.
 * @returns the updated proposal card with `status: "rejected"`.
 */
rejectProposal(id: string, note?: string): Promise<ProposalCard>

/**
 * Wait until all queued signal ingests and proposal decisions have settled in SQLite.
 * @returns resolves once the serialized write queue drains.
 */
async flush(): Promise<void>

/**
 * Close the underlying SQLite connection, if open, and invalidate any in-flight open.
 */
close(): void
```

Source: [`packages/memory/feedback-miner/src/index.ts`](../../packages/memory/feedback-miner/src/index.ts)

<a id="ctxlearningcontroller--learningcontroller"></a>

### `ctx.learningController` — `LearningController`

Host service backing the `ctx.remote.learning` namespace.

```ts cordis-catalog
/**
 * Read open known pitfalls (pending proposals) and stored procedural playbooks.
 * @returns current pitfalls, playbooks, and availability flags for each backing store.
 */
@Remote('list') async list(): Promise<LearningOverview>

/**
 * Mark an open known pitfall proposal as resolved (approved), removing it from open pitfalls.
 * @param request - proposal id and optional resolution note.
 * @returns the updated proposal status.
 */
@Remote('resolveProposal') async resolveProposal(request: LearningProposalDecisionRequest): Promise<LearningProposalDecisionValue>

/**
 * Dismiss an open known pitfall proposal (rejected), removing it from open pitfalls.
 * @param request - proposal id and optional dismissal note.
 * @returns the updated proposal status.
 */
@Remote('dismissProposal') async dismissProposal(request: LearningProposalDecisionRequest): Promise<LearningProposalDecisionValue>

/**
 * Permanently delete a stored procedural playbook by unique name.
 * @param request - playbook name to delete.
 * @returns deletion result.
 */
@Remote('deletePlaybook') async deletePlaybook(request: LearningDeletePlaybookRequest): Promise<LearningDeletePlaybookValue>
```

Source: [`packages/client/ui-settings-learning/src/index.ts`](../../packages/client/ui-settings-learning/src/index.ts)

<a id="ctxmemorystore--memorystoreservice"></a>

### `ctx.memoryStore` — `MemoryStoreService`

Cordis service owning persistent episodic memories (SQLite FTS5 + optional vectors), procedural playbooks with success/failure tracking, model-facing memory tools, and a fixed once-per-Session prompt digest that preserves LLM KV prompt caching.

```ts cordis-catalog
/**
 * Offer a completed multi-step Live talk task as a playbook candidate on its live Agent, skipping tasks that
 * already match a stored playbook or were already offered in that Session. Stages the note via `agent.inject()`
 * so it does not open an extra turn or mutate the system prompt.
 * @param raw - `live-talk/task-completed` event payload.
 * @returns the staged candidate offer, or `undefined` when ignored or deduplicated.
 */
async offerPlaybookCandidate(raw: unknown): Promise<PlaybookCandidateOffer | undefined>

/**
 * Configure or clear the optional runtime embedder used when vector recall is enabled.
 * @param embedder - embedding callback, or `undefined` to unset.
 */
setEmbedder(embedder: MemoryEmbedder | undefined): void

/**
 * Store or update an episodic memory indexed in SQLite FTS5.
 * When `vectors` is enabled and no explicit `embedding` is provided, calls the
 * configured embedder if present.
 * @param input - fact content, optional tags, scope, sessionId, importance, and embedding.
 * @returns the persisted episodic memory record.
 */
async storeEpisode(input: StoreEpisodeInput): Promise<EpisodicMemory>

/**
 * Search episodic memories via SQLite FTS5 BM25 ranking, optionally blended with
 * cosine similarity when vector mode is enabled.
 * @param query - search phrase or keywords.
 * @param options - result limit, scope/tag/importance filters, and optional vector override.
 * @returns ranked episodic recall hits ordered by descending score.
 */
async recallEpisodes(query: string, options: RecallEpisodesOptions = {}): Promise<EpisodicRecallHit[]>

/**
 * Delete one episodic memory by identifier.
 * @param id - episodic memory identifier.
 * @returns `true` if a row was deleted, `false` if no matching row existed.
 */
async deleteEpisode(id: string): Promise<boolean>

/**
 * Prune old or excess low-importance episodic memories while keeping the FTS5 index synchronized.
 * @param options - retention limits (`maxEntries`, `olderThanMs`, `minImportance`, `scope`).
 * @returns counts of deleted and remaining episodic records.
 */
async compactEpisodes(options: CompactEpisodesOptions = {}): Promise<CompactEpisodesResult>

/**
 * Create or update a procedural playbook keyed by unique `name`.
 * Updating an existing playbook preserves its historical `successCount`, `failureCount`, and `createdAt`.
 * @param input - playbook name, optional domain, trigger condition, and procedure steps.
 * @returns the persisted procedural playbook.
 */
async upsertPlaybook(input: UpsertPlaybookInput): Promise<ProceduralPlaybook>

/**
 * Look up a single procedural playbook by unique `name`.
 * @param name - playbook identifier.
 * @returns the matching playbook, or `undefined` if none exists.
 */
async getPlaybook(name: string): Promise<ProceduralPlaybook | undefined>

/**
 * List procedural playbooks filtered by domain and/or query terms, ordered by
 * relevance and net outcome effectiveness (`successCount - failureCount`).
 * @param filter - optional domain, query, and limit constraints.
 * @returns matching procedural playbooks.
 */
async listPlaybooks(filter: PlaybookFilter = {}): Promise<ProceduralPlaybook[]>

/**
 * Increment `successCount` or `failureCount` for an existing procedural playbook.
 * @param name - unique playbook name.
 * @param succeeded - `true` to increment `successCount`, `false` to increment `failureCount`.
 * @returns the updated procedural playbook.
 */
async recordPlaybookOutcome(name: string, succeeded: boolean): Promise<ProceduralPlaybook>

/**
 * Delete a procedural playbook by unique `name`.
 * @param name - playbook identifier.
 * @returns `true` if deleted, `false` if no matching playbook existed.
 */
async deletePlaybook(name: string): Promise<boolean>

/**
 * Search both episodic memories and procedural playbooks in one call.
 * @param query - search phrase or keywords.
 * @param options - optional limit, scope, domain, and vector settings.
 * @returns combined episodic hits and matching procedural playbooks.
 */
async recall( query: string, options: RecallEpisodesOptions & { readonly domain?: string } = {}, ): Promise<MemoryRecallResult>

/**
 * Compute and cache a deterministic, bounded Markdown digest for `sessionId` ONCE.
 * Subsequent calls for the same `sessionId` return the cached string verbatim so
 * mid-session writes never mutate the system prompt or invalidate LLM KV caches.
 * @param sessionId - Session identifier keying the cached digest.
 * @returns fixed Markdown digest for that Session (empty string when memory is empty at Session start).
 */
async getSessionDigest(sessionId: string): Promise<string>

/**
 * Close the underlying SQLite connection, if open, and invalidate any in-flight open.
 */
close(): void
```

Source: [`packages/memory/memory-store/src/index.ts`](../../packages/memory/memory-store/src/index.ts)

<a id="ctxselfimprove--selfimproveservice"></a>

### `ctx.selfImprove` — `SelfImproveService`

Cordis Host service exposing the sandboxed self-improvement runner (`ctx.selfImprove`).

```ts cordis-catalog
/**
 * Validate a candidate edit path against the self-improvement sandbox policy.
 * @param relativePath - repository-relative path to verify.
 * @returns canonical POSIX relative path when allowed.
 */
assertAllowedPath(relativePath: string): string

/**
 * Classify a proposal's touched paths into `'data'` or `'review-only'`.
 * @param paths - repository-relative paths touched by the proposal.
 * @returns `'data'` if every path is a recognized data artifact; `'review-only'` otherwise.
 */
classifyProposalKind(paths: readonly string[]): ChangeCategory

/**
 * Run a self-improvement proposal inside an isolated worktree under sandbox and eval limits.
 * @param proposal - candidate file edits and/or transactional data mutation.
 * @param evalRunner - injectable evaluation callback executed against the isolated worktree.
 * @returns terminal outcome (`review-branch-created`, `applied`, or `rolled-back`).
 */
run<T = unknown>( proposal: SelfImproveProposal<T>, evalRunner: EvalRunner, ): Promise<SelfImproveResult>

/**
 * Evaluate a standalone transactional data-store mutation (such as website playbooks)
 * with automatic snapshot rollback on failure or regression.
 * @param options - proposal metadata, snapshot/apply/restore hooks, and evaluation callback.
 * @returns `{ status: 'applied', ... }` or `{ status: 'rolled-back', ... }`.
 */
evaluateDataMutation<T>(options: EvaluateDataMutationOptions<T>): Promise<DataMutationEvalResult>
```

Source: [`packages/memory/self-improve/src/index.ts`](../../packages/memory/self-improve/src/index.ts)

<a id="ctxwebsiteplaybooks--websiteplaybooksservice"></a>

### `ctx.websitePlaybooks` — `WebsitePlaybooksService`

Cordis Host service managing self-improving per-domain website playbooks on top of `ctx.memoryStore`, `ctx.feedbackMiner`, and `ctx.selfImprove`.

```ts cordis-catalog
/**
 * Create or update a per-domain website playbook in `ctx.memoryStore`.
 * @param input - domain, title, ordered steps, and optional explicit version.
 * @returns the persisted website playbook.
 */
async savePlaybook(input: SaveWebsitePlaybookInput): Promise<WebsitePlaybook>

/**
 * Look up the active website playbook for a domain.
 * @param domain - website hostname or URL.
 * @returns the active website playbook, or `undefined` if none exists.
 */
async getPlaybook(domain: string): Promise<WebsitePlaybook | undefined>

/**
 * List persisted website playbooks, optionally restricted to one domain.
 * @param domain - optional domain filter.
 * @returns active website playbooks ordered by effectiveness in `memoryStore`.
 */
async listPlaybooks(domain?: string): Promise<WebsitePlaybook[]>

/**
 * Record a website interaction outcome: updates `successCount`/`failureCount` in
 * `ctx.memoryStore` and feeds failures into `ctx.feedbackMiner` to produce a pending
 * website playbook update proposal with evidence.
 * @param input - domain, outcome flag, sessionId, and failure/patch details.
 * @returns updated playbook (if present) and any mined signal/proposal.
 */
async recordSiteOutcome(input: RecordSiteOutcomeInput): Promise<RecordSiteOutcomeResult>

/**
 * List pending website playbook proposals ready for one-click review.
 * @param domain - optional website domain filter.
 * @returns pending website playbook proposals enriched with current and proposed steps.
 */
async listPendingProposals(domain?: string): Promise<WebsitePlaybookProposal[]>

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
acceptProposal( proposalId: string, evalRunner: WebsitePlaybookEvalRunner = defaultEvalRunner, ): Promise<AcceptWebsitePlaybookResult>

/**
 * Reject a pending website playbook proposal without modifying the active playbook.
 * @param proposalId - pending `feedbackMiner` proposal card identifier.
 * @param note - optional reviewer rejection note.
 * @returns the rejected website playbook proposal view.
 */
async rejectProposal(proposalId: string, note?: string): Promise<WebsitePlaybookProposal>
```

Source: [`packages/memory/website-playbooks/src/index.ts`](../../packages/memory/website-playbooks/src/index.ts)
<!-- END GENERATED cordis-surface -->
