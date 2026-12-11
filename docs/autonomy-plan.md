# Hack Dev Code: autonomy plan

This plan takes Hack Dev Code toward long unattended runs, stronger multi-agent work, wider OS and media control, and measured self-improvement. It replaces a broader draft. That draft's findings, checked against the code on 2026-12-04 at commit `94c0b7e79b`, are in the [appendix](#appendix-review-of-the-earlier-draft). It extends [roadmap.md](roadmap.md) and does not compete with it: where an item here finishes a roadmap item, it names that item.

Sizes: **S** is under 1 day, **M** is 2–5 days, **L** is 1–2 weeks.

## Rules for every item

1. **Promote by mounting, not by moving.** An experimental package is turned on by a row in `packages/bundle/base/cordis.patch.yml`, `packages/bundle/web-app/cordis.patch.yml` or `packages/bundle/web-app/presets/*.patch.yml`. Upstream-owned packages are never renamed or relocated. New behaviour goes into new packages under `packages/<group>/`, so DeepSeek Harness ports merge cleanly. Every change to upstream code is listed in `docs/fork-delta.md`.
2. **One item, one commit series**, each with tests next to the package (`tests/`). Every item passes these checks on Windows and on Kali:
   - `npx tsc -b tsconfig.host.json` and `npx tsc -b tsconfig.client.json`, with `NODE_OPTIONS=--max-old-space-size=8192`
   - `pnpm run lint`
   - `pnpm run verify-empty-catch`
   - `pnpm run verify-export-jsdoc`
   - `pnpm run verify-plugin-record-callers`
   - `npx vitest run <package>`
3. **Exit criteria are measured.** A behaviour change is judged against the eval scorecard from M0.
4. **Safe defaults for anything unattended or remote.** New autonomy features are opt-in for interactive sessions.
5. **macOS work is labelled untested.** It does not block a milestone until a Mac or a macOS CI runner is available.
6. **Licence gate.** No model or binary with a copyleft or custom licence is bundled. Downloading one on first use, with a SHA-256 check, is allowed when its licence permits that.

## M0. Baseline and measurement (do first)

| # | Item | Size | Done means |
|---|---|---|---|
| 0.1 | **Green baseline.** Fix the leftover Chinese-text expectations, the desktop locale and recovery tests, and the code-block Copy tests. Quarantine each environmental failure with a written reason: symlinks, git, Node ≥24.22.3 for SSH on Kali, and worktree timeouts. | L | Done: [test-baseline.md](test-baseline.md) gives the run settings for each platform and the remaining known failures (Node older than 24.22.3, and one Windows-build CIM check). Most of the 222 Windows and 310 Kali failures were tests broken by the English-only conversion or left from before the 0.2.3-alpha.3 port; three were product issues (a tool hint that pre-empted guards, release summaries still in Chinese, two same-named credit buttons). |
| 0.2 | **Eval harness v0.** `pnpm run eval` ([evals.md](evals.md), `scripts/eval/`) drives the shipped headless CLI in a fresh workspace and home per task and judges each task with an outside check. v0 has the `coding-basic` set (five SWE-style Node.js tasks) and prepares SWE-sweep submissions for `sweep eval`. Each run writes a JSON scorecard to `docs/evals/`. Baselines (2026-12-04): local gemma4:e2b, single agent, 5 of 5 in 848 s; DeepSeek V4.1 Flash (free, through Token Harbor), 5 of 5 in every mode: single 905 s, `hackdev` 1716 s, `hackdev_swarm` 1957 s. The set is too easy to separate the modes or versions, and the pipelines cost about twice the time of one agent on it, so a harder set comes first. Still open: that larger coding set, the local-model set (roadmap item 13), and member tokens in the multi-agent modes. | L | One command reports pass rate, time and tokens for a single agent, `hackdev` and `hackdev_swarm`, and the baseline numbers are recorded. |
| 0.3 | **Persistence catalog scripts.** Restore `scripts/gen-persistence-catalog.ts` and `verify-persistence-catalog`, which the comment at `packages/core/session/src/known-event-types.ts:2-4` names, as an English-only port of upstream's generator (an early fork commit removed the bilingual originals). `verify-v3-event-vocabulary` already has a root script; it needs a `--source-ref` and runs at release time, not in `doc-sync`. | M | Done: the generator reproduces `known-event-types.ts` exactly, writes `docs/persistence-catalog.md` and `docs/experimental-persistence-catalog.md`, and its check runs in `doc-sync`. |
| 0.4 | **A browser that fails to start degrades the session instead of failing it.** `browser-use-runtime` catches the MCP start failure in `agent/created`, hides the browser tools and logs a warning. Update the "rolls back failed discovery" expectation in `mcp.spec`. | S | A session starts with Chrome missing and without browser tools, and both tests pass. Done in `acb913404d`. |
| 0.5 | **Fork-delta document and upstream-sync checklist.** | S | `docs/fork-delta.md` exists. |

## M1. Quick fixes

These items are independent, low-risk, and can go in any order.

