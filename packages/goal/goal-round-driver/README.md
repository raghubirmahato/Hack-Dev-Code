---
description: "The same-session continuation driver for users and maintainers choosing, composing, or debugging automatic goal rounds."
kind: "package-reference"
---

# @hackdevcode/dsh-goal-round-driver

## Summary

`dsh-goal-round-driver` automatically continues an active goal in the same session while the agent is idle, continuation is armed, and the configured round allowance remains. Each round gives the model another turn toward the objective; only goal rounds that reach model history consume the allowance, and exhaustion records a blocker. The driver has no configuration: the goal defines the round limit, and `dsh-tool-goal` defines when repeated blocking stops continuation. Mount it with `dsh-goal` and `dsh-tool-goal` for unattended multi-round progress; omit it when each step requires human steering.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount `dsh-goal-round-driver` when an active goal should keep making progress without human intervention. It composes with the goal service and the goal tools: the service owns the state, the tools give the model control over it, and this package schedules the rounds.

### Compose it

Mount the driver beside the goal service and the goal tools; the driver itself takes no configuration.

```yaml
- id: goal
  name: '@hackdevcode/dsh-goal'

- id: tool-goal
  name: '@hackdevcode/dsh-tool-goal'

- id: goal-round-driver
  name: '@hackdevcode/dsh-goal-round-driver'
```

`maxGoalRounds` belongs to the goal definition, while the model-facing blocked threshold belongs to `dsh-tool-goal`; duplicating either value in the driver could produce divergent policy.

### What each round does

With an exact live agent idle, an active armed goal, and remaining capacity, the driver queues one goal-round prompt. It names the JSON-quoted objective, round number, and cap, and tells the model to use current workspace, tool results, and durable state as authority. An accepted round starts a distinct request series, so Chat renders its self-contained request header before the goal message. The round enters history as a goal-sourced user message; only an entered goal message consumes the cap, while human messages and stale reservations do not. Goal lifecycle mutations still require the independent authority checks in `dsh-tool-goal`.

### When continuation stops

A round starts only at whole-agent idle and, when the subagent service is loaded, only after the agent's progressing descendants settle; completion, pause, and blocking suppress continuation; a host-initiated pause also aborts the turn already running, while a model-initiated pause inside its own turn finishes normally. An edit only invalidates an in-flight round through the revision fence, and the driver continues the new revision. A passing error does not stop the goal: a provider outage or a rate limit without a reset time, or a busy or unreachable disk or network (`EBUSY`, `ETIMEDOUT`, `ECONNRESET` and similar), keeps it armed and resumes it after 30 seconds, doubling up to 30 minutes. Each resume uses one round, about 50 a day. When such errors have followed each other for about 24 hours (time a sleeping computer did not try does not count in full), the goal is blocked with the code `provider-unavailable` and the last error; a turn that ends without an error, or a manual resume, starts afresh. A rate limit or quota failure with a reset time sleeps until that time. A refused key, an exhausted quota without a reset time and any other error disarm continuation at once. A turn cut off at the output limit does not stop the goal either: the next round's prompt adds a line asking for smaller pieces, and only three such turns in a row block the goal with the code `output-limit`; a completed turn resets the count. The driver also stops on its own when a durability write fails, the agent is cancelled, the plugin unloads, or the round cap is exhausted — at the cap it records a blocker with the stable code `round-limit`. Cancellation never auto-restarts a round: a goal whose round was under way is paused at the next idle point, and a cancellation unrelated to a goal attempt only disarms continuation. Agent disposal, such as a graceful process shutdown or a reload of the plugin that owns the Agent, aborts the round with the `disposed` cause and only disarms continuation, so the goal stays active, as on plugin unload; user, parent, and hook cancellations still pause it. A round prompt still queued when the agent reaches idle is removed from the inbox, so later human input does not wait behind it; when the cancelled turn belonged to other work, continuation is disarmed rather than paused.

### Budgets

Before each round the driver checks the goal's `budget`. Minutes count from the goal's creation. Tokens and USD count every reply attributed to the goal across its Session and subagents in `dsh-llm-usage-ledger`, using the ledger's durable per-goal total (`goalUsage(goalId)`), so budgets survive Host restarts and include the goal's earlier spend. A goal over budget is blocked with the code `budget-exceeded` and a message naming the limit, which the goal chip and `get_goal` show, and continues only when a person resumes or edits it. When the goal sets a token or USD limit but the ledger or its per-goal total is unavailable or cannot be read, the driver fails closed: it blocks the goal with `budget-exceeded` and a message explaining that the budget could not be verified, rather than continuing without enforcement.

### After resume, fork, or unload

