/** Experimental package identities, publication policy, and npm names. */

/**
 * Experimental packages whose npm names omit the experimental prefix, by directory. Every new experimental package
 * belongs here so that promotion keeps its name; isolation checks and plugin-record ownership recognize an unprefixed
 * experimental name only through this map.
 */
export const EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS: Readonly<Record<string, string>> = {
  'packages/experimental/environment-local': '@hackdevcode/dsh-environment-local',
  'packages/experimental/environment-ssh-config': '@hackdevcode/dsh-environment-ssh-config',
  'packages/experimental/environment': '@hackdevcode/dsh-environment',
  'packages/experimental/environment-ssh': '@hackdevcode/dsh-environment-ssh',
  'packages/experimental/cua': '@hackdevcode/dsh-cua',
  'packages/experimental/cua-bundle': '@hackdevcode/dsh-cua-bundle',
  'packages/experimental/cua-macos': '@hackdevcode/dsh-cua-macos',
  'packages/experimental/cua-mcp': '@hackdevcode/dsh-cua-mcp',
  'packages/experimental/cua-windows': '@hackdevcode/dsh-cua-windows',
  'packages/experimental/timeline': '@hackdevcode/dsh-timeline',
  'packages/experimental/frame-forwarding': '@hackdevcode/dsh-frame-forwarding',
  'packages/experimental/client-ui-office-frame-forwarding': '@hackdevcode/dsh-client-ui-office-frame-forwarding',
  'packages/experimental/office-frame-forwarding-bundle': '@hackdevcode/dsh-office-frame-forwarding-bundle',
  'packages/experimental/tool-session-query': '@hackdevcode/dsh-tool-session-query',
  'packages/experimental/session-title-all-prompts-llm': '@hackdevcode/dsh-session-title-all-prompts-llm',
  'packages/experimental/tool-terminal': '@hackdevcode/dsh-tool-terminal',
  'packages/experimental/terminal-panel': '@hackdevcode/dsh-terminal-panel',
  'packages/experimental/tool-ralph': '@hackdevcode/dsh-tool-ralph',
  'packages/experimental/skill-badge': '@hackdevcode/dsh-skill-badge',
  'packages/experimental/hook-protocol': '@hackdevcode/dsh-hook-protocol',
  'packages/experimental/hooks-claude-code': '@hackdevcode/dsh-hooks-claude-code',
  'packages/experimental/hooks-codex': '@hackdevcode/dsh-hooks-codex',
  'packages/experimental/webhook': '@hackdevcode/dsh-webhook',
  'packages/experimental/webhook-github': '@hackdevcode/dsh-webhook-github',
  'packages/experimental/forge-gitlab': '@hackdevcode/dsh-forge-gitlab',
  'packages/experimental/deepseek-chat-import': '@hackdevcode/dsh-deepseek-chat-import',
  'packages/experimental/im': '@hackdevcode/dsh-im',
  'packages/experimental/im-bundle': '@hackdevcode/dsh-im-bundle',
  'packages/experimental/im-session-commands': '@hackdevcode/dsh-im-session-commands',
  'packages/experimental/speech-to-text-deepseek': '@hackdevcode/dsh-speech-to-text-deepseek',
  'packages/experimental/sandbox-policy-git': '@hackdevcode/dsh-sandbox-policy-git',
  'packages/experimental/client-ui-connectors': '@hackdevcode/dsh-client-ui-connectors',
  'packages/experimental/text-to-speech': '@hackdevcode/dsh-text-to-speech',
  'packages/experimental/text-to-speech-deepseek': '@hackdevcode/dsh-text-to-speech-deepseek',
  'packages/experimental/read-aloud': '@hackdevcode/dsh-read-aloud',
  'packages/experimental/client-ui-read-aloud': '@hackdevcode/dsh-client-ui-read-aloud',
  'packages/experimental/read-aloud-bundle': '@hackdevcode/dsh-read-aloud-bundle',
  'packages/experimental/client-ui-sidechat': '@hackdevcode/dsh-client-ui-sidechat',
  'packages/experimental/llm-mock': '@hackdevcode/dsh-llm-mock',
} satisfies Record<`packages/experimental/${string}`, `@hackdevcode/dsh-${string}`>

/** Legacy npm namespace, allowed only in `LEGACY_PREFIXED_EXPERIMENTAL_PACKAGE_DIRECTORIES`. */
export const EXPERIMENTAL_PACKAGE_NAME_PREFIX = '@hackdevcode/dsh-experimental-'

