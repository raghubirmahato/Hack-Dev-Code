# Defensive patterns: general

Hard-won bug-class rules: each pattern below is a class of defect that actually shipped or nearly shipped here, stated as the rule that prevents its recurrence. Read this before writing lifecycle, concurrency, subprocess, teardown, or plugin code. Test-tier counterparts are in [testing.md](../testing.md); the type-level definitions these rules refer to live in [subsystems/](../subsystems/README.md).

## Plugins do not read the Cordis root context

`ctx[Context.root]` (and the `cordis.root` symbol) skips the `inject` check because the root fiber has no runtime, skips scope filtering for listeners registered on it, and reads the root realm instead of the caller's isolate realm. First-party code — including tests, fixtures and scripts — must not read the Cordis root context to obtain undeclared services, listen to every Agent, key per-application state, or invoke boot APIs.

Use the declared replacement instead: list a required service in `inject` and read `ctx.<key>`; read an optional service with `ctx.get(name)`; use `{ global: true }` on a listener that genuinely must observe every Agent; move root-level operations into a service that owns them. `pnpm run verify-cordis-root` enforces the prohibition with a baseline for pre-existing readings; new reads fail the gate. See [the Cordis primer](../cordis-primer.md), [architecture.md](../architecture.md), and `scripts/verify-cordis-root.ts`.

## Report orthogonal outcomes independently

A result can be several things at once — a process can time out AND exit 0 because it trapped the signal, and a PTC run's failure kinds (`exception`, `timeout`, `abort`, `worker-exit`, `invalid-output`, `output-limit`, `protocol`, `sandbox-unavailable`) are orthogonal outcomes. Surface each independent fact on its own (`timedOut`, `signal`, `exitCode`; or the failure `kind` and `message`); never nest one flag's report inside another's branch, or a caller reads a cut-short run as a clean success. A budget expiry is not an exception, an abort is not a timeout, and a substrate death is neither. A reviewer checks whether each fact can be true independently and is readable without entering another condition's branch. The boundary is the report; how work is signalled or limited is a separate decision. See [ptc-runtime.md](../subsystems/ptc-runtime.md).

## Honor public contracts on both sides

When an implementation receives several representations of one outcome, normalize them before returning through the public API. For example, `LlmAdapter.stream()` implementations may throw or emit error/aborted finish chunks, but `LlmRuntime.stream()` exposes model-request failures only as terminal finish chunks while middleware and consumer defects remain thrown. A consumer should be able to name the source of a failure from the public API alone. Internal helpers stay free to throw; the requirement binds the boundary the consumer crosses. Document the normalized contract where its type is defined and exercise every source form through the real consumer.

## Async state is not synchronous state

`agent.followup()` has no per-message completion or result; a background job's completion races turn boundaries; `reader.close()` fires for both EOF and disposal. Never treat `agent/status` or `whenIdle()` as the result of one follow-up: several queued follow-ups, steering and injected work may share one `running` interval, while cancellation or disposal can discard unstarted items. An automation caller that truly owns a run must define its interval explicitly — for example from its message's durable inbox receipt through the next whole-agent `idle` — and describe selected output as interval-wide, not causally attributed to that message. If the awaited transition can never occur, handle the "nothing to wait for" branch explicitly instead of hanging.

## Timing does not carry correctness

Correctness comes from explicit call points and explicit state, never from where a callback lands in the event loop. A `microtask`, `setTimeout` or `queueMicrotask` that decides whether work is correct races the rest of the program: it holds under light load and silently fails under load or when batching changes. React code follows the same rule — an effect never supplies a "just after render" ordering that the design should have made explicit.

The judged condition is whether correctness depends on "that callback already ran" instead of a named call point or state machine. Two boundaries: a test's timeout budget waits for a failure and is not timing-dependent correctness, and a deliberate delay that only paces user-visible work is not this rule. When a genuine waiting technique is required, the domain owner decides and documents it.

