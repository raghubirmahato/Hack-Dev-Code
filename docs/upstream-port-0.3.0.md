# Upstream Port Report: DeepSeek Harness 0.3.0-rc.2

This document records the port of upstream DeepSeek Harness `0.3.0-rc.2` (`deepseek/master` at `5cbf6b8d61`, 14 December 2026) onto Hack Dev Code (`main` at `c513aaa5bb`) in the separate worktree `..\hdc-port` on local branch `port/upstream-0.3.0`.

## Summary

- **Previous upstream base:** `841f76d3c5` (`0.2.3-alpha.3`, 28 November 2026), imported rebranded as `48af862b02` (`refs/upstream/master-2026-11-28`).
- **New upstream target:** `5cbf6b8d61` (`0.3.0-rc.2`, 14 December 2026), rebranded with `scripts/upstream-rebrand.ts` and imported as `20eaf20841e47b610f0f6a053d2c05f2e71f6962` (`refs/upstream/master-2026-12-14`, `refs/upstream/master`).
- **Merge strategy:** Three-way merge on local branch `port/upstream-0.3.0` (merge-base `48af862b02`) inside worktree `..\hdc-port`. Zero commits, pushes, or merges into `main`.
- **Version alignment:** All 27 fork-only workspace packages aligned to `0.3.0-rc.2`; `vendor/im/*` added to `pnpm-workspace.yaml`.
- **Exclusions:** `packages/experimental/im-connector-qq` and all China-only service integrations excluded per fork policy.

## What Upstream 0.3.0-rc.2 Brought

1. **Session data and store architecture (`core/session-data`, `core/session-store`, `session/session-data-persisted`):**
   - Split `SessionStore` and `Session` out of `@hackdevcode/dsh-session` into `@hackdevcode/dsh-session-store`.
   - Introduced `SessionDataService` (`ctx.sessionData`), service-bound `SessionData` / `ReadonlySessionData`, State Map transitions, and `source.data.fork` + `agents.createFromData`.
   - `SessionProjectionRegistry` now injects `sessionData`.
2. **Execution host rename and expansion (`experimental/exec-host*`, `experimental/tool-exec-host`, `fs/fs-exec-host`, `experimental/client-ui-exec-host`):**
   - Renamed `experimental/environment*` packages to `exec-host*` with snapshot RPCs for remote `agent-instructions` and `skill-filesystem` discovery.
3. **Subagent and agent-creation refactors:**
   - Removed declarative agent config; replaced `prepareContinuable` with `continuable: true` on `SubagentProvider`; refactored agent creation to `createFromData`.
4. **LLM and model catalog refactor (`pi-ai` 1.9 + `api/settings-controller`):**
   - Moved `modelCatalog` from `session` remote namespace to `models.catalog` on `ModelController`.
   - Moved `LlmModelInfo.reasoning` off catalog listing onto `ctx.llm.resolveModelInfo(provider, model)`.
   - Added `lastResponse` callback parameter to `toStreamChunks` in `@hackdevcode/dsh-llm-pi-ai`.
5. **Context, UI, and computer-use additions:**
   - `context/latest-reminder`, `context/working-directory-context`, `client/ui-react`, `util/file-operations`, `util/bwrap`, `bundle/sdk-preset`.
   - Retired standalone `packages/bundle/cua-bundle`; Web CUA moved into `packages/bundle/web-app/cua.patch.yml` (`ui-cua.enabled`).
   - Added `computer-use/cua-animations`, `computer-use/app-cast`, `experimental/session-auto-resume`, `host/device-hub`, `client/ui-device-info`, `experimental/im` (`im-connector`, `im-connector-lark`, `im-telegram-store`, `im-session-commands`), `experimental/client-ui-slot-inspector`, `boot/remote-config`, and `telemetry/host-environment`.

## Conflict Resolution and Fork Adaptations

All 1,290 merge conflicts were resolved using `docs/fork-delta.md` (keeping all fork features and taking upstream changes elsewhere):

