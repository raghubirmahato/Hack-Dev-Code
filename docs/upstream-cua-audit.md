# Upstream Computer Use audit and integration matrix

This audit records what DeepSeek Harness 0.3.0-rc.2/rc.3 changed in Computer Use, browser use, desktop and
self-improvement, what Hack Dev Code's `main` currently contains, and which changes were integrated or deliberately
deferred. It is a working decision record for this fork, not a claim that the unrelated upstream histories were merged.

## Sources inspected

- `deepseek/master` after `git fetch deepseek --prune`: `d87fa15ef2` (0.3.0-rc.3 release merge, 2026-12-16).
- Upstream tags `dsh-v0.3.0-rc.2` and `dsh-v0.3.0-rc.3`; `git diff dsh-v0.3.0-rc.2..deepseek/master`.
- Fork `main`: `c513aaa5bb` plus the uncommitted audit fixes in this working tree.
- Port worktree `D:\hdc-port` on `port/upstream-0.3.0`: `20eaf20841` (rebranded 0.3.0-rc.2 import), `3ce6649818`
  (merge of 0.3.0-rc.2 into Hack Dev Code), `1ff2462589`, and 190 uncommitted modified paths. It was read only and
  was not merged into `main`.
- Existing fork packages: `packages/computer-use/*`, `packages/experimental/cua-windows`,
  `packages/experimental/computer-use-cua-driver-mcp`, `packages/browser-use/*`, `packages/media/live-talk`,
  `packages/memory/*`, `packages/mcp/mcp-directory`, `apps/desktop`.

## Diff matrix

| Area | Upstream 0.3.0-rc.2/rc.3 | Main today | Decision and conflict |
|---|---|---|---|
| Computer Use provider registry (`packages/computer-use/computer-use`) | One exclusive provider slot; providers register tools and permissions. | Same exclusive slot and `computer-use` bundle selection. | **Keep.** It is the single source of truth; never mount native CUA and a second provider in one composition. |
| Native CUA library (`packages/computer-use/cua`) | Larger 0.3.0 API: object app/window actions, persistent `cua_run_code`, action log UI, bundled computer-use skill, mounted-ui preference, approval timeout and one-time first-use notice (`d7e5df51d4`, `c79e59dc25`, `25b5e3734a`). rc2→rc3 changed 99 files in `packages/computer-use`. | 0.2.3 fork API with application approval/permission panel and fork audit fixes; the full 0.3.0 port exists only on the dirty `D:\hdc-port` branch. | **Defer full library port.** It depends on 0.3.0 client-slot/user-question timeout APIs and the unmerged 190-path port branch. Overwriting the fork's working 0.2.3 files would break existing bundles and lose fork fixes. |
| Windows native provider (`cua-windows`) | Moved into the upstream computer-use package tree; 0.3.0 adds window-message tracking, recipient-aware queued releases, reverse-order held-input cleanup and disconnect unwind (`850ca28e59`, `9b8cad18e1`, `fd20a5f9c8`, `18c173209d`). | Older `packages/experimental/cua-windows` .NET provider, disabled in the default CUA bundle; Cua Driver native is the default Windows/Linux provider. | **Defer native backport, keep opt-in.** The held-input fixes apply to the rewritten rc2 native stack (window messages, `DesktopExecutor` splits) not present in main; a partial copy would be unverifiable. |
| Cua Driver native (`computer-use-cua-driver-native`) | Same npm driver wrapper plus upstream bundle updates; fork's driver includes multi-display, Linux Wayland/AT-SPI, PowerShell/UIA, expect/retry and playbook safety. | Fork has the richer `desktop_*` tools and playbooks. | **Keep and extend.** Added the hook-free `cua/action` observer event, `expect: { changed: true }` pixel-fingerprint fallback and provider-level observation; no upstream overwrite. |
| CUA approval timeout / first-use notice | rc3 optional blocking timeout and one-time notice before first `getApp`. | Existing in-composer application approval works; user-question API lacks the 0.3.0 timed-wait/`useQuestionCard` contract. | **Defer UI port.** Would need a new question-card contract; existing safety cards remain. |
| CUA animations and app-cast (`cua-animations`, `app-cast`) | New native pointer animations, overlay tiles and preview streaming packages. | Absent from main's 0.2.3 tree. | **Replace in this fork with Electron native overlay.** Swift/C# native port needs the 0.3.0 client-slot/bundle generation stack; the overlay provides click-through annotations and controls on Windows/Linux/macOS. |
| Browser use and Chrome DevTools MCP | rc2→rc3 changes only a package version bump; browser runtime stays the fork-compatible provider. | Fork already carries browser-use runtime/Chrome DevTools MCP and custom website sessions (`site-browser.ts`). | **Extend fork.** Added real local Chrome profile discovery, explicit selection and profile-bound launch/attach; site-session safety preserved. |
| Electron desktop (`apps/desktop`) | rc3 AppImage mount isolation, Linux caption/drag fixes, macOS app-cast parent handling (62 files, ~1.9k insertions). | 0.2.3 fork with fork dictation/site features; port branch has 190 dirty paths. | **No upstream mass merge.** Added overlay window/IPC and live voice controls in the existing desktop structure. |
| Live voice (`live-talk`, `client-ui-voice-input`) | Not upstream; fork feature. | Existing VAD, barge-in, auto-speak, fallback voice and outcome reporting. | **Enhance.** Speculative preflight, interruption and live overlay sync are fork work. |
| Self-improvement (`memory/*`, `website-playbooks`, Learning UI) | Not upstream; fork feature. | Existing memory store, feedback miner, self-improve staged evaluation and Learning page. | **Enhance.** Added cross-domain metrics, versioned/self-healing playbooks and Learning insights. |
| Fork-only safety work | n/a | Audit fixes for secret redaction, errors, sandbox, budgets, guards, docs. | **Preserve.** No upstream rebase or reset was performed. |

