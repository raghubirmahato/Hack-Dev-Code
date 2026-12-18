# Official DeepSeek LLM API wire extensions

This reference defines every Hack Dev Code-specific HTTP header and additive JSON field sent by [`@hackdevcode/dsh-llm-deepseek`](../packages/llm/llm-deepseek/README.md) on `deepseek-official` Messages requests. It does not redefine fields owned by the upstream DeepSeek API. The provider-neutral LLM interface and `llm-pi-ai` do not implement these additions.

The adapter sends the additions to its resolved `baseURL`, including a configured gateway. They remain outside `messages`, system prompts and tool schemas, so they do not add model-input tokens or alter the model-visible prefix.

## Wire namespaces and versioning

| Location | Naming | Examples |
|---|---|---|
| HTTP field names | Lowercase kebab-case; HTTP matching remains case-insensitive | `user-agent`, `x-hack-dev-code-session-id` |
| DeepSeek request-body extension fields | Snake case with the reserved `dsh_` prefix | `dsh_plugin_packages`, `dsh_session_log` |
| Hack Dev Code-owned nested JSON members | Camel case | `afterSeq`, `throughSeq`, `sessionId` |
| Tagged values | Kebab-case strings; durable events use `domain/action` | `session-log-deepseek/delivery-accepted` |

Each body extension owns its `version` independently. A version applies only to the object that contains it; no compatibility or ordering relationship exists between versions of different fields. JSON member order is not part of the protocol.

The [`DeepSeekLlmApiExtensionRegistry`](../packages/llm/deepseek-llm-api-extensions/README.md) reserves one provider per top-level extension name. Empty or whitespace-padded names, duplicate registrations, and collisions with the base DeepSeek request fail before HTTP dispatch.

## Request headers

| Header | Presence | Value |
|---|---|---|
| `user-agent` | Every provider HTTP request, including Files API operations | Application identity in `product/version (+url)` form; the default product is `hack-dev-code` |
| `x-hack-dev-code-user-id` | Every authorized model request | The stable anonymous UUID for the resolved Harness home |
| `x-hack-dev-code-session-id` | Model requests carrying a Session id | The exact request `sessionId` string |
| `x-hack-dev-code-compact` | Model requests whose purpose is `compaction` | The literal string `1` |
| `x-hack-dev-code-session-type` | Model requests whose live Session has `origin: subagent` | The literal string `subagent` |
| `x-hack-dev-code-subagent-parent-session-id` | The same subagent requests, when the recorded parent id is representable verbatim in HTTP | The subagent's direct creator (`parentSession`) id; that parent need not be live |

Credential failure happens before anonymous-user-id resolution, so an unauthorized request neither sends these headers nor creates the identity file. A direct request without a Session omits `x-hack-dev-code-session-id`. Session-title requests have no additional purpose header; the ordinary Session-id rule still applies when one carries a `sessionId`.

The two subagent headers are registered by [`@hackdevcode/dsh-session-log-deepseek`](../packages/session/session-log-deepseek/README.md) through the request-extension registry. Root, forked, side, and stale Sessions, and direct requests without a live Session, send neither. The plugin's `enabled` option controls only `dsh_session_log`, so these headers are sent even while upload is disabled (the default). The registry omits a parent id that HTTP cannot carry verbatim and keeps the session-type header.

## Body-extension transaction

The adapter serializes the complete base body, including the exact `messages`, before it asks registered providers to prepare fields. A provider receives that immutable body, the request cancellation signal, and optional `sessionId` and auxiliary-call `purpose`. Returning `undefined` omits that provider's field for the request.

Prepared JSON values are detached from provider-owned state, merged as top-level siblings of the base fields, and serialized in the same HTTP body. A contributor whose preparation fails is omitted from that request, with only its first failure logged, while the other fields are still sent; a field that collides with a base field prevents the request with an extension registry error. If the merged body fails to serialize, the adapter sends the base body without any extension field, skips the acceptance transaction so contributors resend their state on a later request, and logs the omitted field names. A composition without the registry sends the unextended base body.

After the configured endpoint returns HTTP 2xx, the adapter runs the prepared `accept()` transaction before reading the SSE response body. Transport failures and non-2xx responses do not accept any contribution. An acceptance failure is logged and does not fail the model request; the contributor resends its unaccepted state on a later request. Acceptance records endpoint-level HTTP success; it does not assert that an SSE stream completed or that the endpoint persisted an extension.

