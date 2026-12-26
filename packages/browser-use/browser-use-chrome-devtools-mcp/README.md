---
description: "Operate Chromium through Chrome DevTools MCP with separate browser state for each live Session."
kind: "package-reference"
---

# @hackdevcode/dsh-experimental-browser-use-chrome-devtools-mcp

## Summary

Use Chrome DevTools MCP to inspect pages and operate Chromium through its upstream tools. The provider initializes a Session's MCP connection before creation or resume completes and retains it across turns. Launch a separate browser, attach one Session to an existing browser with its current tabs and login state, or attach to a signed-in website session bound to a Chrome profile. This published experimental package activates only when explicitly mounted.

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

Mount both entries before creating or resuming a Session, in a profile composition that supplies Agents, tools, system prompts, and the working-directory service. Loading or reloading this provider does not adopt Sessions that are already active. Browser installation follows the upstream runtime; select an existing Chromium installation with `executablePath`.

```yaml
- name: '@hackdevcode/dsh-browser-use'
- name: '@hackdevcode/dsh-experimental-browser-use-chrome-devtools-mcp'
  config:
    mode: launch
    headless: true
```

Use `mode: attach` and set `endpoint` to an HTTP(S) debugging URL or WS(S) browser endpoint to operate an existing browser. The new live Session claims the attachment during initialization and retains it until unloading. If the attachment is busy, that activation continues without this browser and does not retry on later turns. After release, a newly created or resumed activation can acquire it. Direct calls from another Session fail. Cleanup disconnects and leaves the external browser and its pages running.

Use `mode: site` to attach each new Session to a signed-in website session from the MCP directory when one is enabled with a Chrome profile binding. By default the first such session is selected; set `site` to pin one website session id. The provider fetches the website's loopback `/json/version` endpoint when the Session opens, so the site browser starts or reattaches then, and passes its browser WebSocket URL to Chrome DevTools MCP. When no website session with a profile binding exists, or the MCP directory service is not mounted, `mode: site` falls back to a normal launch using the same `headless`, `isolated`, `userDataDir`, `channel`, `viewport`, `executablePath`, and capability fields. An explicitly pinned `site` that is missing or fails to start is reported as a browser startup failure for that Session. The CUA bundle uses `mode: site` with `headless: false`, `isolated: false`, and vision enabled, so a signed-in site profile is reused automatically and otherwise a persistent Chrome is launched.

With `preferRunningChrome: true` (the CUA bundle sets it), each new Session first checks whether the person's own Chrome allows remote debugging: Chrome 144 and newer writes `DevToolsActivePort` in its user data folder after the person ticks "Allow remote debugging for this browser instance" at chrome://inspect/#remote-debugging, and the port must answer. When it does, the Session uses that Chrome through one relay shared by every Session (Chrome asks the person to allow the connection once each time Hack Dev Code or Chrome starts; Chrome offers no way to remember the answer). The allowed connection survives a reload of settings. When the person cancels, they are not asked again until Chrome restarts, and new Sessions use the fallback browser. The agent's new tabs open in the person's own profile, with their sign-ins, instead of a private context; each tab still belongs to the Session that opened it, also when several Sessions open tabs at the same time, and a popup belongs to the Session whose page opened it. Otherwise the website session or fallback launch above is used. With `askForRemoteDebugging: true` (also set by the bundle), starting Hack Dev Code opens that chrome://inspect page when Chrome is already running and does not allow remote debugging yet, at most once a week (remembered in `~/.hackdevcode/browser/chrome-remote-debugging-asked.json`) and once per process however often settings reload. It never starts Chrome just to ask: that showed Chrome's sign-in screen and a blank tab on every start. An unattended Host (the daemon, started with `--unattended-preset`) never asks.

| Field | Default | Meaning |
|---|---|---|
| `mode` | required | `launch`, `attach`, `connect` or `site`, fixed for this provider activation |
| `headless` | `true` | Launch without a visible window |
| `executablePath` | upstream discovery | Chromium executable for launch |
| `endpoint` | required for attach | Existing browser debugging endpoint |
| `site` | first enabled profile-bound site | Website session id to attach to in `site` mode |
| `preferRunningChrome` | `false` | In `site` mode, use the person's running Chrome, in their own profile, whenever it allows remote debugging |
| `askForRemoteDebugging` | `false` | In `site` mode, open chrome://inspect/#remote-debugging in a running Chrome that does not allow it yet, at most once a week |
| `toolCallTimeoutMs` | MCP client default | Per-call timeout in milliseconds |