Mounting the driver over an existing agent never arms a goal, and after session resume or fork an active goal stays disarmed until an explicit human-authorized resume. The one exception is a goal the person created or edited with `autoResume: 'on-boot'`: the driver keeps a small stored registry (the `goal_boot_resume` storage domain) of Sessions whose current goal is active and opted in, and when the Session controller appears after a Host restart it loads each, re-arms the goal through the ordinary `resume`, and queues a recovery note for its next step. A Session that cannot be opened at that moment, for example because another process still writes it, is tried again after 5 seconds, 30 seconds and 2 minutes and otherwise stays registered for the next start; only one that no longer exists, or that a subagent owns, leaves the registry. A paused, blocked, completed, cleared or `manual` goal leaves the registry. `bootResume: false` turns this off; without a storage domain it is off. Unloading the plugin cancels any in-flight round and ensures no later round starts.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the driver schedules rounds without races; the observable behavior is covered in [Use this package](#use-this-package).

### Design

- **Reservation, then admission.** At idle the driver reserves `roundsStarted + 1` for the current `{ goalId, revision }`, queues one `<goal_round>` prompt with a goal message source, and only an entered `user/message` increments `roundsStarted`. A reservation rejected as stale does not consume the round number.
- **Race fences.** The `agent/pre-step` listener verifies the complete claimed record against the current goal both before and after downstream listeners, so a stale, cancelled, or competing prompt is rejected before its step enters. Human work that arrives before a reservation makes automatic work yield until the agent is idle again.
- **Durability checkpoint.** `goal/changed` creates a durability obligation: before queuing work the driver awaits `ctx.sessions.flush()` and rechecks the goal revision and competing input after the await. A flush failure arriving through `agent/error` disarms continuation before another round can start.
- **Fail-closed teardown.** Teardown closes admission, disarms every live goal, cancels active work with the `parent` cause, and awaits the driver plus agent quiescence while its event fence remains installed.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: driver state machine, race fences, teardown |
| [`src/budget.ts`](src/budget.ts) | Budget check: wall-clock limit and durable per-goal ledger usage with fail-closed handling |
| [`src/prompt.ts`](src/prompt.ts) | The retained `<goal_round>` continuation prompt |

### The round prompt

The retained prompt is one text block: the JSON-quoted objective and `round/maxGoalRounds` on the first lines, then the working instructions, and after a turn cut off at the output limit one line asking for smaller pieces.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

The driver consumes the goal state and defers policy to the goal tools; read these pages for the surrounding contract and the design rationale.

- [Goal service](../goal/README.md) — the goal state and lifecycle this driver continues.
- [Goal tools](../tool-goal/README.md) — the model-facing tools and their execution-time authority checks.

-----

<a id="model-experience"></a>
## Model Experience

### Goal-round prompt

#### What the model sees

Each admitted round is one retained user-role `<goal_round>` block naming the full objective and positive round number. Earlier human messages, goal-state snapshots, assistant output, and tool records remain in the same session history.

#### Token effect

One fixed instruction block plus the objective is added per admitted round, and about 25 tokens more after a turn cut off at the output limit. Later requests resend retained rounds until compaction shadows them; no fresh agent or copied conversation prefix is created.

#### KV Cache effect

Append-only within an epoch: each admitted round extends the existing conversation after its reusable prefix. Compaction may replace the derived-history suffix and move the reusable boundary.

### Recovery note after a restart

#### What the model sees

One context message before the first resumed round:

##### Recovery note

```markdown
The Host restarted while this goal was running, and it has been resumed automatically. The previous round may have stopped part-way: before continuing, check the state of the work (files, commands, pending changes) against the last steps in this conversation, finish or undo anything left half done, then carry on.
```

#### Token effect

About 60 tokens once per resumed Session.

#### KV Cache effect

Appended after the existing history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the driver is a poor fit or needs special care. They are current package constraints, not a task backlog.

- **No independent evaluator** — the model-facing goal policy decides when evidence is sufficient for completion and whether a blocker is semantically unchanged; evaluator-backed certification remains deferred.
- **Same-session execution only** — each round continues the goal in the Agent's existing Session.
- **Accepted-queue unload race** — Cordis plugin unload is asynchronous. A goal prompt already accepted by the agent inbox can begin and consume its round before unload starts; teardown then cancels the request, disarms the goal, and awaits quiescence. No later round starts.
- **Budgets checked between rounds** — token, cost, and time budgets are evaluated before each round, so one round can overshoot a limit before the next check stops the goal; provider quota policies remain separate. Token and cost totals depend on `dsh-llm-usage-ledger` attribution: replies without reported usage are not counted, and replies without a provider price contribute no USD cost to a cost limit.
- **Only passing errors are retried** — a refused key, an exhausted quota without a reset time, an invalid request and a failed durability write disarm continuation without a recorded reason and need a human-authorized resume.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers; it is explicitly non-authoritative. Open, undecided direction: evaluator-backed round certification, which stays outside this package by design.

</details>
