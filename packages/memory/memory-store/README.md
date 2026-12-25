# `@hackdevcode/dsh-memory-store`

## Summary

Persistent episodic memory (SQLite FTS5 with optional cosine vector blending) and procedural playbooks with outcome counts, exposed through `ctx.memoryStore`, `memory_store` / `memory_recall` tools, and a fixed once-per-Session system prompt digest.

## Key behaviors

- **Lazy `node:sqlite`**: opens SQLite on first operation so booting the service has zero startup overhead when unused.
- **Episodic FTS5 + optional vectors**: `episodic_memories` syncs into `episodic_memories_fts` via triggers and ranks results with BM25. Vector similarity is disabled by default (`vectors: false`) and blends cosine similarity when enabled with an embedder or caller-supplied embeddings.
- **Procedural playbooks**: unique named playbooks persist `domain`, `trigger`, `steps`, `successCount`, and `failureCount` across restarts.
- **Prompt-cache-safe Session digest**: `getSessionDigest(sessionId)` builds a bounded Markdown snapshot once per Session and keeps it in a bounded cache (512 Sessions) that survives the Session's release for idleness, so a resumed Session reads the same prompt prefix; it is injected through `system-prompt/assemble` without mutating mid-session.
- **Retired lessons**: a playbook whose failures reach its successes plus two leaves the digest, so a lesson that stopped working stops spreading; `memory_recall` still finds it.
- **Reflection**: when a conversation has rested for `reflectAfterSeconds` (default 45), or after four finished tasks, one short call to the Session's own model, at its lowest reasoning effort, looks back and keeps what makes later work go better. It takes in turns that completed with at least `lessonMinToolCalls` tool calls (default 3) and messages that state something lasting ("always", "I prefer", "no, use", "call me"); a conversation with neither costs nothing.
- **Lessons** are stored as playbooks. The call sees the request, the tool calls with typed text and file contents replaced by their length, the messages of failed calls and the answer. What tools returned stays out, so a web page or file cannot plant a lesson, and a lesson that looks like it holds a credential is dropped. Known lessons go along, so the same thing is not written down twice. Lessons about one folder show up only in that folder's Sessions, first in the digest and with their steps. Subagents, and turns whose agent stored something itself, are skipped. `finishLessons()` waits for a reflection under way; `learnFromTasks: false` turns lessons off.
- **Unfinished tasks teach too**: a running task is looked back on after its 6th, 14th, 30th, 70th, 150th and 300th tool call, and once more when it ends or is broken off, so a crash or a stop loses little. What it noted on the way is replaced by what it knows at the end.
- **Preferences** are stored tagged `preference` with importance 0.9. The call also names known facts that a message makes wrong; those are forgotten, so a changed mind leaves no contradiction. `learnPreferences: false` turns them off.
- **Learning guidance**: a fixed `# Learning from experience` section (`MEMORY_GUIDANCE_SECTION`, about 200 tokens) tells every agent to recall before complex or familiar work, store a playbook after solving something non-obvious, record outcomes, and store durable facts but never secrets.
- **On by default**: the base bundle mounts it; data stays in `<DSH_HOME>/memory/memory-store.sqlite`.
- **Scheduled tidy**: Every `tidyIntervalHours` (default 24, first run ten minutes after start; 0 turns it off) the store tidies itself through `tidyMemory()`: exact duplicates in one scope (same text once case and spacing are ignored) merge into the most important, most recently used copy; memories below importance 0.5 not recalled for `staleDays` (default 180) are dropped; and the least important beyond `maxEpisodes` (default 5000) go.

## Model Experience

### Learning guidance system prompt section

#### What the model sees

A fixed `memory:learning-guidance` system prompt section on every Session:

##### Learning guidance

