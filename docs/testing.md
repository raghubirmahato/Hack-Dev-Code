# Testing

Tests are colocated with each package under `tests/` and run with Vitest 4. The default pool runs spec files in parallel forked workers; client component tests opt into jsdom per file (`*.client.spec.tsx`). Tests should be deterministic: use scripted model responses and fixture stores rather than live model or network calls, and own every acquired port, temp path and child process through teardown.

## Running tests

From the repository root:

```sh
npx vitest run packages/<group>/<package>/tests/<file>.spec.ts
npx vitest run packages/<group>/<package>/tests
```

Use `TEMP` and `TMP` pointing at a directory your account controls on Windows, for example `%LOCALAPPDATA%\hackdev-test-tmp`. The documented full-suite baseline and platform-specific known failures live in [test-baseline.md](test-baseline.md). Tests that require symlinks, Git, a POSIX shell or external tools may fail on Windows for environment reasons; judge a change by failures that mention the files you touched.

Type checking and linting are separate commands from the [repository conventions](../AGENTS.md):

```sh
$env:NODE_OPTIONS='--max-old-space-size=8192'
npx tsc -b tsconfig.host.json
npx tsc -b tsconfig.client.json
pnpm run lint
```

## What to test

- **Behaviour, not internals.** Name a test after the contract it protects (for example "rejects an expired token") and assert observable results, outputs or persisted state. A regression test for a bug should fail for the same reason before the fix.
- **Package-level tests** cover the service or plugin in isolation with fake dependencies. Keep them fast and deterministic.
- **Product-visible plugins need a real composition test.** A hand-built `ctx.plugin(...)` test is not enough for a plugin that is wired into a shipped bundle: boot a test-only `cordis.yml` through the Loader in a child process or test host, mock only external or nondeterministic services, and assert the model-visible, durable or user-visible result. Keep opt-in plugins out of shipped defaults.
- **Registry contributions prove disposal.** Dispose the contributing fiber and assert the contribution disappears, so hot reload cannot leave stale tools, listeners or routes.
- **Bounds apply to complete results.** For byte, token, item or time limits, test tiny and exact limits, oversized single chunks and multibyte content; include wrappers and metadata in the measured value.
- **Errors are structured.** Expected failures carry a `HarnessError` class and stable code; tests assert the code/class where callers route on it, not just a message string.
- **No secret leaks.** Never write real API keys into tests, fixtures, prompts or logs; use obvious fake values and credential fixtures.

## How specs execute

Vitest runs spec files concurrently in forked workers beside other development processes. A spec must be self-contained: allocate random or OS-assigned ports, create temp directories with `mkdtemp`, clean them up in `afterEach`/finally, and stop every spawned process or server before finishing. Never rely on a fixed port, a shared home directory or another spec's files. Tests that mutate user-level state must isolate `DSH_HOME` or use the in-memory store. A spec that passes only when run alone is a defect in the spec.

Generated catalogs and type-equivalence checks have their own repository scripts (`pnpm run verify-*`); the full gate graph is described in the [development guide](development.md) and [subsystem reference](subsystems/README.md). Run the verifiers for the surfaces you touched, plus the focused package tests, and report the commands you ran rather than an unverifiable summary.
