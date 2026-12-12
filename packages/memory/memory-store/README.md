# `@hackdevcode/dsh-memory-store`

Persistent episodic memory (SQLite FTS5 with optional cosine vector blending) and procedural playbooks with outcome counts, exposed through `ctx.memoryStore`, `memory_store` / `memory_recall` tools, and a fixed once-per-Session system prompt digest.

## Key behaviors

- **Lazy `node:sqlite`**: opens SQLite on first operation so booting the service has zero startup overhead when unused.
- **Episodic FTS5 + optional vectors**: `episodic_memories` syncs into `episodic_memories_fts` via triggers and ranks results with BM25. Vector similarity is disabled by default (`vectors: false`) and blends cosine similarity when enabled with an embedder or caller-supplied embeddings.
- **Procedural playbooks**: unique named playbooks persist `domain`, `trigger`, `steps`, `successCount`, and `failureCount` across restarts.
- **Prompt-cache-safe Session digest**: `getSessionDigest(sessionId)` builds a bounded Markdown snapshot once per Session and keeps it in a bounded cache (512 Sessions) that survives the Session's release for idleness, so a resumed Session reads the same prompt prefix; it is injected through `system-prompt/assemble` without mutating mid-session.
- **Retired lessons**: a playbook whose failures reach its successes plus two leaves the digest, so a lesson that stopped working stops spreading; `memory_recall` still finds it.
- **Learning guidance**: a fixed `# Learning from experience` section (`MEMORY_GUIDANCE_SECTION`, about 200 tokens) tells every agent to recall before complex or familiar work, store a playbook after solving something non-obvious, record outcomes, and store durable facts but never secrets.
- **On by default**: the base bundle mounts it; data stays in `<DSH_HOME>/memory/memory-store.sqlite`.

## Known Limitations and Deferred Work

- **Keyword recall by default** — vector similarity is off (`vectors: false`), so recall matches words through FTS5; a memory phrased with different words can be missed.
- **No secret scanning on store** — the guidance tells agents never to store secrets, but stored text is not checked for them.
- **Digest fixed per Session** — memories stored during a Session reach the prompt only in later Sessions; within the Session, `memory_recall` finds them.
