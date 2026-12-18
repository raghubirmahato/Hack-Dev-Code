---
description: "Customize section of Web Settings: pages for skills, connectors, MCP servers and App Control."
kind: "package-reference"
---

# @hackdevcode/dsh-client-ui-customize

## Summary

**Customize** section of Settings has four pages. **Skills** shows built-in skills and installs or removes directory skills. **Connectors** chooses a Chrome profile or the dedicated isolated profile and signs in to a website from a pasted link, connects a service, or adds a connector by MCP address. **MCP servers** turns directory servers on and off, stores keys and folders, and adds your own server from a command or address. **App Control** lists installed apps and connects one with a click so the agent operates it through a generated MCP server. The plugin marketplace is on the Plugins page under **Discover**.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The Web bundle mounts the section; it appears in Settings between Tools and Models:

```yaml
- id: ui-customize
  name: '@hackdevcode/dsh-client-ui-customize'
```

- **Skills**: each card shows the skill's license and whether it is installed. A skill installed by hand shows as *Installed separately* and is left alone.
- **Connectors**: **Connect** opens the service's sign-in page in a new browser window; a connector that is added but not signed in offers **Sign in** again and sends its stored address and name with the sign-in request. **Add a connector by address** takes a name and an MCP address, plus an optional collapsed **Use your own OAuth client** section for a pre-registered Client ID and password-masked Client secret. A rejected add keeps every typed field, including the Client secret, until the Host accepts it; on success the fields clear and the Client secret is never shown back.
- **Website sessions**: the browser profile picker loads the Host's Chrome profiles with avatar initials, name, account email, a Running tag and a source label, plus an explicit **Dedicated isolated profile** choice. Nothing is preselected: **Open sign-in** stays disabled until a profile is chosen and a link is entered, and submitting without one shows an in-place validation message. **Refresh profiles** asks the Host to read `Local State` again; if the chosen profile disappears, the picker clears it and explains why. Loading, empty, host-note and error states stay visible in the card with a retry action. Each kept site shows its bound profile or **Dedicated isolated profile** and a profile selector to change the binding through `setSiteProfile`. A rejected add keeps the pasted link.
- **App Control**: the installed apps load once into a plugin-scoped cache, stay visible during refresh or failure, and follow the page's ranked search box with incremental pagination. **Connect** connects with one click, reading the app's command line and interfaces without opening it, and an agent session then builds and tests the app's own operations and guide; a card shows how the app is controlled (command line, command line and windows, or windows), its tested operations, problems agents reported and a newer installed version, the builder's progress with **Open session** (which opens that session and closes Settings), and **Update** when an agent should fix problems, re-check after an update or build the tools; **Check again** asks whether to read only those again or also open the app once to map its main window, and **Disconnect** confirms removal (warning when a recorded playbook would be deleted). A connected app shows its health status (Ready, Limited, Unavailable, Checking, or Off), what it offers (command lines, automation interfaces, file types, mapped controls), localized check statuses with expandable details and probe/accessibility diagnostics, its tool group and skill, and a copyable MCP server file path; in-flight work shows inline on each card.
- **MCP servers**: the switch turns a server on or off. A server that needs keys or folders shows fields for the ones still missing; **Save** stores them. **Add your own server** reads an `https` address as a remote server and anything else as a command line, keeping quoted words together; a rejected add keeps the typed name and command.

Names become ids: lowercase letters, digits and dashes, starting with a letter, at most 32 characters.

The search box narrows Skills, Connectors and MCP servers by id, name or title, and description following the Client search rule: case, width and diacritic folding, every space-separated term, contiguous description matches, fuzzy name matches from a word start, and results ranked name prefix, name substring, fuzzy name, then description substring.

<a id="understand-the-implementation"></a>
## Understand the implementation

The plugin registers one `settings.section` contribution (id `customize`, order 12) and hands the component a face over `ctx.remote.customize` plus a plugin-scoped App Control cache/activity store that survives tab switches and Settings close/reopen. Visited tabs stay mounted while hidden, requests guard against out-of-order responses with monotonic request ids, and refused calls preserve their Host error code while distinguishing read retries from mutation retries. Typed key values stay in the component until **Save** and are cleared once stored; the Host never sends them back.

<a id="further-exploration"></a>
## Further Exploration

- [Customize gateway](../customize/README.md): the Remote this page calls.
- [MCP directory](../../mcp/mcp-directory/README.md): the catalog behind the four pages.

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side settings page that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **English only**: the section ships an English dictionary; a language pack can add others.
