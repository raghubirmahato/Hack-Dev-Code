# Architecture

Hack Dev Code is a Cordis plugin system with a multi-surface delivery layer around an agent runtime. This page describes behaviour across subsystems; each subsystem page in [docs/subsystems](subsystems/README.md) is the reference for one service's vocabulary and wiring, and generated catalogs list every model-visible tool and package config section. For framework basics read the [Cordis primer](cordis-primer.md).

## Product shape and boot

A launcher (`hackdev`) boots a **profile** by layering YAML patches over an empty Cordis root. The `base` bundle supplies the core runtime: agent loop, tools, sessions and persistence, LLM runtime and adapters, permissions and guards, memory, schedules and goals. Surface bundles add `web-app` (Web host, API controllers, ~80 client plugins and browser transports), `headless` (one-shot task runner), `sdk`/`sdk-minimal`, `acp`, or desktop (an Electron shell that runs a Web host child and serves it over the `dsh-app://` scheme). The CLI, VS Code extension, GitHub Action, daemon and plugin marketplace all reuse these compositions rather than a second runtime. See [boot.md](subsystems/boot.md) for profile resolution and plugin management.

Services communicate through `ctx`: a service is a Cordis service object with typed methods and events. The browser is a separate Cordis tree whose plugins are served dynamically from packages' compiled `lib/client.js`; Host and Client share types through Typert Remote controllers (HTTP `POST /api/<namespace>/<method>` and WebSocket streams on `/api/remote.mux`). Both sides are authenticated at the edge and preserve origin/loopback checks.

## Turn flow

The agent loop is driven by `ReactLoopAgent` in `packages/core/agent-loop`. A turn has the same observable skeleton in every preset:

1. The turn opens and claims queued user input from the agent inbox. Submitted content becomes a `user/message` event in the Session log.
2. **Pre-step:** the system prompt is assembled from ordered sections (identity, runtime context, memory, skills, tool guidance), context injection runs, and the `agent/pre-step` waterfall can modify or reject the step. A rejection ends the turn as `blocked`.
3. **Step:** the request is prepared (provider, model, messages, tools, reasoning/thinking options), the `request/header` and `request/context` events are recorded, and `ctx.llm.stream()` streams assistant output. Text, reasoning and tool-call deltas are assembled into content blocks; the final assistant message is appended.
4. **Tool dispatch:** when a response contains tool calls, the registry validates arguments against each tool's JSON Schema and dispatches through the tool pipeline. Concurrency-safe calls may run in parallel (default maximum 10); all other calls are exclusive barriers. Results commit in model order and are appended as tool results.
5. If the model produced no tool calls and the turn is not waiting for follow-up work, the turn closes. Otherwise the loop starts the next step with tool results or queued input in context. Goals, schedules and loop-breaking guards can enqueue follow-up work or stop a turn; retry policy can retry a failed model request.

The Session log is append-only and immutable: every event has a sequence number and typed payload, and derived message views are rebuilt from it. Persistence is JSONL with checksummed frames or SQLite, chosen per profile, with crash repair on open and compaction that keeps recent turns under the model window. Checkpoints flush before first model stream, before each top-level tool execution and at pre-step, so a crash leaves a recoverable log rather than silent corruption. See [session.md](subsystems/session.md), [persistence.md](subsystems/persistence.md), [compaction.md](subsystems/compaction.md) and [core.md](subsystems/core.md).

## Tools and permissions

Tools are registered in the `ctx.tools` registry with a schema, description, concurrency declaration, optional output schema and presentation metadata. The execution pipeline runs, in order: argument parse/repair and JSON-Schema validation; `tools/pre-execute` waterfall (permission checks, guards, approval); the tool body via `tools/execute`; result projection; `tools/post-execute`; and `tools/result` observers. Expected tool failures use structured `HarnessError` classes and codes. Approval decisions are fail-closed when no approver is available.

Permissions combine a sandbox mode (read-only, workspace-write, danger-full-access) with an approval policy (`ask`, `never`, plus guarded combinations such as `unattended-safe`). Sandbox enforcement uses platform backends (Linux Landlock/bubblewrap, macOS Seatbelt, Windows restricted-token ACL); the filesystem fence applies the same writable-root list to read/write tools. Optional guards add secret redaction on outbound LLM requests, risk classification for destructive calls and an append-only audit log. See [tools.md](subsystems/tools.md), [approval.md](subsystems/approval.md), [sandbox.md](subsystems/sandbox.md), [audit-log.md](subsystems/audit-log.md), the [risk guard package](../packages/guard/risk-guard/README.md) and the [secret redaction package](../packages/guard/secret-redaction/README.md).

