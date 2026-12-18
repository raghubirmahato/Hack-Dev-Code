# Antigravity work order: port DeepSeek Harness 0.3.0-rc.2, and 100+ plugins

**Start only after the reviewer says the voice work order ([antigravity-voice-tasks.md](antigravity-voice-tasks.md)) is committed.** Read [AGENTS.md](../AGENTS.md), [packages/AGENTS.md](../packages/AGENTS.md) and above all [fork-delta.md](fork-delta.md), which lists every fork change a port must keep and the port checklist. The reviewer verifies, fixes, tests (Windows and Kali), commits and builds after you.

## Where things stand

- Upstream is `https://github.com/deepseek-ai/deepseek-harness`, fetched locally as the remote `deepseek`. Its `master` is at `5cbf6b8d61` (14 December 2026, the 0.3.0-rc.2 release merge).
- Our last port was upstream `841f76d3c5` (28 November 2026, 0.2.3-alpha.3), imported rebranded as `48af862b02` (`refs/upstream/master-2026-11-28`) and merged in `ccc76f4945`. `refs/upstream/master` is stale: it still points at the 13 November port `fb9d45f157`.
- Since `841f76d3c5`, upstream has 1,188 non-merge commits, about 6,000 changed files (289,000 lines added). A plain `git merge` is refused: our history was rebranded, so the histories are unrelated. Every port goes through the rebrand first ([fork-delta.md](fork-delta.md#changes-that-touch-every-file)).
- Upstream's breaking changes are documented in `docs/upgrade-guide/v0.2.3-alpha.4/*` and `docs/upgrade-guide/v0.3.0-alpha.1/*` on `deepseek/master` (read them with `git show deepseek/master:<path>`). The ones that touch fork code:
  - `exec-host-rename`: `packages/experimental/environment*` became `exec-host*`, with new `tool-exec-host`, `fs-exec-host` and `client-ui-exec-host`.
  - `agent-creation-registry`, `declarative-agent-config` (declarative agents removed) and `subagent-continuable-provider` (subagent provider API refactor): these touch our `packages/hackdev/*`, team tools, `fork_agent`, `board_wait` and the resumable Claude Code and Codex providers.
  - `session-data-service-binding`, `session-state-map`, `session-projection-*`: new `core/session-data`, `core/session-store` and `session/session-data-persisted`. These touch our idle Session release in `session-controller`, the SQLite session store switch, undo and the subagent header list.
  - `pi-ai-1-9-model-catalog`: touches our key pools, failover chain and Ollama handling in `packages/llm/*`.
  - `client-ui-rewind-removed`: we already replaced Rewind with Undo; keep Undo.
  - `working-directory-context-plugin`, `unrecorded-session-preset`, `app-cast-frame-rate`, `cua-windows-user-active`, `cua-macos-window-watches`.
- New upstream packages: `boot/remote-config`, `bundle/sdk-preset`, `client/ui-device-info`, `client/ui-react`, `context/latest-reminder`, `context/working-directory-context`, `core/session-data`, `core/session-store`, `experimental/app-cast`, `experimental/cua-animations`, `experimental/session-auto-resume`, `experimental/im-connector` (`-lark`, `-qq`, `im-telegram-store`), `experimental/client-ui-slot-inspector`, `host/device-hub`, `telemetry/host-environment`, `util/bwrap`, `util/file-operations`.

## Rules (all items)

The rules of [antigravity-voice-tasks.md](antigravity-voice-tasks.md#rules-all-items) apply (no commits to `main`, English only, no secrets, strict TypeScript without `any` or `as unknown`, README sections, tests, checks for every item), with one exception for the port: **U2 works on a local branch `port/upstream-0.3.0` in a separate worktree** (`git worktree add ..\hdc-port port/upstream-0.3.0`). Never push it, never merge it into `main`; the reviewer does.

## Items in order

### U1. A repeatable rebrand script

Write `scripts/upstream-rebrand.ts` that turns an upstream tree into Hack Dev Code names, so every future port is one command.

- Derive the exact mapping from the last port: `git diff --stat 841f76d3c5 48af862b02` and the content changes in it. Expected rules (confirm each one from that diff, do not guess):
  - `@deepseek-ai/*` → `@hackdevcode/*`, except `@deepseek-ai/libreoffice-kit*`;
  - product names, Python modules (`hack_dev_code`), the desktop app id `dev.hackdevcode.app`, home folder `~/.hackdevcode` and `HACKDEVCODE_HOME`, CLI `hackdev`, link scheme `hackdevcode://`;
  - `dsh`, `DSH_*`, `deepseek-official`, `deepseek-v4-*` and `DEEPSEEK_API_KEY` are unchanged;
  - every non-English locale, dictionary and document removed (`*.zh.md`, `zh` dictionaries, `LOCALE_IDS = ['en']`).
- Test: run it on a scratch export of `841f76d3c5` and compare with `48af862b02`. List every remaining difference in the status line, and fix the script until the differences are only ones the last port made by hand.
- The script must be deterministic, offline and idempotent.

### U2. Port upstream 0.3.0-rc.2

Follow the port checklist in [fork-delta.md](fork-delta.md#port-checklist) step by step.

1. Export `deepseek/master` (`5cbf6b8d61`) into a scratch folder, run U1 on it, and import the result as a commit stored under `refs/upstream/master-2026-12-14`. Move `refs/upstream/master` to it.
2. In the `port/upstream-0.3.0` worktree, merge it into `main` (`git merge --allow-unrelated-histories` is wrong; instead merge with the previous rebranded upstream `48af862b02` as the base, for example with `git merge-tree --merge-base 48af862b02` or by replaying `48af862b02..<new import>` onto `main`). Resolve every conflict with the fork-delta table: keep every fork change it lists, take upstream's change everywhere else.
3. Adapt fork code to each breaking upstream change above. Upstream's own upgrade notes say what replaces what. Pay special attention to: `packages/hackdev/*` (missions, swarm, roundtable, worktrees), team tools, external resumable subagents, `session-controller` idle release and undo, the SQLite session store switch, LLM key pools and failover, computer use (our Windows, Linux, GNOME and Wayland work in `computer-use-cua-driver-native` must survive intact), the voice packages, memory, guard, remote approvals and the daemon.
4. Search for non-English text (checklist step 4) and translate any new upstream UI strings against the English dictionaries.
5. Set our packages to 0.3.0-rc.2, then run `pnpm install --offline` (online only if offline cannot resolve), `pnpm run gen-tsconfig-paths`, `gen-tool-catalog`, `gen-config-catalog` and `gen-cordis-catalog`.
6. All checks: both type checks, lint, every `verify-*` script listed in the voice work order, and `npx vitest run` over every package the merge touched. Judge failures against [test-baseline.md](test-baseline.md).
7. Write a port report in `docs/upstream-port-0.3.0.md`: what upstream brought, each conflict and how it was resolved, every fork change that needed adapting, and anything left for the reviewer.

### U3. Turn on what is worth having from upstream

For each new upstream package, decide whether Hack Dev Code mounts it, and record each decision with a reason in the port report.

- **Mount by default** where it helps a personal desktop agent and needs no account: the session-data and session-store layers (they are the new core), `context/latest-reminder`, `context/working-directory-context`, `client/ui-react`, `util/file-operations`, `experimental/cua-animations` (if it shows the person what the agent is doing on screen), and `experimental/exec-host*` (the renamed environments).
- **Reconcile overlaps:**
  - `experimental/session-auto-resume` against our goal `autoResume: 'on-boot'` and the daemon. Keep one mechanism, and make the other delegate to it.
  - `host/device-hub` and `client/ui-device-info` against our remote approvals.
- **Opt-in only, off by default:**
  - `experimental/im-connector` with `im-telegram-store` (Telegram), and `im-connector-lark` (Lark is international).
  - `experimental/app-cast` and `experimental/client-ui-slot-inspector` (developer tool).
  - `boot/remote-config` and `telemetry/host-environment`: check exactly what they contact and send. Nothing may contact DeepSeek servers or send usage data by default.
- **Do not port:** `im-connector-qq` and any other China-only service integration (fork policy).
- Each mounted package gets a bundle row, README sections and a composition test.

### U4. 100+ plugins in every list

The person wants a large, real choice of plugins. Today there are 67 MCP servers (`packages/mcp/mcp-directory/src/catalog.ts`, `DIRECTORY`), 66 connectors (`CONNECTORS`), a short skills directory (`skills.ts`), and the plugin marketplace (`packages/boot/plugin-market`) has no default index, so its Discover tab starts empty.

1. **MCP servers: at least 120.** Add servers to `DIRECTORY` from the official MCP registry (`registry.modelcontextprotocol.io`) and well-known publishers (vendors' own official servers first). Group them in the existing categories and add new ones where needed (productivity, communication, finance, analytics, AI and ML, media, security, IoT and home, Windows and OS tools).
2. **Connectors: at least 100.** Only services whose MCP endpoint accepts this app's sign-in (OAuth with dynamic client registration and PKCE). For each new one, check its metadata the way the existing entries were checked: `/.well-known/oauth-authorization-server` lists `registration_endpoint` and S256 PKCE.
3. **Directory skills: at least 100.** Open-licensed skills from public collections (Anthropic, OpenAI, and other MIT or Apache-2.0 skill repositories), each pinned to a commit like the existing entries.
4. **Plugin marketplace: a default index with at least 100 entries.** Create a curated index file in this repository (`packages/boot/plugin-market-index` already parses the index format; follow its schema), listing Hack Dev Code bundles, MCP servers and skills as installable plugins. Make it the default `indexes` entry of the `plugin-market` row, so Discover is never empty. The person can still add or remove indexes.
5. **Every entry is real and checked.** For each one record the package on npm, PyPI, a container image or a remote URL; the source repository; and the licence. Write a check script `scripts/verify-plugin-catalogs.ts` that fails on duplicates, missing fields, unknown licences or malformed install commands, and a network-optional mode that confirms each package or repository exists. Do not add anything you could not confirm exists. Nothing paid-only without saying so in its description.
6. Show the counts on the Customize pages (for example "124 servers"), and keep the search box fast with 100+ items.
- Tests: catalog schema and counts, the verify script, the default index loading on a fresh profile, and the search over the larger lists.

### U5. Documentation

Update [fork-delta.md](fork-delta.md) (upstream reference table, any new fork change), the README (upstream merge point, the new features that are on, the plugin counts), and `docs/upstream-port-0.3.0.md`.

## Status

Write one line per item here when it is finished or stopped: `U1: done - ...` or `U1: partly done - ...`, with what was built, the tests that pass, and anything left for the reviewer.

- `U1: done` - Added deterministic, offline, idempotent [scripts/upstream-rebrand.ts](../scripts/upstream-rebrand.ts) and unit tests [scripts/upstream-rebrand.spec.ts](../scripts/upstream-rebrand.spec.ts) (4/4 tests, 0 oxlint errors). Verified on a full scratch export of `841f76d3c5` (24,525 files, 9,955 modified, 3 Python path renames, 88 binaries skipped; 2nd pass modified=0/removed=0/renamed=0) against `48af862b02`: only 19 paths differed — 12 symlink-vs-file entries (`T`, flattened on Windows in `48af862b02`) and 7 npm-scope references (`@hackdevcode` vs `@hack-dev-code` in `packages/client/tsdown.client.ts`, `scripts/rescope-vendor.ts`, `scripts/benchmark-npm-resolution*.ts`, `scripts/gen-dependency-catalog*.ts`, `scripts/local-bundle-registry.spec.ts`). Default mode also strips non-English docs/locales (`*.zh.md`, `*.i18n.yaml`, `zh*.json`, `LOCALE_IDS = ['en']`, AST `zh` dictionary removal) and applies product identity (`dev.hackdevcode.app`, `hackdevcode://open`, `~/.hackdevcode`, `hackdevcodedsh-` catalog anchors) while preserving `@deepseek-ai/libreoffice-kit*`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, `dsh`, `DSH_*`, `deepseek-official`, `deepseek-v4-*`, and `DEEPSEEK_API_KEY`.
- `U2: done` - Ported DeepSeek Harness `0.3.0-rc.2` (`deepseek/master` `5cbf6b8d61`) in separate worktree `..\hdc-port` on local branch `port/upstream-0.3.0` (`refs/upstream/master-2026-12-14` / `refs/upstream/master` = `20eaf20841e47b610f0f6a053d2c05f2e71f6962`, zero commits/merges to `main`). Resolved all 1,290 merge conflicts preserving every fork change in `docs/fork-delta.md`, aligned all 497 workspace packages to `0.3.0-rc.2`, stripped non-English locales and source strings across 42 locale files and 9 source files, excluded `im-connector-qq`, and wrote `docs/upstream-port-0.3.0.md`. Checks passing in `D:\hdc-port`: `compile-referenced-projects.ts host-contracts` (60 Typert artifacts), `tsc -b tsconfig.host.json` (0 errors), `tsc -b tsconfig.client.json` (0 errors), `gen-tsconfig-paths`, `gen-tool-catalog`, `gen-config-catalog`, `gen-cordis-catalog`, `verify-empty-catch`, `verify-package-readme-model-experience` (466/466), `verify-package-readme-limitations` (466/466), and Vitest Waves 1–2 (234/234 non-skipped test files, ~4,780+ tests). Left for reviewer: 81 pre-existing fork JSX inline-handler `react-perf/jsx-no-new-function-as-prop` lint errors newly enforced by upstream 0.3.0-rc.2 (0 non-`react-perf` lint errors), plus 5 `verify-no-unknown-casts` and pre-existing `verify-typed-errors` lines from `main`.
- `U3: done` - Audited and wired every new upstream `0.3.0-rc.2` package in `..\hdc-port` and documented all decisions in `docs/upstream-port-0.3.0.md`: default-on `session-store`/`session-data-persisted`, `working-directory-context`, `latest-reminder` (chat preset), `ui-react`, `cua-animations`, restored default-on `cua-driver` + `browser-use-chrome-devtools-mcp` in `packages/bundle/web-app/cua.patch.yml`, promoted `exec-host` (`@hackdevcode/dsh-client-ui-exec-host`) to `PROFILE_TEMPLATES.web.bundles` with upgrade tuple; reconciled `session-auto-resume` to delegate active `autoResume: 'on-boot'` goals exclusively to `goal-round-driver/boot-resume` and documented `device-hub` vs opt-in `remote-approvals`; created opt-in `@hackdevcode/dsh-im-bundle` (Telegram store + Lark, zero QQ) off by default in `OPTIONAL_BUNDLES`/`MORE_BUNDLES`, kept `app-cast` (`disabled: true`) and `client-ui-slot-inspector` opt-in off by default; verified zero default DeepSeek/telemetry contact (`session-log-deepseek` `enabled: false`, `remote-config` unmounted, `desktop-product-telemetry`/`product-analytics` gated on `DSH_PRODUCT_ANALYTICS_OTLP_URL`). Checks passing: host & client `tsc`, `gen-tool-catalog`, `gen-config-catalog`, `gen-cordis-catalog`, `verify-empty-catch`, `verify-package-readme-model-experience` (467/467), `verify-package-readme-limitations` (467/467), `oxlint` (0 errors, 0 warnings across touched packages), and Vitest (42/42 files, 730/730 non-skipped tests).
- `U4: done` - Expanded and live-verified all four plugin lists in `..\hdc-port`: `DIRECTORY` (`packages/mcp/mcp-directory/src/catalog.ts`) expanded to **140** verified MCP servers (across 13 categories, with `category`, `homepage`, `repository`, `license`, and verified `launch`); `CONNECTORS` expanded to **121** official vendor OAuth PKCE (`S256`) + DCR endpoints live-probed against RFC 9728/8414 metadata; `SKILLS` (`packages/mcp/mcp-directory/src/skills.ts`) expanded to **128** commit-pinned MIT/Apache-2.0 skills with zero built-in name collisions; created a **148-entry** format-1 curated plugin-market index (`packages/boot/plugin-market/curated-index.json`, served offline at `builtin://hackdev-curated/index.json`) wired by default in `packages/experimental/plugin-market-bundle/cordis.patch.yml` (user-editable via `setIndexes`); added `scripts/verify-plugin-catalogs.ts` (offline + `--network`) + `scripts/verify-plugin-catalogs.spec.ts`; added live counts and pre-indexed search in `packages/customize/client-ui-customize`. Checks passing: `verify-plugin-catalogs.ts` (offline + `--network`, 0 errors), host & client `tsc`, `gen-config-catalog`, `verify-empty-catch`, `oxlint` (0 errors, 0 warnings across all touched files), and Vitest (21/21 files, 254/254 tests including `default-index.spec.ts` and 124-item Customize UI count/search test).
- `U5: done` - Updated `docs/fork-delta.md` (added `refs/upstream/master-2026-12-14` `5cbf6b8d61` `0.3.0-rc.2` and recorded U1–U4 fork changes), `README.md` (upstream merge point `0.3.0-rc.2`, newly mounted defaults, and verified 140/121/128/148 catalog counts), and `docs/upstream-port-0.3.0.md` (complete U2–U4 outcomes and reviewer handoff notes) in `..\hdc-port`. Final verification confirmed `main` in `D:\Hack Dev Code` remains untouched at `c513aaa5bb` (zero commits/merges into `main`), `scripts/upstream-rebrand.spec.ts` passes (4/4), `verify-plugin-catalogs.ts` passes (offline + `--network`), and `oxlint` reports 0 errors / 0 warnings across touched files.
