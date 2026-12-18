# Audit log

The services and events this area of Hack Dev Code adds to the Cordis context, generated from the source by `pnpm run gen-cordis-catalog`. The packages themselves are described in their own READMEs under `packages/`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxauditlog--auditlogservice"></a>

### `ctx.auditLog` — `AuditLogService`

Append-only hash-chained audit log service recording tool executions and trust decisions. Verifies the existing chain before the first append, records tool decisions only after their outcome settles, and exposes verification or append failures through typed AuditLogError rejections, health, `flush()`, and the error log. The chain is unkeyed: it detects post-hoc edits that do not rewrite later rows, not an attacker who can replace the whole file or truncate its tail.

```ts cordis-catalog
/**
 * Append one hash-chained `tool_call` row to the audit log.
 * @param payload - tool call audit attributes (with hashed arguments).
 * @param at - optional timestamp override; defaults to now.
 * @returns the sealed audit row once appended to disk; rejects with {@link AuditLogError} when the existing log
 * failed startup verification (`AUDIT_LOG_TAMPERED` or `AUDIT_LOG_UNREADABLE`) or the append failed
 * (`AUDIT_LOG_WRITE_FAILED`).
 */
recordToolCall(payload: AuditToolCallPayload, at: Date = new Date()): Promise<AuditRow>

/**
 * Append one hash-chained `trust_decision` row to the audit log.
 * @param payload - trust or permission decision attributes.
 * @param at - optional timestamp override; defaults to now.
 * @returns the sealed audit row once appended to disk; rejects with {@link AuditLogError} when the existing log
 * failed startup verification (`AUDIT_LOG_TAMPERED` or `AUDIT_LOG_UNREADABLE`) or the append failed
 * (`AUDIT_LOG_WRITE_FAILED`).
 */
recordTrustDecision(payload: AuditTrustDecisionPayload, at: Date = new Date()): Promise<AuditRow>

/**
 * Wait until all queued audit writes have settled on disk and report any retained failure.
 * @returns resolves after the serialized append queue drains when startup verification and every append succeeded;
 * rejects with the retained {@link AuditLogError} when the startup chain was unreadable or tampered with, or any
 * append failed.
 */
async flush(): Promise<void>
```

Source: [`packages/guard/audit-log/src/index.ts`](../../packages/guard/audit-log/src/index.ts)
<!-- END GENERATED cordis-surface -->
