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

Mount both entries before creating or resuming a Session, in a profile composition that supplies Agents, tools, system prompts, and the working-directory service. A provider that is loaded or reloaded also serves the Sessions that are already active, except in `attach` mode. Browser installation follows the upstream runtime; select an existing Chromium installation with `executablePath`.

```yaml
- name: '@hackdevcode/dsh-browser-use'
- name: '@hackdevcode/dsh-experimental-browser-use-chrome-devtools-mcp'
  config:
    mode: launch
    headless: true
```

Use `mode: attach` and set `endpoint` to an HTTP(S) debugging URL or WS(S) browser endpoint to operate an existing browser. The new live Session claims the attachment during initialization and retains it until unloading. If the attachment is busy, that activation continues without this browser and does not retry on later turns. After release, a newly created or resumed activation can acquire it. Direct calls from another Session fail. Cleanup disconnects and leaves the external browser and its pages running.

Use `mode: site` with `site` naming a website session of the MCP directory to attach each new Session to that session's signed-in browser. Without `site`, no website session is used: a task must not land in an account it has nothing to do with, and each website session has tools of its own. The provider fetches the website's loopback `/json/version` endpoint when the Session opens, so the site browser starts or reattaches then, and passes its browser WebSocket URL to Chrome DevTools MCP. Without `site`, `mode: site` is a normal launch using the same `headless`, `isolated`, `userDataDir`, `channel`, `viewport`, `executablePath`, and capability fields. A `site` that is missing or fails to start is reported as a browser startup failure for that Session. The CUA bundle uses `mode: site` with `headless: false`, `isolated: false`, and vision enabled, and names no website session, so a persistent Chrome is launched when the person's own is not used.

With `preferRunningChrome: true` (the CUA bundle sets it), every Session shares one relay, which chooses its browser when a tool needs one and again after a connection was lost: first the person's own Chrome, when it allows remote debugging (Chrome 144 and newer, after the person ticks "Allow remote debugging for this browser instance" at chrome://inspect/#remote-debugging); a closed Chrome that allowed it before is opened; otherwise the website session above, or a browser started here with the fallback fields. Chrome asks the person to allow the connection once each time Hack Dev Code or Chrome starts, and offers no way to remember the answer. Until they answer, a browser call reports that and does nothing. When they cancel, they are not asked again until Chrome restarts, and the fallback browser takes over. A tab that hangs is left out after two seconds (a page in it that answers nothing after eight), because the tool server waits for every tab it knows before it does anything; it is back with the next connection. The model reads which browser it works in, and `new_page` or `list_pages` moves on to the person's Chrome once that becomes available.

New tabs open in the person's own profile, with their sign-ins. Each belongs to the Session that opened it, and so does a popup of it. Tabs the person opened can be used by every Session; one of them is navigated elsewhere only after `select_page` chose it. An unattended Host never opens the person's Chrome.

The server is patched (`patches/chrome-devtools-mcp@1.9.0.patch`): `use_saved_sign_in` fills in an account from Chrome's own list of saved passwords without showing the password; a dialog that an action opens is reported at once; screenshots show the visible part of a scrolled page, and `click_at` takes their coordinates; a click on a covered element fails and names what covers it; and a tab that does not answer is skipped. New tabs open and work behind the one the person looks at, and pictures of them need no window in front.

The patch also adds tools for what happens behind a page:

- `search_requests` finds requests by address, method, status and by text in the request or response, and can wait for one; `get_network_request` returns long bodies in parts.
- `tidy_page` hides what lies over a page without agreeing to anything, and blocks known advertising hosts in that tab.
- `intercept_requests` blocks, answers or changes requests and responses of one tab until the rule is removed; `resend_request` sends one again from the page.
- `devtools_command` sends any DevTools Protocol command to the tab, except those that close the browser, reach other tabs, or read cookies.

The last three, device emulation, performance traces and audits form the on-demand group `chrome-devtools`, so ordinary browser work does not carry them. Cookie and authorization values are shown as hidden wherever requests are read; the page itself still uses them.

A page or box that checks for a human (Cloudflare, hCaptcha, reCAPTCHA and similar) is reported as such, and clicks on it are refused: only the person may complete it, and the work then goes on in the same tab.

With `askForRemoteDebugging: true` (also set by the bundle), starting Hack Dev Code opens that chrome://inspect page when Chrome is already running and does not allow remote debugging yet, at most once a week (remembered in `~/.hackdevcode/browser/chrome-remote-debugging-asked.json`) and once per process however often settings reload. It never starts Chrome just to ask: that showed Chrome's sign-in screen and a blank tab on every start. An unattended Host (the daemon, started with `--unattended-preset`) never asks.

| Field | Default | Meaning |
|---|---|---|
| `mode` | required | `launch`, `attach`, `connect` or `site`, fixed for this provider activation |
| `headless` | `true` | Launch without a visible window |
| `executablePath` | upstream discovery | Chromium executable for launch |
| `endpoint` | required for attach | Existing browser debugging endpoint |
| `site` | none | Website session id to attach to in `site` mode |
| `preferRunningChrome` | `false` | In `site` mode, use the person's own Chrome, in their own profile, whenever it allows remote debugging |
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
- With `site` set, every Session attaches to that website session's shared browser; Sessions opened at the same time can see each other's tabs. Unload or switch the composition when different signed-in profiles are needed at the same time; `site` pins one website session.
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