- **Session controller (`packages/api/session-controller`):**
  - Preserved idle Agent release (`releaseIdleSessionsAfterMinutes`), permanent deletion (`session.delete`), and Undo (`undoLastPrompt` + file restore + checkpoint inheritance).
  - Migrated `createForkChild` in `src/commands.ts` from removed `buildForkSeed` + `ctx.agents.create` to `source.data.fork` + `ctx.agents.createFromData`, appending `agent/inbox/spliced` (`outcome: 'canceled'`) on `handle.agent.session` when `emptyInbox` is true.
  - Updated `src/catalog.ts` (`ensureUsableDefault`) to resolve default reasoning effort via `ctx.llm.resolveModelInfo`.
- **SQLite session store switch (`packages/session/session-store-switch`):**
  - Migrated `SessionStore` import and dependency/tsconfig reference from `@hackdevcode/dsh-session` to `@hackdevcode/dsh-session-store`.
- **Context and skills (`packages/context/agent-instructions`, `packages/skill/skill-filesystem`, `packages/skill/tool-skill`):**
  - Preserved `.claude/skills`, `~/.claude/skills`, `.cursor/rules/**/*.mdc`, `.claude/rules/**/*.md`, `activation.globs`, `requires.toolGroups`, and `whenToUse` alongside upstream `exec-host` snapshot RPCs.
  - Fixed `state.ts` rule-scope matching (`ruleKindForDisplayPath(entry.path)`) and local-host `sourceOf` fallback so `.cursor/rules/*.mdc` updates and `alwaysApply: false` removals reconcile cleanly without interfering with remote snapshot RPCs.
  - Updated exec-host tests to expect `.hackdevcode` remote home paths instead of `.dsh`.
- **LLM and Settings UI (`packages/llm/*`, `packages/client/ui-settings-models`):**
  - Preserved API key pool rotation, failover chain, Ollama local presets, inline thinking/tool-call extraction, and `llm-vision-bridge` image describer row.
  - Adapted `image-describer-controller.ts` from `ctx.remote.session.modelCatalog()` to `ctx.remote.models.catalog()` and `@hackdevcode/dsh-api-settings-controller/types`.
  - Updated `toStreamChunks` callers in `llm-pi-ai` tests for the added `lastResponse` parameter.
- **UI and client components (`ui-subagent`, `ui-workspace`, `ui-chat`, `client-ui-read-aloud`, `client-ui-voice-input`, `client-ui-hackdev`):**
  - Preserved P1 `SubagentCatalogAction` header button alongside upstream `sessionPanelActivities`.
  - Preserved permanent `DeleteSession` action alongside upstream `archiveAllSessions`.
  - Preserved `NewestPromptUndo` alongside upstream `conversation.chat.user-actions` slot.
  - Preserved Hindi/Nepali TTS voices, live phrase dictation, vocabulary offers, and Live talk controls.
  - Updated `packages/hackdev/client-ui-hackdev/tsconfig.json` reference to `../../client/ui-tool/tsconfig.client.json`.
- **Computer use (`computer-use-cua-driver-native`, `cua-windows`, `cua`, `official-bundles`):**
  - Preserved all Windows/Linux/GNOME/Wayland work in `computer-use-cua-driver-native`, `cua-windows/src/capture-fallback.ts`, and `cua/src/mouse-control.ts`.
  - Removed retired `packages/bundle/cua-bundle`, added `@hackdevcode/dsh-cua-bundle` to `RETIRED_BUNDLES`, and added migration tuple in `INSTALLATION_OWNED_PROFILE_TUPLES.web`.
- **Subagents, tools, and worktrees:**
  - Migrated `packages/experimental/worktree/src/index.ts` to `appendPluginRecord`.
  - Migrated `packages/fs/tool-fs-search/src/code-search.ts` from `noMatches` to `exitCode === 1`.
  - Migrated `scripts/gen-tool-catalog.ts` and `subagent-fork-in-process` tests from `prepareContinuable` to `continuable: true`.
  - Updated `packages/guard/*`, `packages/computer-use/computer-use-cua-driver-native/tests/*`, `packages/media/tool-audio/tests/*`, `packages/media/live-talk/tests/*`, `packages/memory/*/tests/*`, and `packages/core/agent-loop/tests/*` to mount `MemorySessionDataService` and `SessionStore` from `@hackdevcode/dsh-session-store`.
