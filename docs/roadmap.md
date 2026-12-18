# Hack Dev Code: where it stands and the plan

This page compares Hack Dev Code with Claude Code, Codex, Cursor, Trae and Antigravity, says plainly where it is ahead, level and behind, and sets out the work in order. It was written on 14 November 2026 and its Plan statuses were corrected on 17 December 2026 against the repository and the current competitor research. Competitor columns come from public documentation and coverage on those dates and change quickly.

"Surpass all of them in every area" is the goal, not the present state. The honest reading of the table below is: ahead on desktop control, local models, account-free connectors and verified multi-agent builds; level on skills, MCP and plugins; behind on cloud execution, editor integration depth and polish that comes from a large team.

## Comparison

| Area | Hack Dev Code | Claude Code | Codex | Cursor | Trae | Antigravity |
|---|---|---|---|---|---|---|
| Surfaces | Desktop app, Web UI, CLI, VS Code extension, GitHub Action | CLI, desktop, web, IDE extensions | CLI, desktop app, IDE extension, cloud | Editor, agents window, web, CLI | Editor, SOLO, web | App, CLI |
| Multi-agent builds | Fixed pipeline: council, parallel builders, fact-check, three gates, integrator waves; a live team board between running agents, with file claims | Subagents and script workflows | Parallel tasks in the app | Parallel agents in worktrees | Custom agents called by the lead | Agent manager |
| Swarm on a shared board | `hackdev_swarm`: coordinator, named workers, verifiers, monitor, one board | Agent teams | No direct equivalent | `/multitask` subagents | No direct equivalent | `/swarm` (preview) |
| Verification built in | Evidence-required completion, fact-checker, verifier, quality/UX with screenshots, security gate | Review skills, optional | Code review, security agent | Bugbot review | Limited | Verifiers inside `/swarm` |
| Model per role | Planner, builder, verifier models | Per-agent model | Per-task model | Per-agent model | Per-agent model | Per-member model |
| Desktop control | Windows and Linux: UI Automation, OCR, real input, every monitor, sequences, auto-wait | Computer use in the desktop app | Limited | Cloud agents get a desktop | No | Browser only |
| Browser | Built-in pane, Chrome DevTools, Playwright | Built-in pane and Chrome extension | Limited | Built-in browser, design mode | Preview | Browser subagent |
| Sign in to any website | Yes: paste a link, sign in once, the agent uses the session and keeps a playbook | Through the Chrome extension's own profile | No | No | No | Through its browser |
| Connectors (OAuth MCP) | 66 listed, each checked to accept sign-in, plus any MCP address | Large directory | Apps and plugins | MCP directory | MCP marketplace | MCP |
| MCP servers | 67 listed, one switch each, plus your own | Yes | Yes | Yes | Yes | Yes |
| Skills | 7 built in, 32 installable (Anthropic and OpenAI collections), your own folders | Yes, large ecosystem | Yes | Rules and commands | Skills in agents | Knowledge items |
| Plugins | Marketplace available; no index source configured by default (bring your own) | Yes | Yes | Extensions | Limited | Limited |
| Local models | Ollama first-class: real context per model, tool-capability check, text tool-call recovery | No | Through compatible endpoints | Limited | No | No |
| Runs without an account | Yes | No | No | No | No | No |
| Cloud or background runs | Schedules and a GitHub Action; no hosted cloud | Cloud sessions | Cloud tasks and automations | Cloud agents and automations | Cloud | Cloud |
| Inline editor completion | No | No | No | Yes (Tab) | Yes | Yes |
| Hosted review bot on pull requests | GitHub Action review | Yes | Yes | Bugbot | No | No |
| Open source | Yes (MIT) | No | CLI only | No | No | No |

## What this release changed

