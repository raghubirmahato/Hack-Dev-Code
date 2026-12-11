# Audit log

The services and events this area of Hack Dev Code adds to the Cordis context, generated from the source by `pnpm run gen-cordis-catalog`. The packages themselves are described in their own READMEs under `packages/`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxauditlog--auditlogservice"></a>

### `ctx.auditLog` — `AuditLogService`

Append-only hash-chained audit log service recording tool executions and trust decisions.

```ts cordis-catalog
/**
 * Append one hash-chained `tool_call` row to the audit log.
 * @param payload - tool call audit attributes (with hashed arguments).
 * @param at - optional timestamp override; defaults to now.
 * @returns the sealed audit row once appended to disk.
 */
recordToolCall(payload: AuditToolCallPayload, at: Date = new Date()): Promise<AuditRow>

/**
 * Append one hash-chained `trust_decision` row to the audit log.
 * @param payload - trust or permission decision attributes.
 * @param at - optional timestamp override; defaults to now.
 * @returns the sealed audit row once appended to disk.
 */
recordTrustDecision(payload: AuditTrustDecisionPayload, at: Date = new Date()): Promise<AuditRow>

/**
 * Wait until all queued audit writes have settled on disk.
 * @returns resolves after the serialized append queue drains.
 */
async flush(): Promise<void>
```

Source: [`packages/guard/audit-log/src/index.ts`](../../packages/guard/audit-log/src/index.ts)
<!-- END GENERATED cordis-surface -->