<a id="events"></a>
## Events and extension seams

Extension points are typed Cordis events, most of them waterfalls. The main scopes are:

- **Agent lifecycle:** `agent/pre-step`, `agent/step`, `agent/turn-stopping`, `agent/request-error`, `agent/tool-call` and `agent/tool-result` allow plugins to observe, adjust or veto the loop at defined points.
- **Tool pipeline:** `tools/pre-execute`, `tools/execute`, `tools/post-execute`, `tools/result` and the tool registry's validation hooks.
- **LLM:** `llm/stream`, `llm/outbound` and provider adapters; `llm/usage` feeds the usage ledger.
- **Session and UI:** `session/event`, `session/flush`, and the Client's slot/event system (`web-client.md`, `slots.md`).
- **Host and HTTP:** `webserver/route` and `webserver/upgrade` add routes and WebSocket upgrades; `api` controllers expose typed Remote methods.

Each event has one declared dispatch mode (see [dispatch modes](cordis-primer.md#dispatch-modes)). Plugins contribute to a seam rather than editing the owning service: for example, a new model provider registers an `LlmAdapter`, a new skill provider registers with the skills registry, and a new surface adds a route or transport.

## Where new behavior goes

Business rules belong to the package that owns the domain concept, not to generic orchestration layers. A runtime, controller, gateway, manager or API dispatch layer carries generic composition; a domain-specific branch attaches through a registration surface or projected data, and new services are designed for all current consumers rather than for one caller. Capability seams (see [capability-seams.md](capability-seams.md)) are the extension points where an independent package contributes behavior without widening another package's interface.

Concretely:

- A new tool lives in its owning package and registers with `ctx.tools`; profile bundles decide which presets mount it.
- A new model provider implements the LLM adapter contract and registers with the LLM runtime; retry, redaction and usage accounting remain runtime concerns.
- A new Client feature is a client plugin with a data/controller layer, slots and locale dictionaries; it does not reach into Host internals directly.
- Persistent state is recorded as typed Session events or a dedicated service-owned store with explicit migration and disposal, never a module-level cache.

This keeps packages independently loadable and lets profiles, tests and alternate surfaces exercise the same behavior.

## Multi-agent and automation

Subagents are first-class agents with durable Sessions. In-process spawn/fork providers and external ACP/Claude Code/Codex/SDK adapters register through the same service; limits bound depth and active children. The `workflow` tool runs a sandboxed JavaScript script in the PTC runtime that can call `agent()`, `parallel()`, `pipeline()`, `phase()` and `log()`. The `hackdev` pipeline composes a planning council, parallel builders, fact-check, independent gates, an integrator and a chronicler on top of workflows and subagents; `hackdev_swarm` and `hackdev_roundtable` provide team-board and structured-debate orchestration. Goals and schedules persist work that must continue across turns and Host restarts. See [subagent.md](subsystems/subagent.md), [workflow.md](subsystems/workflow.md), [goal.md](subsystems/goal.md), [schedule.md](subsystems/schedule.md) and [agent-team.md](subsystems/agent-team.md).

## Client and surfaces

The Client is a slot-based React application. Host plugins serve browser plugin code; the browser composes the UI from slots (single, list, keyed, chain, HOC) declared in data-object layers. Presentation components receive data and callbacks through a render runtime rather than the Cordis context. Styling uses CSS Modules with semantic `--dsw-*` tokens and per-plugin stylesheets loaded by the theme; copy lives in typed locale dictionaries. See [web-client.md](subsystems/web-client.md), [slots.md](subsystems/slots.md), [client](../packages/client/AGENTS.md) conventions and [web styling](web-styling.md).

Surfaces reuse the same Host services: the CLI boots a profile in-process, headless runs one task and prints the answer, VS Code launches headless over stdin, the GitHub Action builds a read-only review request, and desktop embeds the Web host behind a secure custom scheme. Each surface is a thin adapter over composed plugins, not a fork of the runtime.