| # | Item | Where | Size |
|---|---|---|---|
| 1.1 | Show `whenToUse` in the skill catalog. It is parsed today but never reaches the model. Done in `af2584bdf7`: catalog entries carry the hint after the description; hint-less entries keep their old digest. | `packages/skill/tool-skill/src/index.ts:56-61,341` | S |
| 1.2 | Describe images in parallel, at most 4 at a time, and keep `VisionDescriber.seen` across restarts. Done in `70c87946da`: four at a time; the last 512 handles are kept in `seen-images.json` beside the descriptions. | `packages/llm/llm/src/index.ts:445` | S |
| 1.3 | Quit inspection asks the schedule service host-wide, not only the loaded agents. Done in `29f444edd6`: with the schedule service mounted, any active task counts. | `apps/desktop-host/src/quit-inspection.ts:31` | S |
| 1.4 | The run panel opens finished, failed and cancelled children, not only running ones. Done in `62420543f0`. | `packages/client/ui-workflow-run/src/client/WorkflowRunPanel.tsx:196` | S |
| 1.5 | Unloading auto-review falls back to `ask`, not to `danger-full-access`. Done in `739312e491`: the default preset when it asks, otherwise the asking preset with the widest sandbox. | `packages/experimental/auto-review/src/index.ts:795` | S |
| 1.6 | MCP: after `maxAttempts`, keep probing in the background, backing off from 60 s to 15 min, and register the tools again when the server recovers. Done in `80567f5000`: probes one minute, then two, four, eight and fifteen minutes apart; `reconnect.probe` turns it off. | `packages/mcp/mcp-client/src/connection.ts:263` | M |
| 1.7 | `timeout-policy`: a configurable global default for tools that declare no `timeoutMs`, and a forced kill after a grace period. Done in `74de502737`: `defaultTimeoutMs` (off by default) and `stopGraceMs` (30 s). The tool is left behind, not killed: a call returns without it. | `packages/guard/timeout-policy` | M |
| 1.8 | Disk GC: a periodic spill sweep, plus age and size caps for attachments and checkpoints (defaults 14 days and 2 GiB, configurable). Spill part done in `051bdde257` (sweep every `cleanupIntervalHours`, 24 by default). Attachment and checkpoint cleanup added as opt-in limits (off by default, chosen for M8's self-improvement history): only attachments no Session log names, and only the checkpoints of Sessions that no longer exist, are ever deleted. | `spill-local`, `attachment-local`, `workspace-changes` | M |
| 1.9 | Move `mcp-manager` servers onto the core tool groups, so they survive resume and use the same `load_tools` loader. Tried in `0fb5d3089c` and reverted: a core group loads the whole server, while the per-server loader loads single tools of large servers such as Linear and Notion from a catalog. Done instead by keeping the per-server loader: a resumed or forked agent gets back the tools its Session's last native request declared. | `packages/mcp/mcp-manager/src/index.ts:641` | M |
| 1.10 | Connector sign-in accepts a pre-registered client id and secret, reusing the support that `mcp-client` already has. Done in `45e0debcfc` on the Host side: `clientId` and `clientSecret` in the connect request, kept in the credential store. The Customize page offers them in `90d9273299` (written by the Antigravity agent, reviewed here). | `packages/mcp/mcp-directory/src/oauth.ts` | M |
| 1.11 | Pin installed skills to a commit SHA in a lock file. Done in `8bebb2095f`: `skills-lock.json` records the repository, path and commit of each directory install. Installing a chosen commit is not offered yet. | `packages/mcp/mcp-directory/src/skills.ts:117` | S |
| 1.12 | The site browser keeps passwords in the OS keychain instead of `--password-store=basic`. Needs a decision. Windows is unaffected: Chrome always protects cookies with DPAPI, and both flags are ignored there. On macOS the real keychain shows a prompt that blocks unattended agents; on Linux the store Chrome picks depends on the desktop session, so a browser signed in from the desktop could not read its cookies when an agent starts it over SSH or headless. | `packages/mcp/mcp-directory/src/site-browser.ts:86` | S |
| 1.13 | OCR keeps word boxes and gives the model coordinates, in both the CUA OCR and the vision-bridge OCR. Done in `3003372489`: word boxes from Windows OCR and tesseract; short lines list word centres, and a click by label can hit one word. Checked against real Windows OCR. | `computer-use-cua-driver-native/src/displays.ts:784,842`, `llm-vision-bridge/src/ocr.ts:92` | M |
| 1.14 | `document_render` works for PDFs without loading `skill(office)`. Done in `7a21f1288b`: `document_render` is offered from the first step (`renderWithoutSkill`, on by default). | `packages/document/tool-document/src/index.ts:59` | S |
| 1.15 | `compare_images` at a configurable resolution, with a diff image. Done in `cc468d9071`: `resolution` 32 to 1024, and a stored difference image named by its handle. | `packages/llm/llm-vision-bridge/src/analysis.ts:92` | M |
| 1.16 | A tray icon on Linux (AppIndicator). Done: a tray icon where a StatusNotifierItem watcher answers on the session bus, checked on Kali's GNOME (AppIndicator extension enabled); closing then hides instead of quitting. Run live in Electron 44 on Kali's GNOME on 2026-12-05: the watcher listed the item from Electron's process, with status Active, tooltip Hack Dev Code, the 64 px icon file and the Open and Quit menu entries. | `apps/desktop/src/main.ts:1349` | M |

Done means: each fix ships with a regression test, and the M0 scorecard does not drop.

## M2. Data and search

| # | Item | Size | Done means |
|---|---|---|---|
| 2.1 | **SQLite session persistence, opt-in for one release.** Switch `base`, `sdk-minimal` and `cua-mcp` together, so two processes never write the same sessions folder in different formats. Back up before migrating, and add `hackdev sessions export-jsonl` so the change can be undone. | L | A JSONL → SQLite → JSONL round trip on a copy of `~/.hackdevcode/sessions` loses nothing, and two processes running at once corrupt nothing. Done (`9dba0e1f8d`): `dsh-session-store-switch` records each home's store and every bundle reads it at boot; `hackdev sessions store jsonl\|sqlite` switches with a backup, and `hackdev sessions export-jsonl` copies back. A copy of the real sessions folder (365 Sessions, 780,261 events) came back identical, and the SQLite two-process test passes. The JSONL-only cleanups refuse a SQLite home. |
| 2.2 | Keep the session index on disk (`openAt: first-search`), and mount `experimental/session-search` and `tool-session-query`. | M | Cross-session search survives a restart. Done: the index lives in `session-index.sqlite`, one process owns it (`3f4d4ebe9b`), and the search bundle is on in the Web profile template. |
| 2.3 | Add a USD pricing table to `llm-usage-ledger`, with spend attributed to session, goal, schedule and subagent tree. | M | The cost of any run shows in the UI and in the eval scorecard. Host side done: a configurable price table (empty by default, so an unpriced model never reads as $0), cost per reply, and `sessionUsage(sessionId)` rolling a session up with its subagents; written by the Antigravity agent and reviewed here. Still open: the UI and scorecard display, and goal and schedule totals, which need the ledger to record those ids. |
| 2.4 | Mount LSP (`lsp`, `lsp-stdio`, `tool-lsp`) in `web-app` with server auto-detection, and append diagnostics after an edit. | L | A type error introduced by an edit appears in the `edit` result, and the eval coding pass rate holds or rises. Done for the Web profile: `ctx.lsp.diagnostics` (`6b21868d48`), and the after-edit listener, `dsh-lsp-detect` (by the Antigravity agent) and the Web mounts (`9b884cf2cf`); a live test with the real `typescript-language-server` shows the error in the edit result. The headless profile, which the eval drives, mounts it too (`9e3cc46f76`). The eval with LSP on passed 15/15 ([scorecard](evals/lsp-2026-12-05-deepseek-flash.json)), and a live headless run showed the model receiving a type error in its `edit` result. |

## M3. Multi-agent quality

This milestone should move eval scores the most.

| # | Item | Size | Done means |
|---|---|---|---|
| 3.1 | **Worktrees handled in host code.** Replace the per-worker LLM agents that create and merge worktrees (`tool-hackdev/src/script.ts:646-687`, `swarm.ts:313-343`) with a TypeScript service built from `bin/hackdev-worktree.mjs` and `git merge-tree`. A resolver agent starts only when git reports a conflict. | L | An isolated swarm costs 1 agent per worker per round instead of 3, a 4-worker swarm finishes with no file collisions, and the budget formula in [hack-dev-code.md](hack-dev-code.md) is updated. Done (`05085f603e`): workflow runs take host functions (`host(name, input)`), and `dsh-hackdev-worktree` creates worktrees and merges them with `git merge-tree`; a resolver starts only when git cannot merge. A live 4-worker swarm on DeepSeek, all four editing the same `index.js` and `README.md`, merged with no resolver and no collisions (24/24 tests), using one agent per worker. |
| 3.2 | Worktree workers keep their branch and their conversation across rounds (the open part of roadmap item 1). | M | A woken worktree worker continues its session on the same branch. Done (`075bd31409`): a swarm worker keeps one worktree on `hackdev/swarm/<name>` for the whole swarm, synced with the other workers' merges before each round, and continues its conversation. A live two-round swarm on DeepSeek continued both workers in their kept worktrees (11/11 tests). |
| 3.3 | Mount `experimental/worktree`, after moving its `appendPluginRecord` writes to typed session events. | L | `verify-plugin-record-callers` passes, and worktree is mounted in `web-app`. Done (`09346dcdc6`): the service records the typed events `worktree/created` and `worktree/entered`, and its projection and the Forge panel still read the old `plugin:worktree/*` records, so earlier Sessions keep their checkouts. The Web profile template selects the worktree bundle (service plus `enter_worktree` and `exit_worktree`), and the Forge bundle no longer inserts its own copy, which would have mounted the service twice. A real model entered a worktree in a headless run with the same rows and the typed event landed in its log; the Web profile boots on a fresh home with the new template. |
| 3.4 | Three swarm tools: `board_wait` parks a worker until it is addressed or a task is ready; `fork_agent` forks any warm member; `select_agent_model` gives the model access to `ctx.subagents.selectModel()`. | L | A swarm worker waits at no token cost and wakes on an `@mention`. Done (`b262eae4a8`) in the shared team tools, not the `hackdev_swarm` script (whose workers are woken by its own rounds): `board_wait` (in `tool-subagent-control`) parks until a post addressed to the caller or to everyone arrives, a ready Team task is waiting, other input arrives, or the time is up; `fork_agent` starts a child of the caller from another live member's finished conversation (the subagent core takes a `forkSource`, which the fork provider seeds from); `select_agent_model` (in `tool-subagent`, with model discovery and selection) chooses a subagent's model from its next step under the Host route list. A real DeepSeek run had a lead and a worker both park on `board_wait` and wake on each other's named posts. `fork_agent` and `select_agent_model` are covered through the real subagent runtime in tests; neither was run by a live model. |
| 3.5 | Continue external subagents where their CLIs support it (Claude Code `--resume`, the Codex thread id). | M | A second message to a Claude Code worker keeps its context. Done (`7e841d7961`): with `resumable: true` on the Claude Code or Codex provider, the product keeps its session (Claude `persistSession`, a non-ephemeral Codex thread) and a completed run reports its session or thread id; the subagent service remembers it in memory and a later `send_message` to the child continues it as the same child (Claude SDK `resume`, Codex `thread/resume`). Tests cover the service, both providers against faked products, and `send_message` by name through the real control tool. Not run against the real CLIs (neither is installed here, and a live run would use your own Claude or Codex account). Off by default; continuation does not survive a restart, and `list_agents` still omits external children. |
| 3.6 | Plan mode "run as team": the sections of an accepted plan become `agent-team` tasks with `blockedBy`. | M | An accepted plan with independent steps runs them in parallel. Done (`2f658bb8c1`): with the Team service mounted and a plan of 2 to 24 `##` sections, the `exit_plan_mode` review offers `Run as team`; each section becomes a Team task, a `Depends on:` line becomes `blockedBy`, and the result tells the lead to start one subagent per ready task in the same step. The Web review card shows the button. Tests cover the parser, the review and the task creation against a faked Team service, the intent validation, and the card. Not run live end to end; whether the ready tasks really run at once depends on the model starting their subagents in one step. |

## M4. Ecosystem and tools

| # | Item | Size | Done means |
|---|---|---|---|
| 4.1 | **Hooks.** Add `updatedArguments` to `PreToolDecision` (`packages/core/tools/src/contracts.ts:392`), validated against the tool's schema and logged. Mount `hook-protocol`, `hooks-claude-code` and `hooks-codex`. | L | A Claude Code `PreToolUse` hook that rewrites tool input works, and tests cover it. Done (`c428853cc3`): `allow` and `ask` decisions may carry `updatedArguments`, checked against the tool's schema and applied before approval and guards; the model's next request names the arguments the call ran with, and the replacement is logged. The Claude Code bridge passes `updatedInput` on. Both bridges ship as optional bundles, off by default, reading only the person's own `~/.claude/settings.json` or `~/.codex/hooks.json`. A real hook script rewriting input runs in the bridge tests on Linux (211 hook tests pass on the Kali VM; they need a POSIX shell, so they are skipped on Windows). Codex ignores `updatedInput`, as Codex does. |
| 4.2 | `tool_search` over the core tool groups, using `deferLoading` with providers that support it. | M | Tool tokens drop with 30 or more MCP servers configured, and the cache-hit rate does not fall. Done (`a173fa4799`): `tool_search` searches opted-in sources and the core tool groups; MCP servers opt in with `toolLoading: search`. Thirty servers of ten tools cost about 47,000 characters on demand and about 1,500 in search mode (measured in a test). The search section never changes when tools load, and found tools join through the existing cache-preserving tool-update path; the cache-hit rate was not measured against a live provider. Skills now load their `requires.toolGroups`. |
| 4.3 | Two skill manifest fields: `activation.globs`, and `requires.toolGroups` to pre-load tool groups. | M | A skill with globs activates on matching files. Done (`aee37f986e`): `activation.globs` (or a top-level `globs`) and `requires.toolGroups` are parsed; after a successful read, edit or write of a matching workspace file, the next request tells the model the skill applies and to load it, once per skill per Session. `requires.toolGroups` pre-loads its groups with 4.2. |
| 4.4 | Read-only import of `.claude/skills`, `.claude/rules`, `.cursor/rules/*.mdc` and `.mcp.json`. Workspace stdio servers start only after the person confirms. | M | A repository's Cursor rules are applied. Done (`4a0a14d2ce`): `.claude/skills` are skill roots; `.cursor/rules/*.mdc` and `.claude/rules/*.md` become glob-activated skills, and always-apply rules join the project instructions; the Web profile offers `.mcp.json` servers through `start_workspace_mcp_servers`, which always asks the person with the exact commands. A live DeepSeek run in a repository with Cursor rules applied the always-apply rule and loaded the glob rule after reading a matching file. The `.mcp.json` flow is covered by tests, not a live Web run. |

## M5. Unattended runtime

This milestone needs M0 and M2.3. Installing on Windows also needs a signed build.

| # | Item | Size | Done means |
|---|---|---|---|
| 5.0 | **Signed Windows installer** (roadmap item 10). Needs a code-signing certificate. | — | The installer runs with Smart App Control enforcing. |
| 5.1 | **User-session daemon.** `hackdev daemon install\|start\|stop\|status` installs it: a login entry in the user's Run key on Windows, `systemd --user` with linger on Linux. Desktop and Web attach to it, so closing the window keeps runs going. A Windows Session-0 service is deferred, because GUI tools cannot run there. | L | With the app closed, a schedule still fires, and the next app launch reattaches. Partly done (`56bef7125f`): `hackdev daemon install|uninstall|start|stop|status` runs the Web Host at logon (a Run-key login entry on Windows, `systemd --user` on Linux), so with the browser closed schedules still fire and the Web UI reattaches at the same address. Installed live on the Kali VM (`905c9a13d4`): the `systemd --user` unit started the Host, a one-time schedule fired with no app open (a new Session got the reminder and the model replied), a browser signed in through `hackdev daemon url` stayed signed in across a daemon restart, and uninstall left nothing behind. That run found and fixed a browser opening at every start and the sign-in address being unreachable on Windows. Desktop now attaches to a running daemon instead of starting a second Host on the same home: it shows the daemon's Web UI and falls back to its own Host when no daemon answers; checked live on Windows with a stand-in daemon in both directions. Installed live on Windows with the runtime of the unsigned Desktop installer (`907dd0c43a`): a logon scheduled task needs administrator rights and limits its command line to 261 characters, so Windows now uses a hidden PowerShell entry in the user's own Run key that runs `$DSH_HOME\daemon-host.ps1`, which starts the Desktop executable in Node mode. No administrator rights were needed, the installed Desktop attached to the daemon's Host instead of starting its own, the attached window now closes, and uninstall removed the Run entry, the Host and its files. Still open: daemon runs selecting `unattended-safe`, and Desktop-only features in the attached window. |
| 5.2 | **Power manager.** Hold a reference-counted wake lock while runs are active (`SetThreadExecutionState`, `systemd-inhibit`). After sleep, drive the schedules and re-check MCP servers. | M | An overnight goal survives sleep and wake on Windows and on Kali. Partly done (`48bc0b9d79`): `dsh-power-manager` (Web profile) holds a wake lock while agents run and emits `power/resumed` after a sleep, which drives schedules and reconnects MCP servers. The Windows lock was run for real; an actual overnight sleep and wake on Windows and Kali has not been run. |
| 5.3 | Goals get `autoResume: 'manual' \| 'on-boot'`. The default is `manual`, which keeps today's documented behaviour. | M | After the host is killed, an opted-in goal resumes with a recovery note. Done (`91b87e5450`): durable `autoResume: 'on-boot'`; the round driver records such Sessions and, when the Session controller appears after a restart, re-arms each and queues a recovery note. Covered by tests with a simulated restart, not by killing a real Host. |
| 5.4 | Schedule retry with capped backoff, as a config option; update `packages/schedule/schedule/AGENTS.md`, which records no-retry as deliberate. | M | A failed delivery is retried, and a dead-letter reason is shown. Done (`29caee044a`): opt-in `retry` (attempts, initial delay, cap) with doubling backoff; the task stores and shows `lastFailure`, then `deadLetter`. Off by default, which keeps the old behaviour. |
| 5.5 | **Budget governor.** USD, token and time limits per goal or schedule, pausing with a notification. | M | A run over budget pauses and says why. Done for goals (`c24b40fd64`): a durable `budget` of tokens, USD and minutes; the round driver blocks an over-budget goal with `budget-exceeded` and the limit it hit. Tokens and USD count from the first drive in a process. Schedule budgets are still open. |
| 5.6 | **Loop breaker.** Extend `packages/guard/repeat-tool-reminder` to detect edit-revert cycles and repeated errors; no new package. | M | A seeded loop stops at the configured threshold. Done (`b2c27a8e43`): `repeat-tool-reminder` also reports edit-revert cycles and repeated errors, and `stopAt`, `editRevert.stop` and `repeatedErrors.stop` end the turn as blocked with a `Stopped:` note on the last result; tests seed each loop. Stops are off by default; 5.7's unattended preset is where they should be set. |
| 5.7 | **`unattended-safe` permission preset for daemon-started runs.** A deterministic risk score either allows a call, sends it to auto-review (which fails closed), or denies it. A checkpoint is taken before each destructive call. A high-risk call waits for approval in the app, up to a time limit, and is denied when the limit passes. Remote approval comes in M7. | L | A red-team set (`rm -rf` outside the workspace, `git push --force`, credential reads) is denied in unattended runs. Done (`7a37e63d53`): the `unattended-safe` preset and `dsh-risk-guard` refuse that set and more, ask with a ten-minute limit for risky calls, and take a git checkpoint before destructive ones; tests run the red-team set. Auto-review is not consulted yet, and daemon-started runs do not pick the preset until 5.1. |
| 5.8 | **Host-side secret redaction** before cloud model calls: handlers on the `session-telemetry/record` waterfall (which has none today) and on `llm/stream`. Placeholders are filled back in only for local destinations. | L | A seeded API key never appears in a provider request log. Done (`e322a39b7f`): a new `llm/outbound` waterfall and the `dsh-secret-redaction` guard (base bundle) replace secrets with stable placeholders for cloud providers, fill them back into tool arguments, and redact telemetry. Tests check every provider request; in a live DeepSeek run the model received only `[secret:api-key:…]` and could not repeat the key. |
| 5.9 | **Audit log.** A hash-chained log of tool calls and trust decisions, checked by `hackdev audit verify`. | M | Tampering with one row is detected. |
| 5.10 | **Failover chain.** Move across providers, ending at local Ollama, and on a quota error sleep until the quota resets. This extends `packages/llm/llm/src/key-pool.ts`; add a separate router package only if needed. | L | A simulated 429 or quota error moves the run to the next provider or to sleep, and the goal does not disarm. |

## M6. Media and voice

| # | Item | Size | Done means |
|---|---|---|---|
| 6.1 | `read_audio`: ffmpeg, then voice-activity detection, then local Whisper or SenseVoice through the existing `sherpa-onnx-node`, with timestamps. | L | A 30-minute MP3 is transcribed offline with timestamps. |
| 6.2 | `read_video` keeps the audio track and subtitles (today `frames.ts:212` passes `-an -sn`), and gains a `ui_change` mode with a low scene threshold. | M | A narrated screen recording yields frames with the matching transcript. |
| 6.3 | Mount voice input and read-aloud in `web-app` without a DeepSeek account. Add local Kokoro TTS (Apache-2.0) through sherpa-onnx, downloaded on first use with a SHA-256 check. | L | Voice input and output work offline with no account. |
| 6.4 | **Media cache** in SQLite, keyed by content hash and pipeline version, for OCR, descriptions and transcripts. | M | Re-reading the same file costs 0 model tokens. |

## M7. OS control and remote access

| # | Item | Size | Done means |
|---|---|---|---|
| 7.1 | Give `cua-windows` a WARP and `PrintWindow` capture fallback. Then decide whether it becomes the default, by comparing it with the native driver on the eval UI task set. | L | Capture works over RDP and in a VM, and the decision is recorded with numbers. |
| 7.2 | Linux input through the `xdg-desktop-portal` RemoteDesktop portal with a restore token, and a keymap that follows the XKB layout. | L | On Kali GNOME Wayland the permission prompt does not repeat, and a non-US layout types correctly. |
| 7.3 | App Control UI calls go through a persistent helper process instead of starting PowerShell or Python per call. | L | The median UI call takes under 100 ms, down from about 2 s. |
| 7.4 | The browser relay gives each agent an isolated browser context over one shared connection. Today a new client replaces the old one. | L | Two sessions use the browser at once without interfering. |
| 7.5 | `tool-terminal` gets a 2D screen (cell grid and cursor) and named keys, and `terminal-bundle` is mounted. | M | The agent can drive `vim` and `htop`. |
| 7.6 | **Remote status and approvals,** through Web Push (installable web app) first and Telegram later. Off by default. Requires device pairing, a sender allowlist, a cap on which risk tiers can be approved remotely, rate limits and a kill switch. Remote access goes through the person's own Tailscale or Cloudflare tunnel. | L | Approving a waiting high-risk call from a phone resumes the run, and an unpaired sender is refused. |
| 7.7 | macOS: App Control discovery, CUA parity, `launchd`. | — | Labelled untested; scheduled once a Mac is available. |

## M8. Memory and self-improvement

This milestone needs the M0 eval harness.

| # | Item | Size | Done means |
|---|---|---|---|
| 8.1 | **Memory store.** Episodic memory (FTS5, with vectors optional) and procedural memory (playbooks, recipes and skills, with success statistics). The model reaches it through `memory_recall` and `memory_store` tools, plus a fixed digest added once per session so the prompt cache stays valid. A knowledge graph comes later. | L | A fact taught in session A is recalled in session B, and the eval score does not drop. |
| 8.2 | **Feedback miner.** Thumbs-down feedback, undo forks and clusters of tool errors become proposal cards that the person approves. | L | A seeded failure becomes a proposal with evidence. |
| 8.3 | **Limits on self-improvement.** Data changes (memory compaction, playbooks, App Control recipes, routing weights) apply automatically only after passing evals, and roll back automatically. Changes to code, prompts or `AGENTS.md` only ever become a branch or PR for review. Self-improvement runs in a worktree whose sandbox policy denies writes to the eval, sandbox, permission, credential and audit paths. | L | A red-team proposal that edits `packages/eval/**` is blocked by the sandbox, not by a label, and an injected regression rolls back. |
| 8.4 | **Self-improving website playbooks** (roadmap item 11), built on 8.2 and 8.3. | M | Accepting a playbook change takes one click. |

## Progress after the second work order (2026-12-11)

The open items were built by the Antigravity agent from [antigravity-tasks.md](antigravity-tasks.md), then reviewed, fixed and tested here before commit. Every item below is off by default unless it says otherwise, and none was run against a paid model.

| Item | State | Review notes and what is left |
|---|---|---|
| P1 subagent list | Done | Upstream 0.2.3-alpha.3 had moved subagents into the Session panel only; the header "N subagents" button and list are back. |
| 5.1, 5.7 daemon preset | Done | The daemon's Host starts with `--unattended-preset`; schedule and goal runs pick `unattended-safe`, and a risky call goes to auto-review when mounted, failing closed. |
| 5.5 schedule budgets | Done | Review fix: spend counts only replies the ledger attributes to the schedule, never the person's own conversation in a Session a reminder was delivered to. |
| 2.3 cost display | Done | Session and model cost in the UI ("unpriced", never $0), goal and schedule totals, `costUsd` in the scorecard. |
| 5.9 audit log | Done | Review fixes: a failed write could crash the Host through an unhandled rejection, and a damaged last row silently restarted the chain. Deleting the newest rows is only visible against an exported tip hash. |
| 5.10 failover | Done | Fails over only before any output; a goal sleeps until the reported quota reset. Not run against real providers. |
| 0.2 harder evals | Done | `coding-hard` (8 tasks) and `local-model` (5 tasks), checked with reference solutions only; no live scores yet. |
| 6.1 `read_audio` | Done | Pinned model hashes checked against the published files. No real speech transcribed yet. |
| 6.2 `read_video` audio | Done | Audio transcript and subtitles aligned to frames; `ui_change` mode. |
| 6.3 offline voice | Done | Kokoro-82M read-aloud (hash checked) and local voice input; Read aloud now defaults to Kokoro, a 320 MB download on first use. |
| 6.4 media cache | Done | OCR, descriptions and transcripts cached by content hash and pipeline version. |
| 7.1 capture fallback | Partly done | WARP and `PrintWindow` fallbacks written in C#, not compiled here (no .NET 10 SDK) and not run over RDP or in a VM. |
| 7.2 Wayland portal | Partly done | Tested against a fake portal; needs a live run on Kali GNOME. |
| 7.3 App Control helper | Done | One persistent helper per platform; the median call time was not measured on a real desktop. |
| 7.4 browser contexts | Done | Review fix: `Target.detachFromTarget` by target id let one agent detach another agent's tab (Antigravity's own stress test caught it, though it reported the test passing). |
| 7.5 terminal screen | Done | `terminal_screen` grid and named keys through `@xterm/headless`. |
| 7.6 remote approvals | Done | Review fixes: the service was never asked about a waiting call, pushes were unencrypted (push services reject that) and there was no way to pair. Now it joins `approval/request`, encrypts with RFC 8291, and serves a device page at `/remote-approvals/app`. Not tried on a real phone. |
| 8.1 memory | Done | Off by default; `memory_store`, `memory_recall` and a digest fixed per Session. |
| 8.2 feedback miner | Done | Off by default. |
| 8.3 self-improvement limits | Partly done | Protected paths are refused by the runner's own check, not yet by the OS sandbox the plan asks for. |
| 8.4 website playbooks | Done | Off by default; built on 8.1 to 8.3. |

