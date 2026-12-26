# Hack Dev Code

**An AI agent that works on your computer the way a person does.** It writes and fixes code, runs whole projects with a team of specialist agents, and operates the desktop and the browser: it opens apps, reads windows, clicks, types and checks its own work. It can keep working while you are away, remembers what it learns from one conversation to the next, and runs on the model you choose: local Ollama models that never leave your machine, DeepSeek, or any OpenAI-compatible provider.

Hack Dev Code ships as a desktop app for Windows, a Web UI and a command line for Windows, macOS and Linux, a VS Code extension, and a GitHub Action for pull-request review. Everything runs on your machine: there is no hosted backend and no account to create.

---

## Contents

1. [What it does](#what-it-does)
2. [Install](#install)
3. [Quick start](#quick-start)
4. [Models and keys](#models-and-keys)
5. [Desktop and browser control](#desktop-and-browser-control)
6. [Multi-agent work](#multi-agent-work)
7. [Running while you are away](#running-while-you-are-away)
8. [Memory and learning](#memory-and-learning)
9. [Images, audio, video and voice](#images-audio-video-and-voice)
10. [Permissions and safety](#permissions-and-safety)
11. [Customize: skills, connectors, MCP and App Control](#customize-skills-connectors-mcp-and-app-control)
12. [Integrations](#integrations)
13. [Configuration](#configuration)
14. [Architecture](#architecture)
15. [Build from source](#build-from-source)
16. [Known limitations](#known-limitations)
17. [Contributing, license and acknowledgements](#contributing-license-and-acknowledgements)

---

## What it does

| Area | Capability |
|---|---|
| **Coding** | Reads, writes and edits files, runs shell commands (PowerShell or Bash), searches with `glob`, `grep` and a ranked `code_search`, and keeps a to-do list that it finishes before it reports back. A terminal it can see as a screen (`terminal_screen`) lets it drive interactive programs such as `vim` and `htop`. |
| **Teams of agents** | `hackdev` runs a planned project with specialist builders and independent review gates; `hackdev_swarm` runs a named team that coordinates on one message board; `hackdev_roundtable` has specialists debate a hard question and agree on an answer. Every subagent is listed in the conversation header, and clicking one opens its conversation. |
| **Desktop control** | Launches apps, lists and reads windows through UI Automation (Windows) or AT-SPI (Linux), acts on numbered controls, reads text with OCR, clicks, drags, scrolls, types and presses shortcuts with real input across every monitor, and shows live actions through a click-through overlay with pause, takeover and stop controls. |
| **Browser** | A built-in browser pane in the desktop app, agent control of Chrome through Chrome DevTools with a persistent profile, and signed-in website sessions bound to a chosen real Chrome profile or an isolated dedicated profile for accounts that have no API. |
| **Unattended runs** | A background daemon keeps the Host running after you close the window. Schedules and goals fire on their own, with token, cost and time budgets, a risk guard for runs nobody watches, a tamper-evident audit log, and approvals from your phone. |
| **Memory** | Facts and working procedures carry over to later conversations; recurring failures become evidence-backed pitfalls, and Settings → Learning shows cross-domain metrics plus versioned playbooks with shadow/canary validation, approval, rollback and deletion. |
| **Media** | Describes images and video frames for models without vision, transcribes audio offline with timestamps, keeps a video's audio and subtitles with its frames, and offers offline voice input, read-aloud, and screen-aware Live voice collaboration with annotations and takeover controls. |
| **Models** | Local Ollama models, DeepSeek, or any OpenAI-compatible provider, with several keys per provider and an ordered failover chain that can end at a local model. Costs are shown per conversation and per model. |
| **Extensibility** | **Settings → Customize** for skills, connectors, MCP servers and App Control; a plugin marketplace; custom instructions and `AGENTS.md` files; subagents and workflows. |
| **Undo and resume** | **Undo** on your newest message takes that prompt back and puts back the files the agent changed since. A dropped connection is waited out and the task carries on at the same step; a stopped turn has a **Continue** button. |

The agent runtime is the upstream DeepSeek Harness (agent loop, subagents, session store, execution hosts and workflow engine), merged up to upstream master of 14 December 2026 (0.3.0-rc.2). On top of upstream defaults (`session-store`, `working-directory-context`, `latest-reminder`, `ui-react`, `cua-animations`, `device-hub` and SSH `exec-host`), Hack Dev Code adds desktop and Chrome control, local models, the Customize area (140 MCP servers, 121 OAuth connectors, 128 skills and a 148-plugin curated Discover index), multi-agent work, unattended runs, memory and media—with zero default telemetry or DeepSeek server contact.

---

## Install

### Desktop app (Windows)

Download the installer from the [Releases](https://github.com/raghubirmahato/Hack-Dev-Code/releases) page and run it. It installs for the current user and adds the `hackdev` command to your terminal.

- The installer is not code-signed yet, so Windows SmartScreen may ask you to confirm: choose **More info → Run anyway**.
- The app runs with normal rights by default, so an unattended restart never stops at a Windows administrator prompt. To let the agent install software and operate apps that run as administrator, set `HACKDEV_RUN_AS_ADMIN=1` or start it with `--admin`: it then asks once at startup.
- If Hack Dev Code is running when you install, update or uninstall, the installer offers to close it. Quit it from the system tray if the installer reports it is still running.
- Installers built by the release workflow update themselves from GitHub Releases. An installer built on your own machine without `DSH_DESKTOP_UPDATE_GITHUB` does not update; install the next one over it.

### macOS and Linux

On macOS, use the Web UI and the command line from source (see [Build from source](#build-from-source)). The desktop app can be built from source too, but it has not been tested on a Mac.

On Debian, Ubuntu, Kali and other Debian-based Linux (x64), install the desktop app:

1. Download the `.deb` file from the [releases page](https://github.com/raghubirmahato/Hack-Dev-Code/releases) and install it from the folder it is in. `apt` also installs the tools desktop control uses:

   ```sh
   sudo apt install ./hack-dev-code-*-linux-amd64-unsigned.deb
   ```

2. Open **Hack Dev Code** from the app menu. The `hackdev` command works in terminals too.
3. On GNOME, log out and in once. The app installs a small GNOME extension at its first start, and GNOME loads extensions at login. From then on the agent sees every window and uses the mouse, keyboard and screen without permission prompts.

The package does not update itself: install a newer `.deb` over it (add `--reinstall` to the command when the version number is the same). `sudo apt remove hack-dev-code` removes the app and keeps your data in `~/.hackdevcode`. On other distributions, build the AppImage from source (`pnpm run package:desktop:linux:x64:local`).

To run it from source on Linux instead, set up desktop control once, after [building from source](#build-from-source):

1. Install the desktop tools. Run `desktop_setup` (or ask the agent to) for the exact command for your distribution; on Debian, Ubuntu and Kali it is:

   ```sh
   sudo apt-get install -y x11-xserver-utils x11-utils xdotool imagemagick wmctrl xdg-utils xclip tesseract-ocr \
     python3-gi gir1.2-atspi-2.0 at-spi2-core wl-clipboard grim
   ```

2. On a Wayland desktop (GNOME, KDE and most current distributions), run this from a terminal in your desktop session:

   ```sh
   pnpm run setup:linux
   ```

   On GNOME it installs the "Hack Dev Code desktop control" extension, without a password; log out and in once afterwards. The trade-off: a program running as you that reads the extension's token could control your desktop too. You can turn it off in the Extensions app.

   On other desktops it asks for your password, installs ydotool when missing, runs its input service as `hackdev-ydotoold.service` (started at every boot), and allows screenshots in your desktop permission store. Without this step, GNOME asks you to "Allow Remote Interaction" before the agent's clicks and typing reach apps, and asks before screenshots. It prints `desktop input and screenshots are set up` when done. Running it again does nothing once the service is running.

   `pnpm run start:web` and the desktop tools at start run the same check and ask for the password if this step was skipped; `pnpm install` runs it too when it installs something (an install that finds everything up to date skips it). It needs a desktop terminal: over SSH no password dialog can be shown. The trade-off: any program running as you can also send input through that service. Cancelling is remembered for seven days; set `HACKDEV_SKIP_LINUX_SETUP=1` to skip it, or turn off `linuxPermissionSetup` in the native driver's settings. Background (daemon) runs never ask.

3. Start Hack Dev Code with `pnpm run start:web`.

In a Wayland session without the GNOME extension, apps the agent starts open under XWayland so the X11 tools can read and arrange their windows; input goes through the ydotool service from step 2.

---

## Quick start

1. Open Hack Dev Code (or run `pnpm run start:web` from a source checkout and open the printed address).
2. Choose a workspace folder.
3. Open **Settings → Models** and pick an Ollama model or add a provider's API key. The first model that works becomes the default; change it any time from the model menu in the composer.
4. Ask for something:
   - *"Add a health check endpoint and a test for it."*
   - *"Open Calculator and work out 12 × 7."*
   - *"Install the code-review skill and review my last commit."*
   - *"Use hackdev to build a single-page expense tracker with tests."*
   - *"Every weekday at 9:00, summarize yesterday's commits in this repository."*

From a terminal:

```sh
hackdev "Fix the failing tests in this repository"
hackdev --profile headless "Review the changes on this branch"
```

---

## Models and keys

- **No preset model.** Nothing is chosen for you: the first model that works becomes the default (DeepSeek only when no other provider has a model), and your own choice in the composer is remembered.
- **DeepSeek.** Paste the key in **Settings → Models**, or set `DEEPSEEK_API_KEY`. There is no DeepSeek account sign-in.
- **Other providers.** Add any OpenAI-compatible endpoint in **Settings → Models**.
- **Local models.** The **Ollama** tab lists the models you have downloaded and adds the one you pick; nothing leaves your machine. Ollama's default 4,096-token context is too small for an agent, so Hack Dev Code creates a `hackdev/<model>` variant with a 32,768-token context (sharing the original's files). Each model is recorded with its real context length, models that see images are marked, and a model that cannot call tools is shown as such. Pick one that supports tool calls, such as Qwen 3, Llama 3.1+ or Mistral Nemo. A tool call a local model writes into its answer as text is read back as a real call. Ollama on another port or machine works too: type its address in the tab.
- **Key pools.** Add several keys per provider with **+ Add another key**, or paste them one per line (spaces and commas work too). Each conversation keeps one key while it works, so that key's prompt cache stays warm, and new conversations take the next. A rate-limited key rests for a minute (or as long as the provider asks), an invalid or unpaid key for 15 minutes, and the same request continues on the next key.
- **Failover.** List routes in `failover` on the `llm` row (for example a second provider, then a local Ollama model last). A request that hits a rate or quota limit before any output moves to the next route; when every route is exhausted, a goal waits until the soonest reported reset instead of giving up.
- **Cost.** The usage pill in the composer and the Models page show tokens and cost per conversation and per model; a model without a price shows "unpriced", never $0.
- **Storage.** Keys are kept in the app's credential store, encrypted at rest with Windows DPAPI on Windows. Before a request goes to a cloud provider, secrets in it are replaced with placeholders, so a key the agent reads never reaches the model.

Hack Dev Code is tuned to work with smaller and free models: tools return text a model without vision can act on (numbered controls and OCR coordinates), tool groups load on demand to keep requests small, and the agent is reminded to finish open to-do items before it stops. Long conversations stay light: a conversation idle for 30 minutes is released from memory and reopens on next use, and history is summarized well before a very large context window fills.

---

## Desktop and browser control

The desktop tools work on Windows and on Linux with X11 or Wayland; macOS uses its native computer-use provider.

| Tool | Does |
|---|---|
| `desktop_screenshot` | Captures a window, a display, a region or the whole desktop with its coordinate mapping. On Windows a window behind others is captured without bringing it forward. Optional OCR. |
| `desktop_window` | Lists windows (including the taskbar and hidden tray icons); reads a window's controls as numbered `[n]` entries; focuses, moves, resizes, minimizes or closes; waits for a window, for text, or for the window to stop changing; `reserve` keeps a window for one task, so input about to land in another app is refused before it is sent. |
| `desktop_element` | Clicks, invokes, toggles, expands, selects, sets values or focuses a control by number, name or automation id, waiting for a control that has not appeared yet. |
| `desktop_pointer`, `desktop_drag`, `desktop_scroll` | Real mouse input on any monitor, with modifier keys. A drag names the windows at both ends; with `onto` it refuses before starting when that window is not under the drop point. |
| `desktop_keys`, `desktop_type` | Key chords and text into the window in front. Long text is pasted through the clipboard, which is restored afterwards. |
| `desktop_ocr` | The text on screen with the centre point of each line. |
| `desktop_open` | Starts an app by name or command and reports its new window. Script-running protocol handlers and network paths are refused. |
| `desktop_setup` | What works in this session and what is missing, with one install command and the other steps. |
| `desktop_sequence` | Up to 30 of these steps in one call, stopping at the first failure; a step marked `optional` (a save prompt or cookie banner that may not appear) is skipped when it fails. |

Pass `then_read: true` and the result also says what the window in front shows afterwards. Pass `expect` and the call checks its own outcome: it waits until the window shows a text, a window opens or closes, or the window's text or pixels change (including canvases and media), and fails with what is in front instead, so a sequence stops before it acts on the wrong window. `retries` (up to 3) repeats a click, key press, scroll or drag that did not take; typing and launching are never repeated.

Each Host mounts exactly one Computer Use provider: the native macOS provider on macOS, and the cross-platform Cua Driver native provider on Windows and Linux (the older native Windows provider stays opt-in and cannot run alongside it). Every provider emits `cua/action` start/finish events and runs the blocking `cua/before-action` waterfall gate before dispatch, so overlays, safety stops and learning listeners see the same lifecycle regardless of platform.

Several tasks can work at once: each action holds the mouse and keyboard from bringing its window forward to its last key, and sends nothing when the window is not really in front. Keys and buttons left pressed are released when an action fails or the tools unload, and the screen is kept awake while the agent works.

**GNOME on Wayland.** GNOME passes simulated input through its "Remote Desktop" permission. The first time, it shows a prompt whose **Allow Remote Interaction** switch must be turned on before **Share**; sharing with the switch off starts a session that drops every key and click. While the prompt is up, nothing is sent (GNOME would deliver it later to whatever window has focus). Typing still works without the permission: the text goes in at the focused field through the accessibility bus. Input never goes to a native window these tools cannot see; a covered click is pressed through accessibility instead.

**Chrome.** The agent drives Chrome through Chrome DevTools, and several conversations can use it at once. To let it use your own Chrome with your sign-ins, switch on remote debugging once at `chrome://inspect/#remote-debugging`; Chrome then asks you to allow the connection each time it or Hack Dev Code starts. The agent signs in with accounts saved in Chrome without seeing the password, works in tabs of its own behind yours, reads and changes requests and responses, hides cookie banners and ads, and can use every part of DevTools. When a site checks for a human, it asks you to complete the check.

**Signing in to a website.** Under **Settings → Customize → Connectors**, choose a real local Chrome profile (or the dedicated isolated profile) in the mandatory profile picker before **Open sign-in**. The picker shows the profile's avatar, name, optional account email, source browser and whether it is running; it reads only Chrome's `Local State` metadata and lock state, never cookies, `Login Data` or passwords. The binding is saved per site. A signed-in site launches or attaches to that profile with its own DevTools port; if Chrome already has the profile locked without remote debugging, the picker asks you to close Chrome or choose the dedicated profile instead of modifying your profile files.

---

## Multi-agent work

### Missions

Ask the agent to "use hackdev" for work that deserves a team. The pipeline is fixed in code; the model only supplies the mission text and caps within your limits, so the checks always run.

```mermaid
flowchart TB
    M(["Mission"]) --> C["Council<br/>analyst, scout, planner"]
    C -->|"validated task graph"| F["Forge<br/>parallel specialist builders"]
    F --> FC["Fact-check<br/>re-run claimed evidence"]
    FC --> G1["Gate 1: Verifier<br/>build, run, test, fix"]
    G1 --> G2["Gate 2: Quality and UX<br/>code review, real screenshots"]
    G1 --> G3["Gate 3: Security<br/>validation, authz, secrets, dependencies"]
    G2 --> I{"Integrator<br/>every acceptance criterion met?"}
    G3 --> I
    I -->|"no, waves remain"| F
    I -->|"yes"| R(["Report<br/>results, evidence, needs attention"])
```

| Agent | Responsibility |
|---|---|
| Requirements analyst | Turns the mission into requirements and testable acceptance criteria. |
| Codebase scout | Maps the stack, commands, conventions and risks into `.hackdev/PROJECT_MAP.md`. |
| Planner | Sizes the team and returns small tasks with dependencies, owned paths and specialist roles. |
| Specialist builders | One per task (frontend, backend, data, test, docs, security, ...), each in its own git worktree, merged back one at a time. |
| Splitter | Breaks a task a builder could not finish into ordered subtasks. |
| Fact-checker | Confirms listed files exist and re-runs the cheapest decisive evidence. |
| Verifier, Quality + UX, Security | Independent gates with bounded review-fix loops and a regression pass. |
| Integrator | Opens follow-up tasks for unmet criteria. |
| Chronicler | Writes `RUN_REPORT.md` and compacts long-term memory. |

Agents hand work over through a typed blackboard (contracts, decisions, facts, risks, handoffs, questions). Every agent on one task also shares a live **team board** (`team_board`): a post reaches the agents it is addressed to before their next step, agents claim the files they are about to edit, and the board survives a restart. `.hackdev/PROGRESS.md` lets a rerun plan only the remaining work, and `hackdev_review` runs only the gates on work done elsewhere. Each role can run on its own model (`models.planner`, `models.builder`, `models.verifier` on the `tool-hackdev` row), so a strong model plans and audits while a lighter one builds.

The pipeline guards against the ways small models go wrong: tasks that would edit the same files run in order, the planner gets three attempts at a valid plan, a wave that makes no progress ends the run, only the agent you talk to can start a mission, the planning and checking roles may write only notes under `.hackdev`, and a member that forgets its structured report is reminded before it counts as failed. The full design is in [docs/hack-dev-code.md](docs/hack-dev-code.md), and the plan from here is in [docs/roadmap.md](docs/roadmap.md).

### Swarm

Ask for a swarm ("use a swarm to ...") when the work splits into pieces that can be built at the same time.

```mermaid
flowchart TB
    P(["One prompt"]) --> C["Coordinator<br/>maps the project, names the swarm,<br/>briefs each worker"]
    C --> B[("Shared message board<br/>assignments, questions, diffs, tests, problems")]
    B --> W["Workers @parser @api-tests @docs<br/>parallel, own worktree each"]
    W -->|"diff and test posts, questions"| B
    B --> V["Verifiers<br/>one per two to four workers,<br/>re-run tests, challenge diffs"]
    V -->|"problems go back to the author"| B
    B -->|"workers with problems are woken"| W
    V --> R(["Coordinator's report<br/>every acceptance criterion checked"])
```

The coordinator names each worker by its task and briefs it on what it owns, what it must not touch and what done means. Workers talk only on the board (`@name`, `@all`, `@coordinator`). Verifiers re-run the tests and send each problem back to the worker that wrote it, and a monitor ends a swarm that has gone quiet. The board shows live in the run view and is written to `.hackdev/swarm/BOARD.md`. Every worker is a full agent, so a swarm uses far more model quota than one conversation.

### Roundtable

Ask for a roundtable ("use a roundtable to answer ...") when a question needs more than one line of thought. A **captain** directs the discussion and writes the answer; a **researcher** backs claims with paths, command output or URLs; a **logician** works the problem step by step; a **contrarian** looks for hidden assumptions and better alternatives. Choose 2 to 16 agents and 1 to 4 rounds. The result shows the answer with its confidence, what was agreed, each dispute and how it was settled, and any remaining dissent. A roundtable answers; it does not change your files.

---

## Running while you are away

- **Daemon.** `hackdev daemon install` runs the Web Host in the background and at every login, and restarts it after a crash, waiting longer after each crash in a row and stopping after ten (a login entry in your user account on Windows, needing no administrator rights; a LaunchAgent on macOS; `systemd --user` on Linux). On macOS and Linux the service keeps the installing shell's `PATH`, so it finds Homebrew and `~/.local/bin` tools. `--preset <name>` picks the permission preset for the runs it starts (default `unattended-safe`, whose risky steps run without waiting for anyone). Closing the window keeps runs going, and the desktop app attaches to the running daemon instead of starting a second Host. `hackdev daemon status`, `start`, `stop`, `url` and `uninstall` manage it. After a crash it continues the sessions that were working, up to three crashes in a row; after that it asks you.
- **Schedules.** Ask for a recurring or one-time task ("every Monday at 8:00 ..."). A schedule can retry a failed delivery with capped backoff and can carry a `budget` of tokens, USD and minutes; one that goes over pauses and says which limit it hit.
- **Goals.** A goal keeps the agent working across turns until it is done, with the same kind of budget. With `autoResume: 'on-boot'` it resumes after a restart with a recovery note.
- **Runs nobody watches.** Schedule and goal runs started by the daemon use the `unattended-safe` preset. Every tool call gets a deterministic risk score: calls that must never happen unattended (destructive commands outside the workspace, force pushes, credential reads) are refused, risky calls wait for your approval up to a time limit, and a git checkpoint is taken before destructive ones. A loop breaker stops edit-revert cycles and repeated errors.
- **Approvals from your phone.** The opt-in `remote-approvals` row pairs a phone with a one-time code and sends status and approval requests to the installable Web app at `/remote-approvals/app`, through Web Push over your own tunnel (for example Tailscale or Cloudflare). It has a sender allowlist, a cap on which risk levels can be approved remotely, rate limits and a kill switch.
- **Audit log.** The opt-in `audit-log` row keeps a hash-chained record of every tool call (argument hashes, never the arguments) and every trust decision. `hackdev audit verify` detects a changed, removed or reordered row.
- **Sleep.** While agents run, the computer is kept awake; after it wakes, schedules catch up and MCP servers reconnect.

---

## Memory and learning

- **Study.** Ask an agent to study a book (PDF, EPUB, Word), a web page, a YouTube video or a recording, and every later session can use it: it knows what it studied, links facts across sources and names the page. Preferences you mention are remembered, and a new one replaces the old. YouTube needs [yt-dlp](https://github.com/yt-dlp/yt-dlp). See the [brain package](packages/memory/brain/README.md).
- **Memory across conversations.** The agent stores durable facts and working procedures with `memory_store` and finds them with `memory_recall`. Each new conversation starts with a short digest of what it knows, fixed for the whole conversation so the prompt cache stays valid. A procedure that keeps failing drops out of the digest.
- **Known pitfalls.** Thumbs-down feedback, undone prompts and clusters of repeated tool errors become proposals with evidence. The ones seen most often are shown to each new conversation as known pitfalls, and an agent closes one with `feedback_proposals` once it has stored the fix. Failed Live talk requests count too.
- **Settings → Learning.** Lists open known pitfalls, learned Live voice preferences and stored playbooks with version history, confidence, fallback anchors and shadow/canary state. You can inspect a playbook, approve a proposal, roll back to an earlier version, delete it, or forget a learned voice preference. Cross-domain RSI metrics cover action sequences, latency, retries, selector breaks, takeovers, aborts, corrections and turn outcomes, recorded locally in SQLite and updated by Computer Use and Live talk events. After a spoken multi-step task succeeds, the agent can offer to save it as a versioned playbook.
- **Unprecedented tasks.** Every agent follows a fixed method for work nobody has done before: reduce it to first principles, research, build the smallest prototype or calculation that tests the riskiest assumption, iterate, and keep going across turns instead of answering "not possible". When a requirement truly conflicts with a physical law, the agent names it and works on the closest design that serves your goal, and it reports only what it has verified.
- **Opt-in.** Self-improving website playbooks and the self-improvement runner (data changes apply only after evals pass, with automatic rollback; code changes only ever become a branch for review) are off by default.

Memory lives in the Hack Dev Code home on your machine and is never sent anywhere except in the prompts of the model you chose.

---

## Images, audio, video and voice

- **Video studio.** Ask for a video, an animation, a render or a soundtrack, or type `/video-studio`. An agent studies a reference film shot by shot, builds scenes in [Blender](https://www.blender.org), lights them with real skies, uses scanned plants, rooms and materials from [Poly Haven](https://polyhaven.com) (free, fetched only after you agree), writes original music and sound, adds a narrator and captions, cuts on the beat and tests the result. It needs Blender and FFmpeg, and is not part of the Linux version. Faces do not act yet; see [its limits](packages/skill/skill-cinematic/README.md#known-limitations-and-deferred-work).
- **Images for models without vision.** When the chosen model accepts text only, any vision model you have configured describes each image, screenshot and video frame: the text, the layout with pixel positions, the controls, and for photos and renders the subjects, materials, lighting and camera. `inspect_image` asks a vision model a specific question (with zoom and presets for 3D briefs, web-page specs, clickable elements, transcriptions and chart values), and `compare_images` scores a render or rebuilt page against a reference and lists the fixes. Both also report colours and match scores measured on your computer, so they give exact numbers even when no vision model answers.
- **Audio.** `read_audio` transcribes speech offline (non-Latin scripts such as Hindi come back incomplete, a known limitation) (Whisper through sherpa-onnx, downloaded on first use with a SHA-256 check) and returns `[MM:SS.t - MM:SS.t]` segments for a whole file or a window of it.
- **Video.** `read_video` samples frames and keeps the audio transcript and subtitles aligned with them; `ui_change` mode picks frames where a screen recording changes.
- **Voice input.** Speech is transcribed locally with Whisper (`small` by default, about 378 MB on first use, each file checked against a pinned SHA-256), which detects the language itself across 99 languages, Hindi and Nepali included. Automatic selection uses Whisper only, so Hindi or Nepali speech is never silently routed to a less-capable recognizer; SenseVoice stays available as an explicit opt-in provider, and an OpenAI-compatible service can be chosen in settings. Text appears phrase by phrase while you speak, an optional pass with your chat model removes filler words and fixes punctuation, and a personal vocabulary guides clean-up and prompt-capable providers to spell names and technical terms your way. When you correct a word it heard wrong, it offers to add it to the vocabulary.
- **Read aloud.** Replies are spoken with Kokoro-82M for English (320 MB on first use) and Piper voices for Hindi and Nepali (about 21 MB each), picked by the reply's script and language.
- **Live talk.** The **Live** button in the composer, or the `Start live talk` command, starts a hands-free conversation: say what you want ("open YouTube and play a song") and the agent does it, with desktop control when the computer-use tools are on. You can speak again while it works to change the task, talking over it stops its speech, and it tells you by voice when it is done. After the first turn, a speculative preflight starts transcribing and prefetching before you finish speaking. Explicit phrasing preferences such as "be brief", "speak in Nepali" or "ask me before acting" are learned with evidence, applied from the next Live talk activation, and listed under Settings → Learning where you can forget them. Say "stop listening" to end it.
- **Live overlay and collaboration (Desktop).** While Live talk or Computer Use runs, a click-through overlay draws status, highlights the target control and ripples around clicks/actions, and carries a compact control bar for **Pause**, **Resume**, **Take over**, **Stop** and **Emergency stop**; pressing Escape twice within 600 ms triggers the emergency stop. Pausing, taking over or stopping blocks `cua/before-action` before any input is sent. Voice annotations can be added by the Host API, and a DOM fallback shows the same state in browsers without the Desktop bridge.
- **Dictate into any app (Desktop).** Press `Ctrl+Shift+Space` in any app to start dictating and again to finish; the text is pasted where your cursor is and your clipboard is put back.
- **Media cache.** OCR text, image descriptions and transcripts are cached by content hash, so reading the same file again costs no model tokens.

---

## Permissions and safety

Interactive conversations start with **Full access**: agents and their subagents install, edit, delete and run commands without asking. That suits a personal machine. To add limits back:

- choose **Workspace Write** or **Read Only** in the composer;
- set `DSH_PERMISSION_MODE=workspace-write` (or `read-only`) before starting;
- change `defaultPreset` on the `permission` row.

Runs started by the daemon use `unattended-safe` (see [Running while you are away](#running-while-you-are-away)). In read-only sessions, installing MCP servers, skills or plugins asks for approval. Secrets are kept out of code, prompts, reports and logs, and are replaced with placeholders before any request to a cloud model.

---

## Customize: skills, connectors, MCP and App Control

Open **Settings → Customize**. It has four pages:

- **Skills.** Seven skills are built in: code review, systematic debugging, bug sweep, test-first development, commits and pull requests, security review and web research. Below them is a searchable directory of **128** commit-pinned, open-licensed (MIT / Apache-2.0) skills from public collections (Anthropic, OpenAI, Cloudflare, Sentry, Hugging Face, Expo, Stripe, Prisma, Neon, Sanity, Superpowers and more), installed or removed with one click. A skill you installed by hand is left alone, and one of your own with a built-in's name takes its place.
- **Connectors.**
  - **Sign in to any website.** Paste a link, choose a real local Chrome profile or the dedicated isolated profile in the profile picker, and open sign-in. A browser window opens on that profile; sign in there and close it. The agent can then drive that signed-in browser when a task needs your account. You type your password into the real browser; Hack Dev Code never sees or stores passwords or cookies, and the dedicated profile lives under `~/.hackdevcode/site-sessions`. The agent records what it learns about each site in a versioned playbook and asks before it posts, sends, buys or deletes unless you asked for exactly that.
  - **Services with a connector.** **121** verified official vendor services (Figma, Notion, Linear, Atlassian, GitLab, Stripe, Vercel, Cloudflare suite, Supabase, Sentry, Canva, PagerDuty, New Relic, Contentful, Mux, Fly.io, Upstash, Turso, Convex, Calendly, CircleCI, Make and more), each live-verified for OAuth PKCE (`S256`) and dynamic client registration. Services that need a pre-registered app are reached through a website session or custom OAuth client fields. You can also add a connector by its MCP address.
- **MCP servers.** A searchable directory of **140** verified servers across developer tools, productivity, communication, finance, analytics, AI & ML, media, security, IoT & home, Windows/OS tools, data, cloud and search/docs. Switch one on, store the keys or folders it needs, or add your own from a command or an address. Keys are stored encrypted and never shown again.
- **App Control.** Lists the apps installed on the computer and connects one with a click, so the agent operates it through a generated MCP server.

The **plugin marketplace** is the **Discover** tab of the Plugins page, pre-loaded offline with a curated index (`builtin://hackdev-curated/index.json`) of the Hack Dev Code bundles; you can add or remove custom index URLs at any time. MCP servers (140) and skills (128) install from Customize, under MCP servers and Skills: the plugin installer takes only Hack Dev Code bundles, and the catalog check refuses anything else in the index. All four catalogs are checked by `npx tsx scripts/verify-plugin-catalogs.ts` (and `--network` for live upstream verification).

---

## Integrations

- **VS Code.** The extension in [`extensions/vscode`](extensions/vscode) runs tasks on your workspace, asks about a selection, reviews your changes and opens the full app inside VS Code.
- **GitHub pull-request review.** The composite action [`.github/actions/hackdev-review`](.github/actions/hackdev-review/action.yml) reviews a pull request in read-only mode and posts the review as a comment:

  ```yaml
  - uses: actions/checkout@v4
    with: { fetch-depth: 0 }
  - uses: ./.github/actions/hackdev-review
    with:
      api-key: ${{ secrets.DEEPSEEK_API_KEY }}
  ```
- **Custom instructions.** **Settings → General → Custom instructions**, or `AGENTS.md` files: `~/.hackdevcode/AGENTS.md` for all projects, `AGENTS.md` in a project, `AGENTS.local.md` for private notes. They become the agent's own way of working for the whole conversation and every agent in it, subagents included; a described persona is kept in every reply. Up to 400,000 characters.
- **Sessions store.** Conversations are kept as JSONL logs by default; `hackdev sessions store sqlite` moves a home to SQLite (with a backup), and `hackdev sessions store jsonl` moves it back.

---

## Configuration

Every setting is documented in [docs/config-catalog.md](docs/config-catalog.md) and every tool in [docs/tool-catalog.md](docs/tool-catalog.md). Bundles choose which plugins run; see [`packages/bundle/base/cordis.patch.yml`](packages/bundle/base/cordis.patch.yml). An opt-in row (`audit-log`, `remote-approvals`, `self-improve`, `website-playbooks`) is turned on by removing its `disabled: true`, or from the Plugins page.

---

## Architecture

Hack Dev Code is a TypeScript monorepo built on the Cordis plugin framework: every capability (a tool, a model adapter, a UI panel) is a plugin, and product bundles choose which plugins to mount.

```text
apps/cli, apps/web, apps/desktop     command line, Web UI and Electron desktop shell
packages/core                        agent loop, tools runtime, system prompt
packages/llm                         model adapters, key pools, failover, usage and cost ledger
packages/computer-use                desktop control on Windows, Linux and macOS
packages/hackdev                     missions, swarms, roundtables and their result cards
packages/schedule, packages/goal     schedules and goals
packages/guard                       risk guard, audit log, secret redaction, loop breaker
packages/memory                      memory store, feedback miner, self-improvement, website playbooks
packages/media                       audio, video, media cache, offline speech
packages/remote                      phone approvals over Web Push
packages/mcp, packages/skill         MCP client and directory, skills
packages/customize                   the Customize settings area
packages/bundle                      product bundles (base, web-app, headless)
packages/*                           sessions, sandbox, credentials, file tools, UI and more
extensions/vscode                    VS Code extension
vendor/, native/                     vendored framework libraries, native sandbox helper
docs/                                design docs, plans and generated references
```

---

## Build from source

Requirements: Node.js 24.22.3 or newer in the 24.x line, or Node.js 26.13.1 or newer (see `engines.node` in `package.json`), and pnpm 11 (the repository pins its version in `packageManager`; Corepack uses it for `pnpm install`). Building on Linux also needs a C compiler and the Node.js headers (`sudo apt install build-essential`; with Debian, Ubuntu or Kali's `nodejs`, also `libnode-dev`). Use the official Node.js build from nodejs.org (or nvm or fnm) and put it first on `PATH`: Debian, Ubuntu and Kali package Node without TypeScript type stripping, which the build, `pnpm run start:web` and the tests need, and the build stops with a message naming this.

```sh
pnpm install
pnpm run setup:linux              # Linux desktop only, once: prompt-free input and screenshots
pnpm run start:web                # Web UI at http://127.0.0.1:3080
node apps/cli/lib/bin.js "..."    # CLI
```

`pnpm run start:web` runs `pnpm run build:artifacts` first when the artifacts are missing or were built at another commit, so the first start takes several minutes. After editing sources, run `pnpm run build:artifacts` or use `pnpm run dev:web`, which rebuilds as you edit. Outside a git checkout, set `DSH_CLIENT_COMMIT_HASH=abcdef1` to stamp the build.

Package the desktop app:

```sh
pnpm run package:desktop:win:x64:unsigned     # Windows installer
pnpm run package:desktop:mac:arm64:unsigned   # macOS, Apple silicon (untested)
```

Pushing a `v*` tag that matches the desktop version builds the Windows installer in CI and publishes it as a GitHub release that installed copies update from.

Checks:

```sh
pnpm run lint
NODE_OPTIONS=--max-old-space-size=8192 npx tsc -b tsconfig.host.json
NODE_OPTIONS=--max-old-space-size=8192 npx tsc -b tsconfig.client.json
npx vitest run <path>
```

Both type checks need the larger heap. On Windows, run tests with `TEMP` and `TMP` set to a folder you fully control, such as `%LOCALAPPDATA%\hackdev-test-tmp`; [docs/test-baseline.md](docs/test-baseline.md) lists the known platform failures. On a virtual machine that shares its host's CPU, set `DSH_COVERAGE_TEST_TIMEOUT_MS=30000`; on a VMware NAT network, add `RES_OPTIONS=use-vc`.

---

## Known limitations

- Results depend on the model; the agent can be wrong, so review what it changes.
- The Windows installer is not code-signed yet, and the macOS desktop app has not been tested.
- UAC prompts and the sign-in screen are on Windows' secure desktop, which no program can answer, by design. The agent asks you to approve or unlock.
- On GNOME and KDE Wayland, only the windows of X11 apps can be listed and moved; Sway and Hyprland expose every window. GNOME asks once per login session to allow remote interaction (see [Desktop and browser control](#desktop-and-browser-control)).
- The Windows capture fallback for RDP and virtual machines, phone approvals on a real phone, and an overnight sleep and wake have not been tried live yet. The self-improvement runner refuses protected paths with its own check, not yet with an OS sandbox.
- A website session needs Chrome, Edge or Chromium. Some websites ask to sign in again or show a verification challenge; the agent then asks you to finish it. A website's own terms decide whether automated use of your account is allowed.
- Chrome profile discovery and binding were verified with fixture Chrome profile trees and fake launchers, not by launching a live signed-in personal Chrome profile. Browser Use's `mode: site` attaches to the first enabled Chrome-profile-bound website session (or the pinned `site`) when a Session opens, and falls back to a persistent Chrome launch when no such site exists; this provider-to-site attachment is verified with a stub directory and fake fetch, not yet with a live signed-in Chrome profile. Concurrent Sessions using `mode: site` share that site's browser, so tabs can be visible across them. A real live Electron overlay launch and live microphone session were not exercised; overlay and voice preflight paths are covered by unit/component tests.
- The Desktop overlay uses one virtual-screen DIP canvas plus a primary-display control bar; mixed-DPI multi-monitor alignment is not pixel-perfect. Takeover comes from the overlay controls, double-Escape guard or Host control, not physical OS mouse polling. The real-time voice preflight and DOM fallback are covered by unit/component tests, not a live microphone session.
- RSI playbook healing, confidence updates and shadow/canary rollout use deterministic local heuristics (repeat failure counts and version snapshots), not a semantic replay of the site in a live browser.
- Undo puts files back only in a git repository. Images attached to an undone prompt are not put back in the message box; only its text is.
- Very small local models (around 4B parameters) can run a whole mission, but their plans and code are weak; the gates catch some mistakes, not all.

---

## Contributing, license and acknowledgements

Conventions for contributors and coding agents are in [AGENTS.md](AGENTS.md). Issues and pull requests are welcome.

[MIT](LICENSE). Third-party dependencies and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Hack Dev Code builds on the MIT-licensed DeepSeek Harness agent runtime.
