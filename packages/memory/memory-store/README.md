# `@hackdevcode/dsh-memory-store`

## Summary

Persistent episodic memory (SQLite FTS5 with optional cosine vector blending) and procedural playbooks with outcome counts, exposed through `ctx.memoryStore`, `memory_store` / `memory_recall` tools, and a fixed once-per-Session system prompt digest.

## Key behaviors

- **Lazy `node:sqlite`**: opens SQLite on first operation so booting the service has zero startup overhead when unused.
- **Episodic FTS5 + optional vectors**: `episodic_memories` syncs into `episodic_memories_fts` via triggers and ranks results with BM25. Vector similarity is disabled by default (`vectors: false`) and blends cosine similarity when enabled with an embedder or caller-supplied embeddings.
- **Procedural playbooks**: unique named playbooks persist `domain`, `trigger`, `steps`, `successCount`, and `failureCount` across restarts.
- **Prompt-cache-safe Session digest**: `getSessionDigest(sessionId)` builds a bounded Markdown snapshot once per Session and keeps it in a bounded cache (512 Sessions) that survives the Session's release for idleness, so a resumed Session reads the same prompt prefix; it is injected through `system-prompt/assemble` without mutating mid-session.
- **Retired lessons**: a playbook whose failures reach its successes plus two leaves the digest, so a lesson that stopped working stops spreading; `memory_recall` still finds it.
- **One playbook per job**: a new playbook that names nearly the same windows, controls, paths and switches as a known one of its domain brings that one up to date instead of standing beside it, and the daily tidy merges older duplicates into the one that worked best.
- **Reflection**: when a conversation has rested for `reflectAfterSeconds` (default 45), or after four finished tasks, one short call to the Session's own model, at its lowest reasoning effort, looks back and keeps what makes later work go better. It takes in turns that completed with at least `lessonMinToolCalls` tool calls (default 3) and messages that state something lasting ("always", "I prefer", "no, use", "call me", and clear forms of the same in Nepali and Hindi, in Latin letters or Devanagari); a conversation with neither costs nothing. An automatic goal round and a scheduled run count as tasks like a person's request; when one starts, something lasting that the person said before is looked back on at once instead of after the night's work. What still waits for it is kept in the memory database, without what looks like a password, so a quit, a crash or a lost connection does not lose it: it is taken up a minute after the next start or ten minutes later, then after an hour, six hours and every day, for a week at most.
- **Lessons** are stored as playbooks. The call sees the request (of a goal round only its objective, of a scheduled run only the stored prompts, never what an automation source reported), the tool calls with typed text and file contents replaced by their length, the messages of failed calls and the answer. What tools returned stays out, so a web page or file cannot plant a lesson, and a lesson that looks like it holds a credential is dropped. Known lessons go along, so the same thing is not written down twice. Lessons about one folder show up only in that folder's Sessions, first in the digest and with their steps. Turns whose agent stored a playbook itself are skipped, and of subagents only tasks of 12 tool calls or more are looked back on; other calls of the memory tools are neither shown nor counted. A lesson of the same folder, or a general one, that the agent recorded as failed goes along as `failedLessons` and may be replaced whatever its best run was. `finishLessons()` waits for a reflection under way; `learnFromTasks: false` turns lessons off. A lesson never replaces one of another folder that has the same name: it is stored under a name with the folder's name behind it. When its steps are corrected, the failures of the old ones no longer hide it.
- **Joined calls**: desktop calls that stand next to each other in the steps of a lesson become one `desktop_sequence` of at most 30 steps and 1,800 characters, with a wait for each new window and one look at the end instead of a list or read after every call. The steps stay as written where a call goes by index, handle or coordinates, cannot be read, needs a value that only a look tells, or may act in the wrong window; where the words around it hold a condition or a warning; and around whatever deletes, sends, overwrites or confirms. A call that saves ends there, so that a question about replacing a file is seen. A call that is too long is split between its steps. Playbooks that the agent stores itself are not changed.
- **Unfinished tasks teach too**: a running task is looked back on after its 6th, 14th, 30th, 70th, 150th and 300th tool call, and once more when it ends or is broken off, so a crash or a stop loses little. What it noted on the way is replaced by what it knows at the end.
- **Playbook search** goes by whole words without filler words, common English endings aside; a word in the name or trigger counts twice as much as one in the steps, argument keys and tool names of spelled-out calls do not count, and the very name comes first. While a `MeaningReader` is set, a playbook whose name and trigger are near to the query in meaning is found without a shared word.
- **Dates** of something that is over after a day carry a tag `until:YYYY-MM-DD` (the `until` parameter of `memory_store`, or `until` in a reflection). They stand under "Key Facts", never among what always holds, and once the day has passed they leave the digest and the related facts of a recall. Nothing is deleted: `memory_recall` still finds them, and the same fact told again loses a day that has passed.
- **Preferences** are stored tagged `preference` with importance 0.9. The call also sees up to 120 known facts in 12,000 characters (the nearest to what was said, then the latest preferences and coming dates, then others about the person, each cut at 300 characters) and names those that a message makes wrong; those are set aside, so a changed mind leaves no contradiction. Only what the person asks to forget is deleted. What was said beside a task that is looked back on goes along too. `learnPreferences: false` turns them off.
- **Learning guidance**: a fixed `# Learning from experience` section (`MEMORY_GUIDANCE_SECTION`, about 600 tokens) tells every agent to recall before complex or familiar work, store a playbook after solving something non-obvious, record outcomes, and store durable facts but never secrets.
- **On by default**: the base bundle mounts it; data stays in `<DSH_HOME>/memory/memory-store.sqlite`.
- **Scheduled tidy**: Every `tidyIntervalHours` (default 24, first run ten minutes after start; 0 turns it off) the store tidies itself through `tidyMemory()`: exact duplicates in one scope (same text once case and spacing are ignored) merge into the most important, most recently used copy; memories below importance 0.5 not recalled for `staleDays` (default 180), and the least important beyond `maxEpisodes` (default 5000), are set aside.
- **Facts set aside** keep their row with `archived_at`. They leave the digest and everything that comes up by itself; `memory_recall` still finds them and says so, and the same sentence told again brings them back. Nothing but exact copies is deleted without being asked.
- **Copies**: before each tidy the store writes a checked copy to `memory/backups/memory-store-YYYY-MM-DD.sqlite`, at most one a day; the latest three stay, and one for each of four earlier weeks. When SQLite meets damage in the memory file, every row that can still be read is carried into a new file and the newest good copy fills the gaps; a file that cannot be opened at all is replaced by that copy. The damaged file is kept beside as `.damaged-<time>`. This happens once per process, under a lock that other processes respect; where the file cannot be exchanged (Windows, while another process has it open), it stays in use. `forget()` first makes a copy without the text and then removes every older copy, set-aside damaged file and leftover draft; what cannot be removed at once goes with the next copy.
- **Taking it along**: `exportLearned()` gives all facts, set-aside ones too, and lessons as plain data, and `importLearned()` adds what is not known yet. A lesson of the same name is replaced only by a newer one.
- **A look back that fails**, or whose answer is no usable JSON, waits and is tried again after 1, 6 and 24 hours with more room, on the model used last when it belongs to the same provider as the conversation (what was said to one provider is never sent to another), up to eight times; one that was never tried does not get too old.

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
- When a playbook holds a ready call, such as a `desktop_sequence`, make that call as a whole with this task's values
  instead of its steps one by one, and look only at what it reports.
