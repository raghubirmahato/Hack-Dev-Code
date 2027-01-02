---
description: "Share per-Session browser ownership and MCP activation across browser providers."
kind: "package-library"
---

# @hackdevcode/dsh-browser-use-runtime

## Summary

Browser providers use this library to reuse a browser across one Session's turns and close its resources when that Session's runtime is disposed. Operations for one Session run in order, while isolated Sessions can proceed independently. Attachment mode reserves one external browser for a single Session. The library also connects provider-owned MCP servers and discovers their tools before the Session's first model request.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

This public library is a dependency of the browser providers. It has no plugin entry or mount configuration. The [browser-use service](../browser-use/README.md) remains independent of the library.

Native providers construct `SessionResources` from the package root, supplying resource acquisition and cleanup callbacks. Calls pass the exact live Agent to `run()`; stale owners and a second owner of an exclusive attachment fail before acquisition. Canceling an acquisition wait leaves initialization available to other callers in the same Session; Session disposal aborts and awaits that initialization. Providers keep their registration until `dispose()` finishes.

Ownership failures throw `BrowserSessionError`, exported with its closed `BROWSER_SESSION_ERROR_CODES` list: `BROWSER_OWNER_NOT_LIVE` for a stale owner or a disposing provider, `BROWSER_LOCKED` for a second owner of an exclusive attachment, `BROWSER_CLOSED` for an operation interrupted because its Session's browser closed, `BROWSER_CLEANUP_FAILED` for a failed `dispose()` whose `cause` is an `AggregateError` of each close failure, `BROWSER_UNAVAILABLE` for an MCP call from a Session whose browser did not start, `BROWSER_FILE_REFUSED` for an MCP call that names a file the Session may not upload or write, and `BROWSER_FOREIGN_SESSION` for an MCP call from a Session without its own connection, or for a browser tool call whose definition the calling Session's own connection did not register, such as a child Session calling a tool it inherits from its parent's browser under either tool root. A canceled wait whose abort reason is not an `Error` rejects with an `AbortError` that carries the `ABORTED` code.

MCP providers use `mountSessionMcp` from `@hackdevcode/dsh-browser-use-runtime/mcp`, supplying their fixed server name, executable, arguments, and ownership policy. A provider whose arguments depend on current state, such as which signed-in website browser is available, supplies `resolveArgs`; the helper calls it with the Agent each time it opens that Session's server and uses its result instead of `args`. Resolution failures follow the startup-failure policy below. The mounting context must provide `workingDirectory`. Acquisition uses the [working-directory service](../../session/working-directory/README.md) to validate or recover the current directory and set the MCP server process's initial directory. Retained servers keep that directory when the Session later selects another. The helper awaits one scoped client startup and discovery attempt within each future Agent's `agent/created` event. Agent creation or resume completes after discovery, before queued input runs; a successful client remains owned by that Session across turns.

A provider that describes its server's file arguments with `files` starts the server with access to the Session's folder; the temporary folder is always accessible. An upload takes only files the `read` tool would open: the calling Agent must have that tool and use it on this machine, the path resolves through `ctx.fs`, and it must name a regular file. A file outside those two folders is copied, at most 1 GiB, to a private temporary folder under its own name, and the copy is what the page gets; the copies are deleted when the Session's browser closes. A call made from a program can upload only files in the temporary folder, because what its Agent may read cannot be told there. Files the server writes follow the Session's sandbox mode: `read-only` allows the temporary folder alone, `workspace-write` also the workspace and its extra writable folders. Every other `tools/pre-execute` policy judges the path the model named, before a copy replaces it.

A busy attachment skips startup permanently for that live activation while its other work continues. Releasing the attachment does not retry skipped activations; a newly created or resumed Agent can acquire it. A startup or discovery failure, such as a missing browser, also leaves that activation without browser tools: the helper logs a warning, the client is cleaned up, the Session starts, and a browser call fails with `BROWSER_UNAVAILABLE`. A newly created or resumed Agent tries again. Cancellation, and unloading the provider during startup, reject Agent creation or resume and trigger creation rollback, including client cleanup. A server that ends stays ended, unless the provider sets `reconnect` because its browser lives outside the server. With `reconnect` a server that did not start is also tried again after 5 and 30 seconds and then every 3 minutes, and at once when a call needs it. `released` runs when an Agent ended, not when the provider is unloaded. Loading or reloading a provider also activates the Agents that exist already, unless its attachment is exclusive. `beforeCall` runs before each browser call: it may fail the call, or return a sentence about the browser that the model reads with the result.

Callers can inspect prompt assembly and scoped tool definitions after awaited Agent creation or resume completes.

Browser tools and resource requests targeting this server use the same queue and require the calling Session's own connection; a call without a calling Agent fails with `ToolContextUnavailableError`. Other MCP servers remain usable. Inherited server instructions are omitted without ownership; the shared server-name inventory keeps its normal scope behavior.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [resource manager](src/index.ts) keys ownership by live Agent identity and joins operation cancellation with owner disposal. Each resource has one acquisition promise and one operation queue. Failed acquisition releases its reservation only after the provider callback rolls back acquired resources.

Disposed-cause cancellation starts resource cleanup before AgentHandle waits for idle. Cleanup closes resources before waiting for running operations, allowing connection teardown to interrupt upstream APIs without abort support. A failed close rejects disposal and retains ownership. Agent-scoped cleanup prevents a resumed Session with the same durable id from inheriting a previous browser.

The [MCP helper](src/mcp.ts) connects within serial `agent/created`; [AgentLoop](../../core/agent-loop/README.md#understand-the-implementation) holds queued input and owns creation rollback. Prompt assembly reads the initialized catalog. The helper retains the provider registration through resource cleanup and uses the [MCP client](../../mcp/mcp-client/README.md) for transport, schema discovery, result conversion, and durable image admission.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Browser use](../../../docs/subsystems/browser-use.md) — provider selection and Session ownership.
- [MCP client](../../mcp/mcp-client/README.md) — discovery, cancellation, and result admission.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through provider-owned browser tools discovered before model request assembly and through [working-directory recovery](../../session/working-directory/README.md); providers and the MCP client own tool descriptions, schemas, results, and image behavior, while the directory service owns directory context.

#### KV Cache effect

Discovered tool schemas and provider guidance determine request-prefix changes; ordinary browser resource reuse does not alter those schemas. Directory recovery appends user context without replacing the system-prompt prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

Providers remain responsible for the browser operations they supply.

- **MCP activation** — providers do not adopt existing live Agents; a busy attachment is not retried within that activation.
- **Attachment scope** — exclusive ownership applies to one resource manager, not separate providers, processes, or external browser clients.
- **Cancellation** — abort signals and connection closure cannot undo browser actions already delivered. An upstream operation that ignores both can delay cleanup.
- **Recovery** — a failed close retains ownership; this manager does not retry disposal or restore browser state from the Session log.
- **Shared host runtimes** — a profile installs this package beside the dsh installation, so `@hackdevcode/dsh-scope` and `@hackdevcode/dsh-mcp-client` stay peer dependencies. A dependency edge ships a second `dsh-scope` copy whose scope tags host registries cannot read: each Agent's MCP tools would register in the global tool layer and the second Agent's creation would fail.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
