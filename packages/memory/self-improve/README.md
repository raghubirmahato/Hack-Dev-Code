---
description: "Sandboxed worktree self-improvement runner with staged eval gating, durable journaled live commits, and review-branch enforcement."
kind: "package-reference"
---

# @hackdevcode/dsh-self-improve

## Summary

This package enforces safety limits on automated self-improvement proposals. Edits to protected paths (eval harnesses, sandbox and guard packages, credentials, audit logs, `.git`) are refused, and each proposal is classified `'data'` or `'review-only'`; callers cannot downgrade a review-only edit. Code, prompt and `AGENTS.md` edits are evaluated in an isolated worktree and commit only to a `self-improve/<id>` review branch. Data files are evaluated on an isolated copy and committed through a checksummed crash-recovery journal; `dataMutation` candidates are evaluated on a staged copy and committed only after passing evals with zero regressions.

## Safety limits

1. **Path-denying sandbox policy (`assertAllowedPath`, `PROTECTED_PATH_RULES`).** Every candidate edit path is normalized (converting Windows backslashes and resolving `.` / `..` segments) and checked case-insensitively before touching disk or git. Writes to eval harnesses (`scripts/eval/**`), sandbox packages (`packages/sandbox/**`), permission and guard packages (`packages/guard/**`, `**/permission*/**`, `**/risk-guard/**`), credentials (`**/.credentials*`, `**/credentials*`, `**/.env*`, `**/*.pem`, `**/*.key`), audit logs (`packages/guard/audit-log/**`, `**/audit-log/**`, `**/*audit*.jsonl`), `.git/**`, absolute paths, or path-traversal targets are unconditionally blocked with `SELF_IMPROVE_PROTECTED_PATH`.
2. **Fail-safe change classification (`classifyProposalKind`).** Proposals are classified as `'data'` (memory compaction snapshots, playbooks, App Control recipes, routing weights, or explicit data-store mutations) or `'review-only'` (any code file, prompt file, `AGENTS.md`, or mixed proposal). Callers cannot downgrade a `'review-only'` edit to `'data'`.
3. **Isolated evaluation, staged data mutations, and journaled live commits (`SelfImproveRunner`, `evaluateDataMutation`).** No live state changes before evals pass with zero regressions and finite non-decreasing scores:
   - `'review-only'` proposals never touch the active branch or working tree; they commit exclusively to a dedicated `self-improve/<id>` branch for human review.
   - **Data file edits.** Candidate edits run only inside the isolated git worktree (or temporary copy for non-git data roots) and are evaluated there. A passing candidate is committed to the live root under `<repoRoot>/.self-improve-journal`: every touched target (including previously absent or deleted files) gets a SHA-256 checksummed backup persisted before the first live write, each file is replaced atomically, and optional `postApplyVerify` runs before the journal descriptor is removed as the commit point. Regression or apply/verify failure restores the verified backups. A crash during the live commit leaves the descriptor and backups in place; the next `SelfImproveService` startup or the start of the next `SelfImproveRunner.run` restores the verified backups before new work begins. Recovery verifies all backup checksums before modifying live files; unreadable/malformed journals, denied or mismatched paths, and missing or tampered backups fail loudly with `SELF_IMPROVE_RECOVERY_FAILED` or `SELF_IMPROVE_ROLLBACK_FAILED` and retain the journal for inspection.
   - **Serialized per-root runs.** `run()` and `SelfImproveService` startup recovery take `<journalDir>/run.lock`, so overlapping runs and startup recovery for the same root queue behind an active live commit instead of restoring its backups mid-flight. A lock records its owner PID and token; a dead owner's lock is taken over and its journal recovered. Lock filesystem failures fail with `SELF_IMPROVE_RECOVERY_FAILED`.
   - **In-process store mutations (`DataMutation<T>`).** `stage()` creates an isolated candidate copy (for example a copied map or in-memory playbook record); `apply(staged)` mutates only that staged copy; evaluation receives the staged state (`evaluate(staged, context)` and `EvalContext.stagedData`) while live data remains unchanged. Only a passing evaluation plus optional `verify(staged)` calls `commit(staged)`. A regression, staging/apply/evaluation/verify throw, or commit throw discards the staged copy via `discard(staged)` and leaves live data unchanged or at its old committed value; staging, apply, and commit failures use `SELF_IMPROVE_STAGE_FAILED`, `SELF_IMPROVE_APPLY_FAILED`, `SELF_IMPROVE_EVAL_FAILED`, and `SELF_IMPROVE_COMMIT_FAILED` as appropriate. `commit` must be atomic: a throw or crash leaves live data either old or committed-new, never half-written.
   - A proposal may include file edits or a `dataMutation`, not both; combining them is rejected with `SELF_IMPROVE_INVALID_PROPOSAL` so each live commit has a single atomic target.

## Use this package

```ts
import { SelfImproveRunner, evaluateDataMutation } from '@hackdevcode/dsh-self-improve'

const runner = new SelfImproveRunner({ repoRoot })
const result = await runner.run(proposal, evalRunner)

const outcome = await evaluateDataMutation({
  id: 'playbook-v2',
  title: 'Update example.com login selector',
  mutation: {
    stage: () => loadIsolatedCopy(), // build candidate copy; never mutate live state
    apply: (staged) => applyCandidateToCopy(staged),
    commit: (staged) => publishAtomically(staged), // atomic live commit after evals pass
    discard: (staged) => disposeCopy(staged),
  },
  evaluate: (staged, context) => scoreCandidate(staged, context),
})
```

For in-process data stores (such as SQLite or JSON playbooks), call `evaluateDataMutation(...)` directly with staged `stage`, `apply`, `commit`, and optional `discard` hooks. `SelfImproveService` recovers uncommitted journaled file commits during Cordis initialization and fails startup when a journal cannot be verified.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `repoRoot` | `process.cwd()` | Repository root used for worktree creation and data application. |
| `branchPrefix` | `self-improve/` | Prefix applied to generated review branches. |
| `worktreeBaseDir` | `os.tmpdir()` | Parent directory for temporary isolated worktrees. |

The durable file-commit journal is stored at `<repoRoot>/.self-improve-journal` and is removed after each completed or rolled-back transaction. Its `run.lock` serializes runs and startup recovery per root.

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
- **Custom `dataMutation.commit` atomicity.** The runner isolates staging, application, evaluation, and verification, but it cannot journal or roll back an arbitrary callback's live `commit`. `commit` must be atomic and crash-safe (for example a single SQLite upsert or an atomic file swap), and callers whose commit spans multiple stores own that cross-store consistency. `SelfImproveService`'s crash recovery covers the file-commit journal only.
- **Recovery is fail-loud and manual on corruption.** A corrupt journal, denied or mismatched path, or missing/tampered backup makes `SelfImproveService` startup or the next `SelfImproveRunner.run` throw and leaves live data untouched with the journal retained for inspection; do not delete the journal until the cause is understood.
- **Durability scope.** Backups, the descriptor, and live replacements are fsynced before rename, but parent-directory metadata is not fsynced; crash recovery is guaranteed for abrupt process exits and restarts, not power-loss durability of directory entries on every filesystem.
- **Combined proposals rejected.** File edits and `dataMutation` cannot be submitted in one proposal because they commit to separate targets; submit them as separate proposals.