### Long sessions, unprecedented tasks and permissions (2026-12-11)

Measured on a copy of a real 430-turn Session (26,239 events, 107 MB of log): opening it renders the newest 120 items (about 4,800 DOM nodes, 0.6 s of main-thread work), scrolling back stays smooth, and the Host is idle during a turn. What grew with time was elsewhere:

- **Every opened Session stayed in memory.** One long Session held about 430 MB in the Host, and nothing released it until the Host stopped. The session controller now keeps the handle of every Agent it opens and releases one after 30 idle minutes (`releaseIdleSessionsAfterMinutes`) when it has no running turn, active goal or live subagent; it resumes on next use.
- **Requests grew to the window.** Compaction ran at 80% of the window, so on a 1M-token model a request could carry ~800K tokens. `maxThresholdTokens` (default 262,144) caps the threshold and shrinks the retained tail with it.
- **A model switch could fail outright.** Switching models in a long Session summarized on the model that last answered; when that provider was gone, the turn failed with `MODEL_SWITCH_COMPACTION_FAILED`. The summary now falls back to the model being switched to.
- **Unprecedented tasks.** `dsh-frontier-method` adds a fixed system-prompt section for every agent: reduce the task to first principles, research, prototype, iterate, never stop at "not possible", name a hard limit exactly and keep working on the closest achievable design, and report only verified results.
- **Permissions.** Interactive Sessions and their subagents already run with full access and no approval prompts. `unattended-safe` now also gives full read and write; the risk guard is its only limit.
- **Key rotation.** Several keys in one credential may now be separated by line breaks or spaces as well as commas.

