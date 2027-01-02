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

`system-prompt/assemble` is an expert cooperative whole-assembly transform: its returned assembly is authoritative, so listener authors own preserving active PTC mode contributions. Prefer `ctx.tools.restrict()` for tool filtering that must stay aligned across presentation, lookup, and execution.

| Product feature | Plugin mechanism |
|---|---|
| Hook system (user + project level) | listeners on `agent/created`, `agent/pre-step`, `tools/pre-execute`, `tools/post-execute`, and `agent/turn-stopping`; the waterfalls return typed decisions, while `agent/turn-stopping` may steer another step; the `dsh-hooks-claude-code` / `dsh-hooks-codex` bridges map hook config files onto these extension points |
| `/goal` | `ctx.goals` owns durable state, `dsh-goal-round-driver` schedules same-session rounds through the public `Agent`, and separate command/tool producers expose human/model control |
| `/loop` | on the `turn/end` session event, `followup()` the next iteration; or force-continue |
| Queued + steering messages | core `Agent.followup()` / `Agent.steer()` |
| Context compaction (auto + manual) | the `ctx.compaction` seam + `dsh-compaction-basic`; automatic pressure runs on serial `agent/pre-step`, canonical overflow recovery runs on `agent/request-finish`, and manual callers use the same compact service ([compaction reference](../../packages/compaction/compaction/README.md)) |
| System prompt configurability | `ctx.systemPrompt.section()` with ordering and scope-local shadowing |
| AGENTS.md (root) | a section provider reading the file |
| AGENTS.md (subdir, on-touch) + file-change notices | `agent.inject()` from a watcher / tool-result listener |
| Built-in tools | `ctx.tools.register()`; schemas flow into the assembly automatically — the `dsh-tool-*` families (bash, fs, web, subagent, todo) are the shipped examples |
| ToolSearch / progressive disclosure | replace a scoped `ctx.tools.restrict()` registration as the visible set changes; the registry keeps presentation, lookup, and execution aligned |
| Tool deadline / retry / metrics | wrap core dispatch with `tools/execute`; a wrapper may replace `exec.signal`, delegate, and inspect the normalized result in one lexical lifetime |
| Final tool-result metrics / audit / capture | observe immutable authoritative outcomes with `tools/result`; use `tools/post-execute` instead only when the plugin must transform the result or attach context |
| Monotonic terminal turn policy | call `ToolExecution.concludeTurn()` from the successful terminal tool; later tool calls in the same response remain guardable, and the loop stops after the step |
| Subprocess sandbox (landlock / sandbox-exec) | use a `ctx.sandbox` backend through `dsh-bash-sandbox`; use `tools/pre-execute` for capability-level denial |
| Permission system / AskUserQuestion | return `ask` from `tools/pre-execute` and answer through `ctx.approval`; register a separate model-facing ask tool for ordinary user questions |
| Plan mode | [`@hackdevcode/dsh-plan-mode`](../../packages/plan/plan-mode/README.md) — logged `plan/mode` state, the `plan:policy` guidance section, `/plan [message]` entry, `/plan off` direct exit, and the user-reviewed `exit_plan_mode` exit; enforcement stays on the independent sandbox/approval axes |
| Sub-agent delegation | the `ctx.subagents` provider registry (`dsh-subagent-spawn-in-process`/`dsh-subagent-fork-in-process`/`dsh-subagent-acp`/`dsh-subagent-codex`/`dsh-subagent-claude-code`/`dsh-subagent-dsh-sdk`) + `dsh-tool-subagent` exposing one configured provider to the model |
| MCP | one plugin per server: discover tools → `ctx.tools.register()` |
| Skills | section + tool registration; `inject()` skill content on invocation |
| Memory | section provider + tool |
| Scheduled tasks (cron) | a plugin registers model-callable scheduling tools; a due timer delivers through `followup(…, {source: {kind: 'schedule'}})` |
| UI (GUI; CLI emits JSONL) | listen to `agent/assistant-stream` for live chunks and `session/event` for durable settlements, boundaries, and tool activity; input → `followup()` |
| Web Client Chat business node | register a `ConversationNodeDefinition` and `conversation.chat.node` keyed renderer |
| Model adapters | `LlmAdapter` subclass via `registerAdapter` (`dsh-llm-deepseek`, `dsh-llm-pi-ai`) |
| Plugin hot-reload | every registration is a `ctx.effect` → vendored HMR just works |
