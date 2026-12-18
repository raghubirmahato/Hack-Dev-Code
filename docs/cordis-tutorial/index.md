# Cordis tutorial: your first extension

A short guided walk through how a Hack Dev Code extension fits together. It points to the reference pages for each step instead of duplicating them. Read the [Cordis primer](../cordis-primer.md) first, then use this page to choose what to build.

## What you are building

Hack Dev Code is a Cordis plugin composition. A plugin package receives a scoped `Context` in `apply(ctx, config)` (or as a `Service` subclass constructor), declares the services it needs in `inject`, and registers behavior through that context. Registrations are effects owned by the plugin's fiber: when the plugin unloads, its tools, listeners and services are removed with it. Read [the primer](../cordis-primer.md) for services, events, waterfalls, inject and dispatch modes.

## Step 1: Choose an owner and a seam

Before creating a package, find where the behavior belongs in [the architecture](../architecture.md) and [the extension-point map](../architecture.md#where-new-behavior-goes). Most extensions are one of:

- a **tool plugin** that registers a model-callable operation;
- a **language-model adapter or provider** behind `ctx.llm`;
- a **bundle row** that mounts and configures existing plugins for a profile;
- a **Client UI plugin** that contributes through declared slots.

If the capability is new and swappable, read [capability seams](../capability-seams.md) and separate the service definition from its providers. Prefer adding a registration to an existing seam over adding a branch to an existing service.

## Step 2: Create the package

Follow [adding a workspace package](../cookbook/adding-a-package.md). The short version:

1. Create `packages/<group>/<pkg>/` with `package.json`, `tsconfig.json`, `src/index.ts`, `README.md`, `locale/en.json` when needed, and `tests/`.
2. Register it in the matching root tsconfig aggregate and run `pnpm run gen-tsconfig-paths`.
3. Choose the function-plugin form (named exports `name`, `inject`, optional `Config`, and `apply`) or the service form (a default-exported class extending `Service`). Do not mix them; see [packages/AGENTS.md](../../packages/AGENTS.md) and the [postmortem](../postmortem/0001-acp-default-export-drops-inject.md).
4. Mount the plugin in the bundle or profile that should ship it. A Web UI plugin also needs its preset row; a package that is not mounted in a bundle is visible only to compositions that add it.

## Step 3: Register behavior

Every registration goes through a declared owner and returns cleanup through the plugin fiber (or uses `ctx.effect`). Avoid module-global mutable state: state lives in a service, a scoped store, or a closure owned by the plugin's lifetime.

For a model-facing tool, declare `inject = ['tools']`, validate inputs through the parameter schema, return one canonical JSON value, and render model-facing content in `output.render`. The full contract, including background jobs and UI presentation, is in [adding-a-tool.md](../cookbook/adding-a-tool.md) and the [first-tool tutorial](../user/develop/basic/tool.md).

For a service, name the role that exists (`Registry`, `Runtime`, `Provider`, `Engine` and so on), define the service key once, and let consumers inject the definition rather than a concrete provider. Read optional services with `ctx.get(name)`, never through an undeclared `ctx.<name>` or the Cordis root context.

## Step 4: Wire provisioning and composition

Mount rows in a bundle's `cordis.patch.yml` (or a profile patch) to supply providers. A row can mount one package and pass config; providers register on a definition's registry, so swapping an implementation changes composition rather than consumer code. Check the [bundle base manifest](../../packages/bundle/base/cordis.patch.yml) and the [base README](../../packages/bundle/base/README.md) for the shipped composition pattern. Optional example overlays live under `apps/cli/config/examples/`.

## Step 5: Test the real path

Follow [testing.md](../testing.md). Unit tests suit pure helpers; a new plugin needs at least one test through the real Loader or registration path, and a model-visible or UI-visible contribution needs assembled coverage showing the model or user actually sees it. Package tests live in `tests/` next to the package (`*.client.spec.tsx` for browser components).

Run the relevant focused checks while iterating:

```sh
pnpm exec vitest run packages/<group>/<pkg>/tests
pnpm run typecheck
pnpm run lint
pnpm run doc-sync
```

## Where to go next

- [Cordis primer](../cordis-primer.md) — Contexts, services, events, inject and dispatch modes.
- [Architecture](../architecture.md) — the loop, tool pipeline, extension seams and where new behavior belongs.
- [Adding a package](../cookbook/adding-a-package.md) — manifest, tsconfig, README and verification checklist.
- [Adding a tool](../cookbook/adding-a-tool.md) — tool definition, execution policy and presentation.
- [Extension cookbook](../cookbook/extension-cookbook.md) — hook, protocol-driver and UI plugin shapes.
- [Subsystem references](../subsystems/README.md) — generated Cordis API and type contracts.
- [Testing](../testing.md) — test tiers, real-entry-path requirement and deterministic specs.
