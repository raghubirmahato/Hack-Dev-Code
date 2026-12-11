# Hack Dev Code: self-improvement, autonomy and smoothness plan

This plan follows [autonomy-plan.md](autonomy-plan.md) M8 and the long-session work of 2026-12-11. It is grounded in what was measured and read on 2026-12-12, not in what the packages claim. Every phase keeps the rules of the autonomy plan: opt-in for anything that could surprise the person, tests next to each package, English only, no secrets, and no change that applies code to itself without review.

## Where things stand

### Self-improvement (RSI)

The pieces exist but do not form a loop:

| Piece | What it does | Gap |
|---|---|---|
| `dsh-memory-store` | `memory_store` and `memory_recall` tools; episodic facts and playbooks with success and failure counts; a digest fixed per Session | Off by default. Nothing tells the agent when to store or recall. The digest keeps playbooks that fail more than they succeed. Its per-Session cache is dropped when a Session is released for idleness, so a resumed Session gets a new digest and loses its prompt cache once. |
| `dsh-feedback-miner` | Records thumbs-down feedback, undo forks and clusters of repeated tool errors as proposals | Off by default. Its proposals reach no person and no agent; only website playbooks read them. |
| `dsh-self-improve` | Applies data changes only when evals pass, rolls back otherwise, and sends code changes to a review branch | Off by default. Nothing calls it except website playbooks. Its protected paths are a code check, not an OS sandbox. |
| `dsh-website-playbooks` | Learns per-site playbooks with one-click acceptance | Off by default. |

So today the agent does not learn from one Session to the next.

### Autonomy

Goals, the daemon, schedules, failover, budgets, the loop breaker and the risk guard are all in place. What limits long unattended work now is learning (the same failure repeats across Sessions) and the loop breaker's stops, which are off everywhere.

### Smoothness (measured)

- Opening a 430-turn Session renders the newest 120 items (about 4,800 DOM nodes, 0.6 s of main-thread work); scrolling back produced no long tasks.
- While a reply streamed into the long Session the page kept a 7 ms median and 17 ms 95th-percentile frame time, with no long tasks during streaming itself; 29 frames over 50 ms and one 1 s stall came while compaction started.
- The Host is idle during turns; its memory grew with every Session opened, which the idle release (2026-12-11) fixed.
- Frame measurements in the built-in browser are only valid while the Claude window is in front: a background page is throttled to one frame per second.

## Phase 1: close the learning loop (this change)

1. **Memory and feedback on by default.** Mount `dsh-memory-store` and `dsh-feedback-miner` in the base bundle. Both keep their data in SQLite under the Hack Dev Code home; nothing leaves the machine except what the agent itself puts in a prompt, which secret redaction still covers.
2. **Tell the agent how to learn.** A fixed `# Learning from experience` section, present whenever the memory tools are: recall before a complex or familiar task, store a playbook (trigger, steps, pitfalls) after solving something non-obvious, record the outcome after applying one, and store durable facts the person states.
3. **Retire what does not work.** The digest leaves out playbooks that failed more often than they succeeded (by two or more), so a bad lesson stops spreading; `memory_recall` still finds them.
4. **Show known pitfalls.** The feedback miner adds a short fixed section per Session listing the most frequent open recurring failures (tool, error, count), so the agent avoids repeating them.
5. **Keep the digest across idle release.** The per-Session digest cache becomes a bounded cache that survives a Session's release, so a resumed Session keeps the same prompt prefix.

Done means: a fact or playbook stored in one Session is in the next Session's prompt; a playbook failing twice more than it succeeds is no longer in it; a seeded recurring tool error appears as a pitfall; each step has a test; a live Web run shows the sections and the tools.

**Status (2026-12-12): done.** Tests cover each step. In a live Web run with local `gemma4:e2b`, Session A stored a preference with `memory_store` and confirmed it with `memory_recall`; Session B's prompt then held the memory digest with that entry, the learning guidance and the unprecedented-tasks section (the 4B model still answered generically, a limit of that model). The pitfalls section stays absent until a failure recurs, as designed.

## Phase 2: measured improvement

1. **Proposal inbox.** Show feedback-miner proposals in Settings with Accept, Reject and evidence, and let an accepted proposal become a playbook through `selfImprove.evaluateDataMutation`.
2. **Eval-gated prompt and playbook changes.** Run the `coding-basic` and `local-model` eval sets before and after a data change; keep it only with no regression, through `dsh-self-improve`.
3. **Loop breaker for unattended runs.** Turn on `stopAt`, edit-revert and repeated-error stops for the `unattended-safe` preset only.
4. **Rendering budget.** A repeatable streaming benchmark (Playwright, window in front) on a long Session, then `content-visibility: auto` for settled chat items if it lowers frame times without breaking scroll anchoring.
5. **Desktop memory.** Measure the Electron renderer over a day of use and release background windows' caches.

**Status (2026-12-12):**

- Item 3 done: `repeat-tool-reminder` takes `stopPresets`; the base bundle stops loops in `unattended-safe` runs (12 identical calls, 4 edit-revert cycles, 6 repeated errors), while interactive Sessions only get reminders.
- Item 1 done on the agent side: the `feedback_proposals` tool lists recurring failures and closes one once it is fixed and stored as a playbook, so it leaves later Sessions' pitfalls. The Settings inbox for people is still open.
- Items 2, 4 and 5 are open: eval-gated changes need model runs to judge, and the streaming benchmark needs the window in front (a background page is throttled to one frame per second).

## Phase 3: code self-improvement under review

1. A scheduled self-review run in a worktree proposes code or prompt changes as a review branch through `SelfImproveRunner`, never applied directly.
2. The protected paths (evals, sandbox, permissions, credentials, audit) are enforced by the OS sandbox of that run, not only by the runner's check.
3. Every accepted change is recorded in the audit log with its eval scores.

**Status (2026-12-12):** item 3 started: every proposal decision is recorded in the audit log as a `feedback_proposal` trust decision when the audit log is mounted. Items 1 and 2 are open; they change how the product edits its own code and need their own review.

## Never

- Applying code, prompt or `AGENTS.md` changes to the running product without a person's review.
- Letting a self-improvement run edit the evals that judge it.
- Learning from content the person marked private, or sending memory anywhere but the model the person chose.
