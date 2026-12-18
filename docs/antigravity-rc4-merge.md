# Antigravity work order: finish merging DeepSeek Harness 0.3.0-rc.4 into the port

The reviewer started `git merge refs/upstream/master-2026-12-17` (upstream `9e7a095561`, 0.3.0-rc.4, rebranded with `scripts/upstream-rebrand.ts`, child of the rc.2 import `20eaf20841`) in this worktree, `D:\hdc-port`, branch `port/upstream-0.3.0`. All modify/delete conflicts are already resolved. **254 content conflicts remain** (`git diff --name-only --diff-filter=U`).

## Rules

- Work only in `D:\hdc-port`. Never touch `D:\Hack Dev Code`. Do not commit, push or merge; resolve, `git add`, and stop. The reviewer commits the merge.
- Resolve every conflict by [docs/fork-delta.md](fork-delta.md): keep every fork change it lists, take upstream's change everywhere else. English only: drop any non-English strings, locale files or dictionaries upstream adds.
- **The workflow engine stays.** Upstream rc.4 removed the workflow and Ralph tools (upstream commit `cfe24186a1`, #10511). The fork keeps `packages/workflow/*` (`workflow`, `workflow-ptc`, `tool-workflow`) and `packages/client/ui-workflow-run`, because `packages/hackdev/*`, the base bundle, `apps/cli` and the Web run panel depend on them. Ralph is gone (follow upstream). Where upstream deleted workflow references in shared code (session event map, compaction, catalogs, snapshots, bundles), keep the references the fork's workflow packages need, adapted to upstream's new shape (upstream moved the four persisted workflow payloads into a deprecated `SessionEventMap` augmentation; use it).
- Upstream's other new work comes in whole: computer use stays a built-in plugin (`packages/computer-use/*`), as upstream has it.
- No `any`, no `as unknown`, no new allowance entries, no disabled lint rules. Never open credential files; never write an API key anywhere.

## Done means

No conflict markers anywhere (`git diff --check` and `git grep -n '^<<<<<<<'` clean); `NODE_OPTIONS=--max-old-space-size=8192 npx tsc -b tsconfig.host.json` and `npx tsc -b tsconfig.client.json` pass; `DSH_OXLINT_THREADS=2 npx tsx scripts/run-oxlint.ts` reports 0 errors; regenerate generated files with their scripts (`gen-tsconfig-paths`, `gen-tool-catalog`, `gen-config-catalog`, `gen-cordis-catalog`, `gen-client-catalog`, `gen-cli-help`, `gen-sdk-preset-patches`, `gen-persistence-catalog`); the tests of every package you touched pass (`npx vitest run <paths>`, with `TEMP`/`TMP` set to `%LOCALAPPDATA%\hackdev-test-tmp`). Add a section on rc.4 to `docs/upstream-port-0.3.0.md` and the `refs/upstream/master-2026-12-17` row to `docs/fork-delta.md`.

## Status

Write `- \`R1: done\` - ...` (or `partly done`) here when finished, with what you resolved and anything left for the reviewer.

## Conflicts at the start

```
     41 apps/web/tests
      9 packages/client/ui-sidebar-documentpreview
      8 apps/desktop/tests
      6 packages/client/ui-plugin-manager
      6 packages/client/ui-chat
      6 packages/bundle/web-app
      5 packages/api/session-controller
      4 packages/computer-use/cua
      4 apps/desktop/src
      3 packages/experimental/inspector
      3 packages/client/ui-workspace
      3 packages/client/ui-settings-models
      3 packages/client/ui-schedule
      3 packages/client/ui-model-selection
      3 packages/client/ui-conversation
      3 packages/client/remote-connection
      3 packages/bundle/sdk-preset
      3 packages/bundle/base
      2 packages/shell/tool-bash
      2 packages/experimental/im-bundle
      2 packages/experimental/im
      2 packages/experimental/client-ui-voice-input
      2 packages/experimental/client-ui-exec-host
      2 packages/experimental/client-ui-connectors
      2 packages/computer-use/app-cast
      2 packages/client/ui-sidebar
      2 packages/client/ui-settings-web-search
      2 packages/client/ui-settings-subagent
      2 packages/client/ui-settings-shell
      2 packages/client/ui-settings-agent-loop
      2 packages/client/ui-settings-account
      2 packages/client/ui-primitives
      2 packages/client/ui-plugin-market
      2 packages/client/ui-permission-presets
      2 packages/client/ui-entry-customization
      2 packages/client/ui-agent-preset
      2 apps/cli/tests
      1 tsconfig.client.json
      1 tsconfig.base.json
      1 snapshots/web/tool-details
      1 snapshots/web/goal-multi-turn-actions
      1 snapshots/web/deepseek-messages-chat
      1 snapshots/web/creation-recommendations
      1 snapshots/web/changed-files-turn
      1 snapshots/session/timeline-follow-chat
      1 snapshots/session/office-skills-no-renderer
      1 snapshots/sdk/session-title-stability
      1 scripts/run-gates.ts
      1 scripts/plugin-preview-assets.spec.ts
      1 scripts/optional-bundles.spec.ts
      1 scripts/gen-tool-catalog.ts
      1 pnpm-lock.yaml
      1 packages/util/official-bundles
      1 packages/test-support/client-runtime
      1 packages/test-support/agent-loop-testkit
      1 packages/session/session-persistence-jsonl
      1 packages/session/message-quotes
      1 packages/session-query/session-log-export
      1 packages/sandbox/sandbox
      1 packages/media/speech-to-text-whisper
      1 packages/mcp/mcp-account
      1 packages/lsp/lsp-stdio
      1 packages/lsp/lsp
      1 packages/extensions/ui-cordis
      1 packages/extensions/plugin-recommendations
      1 packages/extensions/cordis-host-runner
      1 packages/extensions/cordis-client-runner
      1 packages/experimental/worktree
      1 packages/experimental/voice-input-bundle
      1 packages/experimental/tool-terminal
      1 packages/experimental/timeline
      1 packages/experimental/session-search
      1 packages/experimental/session-inspector
      1 packages/experimental/session-auto-resume
      1 packages/experimental/read-aloud-bundle
      1 packages/experimental/liveshare
      1 packages/experimental/client-ui-stats
      1 packages/experimental/client-ui-slot-inspector
      1 packages/experimental/client-ui-read-aloud
      1 packages/experimental/client-ui-im-connector
      1 packages/experimental/client-ui-forge
      1 packages/experimental/client-ui-cot-translation
      1 packages/experimental/client-ui-claude-code-mods
      1 packages/experimental/auto-review
      1 packages/deliverables/workspace-changes
      1 packages/core/tools
      1 packages/core/system-prompt
      1 packages/computer-use/cua-windows
      1 packages/client/ui-user-questions
      1 packages/client/ui-trajectory
      1 packages/client/ui-tool
      1 packages/client/ui-theme
      1 packages/client/ui-subagent
      1 packages/client/ui-skill
      1 packages/client/ui-sidebar-terminal
      1 packages/client/ui-sidebar-right
      1 packages/client/ui-sidebar-files
      1 packages/client/ui-sidebar-browser
      1 packages/client/ui-shortcuts
      1 packages/client/ui-settings-session-log
      1 packages/client/ui-settings-general
      1 packages/client/ui-session-panel
      1 packages/client/ui-secret-mask
      1 packages/client/ui-reference
      1 packages/client/ui-plugin-recommendations
      1 packages/client/ui-plan
      1 packages/client/ui-open-in-app
      1 packages/client/ui-message-feedback
      1 packages/client/ui-layout
      1 packages/client/ui-jobs
      1 packages/client/ui-input-trigger
      1 packages/client/ui-goal
      1 packages/client/ui-file-drag
      1 packages/client/ui-file-actions
      1 packages/client/ui-directory-picker-browse
      1 packages/client/ui-deliverables
      1 packages/client/ui-creation-recommendations
      1 packages/client/ui-connector-account
      1 packages/client/ui-commands
      1 packages/client/ui-brand-official
      1 packages/client/ui-approval
      1 packages/client/ui-agent-team
      1 packages/client/ui-action-cards
      1 packages/client/ui-account-notifications
      1 packages/client/locale
      1 packages/browser-use/browser-use-runtime
      1 packages/boot/app-boot
      1 packages/api/remotes
      1 packages/account/deepseek-chat-import
      1 package.json
      1 docs/tool-catalog.md
      1 docs/subsystems/product-telemetry.md
      1 docs/config-catalog.md
      1 apps/web/package.json
      1 apps/cli/src
      1 apps/cli/package.json
      1 AGENTS.md
```
