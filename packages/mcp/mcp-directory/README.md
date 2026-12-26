---
description: "Curated directory of MCP servers, OAuth connectors, website sessions, App Control and skills, turned on with one choice."
kind: "package-reference"
---

# @hackdevcode/dsh-mcp-directory

## Summary

A built-in directory of well-known MCP servers (GitHub, Playwright and Chrome DevTools browsers, filesystem, Git, fetch, memory, documentation servers and web search), OAuth connectors, website sessions (any website the person signed in to in a browser profile kept for Hack Dev Code), and App Control: any app installed on the machine, connected with one click to an MCP server generated for it. A server, connector, session or app the person turns on runs as its own [mcp-client](../mcp-client/README.md) instance, started and stopped live, with its tools in an on-demand group so they cost nothing until an agent loads them.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the directory with nothing turned on:

```yaml
- id: mcp-directory
  name: '@hackdevcode/dsh-mcp-directory'
```

Turn servers on in Settings (the `servers` field of this entry), or ask an agent ("add the GitHub MCP server"), which calls `mcp_directory`. Each choice is stored under `servers.<id>`:

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Run the server. |
| `env` | — | Values for the keys the server needs, such as `GITHUB_PERSONAL_ACCESS_TOKEN` or `BRAVE_API_KEY`; a key left out is read from the environment Hack Dev Code started in. Settings shows these as secrets. |
| `roots` | the start folder | Folders a folder-opening server (filesystem) may use. |

Servers start with `npx` (Node.js) or `uvx` (Python uv), which download them on first start; GitHub uses its hosted HTTP endpoint.

The same package offers a skill directory: open-licensed skills (MCP server building, web app testing, frontend design, Word, Excel, PowerPoint and PDF files, skill writing and more) that `skill_directory` installs into `$DSH_HOME/skills` with a shallow, sparse Git checkout of just the skill's folder. The skill loader watches that folder, so an installed skill is available at once. Each installed folder carries a `.hackdev-directory` marker naming its repository, path and commit, and removal only deletes folders that have it. `skills-lock.json` in the same folder lists every skill the directory installed with its repository, path, full commit id and install time, so what was installed can be audited and installed again; it is written whole under a writer lock, and removal drops the entry.

### Website sessions

`sites.<id>` holds `{ enabled, title?, url, profile?, signIn? }`. `signIn` is `{ state: 'signed-in' | 'needed', at }`: what the person confirmed on the page or an agent recorded with `site_connector` action `status`; without it the sign-in counts as not confirmed. Addresses of the home network, IP addresses and `localhost` are websites too (`http://` is assumed for them), each port being one of its own; a second account of a website is added with `newAccount` and a name, under its own id and profile. An id is a readable host slug plus a 12-hex-char SHA-256 hash of the host without a leading `www.`, so distinct hosts with the same slug (`mail.google.com` and `mail-google.com`, `foo.co.uk` and `foo.com`) get separate ids, profiles and entries. A stored site is matched by its canonical hostname, so ids saved before the hash existed keep working and are reused for that host. Each session has one browser, the installed Chrome, Edge or Chromium, with DevTools on a free port of 127.0.0.1 (`--remote-debugging-port=0`). The person's sign-in window and the agent's browser are that same browser, so the window can stay open while an agent works, and the profile is never locked against either. Adding a session persists its profile binding before it opens the sign-in window, so the first window starts on the chosen Chrome profile; if the window cannot open, the stored entry is rolled back.

`profile` is optional so legacy entries keep working. Without it, or with `{ "kind": "dedicated" }`, the session keeps the isolated profile under `$DSH_HOME/site-sessions/<id>/profile`. With `{ "kind": "chrome", "directory", "name", "email?" }`, the session uses the selected real Chrome profile from the installed Chrome or Chromium/Edge fallback. Discovery reads only `Local State` (`profile.info_cache`) on Windows, macOS and Linux to list the stable directory key, display name, account email (when `user_name` or `gaia_name` is an email), initials, avatar color and lock/running state; it never reads, copies, logs or stores `Cookies`, `Login Data`, passwords, tokens or other profile files. Chrome is preferred, and a Chromium or Edge fallback is labeled as such. Unsafe directory keys (empty, traversal, slashes, dots outside `Default`/`Profile <n>`) are rejected.

