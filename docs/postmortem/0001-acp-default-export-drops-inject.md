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

- Removed the stray default export from [packages/acp/acp/src/index.ts](../../packages/acp/acp/src/index.ts).
- [packages/core/agent-loop/src/index.ts](../../packages/core/agent-loop/src/index.ts) reads the optional service with `ctx.get('sessionPersistence')`.
- The keyless subprocess test in [apps/cli/tests/profiles/acp/tests/acp.e2e.ts](../../apps/cli/tests/profiles/acp/tests/acp.e2e.ts) boots through the real Loader and asserts `session/new` resolves.
- [packages/AGENTS.md](../../packages/AGENTS.md) records the export and optional-service rules; [testing.md](../testing.md) requires tests to exercise the real entry and load path.

## Lessons

- A namespace plugin (`name`/`inject`/`Config`/`apply`) and `export default` are mutually exclusive under the Cordis Loader. Adding a default export throws away the namespace.
- An optional service that is not declared in `inject` must be read with `ctx.get(name)`, never `ctx.<name>`.
- A test that constructs a plugin by hand does not prove how it loads. At least one test must drive the real Loader/export path. When the headline operation needs no model call, that test needs no API key and belongs in CI.