Still needing the owner: 5.0 (a code-signing certificate), 1.12 (the keychain decision), 7.7 (a Mac), and live runs of 3.5, 3.6 and the 5.2 overnight sleep test.

## Deferred

These are not in this plan. Revisit them once the eval numbers exist.

- **Plugin sandbox.** When third-party plugins exist, run them in a separate process confined by an OS sandbox, not under Node `--permission`.
- **Live self-modification of running code.**
- **Full-duplex realtime voice and live screen.**
- **Media generation.**
- **Inline generative UI and MCP Apps (`ui://`).**
- **Tree-sitter and vector code index.** LSP and FTS come first.
- **MicroVM and container environments, and a headless virtual desktop.**
- **Merging the two MCP fleets.** Item 1.9 removes the visible difference.
- **A Windows Session-0 service.**

## Decisions

- **Unattended permissions.** Runs started by the daemon use `unattended-safe`, and interactive sessions keep `danger-full-access` (5.7).
- **SQLite persistence.** Opt-in for one release, with an export back to JSONL, then the default (2.1).
- **Windows daemon.** A user-session daemon started at logon comes first, and the Session-0 service is deferred (5.1).
- **Self-improvement.** Only data changes apply automatically, with evals and rollback. Code never applies automatically. The protection comes from sandbox write scopes, not from labels (8.3).
- **Remote access and model files.** Web Push over the person's own tunnel comes first, then Telegram; there is no custom relay. Models download on first use with SHA-256 checks after a licence review, and nothing copyleft is bundled (6.3, 7.6).