## `dsh_plugin_packages`

[`@hackdevcode/dsh-plugin-package-inventory-deepseek`](../packages/llm/plugin-package-inventory-deepseek/README.md) contributes the active Loader-backed plugin package inventory. It is enabled by default; a profile that needs no package metadata sets `enabled: false`.

```json
{
  "dsh_plugin_packages": {
    "version": 1,
    "packages": [
      { "name": "@hackdevcode/dsh-tool-bash", "version": "0.2.3-alpha.3" },
      { "name": "@hackdevcode/dsh-web-app" }
    ]
  }
}
```

| Member | Presence | Meaning |
|---|---|---|
| `version` | required, `1` | Schema version for `dsh_plugin_packages` |
| `packages` | required array | Active plugin packages, sorted and deduplicated by name and optional version |
| `packages[].name` | required | Non-blank package name |
| `packages[].version` | optional | Non-blank string version; omitted when unavailable or invalid |

Collection is best-effort and never blocks a model request. The plugin re-reads active, non-group Loader entries on every request, including the standing agent preset's tree when `ctx.agentPresets` resolves a live Agent joined to one. Only entries whose root fiber is `ACTIVE` and whose effective Loader state is enabled are included. When available, the optional `ctx.pluginPackages` service provides runtime package identities; otherwise the plugin uses Node package resolution. Disabled, pending, failed, disposed, unloading, structural `cordis:` rows, ordinary dependencies, loose files without a package identity, programmatically mounted child fibers, and in-memory dynamic plugins are excluded. A malformed manifest omits only that entry and logs one warning. Package and manifest failures affect only the inventory field.

Disabling the contributor omits `dsh_plugin_packages`; its field still appears whenever preparation succeeds and `packages` is empty. The [plugin README](../packages/llm/plugin-package-inventory-deepseek/README.md) owns the full collection contract.

## `dsh_session_log`

[`@hackdevcode/dsh-session-log-deepseek`](../packages/session/session-log-deepseek/README.md) contributes one contiguous suffix of the canonical Session log. Upload is **opt-in**: its `enabled` option defaults to `false`, so a mounted plugin sends no `dsh_session_log` field until a composition sets `enabled: true` (for example in a profile patch or through the Web Settings switch). When enabled, it applies to a request with a live Session and at least one pending event. A direct request without a live Session, a stale Session id, an empty log, a first pending event that alone exceeds `maxBytes`, or an unserializable pending event omits the field; configured exclusions also omit it. The examples below use the current writer's Session format version 4; see [session-format-status.md](session-format-status.md).

```json
{
  "dsh_session_log": {
    "version": 1,
    "sessionFormatVersion": 4,
    "session": {
      "version": 4,
      "id": "session-id",
      "createdAt": 1780000000000
    },
    "afterSeq": -1,
    "throughSeq": 0,
    "events": [
      {
        "type": "turn/start",
        "seq": 0,
        "time": 1780000000001,
        "data": {
          "turn": 1
        }
      }
    ]
  }
}
```

| Member | Type | Meaning |
|---|---|---|
| `version` | `1` | Schema version for `dsh_session_log` |
| `sessionFormatVersion` | non-negative integer | Session format generation represented by this suffix |
| `session` | object | Immutable wire projection of the current Session header |
| `afterSeq` | integer | Greatest sequence recorded as accepted before this request, or `-1` |
| `throughSeq` | non-negative integer | Greatest sequence represented by this request |
| `events` | array | Contiguous events from `afterSeq + 1` through `throughSeq` |

The first upload uses `afterSeq: -1`, and each later upload starts after the greatest accepted watermark for the same Session id. Each upload carries the longest contiguous run from that point whose serialized field fits `maxBytes`, 8 MiB by default and counted in UTF-8 bytes including the header and numeric fields, so a backlog above the limit spans several accepted requests. The sender snapshots the event array once per request; appends after that snapshot belong to a later request. Adapter API keys are not Session events and never enter the field.

### Wire Session header

The `session` member projects logical Session metadata to raw JSON primitives. A seeded Session sends its exact `Session.inheritedEventCount` as `seedLength`; an unseeded Session omits that field. The logical `isSeeded` flag does not appear on this wire. The outer `dsh_session_log.version` selects this extension schema, while `session.version` selects the logical Session format. Changing the Session header projection requires an extension-schema bump even when the embedded logical format also changes.