```markdown
# Learning from experience

You keep memory across Sessions with `memory_recall` and `memory_store`. Use it so the next Session starts where
this one learned:

- Before a complex task, or one that looks like earlier work, call `memory_recall` with its key terms.
- After you solve something non-obvious (a failure you had to diagnose, a workaround, a working procedure), store a
  playbook: a precise trigger, the steps that worked, and the pitfalls to avoid.
- After applying a playbook, record its outcome (success or failure), so lessons that stop working are retired.
- Store durable facts the person tells you about themselves, their projects and their preferences, never secrets.
- Learn the person's choices without being asked: when they state a preference or correct how you did something
  (another app, browser, site, music service, folder, wording), store it with importance 0.9 or more, so every new
  Session starts knowing it, and follow it from then on.
- A date, appointment or arrangement of theirs that they mention in passing lasts too: store it with its full date.
- Never search the person's files, calendar or the memory databases for something they did not ask you to look for.
- Keep entries short, specific and verified; do not store guesses.
```

#### Token effect

About 200 tokens on every request.

#### KV Cache effect

The text is fixed, so it stays in the cached prefix.

### Reflection request

#### What the model sees

A separate request (purpose `reflection`), outside the conversation: a fixed system prompt that asks for lessons, lasting facts and facts that are no longer true, and one user message as JSON. The parts about tasks or about what was said are left out when there are none.

##### Reflection request

```markdown
{"folder": "<working directory>", "knownLessons": [{"name": "...", "trigger": "...", "steps": "..."}], "tasks": [{"request": "...", "actions": ["<tool> <arguments> -> ok"], "answer": "..."}], "knownFacts": [{"id": "<8 characters>", "fact": "..."}], "said": ["<message>"]}
```

#### Token effect

One request per conversation that rests, not per task or message: about 550 tokens of instructions plus up to about 7,000 of record, and up to 3,000 of output. The conversation itself does not grow.

#### KV Cache effect

None on the conversation, which this request is not part of.

### Memory digest system prompt section

#### What the model sees

When memories or playbooks exist, a `## Memory Digest` system prompt section built once when the Session starts, capped at `digestMaxChars` (default 3600 characters):

##### Memory digest

```markdown
## Memory Digest
Snapshot fixed at session start; use `memory_recall` for deeper lookups and `memory_store` to save new facts or playbook outcomes.

### The person
Check every answer and action against these, also when the request does not mention them:
- [<tags>] <what always holds: how they want things, what they cannot have, who they are>

### Key Facts
- [<tags>] <fact, up to 220 characters> (scope: <scope>)

### Procedural Playbooks
- **<name>** (<domain>, <n> ok / <n> fail): <trigger, up to 160 characters>
```

#### Token effect

Up to about 900 tokens per request at the default cap; nothing when the store is empty. When not everything fits, playbooks keep up to a third of the room and other facts up to a sixth.

#### KV Cache effect

Built once per Session and cached across idle release, so it never changes mid-Session; a new Session may start with a different digest.

### memory_store and memory_recall schemas

#### What the model sees

The `memory_store` and `memory_recall` tools (see the [generated schemas](../../../docs/tool-catalog.md#hackdevcodedsh-memory-store)); recall returns the matching facts and playbooks as text.

#### Token effect

Two schemas while mounted, plus recall results proportional to the matches returned.

#### KV Cache effect

The schemas are fixed, and results are ordinary tool results appended to history.

### Live talk playbook candidate note

#### What the model sees

After a successful multi-step Live talk task (`live-talk/task-completed`) that does not already match a stored playbook, a staged user-role context note is injected on the Session without starting an extra turn:

##### Playbook candidate note

```markdown
[Playbook candidate] Your previous multi-step Live talk task ("<utterance>"; tools: <toolNames>) succeeded. Following your learning guidance, if this procedure is reusable, store it as a playbook with `memory_store` (kind: "playbook", trigger, steps, pitfalls). When it was a fixed series of desktop steps, also save them with `desktop_playbook` so the next request replays them in one call.
```

#### Token effect

About 45 tokens once on the next turn after a novel multi-step Live talk task; nothing for ordinary text chats or already-stored playbooks.

#### KV Cache effect

Appended as a staged user-role message on the next turn (`agent.inject`), so the cached system-prompt prefix is never invalidated.

## Known Limitations and Deferred Work

- **Keyword recall by default** — vector similarity is off (`vectors: false`), so recall matches words through FTS5; a memory phrased with different words can be missed.
- **No secret scanning on store** — the guidance tells agents never to store secrets, but stored text is not checked for them.
- **Digest fixed per Session** — memories stored during a Session reach the prompt only in later Sessions; within the Session, `memory_recall` finds them.
