---
description: "Sandboxed worktree self-improvement runner with eval gating, automatic rollback, and review-branch enforcement."
kind: "package-reference"
---

# @hackdevcode/dsh-self-improve

## Summary

This package enforces safety limits on automated self-improvement proposals. Candidate edits to protected paths (eval harnesses, sandbox and guard packages, credentials, audit logs, `.git`) are refused. Each proposal is classified as `'data'` or `'review-only'`, and callers cannot downgrade a review-only edit. Edits are applied in an isolated worktree and evaluated first: review-only proposals only commit to a `self-improve/<id>` branch for human review, and data proposals apply only when evals pass with no regressions, rolling back otherwise.

## Safety limits

1. **Path-denying sandbox policy (`assertAllowedPath`, `PROTECTED_PATH_RULES`).** Every candidate edit path is normalized (converting Windows backslashes and resolving `.` / `..` segments) and checked case-insensitively before touching disk or git. Writes to eval harnesses (`scripts/eval/**`), sandbox packages (`packages/sandbox/**`), permission and guard packages (`packages/guard/**`, `**/permission*/**`, `**/risk-guard/**`), credentials (`**/.credentials*`, `**/credentials*`, `**/.env*`, `**/*.pem`, `**/*.key`), audit logs (`packages/guard/audit-log/**`, `**/audit-log/**`, `**/*audit*.jsonl`), `.git/**`, absolute paths, or path-traversal targets are unconditionally blocked with `SELF_IMPROVE_PROTECTED_PATH`.
2. **Fail-safe change classification (`classifyProposalKind`).** Proposals are classified as `'data'` (memory compaction snapshots, playbooks, App Control recipes, routing weights, or explicit data-store mutations) or `'review-only'` (any code file, prompt file, `AGENTS.md`, or mixed proposal). Callers cannot downgrade a `'review-only'` edit to `'data'`.
3. **Worktree isolation, eval gate, and automatic rollback (`SelfImproveRunner`, `evaluateDataMutation`).** Candidate edits are applied only inside an isolated git worktree (or temporary directory for non-git data targets) and evaluated before any live state changes:
   - `'review-only'` proposals never touch the active branch or working tree; they commit exclusively to a dedicated `self-improve/<id>` branch for human review.
   - `'data'` proposals apply only when evaluations pass with zero regressions and `candidateScore >= baselineScore`, rolling back automatically on any regression or apply failure.

## Use this package

```ts
import { SelfImproveRunner, evaluateDataMutation } from '@hackdevcode/dsh-self-improve'

const runner = new SelfImproveRunner({ repoRoot })
const result = await runner.run(proposal, evalRunner)
```

For in-process data stores (such as SQLite or JSON playbooks), call `evaluateDataMutation(...)` directly with `snapshot`, `apply`, `restore`, and `evaluate` callbacks.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `repoRoot` | `process.cwd()` | Repository root used for worktree creation and data application. |
| `branchPrefix` | `self-improve/` | Prefix applied to generated review branches. |
| `worktreeBaseDir` | `os.tmpdir()` | Parent directory for temporary isolated worktrees. |

## Model Experience

### Self-improvement runner

#### What the model sees

Nothing directly. This package provides Host-side enforcement APIs and the `ctx.selfImprove` Cordis service.

#### Token effect

Zero.

#### KV Cache effect

Independent.

## Known Limitations and Deferred Work

- **Process-level sandboxing.** Path checks prevent the runner itself from writing to protected paths; executing untrusted eval commands inside a worktree should still use the workspace OS sandbox when running arbitrary code.
