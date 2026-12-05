---
description: "Pure library that auto-detects installed local language servers and emits dsh-lsp-stdio server configurations."
kind: "package-library"
---

# @hackdevcode/dsh-lsp-detect

## Summary

`@hackdevcode/dsh-lsp-detect` is a pure library (no Cordis plugin) that inspects a workspace and `PATH` for installed local language servers and returns a `servers` record in the exact shape [`@hackdevcode/dsh-lsp-stdio`](../lsp-stdio/README.md) accepts. Missing servers are silently omitted and never treated as errors.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Call `detectLanguageServers(options)` to build a `servers` table for `dsh-lsp-stdio`:

```ts
import { detectLanguageServers } from '@hackdevcode/dsh-lsp-detect'

const servers = detectLanguageServers({ workspaceRoot: '/path/to/repo' })
```

### Detected servers

| Server id | Executable(s) checked | Args | Extensions | Extra options |
|---|---|---|---|---|
| `typescript` | `typescript-language-server` (workspace `node_modules/.bin` and ancestors before `PATH`; requires resolvable `typescript/lib/tsserver.js`) | `['--stdio']` | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` | `initializationOptions.tsserver.fallbackPath` (a workspace's own `typescript` still wins) |
| `python` | `pyright-langserver`, then `basedpyright-langserver` (`PATH`) | `['--stdio']` | `.py`, `.pyi` | None |
| `go` | `gopls` (`PATH`) | `[]` | `.go` | None |
| `rust` | `rust-analyzer` (`PATH`) | `[]` | `.rs` | None |
| `cpp` | `clangd` (`PATH`) | `[]` | `.c`, `.h`, `.cpp`, `.hpp`, `.cc` | None |

### Options

| Option | Default | Meaning |
|---|---|---|
| `workspaceRoot` | omitted | Workspace directory searched (along with its ancestors) for `node_modules/.bin` and `node_modules/typescript` before `PATH`. |
| `platform` | `process.platform` | Target platform semantics (`'win32'` vs POSIX). |
| `pathEnv` | `process.env.PATH` / `Path` | Search path string (`;` on Windows, `:` on POSIX). |
| `pathExt` | `process.env.PATHEXT` or `.COM;.EXE;.BAT;.CMD` | Windows executable extensions (used when `platform === 'win32'`). |
| `fileExists` | `statSync(p).isFile()` | Regular-file existence check seam for deterministic tests. |
| `isExecutable` | `accessSync(p, X_OK)` (or `() => true` when `fileExists` is injected) | POSIX executability check seam. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

- Every returned `command` is an absolute path, using `path.win32` when `platform === 'win32'` and `path.posix` otherwise.
- On Windows, executables are resolved via `PATHEXT` so extensionless POSIX shims in `node_modules/.bin` are never chosen over `.cmd`/`.exe` wrappers.
- For `typescript-language-server`, `typescript/lib/tsserver.js` is checked in workspace `node_modules/typescript` (walking up ancestor directories) before global/sibling `node_modules` next to the binary; if `tsserver.js` cannot be found, `typescript` is omitted.
- No server processes are spawned during detection.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `detectLanguageServers` and cross-platform executable / `tsserver.js` resolution |
| [`src/types.ts`](src/types.ts) | Public option and `lsp-stdio`-compatible server config interfaces |

-----

## Model Experience

### Language server auto-detection

#### What the model sees

Nothing directly. This package is a host-side configuration helper; detected servers only reach the model when mounted through `dsh-lsp-stdio` and `dsh-tool-lsp` (or an edit-diagnostics hook).

#### Token effect

Zero. Detection runs in host code and adds no prompt text or tool schema.

#### KV Cache effect

Independent. It does not touch request prefixes or conversation history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Static executable probing only.** Detection verifies that server executables (and `tsserver.js` for TypeScript) exist on disk, not that they start cleanly or support every LSP capability; startup and protocol checks belong to `dsh-lsp-stdio`.
- **Fixed five-language catalog.** Auto-detection covers TypeScript/JavaScript, Python, Go, Rust, and C/C++; additional languages or custom flags remain explicitly configured in `dsh-lsp-stdio`.
- **No Python virtual-environment search.** Python server detection searches `PATH` and does not probe per-project virtual environments (`.venv`, `conda`, `poetry`).