/** Existing experimental packages that keep the legacy prefix until a rename; this list must not grow. */
export const LEGACY_PREFIXED_EXPERIMENTAL_PACKAGE_DIRECTORIES: readonly string[] = [
  'packages/experimental/api-speech-to-text',
  'packages/experimental/auto-review',
  'packages/experimental/badge-skill-bundle',
  'packages/experimental/browser-use-chrome-devtools-mcp',
  'packages/experimental/browser-use-playwright-mcp',
  'packages/experimental/browser-use-runtime',
  'packages/experimental/browser-use-stagehand-native',
  'packages/experimental/claude-code-mods',
  'packages/experimental/client-ui-claude-code-mods',
  'packages/experimental/client-ui-cot-translation',
  'packages/experimental/client-ui-forge',
  'packages/experimental/client-ui-stats',
  'packages/experimental/client-ui-voice-input',
  'packages/experimental/computer-use-cua-driver-mcp',
  'packages/experimental/computer-use-cua-driver-native',
  'packages/experimental/cot-translation-bundle',
  'packages/experimental/forge',
  'packages/experimental/forge-bundle',
  'packages/experimental/forge-github',
  'packages/experimental/forge-session',
  'packages/experimental/inspector',
  'packages/experimental/inspector-profile',
  'packages/experimental/liveshare',
  'packages/experimental/liveshare-protocol',
  'packages/experimental/plugin-market-bundle',
  'packages/experimental/ralph-bundle',
  'packages/experimental/session-inspector',
  'packages/experimental/session-search',
  'packages/experimental/session-titles-bundle',
  'packages/experimental/speech-to-text',
  'packages/experimental/speech-to-text-sensevoice',
  'packages/experimental/subagent-oar',
  'packages/experimental/terminal-bundle',
  'packages/experimental/tool-subagent-oar',
  'packages/experimental/tool-worktree',
  'packages/experimental/translator',
  'packages/experimental/voice-input-bundle',
  'packages/experimental/webworker-packer',
  'packages/experimental/webworker-runtime',
  'packages/experimental/worktree',
]
const unprefixedNames = new Set(Object.values(EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS))

/**
 * Identify an experimental npm package independently of its installed directory.
 * @param name - complete npm package name, without a version or subpath.
 * @returns Whether the name uses the legacy prefix or appears in `EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS`.
 */
export function isExperimentalPackageName(name: string): boolean {
  return name.startsWith(EXPERIMENTAL_PACKAGE_NAME_PREFIX) || unprefixedNames.has(name)
}

/**
 * Find experimental identities in module ids, paths, subpaths, or npm alias specifications.
 * @param reference - package reference or bundler/runtime module identifier.
 * @returns Whether a delimited package name identifies an experimental capability.
 */
export function hasExperimentalPackageReference(reference: string): boolean {
  const normalized = reference.replaceAll('\\', '/')
  return [...normalized.matchAll(/(?:^|[/:\u0000])(@hackdevcode\/[^/@?#:\s]+)(?=$|[/@?#:])/g)]
    .some(([, name]) => name !== undefined && isExperimentalPackageName(name))
}

/**
 * Derive the package-owned plugin record namespace without changing persisted names.
 * @param name - complete experimental npm package name.
 * @returns Capability suffix, or undefined for a non-experimental name.
 */
export function experimentalPackageRecordNamespace(name: string): string | undefined {
  if (!isExperimentalPackageName(name)) return undefined
  return name.slice(name.startsWith(EXPERIMENTAL_PACKAGE_NAME_PREFIX) ? EXPERIMENTAL_PACKAGE_NAME_PREFIX.length : '@hackdevcode/dsh-'.length)
}

/** Experimental packages excluded from public releases and npm baselines. */
export const PRIVATE_EXPERIMENTAL_PACKAGE_DIRECTORIES: readonly string[] = []

/**
 * Whether an experimental package publishes under the default-public policy.
 * @param directory - repository-relative package directory.
 * @param privateDirectories - experimental directories excluded from publication.
 * @returns Whether the package publishes with the dsh family.
 */
export function isPublicExperimentalPackageDirectory(
  directory: string,
  privateDirectories: readonly string[] = PRIVATE_EXPERIMENTAL_PACKAGE_DIRECTORIES,
): boolean {
  return /^packages\/experimental\/[^/]+$/.test(directory)
    && !privateDirectories.includes(directory)
}
