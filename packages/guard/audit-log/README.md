---
description: "Opt-in append-only SHA-256 hash-chained JSONL audit log for tool calls and trust decisions."
kind: "package-reference"
---

# @hackdevcode/dsh-audit-log

## Summary

This opt-in plugin maintains an append-only JSONL audit log under `<DSH_HOME>/audit/audit.jsonl`, recording every tool call and permission or trust change with hashes, decisions and outcomes. Each row carries a sequence number, previous hash and SHA-256 hash over canonical JSON, so modification, deletion or reordering is detected offline by `hackdev audit verify`. Before appending, the service verifies the complete chain from row 1 and fails closed on tampering or read failure; `health` reports degraded state and write failures surface as typed `AuditLogError`s.

## Use this package

The base bundle mounts `@hackdevcode/dsh-audit-log` disabled by default (`disabled: true`). Enable it in a profile patch to start logging:

```yaml
- id: audit-log
  disabled: false
```

Verify the log from the CLI:

```sh
hackdev audit verify
hackdev audit verify --file /path/to/audit.jsonl
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `filePath` | `<DSH_HOME>/audit/audit.jsonl` | Explicit output path for the append-only JSONL log. |
| `home` | Hack Dev Code home | Test seam overriding the home folder when `filePath` is unset. |
| `maxBytes` | `20971520` (20 MiB) | Once the active log reaches this size it is renamed to `audit.<first seq>.jsonl` and a new file continues the chain; `audit.jsonl.start.json` records the sequence number and hash the new file starts from, so startup verification reads one bounded file. |
| `keepFiles` | `10` | Archived logs kept; the oldest archive and its start file are deleted past this count, so the chain starts at the oldest kept archive. |

### Failure and health behavior

| Condition | This package does |
|---|---|
| Existing log fails startup hash-chain verification | Fails closed: nothing is appended, `health.ok` is false with `lastFailure.code` `AUDIT_LOG_TAMPERED` (plus `verifyCode` and `brokenRow`), an error is logged, direct writes and `flush()` reject with `AuditLogError` `AUDIT_LOG_TAMPERED`. |
| Existing log cannot be read at startup (other than missing) | Fails closed with `AuditLogError` `AUDIT_LOG_UNREADABLE`; `health` and the error log carry the failure. |
| Appending a row fails (for example permissions or disk full) | Direct writes reject with `AuditLogError` `AUDIT_LOG_WRITE_FAILED`; `health.ok` becomes false, `failedWrites` counts dropped rows, and later appends are refused until restart so the chain is not continued after an uncertain write. |
| Observer-driven write (tool result or session event) fails | The tool result is not failed and has no caller to reject; the failure is logged at error level, `health` is degraded, and `flush()` rejects with the retained `AuditLogError`. |

`ctx.get('auditLog')?.health` returns `{ ok, state, failedWrites, lastFailure? }`, and `await auditLog.flush()` waits for queued writes and rejects with the retained `AuditLogError` while the service is degraded.

An `ask` tool-call row is appended after execution settles and attributes approval to `user` when the approval channel granted or the user rejected it, and to `system` when no approval channel was available or the request was cancelled; no row records `user` before the decision exists.

## Model Experience

None, as the audit log only appends records on this computer and adds no tools, prompts or messages to model requests.

#### KV Cache effect

Independent: it never alters a request prefix.

## Known Limitations and Deferred Work

- **Local, unkeyed file integrity only.** The SHA-256 chain is unkeyed and stored in the same local file, so it detects post-hoc modification, middle deletion, reordering, or corruption that does not rewrite later rows, but it proves nothing against an attacker with write access who recomputes the whole file from row 1 or truncates the newest rows. There is no HMAC key or external witness; export the file or its tip hash to an append-only external location to detect total replacement or tail truncation. Startup verification reads and hashes the entire existing file.
- **A degraded log stays degraded until restart.** Startup verification or append failures are retained for the lifetime of the service instance; rows are not retried, and after an append failure no later row is written because the on-disk tail may be partial or uncertain. Fix the cause (archive a tampered file or restore it from a trusted copy, fix the path or permissions) and restart the service.
- **Observer write failures cannot fail the tool call.** Tool results and session events do not depend on audit persistence, so an observer failure is surfaced through the error log, `health`, and `flush()` rather than by rejecting the tool call; only direct `recordToolCall` and `recordTrustDecision` callers receive a rejection.
- **A pending approval is held in memory only.** An `ask` row is written at `tools/result`; if the process exits while the approval request is still pending, that row is never appended.
- **No automatic log rotation.** The file grows monotonically until archived externally.
