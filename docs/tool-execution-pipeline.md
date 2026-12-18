# Tool execution pipeline

This page names the shared order in which every model-facing tool call passes through policy, execution and result finalization. The registry contract and extension APIs live in [packages/core/tools/README.md](../packages/core/tools/README.md); the [tools subsystem](subsystems/tools.md) covers tool definitions and presentation. The core loop and plugin boundaries are in [architecture.md](architecture.md).

## Order

1. **Model output and parse/repair.** The Assistant response carries tool-call blocks. The executor parses and validates arguments against the tool's parameter schema, with the configured repair path for malformed JSON.
2. **Session log.** The executor records the `tool/call` event before policy runs, so the attempt and its arguments are durable even when the call is denied.
3. **`tools/pre-execute` waterfall.** Reorderable allow/deny/ask policy (hooks, permission rules, plan policy) returns a typed decision; a rewrite is revalidated against the schema. A denial skips the tool body and records a model-facing failure.
4. **Approval for `ask`.** `ctx.approval` prompts the human once; absent, unavailable, rejected, or cancelled approval counts as denial. Approval precedes monotonic guards so policy that must never be reordered cannot be undone.
5. **Registered guards.** `ctx.tools.guard()` decisions run after the waterfall; a returned deny reason cannot be overridden by later listeners. Guards may abstain.
6. **`tools/execute` waterfall.** Wraps dispatch for cross-cutting concerns such as deadlines, retries, tracing, or metrics. Only the caller-owned `exec.signal` is replaceable by an around-dispatch wrapper; identity fields stay protected.
7. **Tool body.** The registered `execute()` runs with validated, frozen arguments and `exec`. Domain-owned extension points (for example `fs/write-intent` and `fs/edit-intent` in `dsh-tool-fs`) run inside this body, never as generic global gates. Background work hands ownership to `ctx.jobs.start()` using a task-owned signal.
8. **`projectContent`.** Definition-owned content installed by the tool from its execution outcome is merged into the candidate result.
9. **`tools/post-execute` waterfall.** Policies and hooks may accept, block, replace content or the canonical value, or attach model-facing additional context.
10. **Normalization and `finalizeContent`.** Pipeline failures and invalid candidate results are contained as `isError` outcomes; the definition's `finalizeContent` callback enforces its synchronous content-only invariant. The outcome is materialized without being committed yet.
11. **`tools/sanitize-result` waterfall.** Final-result policies may rewrite the outcome, including content, canonical value, metadata, error details, and deferred contexts, without re-rendering from raw arguments; the returned candidate is materialized again, and a thrown sanitizer becomes an error result. This is the point for redaction and other final-output policies.
12. **`tools/result`.** Synchronous observers see the immutable finalized outcome; they cannot mutate it. This is the point for audit, metrics, or capture.
13. **Session log and additional context.** The executor records one canonical `tool/result` event from the finalized outcome; active-batch additional contexts are injected as user messages after the batch's recorded tool results. UI cards derive from `tool/call` and `tool/result` plus optional presentation metadata.

## Design consequences

- `tools/pre-execute` is the reorderable policy layer; a final invariant that must survive listener reordering belongs in a registered guard.
- Policy belongs in extensions, not baked into one tool. Sandboxing, permissions and hooks compose without editing the agent loop.
- PTC mode sends its reserved `run_code` transport and ordered sub-calls through the same pipeline. Sub-calls carry the parent token, log `tool/ptc-dispatch`, and omit additional contexts to preserve call/result adjacency.
- Filesystem read-before-edit checks remain inside the `fs/*` tool family rather than becoming a generic tool-pipeline stage.

## Related references

- [Tool authoring cookbook](cookbook/adding-a-tool.md)
- [Approval subsystem](subsystems/approval.md)
- [Sandbox subsystem](subsystems/sandbox.md)
- [Permission presets](subsystems/permission-presets.md)
- [Testing policy](testing.md)
