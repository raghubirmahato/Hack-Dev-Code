# Capability seams

A **capability seam** is a swappable capability defined as three roles that can change independently:

| Role | Responsibility | Example |
|---|---|---|
| **Service Definition** | Owns the Cordis `ctx.<key>`, the capability contract, and its vocabulary types. It is a Cordis `Service` — an abstract class such as `ShellExecutor` or a concrete registry/service — never a bare TypeScript `interface`. | `@hackdevcode/dsh-shell` (`ctx.shell`) |
| **Service Provider** | Supplies one implementation or mechanism behind the definition. | `@hackdevcode/dsh-bash-local`, `@hackdevcode/dsh-bash-sandbox` |
| **Consumer** | Declares the dependency in `inject` and uses the service through `ctx.<key>`; reads an optional service through `ctx.get(name)`. | `@hackdevcode/dsh-tool-bash` |

The seam is the complete capability, never one role. Name a constituent by its role, package, service or extension point. The shell trio above is the repository's canonical example; see [packages/shell/shell/README.md](../packages/shell/shell/README.md), [bash-local](../packages/shell/bash-local/README.md), [bash-sandbox](../packages/shell/bash-sandbox/README.md) and [tool-bash](../packages/shell/tool-bash/README.md). The LLM seam follows the same shape: `@hackdevcode/dsh-llm` defines `ctx.llm`, adapters such as `@hackdevcode/dsh-llm-deepseek` and `@hackdevcode/dsh-llm-pi-ai` provide implementations, and the agent loop and tools consume it.

Roles normally live in separate packages when they evolve independently. One package may own several roles when they are one cohesive concern.

## Repository rules

- **Depend on the definition, not a provider.** Extension plugins depend on Service Definitions or the abstract host services, never on a concrete provider. Swapping a provider must not require changing consumers. See [packages/AGENTS.md](../packages/AGENTS.md) and [architecture.md](architecture.md).
- **Declare dependencies.** Consumers list the service key in `inject`; optional services are read with `ctx.get(name)` so the code remains safe in compositions that do not mount them. Do not read undeclared services through `ctx.<key>` or the Cordis root context.
- **Register through the seam.** A new implementation registers a provider on the Service Definition's registry or through package config composition; an existing carrier stops taking new business branches. See [where new behavior goes](architecture.md#where-new-behavior-goes).
- **Own disposal.** Registrations are effect-owned and removed when the contributing fiber disposes or reloads; registry contributors prove disposal in tests. See [testing.md](testing.md).
- **Keep naming honest.** Name the role that exists — `Provider`, `Registry`, `Runtime`, `Gateway`, and the other terms in [the package cookbook](cookbook/adding-a-package.md#name-the-role-that-exists).
- **Document the contract.** The owning package README defines the service semantics, failures and model-visible effects; subsystem reference pages in [docs/subsystems](subsystems/README.md) carry generated Cordis API and type signatures.

## Where to look next

- [Cordis primer](cordis-primer.md) — plugins, `Context`, `inject`, events and effects.
- [Architecture](architecture.md) — how the core, tools, presets and Client compose around seams.
- [Glossary](glossary.md#capability-seam) — the shared vocabulary for seams, scopes, goals and turns.
- [Packages README](../packages/README.md) — the package groups and their dependency expectations.
