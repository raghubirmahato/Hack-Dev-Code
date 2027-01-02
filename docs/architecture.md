# Architecture

Hack Dev Code is a Cordis plugin system with a multi-surface delivery layer around an agent runtime. This page describes behaviour across subsystems; each subsystem page in [docs/subsystems](subsystems/README.md) is the reference for one service's vocabulary and wiring, and generated catalogs list every model-visible tool and package config section. For framework basics read the [Cordis primer](cordis-primer.md).

## Product shape and boot

A launcher (`hackdev`) boots a **profile** by layering YAML patches over an empty Cordis root. The `base` bundle supplies the core runtime: agent loop, tools, sessions and persistence, LLM runtime and adapters, permissions and guards, memory, schedules and goals. Surface bundles add `web-app` (Web host, API controllers, ~80 client plugins and browser transports), `headless` (one-shot task runner), `sdk`/`sdk-minimal`, `acp`, or desktop (an Electron shell that runs a Web host child and serves it over the `dsh-app://` scheme). The CLI, VS Code extension, GitHub Action, daemon and plugin marketplace all reuse these compositions rather than a second runtime. See [boot.md](subsystems/boot.md) for profile resolution and plugin management.

[Cordis](cordis-primer.md) is the framework under dsh: plugins contribute services, typed events, and reversible effects to a shared context. Every part of the product is a plugin, including the model adapter, the tool registry, the session log, and the agent loop itself, so each is replaceable from configuration.

There is no privileged core to patch: you extend dsh by mounting a plugin beside the others, and registrations are effects that unwind when their plugin unloads.

## Profiles and bundles

A running `dsh` is a plugin tree composed at boot from ordered layers.

A **profile** is a named composition stored in the Harness home. It lists the bundles it stacks, holds any out-of-tree plugins it installs, and keeps the user's own `cordis.patch.yml`. The [shipped profiles](#application-launch) are templates.

A **bundle** is a distribution format for Cordis config rows and the code they mount, so whatever it inserts stays patchable by the layers above it.

Each declares itself in its own `package.json` under a `dsh` field: `dsh.profile` lists a profile's bundles, and `dsh.bundle` points at a bundle's patch file.

Most shipped profiles stack an app-mode bundle over [`dsh-base`](../packages/bundle/base/README.md) (which contributes model adapters, tools, persistence, sandbox and approval policy, settings, credentials, telemetry, and [Plugin Manager](../packages/boot/plugin-manager/README.md)), while standalone profiles own their complete explicit tree without `dsh-base`. [`dsh-official-bundles`](../packages/util/official-bundles/README.md) owns the authoritative list of shipped profiles and their bundle tuples, and [`packages/bundle`](../packages/bundle/README.md) maps the bundle packages.