The Chrome binding starts the installed browser with the real user-data directory, `--profile-directory=<key>`, a loopback DevTools port (`--remote-debugging-port=0 --remote-debugging-address=127.0.0.1`) and the usual first-run suppression flags; it does not pass `--password-store=basic` or `--use-mock-keychain`, and never modifies or deletes the real Chrome profile or its `DevToolsActivePort`. If Chrome already holds the user-data directory open, the plugin attaches only when that directory's `DevToolsActivePort` advertises a valid `/json/version` responder and the endpoint is not claimed by another Chrome profile. Otherwise it fails with an actionable `SITE_BROWSER_LOCKED` error naming the profile and asking the person to close Chrome or choose the dedicated isolated profile; it never silently launches a blank or unauthenticated profile. Chrome writes one `DevToolsActivePort` per user-data directory, not per profile, so each running DevTools endpoint is claimed by the profile (user-data directory plus profile directory key) that launched or attached to it: a session bound to another profile refuses to attach to it instead of acting with the wrong profile's cookies, and opening or closing that other session never touches the browser. A browser instance this Host launched closes only when its last using session closes or changes binding; an already-running user Chrome that was only attached to is never closed. On Windows, when the initial Chrome process exits cleanly after restarting itself de-elevated, the plugin waits briefly for the relaunched browser's DevTools port and treats that instance as Host-launched (including closing it when its last session closes or changes binding) instead of reporting a failed or locked profile. Switching a session's binding in either direction (including from the dedicated isolated profile to a Chrome profile) closes the browser running under the previous binding before the new binding is stored, so no orphaned browser keeps the old profile locked. Closing or removing a Chrome-bound session deletes only `site-sessions/<id>` (playbook, output and log). Opening an unbound site's sign-in requires an explicit profile choice; an already bound site reuses its saved binding.

- **Adding a session** (the Customize page, or `site_connector` with action `add`) starts that browser at the website. The person signs in there.
- **Chrome profiles** (`chromeProfiles`) lists the local Chrome-family profiles and their metadata; `setSiteProfile` changes an existing session's binding between a detected Chrome profile and the dedicated isolated profile.
- **Browser endpoint** (`siteEndpoint`) returns an enabled session's loopback DevTools relay URL (serving `/json/version`) without starting its browser; Browser Use's `site` mode fetches it when a Session opens so it can attach to the signed-in browser.
- **Signing in again** (`open`) opens a new window in the running browser, or starts the browser at the page; it reports a window that could not open.
- **Staying signed in.** Many websites keep a sign-in only until the browser closes. A dedicated profile therefore starts with its last session restored (`--restore-last-session`), which brings such sign-ins back together with their tabs; of the tabs, each address comes back once and at most three stay.
- **Turning off** (`setSite` with `enabled: false`) closes the browser and takes the tools away while the sign-in is kept. **Removing** deletes the profile; when a browser still holds its files, the folder is marked and deleted at the next start.
- **Agent tools** come from a Playwright MCP server (tool group `mcp-<id>`), the release this package depends on, run under the Host's Node. Only where that package is missing does it fall back to the same pinned release through `npx`. The server attaches with `--cdp-endpoint` to an address the plugin serves on 127.0.0.1, which carries a random token for the Host's run and answers only a `127.0.0.1` Host header. Asking that address for the browser starts it when it is not running. A browser the person closed therefore comes back on the agent's next action.
- **Saved files**: snapshots, screenshots and downloads go to `site-sessions/<id>/output`, and the browser's stderr goes to `site-sessions/<id>/browser.log`.
- **`check`** starts the browser and reports why it cannot start; the same reason shows as the session's note in `list` and on the Customize page.
- **`learn`** appends what an agent worked out about the website to `site-sessions/<id>/PLAYBOOK.md` (at most 20,000 characters).
- **`remove`** closes the session's browser before deleting its folder.

