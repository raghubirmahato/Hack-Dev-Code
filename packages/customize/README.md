---
description: "Package map for the Customize settings area: host gateway and browser UI for skills, connectors, MCP servers, and App Control."
kind: "package-group"
---

# customize/ — Customize settings area

## Summary

The `customize/` group provides the **Settings → Customize** experience for managing directory skills, OAuth connectors, website sessions, MCP servers, and App Control. The host service bridges the Settings Remote API to `@hackdevcode/dsh-mcp-directory`, and the client UI renders the searchable tabbed pages.

## Table of Contents

- [Packages](#packages)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`customize/`](customize/README.md) | Remote gateway forwarding Customize settings reads and updates to `mcpDirectory` | Remote `customize` |
| [`client-ui-customize/`](client-ui-customize/README.md) | Settings → Customize tabs for skills, connectors, MCP servers, and App Control | — |

<a id="dev-note"></a>
## Dev Note

None.