Layers apply over an empty entry list in a fixed order; the final YAML composition decides whether `dsh-hmr` watches configuration, and without it a change takes effect only after a restart. The [CLI profile-boot reference](../apps/cli/reference/README.md#profile-boot) owns exact layer precedence and per-profile HMR defaults; composition mechanics live in [app-boot](../packages/boot/app-boot/README.md#profiles), and config fields live in the generated [config catalog](config-catalog.md).

To see the tree your machine boots (any row it prints can be replaced by a patch of your own):

```sh
dsh --profile web --dump-config
```

<a id="application-launch"></a>
## Application launch

Supported Node applications launch through named `dsh` profiles selected with `dsh --profile <name>` or `dsh <name>` (see [`dsh-official-bundles`](../packages/util/official-bundles/README.md) for the shipped profile templates). `plugin` names the management command; a profile with that name requires `--profile plugin`. The TypeScript SDK resolves its same-version `dsh` dependency and selects `sdk`; custom plugin composition remains a profile plus ordered patch files, not another executable or inline application tree. `sdk-minimal` is a repository-owned standalone bundle behind the same launcher, not a caller-supplied Cordis tree.

Vendored CLIs, build-only and test-only executables, direct in-process plugin mounting, and the private browser WebWorker preview are not Harness application launchers. [`verify-application-entrypoints`](../scripts/verify-application-entrypoints.ts) keeps every package bin, executable source, root demo, and the root `start:web` and `dev:web` scripts in an explicit class and rejects a Node application path that bypasses `dsh`.

The Python SDK follows the same application architecture. Its runtime wheel packages the normal `dsh` CLI as `hack-dev-code-sdk-runtime-<platform>-<arch>`, and the client launches `dsh --profile sdk` with an explicit Harness home by default. The minimal example selects the shipped `sdk-minimal` profile. Python exposes profile selection and ordered patch files rather than a complete Cordis tree; persistent external plugins are installed through `dsh plugin`. The removed private direct-config carrier has no compatibility bin or fallback parser.

## Desktop application

The [Electron desktop application](../apps/desktop/README.md) ships its exact dsh production runtime in signed resources and owns the reserved `$DSH_HOME/profiles/desktop`. Shared helpers initialize profile files, reconcile bundles, and resolve installation and bundle dependencies without replacing pnpm-owned packages. Desktop and npm CLI share product data but keep packages, activation, and lockfiles separate. Desktop’s bundled CLI manages its initialized plugins.

Electron starts the private Desktop Host in Electron Node mode. The Host invokes the shared CLI profile runner and complete Web application. The window immediately loads packaged Web assets and waits for boot injections before activating client plugins in the same document. Web owns RPC and streams; the desktop carrier connects the local page to the authenticated Host. Node IPC carries boot injections, readiness, fatal errors, and shutdown. Desktop listens on an OS-assigned port by default; profile configuration can override it. Shell-owned UI runs plugin transactions through bundled pnpm with normal user and profile configuration.

<a id="core-packages"></a>
## Core packages

| Package | Owns | `ctx` key |
|---|---|---|
| [`core/session`](subsystems/session.md), `core/session-store`, `core/session-data` | `SessionEvent` definitions; the append-only log and in-memory store; the Session data seam | `ctx.sessions`, `ctx.sessionData` |
| [`core/system-prompt`](subsystems/system-prompt.md) | Prompt-section and tool-schema assembly | `ctx.systemPrompt` |
| [`core/tools`](subsystems/tools.md) | The scoped tool registry and guarded execution pipeline | `ctx.tools` |
| [`core/agent`](subsystems/core.md) | The `Agent` interface, live registry, and `agent/*` events | `ctx.agents` |
| [`core/agent-loop`](subsystems/core.md) | The default driver and the factory it registers with `ctx.agents` | `ctx.agentLoop` |
| [`core/scope`](subsystems/scope.md) | The per-agent scoped-registration primitive | library, no key |
| [`llm/llm`](subsystems/llm-streaming.md) | Message and stream vocabulary plus the adapter seam | `ctx.llm` |

<a id="events"></a>

## Events

Events provide extension points in three domains.

- **Session events** are durable facts appended to the log and broadcast through `session/event`. Use one when the fact must survive a reload.
- **Agent events** (`agent/*`) carry a live `Agent`: inbox, step, status, request, validation, continuation. Use one to observe or intercept work in flight.
- **Capability events** attach policy and adapters to a seam (`fs/*`, `tools/*`, `telemetry/*`) without importing the loop.

Subagent Activations own runtime tree membership.

AgentLoop rolls back failed initialization and awaits serial `agent/created` listeners before running queued work. Shutdown cancels and drains live Agents even if queue cleanup fails. A cancelled startup can return before storage releases its writer ([ordering](../packages/core/agent-loop/README.md#creation-and-teardown)).

Event matrix: `pnpm gen-doc-graphs --print=event-producer-consumer`.

<a id="turn-flow"></a>

## Turn flow

The agent loop is driven by `ReactLoopAgent` in `packages/core/agent-loop`. A turn has the same observable skeleton in every preset:

```text
turn/start
  claim next-step input plus one queued message
  snapshot model selection; capture ToolStep; assemble sections + ToolStep schemas
  -> agent/pre-step; project runtime context at fallback
                                     reject | enter(messages, startsRequestSeries?)
     reject, or a first enter rewritten empty -> close the turn with no step
     step/start
     agent/request -> prepareCall (cancellation commits neither system nor users)
     commit system/message updates; rebuild the system head after compaction
     append entered messages as user/message; reconcile retained runtime context
     log request/header and request/context as needed
     derive and freeze model history from the log
     stream the bound prepared call -> llm/stream -> agent/assistant-stream start
       agent/assistant-stream chunk*
       -> agent/request-finish (a failed attempt is logged first)   keep | retry
       assistant/message | assistant/attempt -> agent/assistant-stream end
     tool/call* -> tools/pre-execute -> tools/execute -> tools/post-execute -> tool/result*
     step/end
     tools owe another request, or next-step input arrived -> claim -> next step
  -> agent/turn-stopping
turn/end
```

`turn/*`, `step/*`, `system/message`, `user/message`, `assistant/message`, `assistant/attempt`, and `tool/*` are durable session events; the rest are live extension points across three domains. `agent/assistant-stream` publishes process-local start, transient chunk, and end frames. The loop commits the complete compact stream as one message or log-only attempt before a committed end frame, and the Web Session-follow adapter is the live event's only remote consumer. `agent/pre-step`, `agent/request`, `agent/request-finish`, `llm/stream`, and the three `tools/*` events are waterfalls, whose listeners must call `next()` to delegate; `agent/turn-stopping` is serial and has no `next()`.

Creation, import, fork and resume go through [`ctx.agents`](../packages/core/agent-loop/README.md#use-this-package). The registry passes a Session ID or writable `SessionData` to `AgentFactory.start`. The loop owns the data ([lifecycle](../packages/core/agent-loop/README.md#creation-and-teardown)). For a fork, persistence backends first drain any open parent writer. Setup follows SessionStore entry and `session/created`, before `agent/created`. Closing events precede removal.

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

| Goal | Mechanism |
|---|---|
| Add a model provider | register its adapter on `ctx.llm` |
| Add a model-facing capability | register on `ctx.tools`; its schema joins prompt assembly |
| Give one session a different capability set | compose an agent preset; a service row there needs an `isolate` realm |
| Add shell execution | register a `ctx.shell` backend; the local one spawns through `ctx.subprocess` |
| Add persistent terminal execution | register a `ctx.terminals` backend plus `dsh-tool-terminal` |
| Add a human command | register on `ctx.commands`; it dispatches without a model turn |
| Manage background jobs | register on `ctx.jobs`; `job_*` tools read or stop jobs |
| Start a Session from an external webhook | register a trusted rule on `ctx.webhookRuntime` and mount a provider adapter |
| Add filesystem access or policy | register a `ctx.fs` provider or listen to `fs/*` events |
| Confine spawned processes | use a `ctx.sandbox` backend; consumers wrap argv before spawning |
| Intercept a request, tool, or turn | use its `agent/*` or `tools/*` event; `agent/turn-stopping` stops a turn |
| Add model-facing context | call `agent.inject()`; it lands in the next admitted request |
| Add UI or editor integration | drive `ctx.agents` and render from `session/event` |
| Add a Web Client Chat node | register a `ConversationNodeDefinition` + keyed renderer |
| Add durable session state | extend `SessionEventMap`; render and replay from the log |
| Generate session titles | register the sole `ctx.sessionTitle` provider |
| Manage a same-session objective | use `ctx.goals`; continue through `agent/*` |
| Fork at a turn boundary | Await `parent.session.readonlyView().fork(childId, { at, meta, signal })` and pass the result to `ctx.agents.createFromData(child, { signal })`. |
| Store sessions in a new backend | implement `SessionPersistence` (`create`/`open`/`stat`/`list`/`export`) over the shared handle scaffolding |
| Scope a registration to one agent | use that agent's `agent.ctx` |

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