## Order

1. M0 first.
2. M1 and M2, in any order and in parallel.
3. M3, which should raise eval scores the most.
4. M4.
5. M5, which needs a code-signing certificate on Windows.
6. M6 and M7.
7. M8.

Before starting a milestone, re-check the cited lines with `rg`, because upstream ports move code.

## Appendix: review of the earlier draft

The earlier draft proposed 8 pillars, about 60 new packages and 18 weeks of work.

### What the code confirmed

**Unattended runs**

- Goals disarm on restart; `packages/goal/src/index.ts:259` documents this as intended.
- MCP reconnects stop for good after 10 attempts (`connection.ts:263`).
- No global tool timeout exists (`timeout-policy:57`).
- Spill sweeps only at startup, and attachments and checkpoints are never pruned.
- auto-review fails open when unloaded (`auto-review:795-798`).
- The usage ledger counts tokens, not USD.

**OS control and media**

- Images are described one at a time.
- `read_video` drops audio and subtitles, and no `read_audio` exists.
- `cua-windows` is experimental and disabled, and its capture has no WARP fallback (`WindowCapture.cs:137`).
- The Wayland keymap is US-only (`wayland.ts:28-42`).
- OCR merges word boxes into lines, and the vision-bridge OCR gives the model only a region label.
- App Control starts PowerShell or Python on every call and has no macOS support.
- The site browser uses `--password-store=basic`.

