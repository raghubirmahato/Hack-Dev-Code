# `@hackdevcode/dsh-memory-store`

Persistent episodic memory (SQLite FTS5 with optional cosine vector blending) and procedural playbooks with outcome counts, exposed through `ctx.memoryStore`, `memory_store` / `memory_recall` tools, and a fixed once-per-Session system prompt digest.

## Key behaviors

- **Lazy `node:sqlite`**: opens SQLite on first operation so booting the service has zero startup overhead when unused.
- **Episodic FTS5 + optional vectors**: `episodic_memories` syncs into `episodic_memories_fts` via triggers and ranks results with BM25. Vector similarity is disabled by default (`vectors: false`) and blends cosine similarity when enabled with an embedder or caller-supplied embeddings.
- **Procedural playbooks**: unique named playbooks persist `domain`, `trigger`, `steps`, `successCount`, and `failureCount` across restarts.
- **Prompt-cache-safe Session digest**: `getSessionDigest(sessionId)` builds a bounded Markdown snapshot once per Session and caches it in memory for that Session's lifetime, injecting it through `system-prompt/assemble` without mutating mid-session.