```ts
// The order is written into the code: dispose the old store, then build its successor.
declare let store: { dispose(): void }
declare function createStore(scopeKey: string): { dispose(): void }
declare const scopeKey: string

store.dispose()
store = createStore(scopeKey)
```

```ts ignore-check
queueMicrotask(() => { if (!ready) refresh() })   // assumes the microtask runs before the next frame
setTimeout(() => setMounted(true), 0)             // waits for a render that was never sequenced
```

## Optional inputs state both behaviors

An optional parameter states what the callee does when it is present and when it is absent, so a caller reads both behaviors from the contract instead of inferring one from a defensive operator. Accumulating `?.` is the signal: each one substitutes for a decision about whether the field should exist at all. The requirement binds the interface contract: both branches state their return value and side effects where the caller can read them. A call site that cannot state both behaviors is a review blocker, not a style preference.

## One value states one fact

Do not encode several independent facts into one flag, sentinel or nullable field whose meaning changes with context. One field answers one question; if two facts can vary independently, give each its own field or discriminated variant, and keep mutually exclusive states exclusive in the type. Prefer explicit discriminated unions over a bag of optional booleans where impossible combinations must be rejected at the boundary.

## Shared state has one owner

Every mutable value has one owner responsible for its lifecycle, invariants and notifications. Other modules read through that owner's public API rather than caching, duplicating or writing the value behind its back. Two owners of one fact eventually disagree under concurrency, reload or disposal. If several components need derived views, derive them from the one owner's state instead of creating a second source of truth.

## A business capability owns itself

A new capability registers at an existing seam; an existing carrier stops taking new business branches. Business rules, policy and vocabulary belong to the package that owns the capability, not to a transport, UI adapter or generic registry. If a generic layer would need to know a specific domain's types or rules, the change belongs behind a registration surface or projected data instead. See [architecture.md](../architecture.md) and [capability-seams.md](../capability-seams.md).

## Dispose must reach quiescence, not just request it

Disposal returns only after owned resources have stopped: timers are cleared, listeners removed, subprocesses terminated or escalated as documented, streams ended and pending work settled or explicitly abandoned. `abort()` or a fire-and-forget close is not quiescence. Registrations and effects owned by a plugin fiber must be removed when that fiber disposes or reloads so a replacement sees no stale entries; registry contributors prove this in tests. Keep a single owner for each resource and let it coordinate teardown.

## Contain callback exceptions in the dispatcher

An observer callback must not prevent later observers from running or turn an already-committed operation into a failure. The dispatcher isolates and reports callback failures according to its documented contract while continuing dispatch; code that invokes untrusted callbacks decides explicitly whether an exception is contained, logged, or propagated as a typed failure. An empty `catch` always names the error and the reason it is safely ignored, with the `try` kept to one statement.

## Never hand untrusted output the ambient environment or predictable paths

Do not pass the process environment wholesale or inherit caller-controlled ambient variables into a subprocess or external tool; construct the environment explicitly with only the entries the contract requires. Do not derive temporary, scratch or extracted paths from predictable names without exclusive creation or a unique per-run location; a predictable path lets another process pre-create, overwrite or symlink it. Validate paths and arguments at the boundary and keep secret values out of logs, errors and generated command lines.

## Unlink link-shaped paths

If a path is expected to be a file but may have been replaced by a symlink or hard link, handle the link semantics explicitly: unlink the link itself rather than following it and modifying the target, refuse or resolve links where the operation must touch the real file, and verify the resolved target stays inside the allowed root before writing or deleting. The same applies to cleanup and package extraction: reject symlinks resolving outside the package directory.

## Migrations preserve behavior

A migration moves existing behavior to the new shape; it does not silently adopt new semantics, change persisted identifiers, or rewrite messages as part of the move. Keep paths and error codes stable unless the change explicitly calls for them, update the reference sites as one coherent diff, and prove old state still reads correctly through the compatibility layer. Session-format and persistence changes follow [the format-version cookbook](../cookbook/adding-a-session-format-version.md).