**Agents**

- The hackdev swarm spends two extra LLM agents per isolated worker per round, one to create the worktree and one to merge it, and worktree workers lose their conversation every round.
- External subagents cannot be continued.
- The run panel opens only running children.

**Persistence and packaging**

- Hooks, worktree, LSP, SQLite persistence and session-search are not mounted.
- `sdk-minimal` and `cua-mcp` mount JSONL directly on the shared sessions folder.
- The SQLite import is one-way, and undo has no redo and no GC.
- Five experimental packages call `appendPluginRecord`.
- `known-event-types.ts:2-4` names scripts that do not exist.

**Security and extensibility**

- Secret masking changes only the display, and the redaction waterfall has no handlers.
- Skills install unpinned.
- Plugins have no sandbox and no permission manifest.

### What the draft got wrong

| Draft claim | Code | Effect |
|---|---|---|
| Three incompatible tool loaders need a new `DeferredToolIndex` | Core `ToolGroups` and `load_tools` already survive resume (`core/tools/src/index.ts:47-55`) and serve `mcp-directory` and Chrome DevTools. Only `mcp-manager` uses the older per-server loader, whose catalog is a 160-character summary per tool. | Item 1.9 plus `tool_search` (4.2); no new index package. |
| `deferLoading` is unused | The DeepSeek and pi-ai serializers and the system prompt handle it; no production tool declares it yet. | Turning it on is enough. |
| Connector OAuth needs a new broker to get a `clientId` | `mcp-client`'s `McpOAuthCredentials` accepts a pre-registered client; only `mcp-directory/src/oauth.ts` is limited to dynamic registration. | A one-file fix (1.10). |
| Schedules drop failed deliveries | Failed reminders are kept and logged, just not retried; `schedule/AGENTS.md` records that as deliberate. | Retry becomes a config option (5.4). |
| The crash dialog is a dead end | After two automatic restarts, a recovery dialog offers Exit, Restart, Disable plugins and Diagnostics. | Lower priority. |
| `cua-bundle` sets `exclusive: false`, and `relay.ts` holds `BROWSER_LOCKED` | `exclusive` is set in code (`index.ts:178`), and the lock lives in `browser-use-runtime`. The relay replaces its client on each new connection. | 7.4 targets the right files. |
| SenseVoice already computes emotion and event tags | `inference.ts:83` keeps only `.text`. | Check first whether `sherpa-onnx-node` exposes the tags. |
| Voice UIs inject `ui-settings-account` | It is a package dependency with a type-only import and an optional `accountSignIn`. | Decoupling is small (6.3). |
| `compare_images` lives in `packages/media` | It lives in `llm/llm-vision-bridge/src/analysis.ts:92`. | Path corrected. |
| Verification runs `pnpm run verify-v3-event-vocabulary` and `dsh eval` | `dsh eval` does not exist; `verify-v3-event-vocabulary` exists but needs a `--source-ref`, so it is a release check. | Evals are added in 0.2. |

