# Memory and self-improvement

The services and events this area of Hack Dev Code adds to the Cordis context, generated from the source by `pnpm run gen-cordis-catalog`. The packages themselves are described in their own READMEs under `packages/`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbrain--brainservice"></a>

### `ctx.brain` — `BrainService`

Host service behind `ctx.brain`.

```ts cordis-catalog
/**
 * What a request brings to mind, as text for the model.
 * @param session - the Session; what it was shown before is left out.
 * @param cue - the request.
 * @returns the text, empty when nothing fits well enough.
 */
async bringToMind(session: Session, cue: string): Promise<string>

/**
 * Remember that passages were looked up on purpose, so an answer that draws on them strengthens them.
 * @param session - the Session.
 * @param hits - the passages.
 */
consider(session: Session, hits: readonly Recalled[]): void

/**
 * Count a lookup for the running request.
 * @param session - the Session.
 * @returns how many there were, this one included.
 */
countLook(session: Session): number

/**
 * Study a file or address.
 * @param source - path or address.
 * @param exec - the calling tool execution.
 * @param options - a title of the person's choice, and whether a large source gets notes too.
 * @returns what was learned.
 */
async study(source: string, exec: ToolExecution, options: { title?: string; deep?: boolean } = {}): Promise<StudyResult>

/**
 * Wait for the notes being taken, for a process about to end.
 * @param timeoutMs - longest wait.
 */
async finishNotes(timeoutMs: number): Promise<void>

/**
 * Recall by several wordings of one question; a passage found by more than one counts more.
 * @param questions - the wordings.
 * @param limit - most passages.
 * @param sourceId - only this source.
 * @returns passages, the best first.
 */
async recall(questions: readonly string[], limit: number, sourceId?: string): Promise<Recalled[]>
```

Types: [Session](session.md) · [ToolExecution](tools.md)

Source: [`packages/memory/brain/src/index.ts`](../../packages/memory/brain/src/index.ts)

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
 * Remember a failed call until the same tool works in this Session, and look up what ended this failure before.
 * @param signal - the failure.
 * @param args - the failed call's arguments, kept in memory only.
 * @returns the change that has ended this failure before, or undefined when none is established.
 */
async noteFailure(signal: ToolErrorSignal, args: unknown): Promise<string | undefined>

/**
 * Record the change of arguments that ended this Session's last failure of a tool.
 * @param sessionId - Session the call belongs to.
 * @param tool - the tool that just worked.
 * @param args - the arguments that worked.
 * @returns how many calls of the tool failed before it, 0 when none did lately.
 */
async noteRecovery(sessionId: string, tool: string, args: unknown): Promise<number>

/**
 * The change that ended a failure most often, once it did so repeatedly and more often than it failed.
 * @param fingerprint - the failure.
 * @returns the change in words, or undefined.
 */
async learnedFix(fingerprint: string): Promise<string | undefined>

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
 * Read open known pitfalls (pending proposals), stored playbooks, aggregated experience
 * metrics cards, and pending website playbook proposals.
 * @returns current pitfalls, playbooks, metrics, proposals, and availability flags for each backing store.
 */
@Remote('list') async list(): Promise<LearningOverview>

/**
 * Forget one thing remembered about the person, for good and in every backup copy.
 * @param request - the fact's id.
 * @returns whether it was still there.
 * @throws {RemoteError} `learning/unavailable` without a memory store; `learning/action-failed` otherwise.
 */
@Remote('forgetFact') async forgetFact(request: LearningForgetFactRequest): Promise<LearningForgetFactValue>

/**
 * Save everything learned (facts, lessons and studied sources) to one file in the person's Downloads folder.
 * @returns the file and how much it holds.
 * @throws {RemoteError} `learning/unavailable` without a memory store; `learning/action-failed` otherwise.
 */
@Remote('saveAll') async saveAll(): Promise<LearningSaveValue>

/**
 * Add what a saved file holds and is not known here; nothing known here is lost.
 * @param request - the file's path.
 * @returns how much was new.
 * @throws {RemoteError} `learning/unavailable` without a memory store; `learning/action-failed` for a file that cannot be used.
 */
@Remote('bringIn') async bringIn(request: LearningBringInRequest): Promise<LearningBringInValue>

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
 * Forget one learned Live voice preference value so future Live talk Sessions no longer apply it.
 * @param request - preference family and exact value to forget.
 * @returns whether a stored preference row was removed.
 * @throws {RemoteError} `learning/unavailable` when website playbooks are not mounted; a mapped action failure otherwise.
 */
@Remote('deleteVoicePreference') async deleteVoicePreference(request: LearningDeleteVoicePreferenceRequest): Promise<LearningDeleteVoicePreferenceValue>

