# Cookbook: extension plugin shapes

Reference patterns for extending Hack Dev Code. Snippets omit imports and helper implementations and are not copy-paste complete. For concrete steps see the [package checklist](adding-a-package.md), [tool reference](adding-a-tool.md), [session format version guide](adding-a-session-format-version.md), and the [first tool tutorial](../user/develop/basic/tool.md). The [architecture](../architecture.md) owns the extension-point map; [subsystems/README.md](../subsystems/README.md) links each subsystem reference.

## A tool plugin

Register through `ctx.tools.register()` from a function plugin that declares `inject = ['tools']`. `defineTool` adds typed arguments and canonical output; raw JSON-Schema `ToolDefinition`s are accepted too (that is how MCP-sourced tools arrive). The annotated example and execution contract live in [adding-a-tool.md](adding-a-tool.md).

## A hook plugin (permission-gate example)

This permission gate is one example of a hook plugin: it returns a typed decision from the `tools/pre-execute` waterfall to allow or deny a call. Sandbox, permission and plan-mode plugins can use the same extension point; a "native hook" is an ordinary Cordis plugin on an interception point and needs no external protocol.

```ts
import type { Context } from '@hackdevcode/cordis'
import type { PreToolDecision, ToolExecution } from '@hackdevcode/dsh-tools'

declare function isAllowed(exec: ToolExecution): Promise<boolean>

export const name = 'permission-gate'

export function apply(ctx: Context) {
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    if (!(await isAllowed(exec))) {
      return { kind: 'deny', reason: 'Denied by policy.' }
    }
    return next()
  })
}
```

`tools/pre-execute` is the reorderable policy layer. Use `ctx.tools.guard()` for a monotonic final denial, `tools/execute` to wrap dispatch (deadline, retry, metrics), `tools/post-execute` to transform or block the result, and `tools/result` to observe the immutable outcome. See [adding-a-tool.md](adding-a-tool.md#execution-policy-and-observation) and [tool-execution-pipeline.md](../tool-execution-pipeline.md) for how to choose.

## A UI plugin

A UI plugin combines durable `session/event` records (Assistant settlements, turn/step boundaries, tool activity) with transient `agent/assistant-stream` frames for live tokens, and drives input back through `agent.followup()` or `agent.steer()`. A browser plugin contributing a business row to the built-in Web Client registers a `ConversationNodeDefinition` and keyed Chat renderer; follow the [Conversation subsystem](../subsystems/conversation.md) and [web-client subsystem](../subsystems/web-client.md). Keep components props-only and follow [defensive patterns for client components](../defensive-patterns/client-components.md).

## An external protocol driver

A protocol driver adapts a wire peer to `ctx.agents`; it may serve a UI or an automation client. A stdio driver owns stdout, creates or resumes agents through the factory, and maps requests to `followup()` or `cancel()`. A low-level prompt request returns its durable enqueue receipt; it does not acquire a result by correlating `MessageId` with `turn/end`. Publish whole-agent status separately. An automation method may wait from its receipt through the next idle and summarize that interval, while a UI normally keeps observing the open-ended event stream. Tear agents down with `AgentHandle.dispose()` so disposal reaches quiescence.

[packages/acp/acp/README.md](../../packages/acp/acp/README.md) is the automation-only worked example: it exposes fresh text sessions over Agent Client Protocol JSON-RPC stdio, emits committed Assistant text, and registers a one-shot machine permission answerer for the agents it owns.

## Runnable wirings

Shipped profiles contribute layers through `packages/bundle/*/cordis.patch.yml`, and the `dsh` launcher owns Web, ACP, SDK and one-shot execution through named profiles. Optional user-facing overlays live under `apps/cli/config/examples/`; profile integration tests live under `apps/cli/tests/profiles/`, while package-specific Loader compositions stay with their package tests. A Web UI plugin that ships in the standard Web app also needs its row in `packages/bundle/web-app/presets/*.patch.yml`.

## Extension-point selection map

The [architecture](../architecture.md) and each subsystem page own the complete extension-point list. Common choices:

| Need | Extension mechanism |
|---|---|
| Model-callable operation | `ctx.tools.register()` |
| Tool allow/deny/ask policy | `tools/pre-execute` waterfall; final invariant via `ctx.tools.guard()` |
| Timeout, retry or metrics around execution | `tools/execute` |
| Result rewrite or additional context | `tools/post-execute`; observation only via `tools/result` |
| Durable Session state | Declare a Session event and persistence migration when the schema changes; see [persistence change guide](adding-a-session-format-version.md) and [persistence catalog](../persistence-catalog.md) |
| System prompt assembly | `system-prompt/assemble` providers and `ctx.systemPrompt.section()` |
| Durable same-session goal | `ctx.goals` with a separate goal-round driver and command/tool producers |
| Subagent delegation | `ctx.subagents` provider plus `dsh-tool-subagent` |
| Model provider | A service implementing the `ctx.llm` seam (`dsh-llm-deepseek`, `dsh-llm-pi-ai`) |
| UI input and live output | `session/event` for durable records, `agent/assistant-stream` for live frames, `agent.followup()` / `agent.steer()` for input |
| Plugin hot reload | Make every registration a `ctx.effect`; the Loader owns reload and disposal |

For any request or result extension specific to the official DeepSeek API, see [DeepSeek wire extensions](../deepseek-llm-api-wire-extensions.md).
