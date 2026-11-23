# Platform plan: vision for every model, sharper desktop control, a steadier app

This plan covers four tracks. Each item says what "done" means and how it is verified. Items inside a track are ordered
by value; items in different tracks are independent. Items marked *(report)* come from the November 2026 deep analysis
report, each checked against the code before it was added. Sandboxing and the report's proposal to change the default
permission preset are left out on purpose, so `danger-full-access` stays the default for autonomy.

## Track A: every model can see

Today a model whose route does not accept images receives a placeholder (`[image omitted because this model accepts
text only …]`). Screenshots from desktop control, pasted images and video frames are invisible to it, so DeepSeek's
text models and most local models cannot work from what is on screen.

1. **Vision bridge (done).** The LLM runtime gains one registration point, an image describer. When a request
   with images goes to a text-only model, the runtime asks the describer for each image and sends its description in
   place of the placeholder. A new plugin, `@hackdevcode/dsh-llm-vision-bridge`, provides the describer: it picks a
   vision-capable model the installation already has (a configured one first, otherwise the first model that accepts
   images, preferring the same provider) and asks it for a detailed, faithful description: visible text verbatim,
   layout, controls and their states, errors, charts and their values. Descriptions are cached per attachment, so
   every later request in the conversation sends the same text and the provider's prompt cache keeps working.
   Done when a text-only model answers questions about a pasted image and a desktop screenshot, and the unit tests
   cover selection, caching, failure fallback and recursion safety.
2. **Local fallback without a vision model (done; verified on Windows and Kali).** When no vision route works, the
   describer still reads the image locally: Windows OCR (`Windows.Media.Ocr`, no install), `tesseract` on Linux and
   macOS when present. The model gets the image size and each line of text with the part of the image it is in
   (`top-left` … `bottom-right`), which is most of what desktop work needs. Done: a text-only setup with no vision
   model reads a screenshot's text on Windows and on Kali; the layout labels were added after the report found them
   missing.
3. **Video understanding (done with FFmpeg; the browser-decoder fallback is deferred).** A `read_video` tool
   ([tool-video](../packages/media/tool-video/README.md)) samples a video file into keyframes at scene changes plus
   regular samples, stores them as image attachments, and returns them with timestamps; on a text-only model the bridge
   describes each frame, so the model gets a timeline. Done when a
   text-only model summarizes a 1-minute screen recording with correct timestamps.
4. **Settings row (done).** Settings → Models has an "Images for text-only models" row: Automatic, a specific model,
   OCR only, or Off, plus the OCR fallback switch. The vision bridge's route, automatic selection and OCR settings are
   now live, so a choice applies to the next image without a restart. Done: controller, component and registration
   tests at full coverage, and checked in a running Web UI, where choosing OCR only wrote the profile.
5. **Every image path admits text-only models (done) *(report)*.** Seven admission checks refused images for a route
   without declared image input before the runtime could describe them: pasted prompt images, subagent messages,
   `read_image`, `office_render`, computer-use screenshots, MCP tool images and ACP prompts. Each now accepts the image
   while `llm.describesImages()` is true, and the runtime also describes images for a route that does not declare its
   input while a describer is registered. Done: each gate has a test with and without a describer, and the computer-use
   test runs a real agent loop in which a text-only model receives a screenshot as its description.
6. **Descriptions survive a restart (done) *(report)*.** The describer kept descriptions in memory only, so a restart
   described the same images again and changed that part of the cached prompt prefix. Vision model descriptions are
   now kept in `vision-descriptions` in the Hack Dev Code home, keyed by the image's content id and the description
   prompt; OCR text is not kept, so a vision route can replace it later. Done: a restarted describer sends the kept
   text without a vision call.
7. **Faster Windows OCR (done) *(report)*.** Each OCR started a new `powershell.exe` (about 380 ms here). One
   reused PowerShell process now loads the engine once and takes paths as data; images after the first take 13 to
   15 ms. Done: worker tests with a scripted process, and a real two-image run on Windows.

## Track B: desktop control on Windows and Linux

8. **Screen understanding for text-only models (done).** `desktop_screenshot` takes `controls` and `ocr`; for a window
   capture on a model without image input both default to on, so the result carries the numbered `[n]` controls and
   the OCR lines beside the image (at most 8000 extra characters). Done by Antigravity, reviewed: tests for both route
   kinds, explicit overrides and the cap.
