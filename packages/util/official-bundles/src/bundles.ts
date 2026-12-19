/** The bundle package names the dsh installation selects, offers, installs on demand, or retires. */

/** Installation-owned defaults used when a shipped profile is first opened. */
export interface ProfileTemplate {
  /** Ordered bundle layer list. */
  bundles: readonly string[]
}

/** The shipped profile templates auto-initialized on first use, by name. */
export const PROFILE_TEMPLATES = {
  acp: {
    bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-acp-app'],
  },
  web: {
    bundles: [
      '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app',
      '@hackdevcode/dsh-experimental-plugin-market-bundle', '@hackdevcode/dsh-experimental-session-search',
      '@hackdevcode/dsh-experimental-tool-worktree',
      '@hackdevcode/dsh-experimental-voice-input-bundle',
      '@hackdevcode/dsh-read-aloud-bundle',
      '@hackdevcode/dsh-experimental-terminal-bundle',
      '@hackdevcode/dsh-client-ui-exec-host',
      '@hackdevcode/dsh-session-auto-resume',
    ],
  },
  headless: {
    bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-headless'],
  },
  sdk: {
    bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-sdk-app'],
  },
  'sdk-preset': {
    bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-sdk-app', '@hackdevcode/dsh-sdk-preset'],
  },
  'sdk-minimal': {
    bundles: ['@hackdevcode/dsh-sdk-minimal'],
  },
  'cua-mcp': {
    bundles: ['@hackdevcode/dsh-cua-mcp'],
  },
} as const satisfies Record<string, ProfileTemplate>

/**
 * Installation-owned bundle tuples that earlier releases wrote into a shipped profile; app-boot replaces an exact
 * match of any one with the {@link PROFILE_TEMPLATES} entry of the same name and leaves every other list untouched.
 */
export const INSTALLATION_OWNED_PROFILE_TUPLES: Readonly<Record<string, readonly (readonly string[])[]>> = {
  headless: [['@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app', '@hackdevcode/dsh-headless']],
  web: [
    // Web profiles from before desktop and Chrome control was on by default.
    ['@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app'],
    // Web profiles from before the plugin marketplace was on by default.
    ['@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app', '@hackdevcode/dsh-cua-bundle'],
    // Web profiles from before agents could search earlier sessions by default.
    [
      '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app', '@hackdevcode/dsh-cua-bundle',
      '@hackdevcode/dsh-experimental-plugin-market-bundle',
    ],
    // Web profiles from before agents could create git worktrees by default.
    [
      '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app', '@hackdevcode/dsh-cua-bundle',
      '@hackdevcode/dsh-experimental-plugin-market-bundle', '@hackdevcode/dsh-experimental-session-search',
    ],
    // Web profiles from before offline voice input, local Kokoro read-aloud, and persistent terminals were on by default.
    [
      '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app', '@hackdevcode/dsh-cua-bundle',
      '@hackdevcode/dsh-experimental-plugin-market-bundle', '@hackdevcode/dsh-experimental-session-search',
      '@hackdevcode/dsh-experimental-tool-worktree',
    ],
    // Web profiles from before CUA moved into the built-in web-app bundle.
    [
      '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app', '@hackdevcode/dsh-cua-bundle',
      '@hackdevcode/dsh-experimental-plugin-market-bundle', '@hackdevcode/dsh-experimental-session-search',
      '@hackdevcode/dsh-experimental-tool-worktree',
      '@hackdevcode/dsh-experimental-voice-input-bundle',
      '@hackdevcode/dsh-read-aloud-bundle',
      '@hackdevcode/dsh-experimental-terminal-bundle',
    ],
    // Web profiles from before Sessions cut off by a crash or restart resumed on their own.
    [
      '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app',
      '@hackdevcode/dsh-experimental-plugin-market-bundle', '@hackdevcode/dsh-experimental-session-search',
      '@hackdevcode/dsh-experimental-tool-worktree',
      '@hackdevcode/dsh-experimental-voice-input-bundle',
      '@hackdevcode/dsh-read-aloud-bundle',
      '@hackdevcode/dsh-experimental-terminal-bundle',
      '@hackdevcode/dsh-client-ui-exec-host',
    ],
    // Web profiles from before remote SSH execution hosts were on by default.
    [
      '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app',
      '@hackdevcode/dsh-experimental-plugin-market-bundle', '@hackdevcode/dsh-experimental-session-search',
      '@hackdevcode/dsh-experimental-tool-worktree',
      '@hackdevcode/dsh-experimental-voice-input-bundle',
      '@hackdevcode/dsh-read-aloud-bundle',
      '@hackdevcode/dsh-experimental-terminal-bundle',
    ],
  ],
}