/**
 * Inspect one website playbook domain: active playbook, version history, and per-key metrics.
 * @param request - normalized or raw domain to inspect.
 * @returns inspection detail with typed view projections.
 */
@Remote('inspectPlaybook') async inspectPlaybook(request: LearningInspectPlaybookRequest): Promise<LearningPlaybookInspection>

/**
 * Accept one pending website playbook proposal through the staged eval gate; a passing
 * evaluation promotes the new version atomically and a regression leaves the live version intact.
 * @param request - pending proposal card identifier.
 * @returns applied or rolled-back outcome with optional rollback reason.
 */
@Remote('approvePlaybookProposal') async approvePlaybookProposal(request: LearningApprovePlaybookProposalRequest): Promise<LearningApprovePlaybookProposalValue>

/**
 * Roll back one website playbook to a prior version through the staged eval gate.
 * @param request - domain, optional target version, and optional reason.
 * @returns applied or rolled-back restore outcome.
 */
@Remote('rollbackPlaybook') async rollbackPlaybook(request: LearningRollbackPlaybookRequest): Promise<LearningRollbackPlaybookValue>

/**
 * Permanently delete a stored procedural playbook by unique name. Website playbooks owned
 * by `ctx.websitePlaybooks` also drop their version history; plain memory playbooks are deleted
 * from `ctx.memoryStore`.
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
 * Wait for lessons that are being written, for a run that ends right after its answer: closing the Host drops them.
 * @param timeoutMs - longest wait.
 */
async finishLessons(timeoutMs: number = 60_000): Promise<void>

/**
 * Configure or clear the optional runtime embedder used when vector recall is enabled.
 * @param embedder - embedding callback, or `undefined` to unset.
 */
setEmbedder(embedder: MemoryEmbedder | undefined): void

/**
 * Let memories be found by what they mean, not only by the words they share with a request.
 * @param reader - judges nearness in meaning, or `undefined` to go by words alone.
 */
setMeaning(reader: MeaningReader | undefined): void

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
 * Every remembered preference, the latest first, also those an agent stored without the tag, and what is still to come.
 * @returns episodic memories tagged as preferences, stored as important as one, or with a last day; none that has passed.
 */
async preferences(): Promise<EpisodicMemory[]>

/**
 * Facts about the person, their people and their things, the most important and latest first, without what has passed.
 * @param limit - most facts.
 * @param except - ids to leave out.
 * @returns the facts.
 */
async aboutPerson(limit: number, except: ReadonlySet<string>): Promise<EpisodicMemory[]>

/**
 * Delete one episodic memory by identifier.
 * @param id - episodic memory identifier.
 * @returns `true` if a row was deleted, `false` if no matching row existed.
 */
async deleteEpisode(id: string): Promise<boolean>

/**
 * Set facts aside: they no longer come up by themselves, a search that asks for them still finds them, and telling
 * one again brings it back.
 * @param ids - ids of facts.
 * @returns how many were set aside.
 */
async archiveEpisodes(ids: readonly string[]): Promise<number>

/**
 * Make today's copy of the memory file, unless there is one.
 * @param again - replace today's copy.
 * @returns the copy's path, or undefined when nothing had to be made.
 */
async backUp(again: boolean = false): Promise<string | undefined>

/**
 * Remove facts and playbooks for good: their text is overwritten in the database file, not only unlisted.
 * @param ids - ids of facts, or names or ids of playbooks.
 * @returns which were removed and which were not stored.
 */
async forget(ids: readonly string[]): Promise<{ removed: string[]; missing: string[] }>

/**
 * Everything the memory holds, as plain data to keep or to take to another computer.
 * @returns facts, set-aside ones too, and lessons.
 */
async exportLearned(): Promise<LearnedMemory>

/**
 * Add what another memory held and this one does not know yet; nothing here is lost or replaced by something older.
 * @param raw - an exported memory, as read from a file.
 * @returns how much was new or newer.
 */
async importLearned(raw: unknown): Promise<BroughtIn>

/**
 * Tidy episodic memory: merge exact duplicates (same scope and the same text once case and spacing are ignored) into
 * the most important, most recently used copy, then set memories aside that are below importance 0.5 and were not
 * recalled for `staleDays`, and the least important beyond `maxEpisodes`. Nothing but copies is deleted.
 * @returns what was merged and set aside.
 */
async tidyMemory(): Promise<TidyMemoryResult>

/**
 * Prune old or excess low-importance episodic memories while keeping the FTS5 index synchronized.
 * @param options - retention limits (`maxEntries`, `olderThanMs`, `minImportance`, `scope`).
 * @returns counts of deleted and remaining episodic records.
 */
async compactEpisodes(options: CompactEpisodesOptions = {}): Promise<CompactEpisodesResult>