- **English-only compliance:**
  - Stripped all non-English built-in dictionaries (`zh`, `ja`, `es`, `fr`, `de`, `ru`, `pt`, `ko`) and fixed circular `Record<FooKey, string>` annotations across 42 `*locale*.ts` files.
  - Replaced Chinese persona prefix in `packages/bundle/{web-app,sdk-preset}/presets/chat.patch.yml`, `packages/computer-use/cua-macos/src/permission-guide.ts`, `packages/context/latest-reminder/src/reminder.ts`, `packages/experimental/im/src/*`, and `packages/experimental/im-telegram-store/src/index.ts`.
  - Kept speech-recognition language labels (`en`, `zh`, `hi`, `ne`, `ja`, etc.) inside the English dictionary of `client-ui-voice-input`.
- **Pruned upstream-only trees:**
  - Removed newly added orphan `benchmarks/*` files and `scripts/verify-doc-budgets.spec.ts` whose parent trees were intentionally removed on `main`.

## U2 Verification Results

- `npx tsx scripts/compile-referenced-projects.ts host-contracts`: **PASS** (60 Typert artifacts generated).
- `npx tsc -b tsconfig.host.json`: **PASS (exit 0)**.
- `npx tsc -b tsconfig.client.json`: **PASS (exit 0)**.
- Generators: `gen-tsconfig-paths`, `gen-tool-catalog`, `gen-config-catalog`, `gen-cordis-catalog`: **all PASS (exit 0)**.
- Gates:
  - `verify-empty-catch`: **PASS (0 silent catches)**.
  - `verify-package-readme-model-experience`: **PASS (466/466 READMEs conform)**.
  - `verify-package-readme-limitations`: **PASS (466/466 READMEs conform)**.
  - `oxlint`: 0 non-`react-perf` errors across 8,853 files (remaining 81 errors are pre-existing fork JSX inline-function props flagged by upstream's newly added `react-perf/jsx-no-new-function-as-prop` rule, plus pre-existing `verify-no-unknown-casts` (5 lines) and `verify-typed-errors` baseline items from `main` — noted for reviewer/follow-up).
- Vitest suites:
  - Wave 1 (131 test files across `hackdev`, `subagent-fork-in-process`, `tool-subagent-control`, `session-controller`, `session-store-switch`, `skill-filesystem`, `tool-skill`, `agent-instructions`, `latest-reminder`, `memory`, `guard`, `remote`, `live-talk`, `ui-subagent`, `ui-workspace`, `ui-settings-models`, `upstream-rebrand`): **131/131 files passed (~3,213 tests)**.
  - Wave 2 (108 test files across `llm-pi-ai`, `llm-vision-bridge`, `llm-usage-ledger`, `computer-use-cua-driver-native`, `cua-windows`, `speech-to-text-whisper`, `text-to-speech-kokoro`, `text-to-speech-piper`, `tool-audio`, `agent-team`, `workflow-ptc`, `tool-terminal`, `official-bundles`, `bundle/web-app`): **103/103 non-skipped files passed (5 skipped, ~1,570 tests)**.

## Upstream 0.3.0 Package Adoption Decisions (U3)

Every new or refactored package introduced in DeepSeek Harness `0.3.0-rc.2` was audited and assigned a clear adoption status:

| Upstream package(s) | Decision | Where mounted / configured | Reason |
|---|---|---|---|
| `core/session-data`, `core/session-store`, `session/session-data-persisted` | **Mounted by default** | `packages/bundle/base/cordis.patch.yml` (`session`, `session-data-persisted`) | Core `0.3.0` session storage and data-layer architecture; required by `session-projection`, `agent`, and `session-controller`. |
| `context/working-directory-context` | **Mounted by default** | `packages/bundle/base/cordis.patch.yml` (`working-directory-context`) | Keeps the active working directory visible in model context without per-preset duplication. |
| `context/latest-reminder` | **Mounted by default** | `packages/bundle/web-app/presets/chat.patch.yml`, `packages/bundle/sdk-preset/presets/chat.patch.yml` | Appends concise latest-turn reminder context in chat preset (`standard` and `ptc` keep `time-context`). |
| `client/ui-react` | **Mounted by default** | `packages/bundle/web-app/cordis.patch.yml` (`client-ui-react`) | Shared React bridge service used by upstream `0.3.0` client UI packages. |
| `util/file-operations` | **Mounted by default (library)** | Imported directly by host file/session packages | Pure utility library replacing scattered file helpers; no standalone plugin row required. |
| `computer-use/cua-animations` | **Mounted by default** | `packages/bundle/web-app/cua.patch.yml` (`cua-animations`, inside `cua-runtime`) | Provides visual pointer/border animations when CUA runtime is active, respecting `blockAnimations`. |
| `computer-use/computer-use-cua-driver-native` & `browser-use-chrome-devtools-mcp` | **Restored by default** | `packages/bundle/web-app/cua.patch.yml` (`cua-provider-registry`, `cua-driver`, `browser-provider-registry`, `chrome`) | Upstream retired `cua-bundle`; restoring these rows in `web-app/cua.patch.yml` keeps Windows/Linux desktop control and Chrome DevTools control working out of the box, with `cua-windows` kept `disabled: true` (opt-in). |
| `experimental/exec-host`, `exec-host-local`, `exec-host-ssh`, `exec-host-ssh-config`, `tool-exec-host`, `fs/fs-exec-host`, `experimental/client-ui-exec-host` | **Mounted by default** | `PROFILE_TEMPLATES.web.bundles` (`@hackdevcode/dsh-client-ui-exec-host`) in `packages/util/official-bundles/src/bundles.ts` | Enables local + SSH execution hosts in the Web profile by default (`allowHostSwitch` stays `false` until configured); prior 8-bundle Web tuple added to `INSTALLATION_OWNED_PROFILE_TUPLES.web` for smooth upgrade. |
| `host/device-hub` & `client/ui-device-info` | **Mounted by default (reconciled with `remote-approvals`)** | `packages/bundle/web-app/cordis.patch.yml` (`device-hub`, `client-ui-device-info`) | Tracks live connected browser peers and remote logout locally with zero external push/relay traffic; complements opt-in `packages/remote/remote-approvals` (`disabled: true` by default), which handles out-of-band RFC 8292 Web Push phone approvals over the user's own tunnel. |
| `experimental/session-auto-resume` | **Opt-in only, off by default (reconciled with goal `autoResume: 'on-boot'`)** | `OPTIONAL_BUNDLES` / `MORE_BUNDLES` (`@hackdevcode/dsh-session-auto-resume`) | Reconciled so one mechanism owns each concern: `goal-round-driver/boot-resume` exclusively owns active `autoResume: 'on-boot'` goals (including daemon `unattendedPreset` and `RECOVERY_NOTE`), while `session-auto-resume` skips and clears markers for `on-boot` goal Sessions and handles ordinary interrupted Sessions when enabled. |
| `experimental/im-bundle` (`im`, `im-session-commands`, `im-connector`, `client-ui-im-connector`, `im-telegram-store`, `im-connector-lark`) | **Opt-in only, off by default** | `OPTIONAL_BUNDLES` / `MORE_BUNDLES` / `EXPERIMENTAL_BUNDLES` (`@hackdevcode/dsh-im-bundle`) | Disabled in every shipped profile template; starts no adapters until explicitly enabled and configured with bot credentials. |
| `computer-use/app-cast` | **Opt-in only, off by default** | `packages/bundle/web-app/cua.patch.yml` (`app-cast`, `disabled: true`) | Screen/window casting requires explicit user opt-in. |
| `experimental/client-ui-slot-inspector` | **Opt-in only, off by default** | `OPTIONAL_BUNDLES` (`@hackdevcode/dsh-experimental-inspector-profile`) | Developer UI slot inspector; remains off unless enabled in Plugins -> More. |
| `boot/remote-config` | **Not mounted (zero default network contact)** | Unmounted in every bundle | Contacts `https://harness.deepseek.com/api/v0/config` with an anonymous user ID; excluded from all default bundles. |
| `session/session-log-deepseek` | **Disabled by default** | `packages/bundle/base/cordis.patch.yml` (`session-log-deepseek`, `config: { enabled: false }`) | Explicitly set `enabled: false` so zero session logs or `host-environment` metadata leave the machine unless the user opts in. |
| `telemetry/host-environment` & `telemetry/host-product-telemetry-otel` | **Zero default telemetry** | `host-environment` is a pure library; `product-analytics` gated on `!process.env.DSH_PRODUCT_ANALYTICS_OTLP_URL` | No outbound telemetry runs without an explicit user-configured OTLP URL. |
| `experimental/im-connector-qq` & `@hackdevcode/cordis-plugin-im-adapter-qq` | **Do not port** | Excluded from repo and `im-bundle` | China-only platform integration outside Hack Dev Code's scope. |

## Curated Plugin Catalogs and Default Market Index (U4)

All four plugin lists were expanded beyond 100+ verified real entries and backed by automated verification:

- **MCP servers (`packages/mcp/mcp-directory/src/catalog.ts` `DIRECTORY`):** **140** verified entries (minimum 120), each carrying `category`, `homepage`, `repository`, `license`, and verified `launch` (`npx` / `uvx` / `streamable-http`) across 13 categories (`developer`, `productivity`, `communication`, `finance`, `analytics`, `ai-ml`, `media`, `security`, `iot-home`, `os-tools`, `data`, `cloud`, `search-docs`).
- **OAuth connectors (`packages/mcp/mcp-directory/src/catalog.ts` `CONNECTORS`):** **121** official vendor remote MCP endpoints (minimum 100), live-probed against RFC 9728 / RFC 8414 metadata to confirm `registration_endpoint` (DCR) and `S256` PKCE.
- **Directory skills (`packages/mcp/mcp-directory/src/skills.ts` `SKILLS`):** **128** open-licensed (`MIT` / `Apache-2.0`) commit-pinned skills (minimum 100) from public vendor/community repositories with zero collisions against built-in skill names.
- **Default curated plugin-market index (`packages/boot/plugin-market/curated-index.json`):** **148** valid format-1 entries (minimum 100) covering Hack Dev Code optional/connector/on-demand bundles, verified npm MCP servers, and commit-pinned Git skills; exposed offline at `builtin://hackdev-curated/index.json` and wired as the default `indexes` entry in `packages/experimental/plugin-market-bundle/cordis.patch.yml` so Discover is never empty on a fresh profile while remaining user-editable via `setIndexes`.
- **Verification & UI:** Added `scripts/verify-plugin-catalogs.ts` (offline default + `--network` live upstream check, plus `scripts/verify-plugin-catalogs.spec.ts`) and live counts + pre-indexed search in `packages/customize/client-ui-customize`.

## Reviewer Handoff Notes

- `main` in `D:\Hack Dev Code` remains untouched at `c513aaa5bb` (zero commits/merges into `main`; only uncommitted U1 rebrand script/test and work-order status lines).
- All U2–U5 port work sits on local branch `port/upstream-0.3.0` inside separate worktree `..\hdc-port`.
- Remaining pre-existing baseline items from `main` flagged by newly stricter upstream `0.3.0-rc.2` rules (not introduced by this port): 81 `react-perf/jsx-no-new-function-as-prop` lint warnings/errors in 11 existing fork TSX files, 5 `verify-no-unknown-casts` lines, and pre-existing `verify-typed-errors` items. All newly written/modified U1–U5 files pass `oxlint` with 0 errors and 0 warnings.