| Area | Change |
|---|---|
| Mission pipeline | Tasks that own the same files are ordered automatically; three planner attempts; a wave that makes no progress ends the run; a wave that changed nothing does not re-run the gates; a model per role. |
| Swarm | New `hackdev_swarm` tool, result card with members and board, `.hackdev/swarm/BOARD.md`, home-screen template. |
| Connectors | Sign in to any website from a link; 12 more OAuth connectors. |
| MCP servers | 57 more directory servers (67 in all), and a search box on the Customize page. |
| Agent communication | A live team board shared by every agent of one task: posts reach running agents before their next step; agents claim files and are told who holds an overlapping path. |
| Custom instructions | Given to the model as its own way of working, so it acts on them without deliberating; short lists are restated before each message. |
| Local models | Forgiving tool arguments (a missing shell description, a stray justification, a narrower sandbox request no longer fail the call). On the same task with gemma4:e2b this cut 11 steps to 3 and 171K tokens to 46K. |
| Desktop control | `then_read`: an action and the check of its outcome in one call; guidance to deal with unexpected dialogs and carry on. |
| Skills | Seven built-in skills provided from memory; one generated skill per website session with a playbook the agent maintains; 32 installable skills from Anthropic's and OpenAI's collections. |
| Ollama | Ollama on any port or machine for Ollama routes; real context length per model; embedding models left out; tool and image support shown; tool calls written as text are recovered; a clear message when a model cannot call tools. |
| Desktop control | `desktop_element` waits for controls that load late; `desktop_sequence` steps can be optional. |
| Desktop control | Verify and retry: `expect` makes an input action wait for its outcome (text, a window, a change) and repeat up to 3 times when it does not show; a failed or cancelled action releases the keys and buttons it may have left pressed. |
| Desktop control | Chrome on Linux: apps started under XWayland with accessibility on, web pages readable, background tabs skipped in reads; no input sent while GNOME's consent prompt shows (held input would land later in another window); text fields focused through accessibility; an app's own popups accepted. Verified with a profile-picker, multi-tab Chrome workflow on Kali. |
| Desktop control | Several tasks at once: one input turn per action, focus confirmed before input, no input into windows X cannot see on GNOME; GTK 4 controls pressed through accessibility; long values read by their start and end; newlines typed as Return on Linux; process names on Linux. Verified with a two-task Mousepad and Calculator workflow on Kali. |
| Desktop control | Waits until a window stops changing; window reservations that refuse input about to land in the wrong app; drags that check the drop target and report windows on the path; Linux controls by name through AT-SPI; GNOME (Window Calls) and KDE (kdotool) window lists on Wayland; `desktop_setup` with one install command. |

## Plan

Each item names what done means. Items in one phase are independent of each other. The detailed engineering plan for unattended runs, multi-agent work, OS and media control and self-improvement is in [autonomy-plan.md](autonomy-plan.md).

### Phase 1: finish what this release started

1. **Swarm members that keep their conversation.** Done in this release for the shared workspace: a woken worker continues its own session (`agent(..., { session })` in the workflow engine, a resume path in the subagent service). Still open: worktree workers, which get a new folder each round.
2. **Message a worker during a run.** Done: a post typed in the result card reaches the board of a running swarm and wakes the addressed worker.
3. **Live board pane.** Done in this release: the workflow run view shows the swarm's message board (and a mission's notes) as it runs. Still open: filter by member and follow mode.
4. **Exercise every connector's sign-in.** Done in this release up to the account step: every listed connector was checked to publish its authorization server, accept self-registration and offer PKCE; 12 that did not were removed. Completing a sign-in needs an account on each service.
5. **Website sessions without Node.js.** Done: the session's browser server ships with the desktop app instead of starting through `npx`.

### Phase 2: close the gaps to the others

6. **Cloud and background runs.** Not done: runs stay on the local machine; an experimental SSH environment package is a starting point, not a shipped remote execution target.
7. **Pull-request review bot.** Partial: the GitHub Action runs a read-only review and posts one updated PR comment; it has no inline review comments, fix commits or GitLab equivalent.
8. **Editor depth.** Partial: the VS Code extension offers ask, selection, review, open and stop commands; it has no per-hunk accept/reject diff and no inline completion from a local model.
9. **Automations.** Partial: schedules, goals and budgets exist; webhook-driven automation lives in experimental packages and is not presented as a unified user feature.
10. **Signed installers.** Not done: the README documents an unsigned Windows installer and an untested macOS build; signing and notarization plumbing exists only for production release environments.

### Phase 3: lead

11. **Self-improving playbooks.** Partial: opt-in learning and playbook proposals run from deterministic local heuristics; live verification remains incomplete.
12. **Connector builder.** Not verified: no shipped API-description-to-MCP builder is documented in the README or current package docs.
13. **Local-model reliability.** Partial: Ollama support includes prompt shaping and internal `coding-basic` scorecards; no published per-model compatibility table ships in the app.
14. **Desktop control on macOS at the same level.** Unverified: desktop tools share cross-platform code, but macOS parity is not demonstrated by current README evidence or shipped tests.
15. **Measured quality.** Not done: internal five-task `coding-basic` scorecards and SWE-sweep submission preparation exist; no public SWE-bench Verified or UI-task benchmark results are published.

## Sources

- [Antigravity `/swarm` documentation](https://antigravity.google/docs/swarm/)
- [Google's announcement of `/swarm`](https://x.com/Google/status/2120186189147734376)
- [Playwright MCP](https://github.com/microsoft/playwright-mcp)
- [Cursor in 2026: features and pricing](https://codemyspec.com/blog/cursor-review-2026)
- [Cursor 3 agents window guide](https://www.digitalapplied.com/blog/cursor-3-agents-window-complete-guide)
- [OpenAI: Codex for (almost) everything](https://openai.com/index/codex-for-almost-everything/)
- [Trae changelog](https://trae.ai/changelog)
- [Trae review 2026](https://diyai.io/ai-tools/code-generation/reviews/trae-ai-review/)