No password passes through Hack Dev Code.

### App Control

App Control lists the apps installed on the Host's machine and gives an agent full control of one the person connects. On Windows the list comes from the Start menu (shortcuts and Store apps) completed by the uninstall registry, without uninstallers, runtimes and cached installers; on Linux it comes from the XDG desktop entries, Flatpak and Snap exports included. An app the list does not have (a portable program, an AppImage) is added by its full path. A connected app that a later list no longer has is reported as missing. On Linux an app is also found by its generic name, its keywords and its names in the person's language. Connecting an app (the **App Control** page under Customize, or `app_control` with action `connect`) does four things:

1. **Probe.** It reads the program's type (a Windows window or console program, a Linux program or a script) and its version resource, asks its command line for `--help` and `--version` and parses the subcommands and options (Windows window programs are never started for help; Linux programs are asked with no display, so no window opens), and looks for companion command lines beside it (`bin\code.cmd` beside VS Code, `git.exe` beside Git CMD), skipping shells and interpreters it happens to ship. It reads the file types and link protocols the system registers for the app, its COM classes on Windows (`Excel.Application`) and its D-Bus names on Linux, its manual page, its settings folders, whether its windows can be read (UI Automation, AT-SPI) and its running instances.
2. **Generate.** It writes the app's MCP server into `$DSH_HOME/app-control/<id>/`: `server.mjs` (plain JavaScript on Node's built-in modules, the same for every app), `ui.json` (the window backends: UI Automation in PowerShell on Windows, AT-SPI in Python on Linux) and `profile.json` (what the probe found). The server works from any MCP client: run `node server.mjs` over standard input and output.
3. **Check.** It starts the server the way mcp-client will (in a scrubbed environment with `ELECTRON_RUN_AS_NODE=1` inside an isolated staging folder so failures never corrupt an existing profile) and calls its tools: `info`, the command line with `--version` and, when the person chose to map the window, `launch`, `windows`, `ui_tree` (whose controls become the profile's window map) and `close`, stopping any test-launched instance if launch or graceful close times out. Each check is kept in the profile and shown on the page.
4. **Offer.** `apps.<id>` holds `{ enabled, title?, key }`. An enabled app mounts as an mcp-client instance running this program with `ELECTRON_RUN_AS_NODE`, with its tools in the group `mcp-<id>`, and provides the skill `app-<id>`. A newer Hack Dev Code rewrites each app's server and window backends the first time the app starts, keeping its profile and playbook; refreshing an app restarts its live server with the new profile while preserving its enabled state.
5. **Build with an agent.** Unless the connect asks otherwise (`build: false`), an **App Control builder** starts: an ordinary agent session in the `App Control` workspace (`$DSH_HOME/app-control`), titled `App Control: Build <app>`, that the person can open, follow and steer. Its brief (`app-builder.ts`) has it explore every feature of the app through the app's own server (and with `hackdev_swarm` for a large app), write tested **recipes** and a **guide**, and save them with `app_control` action `save`. Save validates every recipe (`app-recipes.ts`) and returns the problems to fix; it then writes `recipes.json` and `GUIDE.md`, restarts the server, and the recipes appear as `do_<name>` tools while the guide joins the skill. A builder about to end its turn without saving is reminded once; a builder session that goes idle without saving (its turn ended, its model failed or the person stopped it) or is closed is marked failed, with the session's error as the reason when it reported one. At most `appMaxBuilders` builders (default 2) run at once; the others wait as `queued` and start in order as running ones finish, so pressing Update on many apps or an update check that finds several does not start that many agent sessions at once.

**Control mode.** The probe decides how the app is controlled (`profile.mode`): `cli` for a program that runs in a terminal (a Windows console program, a desktop entry with `Terminal=true` or started through a terminal such as Kali's `exec-in-shell`), `hybrid` for a window program that also has a command line or an automation interface, `gui` for a window program with neither. The server offers only the tools that fit: a `cli` app has no window tools, a `gui` app no `cli` or `help`. A builder that finds otherwise saves the right mode, which later probes keep.

**Recipes.** A recipe is `{ name, description, params, cli | steps }`. `cli` is an argument template run without a shell: `{param}` is filled from the call, an argument naming an optional parameter that was not given is left out, and a boolean parameter adds its `flag`. `steps` runs the server's own tools in order (`launch`, `ui_act`, `keys`, `com`, `dbus` …, only those the mode offers), with `{param}` filled into their arguments, and stops at the first that fails. At most 60 recipes of at most 20 steps each.

**Problems and updates.** The server appends to `issues.jsonl` when a recipe fails, when a tool throws, when a command line cannot start, and when an agent calls `report_issue` (refused arguments are the caller's to fix and are not logged); the newest 200 are kept. The page shows the count, the newest five under Show details, and an **Update** button, which starts a builder that fixes them (`improve`); its save with `resolve: true` moves them to `issues.resolved.jsonl`. A minute after start, every six hours and whenever the installed list is refreshed, connected apps are checked: an app whose installed version changed is probed again (keeping its window map and saved mode) and, when `appAutoUpdate` is on (the default) and a builder saved recipes before, a builder re-checks them against the new version (`update`). An app last checked by an older App Control server is probed and checked once more, so checks that now pass stop showing as failed.

The server's tools are `info`, `cli` (argument array, no shell, working folder, standard input and a time limit; refuses Windows GUI/Store apps with no CLI), `help` (live help of a subcommand, its short usage first, headless on Linux), `launch` (strips `ELECTRON_RUN_AS_NODE` and sets `ACCESSIBILITY_ENABLED=1` on Linux), `windows` (with `wmctrl` fallback on Linux when AT-SPI finds none), `ui_tree` (numbered controls with role, name, value, states and centre), `ui_act` (invoke, click, double click, right click, toggle, expand, collapse, select, set value, focus — by number or by name and role), `keys`, `type`, `screenshot`, `close` and `learn` (the app's playbook, at most 20,000 characters), plus `com` on Windows when the app serves COM (after the script it quits the instance it created when that stayed hidden or the script failed, but never an instance the person has open, which some servers such as Word hand out) and `dbus` on Linux when it has D-Bus names. The server's instructions and the skill tell the agent to work in that order: the command line first, the automation interface next, the windows last. `close` validates that any explicit `pid` belongs to the app and closes only what `launch` started in that session unless given a `pid` or `all`.

**Never use.** `blockedApps.<key>` names apps agents must not use, with the names their windows go by; every entry of the list that starts the same program is blocked with it. Such an app's own tools and skill are off, connecting, checking or building it is refused, and the whole-desktop tools of `dsh-computer-use-cua-driver-native`, which read the list through `blockedApps()`, neither open, read, picture nor operate it. Only a settings page can change it (`setAppBlocked`). It is a rule for agents, not a lock: a shell command can still start any program.

**Disconnecting** moves an app's folder to `$DSH_HOME/app-control-removed`, where it stays for 30 days; connecting the app again in that time brings its operations, guide and playbook back.

### Built-in skills

Seven skills ship in the package and are provided from memory, with nothing to install: `code-review`, `systematic-debugging`, `bug-sweep` (find and fix unreported bugs across a repository without breaking its test suite), `test-first`, `git-commit-and-pr`, `security-review` and `web-research`. Each website session also provides a skill, `site-<id>`, with how to use that session, the rules for acting as the person, and the session's playbook, and each connected app provides `app-<id>` with its tools, the order to use them in, the checks that failed and its playbook. They rank as bundled skills, so a skill of the same name in the person's or the project's skill folder wins.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [src/catalog.ts](src/catalog.ts) | The curated servers: launch command or URL, required keys, folder arguments |
| [src/skills.ts](src/skills.ts) | The curated skills and their Git install and removal |
| [src/builtin-skills.ts](src/builtin-skills.ts) | The skills that ship in the package |
| [src/sites.ts](src/sites.ts) | Website sessions: reading a link, naming the session, finding a browser, the Playwright MCP command and client config, and the session's skill text |
| [src/chrome-profiles.ts](src/chrome-profiles.ts) | Discovery of local Chrome-family user-data directories and `Local State` profiles (metadata only), safe directory keys and lock checks |
| [src/site-errors.ts](src/site-errors.ts) | Typed `SiteError` codes for invalid bindings, missing profiles, unavailable/locked browsers and start failures |
| [src/site-browser.ts](src/site-browser.ts) | Website sessions: the one browser per session (dedicated or bound Chrome profile, attach/start, sign-in window, owned-only close), profile locks, and the local address agents attach through |
| [src/app-discovery.ts](src/app-discovery.ts) | App Control: the installed-app list (Start menu, Store and uninstall registry on Windows; desktop entries on Linux) and the app ids |
| [src/app-path.ts](src/app-path.ts) | App Control: an app given by the path of its program |
| [src/app-programs.ts](src/app-programs.ts) | App Control: the program names an app's windows go by, and which entries are the same program |
| [src/app-probe.ts](src/app-probe.ts) | App Control: the probe of one app (program type, command lines and their help, companions, registrations, D-Bus, manual, folders) |
| [src/app-server.ts](src/app-server.ts) | App Control: the generated MCP server and its window backends, written atomically into the app's folder |
| [src/app-verify.ts](src/app-verify.ts) | App Control: a small stdio MCP client that runs a new server once and calls its tools |
| [src/apps.ts](src/apps.ts) | App Control: the saved entry, the mcp-client config, the settings row and the app's skill text |
| [src/index.ts](src/index.ts) | Builds each chosen server's mcp-client config, mounts and remounts clients on `loader/volatile-update`, and registers `mcp_directory`, `site_connector` and `app_control` |

A choice whose required keys are missing mounts nothing and is reported as `needs <KEY>`. A changed choice disposes the running client and starts a new one; the clients are child plugins, so unloading the directory stops them. Saving goes through `settings.update` on this entry, so it persists in the profile patch like any Settings edit.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [MCP client](../mcp-client/README.md) — one server connection, tool registration and reconnects.
- [Settings](../../settings/settings/README.md) — volatile fields and their persistence.

<a id="model-experience"></a>
## Model Experience

### The skill_directory tool

#### What the model sees

One tool, `skill_directory`, with `action` `list`, `install` or `remove`. `list` returns one line per skill: `id (Title) [installed|not installed|a folder of this name exists]: description (license)`; `install` says where the skill went and that it loads by its name. Its description tells the model to install a skill only when the person asks.

#### Token effect

One small tool definition on every request; an installed skill adds its catalog line like any other skill.

#### KV Cache effect

The tool definition is stable. An installed skill changes the skill catalog once.

### The app_control tool

#### What the model sees

One tool, `app_control`, with `action` `installed` (one line per installed app with its version, publisher and key, filtered by `query`, at most 200), `connect` (by key or exact name; `map` opens the app once; `wait`, default true, waits up to 40 minutes for the builder and stops waiting when the call is cancelled), `list` (each connected app with its group, skill, command lines, automation interfaces and failed checks), `refresh`, `build` (starts a builder; `wait` false by default), `issues` (the recorded problems), `save` (a builder's `recipes`, `guide`, `summary`, `mode` and `resolve`) and `remove`. `save` and `refresh` restart the app's server and wait up to 15 seconds until it offers its tools again, so an agent that loaded the group has them in its next step; when they are not there by then, the reply says so. Its description tells an agent whose task needs an installed app that is not connected to connect it itself. `connect` replies with the control mode, the group to load, the skill to read and each check's result, then what the builder saved (or that it is still working; a builder's own connect does not wait for itself). A connected app's own tools are named `mcp__<id>__<tool>` and load with its group, its tested operations as `mcp__<id>__do_<name>`; the server's MCP instructions name the mode, the operations and the order to work in.

#### Token effect

One small tool definition on every request. A connected app adds nothing until its group is loaded; then its 5 to 14 generic tool definitions (fewer for a command-line or window-only app) cost up to about 2,500 tokens, each tested operation about 60 to 150 more, and `info` returns the app's profile, guide and playbook (a few hundred to several thousand tokens). A builder session is a full agent session and uses model quota like any conversation.

#### KV Cache effect

The tool definition is stable. Loading an app's group changes the tool prefix once, and so does a save or refresh whose server is back in time; connecting or refreshing an app changes its skill text, which an agent reads when it loads the skill.

### The mcp_directory tool

#### What the model sees

One tool, `mcp_directory`, with `action` `list`, `add` or `remove`. `list` returns one line per server: `id (Title) [on|off|on, needs KEY]: description`, plus the keys it needs. `add` replies with how to load the server's tools (the group `mcp-<id>`, tools named `mcp__<id>__<tool>`), or asks for a missing key. Its description tells the model to add a server only when the person asks.

#### Token effect

One small tool definition on every request. A turned-on server adds nothing until its group is loaded; then its tools cost what the server's own definitions cost.

#### KV Cache effect

The tool definition is stable. Loading a server's group changes the tool prefix once.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Downloads third-party code** — turning a server on runs that server's published package; the catalog lists well-known servers, but their code is not reviewed here.
- **Runtimes** — `npx` servers need Node.js and `uvx` servers need Python's uv on the PATH; a missing runtime shows as a connection error in the log.
- **Keys in the profile** — a key passed through `env` is stored in the profile patch (shown redacted in Settings); setting it in the environment instead keeps it out of the file.
  - **Connector sign-in is per service** — a connector works when its service lets a new client register itself, or with a client the person registered beforehand (`clientId` and, for a confidential client, `clientSecret` in the connect request; both are kept in the credential store with the tokens, and the client is used whatever the callback address, so register the one the Web UI shows). The Customize page has no fields for them yet; each listed address answers as an OAuth-protected MCP server, but the sign-in of each service has not been exercised here. Signing in again to an already-added custom connector needs only its id: the stored connector row supplies its address and title. The connector row is stored before authorization starts, and if authorization cannot start or fails, the row is rolled back and a brand-new connector leaves no grant behind. The callback (`/mcp/oauth/callback`) is an anonymous route, since the provider's redirect carries no Host session; a request is admitted only by the one-time random `state` of a sign-in this Host started, and the code exchange also needs that sign-in's PKCE verifier. An unfinished sign-in attempt expires 10 minutes after it started and is discarded; starting it again produces a new state and verifier.
  - **A sign-in can end** — tokens are refreshed one request at a time per connector. When the service answers that the sign-in or the client is no longer valid (`invalid_grant`, `invalid_client`), or refuses a sign-in that has no refresh token, the tokens are removed, the connector says it needs a sign-in, and Sign in is offered again; a client the person registered is kept. An unreachable service or any other error leaves the tokens in place.
- **Website sessions**
  - They need Chrome, Edge or Chromium installed. The Snap build of Chromium cannot write to the hidden `$DSH_HOME` folder, so prefer a packaged one.
  - Chrome profile discovery is a snapshot of `Local State`; refresh after Chrome changes profiles. A Chromium or Edge fallback is used only when no Google Chrome user-data directory exists and is labeled in the result.
  - Chrome 136 and newer opens no DevTools port on its own user-data folder, so a session bound to the person's own Chrome profile fails with `SITE_PROFILE_NOT_DRIVEABLE` and the page offers to give it a profile of its own. For websites the person is signed in to in their normal Chrome, agents use Browser Use's connection to the running Chrome instead. The plugin never copies cookies or signs into the real Chrome profile behind the person's back.
  - **Chrome profile isolation is bounded by Chrome's shared DevTools endpoint** — Chrome exposes one `DevToolsActivePort` and one browser-level DevTools endpoint per user-data directory, and `/json/version` does not report the active profile directory. Profile separation therefore relies on this Host's launch and claim tracking: a Chrome process started outside Hack Dev Code is claimed by the first profile that attaches to it, and a session bound to another profile then refuses to attach rather than verifying which profile that browser actually shows. Because Chrome hands a second launch on the same user-data directory to the running process, two Chrome profiles sharing one user-data directory cannot both be guaranteed independent browser processes; the plugin fails closed with `SITE_BROWSER_LOCKED` rather than attaching a session to the wrong profile. Sessions on separate user-data directories (or dedicated profiles) are fully independent.
  - A website may end a session or show a verification challenge, which the person finishes in the sign-in window.
  - Any local process can reach the session browser's DevTools port while it runs. This is the same exposure as any Chromium started with remote debugging; the plugin's own address carries a per-run token.
  - A window on the profile that was started without DevTools cannot be driven, for example a sign-in window from an earlier version. `check` reports it, and the person closes it.
  - Playwright reports a failed attach without the address's explanation, so the skill sends agents to `check` for the reason.
  - On Linux without a display the browser runs headless, and signing in needs a desktop session.
  - Whether automated use of an account is allowed is up to that website's terms.
- **App Control** — a Windows window program is not started for `--help`, so its command-line switches are known only when it ships a console companion; `launch` still passes arguments to desktop executables (Store apps launch through `explorer.exe shell:AppsFolder\...`, which does not forward extra arguments). Store apps may refuse to be read from their install folder, so their program type is then unknown. Linux window control needs AT-SPI (`python3-gi`, `gir1.2-atspi-2.0` and assistive technologies on); `windows` falls back to `wmctrl` for XWayland windows that do not register in AT-SPI. On GNOME Wayland a native window does not know its screen position (GTK 4 reports 0,0), so its controls are operated through accessible actions (invoke, set_value, focus) rather than clicks; keys and typing go through AT-SPI's keyboard synthesis, which GNOME may hold until the person allows remote interaction. `close` asks X11 windows to close through `wmctrl`, GTK apps that own a D-Bus name through their `quit` action, client-side decorated Wayland windows through their accessible `Close` button, and native Wayland windows of a program that handles `SIGTERM` itself (Chromium, Firefox) through that signal, sent to its main process only. On Linux an app's processes are found by the program it names, and, when that program is a launcher script that execs a binary from its own folder (Google Chrome's `google-chrome` runs `/opt/google/chrome/chrome`), by that binary too, without the Chromium `--type=` helper processes, which own no windows. An app offering none of those can only be quit from its own menu or with `force`, and its first-run close check stops the test instance and says so. Probing never starts a program that asks for administrator rights (`pkexec`, `sudo`, a `-pkexec` wrapper or a script that calls one), since that would raise a password prompt; such a wrapper is probed through the command it elevates when that command is installed. A window screenshot needs `xdotool` and ImageMagick on X11 (use `desktop_screenshot` otherwise). The window map lists the main window as it opened; dialogs and menus are read live with `ui_tree`. Probing runs the app's command line, and the generated server can do anything the app can, so connect only apps the person wants an agent to operate.
- **Fixed catalog** — the lists ship with the package; other servers are added as ordinary mcp-client rows, other skills as folders in the skill folder.
- **Skills need Git and network access** — installation clones from GitHub; a skill's own scripts may need Python or Node.js packages, which its SKILL.md names.
