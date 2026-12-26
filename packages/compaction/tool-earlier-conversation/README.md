---
description: "Look up exact earlier messages, tool calls and tool results of a conversation after compaction condensed them."
kind: "package-reference"
---

# @hackdevcode/dsh-tool-earlier-conversation

## Summary

A condensed conversation continues from a retelling of its older part. This package gives the model the `earlier_conversation` tool, with which it finds and reads the exact messages, tool calls and full tool results that are no longer in its view, instead of guessing, asking again or repeating a command. It reads only the conversation of the agent that calls it.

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

Mount the plugin where the agents of a compacting conversation receive their tools. It has no configuration fields. The Web app mounts it in its `standard`, `cordis` and `ptc` presets beside the compaction backend:

```yaml
- insert:
    - id: tool-earlier-conversation
      name: '@hackdevcode/dsh-tool-earlier-conversation'
```

A call with `query` returns up to eight items that hold its words, each with an excerpt around them; words in quotes are searched as a phrase, rare words count more than common ones, and `skip` shows the next ones. Only items that are out of the model's view are searched. A call with `item` reads one of them, 12,000 characters at a time, and `from` goes on where the last page ended. An unknown item or a search without a result is answered with what to do instead. A call without either argument fails with `INVALID_ARGS`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The session log keeps every event after compaction replaced it on the model-visible surface, so nothing is stored a second time. Each call walks the log in memory and searches it by plain text; there is no index.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Tool registration, argument handling, and the generic tool card |
| [`src/search.ts`](src/search.ts) | The items of a session log, the word search, and the reader |

Left out are reasoning, checkpoints, the shortened copies that the tool-result pruner writes, and the tool's own earlier calls and results; a program that calls the tool is left out as a whole.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Compaction backend](../compaction-basic/README.md) — when and how history is condensed; its checkpoint names this tool.
- [Tool-result pruner](../compaction-tool-result-pruner/README.md) — the shortened results whose originals this tool reads.
- [Session query tools](../../experimental/tool-session-query/README.md) — search across other sessions.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schema and results

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#hackdevcodedsh-tool-earlier-conversation) owns the `earlier_conversation` schema. A result is plain text: the found items with their numbers and excerpts, or one page of an item. The plugin adds no system-prompt section.

#### Token effect

The schema adds about 200 tokens to every request. A search returns at most eight excerpts of 500 characters, a page at most 12,000 characters.

#### KV Cache effect

The schema stays the same for the whole conversation, also before anything was condensed, so it never breaks the cached prefix. Calls append ordinary tool history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Words, not meanings** — a search finds only text that holds the words of the query; the model has to try other words itself.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