/**
 * A playbook under another name that already tells how to do the same job, so it is brought up to date instead of
 * getting a second one beside it.
 * @param input - the playbook about to be stored.
 * @returns the known one that has worked most often, or undefined when the name is known or there is none.
 */
async twinPlaybook(input: UpsertPlaybookInput): Promise<ProceduralPlaybook | undefined>

/**
 * Create or update a procedural playbook keyed by unique `name`.
 * Updating an existing playbook preserves its historical `successCount` and `createdAt`; when its steps say something
 * else than before, the failures of the old ones no longer hide it. A lesson of one folder never replaces the one
 * another folder has under the same name: it gets a name of its own, which the result tells.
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
 * Record what a finished task that followed a playbook cost, so later versions of it can be measured against its best.
 * @param name - playbook identifier.
 * @param calls - tool calls the task took.
 * @param counts - whether this also counts as a success; false when the agent recorded the outcome itself.
 */
async recordPlaybookRun(name: string, calls: number, counts: boolean): Promise<void>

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
 * @param folder - the Session's working directory; its own lessons come first and those of other folders stay out.
 * @returns fixed Markdown digest for that Session (empty string when memory is empty at Session start).
 */
async getSessionDigest(sessionId: string, folder: string = ''): Promise<string>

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
 * Data file edits are evaluated on the isolated copy and committed live through a checksummed
 * crash-recovery journal. A `dataMutation` is staged and evaluated in isolation, then committed
 * live only after evals pass with zero regressions.
 * @param proposal - candidate file edits or transactional data mutation.
 * @param evalRunner - injectable evaluation callback executed against the isolated worktree.
 * @returns terminal outcome (`review-branch-created`, `applied`, or `rolled-back`).
 */
run<T = unknown>( proposal: SelfImproveProposal<T>, evalRunner: EvalRunner, ): Promise<SelfImproveResult>

/**
 * Evaluate a standalone data-store mutation (such as website playbooks) on an isolated
 * staged copy. Live state is untouched during staging and evaluation and changes only when
 * `commit` runs after passing evals with zero regressions and optional verification.
 * Regression or throw discards the staged candidate without modifying live state.
 * @param options - proposal metadata, staged stage/apply/commit/discard hooks, and evaluation callback.
 * @returns `{ status: 'applied', ... }` after live commit or `{ status: 'rolled-back', ... }` when the staged candidate was discarded.
 */
evaluateDataMutation<T>(options: EvaluateDataMutationOptions<T>): Promise<DataMutationEvalResult>
```

Source: [`packages/memory/self-improve/src/index.ts`](../../packages/memory/self-improve/src/index.ts)

<a id="ctxwebsiteplaybooks--websiteplaybooksservice"></a>

### `ctx.websitePlaybooks` — `WebsitePlaybooksService`

Cordis Host service managing self-improving per-domain website playbooks on top of `ctx.memoryStore`, `ctx.feedbackMiner`, and `ctx.selfImprove`.

```ts cordis-catalog
/**
 * Create or update a per-domain website playbook in `ctx.memoryStore`, recording a version
 * snapshot in the experience store. If version recording fails, the previous playbook is restored.
 * @param input - domain, title, ordered steps, and optional explicit version.
 * @returns the persisted website playbook.
 */
async savePlaybook(input: SaveWebsitePlaybookInput): Promise<WebsitePlaybook>

/**
 * Look up the active website playbook for a domain.
 * @param domain - website hostname or URL.
 * @returns the active website playbook with derived confidence and latency summary, or `undefined` if none exists.
 */
async getPlaybook(domain: string): Promise<WebsitePlaybook | undefined>

/**
 * List persisted website playbooks, optionally restricted to one domain.
 * @param domain - optional domain filter.
 * @returns active website playbooks ordered by effectiveness in `memoryStore`.
 */
async listPlaybooks(domain?: string): Promise<WebsitePlaybook[]>

/**
 * List Live voice response preferences learned from explicit spoken corrections.
 * @returns learned preferences with evidence counts and confidence, strongest first.
 */
async listVoicePreferences(): Promise<VoicePreference[]>

/**
 * Build fixed prompt guidance for the currently learned Live voice preferences.
 * Live talk snapshots this text when a Session first assembles its prompt so KV cache stability is preserved.
 * @returns model-facing guidance, or undefined when no usable preference is stored.
 */
async voiceGuidance(): Promise<string | undefined>

/**
 * Forget one stored voice preference value, or every value in a family when value is omitted.
 * @param key - preference family.
 * @param value - optional exact value to forget.
 * @returns number of removed preference rows.
 */
async forgetVoicePreference(key: VoicePreferenceKey, value?: string): Promise<number>

