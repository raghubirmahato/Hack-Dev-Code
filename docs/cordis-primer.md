# Cordis primer

Hack Dev Code runs on the vendored [Cordis](../vendor/cordis) plugin framework. Every capability — the agent loop, tools, sessions, LLM adapters, guards, memory, UI plugins and surfaces — is a Cordis plugin composed into a context tree. This page introduces the concepts needed when reading or writing a package. See the [architecture](architecture.md), the [package cookbook](cookbook/adding-a-package.md) and the subsystem pages under [docs/subsystems](subsystems/README.md) for the concrete services.

## Plugins and context

A Cordis application is a tree of `Context` objects (a root plus one child context per plugin fiber). A plugin is a function or class that receives its context and `apply`s itself, registering services, tools, events or other plugins. Package conventions:

- A **service package** default-exports a class extending `Service`; `super(ctx, 'serviceName')` publishes it as `ctx.serviceName`. Consumers declare the dependency in `inject` and access it through `ctx.<name>`. Optional services are read with `ctx.get(name)` so the code remains safe in compositions that do not mount them.
- A **function plugin** named-exports `name`, `inject`, optional `Config`, and `apply(ctx, config)`; it has no default export. Mixing the forms makes the Loader discard the plugin namespace.
- Cleanup is owned by the fiber. `ctx.effect(() => disposer)` and event/tool registrations are removed when the fiber disposes or reloads, so hot reload and HMR leave no stale contributions. Registry contributors must prove disposal in tests.
- Shared mutable state belongs to a service or instance, not a module-level cache, `WeakMap`, global or `Symbol.for`.

## Events

Cordis events are typed by declaration merging on the `Events` interface. Listeners are registered with `ctx.on(name, listener)` and return a disposer. Dispatch strategies are chosen by the caller; they are not properties of the listener:

<a id="dispatch-modes"></a>
### Dispatch modes

| Mode | Behaviour | Typical use |
|---|---|---|
| `emit` | Calls synchronous listeners without awaiting them and ignores their return values. | Notifications, projections and observers that must not block the caller. |
| `parallel` | Runs all listeners concurrently and awaits them together. | Independent work that can settle in any order. |
| `serial` | Awaits listeners one at a time until one returns a bail value (non-null, non-false, non-undefined). | Ordered first-match decisions. |
| `bail` | Calls listeners synchronously in order until one returns a bail value. | Synchronous first-match decisions. |
| `waterfall` | Wraps the rest of the chain: each listener receives the next continuation as its final argument; calling `next()` invokes the next listener (and finally the built-in behaviour), while returning without calling it vetoes or replaces the outcome. | Mutable pipelines such as `tools/pre-execute`, `tools/execute`, `llm/outbound`, `llm/stream`, `agent/pre-step` and approval hooks. |

Waterfall handlers are composed outer-to-inner. A handler that needs to observe or modify a downstream result awaits `next()` and can post-process it; a handler that returns a decision without calling `next()` stops the chain. `parallel` rejects with an `AggregateError` naming the event when a listener fails. The generated **Cordis API** sections on the subsystem pages list each event's `@mode`.

## Services, scopes and disposal

`ctx.effect` registers disposal work on the current fiber. `ctx.inject(dependencies, callback)` runs a callback only once the named services exist, and disposes its registrations when a dependency disappears. Tool and event contributions are normally scope-owned, so disposing a scope removes them together. `ctx.on` listeners are synchronous registration; long-running observers that need ordering are attached through the owning service's registration surface rather than ad-hoc priority numbers.

## Configuration and profiles

Plugin configuration is validated by a schemastery schema (`static Config` on services, `Config` export on function plugins). A profile is a directory with a `package.json` listing bundles and a `cordis.patch.yml` that edits rows of the composed Cordis tree. Rows are identified by `id`; a patch replaces a row's whole `config` or toggles `disabled` using `!!js` expressions evaluated against the Loader context. Bundle patches are layered in profile bundle order, then the profile patch, `--patch` overlays, and the home-level `cordis.patch.yml`. Unknown config keys are rejected by schema validation, so changing a schema requires matching profile-patch and README updates.

## Further reading

- [Architecture](architecture.md) — how services and processes fit together.
- [Adding a package](cookbook/adding-a-package.md) — package skeleton, naming and README rules.
- [Subsystems](subsystems/README.md) — per-service contracts and generated Cordis API sections.
- [Scope subsystem](subsystems/scope.md) and [Typert subsystem](subsystems/typert.md) — scoped registrations and remote calls.
- [Vendored Cordis source](../vendor/cordis/src/events.ts) — dispatch implementations.