9. **Target by description (done for names).** `desktop_element` scores name queries: exact beats punctuation-close,
   prefix, whole word, substring and small typos, ignoring accelerator `&`, with a role bonus; a non-exact pick names
   its score and the runner-up, and tied top matches are refused. Colour and position words ("the blue … in the
   dialog") are not understood yet. Done by Antigravity, reviewed: matcher and integration tests.
10. **Self-healing actions (done).** When every attempt of a click or invoke with `expect` misses, `desktop_element`
   re-reads the window, finds the control again, and tries once through the other route (accessible action ↔ real
   click), saying which route worked; toggles, values and other actions that would apply twice never switch. Done by
   Antigravity, reviewed: route, re-resolution and no-switch tests.
11. **Linux Wayland without XWayland gaps.** Native Wayland windows on GNOME and KDE through their window APIs and
   the RemoteDesktop portal (input with a one-time consent), so native GTK 4 and Qt apps are controllable too.
12a. **App Control (done).** Settings → Customize → App Control lists the installed apps (Start menu, Store and
    uninstall registry on Windows; desktop entries, Flatpak and Snap on Linux) and connects one with a click: a probe
    of its program, command line (help parsed into commands and options), companion command lines, file types,
    protocols, COM classes or D-Bus names, manual and settings folders; a generated MCP server (plain Node, also usable
    from other MCP clients) whose tools put the command line first, the automation interface next and the windows last
    (UI Automation on Windows, AT-SPI on Linux); and a first run that checks each tool, optionally opening the app to
    map its window. Agents get the same through `app_control`. Done: unit, server, Loader-composition and client tests
    (100% client coverage), a real connect in the Web UI (Calculator: six checks, 54 controls), and live runs with
    Mousepad and GNOME Calculator on Kali, where a GTK app without a D-Bus name cannot be closed gracefully under
    Wayland and says so.
12. **Recorded tasks (done).** `desktop_playbook` saves a `desktop_sequence` as a named playbook with `{{name}}`
    parameters in its string fields, and lists, runs and deletes saved ones (`<home>/desktop-playbooks`, at most 30
    steps). A run refuses missing or unknown parameters and goes through the sequence runner, so `expect` checks,
    reservations and `desktop_open` refusals still apply. Done by Antigravity, reviewed: 11 playbook tests plus the
    provider and composition tests.
13. **Safer `desktop_open` (done) *(report)*.** It passed its target to `Start-Process` or `xdg-open` unchecked, so a
    `\\host\share` path or a handler such as `ms-msdt:` could be opened on injected text. It now refuses known exploit
    and script handlers, `mshta` and `.hta`, UNC paths and non-local `file://` URLs on every platform, and tells the
    model the person can open a trusted target themselves. Done by Antigravity, reviewed: 79 unit tests.
14. **Window bounds without the shadow (done) *(report)*.** Window rectangles came from `GetWindowRect`, which
    includes the invisible resize border, so listings, crops and clicks near an edge were off by about 7 px. Listings
    and window captures now use `DWMWA_EXTENDED_FRAME_BOUNDS` (falling back to `GetWindowRect` when minimized or when
    DWM fails), and placing a window adds the border back so its visible frame lands where asked, re-checked after a
    move onto a monitor with another scale. Done by Antigravity, reviewed: unit tests plus the live Windows capture test.

## Track C: smoothness and stability of web and desktop

15. **Startup.** Measure cold start to first paint and to interactive in the desktop app; lazy-load heavy client
    plugins (diff viewer, office previews, charts) so the composer is usable first.
16. **Long sessions.** Virtualize the transcript for very long conversations and cap retained render state, so scrolling
    stays smooth past thousands of messages.
17. **Resilience.** Host restarts and lost connections resume the open session without a reload; provider errors are
    shown once with the action to take (key, quota, model), never as a stack trace.
18. **Crash and hang reporting (Host crash and hang restart done) *(report)*.** A Host that stops while serving used to
    open the recovery dialog at once; the desktop app now records a crash report, starts a new Host and reloads the
    window, up to twice in ten minutes, and only then shows recovery. A Host that hangs without exiting is caught too:
    the desktop app pings it every 30 seconds and treats two missed answers in a row as a crash. Still open: a crash
    log viewer in Settings.
19. **Release gates.** Every installer passes the packaged smoke tests plus a live check of computer use, a plugin
    install and a model call before it is published.

## Track D: the coding engine *(report)*

20. **Undo outside git (done).** Undo returned nothing outside a git repository while the chat was still rewound.
    Each recorded turn there now keeps copies of the earlier content of the files the file tools changed, and undo puts
    them back; shell edits outside git are still not covered. Done: plugin and checkpoint tests.
21. **`glob` skips dependency and build folders (done).** `glob` passed `--no-ignore`, so it walked `node_modules` and
    build output. It now respects `.gitignore` and skips `node_modules`, `.git` and common build folders by default;
    `include_ignored: true` includes them. Windows backslashes in patterns are normalized. Done by Antigravity, reviewed.
22. **Local models: no tag leaks (done).** `llm-pi-ai` stripped `<think>` only when a text block ended, after the raw
    tags were already streamed. A leading `<think>` section now streams on the reasoning channel and inline
    `<tool_call>` blocks of local models stay out of the visible text, also when a tag is split across chunks;
    `readGemmaValue` accepts ordinary JSON strings. The 32,768-token Ollama default stays: Ollama reserves memory for
    the whole window when it loads a model, so a larger window stays a per-model `contextWindow` choice. Done by
    Antigravity, reviewed.
23. **Large reads spill (not needed).** `spill-policy` skips the `read` tool, but `read` caps itself at 2,000 lines and
    50 KB and pages with `offset` and `limit`; spilling it would only point the model at a file to read again.
24. **Workflows stay within the subagent limit (done).** The subagent tree refuses children past `maxActiveSubagents`
    (8) while workflows started up to 16 at once on machines with 11 or more cores, so later `agent()` calls failed
    with `ACTIVATION_LIMIT_REACHED`. The automatic workflow concurrency is now capped at that limit and the workflow
    queues the rest. Queueing inside the pool itself is not done: resident children hold their slots while idle, so a
    queue there could wait forever. Done: a workflow test with a limit of 2 starts four agents two at a time.
25. **Read-only mission roles cannot run shells (deferred).** `hackdev` read-only roles refuse `write` and `edit`
    only; `bash` and `pwsh` can still change files. The fact-checker and the worktree manager must run commands, so a
    real fix needs a read-only sandbox policy for those roles, and sandboxing is out of scope for now.
26. **Cross-session search on disk (deferred).** `session-query-sqlite` runs in memory with `openAt: never` in the base
    bundle by upstream choice, so past sessions are searched by title only. Turning content search on (a file in the
    Hack Dev Code home, opened on first search) needs a measurement of first-search indexing time on large histories.
27. **Confirmed report bugs, fixed.** MCP connector sign-in could never finish, because its OAuth callback required a
    Host session the provider's redirect cannot carry (now anonymous, admitted by the one-time state). A swarm verifier
    that skipped a worker closed that worker's open problems. Loaded tool groups were lost on session resume (now
    rebuilt from the conversation). A LiveShare viewer's retry ran unconfined and a viewer fork could undo the owner's
    files. A finished agent's team-board claims blocked others forever. On Linux, closing the desktop window left the app
    running with no tray to return to (now quits through the usual confirmation). A Host that crashed while serving
    ended in the recovery dialog (now restarted twice before asking).