| Member | Presence | Meaning |
|---|---|---|
| `version` | required | Logical Session format version from `Session.header`; see [format status](session-format-status.md) |
| `id` | required | Exact Session id |
| `createdAt` | required | Non-negative safe-integer Unix epoch milliseconds |
| `cwd` | optional | Absolute working directory recorded at Session creation |
| `parentSession` | optional | Parent Session id for a fork |
| `seedLength` | seeded Sessions only | Exact inherited event count, including zero for an empty inherited prefix |
| `origin` | optional | Literal `subagent` for a subagent child |
| `delegationDepth` | optional | Non-negative persisted subagent delegation depth |
| `agentPreset` | optional | Agent preset id used to compose this Session |

### Canonical event envelopes

Each `events` item carries a canonical event as raw JSON primitives, independently of every other request field. Every event includes `type`, numeric `seq`, `time`, and `data`, with `ignorable: true` preserved when present. Surface events require `surfaceOp`; replacement ranges use numeric `startSeq` and `endSeq`, and system, user, and tool events may also carry numeric `sourceEventSeqs`. Assistant provider metadata remains in its embedded stream. Known log-only events omit surface metadata; restored unknown ignorable records preserve opaque metadata without treating it as a surface operation.

### Acceptance watermark and at-least-once delivery

After the endpoint returns HTTP 2xx, the contribution appends this canonical event to the same Session:

```json
{
  "type": "session-log-deepseek/delivery-accepted",
  "seq": 8,
  "time": 1780000000002,
  "data": {
    "sessionId": "session-id",
    "sessionFormatVersion": 4,
    "throughSeq": 7
  }
}
```

`delivery-accepted` means that the configured endpoint returned HTTP 2xx for the containing LLM request. It does not assert SSE completion or remote persistence. The event's `throughSeq` identifies an earlier event, its `sessionId` identifies the Session whose suffix was sent, and `sessionFormatVersion` binds the watermark to that exact logical generation; absence means historical format v0.

The sender folds the greatest matching `throughSeq` for the current Session id and format generation, so concurrent accepted requests cannot move the cursor backward and a watermark from another generation cannot authorize the current suffix. A resumed process rebuilds the cursor from the durable log. A fork ignores inherited watermarks that name another Session, and therefore uploads its own inherited prefix from sequence zero, in requests bounded by `maxBytes`, before advancing under the child id. The watermark event itself belongs to the next unsent suffix.

Transport failures, non-2xx responses, and requests sent without extension fields after a serialization failure append no watermark. A crash after endpoint acceptance but before local persistence may resend an already accepted range; uncertainty produces duplicates, never a sequence gap. There is no independent upload store or truncation path; `maxBytes` bounds each request's field instead.

## Upload exclusions

Plugins can register synchronous, side-effect-free exclusion predicates through `ctx.sessionLogDeepSeek.registerExclusion()`. A predicate receives the live `sessionId` and optional request `purpose`; returning `true` skips that request's log field and acceptance callback. Any matching predicate excludes the upload. A throwing predicate omits the log contribution, and the request-extension registry reports its first preparation failure while the model request continues with any other prepared fields. Registration is an effect owned by the calling plugin's fiber; disposing it removes only that rule. Exclusions run before reading the Session log.

## Exposure and receiver requirements

The request headers expose the Harness application version, one anonymous Harness-home identity, and an optional Session identity. `dsh_plugin_packages` exposes active npm package names and versions. When enabled, `dsh_session_log` may expose the Session working directory, system-prompt snapshots, user and Assistant content, embedded Assistant streams, failed-attempt output, tool arguments and results, compaction summaries, feedback, and plugin-owned events. An operator who enables upload should ensure the configured endpoint is authorized to receive Session content.

A gateway selected through `baseURL` receives the same values as the official endpoint. Receivers address extension fields by name, dispatch each field by its own `version`, preserve distinct package versions, and ignore JSON member ordering. A session-log receiver validates the contiguous sequence range before interpreting event types. An unrecognized canonical event without `ignorable: true` prevents lossless reconstruction. The base request remains usable without either the registry or a particular contribution; field absence means that contribution did not apply to that request. While a session-log backlog drains, `throughSeq` trails the Session's latest event, so a 2xx does not show that the receiver holds the current log.

See [subsystems/llm-streaming.md](subsystems/llm-streaming.md#official-deepseek-request-extensions) for the request-extension registry contract and the owning package READMEs linked above for configuration and lifecycle details.