In every mode the server may use files in the Session's working folder and in the temporary folder. `upload_file` also takes any other file the agent can read; the page gets a temporary copy with the same name, deleted when the conversation ends. Screenshots and other output can be saved in those two folders, as far as the Session's sandbox mode allows writing there; see the [shared runtime](../browser-use-runtime/README.md#use-this-package).

The [configuration catalog](../../../docs/config-catalog.md#hackdevcodedsh-experimental-browser-use-chrome-devtools-mcp) lists accepted fields. The profile or preset selects the browser mode.

When configuring the system prompt's `toolOrder` for the whole process, leave browser tools under `<unlisted-tools>`. Explicitly listing browser tool names can make prompt assembly fail for Sessions without a browser connection.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The provider resolves its pinned npm entry and starts it under the current Node executable. A temporary protocol probe may precede the serving process. The [shared runtime](../browser-use-runtime/README.md) owns awaited Agent initialization, per-Session serialization, and cleanup; the [MCP client](../../mcp/mcp-client/README.md) owns transport, discovery, and result projection.

Browser state survives turns while its live Session remains attached. The MCP server starts in the Session's validated current working directory and retains that launch directory after later Session directory changes. Disposal waits for server shutdown before releasing resources. Resume after reload starts fresh browser runtime state; stored conversation history does not restore cookies or pages.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Browser use](../../../docs/subsystems/browser-use.md) — provider selection and Session ownership.
- [Browser-use service](../../browser-use/browser-use/README.md) — exclusive provider registration.
- [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) — upstream installation and browser behavior.

-----

<a id="model-experience"></a>
## Model Experience

### Browser tools and screenshots

#### What the model sees

Tools retain upstream descriptions and JSON schemas under `mcp__chrome-devtools-mcp__<tool>` names. The `chrome` group's description tells the model the tools drive the person's own signed-in Chrome when it allows remote debugging, and to prefer them to desktop control for anything on a website. Loading the group also tells it how to fill in a form with one `fill_form` call, and where files for upload and output may be. Text and screenshots use the normal tool-result pipeline and Session log. Screenshots require an attachment store and an image-capable model route; other routes receive the MCP image diagnostic. The MCP client also exposes resource helpers and attributed server instructions. Browser instructions are shown only after this Session owns a connection; targeted resource requests enforce the same ownership.

#### Token effect

The catalog, resource helpers, and server instructions add tool definitions and prompt text. Calls add arguments, text, and admitted images to Session history. Inline image bytes stay outside model-visible history.

#### KV Cache effect

An unchanged catalog preserves its tool-definition prefix. Results append to history; provider or catalog changes can reduce prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The integration retains the pinned server's browser and tool restrictions.

- Chromium only; Firefox and WebKit are not selectable.
- Startup failure or cancellation rejects Session creation or resume and triggers client cleanup. A disconnected client is not retried; after fixing the cause, create a new Session or unload and resume the existing one.
- Attachment exclusivity is local to this provider instance. Other processes and browser users can still modify the same pages.
- In `site` mode every Session attaches to the selected website session's shared browser when one exists; sessions opened at the same time can see each other's tabs. Unload or switch the composition when different signed-in profiles are needed at the same time; `site` pins one website session.
- In `site` mode an explicit `site` must exist when a Session opens; adding or removing sites later affects only later Sessions or Sessions opened after the provider activation observes them.
- The shared resource-server inventory can show inherited server names; it does not grant access to another Session's browser.
- In the person's own Chrome a tab is given to the Session whose request it matches by time and address; a blank tab the person opens at that very moment can be taken for it.
- Cancellation does not undo navigation, clicks, or other actions already delivered to the browser.
- Tool schemas follow the pinned experimental dependency and carry no DSH stability promise.
- Usage statistics are disabled. Other features, including performance tools, retain their upstream behavior.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