/**
 * Record one experience metrics sample (idempotent when `idempotencyKey` is supplied, with
 * latency samples and duplicate keys bounded in SQLite).
 * @param sample - dimension key, outcome, and optional latency/retries/takeover/abort/correction/token cost/error.
 * @returns whether the sample was recorded and the updated summary for its key.
 */
async recordExperienceMetrics(sample: ExperienceMetricSample): Promise<RecordExperienceMetricsResult>

/**
 * Simplified cross-domain experience ingestion for other packages (for example Computer Use).
 * Maps `task` to `taskFamily`, `success` to the sample outcome, and `costTokens` to `tokenCost`.
 * @param input - domain, task, success flag, and optional latency/retries/cost/error/metadata.
 * @returns whether the sample was recorded and the updated summary for its key.
 */
async recordExperience(input: RecordExperienceInput): Promise<RecordExperienceMetricsResult>

/**
 * Read aggregated experience metrics rows matching optional dimension filters.
 * @param filter - dimension filters and bounded row limit.
 * @returns matching metrics summaries ordered by attempts descending.
 */
async readMetrics(filter: ExperienceMetricsFilter = {}): Promise<ExperienceMetricsSummary[]>

/**
 * Aggregate experience metrics matching optional dimension filters into one summary.
 * @param filter - optional dimension filters.
 * @returns combined metrics summary.
 */
async metricsSummary(filter: ExperienceMetricsFilter = {}): Promise<ExperienceMetricsSummary>

/**
 * List recorded version snapshots for one website domain, newest first.
 * @param domain - website hostname or URL.
 * @returns version history entries.
 */
async listPlaybookVersions(domain: string): Promise<WebsitePlaybookVersionEntry[]>

/**
 * Inspect one website domain: active playbook, version history, per-key metrics, and summary.
 * @param domain - website hostname or URL.
 * @returns full inspection view.
 */
async inspectPlaybook(domain: string): Promise<WebsitePlaybookInspection>

/**
 * Delete one website playbook and its version history. Recorded experience metrics are retained.
 * @param domain - website hostname or URL.
 * @returns deletion result with removed version count.
 */
async deletePlaybook(domain: string): Promise<DeleteWebsitePlaybookResult>

/**
 * Deterministically heal a website playbook after repeated failures or an explicit failure signal.
 * Builds a candidate with ordered fallback anchors (supplied fallbacks first, existing anchors,
 * then inferred semantic/text/shortcut/CLI anchors), evaluates it through
 * `ctx.selfImprove.evaluateDataMutation` shadow validation, and atomically promotes it only when
 * the evaluation passes with no regressions; otherwise the previous live version stays active.
 * @param input - domain, optional failed step selector/action, fallback anchors, candidate steps, and reason.
 * @param evalRunner - optional evaluation callback; defaults to deterministic structural/shadow validation.
 * @returns applied or rolled-back healing outcome.
 */
async healPlaybook( input: HealWebsitePlaybookInput, evalRunner: WebsitePlaybookEvalRunner = defaultHealEvalRunner, ): Promise<HealWebsitePlaybookResult>

/**
 * Explicitly rollback a website playbook to a prior version (defaults to the newest version
 * older than the active one) through the staged evaluation gate. The restore is promoted as a
 * new monotonic version with `restoredFromVersion` recorded in version history.
 * @param domain - website hostname or URL.
 * @param options - optional target version and reason.
 * @param evalRunner - optional verification callback; defaults to structural/version validation.
 * @returns applied or rolled-back rollback outcome.
 */
async rollbackPlaybook( domain: string, options: RollbackWebsitePlaybookOptions = {}, evalRunner: WebsitePlaybookEvalRunner = defaultRollbackEvalRunner, ): Promise<RollbackWebsitePlaybookResult>

/**
 * Record a website interaction outcome: stores one experience metrics sample, updates
 * `successCount`/`failureCount` in `ctx.memoryStore`, triggers deterministic auto-rollback
 * when post-promotion metrics degraded, optionally auto-heals on repeated failures, and
 * feeds failures into `ctx.feedbackMiner` to produce a pending website playbook proposal.
 * @param input - domain, outcome flag, sessionId, failure/patch details, and optional metric fields.
 * @returns updated playbook (if present), mined signal/proposal, and any healing/rollback outcome.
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
 * and evaluates a candidate playbook built in memory through `ctx.selfImprove.evaluateDataMutation`.
 * The live `ctx.memoryStore` playbook is untouched during evaluation; only a passing eval with
 * zero regressions commits the new version (a single atomic upsert) and approves the E2 proposal.
 * A regression or thrown evaluation discards the staged candidate, leaving the previous playbook
 * and pending proposal unchanged.
 * @param proposalId - pending `feedbackMiner` proposal card identifier.
 * @param evalRunner - optional site evaluation callback receiving the isolated candidate
 *   and previous playbook; defaults to structural validation.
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