- When a playbook works, that is counted for you. When following one fails, record it with `memory_store` kind
  `outcome`, so lessons that stop working are retired.
- Store durable facts the person tells you about themselves, their projects and their preferences, never secrets.
  A message that only tells you something asks for no work: store it if it lasts, answer in a sentence, and do not
  search the computer about it.
- People also write Nepali and Hindi in Latin letters, where a short ending says NOT: Nepali "-nna", "-dina", "-ina",
  "chaina", "hunna" and Hindi "nahin", "mat". "ma masu khanna" means "I do NOT eat meat", while "ma masu khanchhu"
  means "I eat meat". Read such a sentence twice before you act on it or store it.
- When something the person says makes a stored fact wrong, store the new fact with the old one's id in `ids`.
- When the person asks you to forget something, find it with `memory_recall`, remove it with `memory_store` kind
  `forget`, and say so without repeating it. Never edit the memory files yourself.
- For a question about the person, their people, things or arrangements, call `memory_recall` first and nothing beside
  it: one call finds a fact in any wording. When it returns nothing, the fact is not stored; search files only when one
  is likely to hold it, otherwise say that you do not know.
- Learn the person's choices without being asked: when they state a preference or correct how you did something
  (another app, browser, site, music service, folder, wording), store it with importance 0.9 or more, so every new
  Session starts knowing it, and follow it from then on.
- A date, appointment or arrangement of theirs that they mention in passing lasts too: store it with its full date, and
  with its last day in `until` when it is over then. Yearly dates such as birthdays get no `until`.
- Never search the person's files, calendar or the memory databases for something they did not ask you to look for.
- Keep entries short, specific and verified; do not store guesses.
```

#### Token effect

About 600 tokens on every request.

#### KV Cache effect

The text is fixed, so it stays in the cached prefix.

### Reflection request

#### What the model sees

A separate request (purpose `reflection`), outside the conversation: a fixed system prompt that asks for lessons, lasting facts and facts that are no longer true, and one user message as JSON. The parts about tasks or about what was said are left out when there are none.

##### Reflection request

```markdown
{"folder": "<working directory>", "knownLessons": [{"name": "...", "trigger": "...", "steps": "..."}], "tasks": [{"request": "...", "actions": ["<tool> <arguments> -> ok"], "answer": "...", "calls": 4, "failedLessons": ["<name>"]}], "today": "<date>", "knownFacts": [{"id": "<8 characters>", "fact": "..."}], "said": ["<message>"]}
```

#### Token effect

One request per conversation that rests, not per task or message: about 1,000 tokens of instructions plus up to about 7,000 of record, and up to 3,000 of output. The conversation itself does not grow.

#### KV Cache effect

None on the conversation, which this request is not part of.

### Memory digest system prompt section

#### What the model sees

When memories or playbooks exist, a `## Memory Digest` system prompt section built once when the Session starts, capped at `digestMaxChars` (default 3600 characters):

##### Memory digest

```markdown
## Memory Digest
Snapshot fixed at session start; use `memory_recall` for deeper lookups and `memory_store` to save new facts. A playbook that works is counted by itself; record only one that failed.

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

The `memory_store` and `memory_recall` tools (see the [generated schemas](../../../docs/tool-catalog.md#hackdevcodedsh-memory-store)); recall returns the matching facts and playbooks as text: the first three playbooks with their steps, the others with name and trigger, and a line saying that a recall by name shows the steps.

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
