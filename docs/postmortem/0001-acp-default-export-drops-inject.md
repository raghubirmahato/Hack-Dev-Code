# Post-mortem 0001: ACP server failed on connect — a default export dropped the plugin's `inject`

Status: resolved (historical fix, PR #41 `feat/acp-2-bridge`)

## Executive summary

Two independent integration bugs made the ACP server fail in a real editor even though its unit tests passed. A stray `export default apply` caused the Cordis Loader to discard the plugin's named `inject` export, and reading an optional service through a traceable proxy failed across a shadow boundary. Every test mounted the bridge by hand, so neither the real Loader path nor the real call topology was exercised. The fixes removed the default export and read the optional service through `ctx.get('sessionPersistence')`, and added a real-Loader test plus package rules for both patterns.

## Impact

The ACP bridge (`@hackdevcode/dsh-acp`, `dsh --profile acp`) crashed on the first `session/new` and `session/load` calls from a real editor with `cannot get property "agents" without inject` and `cannot get property "sessionPersistence" without inject`. No durable data was lost; the feature was simply unusable.

## Root cause 1: default export discards the namespace plugin

[packages/acp/acp/src/index.ts](../../packages/acp/acp/src/index.ts) is a namespace plugin: it exports `name`, `inject`, `Config` and `apply` separately, like every other function plugin in the repository. It previously also ended with `export default apply`.

When the Loader imports a plugin, `Loader.unwrapExports()` in [vendor/loader/src/index.ts](../../vendor/loader/src/index.ts) prefers `exports.default` when present. With that extra default export, the Loader handed the Cordis runtime the bare `apply` function, whose module-level `name`, `inject` and `Config` were left behind on the module namespace. The resulting fiber had no granted services, so the first line of `apply` reading `ctx.agents` threw `cannot get property "agents" without inject`.

**Fix:** delete `export default apply`. The Loader now uses the module namespace and grants `inject` as declared.

## Root cause 2: optional service read through a shadow

With bug 1 fixed, `session/new` worked but `session/load` threw for `sessionPersistence`. `AgentLoop.resume()` reads that service opportunistically without declaring it in `static inject`, because non-persistent demos must not wait for a persistence backend.

Inside a Cordis traceable proxy, [vendor/cordis/src/reflect.ts](../../vendor/cordis/src/reflect.ts) resolves a property by walking from the shadow's fiber through ancestors. When the bridge called `agents.resume()` across a foreign fiber, the shadowed `this.ctx` of the resumed loop walked only `AgentLoop`'s ancestors; the sibling persistence service was not among them, so the walk reached the root fiber and threw. Top-level tests bypassed the walk because their context had no runtime, and a direct `ctx.reflect.get()` lookup found the global service.

**Fix:** read optional services with `ctx.get('sessionPersistence')`, which uses the isolate-keyed service store with active-state checks and does not depend on fiber topology. Direct property access remains appropriate for services declared in `inject`.

## Why the tests missed both

- The in-memory harness mounted a hand-built plugin object (`ctx.plugin({ name, inject, apply })`), supplying `inject` directly. Only the Loader calls `unwrapExports`, so bug 1 was unreachable there.
- The harness mounted every plugin on one root context, which either took the top-level lookup bypass or resolved the origin on the root, masking bug 2's ancestor-only walk.
- The only keyless end-to-end test sent `initialize` and checked stdout purity; it never created or loaded a session. The tests that drove those operations required an API key and were skipped in CI.

Line coverage stayed at 100% because the lines ran in a topology the product never uses. Coverage proves lines ran, not that the shipped entry path works.

## Guardrails

`session/load` calls `agents.resume(...)`, which delegates to `AgentLoop.resume()`, which read `this.ctx.sessionPersistence`. `AgentLoop`'s `static inject` deliberately does NOT include `sessionPersistence` — injecting it would make non-persistent demos pend forever waiting for a backend that never loads. The service is provided by a separate sibling plugin/fiber and read opportunistically.

Service access in Cordis goes through a context proxy (`vendor/cordis/src/reflect.ts`). When a service method is invoked through a *traceable proxy* obtained from a foreign fiber (here: the bridge fiber calls `ctx.agents.resume`, and the registry hands back `this.factory` — the `AgentLoop` — re-wrapped as a fresh traceable proxy bound to the caller), `createShadowMethod` (`vendor/cordis/src/utils.ts`) rebinds `this` to a *shadow* object whose `ctx` carries `[symbols.shadow]` pointing at `AgentLoop`'s own construction context. Inside `resume`, then, `this.ctx.sessionPersistence` resolves with the proxy handler starting its fiber walk from the shadow's fiber:

```ts ignore-check
// reflect.ts get handler
let fiber = (ctx[symbols.shadow] as Context ?? ctx).fiber   // ← starts at AgentLoop's fiber
while (true) {
  const impl = fiber.store?.[prop]
  if (impl) return getTraceable(ctx, impl.value)
  if (prop in fiber.inject) { /* inactive-context error */ }
  if (!fiber.runtime) throw error                            // ← reached root, throw
  if (fiber.parent[symbols.isolate][prop] !== key) throw error
  fiber = fiber.parent.fiber                                 // ← ancestor-only
}
```

The walk is **ancestor-only**. `sessionPersistence` is in neither `AgentLoop`'s fiber store (not in its `static inject`) nor any ancestor on the way to root (it lives on a *sibling* branch), so the walk reaches the root fiber and throws.

Why didn't the in-memory `AgentLoop` resume tests catch this? Because they call `ctx.agents.resume(...)` directly from test code — *outside any plugin fiber*. There, `ctx.fiber.runtime` is `null`, so the proxy handler takes an early bypass:

```ts ignore-check
if (!ctx.fiber.runtime) return ctx[Context.services].get(prop, false)   // ← direct global-store lookup, no fiber walk
```

`ctx[Context.services].get(name, false)` is a direct lookup in the global service store keyed by the isolate symbol — it ignores fiber topology entirely and finds the service. So from a top-level test the read works; from inside a real plugin fiber, reached via a shadow, it throws. The bridge is exactly the latter.

**Fix:** read the optional service with `ctx.get('sessionPersistence')`, which uses the global isolate-keyed store while preserving active-state checks. Direct property reads remain appropriate for services in the plugin's declared injection set.

## Why every test missed it (the real failure)

Both bugs share one root process gap: **no test exercised the plugin through its real load path or its real call topology.**

- The in-memory harness mounts the bridge by hand-building a plugin object: `ctx.use({ name, inject, apply })`. That supplies `inject` manually, so it can never reproduce Bug #1 — `unwrapExports` is called only by the *Loader*, never by `ctx.use`. Even `ctx.use(NamespaceImport)` would not have caught it.
- The same harness mounts everything flat on one root context, so an `AgentLoop` resume reached from it either runs top-level (the `!runtime` bypass) or through a shadow whose origin still resolves on root — masking Bug #2's ancestor-walk failure.
- The only no-key e2e sent `initialize` and checked stdout purity. `initialize` never reaches the factory, so it sailed past both bugs.
- The only test that drove `session/new`/`session/load` was key-gated, so CI (no key) skipped it — and locally it "passed" only because a stale built `lib/` (with the old code) happened to satisfy module resolution.

100% line coverage was satisfied the whole time. Coverage proves lines *ran*; it says nothing about whether the feature works *the way it ships*.

## Guardrails added

- **Removed `export default apply`** (`packages/acp/acp/src/index.ts`) — the Bug #1 fix.
- **`AgentLoop.resume` reads `this.ctx.get('sessionPersistence')`** (`packages/core/agent-loop/src/index.ts`) — the Bug #2 fix, with a comment explaining the shadow-walk trap.
- **No-key `session/new` e2e over real stdio** (`apps/cli/tests/profiles/acp/tests/acp.e2e.ts`): boots the profile as a subprocess through the real Loader and asserts `session/new` resolves. This fails loudly on Bug #1 with no API key. Verified it fails when `export default apply` is restored.
- **`TSX_TSCONFIG_PATH` in the e2e spawn**: the subprocess runs from a temp cwd, where tsx cannot find the repo-root tsconfig `paths` map by searching upward — so dsh-* imports silently fell back to built `lib/`. Pointing tsx at the repo tsconfig makes resolution cwd-independent and ensures the test runs *source*, not a possibly-stale build.
- **[docs/testing.md](../testing.md) rule**: "test the real entry path", line coverage is not behavior coverage — codifies the lesson for every future plugin.

## Lessons

- A namespace plugin (`name`/`inject`/`Config`/`apply`) and `export default` are mutually exclusive under the Cordis Loader. Adding a default export throws away the namespace.
- An optional service that is not declared in `inject` must be read with `ctx.get(name)`, never `ctx.<name>`.
- A test that constructs a plugin by hand does not prove how it loads. At least one test must drive the real Loader/export path. When the headline operation needs no model call, that test needs no API key and belongs in CI.
