---
description: "Remote gateway of the Customize settings area: reads and changes MCP servers, connectors, website sessions, connected apps and skills for a settings page."
kind: "package-reference"
---

# @hackdevcode/dsh-customize

## Summary

The Host side of the Customize settings area. It gives a settings page one Remote, `customize`, to read the directory of MCP servers, connectors and skills and to change it: turn a server on or off, store its keys and folders, add or remove a server of your own, sign in to or disconnect a connector, add, reopen, profile-bind or remove a website session, list the local Chrome profiles, list the installed apps and connect, recheck, switch or disconnect one (App Control), and install or remove a skill. It keeps no state; every call goes to [mcp-directory](../../mcp/mcp-directory/README.md).

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The Web bundle mounts the gateway next to the directory:

```yaml
- id: customize
  name: '@hackdevcode/dsh-customize'
```

A browser plugin calls it through the generated face, `ctx.remote.customize`:

| Method | What it does |
| --- | --- |
| `read()` | Returns `{ servers, connectors, sites, apps, skills }` as they stand now. |
| `setSite(id, { enabled?, title?, signedIn? })` | Turns a website session on or off, renames it, or records whether the person is signed in. |
| `addSite(site)`, `openSite(id)`, `removeSite(id)` | Add a website session (`newAccount` with a `title` for a second account; optionally with `profile: { kind: 'chrome', directory, name, email? } | { kind: 'dedicated' }`) and open its sign-in window on the Host machine, open that window again, or remove the session with its browser profile. |
| `chromeProfiles(refresh)` | Lists the local Chrome-family profiles with directory key, display name, account email when present, initials, avatar color, lock/running state, source browser, user-data directory and an actionable note. `refresh` reads `Local State` again. |
| `setSiteProfile(id, profile)` | Changes an existing website session's browser profile binding to a detected Chrome profile or the dedicated isolated profile, validating the key and canonicalizing metadata from discovery. |
| `installedApps(refresh)` | Lists the apps installed on the Host machine, each with the id it is connected under; `refresh` reads the list again instead of the copy kept for two minutes. |
| `connectApp({ key, path?, title?, map?, build? })`, `refreshApp(id, map)` | Connects an installed app, or the program at `path` (probe, generated MCP server, a first run that checks its tools; `map` opens it once to map its window; unless `build` is false, an agent session then builds and tests its own operations and guide), or probes a connected app again. Returns `{ id }`. |
| `improveApp(id)` | Starts an agent session that fixes the problems agents reported with an app's tools, re-checks them after the app was updated, or builds them the first time. Returns `{ sessionId }`, the session the page opens. |
| `setApp(id, enabled)`, `removeApp(id)` | Offers a connected app to agents or stops offering it, or disconnects it, keeping what was learned about it for 30 days. |
| `setAppBlocked(key, blocked)` | Never lets agents use an app, connected or not, or lets them use it again. |
| `setServer(id, { enabled, keys?, roots? })` | Turns a server on or off and stores the keys and folders given. |
| `saveCustom(id, server)` / `removeCustom(id)` | Adds, replaces or removes one of the person's own servers. |
| `connect({ id, url?, title?, clientId?, clientSecret? })` | Adds a connector and starts its sign-in, optionally with a pre-registered OAuth client id and secret (kept in the credential store); returns `{ authorizeUrl }` when a browser step is needed. |
| `disconnect(id)` | Signs out of a connector and removes it. |
| `installSkill(id)` / `removeSkill(id)` | Installs or removes a directory skill. |

The Host emits `customize/changed` whenever the directory changes, whoever changed it, so an open page reads again.

<a id="understand-the-implementation"></a>
## Understand the implementation

`Customize` extends `TypertRemoteService` and resolves the directory with `ctx.get('mcpDirectory')` on each call, so a deployment without the directory still mounts the gateway. A call then fails with `customize/unavailable`; a change the directory refuses fails with `customize/failed` and the directory's own reason as the message. Key values and connector client secrets travel one way only: `read()` reports whether a key is set, never a secret value.

<a id="further-exploration"></a>
## Further Exploration

- [MCP directory](../../mcp/mcp-directory/README.md): the catalog, the stored choices and the model tools.
- [Customize settings page](../client-ui-customize/README.md): the browser side.

<a id="model-experience"></a>
## Model Experience

None, as the package is a Remote gateway for a settings page and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Whole-snapshot reads**: `read()` returns all three lists each time; the lists are short, so there is no paging or partial update.
- **Chrome profiles come from the Host**: `chromeProfiles` and Chrome-bound `addSite`/`setSiteProfile` validate against the Host's `Local State` discovery; a selected Chrome profile must exist locally and cannot be supplied as an arbitrary user-data directory.
