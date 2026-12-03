/** Explicit exceptions and Host packages for the published dependency policy. */

/** Packages treated as Client/Host packages without declaring `dsh.client`. */
const CLIENT_FACE_INCLUDE: readonly string[] = []

/** Packages exempted from automatic Client/Host treatment despite declaring `dsh.client`. */
const CLIENT_FACE_EXCLUDE: readonly string[] = [
  '@hackdevcode/dsh-api-session-controller',
  '@hackdevcode/dsh-api-workspace-controller',
]

/** Host-only packages whose peer relays are deliberately flattened. */
const HOST_DEPENDENCY_PACKAGES: readonly string[] = [
  '@hackdevcode/dsh-llm',
  '@hackdevcode/dsh-session',
]

/** Required Cordis services whose Host imports are type-only. */
const REQUIRED_SERVICE_PEERS = {
  '@hackdevcode/dsh-api-terminal-controller': ['@hackdevcode/dsh-subprocess'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Development-only package relationships not represented by source imports. */
const CONFIGURATION_ONLY_DEV_DEPENDENCIES = {
  '@hackdevcode/dsh-client-locale': ['@hackdevcode/dsh-api-remotes'],
  '@hackdevcode/dsh-client-ui-conversation': [
    '@hackdevcode/dsh-api-remotes',
    '@hackdevcode/dsh-client-ui-workspace',
  ],
  '@hackdevcode/dsh-client-ui-model-selection': ['@hackdevcode/dsh-client-ui-input-trigger'],
  '@hackdevcode/dsh-client-ui-sidebar': ['@hackdevcode/dsh-client-ui-workspace'],
  '@hackdevcode/dsh-client-ui-subagent': ['@hackdevcode/dsh-client-ui-input-trigger'],
  '@hackdevcode/dsh-client-ui-theme': ['@hackdevcode/dsh-api-remotes'],
  '@hackdevcode/dsh-client-ui-tool': ['@hackdevcode/dsh-api-remotes'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Workspace packages whose complete runtime surface is safe across duplicate installations. */
const DUPLICATE_SAFE_PACKAGES: readonly string[] = [
  '@hackdevcode/dsh-brand',
  '@hackdevcode/dsh-lazy-require',
  '@hackdevcode/dsh-typert-protocol',
  '@hackdevcode/dsh-util-code-language',
  '@hackdevcode/dsh-util-crypto',
  '@hackdevcode/dsh-util-text-search',
  '@hackdevcode/dsh-util-values',
]

/**
 * Runtime exports whose values remain valid when npm installs another package copy.
 * New entries are forbidden by default. Automated agents must not add an
 * exception; every addition requires explicit human review and a dedicated,
 * prominent heading in the pull request description.
 */
const SAFE_HOST_DEPENDENCY_EXPORTS = {
  '@hackdevcode/dsh-atomic-write': ['withFileLock', 'writeFileAtomic'],
  '@hackdevcode/dsh-deque': ['Deque'],
  // Builds a dispatcher from the resolved proxy policy; the caller owns and closes it.
  '@hackdevcode/dsh-http-proxy': ['createRouteDispatcher'],
  // The Liveshare wire codec and identity helpers are stateless functions over caller-owned values.
  '@hackdevcode/dsh-experimental-liveshare-protocol': [
    'LIVESHARE_CAPABILITIES', 'LIVESHARE_PROTOCOL_VERSION', 'parseRelayFrame', 'parseShareAccessState',
    'parseTunnelWorkerCommand', 'parseTunnelWorkerEvent', 'rawText', 'sendFrame', 'unsupportedFrameRefusal',
    'viewerRequestFields', 'identityFromKey', 'identityKeyOf',
  ],
  // The shipped profile templates are plain data; a consumer reads their bundle names only.
  '@hackdevcode/dsh-official-bundles': ['PROFILE_TEMPLATES'],
  // Messages and assembled blocks are plain data. Each caller owns its assembler.
  '@hackdevcode/dsh-llm': ['BlockAssembler', 'callConfigEquals', 'createUserMessage'],
  '@hackdevcode/dsh-session-format': ['sessionFormatLogFilename'],
  '@hackdevcode/dsh-storage-domain': ['defineDomain'],
  '@hackdevcode/dsh-timeout': ['MAX_TIMER_DELAY_MS'],
  // Both operate only on the caller's subprocess service and handle; the module memoizes only the binary path.
  '@hackdevcode/dsh-util-ripgrep': ['readRipgrepLines', 'spawnRipgrep'],
  '@hackdevcode/schemastery': ['default'],
} as const satisfies HostDependencyExports

/** Runtime exports that require every consumer to resolve the provider's shared peer instance. */
const PEER_REQUIRED_HOST_EXPORTS = {
  // Agent notifications must use the installed Agent and scope dispatch implementation.
  '@hackdevcode/dsh-agent': ['emitAgentEvent'],
  // Profile settings must match the installed Node provider's configuration schema.
  '@hackdevcode/dsh-ptc-runtime-node/configuration': ['resolvePersistentExecution'],
  // CUA mounts the installed provider and shares registry error classes with PTC.
  '@hackdevcode/dsh-ptc-runtime-node': ['default'],
  '@hackdevcode/dsh-tool-registry-ptc': ['PtcToolRegistry'],
  // CUA checks UserQuestionError and preserves AttachmentError from image admission; longEdgeDimensions is pure
  // arithmetic that rides the same peer.
  '@hackdevcode/dsh-attachment': ['admitEncodedImages', 'longEdgeDimensions'],
  '@hackdevcode/dsh-user-questions': ['UserQuestionError'],
  // The tool registry and every subclass rely on `instanceof` against one HarnessError class.
  '@hackdevcode/dsh-error': ['HarnessError'],
  // The Remote plugin uses the injected credential service; its key helper follows that peer.
  '@hackdevcode/dsh-credentials': ['credentialKey'],
  // `instanceof` checks need the translator's own class instance.
  '@hackdevcode/dsh-experimental-translator': ['TranslationError'],
  // Stateless; a safe classification would turn the forge panel's forge and worktree peers into dependencies.
  '@hackdevcode/dsh-experimental-forge': ['changeRequestKey'],
  '@hackdevcode/dsh-experimental-worktree': ['generatedWorktreeName', 'CREATED_RECORD', 'createdWorktreeSchema'],
  // Stateless; the injected WebServer remains a peer.
  '@hackdevcode/dsh-host-webserver': ['normalizeBindAddress'],
  // A server saved from the Connectors form must match the installed MCP manager's server row schema.
  '@hackdevcode/dsh-mcp-manager/server': ['Config'],
  // The forge panel matches ctx.fs failures with `instanceof FsError`.
  '@hackdevcode/dsh-fs': ['FsError'],
  '@hackdevcode/dsh-scope': ['carrierKeyOf', 'createScope', 'scopeChainOf', 'scopeOf', 'scopeTarget'],
  // appendPluginRecord writes through the Session class's private log; pluginRecordOf is stateless.
  // The DeepSeek chat importer validates its seed with the installed Session log validation before storing it.
  '@hackdevcode/dsh-session': ['SESSION_FORMAT_VERSION', 'appendPluginRecord', 'pluginRecordOf', 'validateSessionLog'],
  '@hackdevcode/dsh-session-persistence': ['SessionPersistenceNotFoundError'],
  // Imported titles follow the installed title service's normalization.
  '@hackdevcode/dsh-session-title': ['normalizeSessionTitle'],
  // Error classes have instance identity; CUA and Liveshare throw the registry's own copy so `instanceof` against it matches.
  '@hackdevcode/dsh-tools': ['defineTool', 'ToolArgsError', 'ToolContextUnavailableError', 'RUN_CODE_NAME'],
  // Readers recognize a deadline's TimeoutReason only by `instanceof` against their own copy.
  '@hackdevcode/dsh-timeout': ['deadline', 'timeoutOf'],
  // Imported web tool results must render exactly like the installed web tools' results and cards.
  '@hackdevcode/dsh-tool-web': ['fetchMetaFromValue', 'formatFetchOutput', 'formatSearchOutput', 'searchMetaFromValue'],
} as const satisfies HostDependencyExports

/** Exact import specifier to reviewed runtime exports. */
type HostDependencyExports = Readonly<Record<string, readonly string[]>>

/** Complete configurable input to package dependency classification. */
export interface PackageDependencyPolicy {
  readonly clientFaceInclude: readonly string[]
  readonly clientFaceExclude: readonly string[]
  readonly hostPackages: readonly string[]
  readonly requiredServicePeers?: Readonly<Record<string, readonly string[]>>
  readonly configurationOnlyDevDependencies: Readonly<Record<string, readonly string[]>>
  readonly duplicateSafePackages?: readonly string[]
  readonly safeHostDependencyExports: HostDependencyExports
  readonly peerRequiredHostExports: HostDependencyExports
}

/** Repository dependency policy consumed by verification and benchmarking. */
export const PACKAGE_DEPENDENCY_POLICY: PackageDependencyPolicy = {
  clientFaceInclude: CLIENT_FACE_INCLUDE,
  clientFaceExclude: CLIENT_FACE_EXCLUDE,
  hostPackages: HOST_DEPENDENCY_PACKAGES,
  requiredServicePeers: REQUIRED_SERVICE_PEERS,
  configurationOnlyDevDependencies: CONFIGURATION_ONLY_DEV_DEPENDENCIES,
  duplicateSafePackages: DUPLICATE_SAFE_PACKAGES,
  safeHostDependencyExports: SAFE_HOST_DEPENDENCY_EXPORTS,
  peerRequiredHostExports: PEER_REQUIRED_HOST_EXPORTS,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a package manifest declares a dynamically loaded Client entry. */
export function hasClientDeclaration(dshField: unknown): boolean {
  return isRecord(dshField) && Object.hasOwn(dshField, 'client')
}
