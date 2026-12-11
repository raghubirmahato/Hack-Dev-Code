---
description: "Token usage and optional USD cost of every model reply across sessions, kept per day, per model and per session (with subagent tree roll-ups)."
kind: "package-reference"
---

# @hackdevcode/dsh-llm-usage-ledger

## Summary

This service counts the tokens and optional USD cost every model reply used, from the usage the provider reported. That covers conversations, subagents, team members, titles and compaction. It keeps totals per day, per model and per session (with subagent parent links for tree roll-ups) in `$DSH_HOME/usage/llm-usage.json`, so they survive restarts. The Client reads a summary through the `llmUsage` remote service (`summary`): today, the last 7 and 30 days, all time, the busiest models and the last 30 days one by one. Host consumers can also query per-session and subagent-tree totals with `ctx.llmUsage.sessionUsage(sessionId)`. The Models page shows the summary as **Token usage**.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Mount `dsh-llm-usage-ledger` beside the LLM runtime (`llm`); the base bundle does. It needs no settings: the USD pricing table ships empty by default, and models without a configured price remain unpriced (`costUsd` omitted/`undefined`, never `0`).

- `ctx.llmUsage.summary()` returns an `LlmUsageSummary` (see [src/types.ts](src/types.ts)) with token counts and optional `costUsd` / `unpricedRequests` across today, the last 7 and 30 days, all time, the busiest models and recent days.
- `ctx.llmUsage.sessionUsage(sessionId)` returns an `LlmSessionUsage` with the session's direct spend (`own`), the roll-up across its transitive subagent descendants (`total`), per-model rows, direct child ids and descendant count (also exposed remotely as `llmUsage/sessionUsage`).
- `ctx.llmUsage.goalUsage(goalId)` and `ctx.llmUsage.scheduleUsage(scheduleId)` return per-goal (`LlmGoalUsage`) and per-schedule (`LlmScheduleUsage`) totals and model rows, including subagent replies attributed to the active goal or schedule delivery.
- `ctx.llmUsage.record(provider, model, usage, at?, attribution?)` counts a reply outside the runtime's stream, computes its USD cost from the pricing table, records optional `sessionId`, `parentSessionId`, `goalId`, and `scheduleId` attribution, and returns the recorded `LlmUsageEntry`.
- `computeUsageCostUsd(usage, price)` computes the rounded USD cost of one reply (or `undefined` when unpriced).

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `home` | the Hack Dev Code home | Test seam: the folder that holds `usage/llm-usage.json`. |
| `saveDelayMs` | `1500` | Test seam: how long after a counted reply the ledger is written. |
| `pricing` | `{}` | Optional USD price table keyed by provider route, then model id. Each entry defines `inputPerMillionUsd`, `outputPerMillionUsd`, and optional `cacheReadPerMillionUsd` and `cacheWritePerMillionUsd` (all non-negative USD per 1,000,000 tokens). Models absent from the table — or replies reporting cache reads/writes without the matching cache rate — are treated as unpriced (`costUsd: undefined`). |

Example `cordis.yml` configuration:

```yaml
- name: '@hackdevcode/dsh-llm-usage-ledger'
  config:
    pricing:
      openrouter:
        anthropic/claude-sonnet:
          inputPerMillionUsd: 3
          outputPerMillionUsd: 15
          cacheReadPerMillionUsd: 0.3
          cacheWritePerMillionUsd: 3.75
```

<a id="understand-the-implementation"></a>
## Understand the implementation

- **Counting.** The plugin wraps the runtime's `llm/stream` hook. Every model call passes through it, whoever made it. It keeps the last `usage` chunk of each reply, because adapters report a running total, and counts it once the stream ends. A reply that failed after the provider reported usage is counted, since those tokens were spent; a reply without a usage chunk is not.
- **USD pricing and rounding.**
  - Rates are looked up by exact `(provider, model)` in the configured `pricing` table; no default prices are hard-coded or invented.
  - Reasoning tokens are already included in `outputTokens` and are not billed separately.
  - Each priced reply is computed at record time in nanodollars (`1e-9` USD) to prevent IEEE-754 floating-point drift and cumulative rounding loss across small replies, and exposed in `costUsd` rounded to 6 decimal places (micro-dollars, `$0.000001`).
  - Unpriced replies leave `costUsd` undefined (never `0`) and increment `unpricedRequests`. An explicitly configured `$0` rate entry is treated as priced (`costUsd: 0`). Mixed buckets report the known priced `costUsd` alongside `unpricedRequests`.
- **Session and subagent attribution.**
  - Stream calls are attributed to `options.sessionId` (falling back to the optional live `agents` initiator scope when omitted).
  - Subagent parent-child links are captured from optional `session/created` events (only when `header.origin === 'subagent'`, so ordinary forks stay separate), `subagent/start` events, live `sessions` lookups, or explicit `attribution.parentSessionId` passed to `record()`.
  - `sessionUsage(sessionId)` returns both direct (`own`) and transitive subagent-tree (`total`) counts and costs, guarding against cyclic parent links.
- **Storage.**
  - Totals live per local calendar day and per `provider/model`, plus per-session buckets with direct subagent parent links (retaining up to 2,000 most recent sessions while keeping referenced parents).
  - Days older than 400 fold into a per-model archive, so all-time totals stay whole while the file stays small.
  - Writes are batched, written atomically (temporary file, then rename) and saved once more when the plugin stops.
  - Existing v1 ledger files without stored cost fields load cleanly with historical replies treated as unpriced (`costUsd: undefined`).
  - A file that is not valid JSON is kept as `llm-usage.json.bad` and a new ledger starts.
- **Summary.** `totalTokens` is input plus cache reads plus cache writes plus output. Reasoning tokens are part of output and are also shown on their own. Model rows are sorted by tokens and capped at 50.

| File | Contents |
|---|---|
| [src/index.ts](src/index.ts) | The `llmUsage` service: stream observer, pricing/rounding helpers, ledger file, summary and session roll-ups |
| [src/types.ts](src/types.ts) | Pricing, counts, entries, model rows, days, session roll-ups and summary shapes |

## Model Experience

### Token usage ledger

#### What the model sees

Nothing. The ledger adds no tool, prompt section or message; only Host consumers and the Client read its summaries and session roll-ups.

#### Token effect

Zero. It only reads usage the provider already reported.

#### KV Cache effect

Independent. It does not change any request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Provider-reported only.** Routes whose provider reports no usage are not counted, and the counts are only as exact as the provider's report.
- **One Host.** Each Host keeps its own ledger, so the desktop app and a separately started Web UI with different homes count apart.
- **Empty default price table.** Because provider rates vary by plan and change over time, no prices are hard-coded; operators configure `pricing` for the routes and models they want costed, and unconfigured models stay unpriced (`costUsd: undefined`).
- **Batch schedule reminders.** Single-task reminders and single-item batches attribute replies directly to their `scheduleId`; a multi-task reminder batch shared in one message stays attributed to the receiving Session rather than splitting tokens across tasks.
