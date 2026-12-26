---
description: "Run Cua Driver computer-use tools from its native npm SDK, with durable screenshots and explicit host desktop permissions."
kind: "package-reference"
---

# @hackdevcode/dsh-computer-use-cua-driver-native

## Summary

Use Cua Driver to inspect and operate desktop windows without installing its separate CLI or application. The native npm dependency runs inside the DSH host and exposes Cua Driver's own tools. Screenshots reach image-capable models through durable attachments. This published experimental package requires the launching host's desktop permissions and remains an explicit composition choice.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider in a composition that already supplies the tool registry and system prompt.

### Minimal configuration

```yaml
- name: '@hackdevcode/dsh-computer-use'
- name: '@hackdevcode/dsh-computer-use-cua-driver-native'
```

It loads the exact Cua Driver npm version declared in [package.json](package.json) and uses its same-process defaults.

| Field | Default | Effect |
|---|---|---|
| `toolset` | `essential` | `essential` leaves out recording and replay, the agent cursor overlay, driver configuration, session bookkeeping and ffmpeg installation; `all` exposes the whole upstream catalog. |
| `elevation` | `ask` | Windows: real input and window actions for apps running as administrator go through an administrator helper that Windows asks the person to approve once per session; `off` refuses them with an explanation. |
| `onDemand` | `true` | Keeps the desktop tools out of requests until the agent loads them or a person's message plainly asks for work on the screen (an app, a window, "on my screen"): `desktop` holds the whole-desktop tools and the clipboard (on macOS, which has no whole-desktop tools, also the driver's `list_apps`, `list_windows`, `get_window_state`, `launch_app`, `click`, `set_value` and `type_text`); `desktop-more` holds the rest of the driver catalog. | Native import, runtime initialization, malformed catalog, duplicate tool name, or occupied computer-use registration failures reject activation and roll back owned resources. The registered provider name is `cua-driver-native`.

Use an attachment store and a model route that explicitly declares image input to receive screenshots. The [MCP result adapter](../../mcp/mcp-client/README.md) owns image admission and diagnostic behavior; programmatic callers retain the canonical raw result when a model cannot receive its images. Calls use Cua Driver's upstream tool parameters and results.

### Whole-desktop tools

On Linux a Host without a display in its environment (started over SSH or by `systemd --user`) takes it from the person's running desktop session. The background daemon, which can start before the desktop does, adds the desktop tools once the session is there.

On Windows and Linux the provider adds tools that act on the whole desktop with real input, beside the window-targeted driver tools:

| Tool | Does |
|---|---|
| `desktop_list_displays` | Lists every monitor with its position on the virtual desktop. |
| `desktop_screenshot` | Captures one window, one display, a region or all of them, scaled to `max_dimension` (default 1280), and returns the image itself (through the MCP result adapter's durable attachments) with how image points map to desktop coordinates; with `ocr`, also the text recognized in it; with `controls` (for window captures), also the window's numbered `[n]` accessible controls. When the calling model route lacks native `image` input, both `ocr` and `controls` default to `true` for window captures (explicit `false` still wins), capped to 8000 extra characters total. On Windows a window behind others is captured without bringing it to the front. |
| `desktop_pointer`, `desktop_drag`, `desktop_scroll` | Move, click (optionally holding ctrl, shift or alt), drag and turn the wheel at virtual-desktop coordinates on any display. `desktop_pointer` also takes `image_x`/`image_y`, a point in the latest screenshot, and converts it, and `press: down|up` to hold a button over several steps. Linux drags move in steps so drop targets see the pointer travel. Before a drag, `desktop_drag` names the windows under its start and drop points and any other app's window the path crosses (Windows, and X11 through `xprop`); with `onto`, it refuses before pressing anything when that window is not under the drop point. |
| `desktop_keys`, `desktop_type` | Press key chords (`win+r`, `ctrl+shift+esc`, `alt+tab enter`) and type any text into the foreground window, optionally focusing a window first; the result names the window that received the input. Text over 500 characters is pasted through the clipboard, whose every format is saved and restored (on Linux through xclip, falling back to typing). `desktop_keys` takes `hold: down|up` to keep one chord pressed, such as shift for a series of clicks. Anything still held is released when the tools unload. |
| `desktop_window` | Lists top-level windows and dialogs; reads a window through UI Automation on Windows or AT-SPI on Linux (bounded to 300 elements, 8000 characters and 4 seconds), numbering each control `[n]` with its centre point and state (the taskbar, secondary taskbars and hidden tray icons are listed by name), and adding OCR text when the window exposes few controls; with `index` and `from` returns the text of one numbered control 6000 characters at a time, for a long document; focuses, minimizes, maximizes, restores, closes or moves and resizes one by handle, title or process name; waits for a window to appear or close, until a window shows a text, or with `stable` until it stops changing for `quiet_ms` (its text, or a fingerprint of a small capture when it has none); and `reserve`s a window for one task or `release`s it (see [Reserve a window](#reserve-a-window)). |
| `desktop_element` | Acts on one control by its `[n]` number or by its visible name, type or automation id: find, click, double or right click at the point the app reports, or invoke, toggle, expand, collapse, select, set_value and focus through UI Automation patterns on Windows or AT-SPI actions and interfaces on Linux (falling back to a real click, or click, select all and type). Name queries use scored matching (exact > punctuation-close > prefix > whole-word > substring > fuzzy edit distance, ignoring accelerator `&`, with a role match bonus), reporting the match score and runner-up when not exact and refusing to act when top matches tie. With `expect`, when every attempt through the first route misses on a repeatable click or `invoke`, the tool re-reads the window, re-resolves the control, and tries the other route once (real click <-> accessible `invoke`), reporting which route worked or if the control disappeared. A name no control has is looked for in the OCR text for click actions, where a word that is the whole name, such as `Edit` in a menu bar read as one line, is clicked at its own box. |
| `desktop_fill` | Fills in a form in one call: `fields` pairs labels with values, and each control is operated its own way (text set, list entry chosen, check box toggled only when needed, date picker typed part by part, number typed when the control refuses it). The form is read back, each field is reported with what it shows, and `submit` presses that button only when none shows something else. |
| `desktop_ocr` | Reads the text on screen in one window, one display, a region or every display with the OCR engine built into Windows 10 and 11 (or tesseract on Linux), each line with its centre point; a line of two to eight words, such as a menu bar, also lists each word's centre. |
| `desktop_open` | Starts an installed app by name (`app`: the Start-menu entry, else a command) and reports the window it opened; with `app` and `target` together, opens the file in that app; or opens a file, folder, URL or settings URI (`ms-settings:display`) with its default handler. Refuses exploit-vector and script-executing protocol handlers (`ms-msdt:`, `search-ms:`, `search:`, `ms-officecmd:`, `ms-appinstaller:`, `mshta`, `vbscript:`, `javascript:`, etc.), UNC network paths, and non-local `file://` URLs so untrusted text cannot trigger remote NTLM auth or script execution. |
| `desktop_sequence` | Runs up to 30 of these actions (launch, open, keys, type, wait, read, screenshot, ocr, element, window actions, move, click, drag, scroll, sleep, reserve, release) in order in one call, stopping at the first failure. |
| `desktop_playbook` | Saves, lists, runs and deletes named, parameterized `desktop_sequence` playbooks as JSON files under `<home>/desktop-playbooks/<name>.json`. Steps use `{{name}}` placeholders in string fields (`target`, `text`, `keys`, window `title`, element `name`, `value`, `app`, `expect` fields) with a short description and parameter names. `run` substitutes values (refusing missing or unknown parameters) and executes through `desktop_sequence`, keeping every `expect` check, reservation, refusal and safe `desktop_open` check active. |
| `desktop_setup` | Lists every desktop feature as ready or missing in this session, with what provides it, the steps that are not packages (starting `ydotoold`, turning on assistive technologies, a GNOME extension) and one command that installs every missing package with the apt, dnf, pacman or zypper names. |

Numbered controls and OCR give exact points, so a model that cannot see images (DeepSeek, most local models) never has to guess coordinates.

A window named by `title` instead of its handle is chosen among the matches in this order: an exact title; the app's own windows (process name, or a title ending in ` - <title>`), so `Notepad` never picks a browser tab titled "Open Notepad and ..."; then the window in front, usually the one just launched. Only a tie that none of these breaks asks for a handle. A window read shows an editor's text as its value (`Document "Text editor" = "..."`, a long one as its first and last 1000 characters), taken from UI Automation's text pattern when the control has no plain value, as in Windows 11 Notepad, so typing can be checked without relying on the title, which lags behind the keys. In the text of a box or document `↵` stands for a line break and `↵x5` for five in a row; names show none, and wherever texts are compared (`expect` and `wait` with `text`, names, `desktop_fill`) it counts as a blank, while `expect` with `changed` notices one more or less.

A click or `invoke` on a control whose name ends in three dots, which announce a dialog, waits up to 3 seconds for the dialog and returns its controls, also without `then_read`; a sequence ends the same way, with a shorter wait after other clicks and shortcuts. In a file dialog, `desktop_fill` and `set_value` take "File name", "Name", "Path" and "Location" for the box of the path when no field has that name. A question that follows, such as whether to replace a file, is shown and never answered.

A close, and any click or key press after which the window it went to is gone, is reported with the windows that are left (a sequence says it once, at its end), and a read without a target says so when no window is open. After an action in a dialog, a changed title of a window behind it comes with the first place where that window's text differs, or with its changed controls. The first read that has to recognize the text on screen comes with a picture for a model that accepts images; from then on the task follows that app by pictures until a read finds real controls.

On Windows, `desktop_type` pastes text of eight characters or more through the clipboard (the earlier clipboard content is restored), because injected keystrokes drop and reorder characters in WinUI editors such as Windows 11 Notepad when the machine is busy: under load 3 of 5 sentences arrived intact when typed and 5 of 5 when pasted. Shorter text, and any call with `paste: false` for an app that refuses paste, is typed one character at a time, a few milliseconds apart and longer after a space or line break. On other platforms text over 500 characters is pasted.

#### Several tasks at once

The mouse and keyboard are one resource for every task. Each input action holds them from bringing its window forward, through the reservation check, to its last key or click, so another task's focus change or input cannot land in between; waiting for an `expect` outcome and reading windows happen outside that turn. Bringing a window forward waits (up to 2 seconds) until the window manager really has it in front, and sends nothing when it does not come.

#### Reserve a window

`desktop_window` with `reserve` keeps one window for the calling task (the agent's session) for `seconds` (default 120, 10 to 600). Each admitted action extends the lease to at least 120 seconds from that action without shortening a longer remaining lease. Until it is released or the lease runs out, every input tool checks where its input would land before sending anything: the window under the point (Windows, X11) or the window in front. Input from another task into a reserved window is refused, and while a task holds reservations its own input into any other app's window is refused too, which catches a click about to land in a notification or a window that came to the front. Windows of the same process, such as its dialogs, count as the reserved window.

#### Verify and retry

`desktop_pointer`, `desktop_drag`, `desktop_scroll`, `desktop_keys`, `desktop_type`, `desktop_element` and every input step of `desktop_sequence` take an optional `expect` naming the outcome the action should bring about. The call then waits for it from fresh state and fails when it does not show, so a sequence stops before it acts on the wrong window:

| Field | Meaning |
|---|---|
| `text` | The window shows this text (with `gone`, no longer shows it), compared case-insensitively with runs of white space as one space. |
| `window_title` | A window whose title contains this opens (with `gone`, closes). |
| `changed` | `true`: the window changed from what it showed before the action: its text differs or a small window capture fingerprint differs (so drawing and media changes count even when toolbar text stays the same). |
| `in` | The window whose text or pixel state is checked; by default the window in front, chosen again at every check so a dialog the action opened counts. |
| `timeout_ms` | How long the outcome may take, 500 to 60000 ms (default 5000). |
| `retries` | Repeat the action up to 3 times when the outcome does not show. Refused for typing, launching, opening and toggling, which a repeat would undo or duplicate. |

```json
{"action": "element", "element_action": "click", "name": "Save", "expect": {"window_title": "Save As"}}
{"keys": "ctrl+s", "expect": {"text": "Saved", "retries": 1}}
```

Every expectation is validated before any input is sent, including all the steps of a sequence. A verified result ends with `Verified: …` (and the attempt or switched route that worked); a missed one says the action was sent, lists each attempt (and both routes when a repeatable `desktop_element` click or `invoke` switched between real click and accessible `invoke`) and shows what the window in front reads now. Only a missed outcome is repeated: an action that fails is not, and non-repeatable or single-route element actions (`toggle`, `set_value`, `expand`, `collapse`, `select`, `focus`) never switch routes.

When an input action fails or is cancelled after it has sent input, the modifier keys (ctrl, shift, alt, win) and the mouse buttons the action uses are released, except those held on purpose with `hold: down` or `press: down`; the error says what was released, or what could not be. A cancellation still ends the call as cancelled.

Windows of apps running as administrator are marked `[administrator]`. Windows drops input that a normal process sends to them, so that input goes through an administrator helper: it starts on first need through Windows' "Run as administrator" prompt, accepts only a fixed table of input and window commands (never scripts) over a named pipe that only this user may open, checks the connecting process id and a one-time secret, and exits when the connection closes or when nobody connects within a minute. The desktop session sends nothing until it has confirmed the pipe is served by exactly the process the UAC prompt started. Its script is written to a temporary file and run by a bootstrap that verifies the file's SHA-256 before running the bytes it checked; for the elevated start the bootstrap first limits module loading to the system folder and compiles in a folder only administrators and SYSTEM can write to. UAC prompts and the lock screen stay out of reach by design: they run on the secure desktop. After a prompt is declined or goes unanswered for two minutes, no new prompt is shown for 10 minutes and input to administrator windows is refused at once with a message pointing to reading the window instead, so an agent does not wait on prompts nobody answers. Input from one Session waits while another Session sent input in the last 4 seconds and is refused after 20 seconds, so two tasks never mix keystrokes. `desktop_window close` refuses a Notepad, browser or Windows Terminal window with more than one tab, because those apps open new files and pages as tabs in the person's own window. Edit boxes of standard Win32 dialogs (Save As, Open, Run) are filled by typing, because those dialogs ignore a value set through UI Automation and Save As would otherwise save under the old name.

Real input reaches what background delivery cannot: the Start menu, taskbar, tray, shell shortcuts, and apps that ignore posted messages such as modern Notepad, Calculator and Settings. It moves the person's pointer and focus. On Windows one hidden Windows PowerShell session compiles the native helper once and serves every call (a warm call takes tens of milliseconds); it restarts after a step exceeds 30 seconds. On Linux an X11 session uses `x11-xserver-utils xdotool imagemagick wmctrl xdg-utils`. A Wayland session (detected from `XDG_SESSION_TYPE`, or forced with `HACKDEV_DESKTOP_BACKEND=wayland` or `=x11`) sends input through `ydotool` (its `ydotoold` service writes to /dev/uinput, which every compositor accepts), captures the screen with `grim`, `gnome-screenshot` or `spectacle`, pastes through `wl-clipboard`, lists displays with `wlr-randr` (or XWayland), and lists and manages windows through Sway (`swaymsg`) or Hyprland (`hyprctl`); on other compositors the windows of X11 apps are listed through XWayland. There, apps the agent starts with `desktop_open` open as X11 apps (`GDK_BACKEND=x11`, `QT_QPA_PLATFORM=xcb` and the like), so they can be listed, read and operated; and while `ydotoold` is not running, input goes through `xdotool` to X11 apps, so the agent can work in the apps it started without any root setup. `desktop_open` on Linux also takes a command with arguments, split on spaces and never run through a shell. A missing helper is reported with the command that installs it. While the agent operates the Windows desktop, the session keeps the display awake and resets the idle timer every 50 seconds until 10 minutes after the last input (`keepAwakeMs`), so an idle lock does not interrupt the work; input refused because the lock screen or a UAC prompt is showing is reported as such.

### Host requirements

The native dependency supplies platform binaries through npm optional dependencies. Keep optional dependencies enabled. Grant desktop permissions to the application that launches DSH; this provider neither installs a permission-owning app nor changes OS grants. The native runtime shares the host process, so native crashes can terminate that process. Use the [installed MCP provider](../../experimental/computer-use-cua-driver-mcp/README.md) when the separate Cua Driver application should own permissions and execution.

### Verify the installed SDK

From the repository root, run this opt-in check against the installed native dependency. It discovers tools, reads permission status with `prompt: false`, and verifies teardown; it captures no screenshots, sends no input, and requests no OS permissions. Clearing `NODE_USE_ENV_PROXY` prevents Node from installing the launching shell's proxy before test setup.

```sh
env -u NODE_USE_ENV_PROXY DSH_COMPUTER_USE_NATIVE_E2E=1 node node_modules/vitest/vitest.mjs run --config vitest.e2e.config.ts packages/computer-use/computer-use-cua-driver-native/tests/native.e2e.ts
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The provider reserves the shared computer-use registration before loading native code. A child plugin owns discovery, model tools, guidance, and the native runtime. The parent retains the registration until child teardown has removed tools, interrupted native calls and image-capability admission, awaited settlement, and completed native shutdown. Cancellation does not undo input already delivered to an application.

| File | Role |
|---|---|
| [src/index.ts](src/index.ts) | Native runtime ownership, catalog validation, tool registration, and provider guidance |
| [src/displays.ts](src/displays.ts) | Whole-desktop tools and their Windows and Linux backends |
| [src/open-target.ts](src/open-target.ts) | Target validation for `desktop_open` (refuses exploit/script schemes, `mshta`/`.hta`, UNC paths, and non-local `file://` URLs) |
| [src/blocked-apps.ts](src/blocked-apps.ts) | Refuses every operation on apps the person never lets agents use |
| [src/playbook.ts](src/playbook.ts) | Named, parameterized desktop playbook validation, `{{name}}` placeholder substitution, and JSON storage under `<home>/desktop-playbooks` |
| [src/window-bounds.ts](src/window-bounds.ts) | Pure Windows DWM visible-frame, invisible-border inset, `SetWindowPos` placement, and `PrintWindow` crop rect helpers |
| [src/match.ts](src/match.ts) | Pure scored control-name matcher (exact, punctuation-close, prefix, whole-word, substring, fuzzy edit distance, accelerator stripping, and role bonus) |
| [src/heal.ts](src/heal.ts) | Self-healing route plan (real click <-> accessible `invoke`) and fresh-read re-resolution for `desktop_element` with `expect` |
| [src/keys.ts](src/keys.ts) | Key names to Windows virtual keys and X11 keysyms |
| [src/verify.ts](src/verify.ts) | The `expect` argument (validation, the change wait, its description in results) and the wait for a window to stop changing |
| [src/atspi.ts](src/atspi.ts) | The AT-SPI script that reads, finds and operates Linux window controls in the Windows line format |
| [src/session-env.ts](src/session-env.ts) | Finds the desktop session for a Linux Host started over SSH or as a service |
| [src/setup.ts](src/setup.ts) | The setup probes for Linux and Windows and the report with its install command |
| [src/powershell.ts](src/powershell.ts) | The reused PowerShell session with a line protocol and timeout restart |
| [src/elevated.ts](src/elevated.ts) | Input operations and the administrator helper: its command table, launch and pipe client |
| [src/snapshot.ts](src/snapshot.ts) | Bounded window snapshots and snapshot identity in result text |
| [src/error.ts](src/error.ts) | `CuaDriverError` and its closed code list |
| [src/events.ts](src/events.ts) | Hook-free `cua/action` start/finish observer events with tool, duration, outcome and target bounds |

Tool definitions reuse the existing MCP result adapter. Cua Driver's JSON catalog determines the schemas; its raw result supplies canonical text, structured output, and image bytes. The computer-use service carries only the provider name and exclusive registration.

Every `desktop_*` tool and every discovered Cua Driver tool broadcasts `cua/action` on the Cordis context. Observers receive a `start` event before dispatch and a `finish` event with duration, outcome and target bounds from the arguments (coordinates, drag rectangle or window identity). The overlay and RSI/learning layers subscribe without this package depending on them, and a failing observer is logged without changing the tool result. The event never carries screenshot bytes or input text.

Before dispatch, the same tools run the `cua/before-action` waterfall gate. A listener throws to refuse the action (for example when the person takes over live control, pauses collaboration, or presses the emergency stop) or calls `next()` to allow it; the driver has no dependency on the overlay or Live talk packages.

A rejected native call throws `CuaDriverError` with `CUA_DRIVER_FAILED`, keeping the SDK's message and its error as `cause`; once the call or the provider is canceled, the cancellation propagates instead. A raw result that is not JSON throws `CUA_DRIVER_INVALID_RESULT`. Upstream tool refusals reported in a result stay with the MCP result adapter.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Computer-use service](../computer-use/README.md) — exclusive named registration.
- [MCP client](../../mcp/mcp-client/README.md) — shared result and image projection.
- [Cua Driver SDK](https://cua.ai/docs/reference/cua-driver/sdk-reference) — upstream runtime API and host facilities.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

#### What the model sees

The provider contributes the following computer-use guidance. With `onDemand` (the default) an agent gets it together with the tools, once it loaded the `desktop` or `desktop-more` group; otherwise it is there while the native tools are mounted.

##### Native Cua Driver guidance

```markdown
The cua_driver_native__* tools operate one window in the background; load the desktop-more group for those not in desktop. Discover the exact app and window, then get a fresh window snapshot before acting. Use element_token from that snapshot, or coordinates from its screenshot. A new snapshot of that window invalidates its earlier element tokens: never take a snapshot and act with older tokens in the same step, and after "element_token is stale" use only tokens from the newest snapshot. Pass element_index only together with that snapshot's snapshot_id. Select either target or the legacy pid/window_id fields; do not combine them.

Work with several applications by keeping each window's pid and window_id; actions on one window do not need it in front. Keep snapshots small: pass query to find specific controls, and include_screenshot=false when you only need fresh element tokens. Modern Notepad and other WinUI apps ignore posted shortcuts and typing; use desktop_keys and desktop_type (real keyboard input to the foreground window) for them. launch_app can return a window that was already open (Notepad, Calculator and browsers reuse one window): before typing, check the window title and contents, and never type into the person's own document; open a new tab or window for new work.

Prefer background delivery. A refusal does not authorize a foreground retry. Verify the requested outcome from fresh state after an action; a delivered click alone does not prove the outcome. After cancellation, inspect current state before retrying because completed input is not rolled back. Other sessions and applications may change the same desktop.

On macOS, cursor-overlay operations may return facility_unavailable even when screenshots and input work.
```

#### Token effect

This fixed guidance adds system-prompt tokens while an agent has one of the groups loaded, or with `onDemand: false` while the provider is mounted. Upstream guidance resources are not automatically loaded.

#### KV Cache effect

The unchanged guidance preserves its repeated prompt prefix. Mounting, removing, or editing it changes that prefix and can reduce cache reuse.

### Whole-desktop guidance and tools

#### What the model sees

On Windows and Linux a second guidance section, shown while the `desktop` group is loaded or with `onDemand: false`, explains when to use real input instead of background delivery, how display coordinates work, that results name the window receiving input, that apps running as administrator, UAC prompts and the lock screen refuse input from a normal process, how to act on numbered controls and OCR text instead of guessing coordinates, how to start apps by name and wait for text, how to pass `expect` so a call checks its own outcome, how to open and fill a file dialog in one sequence, and how to save and run repeated `desktop_sequence` workflows as parameterized `desktop_playbook` records. The `desktop_*` tools return text; `desktop_screenshot` returns the image with its coordinate mapping, plus up to 8000 characters of numbered `[n]` accessible controls and OCR lines when `controls`/`ocr` are enabled (which both default to `true` on window captures for text-only model routes, even when a vision describer is mounted). When `desktop_element` matches by name without an exact match, its result includes the chosen control's label, `[n]` index, score and runner-up; tied top matches refuse and ask for `[n]`.

#### Token effect

The section and fifteen tool definitions add request tokens while the `desktop` group is loaded; with `onDemand` they cost nothing until then. A window read now carries an index, a centre point and states per control, which makes it somewhat longer than before but replaces screenshots for most checks. On text-only routes, `desktop_screenshot` on a window automatically appends numbered controls and OCR lines (capped at 8000 characters total, with a truncation notice when cut) so the model receives structured targets in one round trip. The driver's full essential catalog is about 21K tokens per request, so only its clipboard tools join `desktop` on Windows and Linux and the rest wait in `desktop-more`; its window tools alone cost about 7K tokens and were called 11 times in 769 conversations. `desktop_sequence` replaces several model round trips with one call, and `desktop_playbook` (which shares the step schema with `desktop_sequence`) lets later runs reference a saved workflow by name and parameter values instead of re-sending every step. The `expect` argument adds about 900 characters to each of seven tool definitions (about 1.5K tokens while the group is loaded) and one guidance line; a verified action saves the separate read or screenshot that checking it would otherwise take. Window lists grow with the number of open windows.

#### KV Cache effect

Loading the group changes the tool-definition prefix once; afterwards it stays stable.

### Discovered Cua Driver tools and results

#### What the model sees

Tools use the `cua_driver_native__` prefix followed by the upstream name and retain the upstream descriptions and input schemas. A call that addresses an element only by `element_token` or `snapshot_id` gets the `pid` and `window_id` of the `get_window_state` call that produced it, which the driver otherwise requires. Upstream tool refusals become tool errors. Supported screenshots appear as durable image references beside result text; the canonical raw result remains available to programmatic callers.

#### Token effect

The discovered catalog adds tool definitions to each request. Accessibility trees, result text, and admitted screenshots add per-call context. Raw base64 remains in execution-local canonical values and is not copied into model history.

#### KV Cache effect

An unchanged catalog preserves its tool-definition prefix. Tool results append to Session history. Replacing the provider or its catalog changes the model-visible tools and can reduce prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The package preserves the upstream driver's platform and application limits.

- **Host permissions and graphics session** — npm installation does not grant desktop access or create a graphical session.
- **Native cursor overlay** — a headless macOS Node host can receive `facility_unavailable` for overlay operations while screenshots and background input remain usable.
- **Shared desktop** — the provider does not reserve windows or complete workflows for a Session. Other callers and applications can change the same desktop between calls.
- **Cancellation** — an aborted call can have delivered input already; inspect fresh state before retrying. The provider waits for SDK shutdown during unload but does not promise native action rollback.
- **What `expect` proves** — `text` and `window_title` check the window text or window list; text that was already shown before the action passes at once, so pick text that only the outcome brings, or use `changed`. `changed` compares both the window text and a small capture fingerprint when a capture is available, so a canvas drawing change is detected even if the window also has toolbar text; if a capture fails and there is readable text, the text comparison still works. A retry repeats the action even when the first attempt took effect after the check gave up; similarly, a self-healing route switch on `desktop_element` click or `invoke` re-reads the window first and only switches if the control is still present, but still acts a second time if the first attempt was merely slow.
- **Releasing keys after a failure** — the release is sent for every modifier rather than only those still down: the provider does not ask the system which keys an interrupted chord left pressed (Windows could answer through `GetAsyncKeyState`; the Linux input tools cannot). Apps normally ignore the release of a key that is up. A key the person is physically holding at that moment is released too.
- **Failed shutdown** — if native shutdown fails, the registration remains occupied. Restart the host before mounting another computer-use provider.
- **Pinned upstream tools** — the driver's own tool schemas follow the pinned upstream SDK; the whole-desktop tools this package adds (`desktop_*`) are covered by its tests.
- **Secure desktop** — no process can operate UAC prompts or the lock screen; the tools tell the agent to ask the person. Apps running as administrator are reachable through the approved administrator helper.
- **Wayland windows** — Sway and Hyprland expose all windows. GNOME does through the [Window Calls](https://extensions.gnome.org/extension/4724/window-calls/) extension and KDE through `kdotool`; without them only X11 apps (through XWayland) are listed. The desktop portals do not help here: they share a screen or window the person picks and pass input, but list no windows. Input, screenshots, OCR and clipboard work on every compositor. The GNOME and KDE paths follow those tools' documented output and are tested against it, not yet on a running GNOME or KDE desktop.
- **Linux window text and controls** — need the AT-SPI accessibility bus (`python3-gi gir1.2-atspi-2.0 at-spi2-core`) and apps that expose accessibility; the error names the packages. Each call starts its own Python process, so a control's number is its place in one fixed walk of the window rather than a remembered element: numbers from a read stay valid while the window keeps the same controls, and a window whose controls changed must be read again. The script is tested against a stand-in for the bus, not yet on a running Linux desktop.
- **macOS** — the whole-desktop tools are not registered; the driver's own tools cover macOS.
- **GNOME's input permission** — GNOME 46 and later start XWayland with `-enable-ei-portal`, which passes `xdotool`'s input through the remote desktop portal. When its permission has lapsed, the next input makes GNOME show a "Remote Desktop" prompt, and it holds every key and click until the person answers, then delivers them (some characters lost) to whatever window has focus by then. Verified on Kali with GNOME 50, where a test's held keystrokes later opened tabs in another Chrome window. The tools therefore look for a showing portal dialog through AT-SPI before input and send nothing while one is up (a check that found nothing is reused for 3 seconds, so a burst of actions on Kali takes about 70 ms per key instead of 240 ms; a check after input is always fresh), and after 20 seconds without input they first send a one-pixel pointer nudge: if that makes GNOME ask, only the nudge is held. A missed `expect` outcome names the prompt, and `desktop_setup` says when this applies. Denying the prompt discards what it holds. The prompt's Allow Remote Interaction switch starts off; sharing with it off starts a session (a screen-sharing indicator in the top bar) that drops every key and click. While the agent sends input, the session is kept from going idle (no dimming, blanking or idle lock) through `gnome-session-inhibit`, or `systemd-inhibit` outside GNOME, until 10 minutes after the last input (`keepAwakeMs`); GNOME lists it as "Hack Dev Code is operating the desktop". The permission lapsed on Kali after Hack Dev Code stopped and was asked again on the next input; the tools never answer the prompt themselves, since it is the person's decision to let a program control the desktop. Typing does not depend on the permission: while the prompt holds input, or when typed keys never reach the focused text field, the text goes in at that field's caret through AT-SPI (`insert_text`), and keys GNOME still holds are never followed by the same text that way. Verified on Kali with GNOME 51.
- **GNOME keeps native windows above the app** — GNOME can give an X11 window the keyboard without raising it above a native Wayland window (such as the person's own app), and no X11 request raises it. X cannot see native windows, so before a press on GNOME's XWayland route the pointer moves, X is asked what is under it, and nothing is pressed where X reports its root window; keys need an X11 window these tools list to have the keyboard. A covered `desktop_element` click is pressed through the control's accessible action instead. Verified on Kali, where an earlier test's drag would otherwise have landed in the person's terminal.
- **Reading Linux windows** — `atspi.ts` asks for all elements of one level at once over the accessibility bus instead of one property at a time: on Kali with GNOME 51 a Files window reads in about 0.25 s (0.85 s before) and a long Wikipedia page in Chrome in 1.2 s (6 to 7 s before). It loads what is on screen first and stops at 4000 elements, so a long page never crowds out what the person sees. A read waits until 250 ms after the last input, so it does not return the state before a key press.
- **Menus of GTK 4 apps** — GTK 4 lists the items of an open menu without names and 13 to 19 pixels off. `menu-names.ts` reads the names and exact positions off the screen (with `tesseract`) and pairs them with the items by their spacing.
- **Controls out of view** — a click on a control that is scrolled away turns the wheel over its list until it shows; for something further down a web page the browser is asked to scroll there. File managers list only the rows on screen, so a file further down is found by scrolling or searching first.
- **Long lists** — lists that expose every row (Win32 and Windows Forms list views, GTK 3 tables, where each cell counts) are read as their first 200 children on Windows or 300 on Linux and, wherever the list is scrolled, those in view; a read that left some out says so, and its numbers then do not count rows. On Linux the entries from further down get their numbers after all other controls, and those change when the list is scrolled. On Windows a search by name also finds rows out of view, as far down as half of its time allows. While `desktop_scroll` looks for a text in such a window it reads the screen too, so an entry the controls leave out is still found, without a number.
- **Windows over the edge of the screen** — on Linux the window in front is cut out of a picture of the desktop, so only the part on the screen is captured and recognized; the result gives the position and scale of that part, so image points stay right. A window that is wholly outside is refused.
- **GTK 3 apps are clicked** — a GTK 3 app that opens a dialog while it answers an accessibility request (Mousepad's "Save As...") stops answering and hangs, so its controls are pressed with the mouse; an item of a closed menu there needs its menu opened first.
- **Apps by name** — on Linux `desktop_open` also takes the name shown in the app menu (`Calculator`), read from the `.desktop` entries (`desktop-apps.ts`).
- **Wayland and the native driver** — the driver's own tools see X11 windows only, so in a Wayland session they are in the second tool group and the prompt points to the `desktop_*` tools.
- **GTK 4 positions** — GTK 4 apps (GNOME Calculator, Text Editor) report control positions inside their window only and (0, 0) on screen. Their controls get no point in a read, and a click on one is pressed through its accessible action.
- **Long values** — a read shows a text control's first and last 1000 characters (2000 for other values' 200) on both Windows and Linux, so text appended at the end of a long document can be verified. `desktop_window read` with `index` and `from` gives any part of it, 6000 characters at a time with line ends, and says how much remains. Keys are replaced by `[key hidden]`, judged together with the text around the part so that one across its border does not show in halves; password fields are refused, and so is a number that belongs to another control than in the last read. `wait` and `expect` with a text still see only the start and the end.
- **Typing newlines on Linux** — `xdotool` types a newline as the Linefeed key, which single-line fields ignore, so each newline is pressed as Return.
- **Dialogs GNOME keeps from focus** — GNOME may refuse focus to a modal dialog an app opens while another window has it, and a real click on such a dialog's button can be lost; `desktop_element invoke` presses it through AT-SPI instead and needs no focus. The guidance tells the model to prefer `invoke` on Linux.
- **Launching an app** — `desktop_open` waits about a second after the first new window, reports the largest new window as the app's, and names any others, since apps such as Mousepad show a restore-session prompt before their main window after a crash.
- **Refused `desktop_open` targets** — on every platform, `desktop_open` (and the `open` step of `desktop_sequence`) refuses protocol handlers known to run scripts or act as OS exploit vectors (`ms-msdt:`, `search-ms:`, `search:`, `ms-officecmd:`, `ms-appinstaller:`, `mshta` and `.hta` files, `vbscript:`, `javascript:`, `jscript:`, `data:`, `mhtml:`, `ms-its:`, `powershell:`, `cmd:`, and related script schemes), UNC/network paths (`\\host\share`, `//host/share`, `\\?\UNC\...`), and `file://` URLs whose host is not empty or `localhost` (which can send Windows NTLM credentials to the remote host). Ordinary schemes (`http:`, `https:`, `mailto:`, `ms-settings:`, `vscode:`, etc.), local `file://` URLs, and local paths remain allowed; if the person trusts a refused target, they can open it themselves.
- **Chromium browsers and apps the agent starts** — `desktop_open` hides the Wayland display from apps on desktops that keep native windows private, so Chromium-based browsers and Electron apps open under XWayland too, sets `ACCESSIBILITY_ENABLED=1` and `QT_ACCESSIBILITY=1` so Chromium and Qt expose their controls, sets `GTK_IM_MODULE=gtk-im-context-simple` because GTK apps without the Wayland display pick IBus, which on GNOME drops plain keys sent through XWayland (GNOME Calculator received only the `*` of `123*45`, and `ctrl+Home` never reached Mousepad), and adds `--force-renderer-accessibility` to Chromium-based browsers so web pages can be read. A browser that is already running opens a new window inside that (possibly native Wayland) instance instead; start a separate one with `--user-data-dir`. Reads skip the web pages of background tabs and drop the object replacement characters web content fills container values with. A text field that takes no direct value is focused through accessibility before typing, and an app's own popups (a browser's sign-in bubble) count as its windows for the keyboard check.
- **Live verification** — on Kali Linux (GNOME 50 and 51 on Wayland, XWayland 24.1) [tests/linux-workflow.e2e.ts](tests/linux-workflow.e2e.ts) and [tests/linux-chrome.e2e.ts](tests/linux-chrome.e2e.ts) (a throwaway Chrome: its profile picker read and a profile chosen, three local pages in tabs, a form filled and sent, a counter pressed three times, notes typed, state kept across tab switches, the second profile opened from the profile menu) pass end to end; the first runs with two tasks at once: Mousepad and GNOME Calculator started together, tiled and reserved, a long paste and a calculation in parallel, a refused cross-task key press, the result copied between the apps, Save As through the dialog checked on disk, an edit and save in one sequence, text recognition and screenshots, and both apps closed. The live test in [tests/linux-live.e2e.ts](tests/linux-live.e2e.ts) also passes: launch as an X11 app, move, reserve, AT-SPI read and find, typing with a verified outcome, the settle wait, the drag checks, a refused click outside the reserved window, and closing through `invoke`.
- **Screenshots on GNOME** — `grim` only captures wlroots compositors and `gnome-screenshot` is often not installed, so whole-screen captures fall back to the desktop portal (`org.freedesktop.portal.Screenshot`, non-interactive, through Python and GObject): GNOME asks the person once to allow screenshots and remembers it, and a capture then takes about 0.75 s. Verified on Kali with GNOME 51, where every desktop screenshot had failed with "no screenshot tool worked". X11 windows (the apps the agent starts) are still captured through `import -window`.
- **GNOME Shell extension** — on GNOME 45 and later, `gnome-extension.ts` installs a small extension for the person (`desktop-control@hackdevcode.github.io`, under `~/.local/share/gnome-shell/extensions`, no password); GNOME loads it at the next login. `gnome-shell.ts` talks to it over the session bus, and it becomes the first choice for everything: listing, focusing, moving and closing every window, native Wayland ones included, exact pointer and keyboard input, any Unicode text, and screenshots of the screen or of one window behind others, all without permission prompts. Each call carries a token from `$XDG_RUNTIME_DIR/hackdev-desktop-token`, readable by the person only, so any program running as the person that reads it could control the desktop too. It is off while the screen is locked. Remove it in the Extensions app. The routes below serve other desktops, and GNOME until that login.
- **GTK 4 positions** — GTK 4 counts some margins twice when it reports where a control is; `atspi.ts` takes the surplus out, checked against real clicks in GNOME Calculator.
- **No permission prompts on Wayland** — GNOME asks to "Allow Remote Interaction" before simulated input from XWayland reaches apps, and offers programs no way to answer it. `linux-permissions.ts` (run by `pnpm install`, `pnpm run start:web` and at start unless `linuxPermissionSetup` is false or the Host is unattended) uses the extension above on GNOME; elsewhere it asks once for the password through `pkexec`, installs ydotool when missing, and runs `ydotoold` as `hackdev-ydotoold.service` with its socket (`/run/hackdev-ydotool/socket`, mode 0600) owned by the person; input then goes through the kernel's virtual devices, which GNOME does not ask about. It also sets the screenshot answer in the person's portal permission store. A cancelled dialog (`pkexec` exit 126) is remembered for seven days; no password agent (exit 127, such as over SSH) is retried next start. Any program running as the person can use the socket too.
- **Ended driver sessions** — the native driver ends a labelled session when it cleans it up, then refuses every call that names the label (`session_ended`) until `start_session` reuses it. The provider starts the label again and repeats the call once, so a long task does not fail on its own session label; verified on Kali.
- **Windows window bounds** — window listing, crops, OCR, and background `PrintWindow` captures use `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` in physical pixels so Windows 10/11's ~7 px invisible resize border is excluded (falling back to `GetWindowRect` for minimized windows or when DWM does not report a frame). `desktop_window move` adds the invisible border back before calling `SetWindowPos` (adjusting once when moving across monitors with different DPI scaling) so the visible frame lands where asked. Pointer hit tests (`TopAt`) and reservation checks keep using `WindowFromPoint` so they match where Windows delivers real clicks.
- **Windows focus blockers** — window activation is a bounded sequence of standard attempts: attaching to the foreground thread with `BringWindowToTop`/`SetForegroundWindow`, an Alt tap, one Escape only when the foreground process is a known Windows shell flyout host (`ShellHost`, `ShellExperienceHost`, `StartMenuExperienceHost`, `SearchHost`, `SearchApp` or `SearchUI`), `SwitchToThisWindow`, and finally a temporary topmost raise of the target. A target that was not already topmost is restored with `HWND_NOTOPMOST` afterwards (with bounded retries and an explicit error if the state cannot be restored); an already topmost target stays topmost. Activation never minimizes, closes or kills other windows, and refuses to act when the lock screen or a UAC prompt owns the secure desktop. If every attempt fails, the error names the foreground window that is blocking activation. Verified by [tests/desktop-focus-live.e2e.ts](tests/desktop-focus-live.e2e.ts): focusing a normal fixture through an always-on-top foreground fixture, keeping an already topmost target topmost, and dismissing an open Start menu (a `SearchHost` flyout) before focusing; the existing live desktop e2e also passes on this host.
- **X11 window positions** — under reparenting window managers such as Mutter and xfwm4, `wmctrl` and `xdotool` add the frame's offset a second time; the backend takes positions from `xwininfo` and `_NET_FRAME_EXTENTS` (both in `x11-utils`) instead, so window rectangles include the title bar and captures map to the content area. Without `xwininfo`, `wmctrl`'s numbers are used.
- **Wayland without ydotoold** — `xdotool` input reaches X11 apps only, so native Wayland windows (the shell, apps the person started) need the `ydotool` daemon, which `desktop_setup` explains how to start. Single-instance apps that are already running may open a new window inside their existing native process instead of a new X11 one; pass the app's own option for a separate process where it has one (`mousepad --disable-server`).
- **Linux paste** — needs `xclip` (X11) or `wl-clipboard` (Wayland); without it long text is typed. Terminals get ctrl+shift+v instead of ctrl+v (told by the class of the window in front, on X11 through `xprop`), and xterm, rxvt and st, which have no key for the clipboard, get the text typed. A window that cannot be identified gets ctrl+v.
- **Reservations** — they bind these tools only: the person, other programs and other computer-use providers can still change the window. Without a way to tell which window is under a point (Wayland), pointer input is checked against the window in front.
- **Drag checks** — the path is sampled at seven points between the ends, so a narrow window the pointer only clips can go unnoticed; the drag itself is still sent as one gesture.
- **OCR languages** — Windows OCR uses the languages installed for the person's profile; one without the optical character recognition feature reports how to add it.
- **Elevated windows** — controls of an app running as administrator are read from the normal session, where Windows may hide some of them; clicks still go through the administrator helper.
- **Apps the person blocks** — apps set to **Never use** in App Control are refused by every whole-desktop tool: starting, reading, focusing, typing, clicking and any picture that would show them, and their titles are hidden in what other windows such as the taskbar show. A window is recognised by its program (also the one a starter script runs), its window class or package id, or, for programs that run many apps, the app's name in its title; a program that runs under an unrelated name is not recognised. A click on the taskbar, in the Start menu or a shell command can still start a blocked app, but not read or operate it. Where the desktop does not list every window (Wayland compositors without a supported interface), nothing is pictured, clicked or typed while an app is blocked. The `cua_driver_native__*` tools other than the clipboard are then refused everywhere, since they reach windows by number alone.
- **Recorded playbooks** — stored as JSON files under `<home>/desktop-playbooks/<name>.json` (resolved through `resolveDshHome()`). Playbook and parameter names accept 1 to 64 ASCII letters, digits, `-` or `_`; playbooks are capped at 30 steps, 500 description characters, and 64 KiB serialized UTF-8. Missing, oversized, or malformed playbook files are treated as absent with a clear error (and skipped during `list`). Running a playbook executes through `desktop_sequence`, so every runtime guard, reservation, `expect` check, and safe `desktop_open` check still applies to substituted values.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
