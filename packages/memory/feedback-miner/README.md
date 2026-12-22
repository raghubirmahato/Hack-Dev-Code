# `@hackdevcode/dsh-feedback-miner`

## Summary

Mines thumbs-down message feedback, undo/fork turn reversals, and clusters of recurring tool errors into persisted SQLite proposal cards with structured evidence for human approval or rejection.

## Key behaviors

- **Known pitfalls**: each new Session's prompt gets a fixed `# Known pitfalls` section (`PITFALLS_SECTION`) listing up to three open proposals with the most evidence, so the agent avoids repeating a recurring failure; it is computed once per Session and kept in a bounded cache.
- **Learned fixes**: when a call fails and a later call to the same tool in that Session works, the change of arguments is recorded against the failure. After it has ended the same failure twice, and more often than it failed, it is appended to that failure's result in every Session and to its pitfall. Only parameter names, switches, fixed choices such as `action` and names of programs such as `app` are recorded, never typed text or paths.
- **Playbook reminder**: when a tool works after two or more failed calls, its result asks the agent to store what made the difference with `memory_store`, once per tool and Session and only when the agent has that tool.
- **Failures that return or fade**: a failure seen again after it was resolved is listed with the earlier fix that did not hold; one not seen for 30 days leaves the list.
- **`feedback_proposals` tool**: an agent lists the open recurring failures and closes one with `resolve` (after fixing it and storing a playbook) or `dismiss`; a closed item leaves later Sessions' pitfalls. Every decision is recorded in the audit log as a `feedback_proposal` trust decision when the audit log is mounted.
- **On by default**: the base bundle mounts it; data stays in the Hack Dev Code home.

- **Lazy `node:sqlite`**: opens SQLite on first signal ingest or proposal query.
- **Three signal channels**: ingests `thumbs-down`, `undo-fork`, and `tool-error` both via direct `ctx.feedbackMiner` methods and via optional Cordis event listeners (`tools/result`, `feedback/committed`, and `session/event`).
- **Voice failures**: a failed Live talk turn (`live-talk/turn-failed`) is ingested as a thumbs-down in the `voice` domain, categorized by its reason (`voice-tool-error`, `voice-user-correction`, `voice-user-stop`, `voice-repeated-request`), so a recurring voice failure becomes a known pitfall.
- **Noise-free error clustering**: normalizes volatile IDs/paths/numbers into `(tool, normalizedSignature)` fingerprints and waits until `minErrorClusterSize` (default `2`) matching errors occur before raising one deduplicated proposal card carrying all clustered evidence.
- **Human review lifecycle**: exposes `listProposals`, `getProposal`, `approveProposal`, and `rejectProposal`, persisting decisions and notes across restarts.

## Model Experience

### Known pitfalls system prompt section

#### What the model sees

When open proposals exist, a `feedback-miner:known-pitfalls` system prompt section listing up to three with the most evidence:

##### Known pitfalls

```markdown
# Known pitfalls
Failures that recurred in earlier Sessions; avoid repeating them, and store a playbook when you find the fix.

- <title, up to 120 characters> (seen <n> times): <summary, up to 200 characters> What ended it before: <change of arguments>.
```

#### Token effect

Up to about 300 tokens per request; nothing when no proposal is open.

#### KV Cache effect

Computed once per Session and kept, so it never changes mid-Session.

### Learned fix on a failed result

#### What the model sees

When a failure has an established fix, one more text block follows the tool's error:

##### Learned fix

```markdown
What ended this failure in earlier Sessions: <change of arguments, such as: leave out "pid"; add "target">.
```

#### Token effect

About 30 tokens on a failed call with a known fix; nothing otherwise.

#### KV Cache effect

Part of the tool result when it is appended to history; it never changes afterwards.

### Playbook reminder on a result

#### What the model sees

After two or more failed calls of a tool, one more text block follows the result of the call that works:

##### Playbook reminder

```markdown
This worked after <n> failed calls of <tool>. If what made the difference would help in a later Session, store it now with memory_store as a playbook: the trigger, the steps that worked, and the pitfall.
```

#### Token effect

About 50 tokens, at most once per tool and Session.

#### KV Cache effect

Part of the tool result when it is appended to history; it never changes afterwards.

### feedback_proposals schema

#### What the model sees

The `feedback_proposals` tool (see the [generated schema](../../../docs/tool-catalog.md#hackdevcodedsh-feedback-miner)), which lists open proposals and resolves or dismisses one.

#### Token effect

One schema while mounted, plus a short list or confirmation per call.

#### KV Cache effect

The schema is fixed, and results are ordinary tool results appended to history.

## Known Limitations and Deferred Work

- **Review is resolve or dismiss** — Settings → Learning lists open proposals with Resolve and Dismiss, and agents use the `feedback_proposals` tool; neither edits a proposal's evidence.
- **Approval does not change behavior by itself** — approving a proposal records the decision; any fix still has to be made (a playbook, a code change) by an agent or the person.
- **Heuristic clustering** — error fingerprints normalize ids, paths and numbers; two different failures whose messages normalize alike share one card.
