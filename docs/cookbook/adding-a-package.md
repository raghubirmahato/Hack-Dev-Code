# Cookbook: adding a workspace package

The file-by-file checklist for a new `@hackdevcode/dsh-<name>` package under `packages/<group>/<package>`. The repository-wide conventions live in [AGENTS.md](../../AGENTS.md), [packages/AGENTS.md](../../packages/AGENTS.md) and [packages/client/AGENTS.md](../../packages/client/AGENTS.md); this page gathers them in the order a new package needs them.

## 1. Create the package

```text
packages/<group>/<pkg>/
  package.json     # name, description, exports, files, dependencies
  tsconfig.json    # extends tsconfig.base.json; rootDir src; outDir lib/types
  src/index.ts     # service default export or function plugin
  locale/en.json   # optional display metadata: meta.title, meta.description, meta.detail
  README.md        # purpose, config, API, extension points, Model Experience, limitations
  tests/           # deterministic specs colocated at package level
```

- **`package.json`** — name `@hackdevcode/dsh-<name>`, description, the root-matching `version`, `"type": "module"`, `"main": "lib/index.js"`, `"types": "lib/types/index.d.ts"`, and the matching `exports`/`files` publication metadata. Mirror every `@hackdevcode/dsh-*` peer dependency in `devDependencies`, keep `@hackdevcode/cordis` in both `peerDependencies` and `devDependencies` with the same range, and put `@hackdevcode/schemastery` in `dependencies` when the package declares a schemastery `Config`. `pnpm run constraints` checks manifest shape, version, repository and `files` coverage; copy a working sibling package as the starting point.
- **`tsconfig.json`** — extends `tsconfig.base.json` (or `tsconfig.base.client.json` for a Client package), sets `rootDir: "src"` and `outDir: "lib/types"`, and references `../../../vendor/cosmokit`, `../../../vendor/cordis`, `../../../vendor/schemastery` when used, plus each workspace package imported by source. See [packages/core/tools/tsconfig.json](../../packages/core/tools/tsconfig.json) for a real example.
- **`src/index.ts`** — either a service package that default-exports a class extending `Service`, or a function plugin that named-exports `name`, `inject`, optional `Config`, and `apply`. Never mix the forms: a default export makes the Cordis Loader prefer `.default` and discard the plugin's named `inject` and `apply` ([postmortem](../postmortem/0001-acp-default-export-drops-inject.md)). In-package relative imports use explicit `.ts` specifiers; the compiler rewrites them to `.js` in emitted JavaScript. Shared state belongs to the service or fiber, not module globals.
- **`locale/en.json`** — optional plugin display metadata; see [section 5](#plugin-display-metadata).
- **`README.md`** — the package's consumer contract; see [section 4](#4-write-the-package-readme).
- **`tests/`** — specs next to the package under `tests/`, never `src/__tests__/`. Client component tests use `*.client.spec.tsx`. See [testing.md](../testing.md).

Choose an existing group under `packages/` when one matches the package's role. A new group is a pure container: no `package.json` and no source files of its own, and packages remain exactly one level below `packages/<group>/`.

## 2. Register it in the root configs and bundles

| File | Change |
|---|---|
| `tsconfig.host.json` (Host package) or `tsconfig.client.json` (Client package) | Add `{ "path": "./packages/<group>/<pkg>" }` to `references`. An ordinary package belongs to exactly one aggregate; do not copy the split host/client face arrangement used by `api/remotes` and related packages ([layout](../development.md#typescript-project-layout)). |
| `tsconfig.base.json` | Run `pnpm run gen-tsconfig-paths` after `pnpm install` registers the workspace package. Generated aliases are not hand-edited; a `/client` entry whose alias the generator does not derive needs the manual `<name>/client` path entry described in [AGENTS.md](../../AGENTS.md). |

A `packages/client/*` package additionally extends `tsconfig.base.client.json`, declares `dsh.client` in `package.json`, exports `./client`, and calls the shared tsdown preset (`packages/client/tsdown.client.ts`); follow [packages/client/AGENTS.md](../../packages/client/AGENTS.md).

Mounting is separate from compilation. A bundle mounts a plugin with a row in its `cordis.patch.yml`; a Web UI plugin that shipped Web presets should include also needs the applicable row in `packages/bundle/web-app/presets/*.patch.yml` (`cordis`, `standard`, `minimal`, `ptc`). Mounting a plugin in one bundle does not add it to other compositions; see [architecture.md](../architecture.md) and a real bundle such as [packages/bundle/base/cordis.patch.yml](../../packages/bundle/base/cordis.patch.yml).

## 3. Decide the package topology

For a swappable capability, separate the Service Definition, Service Provider and Consumer roles when they evolve independently; keep a single cohesive concern in one package. See [architecture.md](../architecture.md), [capability-seams.md](../capability-seams.md) and [glossary.md](../glossary.md#capability-seam).

## Name the role that exists

Name the stable current responsibility. Do not name the first implementation, a possible future expansion, or the Cordis base class. An interface package names the capability. An implementation package adds the mechanism, protocol, environment, or vendor that distinguishes it. Use `local` only when same-host execution is part of the contract.

Use a singular `ctx` key for one engine, runtime, policy, controller, resolver, store, or current configuration. Use a plural key for a registry or a service that owns multiple named members. The class role and key number must agree. Do not reuse one Cordis `Context` key for incompatible Host and Client declarations; TypeScript declaration merging sees both faces even when they use separate runtime contexts. Add the role suffix when the natural plural already belongs to another face.

| Word | Use it when | Do not use it when |
|---|---|---|
| `Controller` | It accepts commands or user intent and changes one existing domain or presentation state. | It executes arbitrary work, owns a provider fleet, or only converts values for display. |
| `Store` | It owns one data set and mainly offers CRUD, snapshot, or subscription operations for that data. | It validates a state machine, arbitrates authority, dispatches work, or owns provider precedence. A map does not make a class a store. |
| `Directory` | It exposes entries and metadata for discovery or selection. | Producers register arbitrary implementations into it, or callers execute work through it. |
| `Presenter` | It is a pure conversion from domain values or tool arguments to render intent. | It performs I/O, subscribes, mutates state, or owns lifecycle. |
| `Registry` | It owns a dynamic set of named registrations, including lookup, duplicate or precedence rules, lifetime, and disposal. | Its main contract is dispatch, execution, cancellation, policy, or orchestration. |
| `Runtime` | It runs live work and owns dispatch, cancellation, provider coordination, or operation lifecycle across calls. | It only stores records, returns a catalog, resolves one value, or holds configuration. |
| `Resolver` | It computes or locates one answer from supplied inputs without owning that answer's lifecycle. | It owns a mutable collection or long-running execution. |
| `Binder` | It attaches one declared interface to a caller context or lifecycle and returns the bound value. | It owns the value as a collection, controls its domain state, or only converts data. |
| `Engine` | It implements a domain algorithm or stateful execution model. | It only selects a provider or forwards across a protocol boundary. |
| `Policy` | It decides what is allowed, selected, limited, or observed. | It performs the mechanism that the decision permits. |
| `Executor` | It runs one explicit request or resolved specification in one capability. | It owns a broad application lifecycle or provider catalog. |
| `Gateway` | It adapts a process, network, RPC, or API boundary. | It only registers same-process services or stores metadata. |
| `Provider` | It supplies one implementation of a capability definition; add a mechanism or vendor qualifier when several can exist. | It is the capability definition, provider registry, or consumer runtime. |
| `Backend` | It implements replaceable lower-level persistence, transport, or execution behind a defined interface. | It is a user-facing service or one returned live-resource reference. |
| `Handle` | It refers to one live resource and controls or observes that resource. | It creates and manages the complete resource pool. |
| `Config` | It owns one resolved configuration value or one tightly bounded record and its update contract. | It stores a general collection, executes work, or exposes unrelated settings. |
| `Service` | It owns a cohesive domain service that no sharper role above states honestly. | The name exists only because the class extends Cordis `Service`. |

Use `SDK` only for the JSON-RPC client/server protocol used by the supported Python and TypeScript SDKs. Hack Dev Code itself is an agent harness, not an SDK project. Use the canonical product spelling `Typert`, never `TypeRT` or `typeRT`.

<a id="4-write-the-package-readme"></a>
## 4. Write the package README

Document the package's purpose, summary, configuration, service API, events, extension points, failures and design constraints first. The [dsh-prose-standard](../../.agents/skills/dsh-prose-standard/SKILL.md) owns required prose coverage; [packages/AGENTS.md](../../packages/AGENTS.md) owns package documentation conventions. Start from the YAML frontmatter shape of a sibling package (`kind`, `description`) and its section order.

Model-facing packages document their effect in `## Model Experience`. Use one `###` per direct, conditional or auxiliary model-context contribution, each with the ordered fields `#### What the model sees`, `#### Token effect`, and `#### KV Cache effect`. Quote stable package-owned text in a titled `#####` heading plus a `markdown` fence under the field that introduces it; link generated catalog entries such as [tool-catalog.md](../tool-catalog.md) rather than copying schemas, and state only the package's delta. Keep prompt and schema entries separate when scoping can hide one without the other. For `KV Cache effect`, state append-only, prefix-stable, replacing or independent behavior and the package-owned changes that can invalidate reuse; provider cache availability and eviction are outside the contract.

A package with no context effect, or one consumer-owned path, uses the audited `None, as ...` or `Indirectly, through ...` sentence in `SENTENCE_MODEL_EXPERIENCE` in [verify-package-readme-model-experience.ts](../../scripts/verify-package-readme-model-experience.ts), followed by a `#### KV Cache effect` heading and one paragraph. A model-agnostic generic package may instead be listed in `NO_MODEL_EXPERIENCE_SECTION` there. Do not restate another package's work.

End the README with `## Known Limitations and Deferred Work` stating durable consumer gaps and non-obvious maintainer constraints for this package; ordinary cleanup belongs in its TODO or Agent Note. A package with none uses the justified allowlist in [verify-package-readme-limitations.ts](../../scripts/verify-package-readme-limitations.ts). Schema, config and tool details go in their generated catalogs; regenerate them with `pnpm run gen-config-catalog`, `pnpm run gen-tool-catalog` or `pnpm run gen-persistence-catalog` when affected.

<a id="plugin-display-metadata"></a>
## 5. Add optional plugin display metadata

For an npm package plugin shown in the Plugins and Settings views, add display fields to `locale/en.json`:

```json
{
  "meta": {
    "title": "Workspace tools",
    "description": "Tools for your workspace."
  }
}
```

`meta.title`, `meta.description`, and for bundles `meta.detail` (a package-relative Markdown path in a subdirectory such as `docs/DETAIL.md`) are optional; present values must be non-empty strings. Export `./locale/*.json` and list `locale/*.json` (and a bundle's detail directory) in `files`, and add translated locale files alongside `en.json` for shipped UI languages. Field fallback is title → `package.json.name` → complete Cordis plugin name, and description → `package.json.description` → none. A bundle icon is declared by top-level `"icon": "./icon.svg"` or an exported icon resource, must resolve inside the package and be listed in `files`. The metadata reader and fallback rules live in [packages/boot/app-boot/README.md](../../packages/boot/app-boot/README.md). See [packages/AGENTS.md](../../packages/AGENTS.md) for package README rules and run `pnpm run verify-package-meta` plus `pnpm run check:i18n` after adding metadata.

## 6. Verify

```sh
pnpm install
pnpm run constraints
pnpm run gen-tsconfig-paths
pnpm run typecheck
pnpm run lint
pnpm run doc-sync
npx vitest run packages/<group>/<pkg>/tests
```

Follow the [repository testing policy](../testing.md) for the behavior-specific coverage required by the new package. If you added a tool, a config schema or a public Cordis service/event, also run the matching `pnpm run verify-tool-catalog`, `pnpm run verify-config-catalog` or `pnpm run verify-cordis-catalog` through `pnpm run doc-sync` and include regenerated files in the change.