28. **Report claims checked and left as they are.** Compaction's `MAX_TOKENS` handling and its larger-summary guard,
    `web_fetch` redirect validation (every hop is checked), and the `cordis-host-runner` realm (documented as not a
    security boundary) behave as designed. Skill files that link outside their folder, `hooks-claude-code` placeholder
    quoting, the hackdev quality gate passing an unverified UI with a stated limitation, and filling omitted required
    lists and flags in structured output are deliberate and documented. The release workflow's
    `DSH_DESKTOP_UPDATE_UNSIGNED=1` is a documented stopgap: without a code-signing certificate, updates are checked only
    against the release checksum; configuring a certificate and dropping the flag is the fix.

`web_fetch` reaching private, loopback and cloud-metadata addresses stays the default for local development and
authorized testing; `blockPrivateAddresses: true` on `dsh-web-fetch-http` now refuses them on every redirect hop,
including IPv6 forms that embed such an IPv4 address (a guard against internal URLs in model input, not network
confinement). Also confirmed but not planned here: the language-server and SSH packages are not mounted in any shipped
bundle.

## Full-suite status on Windows and Linux

The whole Vitest inventory (about 56,500 tests) now passes with no failures on Windows 11 and on Linux (Kali,
Node 24.21, GNOME on Wayland). The Linux runs found and fixed one product bug: persistent `pwsh` returned the
echoed wrapper instead of output, because a Linux terminal reports a stdin read while PSReadLine is still taking a long
line and while it is still drawing a large output (now: wait for the command to start and the screen to settle).
The rest were test assumptions that only hold on the upstream CI machines: a 022 umask, a timezone other than New
York, Chinese CLI messages and an old package scope, a skill script this repository does not ship, a bash that reads
`BASH_ENV` under SSH, and 5-second limits for suites that run dozens of git processes. A test VM that shares its
host's CPU runs with `DSH_COVERAGE_TEST_TIMEOUT_MS=30000`, and one whose DNS proxy drops repeated lookups of missing
names with `RES_OPTIONS=use-vc`.

A clean clone, install and build on Kali (by Antigravity, November 2026) passed every setup step and found what the
runs above did not: a workspace snapshot could miss a file rewritten in the same second at the same size, because its
private copy of Git's index looked newer than every entry (fixed: the copy keeps the index's times; a test reproduces
it on Linux), `pnpm run lint` started more type-aware workers than an 8 GiB machine holds (now one per 2 GiB), the
client type check needs the same heap setting as the host one (documented), `hackdev profile --help` printed a stack
trace for a missing profile (now a message listing the profiles that exist), and three tests depended on a fast
machine (fixed).

## Order of work

Track A items 1, 2 and 5 first, because they unlock every text-only model for screenshots and images; then Track B
item 8, which builds on them; then the stability items, which are independent and
can run alongside.