/** Bundles an earlier release shipped and the installation no longer carries; app-boot removes them from profiles. */
export const RETIRED_BUNDLES: ReadonlySet<string> = new Set([
  // The Web composition mounts Schedule itself
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.0-rc.2/schedule-bundle-retired/guide.md)).
  '@hackdevcode/dsh-experimental-schedule-bundle',
  '@hackdevcode/dsh-experimental-agent-team-profile',
  '@hackdevcode/dsh-experimental-ralph-bundle',
  // The Web composition mounts personalized recommendations itself
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.2-rc.5/personalized-recommendations-bundle-retired/guide.md)).
  '@hackdevcode/dsh-personalized-recommendations',
  // The Web composition mounts the DeepSeek chat import row itself; the package stays installed as its plugin
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.4/deepseek-chat-import-bundle-retired/guide.md)).
  '@hackdevcode/dsh-deepseek-chat-import',
  // The Web composition mounts desktop and Chrome control directly via web-app/cua.patch.yml.
  '@hackdevcode/dsh-cua-bundle',
])

/** The bundle list a `hackdev plugin` init uses for a name with no shipped template. */
export const DEFAULT_PROFILE_BUNDLES: readonly string[] = ['@hackdevcode/dsh-base']

/**
 * The bundles the dsh installation ships for a person to switch on: each a
 * runtime dependency of the installation that declares `dsh.bundle.patch`,
 * an `icon`, and `./locale/*.json` display metadata, selected by no shipped
 * template, and offered switched off by the plugin manager when listed
 * ([rationale](../../../../.agents/notes/archived/process/2026-09-15-shipped-optional-bundles.md),
 * [admission](../../../../.agents/notes/implemented/architecture/2026-09-21-experimental-capabilities-as-optional-bundles.md)).
 */
export const OPTIONAL_BUNDLES = [
  '@hackdevcode/dsh-timeline',
  '@hackdevcode/dsh-office-frame-forwarding-bundle',
  '@hackdevcode/dsh-experimental-badge-skill-bundle',
  '@hackdevcode/dsh-experimental-session-titles-bundle',
  '@hackdevcode/dsh-experimental-cot-translation-bundle',
  '@hackdevcode/dsh-experimental-auto-review',
  '@hackdevcode/dsh-experimental-inspector-profile',
  '@hackdevcode/dsh-experimental-liveshare',
  '@hackdevcode/dsh-experimental-forge-bundle',
  '@hackdevcode/dsh-client-ui-connectors',
  '@hackdevcode/dsh-hooks-claude-code',
  '@hackdevcode/dsh-hooks-codex',
  '@hackdevcode/dsh-im-bundle',
] as const satisfies readonly string[]

/** Public DSH release members available through the ordinary on-demand bundle installer. */
export const ON_DEMAND_BUNDLES = [
  '@hackdevcode/dsh-subagent-claude-code',
  '@hackdevcode/dsh-subagent-codex',
] as const satisfies readonly string[]

/**
 * The official connector bundles: public DSH release members published at the DSH version and installed separately.
 * The installation does not ship them, and the plugin manager does not list one until a profile installs it.
 * `OFFICIAL_CONNECTOR_CATALOG` embeds their metadata in this order.
 */
export const CONNECTOR_BUNDLES = [
  '@hackdevcode/dsh-notion',
  '@hackdevcode/dsh-linear',
] as const satisfies readonly string[]
