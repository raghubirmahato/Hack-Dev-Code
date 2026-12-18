# Hack Dev Code: changes to upstream and how to sync

Hack Dev Code is a fork of the MIT-licensed DeepSeek Harness monorepo. This page lists what the fork changes in upstream code, so that each upstream port knows what to keep, and gives the checklist for a port. Rule 1 of the [autonomy plan](autonomy-plan.md#rules-for-every-item) applies to new work: promote by mounting, not by moving, and put new behaviour in new packages.

## Upstream references

| Ref | Meaning |
|---|---|
| `refs/upstream/base` | The fork point (dsh-v0.2.2-alpha.2), rebranded. |
| `refs/upstream/master` | The upstream master most recently ported, rebranded. |
| `refs/upstream/master-2026-11-28` | The upstream master 841f76d3c5 (0.2.3-alpha.3), ported in `ccc76f4945`. |

To list the fork's own commits: `git log --oneline --no-merges main --not refs/upstream/master`.

## Changes that touch every file

These are the reason a plain `git merge` of upstream does not work; every port goes through the rebrand first.

- **Names.**
  - Package scope `@deepseek-ai/*` → `@hackdevcode/*`; only the third-party `@deepseek-ai/libreoffice-kit*` keeps its name.
  - Product names, Python modules (`hack_dev_code`) and the desktop app id `dev.hackdevcode.app`.
  - The home folder is `~/.hackdevcode` (`HACKDEVCODE_HOME` beats `DSH_HOME`).
  - The CLI is `hackdev`, and the link scheme is `hackdevcode://`.
  - Unchanged: `dsh`, `DSH_*` and the DeepSeek provider names (provider id `deepseek-official`, `deepseek-v4-*` models, `DEEPSEEK_API_KEY`).
- **English only.**
  - Every non-English locale, dictionary and document was removed (`LOCALE_IDS = ['en']`).
  - Upstream tests that expect Chinese UI text are rewritten against the English dictionaries.
  - Test samples that need wide characters use `\uXXXX` escapes.
- **Versions.** Our packages are shipped at the upstream release version; for example, `4a452df133` set them to 0.2.3-alpha.3.

## Fork-only packages

These do not exist upstream; a port never conflicts in them.

- `packages/hackdev/*`: the mission pipeline (`hackdev`), swarm, roundtable and review tools, and their Web card. Described in [hack-dev-code.md](hack-dev-code.md).
- `packages/shell/shell-sudo`: sudo on Linux, with a password saved in Settings.
- The App Control and website-profile parts of `packages/mcp/mcp-directory` (`app-*.ts`, `chrome-profiles.ts`, `site-browser.ts`): generated MCP servers for installed apps, persistent JSON-lines UI helper processes (`app-ui-helper.ts`, `WINDOWS_UI`/`LINUX_UI` persistent loops with auto-restart and FIFO queueing), the builder and verifier queue, and website sessions bound to a discovered local Chrome profile or a dedicated isolated profile. Chrome profile discovery reads only `Local State` metadata and lock state, never cookies or credentials; site launch and attach are directory-safe and ownership-aware. `siteEndpoint` exposes an enabled website session's loopback DevTools relay URL lazily without starting the browser, so Browser Use can attach at Session open.
- `packages/llm/llm-vision-bridge` and `packages/media/tool-video`: images and video for text-only models.
- `packages/guard/audit-log`: opt-in append-only SHA-256 hash-chained JSONL audit log for tool calls and trust decisions, verified by `hackdev audit verify [--file]`.
- `packages/remote/remote-approvals`: opt-in Web Push remote status notifications and tool-call approvals through the user's own tunnel (off by default; P-256 VAPID ES256 signing via `node:crypto`, device pairing, sender allowlist, risk-tier approval cap, sliding-window rate limits, immediate persistent kill switch, zero custom relay).
- `packages/media/speech-to-text-whisper` and `packages/media/speech-to-text-openai`: local multilingual Whisper ONNX (`whisper-local`, default first in `voice-input-bundle`) and opt-in OpenAI-compatible cloud `/audio/transcriptions` (`openai-compatible-speech`, reusing Settings → Models credentials without copying keys).
- `packages/memory/memory-store`, `packages/memory/feedback-miner`, `packages/memory/self-improve`, `packages/memory/website-playbooks`, and `packages/client/ui-settings-learning`: opt-in SQLite FTS5 episodic memory and procedural playbooks (`memory_store`/`memory_recall` tools + fixed once-per-Session prompt digest), feedback/undo/tool-error proposal miner, worktree-isolated self-improvement runner with path-denying sandbox (`scripts/eval/**`, sandbox, permission/guard, credentials, audit) + eval gating/automatic rollback + review-branch enforcement, one-click self-improving website playbooks (`PlaybookProposalCard`), and the Settings **Learning** page (`learning` Remote + `settings.section` UI for inspecting, approving, rolling back and deleting playbooks, forgetting learned voice preferences, and resolving/dismissing open known pitfalls). The RSI store adds local SQLite metrics (`rsi_experience_metrics`, `rsi_experience_dedup`, `rsi_playbook_versions`, `rsi_voice_preferences`), cross-domain ingestion of `cua/action` and Live talk outcomes, deterministic detection of explicit brevity/language/confirmation voice preferences (superseded per family, confidence from evidence, snapshotted into Live talk prompts), versioned playbooks with confidence, fallback anchors, shadow/canary validation, deterministic heal/rollback, and proposal approval.
- `apps/desktop` overlay (`cua-overlay-window.ts`, `overlay-*.ts`, `preload-overlay-control.ts`): a lazy click-through Electron overlay canvas and control bar with double-Escape emergency stop, a sandboxed preload IPC bridge, and main-process state.
- `packages/media/live-talk` and `packages/experimental/client-ui-voice-input` overlay collaboration: Host overlay state, annotations and control API; `cua/action` target highlights and ripples; a blocking `cua/before-action` gate when paused, taken over or stopped; voice preflight/prefetch; and a DOM overlay fallback outside Desktop.

## Changes inside upstream packages

Keep these on every port. Each group lists the commits to read when a port conflicts there.

| Area | What the fork changed | Main commits |
|---|---|---|
| Tools and tool groups | Per-scope grouped tools, so that two sessions can register the same browser tools. Loaded groups survive a resume. Hints for misspelled tool names. | `94c0b7e79b`, `49fcadd4f3`, `0108351382` |
| Browser use and website sessions | A session starts without browser tools when its browser fails. One browser is shared between a website's sign-in window and its agent. `browser-use-chrome-devtools-mcp` (`src/relay.ts`, `src/index.ts`) multiplexes concurrent Sessions over one shared `connect`-mode `CdpRelay` with per-client lazily created isolated browser contexts, scoped session/target routing, per-client teardown, and `exclusive: false` for `mode: 'connect'`. The fork's site browser can launch or attach to a chosen local Chrome profile (or dedicated isolated profile) through loopback DevTools without touching profile files. `mode: 'site'` (the CUA bundle default Chrome row) resolves a per-Session deferred argument list, fetches the selected enabled profile-bound site's loopback `/json/version`, and attaches Chrome DevTools MCP to its WebSocket endpoint; with no bound site it falls back to a persistent launch. Concurrent site-mode Sessions share one site browser. | `acb913404d`, `0a9af9dc15`, working tree |
| System prompt and custom instructions | When custom instructions are set, they replace the coding-agent identity. Custom instructions are passed as written. | `ccc76f4945`, `bc1efc8500` |
| LLM and API keys | An API key pool with failover, ordered provider/model failover chain (`RouteFailoverPool` + `LlmRuntime.Config.failover` ending at local Ollama), and goal-round-driver quota-reset sleep so goals stay armed until quota reset instead of disarming. A session stays on one key while it works. The compaction model falls back. Image limits shed the oldest images. | `b8d84841bb`, `051beee14e`, `8de8cb0928`, `a9569b1d6c`, working tree |
| Computer use | Real input, administrator apps, verify-and-retry, playbooks, GNOME Wayland and X11 fixes, `xdg-desktop-portal` RemoteDesktop Wayland input with persistent `restore_token` and active XKB layout keymap (`wayland-portal.ts`), Windows OCR in one PowerShell process, and `cua-windows` WARP (software D3D11) + Win32 `PrintWindow` screenshot capture fallback for RDP/VM sessions (keeping hardware WGC as default). The fork enforces one Computer Use provider per Host, emits shared `cua/action` and `cua/before-action` events from both the native provider wrapper and Cua Driver, and verifies `expect.changed` from both window text and pixel fingerprints. Upstream 0.3.0 native CUA changes are deferred in `docs/upstream-cua-audit.md`. | `6830d493b4`, `0c3cbe0e75`, `ed04237796`, `a144b7383e`, `d150b97a04`, working tree |
| Teams and subagents | A member's tasks are released when it stops for good. Workflow concurrency stays within the subagent limit. | `d0743300cf`, `05c0c7e01b` |
| Sessions and undo | Undo of the last prompt replaces Rewind. Undo works outside git repositories. | `6c4a429017`, `3177f793a2` |
| Desktop app | A Linux tray icon where the desktop shows one; closing then hides the window. A Host that stops responding or crashes is restarted. The Linux window closes the app. Electron is pinned to the build that upstream's frame-forwarding addon supports. | `35115074d0`, `2fdded3bf2`, `1345944e2f`, `4a452df133` |
| Permissions | Full autonomy is the default (`danger-full-access`). | `02344bc460` |
| Web fetch | Can be configured to refuse private addresses. | `2cb4db09aa` |
| UI | Violet accent, black dark mode, a new boot intro, no DeepSeek account sign-in, and Plugins and Automations moved into Settings. | `d7cf59a2ab`, `38d309bcfd`, `02779eb7ea` |
| Subagent header list | Restored `SubagentCatalogAction` (`conversation.session.header.actions`, `id: 'subagent-catalog'`) in `dsh-client-ui-subagent` so root chats with subagents show the `"N subagents"` header button and full child list (status dot, title, agent name, tokens, elapsed time, click to open) alongside the Session panel section. | working tree |
| Skills | The session skill catalog shows each skill's `whenToUse` hint. Directory-installed skills record their commit in `skills-lock.json`. | `af2584bdf7`, `8bebb2095f` |
| Vision bridge and LLM | Up to four images are described at once, and shown image handles survive a restart. `compare_images` takes a resolution and stores a difference image. Image descriptions and OCR results optionally read/write `@hackdevcode/dsh-media-cache` (`node:sqlite` keyed by content hash and pipeline version). | `70c87946da`, `cc468d9071`, working tree |
| Media (`read_audio` and `read_video`) | Added `@hackdevcode/dsh-tool-audio` (FFmpeg 16 kHz mono + VAD + chunked local Whisper tiny ONNX with pinned SHA-256) mounted in Web presets; extended `read_video` to transcribe audio tracks through `tool-audio`, extract embedded subtitles aligned to frame times, and support `mode: 'ui_change'` (low `0.05` scene threshold) for screen recordings. | working tree |
| Terminal screen & keys | Extended `@hackdevcode/dsh-tool-terminal` with `@xterm/headless` (MIT) 2D screen tracking (`terminal_screen`, optional `cols`/`rows` on `terminal_open`) and named key chords (`keys` on `terminal_send`: arrows, `Ctrl+*`, `F1`–`F12`, `Alt+*`), and promoted `@hackdevcode/dsh-experimental-terminal-bundle` (`optional-persistent-terminals`) into `PROFILE_TEMPLATES.web.bundles` (`packages/util/official-bundles`). | working tree |
| Offline voice & Kokoro TTS | Added `@hackdevcode/dsh-text-to-speech-kokoro` (Apache-2.0 Kokoro-82M via `sherpa-onnx-node`, first-use pinned SHA-256 download), `@hackdevcode/dsh-text-to-speech-piper` (Piper VITS int8 Hindi `hi_IN` priyamvada/rohan/pratham & Nepali `ne_NP` google via `sherpa-onnx-node`, first-use pinned SHA-256 download), `@hackdevcode/dsh-speech-to-text-whisper` (MIT multilingual Whisper ONNX + Silero VAD v5, auto language detection + `Transcript.language` + `initialPrompt`), `@hackdevcode/dsh-speech-to-text-openai` (opt-in cloud `/audio/transcriptions` using Settings -> Models credentials), and `@hackdevcode/dsh-live-talk` (two-way hands-free Live talk mode with Live composer button, "Start live talk" command, inbox steering into running turns, auto-spoken reply summaries, instant barge-in, stop phrases, cache-stable voice guidance, and once-per-activation `voice:live-talk-preferences` prompt guidance); added live VAD phrase streaming (`speech.transcribePhrase`), optional 2s-timeout LLM dictation clean-up, personal vocabulary, confirmed RSI correction-to-vocabulary offers, Desktop-wide dictation (`apps/desktop/src/global-dictation.ts`, `Ctrl+Shift+Space` press to start and again to finish, the app window records and transcribes, clipboard save/restore, floating indicator), and script/language-aware TTS routing with per-language voice overrides (`text-to-speech`, `read-aloud`, `client-ui-read-aloud`); defaulted `read-aloud-bundle` to `kokoro-local` + `piper-local` and `voice-input-bundle` to `defaultProvider: auto` with `autoOrder: [whisper-local]` (Whisper `small` default; SenseVoice is explicit opt-in) and promoted both bundles into `PROFILE_TEMPLATES.web.bundles` (`packages/util/official-bundles`) with no DeepSeek account required and no duplicate inline rows in `packages/bundle/web-app/cordis.patch.yml`. | working tree |
| Workflow runs and schedules | Finished workflow members open from the run panel. The desktop quit prompt counts every active scheduled task. | `62420543f0`, `29f444edd6` |
| Auto review | Unloading moves Auto sessions to an asking preset instead of Full access. | `739312e491` |
| Documents | `document_render` is offered from the first step, without the Office skill. | `7a21f1288b` |
| MCP client | A server is probed in the background after the reconnect budget is spent. | `80567f5000` |
| Tool timeouts | `timeout-policy` has a default deadline and a stop grace; the tool registry skips restoring the signal of a finished call. | `74de502737` |
| Spill | The local spill store sweeps every day, not only at startup. | `051bdde257` |
| Attachments, checkpoints and session logs | Opt-in cleanup of attachments no Session names and of the checkpoints of deleted Sessions; `readSessionLogText` reads a whole compressed log. | `a7220fd76b` |
| Permanent chat deletion | `session.delete` Remote (Session Controller) deletes a conversation, its subagent children and its undo checkpoints, refusing while anything runs; `SessionPersistence.delete` with a JSONL implementation and a SQLite refusal (`SessionDeleteUnsupportedError`); **Delete permanently** in the Session row's More menu with a confirmation dialog; `session/delete` is owner-only in Live Share. | working tree |
| Whisper worker on sherpa-onnx 2.0.4 | `@hackdevcode/dsh-speech-to-text-whisper` pins `sherpa-onnx-node` 2.0.4 (its worker runs in its own process) to fix lost non-Latin characters, and sets a 40 tokens-per-second budget; the in-process voice packages stay on 1.13.8. Kokoro and Piper run `tar` from the archive's folder so Git's GNU tar does not read `C:` as a host. | working tree |
| Live talk replies and voice learning | `liveTalk.latestReply` lets the Client speak each turn's final reply; live talk steers running turns from the Session list's running state; failed Live talk turns feed the feedback miner's known pitfalls and user corrections feed deterministic brevity/language/confirmation voice preference learning; standalone spoken preference requests are classified as corrections and Live talk snapshots learned preferences once per activation for KV-cache stability. | working tree |
| MCP directory and client | Connector sign-in accepts a pre-registered client, with fields on the Customize page. A resumed agent gets back its on-demand MCP tools. | `45e0debcfc`, `90d9273299`, `7d40d5dbcf` |
| OCR | Computer-use and vision-bridge OCR keep word boxes and give centre points. | `3003372489` |
| LSP | Providers can report a file's diagnostics, `tool-lsp` appends them to edit results, `lsp-stdio` can mount detected servers, and the Web bundle mounts LSP. | `6b21868d48`, `9b884cf2cf` |
| Session store | A home can keep its Sessions in SQLite: `dsh-session-store-switch`, a `dshSessionStore()` boot accessor read by the `base`, `sdk-minimal` and `cua-mcp` persistence rows, and `hackdev sessions`. | `9dba0e1f8d` |
| Workflow engine and Hack Dev Code worktrees | Workflow runs accept named host functions, called from scripts as `host(name, input)`; builder worktrees are created and merged by `dsh-hackdev-worktree` instead of by agents, and a swarm worker keeps its worktree, branch and conversation across rounds. | `05085f603e`, `075bd31409` |
| Worktree tools | The worktree service records typed `worktree/created` and `worktree/entered` events; the Web profile template selects the worktree bundle, and the Forge bundle relies on it instead of inserting its own service. | `09346dcdc6` |
| Team tools | `board_wait` and `fork_agent` in `tool-subagent-control`, `select_agent_model` in `tool-subagent`; the subagent core's start request takes a `forkSource`, and the fork provider advertises it. | `b262eae4a8` |
| External subagents | Claude Code and Codex providers gain an opt-in `resumable` option; the subagent service remembers a finished external child's resume token and `send_message` continues it as the same child. | `7e841d7961` |
| Plan mode | `exit_plan_mode` offers `Run as team` when the Team service is mounted: plan sections become Team tasks with `blockedBy`; the plan-review intent gains an optional `team` label and the Web card a matching button. | `2f658bb8c1` |
| Tools and hooks | `PreToolDecision` `allow`/`ask` gain `updatedArguments` (schema-checked, applied before approval and guards, reported to the model); the Claude Code hook bridge honors `updatedInput`; both hook bridges are optional bundles reading only user-level hook files. | `c428853cc3` |
| Skills | Skill frontmatter gains `activation.globs` and `requires.toolGroups`; `tool-skill` announces a skill whose globs match a file the agent read or changed. | `aee37f986e` |
| Tool search | `ctx.tools.searchable`, `tool_search`, `loadGroups`/`recordsGroupLoads`; MCP `toolLoading: search`; skills load `requires.toolGroups`. | `a173fa4799` |
| Rules and workspace MCP | Claude skills roots, Cursor and Claude rules as skills and always-apply instructions; `@hackdevcode/dsh-mcp-manager/workspace` offers `.mcp.json` servers behind approval. | `4a0a14d2ce` |
| Loop breaker | `repeat-tool-reminder` detects edit-revert cycles and repeated errors and can stop a looping turn. | `b2c27a8e43` |
| Schedule retry | Opt-in capped-backoff retry with a stored, shown `lastFailure` and dead letter. | `29caee044a` |
| Goal boot resume | `autoResume: 'on-boot'` goals and the round driver's restart resumer with a recovery note. | `91b87e5450` |
| Goal budgets | Durable token, USD and time budgets that block a goal with `budget-exceeded`. | `c24b40fd64` |
| Schedule budgets | Durable token, USD and time budgets on scheduled tasks enforced via `llm-usage-ledger`, stopping delivery with `budget-exceeded` and shown in `tool-schedule` and `ui-schedule`. | working tree |
| Usage ledger & cost display | `llm-usage-ledger` records `goalId` and `scheduleId` (with subagent roll-ups and remote `sessionUsage`/`goalUsage`/`scheduleUsage`); `ui-chat` `UsagePill`, `ui-settings-models` `TokenUsageRow`, and `scripts/eval/` scorecards display USD cost or `"unpriced"` (never `$0`). | working tree |
| Secret redaction | `llm/outbound` waterfall in the LLM runtime; `dsh-secret-redaction` in the base bundle. | `e322a39b7f` |
| Power manager | `dsh-power-manager` wake lock and `power/resumed`, used by schedule and the MCP manager. | `48bc0b9d79` |
| Unattended-safe | The `unattended-safe` preset and `dsh-risk-guard` in the base bundle; `risk-guard` consults `auto-review` (`riskAutoReviewer`) failing closed when mounted. | `7a37e63d53` |
| Daemon | `hackdev daemon` installs the Web Host as a per-user logon task or `systemd --user` unit and passes `--unattended-preset unattended-safe` so schedule-started and boot-resumed Sessions use `unattended-safe` while interactive Sessions keep their default. | `56bef7125f` |
| Gates | `verify-empty-catch` no longer requires the removed `website/` folder. | `7eafed6203` |
| Long sessions | `session-controller` keeps the handles of the Agents it opens and releases idle ones (`releaseIdleSessionsAfterMinutes`); `compaction-basic` adds `maxThresholdTokens` and falls back to the destination model when a model-switch summary cannot reach the model that last answered. | `ec00c4bd89` |
| Frontier method | New `dsh-frontier-method` row in the base bundle: a fixed prompt section for unprecedented tasks; the standard and headless personas no longer end on "if something truly cannot be done". | `ec00c4bd89` |
| Key rotation | `splitApiKeys` also splits on whitespace and line breaks. | `ec00c4bd89` |
| Learning loop | `dsh-memory-store` and `dsh-feedback-miner` are on by default in the base bundle; memory adds a fixed learning-guidance section, retires failing playbooks from the digest, keeps digests across idle release, and stages playbook candidate offers after successful multi-step Live talk tasks (`live-talk/task-completed`); the feedback miner ingests Live talk failures (`live-talk/turn-failed`) and adds a fixed known-pitfalls section; `@hackdevcode/dsh-website-playbooks` adds local RSI metrics/versioning/healing, shadow/canary rollout and learned Live voice preferences; `@hackdevcode/dsh-client-ui-settings-learning` adds the Settings **Learning** page for metrics, learned voice preferences, open known pitfalls and stored playbooks with inspect history, approve, rollback, resolve, dismiss, forget and delete actions. See [rsi-autonomy-plan.md](rsi-autonomy-plan.md). | this change |
| Tests | Longer timeouts for git-heavy and process-spawning tests on slower Linux machines, and fixes for Windows-only failures. | `296e076211`, `ef9f038859`, `032b16524f` |

Not ported from upstream on purpose: Chinese-service integrations, such as China-only account and search adapters.

## Port checklist

1. Fetch upstream into a scratch clone, and rebrand it with the same name mapping as the last port; check `refs/upstream/master` against the new tree.
2. Import the result as the new `refs/upstream/master`, keeping the previous one under a dated name (`refs/upstream/master-<date>`).
3. Merge on a branch. Resolve conflicts with the table above; in a conflicted test, merge the English version of main with upstream's change, then translate any new strings against the English dictionaries.
4. Search for non-English text: `rg -l '[\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}\p{Cyrillic}]'` returns nothing outside `node_modules`, `lib` and `dist`.
5. Hand-check CSS that was merged line by line; a value line left without `;` breaks the stylesheet.
6. Set our packages to the new upstream version, then run `pnpm install`, `pnpm run gen-tsconfig-paths` and the catalog generators (`gen-tool-catalog`, `gen-config-catalog`, `gen-cordis-catalog`).
7. Type check both sides, then run lint and the test suite on Windows and on Kali. Judge failures against the quarantine list.
8. Build the Windows installer and confirm its packaged-runtime checks pass.
9. Add the port's commit to the upstream reference table, and record any new fork change in the table above.
