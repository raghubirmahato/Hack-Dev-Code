# MCP

## Summary

Model Context Protocol (MCP) connects the model to tools supplied by external servers. Each configured server contributes ordinary harness tools with cancellation, permission checks, recorded results, and supported image output. Shared tools discover and read resources when a server is configured in the caller's scope, while server instructions join the logged system prompt. The official SDK negotiates modern or supported legacy protocol revisions. This reference covers the MCP package group's responsibilities, scope, and composition choices; the [client README](../../packages/mcp/mcp-client/README.md) owns server configuration.

## Table of Contents

- [Configuration](#configuration)
- [Responsibilities and scope](#responsibilities-and-scope)
- [Protocol and results](#protocol-and-results)
- [Resources and instructions](#resources-and-instructions)
- [Resource provider types](#resource-provider-types)
- [Limits](#limits)
- [Further reading](#further-reading)

-----

<a id="configuration"></a>
## Configuration

MCP servers are opt-in. Configure one `@hackdevcode/dsh-mcp-client` entry per server in the intended Cordis scope. Every shipped profile that runs model turns supplies the [tool registry](tools.md) and mounts the shared resource service once; users configure only client entries. The `cua-mcp` profile serves MCP to another harness and runs no model turn, so it mounts no MCP consumer. Callers with no visible configured server receive no MCP prompt text or tools in native or PTC mode.

The Web and Desktop profiles also mount the [MCP server manager](../../packages/mcp/mcp-manager/README.md) once. It runs servers configured through Settings, servers that a composition declares as their own `@hackdevcode/dsh-mcp-manager/server` rows, and servers that installed plugins register for their own lifetime, and serves their status, restart, and probe operations to Remote clients. A plugin that registers an OAuth server registers its account with `ctx.mcpAccounts` from [`dsh-mcp-account`](../../packages/mcp/mcp-account/README.md) to show it on the **Plugins** page.

| Choice | Configuration owner |
|---|---|
| Server identity, local process or HTTP endpoint, credentials, and process environment | [Client configuration](../../packages/mcp/mcp-client/README.md#use-this-package) |
| Tool and resource request timeout, startup failure policy, and reconnection | [Client configuration](../../packages/mcp/mcp-client/README.md#use-this-package) |
| Resource discovery and reading | The [MCP resource service](../../packages/mcp/mcp-resources/README.md#use-this-package) is included in shipped profiles that run model turns; it has no configuration fields |
| Server instruction size limit | Client `maxInstructionBytes`; the composition supplies [system-prompt assembly](system-prompt.md) |
| Permission decisions and supported image output | [Tool execution](tools.md) and [attachments](attachment.md) |

Protocol negotiation follows the SDK's supported revisions; there is no product setting that forces a protocol revision. The [configuration catalog](../config-catalog.md#hackdevcodedsh-mcp-client) lists accepted client fields and defaults.

-----

<a id="responsibilities-and-scope"></a>
## Responsibilities and scope

The client is a per-server connection plugin and a consumer of the harness tool registry. It does not publish a shared `ctx.mcp` service; the manager publishes `ctx.mcpManager` for the Host-global servers it mounts. The external server implements MCP operations; the SDK owns protocol exchange; the client adapts discovered tools to harness execution.

`mcp-resources` owns the shared resource tools and selects providers in the caller's scope. Each MCP client supplies resource operations through its own connection. The first provider in a scope enables the local shared tools, and removing the last removes them; inherited providers remain visible. The service owns these tool registrations independently of any one client. Connection failures do not remove shared resource tools while a visible client entry remains active.

Configured `serverName` identifies a server in its registration scope. Two entries in that scope cannot reserve the same name; separate Agent scopes can reuse it. Public tool names include the configured server name, so equally named tools from different servers remain distinct. Registration effects own names and discovered tools; plugin disposal closes the connection and removes its contributions.

The [native Cua Driver provider](../../packages/computer-use/computer-use-cua-driver-native/README.md) shares the client's exported result adapter without opening an MCP connection. Desktop provider selection belongs to the [computer-use subsystem](computer-use.md).

-----

<a id="protocol-and-results"></a>
## Protocol and results

Both stdio and Streamable HTTP use the official SDK's negotiation, discovery, protocol validation, and cancellation. Tool-list changes trigger discovery through legacy notifications or a modern subscription. A failed refresh retains the previous tool generation; connection recovery follows the [client lifecycle](../../packages/mcp/mcp-client/README.md#use-this-package).

The result adapter retains canonical MCP JSON for programmatic callers and prepares ordinary tool content. Supported images use the attachment system; unsupported rich content produces explicit text diagnostics. Server `isError` results and request failures throw `McpToolError` with a code that tells the caller whether the request's outcome is known, such as `MCP_TOOL_ERROR`, `MCP_CONNECTION_CLOSED`, or `MCP_TIMEOUT`; the client README lists every code. The tool registry remains authoritative for policy failures and replaced results. The [tool contracts](tools.md) own recording and final presentation; the [client result reference](../../packages/mcp/mcp-client/README.md#use-this-package) owns MCP-specific projection details.

-----

<a id="resources-and-instructions"></a>
## Resources and instructions

Resource calls require an explicit configured server name. When system-prompt assembly is available, the resource service lists caller-visible names from the same registry used for dispatch, including servers with no tools or instructions. The shared registry resolves that name in the calling Agent's scope before dispatch; unavailable servers fail without a network request. Discovery and reads are on demand, including for servers that expose resources without tools. The [resource package](../../packages/mcp/mcp-resources/README.md) owns pagination and content rendering; its generated tool schemas live in the [tool catalog](../tool-catalog.md#hackdevcodedsh-mcp-resources).

Resource providers remain connection-owned. Scope disposal removes registrations; the MCP client controls cancellation and recovery. Canonical results retain complete JSON for programmatic callers, while the text projection replaces binary blobs with descriptions. Returned text enters ordinary tool history; content is not fetched merely because a server connects.

When system-prompt assembly is composed, the client publishes nonblank server instructions as a scoped, server-attributed section. Instructions remain literal text and pass the configured size limit before publication. A replacement connection publishes instructions only after discovery succeeds; absent instructions add no section. The [system-prompt subsystem](system-prompt.md) owns assembly and recording.

-----

<a id="resource-provider-types"></a>
## Resource provider types

The connection provider receives one operation and the original tool execution, including its caller and cancellation signal.

```ts type-equiv
/** One supported resource operation, with server-owned cursors and URIs. */
type McpResourceRequest =
  | { method: 'resources/list' | 'resources/templates/list'; cursor?: string }
  | { method: 'resources/read'; uri: string }
```

```ts type-equiv
/** One configured server's resource access, owned by its MCP connection plugin. */
interface McpResourceProvider {
  /**
   * Run an operation against one live connection generation. The resource tools
   * dispatch in parallel, so one provider may receive several concurrent requests;
   * each must settle independently.
   * @param request - MCP resource method and parameters.
   * @param exec - caller identity and cancellation for this invocation.
   * @returns the protocol result as lossless JSON.
   */
  request(request: McpResourceRequest, exec: ToolExecution): Promise<JsonValue>
}
```

-----

<a id="limits"></a>
## Limits

MCP prompt templates, human-input elicitation, task-based execution, and resource subscriptions are unsupported. Resource tools require a caller-visible configured server; binary resources remain programmatic data with text descriptions for the model. Servers without a tools capability connect with an empty tool set. Connection and discovery timeouts follow the SDK; the client has no separate settings for them.

-----

<a id="further-reading"></a>
## Further reading

- [MCP package group](../../packages/mcp/README.md) — package entry points.
- [MCP resources](../../packages/mcp/mcp-resources/README.md) — shared tools and resource-provider semantics.
- [MCP manager](../../packages/mcp/mcp-manager/README.md) — Settings-configured servers, server rows, and plugin-registered servers; status and Remote operations.
- [Resource visibility reference](../../packages/mcp/mcp-resources/README.md) — shared profile mounting and visibility from configured servers.
- [Third-party memory servers](../user/guide/mcp-memory.md) — product configuration guide.
- [Protocol negotiation reference](../../packages/mcp/mcp-client/README.md) — SDK ownership and compatibility decisions.
- [Computer use MCP server](../../packages/computer-use/cua-mcp/README.md) — DSH as an MCP stdio server that serves Computer Use programs to other harnesses.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmcpaccounts--mcpaccounts"></a>

### `ctx.mcpAccounts` — `McpAccounts`

Shows each connector's MCP server account in the connector account registry.

```ts cordis-catalog
/**
 * Show one connector's server account on its bundle page for as long as the returned disposer has not run. The
 * account's key is `mcp:<server>`.
 * @param registration - the server name, the bundle package, and the connector's text.
 * @returns the registry's idempotent disposer, which withdraws the account.
 * @throws when another account already uses the server or the package.
 */
register(registration: McpAccountRegistration): () => void
```

Source: [`packages/mcp/mcp-account/src/index.ts`](../../packages/mcp/mcp-account/src/index.ts)

<a id="ctxmcpauth--mcpauth"></a>

### `ctx.mcpAuth` — `McpAuth`

The optional `mcpAuth` service: whoever keeps OAuth sign-ins for remote MCP servers publishes it, and a Streamable HTTP connection asks it for the server's sign-in before it connects.

```ts cordis-catalog
/**
 * The stored sign-in for one server.
 * @param serverName - the connection's `serverName`.
 * @returns the provider the transport authenticates with, or `undefined` when the server has no sign-in. An
 *   `AuthProvider` refreshes in its own way; with an `OAuthClientProvider` the SDK runs one refresh per refused request.
 */
provider(serverName: string): AuthProvider | OAuthClientProvider | undefined
```

Source: [`packages/mcp/mcp-client/src/index.ts`](../../packages/mcp/mcp-client/src/index.ts)

<a id="ctxmcpclienthost--mcpclienthost"></a>

### `ctx.mcpClientHost` — `McpClientHost`

Validates, mounts, probes, and authorizes MCP servers for the plugin that manages them.

```ts cordis-catalog
/**
 * Resolve a server configuration and refuse what an instance would refuse when it starts.
 * @param input - server configuration before defaults.
 * @param path - configuration path naming the server; every failure message starts with it.
 * @returns the resolved configuration.
 * @throws when the server name, a field, a template token, the reconnect policy, or OAuth beside an Authorization
 *   header is invalid.
 */
validate(input: ConfigInput, path: readonly string[]): Config

/**
 * Mount one server instance below the host. The instance registers its tools and holds its `serverName` until disposed.
 * @param config - resolved server configuration, usually from {@link McpClientHost.validate}.
 * @returns the instance's activation and disposal.
 */
mount(config: Config): McpServerInstance

/**
 * Probe a server without mounting it: resolve its templates, connect, list its tools, and close.
 * @param config - resolved server configuration; its startup budget does not bound the probe.
 * @param options - whole-probe budget, listing caps, and cancellation signal.
 * @returns the connect and list outcome with the cleanup result.
 * @throws for invalid options, malformed templates, or a missing required credentials provider.
 */
probe(config: Config, options?: McpProbeOptions): Promise<McpProbeResult>

/**
 * Create the explicit OAuth authorization owner of one server.
 * @param config - resolved Streamable HTTP configuration with OAuth.
 * @param changed - called after each change of the owner's attempt view.
 * @returns the owner; its caller retires and disposes it.
 */
authorization(config: StreamableHttpConfig & { oauth: McpOAuthConfig }, changed: () => void): McpOAuthAuthorization
```

Source: [`packages/mcp/mcp-client/src/host.ts`](../../packages/mcp/mcp-client/src/host.ts)

<a id="ctxmcpdirectory--mcpdirectorycontrol"></a>

### `ctx.mcpDirectory` — `McpDirectoryControl`

The directory's changes for a settings page. The person makes these directly, so none asks for approval.

```ts cordis-catalog
/**
 * List the directory servers and the person's own.
 * @returns the directory servers and the person's own.
 */
servers(): Promise<ServerStatus[]>

/**
 * Turn a server on or off.
 * @param id - a directory or custom server id.
 * @param change - the new state.
 */
setServer(id: string, change: ServerChange): Promise<void>

/**
 * Add or replace one of the person's own servers.
 * @param id - the server id.
 * @param server - the server.
 */
saveCustom(id: string, server: CustomServer): Promise<void>

/**
 * Remove one of the person's own servers.
 * @param id - the server id.
 */
removeCustom(id: string): Promise<void>

/**
 * List the catalog connectors and the person's own.
 * @returns the catalog connectors and the person's own.
 */
connectors(): Promise<ConnectorStatus[]>

/**
 * Add a connector and start its sign-in.
 * @param connector - the connector.
 * @returns the link the person opens to approve access, or nothing when the stored sign-in still works.
 *   The connector row is persisted before authorization starts; a failed or unstarted sign-in rolls it back.
 */
connect(connector: ConnectorChoice): Promise<{ authorizeUrl?: string }>

/**
 * Sign out of a connector and remove it.
 * @param id - the connector id.
 */
disconnect(id: string): Promise<void>

/**
 * List the website sessions the person added.
 * @returns the sessions.
 */
sites(): Promise<SiteStatus[]>

/**
 * Add a website session and open its sign-in window on this machine. The session and its profile binding are
 * persisted before the window opens; if the window cannot open, the stored entry is rolled back.
 * @param site - the website.
 * @returns the id the session is stored under.
 */
addSite(site: SiteChoice): Promise<{ id: string }>

/**
 * Open a session's sign-in window again, to sign in afresh or to check the account.
 * @param id - the session id.
 */
openSite(id: string): Promise<void>

/**
 * Return the loopback DevTools relay endpoint of an enabled website session's browser.
 * The browser launches or attaches on the first DevTools request; no launch happens here.
 * @param id - the session id.
 * @returns the HTTP DevTools relay base URL that serves `/json/version`.
 */
siteEndpoint(id: string): Promise<string>

/**
 * List the local Chrome-family profiles website sessions can use. Only Local State metadata and lock state are read.
 * @param refresh - read the profiles again now instead of allowing a cached listing.
 * @returns the browser source, profiles and an actionable non-fatal note when none can be listed.
 */
chromeProfiles(refresh?: boolean): Promise<ChromeProfilesListing>

/**
 * Change a website session's browser profile binding, validating the directory key and resolving it against the
 * profiles discovered for the platform's Chrome user-data directory. A browser running under the previous binding
 * is closed before the new binding is stored.
 * @param id - the session id.
 * @param profile - the Chrome profile to use or the dedicated isolated profile.
 */
setSiteProfile(id: string, profile: SiteProfileBinding): Promise<void>

/**
 * Remove a website session with its browser profile and playbook.
 * @param id - the session id.
 */
removeSite(id: string): Promise<void>

/**
 * Turn a website session on or off, rename it, or record whether the person is signed in.
 * @param id - the session id.
 * @param change - what changes.
 */
setSite(id: string, change: SiteChange): Promise<void>

/**
 * List the apps installed on this machine (App Control).
 * @param refresh - read the list again instead of the one kept for two minutes.
 * @returns the apps, each with the id it is connected under, if any.
 */
installedApps(refresh?: boolean): Promise<InstalledAppRow[]>

/**
 * List the connected apps.
 * @returns the apps with what their probe and first server run found.
 */
apps(): Promise<AppStatus[]>

/**
 * Connect an installed app: probe it, generate its MCP server, run the server once to check its tools, offer it to
 * agents, and (unless `build` is false) start an agent session that builds and tests its own operations and guide.
 * Connecting an app again probes it afresh under the same id.
 * @param app - the app's key, whether to open it once to map its main window, and whether to start the builder.
 * @returns the id it is connected under.
 */
connectApp(app: AppChoice): Promise<{ id: string }>

/**
 * Start an agent session that builds, fixes or re-checks a connected app's tested operations and guide: it fixes the
 * problems agents reported with its tools, re-checks them after the app was updated, or builds them the first time.
 * @param id - the app's id.
 * @returns the session doing the work, which the person can open.
 */
improveApp(id: string): Promise<{ sessionId: string }>

/**
 * Probe a connected app again, for a new version or a changed setup.
 * @param id - the app's id.
 * @param map - open it once to map its main window.
 */
refreshApp(id: string, map?: boolean): Promise<void>

/**
 * Offer a connected app to agents, or stop offering it while keeping its profile and playbook.
 * @param id - the app's id.
 * @param enabled - the new state.
 */
setApp(id: string, enabled: boolean): Promise<void>

/**
 * Disconnect an app and delete its server, profile and playbook.
 * @param id - the app's id.
 */
removeApp(id: string): Promise<void>

/**
 * Never let agents use an app, or let them again. While it is blocked its own tools are off, it cannot be connected,
 * and the whole-desktop tools neither open, read, picture nor operate it.
 * @param key - the app's key in the installed-app list, or that of a connected app.
 * @param blocked - whether agents must not use it.
 */
setAppBlocked(key: string, blocked: boolean): Promise<void>

/**
 * The apps agents must not use, for the tools that operate the desktop.
 * @returns the blocked apps, as they stand now.
 */
blockedApps(): readonly BlockedAppEntry[]

/**
 * List the built-in and directory skills.
 * @returns the directory skills.
 */
skills(): Promise<SkillStatus[]>

/**
 * Install a directory skill.
 * @param id - the skill id.
 */
installSkill(id: string): Promise<void>

/**
 * Remove a skill the directory installed.
 * @param id - the skill id.
 */
removeSkill(id: string): Promise<void>
```

Source: [`packages/mcp/mcp-directory/src/types.ts`](../../packages/mcp/mcp-directory/src/types.ts)

<a id="ctxmcpmanager--mcpservermanager"></a>

### `ctx.mcpManager` — `McpServerManager`

The manager service. Reconciliation and `restart` serialize instance replacement. Probes run independently and are cancelled before replacement or disposal waits for their cleanup.

```ts cordis-catalog
/**
 * Read configured and registered servers and retained runtime records without mounting or probing.
 * @returns configured entries in document order, then registered entries, then retained records for removed entries.
 */
list(): McpManagedServerView[]

/**
 * Contribute one server for the calling plugin's lifetime. A registered
 * entry is enabled while registered; its removal awaits the instance's
 * unmount, so plugin disposal withdraws the server's tools before settling.
 * @param name - server key and tool namespace, unique across configured and registered servers.
 * @param entry - transport, endpoint, and budgets, validated like a configured entry.
 * @returns an idempotent disposer that removes the registration.
 * @throws when the name is taken, the entry is invalid, or the manager is disposed.
 */
register(name: string, entry: McpServerRegistration): () => void

/**
 * Stream server views for a management surface: the current list on
 * subscription, then the complete list again after each status or entry change.
 * @param signal - subscription lifetime; aborting ends only this stream.
 * @returns coalesced server lists until the subscriber or the manager stops.
 */
@Remote({ mode: 'stream' }) async* watch(signal: AbortSignal): AsyncIterable<McpManagedServerView[]>

/**
 * Wait until no listed server is in the first attempt of a connection: `list()` reports none as `connecting` with
 * `attempt: 0`. Every later state counts, including failures, reconnect attempts, and waiting for credentials or
 * authorization. Servers that join while the wait runs are included. Host callers only; this is not a Remote method.
 * @param signal - ends the wait before every server leaves its first attempt.
 * @returns the names still in their first attempt when the signal or manager disposal ended the wait; empty once settled.
 */
async whenSettled(signal: AbortSignal): Promise<string[]>

/**
 * Rebuild one server from its current entry: dispose the live instance (if
 * any) and mount a fresh one with a fresh reconnect budget. Incomplete
 * cleanup blocks replacement until the Host restarts.
 * @param name - the configured or registered server key.
 * @throws when the manager is disposed, no such entry exists, or cleanup is incomplete.
 */
@Remote async restart(name: string): Promise<void>

/**
 * Probe one server for a management surface; see {@link McpServerManager.probe}.
 * @param name - the configured or registered server key.
 * @param signal - caller cancellation.
 * @returns the stage-classified probe outcome and independent cleanup result.
 */
@Remote('probe') probeFromClient(name: string, signal: AbortSignal): Promise<McpProbeResult>

/**
 * Probe one configured server without touching its live instance: resolve
 * the entry's templates, connect, list tools, close. A disabled entry can be
 * probed — that is how a management surface tests it before enabling.
 * Configuration changes and manager disposal cancel the probe.
 * @param name - the configured or registered server key.
 * @param options - probe budget, listing caps, and abort signal.
 * @returns the stage-classified probe outcome and independent cleanup result.
 * @throws when the manager is disposed, the entry is absent or changing, cleanup is
 * incomplete, options are invalid, or a required credentials provider is missing.
 */
async probe(name: string, options?: McpProbeOptions): Promise<McpProbeResult>

/**
 * Start explicit OAuth authorization, retaining the active grant until a successful commit.
 * @param name - configured or registered OAuth entry, including disabled entries.
 * @returns current attempt progress; absent services, changing entries, or failed cleanup reject.
 */
async startAuthorization(name: string): Promise<McpOAuthAttemptView>

/**
 * Cancel the selected attempt and drain its work; an admitted credential commit completes.
 * @param name - managed entry.
 * @param id - selected attempt; stale or absent attempts are ignored.
 */
async cancelAuthorization(name: string, id: McpOAuthAttemptId): Promise<void>

/**
 * Drain authorization, probes, and connections before deleting the local grant; retain client registration.
 * A configuration change before deletion preserves the grant and rejects.
 * @param name - configured or registered OAuth entry; cleanup failure preserves the grant and blocks replacement.
 */
async signOut(name: string): Promise<void>
```

Source: [`packages/mcp/mcp-manager/src/index.ts`](../../packages/mcp/mcp-manager/src/index.ts)

<a id="ctxmcpresources--mcpresourceruntime"></a>

### `ctx.mcpResources` — `McpResourceRuntime`

Scoped resource access plus three tools shared by configured MCP servers.

```ts cordis-catalog
/**
 * Register one server and expose resource tools while that scope has providers.
 * @param server - configured server name, unique in this scope.
 * @param provider - connection-owned resource operations.
 * @returns the effect disposer for this exact registration.
 */
register(server: string, provider: McpResourceProvider): () => void
```

Source: [`packages/mcp/mcp-resources/src/index.ts`](../../packages/mcp/mcp-resources/src/index.ts)

<a id="customize-events"></a>

### `customize/*` events

<a id="customizechanged--emit"></a>

#### `customize/changed` — emit

A server, connector or skill changed; read the page again.

```ts cordis-catalog
/**
 * A server, connector or skill changed; read the page again.
 * @mode emit
 */
'customize/changed'(): void
```

Source: [`packages/customize/customize/src/types.ts`](../../packages/customize/customize/src/types.ts)

<a id="mcp-directory-events"></a>

### `mcp-directory/*` events

<a id="mcp-directorychanged--emit"></a>

#### `mcp-directory/changed` — emit

A server, connector or skill was turned on, off, added, removed, signed in to or signed out of.

```ts cordis-catalog
/** A server, connector or skill was turned on, off, added, removed, signed in to or signed out of.
 * @mode emit
 */
'mcp-directory/changed'(): void
```

Source: [`packages/mcp/mcp-directory/src/index.ts`](../../packages/mcp/mcp-directory/src/index.ts)

<a id="mcp-manager-events"></a>

### `mcp-manager/*` events

<a id="mcp-managerstatus--parallel"></a>

#### `mcp-manager/status` — parallel

A managed server's connection status or authorization view changed; read `list()` for the current authorization view. Emitted while the manager is live and either the entry is configured or registered, or a runtime record remains. Removed entries may emit cleanup failures; `watch` and `list()` report removals. Lifecycle operations do not wait for listeners. Synchronous throws and returned promise rejections are logged without skipping other listeners.

```ts cordis-catalog
/**
 * A managed server's connection status or authorization view changed;
 * read `list()` for the current authorization view. Emitted while the
 * manager is live and either the entry is configured or registered, or a
 * runtime record remains. Removed entries may emit cleanup
 * failures; `watch` and `list()` report removals.
 * Lifecycle operations do not wait for listeners. Synchronous throws and
 * returned promise rejections are logged without skipping other listeners.
 * @param name - the configured `servers` key or registered name.
 * @param status - the status now current for that server.
 * @mode parallel
 */
'mcp-manager/status'(name: string, status: McpManagedServerStatus): void | Promise<void>
```

Source: [`packages/mcp/mcp-manager/src/types.ts`](../../packages/mcp/mcp-manager/src/types.ts)
<!-- END GENERATED cordis-surface -->