## Unified architecture decision

1. `@hackdevcode/dsh-computer-use` remains the sole provider registry. `@hackdevcode/dsh-cua-bundle` continues to select
   one provider per platform (native macOS on Darwin; Cua Driver native on Windows and Linux); the native Windows
   provider stays disabled and opt-in, so there is no double registration or duplicate tool catalog.
2. All desktop actions publish `cua/action` start/finish events. Observers (overlay and RSI) subscribe through Cordis
   without depending on the driver, keeping the driver single-source-of-truth and avoiding duplicate execution paths.
   Before dispatch, each action passes the `cua/before-action` waterfall gate so takeover, pause and emergency-stop
   state can refuse the action before input reaches the backend.
3. `desktop_*` verification stays primary in `expect`/`retries`. `changed` now compares window text when available and a
   small window capture fingerprint for canvases, games and media that expose no text.
4. Browser sign-in remains a fork-owned site session rather than an upstream CUA browser provider; Chrome profile
   selection is bound per site and never reads cookies or passwords.

## Implemented in this pass

- `cua/action` event contract (`computer-use-cua-driver-native/src/events.ts`) and observers for all `desktop_*` tools
  and CUA driver tools.
- `cua/before-action` pre-dispatch waterfall gate, tested for refusal (no backend input sent) and pass-through.
- Pixel-fingerprint fallback for `expect: { changed: true }` and accurate "window changed" diagnostics/tests.
- Local Chrome profile discovery, binding, picker UI and profile-aware/attached launch (see `packages/mcp/mcp-directory`
  and `packages/customize/client-ui-customize`).
- Native click-through Electron overlay plus live voice speculative collaboration (see `apps/desktop`,
  `packages/media/live-talk`, `packages/experimental/client-ui-voice-input`).
- Closed-loop RSI metrics, versioned self-healing playbooks and Settings Learning insights (see `packages/memory/*`,
  `packages/client/ui-settings-learning`).

## Deferred items and known limitations

- Full 0.3.0 native CUA library, native Windows held-input rewrite, first-use notice/approval timeout and native
  `cua-animations`/`app-cast` remain on `D:\hdc-port` until that port is resolved, tested and landed deliberately.
- The existing port branch has 190 modified paths and must not be merged blindly over fork changes; the future port
  needs the rebrand workflow in `docs/fork-delta.md`, conflict resolution and Windows/macOS/Linux regression runs.
- Electron overlay visual drawing and controls are available in the Desktop shell; browser-only deployments get the
  DOM fallback overlay. Native physical-input takeover uses Electron-level hooks and is not an OS kernel hook.
