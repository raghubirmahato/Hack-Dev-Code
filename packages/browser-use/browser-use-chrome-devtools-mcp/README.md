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

With `preferRunningChrome: true` (the CUA bundle sets it), every Session shares one relay, which looks for a browser when a tool needs one and again after a connection was lost. It knows two: the person's own Chrome, when it allows remote debugging (Chrome 144 and newer, after the person ticks "Allow remote debugging for this browser instance" at chrome://inspect/#remote-debugging), and beside it the website session above or a browser started here with the fallback fields, which needs nobody's permission.

- **The question.** Chrome asks the person to allow the connection and offers no way to remember the answer; only the person may answer it. It is put once for each time their Chrome runs, for all Sessions together, and stays open until they answer. Every process of Hack Dev Code has to ask for itself, and a restarted one asks again. A refusal, or a question that Chrome ends, is not repeated until Chrome starts anew.
- **Nobody answers.** The first call waits 10 seconds. Then the same call goes on in the other browser, and no later call waits again. The model reads which browser it works in, why, and whether sign-ins made there stay.
- **They allow it later.** The allowed connection is kept aside. `new_page` or `list_pages` moves the work there when nobody else is at work: no other Agent that used the browser is running or called a browser tool within 10 minutes, no download is on its way, and the caller has no page of its own open. An Agent with open pages is told that it can close them to move.
- **A closed Chrome** that allowed remote debugging before is opened once in the life of the process, and never after the person closed it. An unattended Host never opens or asks it.
- **A browser that is lost.** After any change of browser the first call that is not `new_page`, `list_pages` or `downloads` is refused, and the answer names the addresses the Agent had open. Nothing is opened again by itself, because an address can repeat an action.
- **A browser that hangs.** Before each call the open connection has to answer, twice at most, with more time after the computer slept and for the person's Chrome. A browser started here is then replaced. The connection to the person's Chrome is kept aside and used again once it answers, without a new question.

The browser started here keeps a profile in `~/.hackdevcode/browser/profile` with `isolated: false`; `~/.cache/chrome-devtools-mcp/chrome-profile`, which earlier versions shared with other programs, stays in use where it exists. `userDataDir` names another folder. When that profile cannot be used, a temporary one is, and the model is told that sign-ins do not stay. The browser is asked to close when the relay or the Host ends, so that new sign-ins reach the disk; a process that is killed can lose those of the last half minute. Three minutes after an Agent ended, its tabs in this browser are closed, unless another Agent works in them; tabs in the person's Chrome stay.

A tab that hangs is left out after two seconds, because the tool server waits for the page of every tab it knows before it does anything; it is back as soon as it answers.

New tabs open in the person's own profile, with their sign-ins. Each belongs to the Session that opened it, and so does a popup of it. Tabs the person opened can be used by every Session; one of them is navigated elsewhere only after `select_page` chose it. An unattended Host never opens the person's Chrome.

The server is patched (`patches/chrome-devtools-mcp@1.9.0.patch`): `use_saved_sign_in` fills in an account from Chrome's own list of saved passwords without showing the password; a dialog that an action opens is reported at once; screenshots show the visible part of a scrolled page, and `click_at` takes their coordinates; a click on a covered element fails and names what covers it; and a tab that does not answer is skipped. New tabs open and work behind the one the person looks at, and pictures of them need no window in front.

The patch also adds tools for what happens behind a page:

- `search_requests` finds requests by address, method, status and by text in the request or response, and can wait for one; `get_network_request` returns long bodies in parts.
- `tidy_page` hides what lies over a page without agreeing to anything, and blocks known advertising hosts in that tab.
- `intercept_requests` blocks, answers or changes requests and responses of one tab until the rule is removed; `resend_request` sends one again from the page.
- `devtools_command` sends any DevTools Protocol command to the tab, except those that close the browser, reach other tabs, or read cookies.

Downloads are followed as well, in every browser:

- `download_file` fetches one file with the browser's sign-ins: an address, the link or button with a uid, or the file the page shows, such as a PDF. It gives a site 35 seconds to begin, answers within about 50 seconds in all, and names the path; a longer download goes on and is followed with `downloads`. An address that turns out to be a web page, a sign-in page or an error is reported as that.
- `downloads` lists the downloads of this Session with state, size, speed and path, waits for one or all, cancels one, or moves one to another folder.
- Any other action that starts a download says so, with the path of a small file, instead of "Nothing on the page has changed yet."
- `saveAs` puts a file into any folder the Session's permission mode lets it write to, and makes the folder when needed; a download that still runs goes there when it is finished. Without it, files stay where Chrome saves them. Nothing is overwritten, opened or run.
- When Chrome is set to ask where to save each file, no window appears for the work of a Session: from an action until 40 seconds after the last one, files go straight into the download folder, and then to `saveAs`. That setting is read from the profile and never changed; a file the person downloads in that time is saved there without a question too. Chrome does not check these files for harmful content. The relay refuses every command of a server that would change the download folder.
- Only downloads from the Session's own tabs, or from a tab while one of its tools acts there, are kept and shown. Chrome gives no reason for a failed download, and does not say when it waits for the person (a warning about a file, the question about several files); a download that stands still is reported as probably waiting for them.

`intercept_requests`, `resend_request`, `devtools_command`, device emulation, performance traces and audits form the on-demand group `chrome-devtools`, so ordinary browser work does not carry them. Cookie and authorization values are shown as hidden wherever requests are read; the page itself still uses them.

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
- Startup failure or cancellation rejects Session creation or resume and triggers client cleanup. With `preferRunningChrome` or `mode: connect` a server that did not start or ended is started again by itself; otherwise create a new Session or unload and resume the existing one after fixing the cause.
- Attachment exclusivity is local to this provider instance. Other processes and browser users can still modify the same pages.
- With `site` set, every Session attaches to that website session's shared browser; Sessions opened at the same time can see each other's tabs. Unload or switch the composition when different signed-in profiles are needed at the same time; `site` pins one website session.
- In `site` mode an explicit `site` must exist when a Session opens; adding or removing sites later affects only later Sessions or Sessions opened after the provider activation observes them.
- The shared resource-server inventory can show inherited server names; it does not grant access to another Session's browser.
- In the person's own Chrome a tab is given to the Session whose request it matches by time and address; a blank tab the person opens at that very moment can be taken for it.
- All Sessions share one browser at a time, so a running job keeps the others in the browser it works in.
- An upload, a form or a download that was under way is lost when the browser is lost; a download is then reported as unknown.
- Cancellation does not undo navigation, clicks, or other actions already delivered to the browser.
- Tool schemas follow the pinned experimental dependency and carry no DSH stability promise.
- Usage statistics are disabled. Other features, including performance tools, retain their upstream behavior.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