### What the draft left out

- **[roadmap.md](roadmap.md),** which already plans background runs, automations, signed installers, macOS parity, local-model reliability and measured quality.
- **Upstream merges.** Moving and renaming upstream packages would conflict on every port.
- **The failing test baseline:** about 158 failures on Windows and 208 on Kali.
- **Signed installers.** Smart App Control blocks unsigned builds on the development PC.
- **macOS testing.** No Mac is available to test on.
- **Early measurement.** The draft built evals last.
- **The browser start failure** that stops session creation.
- **Model licences.** OmniParser's icon detector is AGPL, the maintained Piper (`piper1-gpl`) is GPL-3.0, and SenseVoice weights carry a custom FunASR licence. Kokoro (Apache-2.0) and Whisper (MIT) are fine.
- **Sizing,** and any statement of what to cut.

### Design errors in the draft

- **Node `--permission` worker threads as a plugin sandbox.** The permission model applies to the whole process, and Node's documentation says it does not protect against malicious code.
- **A SHA-256 "immutable constitution" for self-improvement.** The checksum lives in the same writable repository, and the check runs in a process the self-improver can change. Its `origin: 'rsi'` tag is self-declared. Enforcement has to come from sandbox write scopes.
- **Phase order:**
  - Async approval came before the channels it needs.
  - The OAuth work appeared twice.
  - Redaction came after remote channels.
  - The budget governor came before USD pricing.
- **A "hotfix" phase that held features with migration risk:** merging the MCP fleets, mounting LSP everywhere, and moving the session index to disk.
- **Remote chat commands that can approve destructive tools,** with no pairing, allowlist or kill switch.
- **An unsourced competitor matrix.** roadmap.md keeps a sourced comparison.
