---
description: "Token usage of every model reply across sessions, kept per day and per model, for the Models page's usage totals."
kind: "package-reference"
---

# @hackdevcode/dsh-llm-usage-ledger

## Summary

This service counts the tokens every model reply used, from the usage the provider reported. That covers conversations, subagents, team members, titles and compaction. It keeps totals per day and per model in `$DSH_HOME/usage/llm-usage.json`, so they survive restarts. The Client reads a summary through the `llmUsage` remote service: today, the last 7 and 30 days, all time, the busiest models and the last 30 days one by one. The Models page shows it as **Token usage**.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Mount `dsh-llm-usage-ledger` beside the LLM runtime (`llm`); the base bundle does. It needs no settings. `ctx.llmUsage.summary()` returns an `LlmUsageSummary` (see [src/types.ts](src/types.ts)), and `ctx.llmUsage.record(provider, model, usage)` adds a reply that did not pass through the runtime's stream.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `home` | the Hack Dev Code home | Test seam: the folder that holds `usage/llm-usage.json`. |
| `saveDelayMs` | `1500` | Test seam: how long after a counted reply the ledger is written. |

<a id="understand-the-implementation"></a>
## Understand the implementation

- **Counting.** The plugin wraps the runtime's `llm/stream` hook. Every model call passes through it, whoever made it. It keeps the last `usage` chunk of each reply, because adapters report a running total, and counts it once the stream ends. A reply that failed after the provider reported usage is counted, since those tokens were spent; a reply without a usage chunk is not.
- **Storage.**
  - Totals live per local calendar day and per `provider/model`.
  - Days older than 400 fold into a per-model archive, so all-time totals stay whole while the file stays small.
  - Writes are batched, written atomically (temporary file, then rename) and saved once more when the plugin stops.
  - A file that is not valid JSON is kept as `llm-usage.json.bad` and a new ledger starts.
- **Summary.** `totalTokens` is input plus cache reads plus cache writes plus output. Reasoning tokens are part of output and are also shown on their own. Model rows are sorted by tokens and capped at 50.

| File | Contents |
|---|---|
| [src/index.ts](src/index.ts) | The `llmUsage` service: stream observer, ledger file, summary |
| [src/types.ts](src/types.ts) | Counts, model rows, days and the summary shape |

## Model Experience

### Token usage ledger

#### What the model sees

Nothing. The ledger adds no tool, prompt section or message; only the Client reads `llmUsage.summary`.

#### Token effect

Zero. It only reads usage the provider already reported.

#### KV Cache effect

Independent. It does not change any request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Provider-reported only.** Routes whose provider reports no usage are not counted, and the counts are only as exact as the provider's report.
- **One Host.** Each Host keeps its own ledger, so the desktop app and a separately started Web UI with different homes count apart.
- **No cost.** The ledger counts tokens, not money, since prices differ by provider and change over time.
