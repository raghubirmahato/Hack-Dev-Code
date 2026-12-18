---
description: "Package map for the Hack Dev Code mission pipeline, swarm and roundtable tools, worktree orchestration, and Web result cards."
kind: "package-group"
---

# hackdev/ — multi-agent missions, swarm, and roundtable

## Summary

The `hackdev/` group implements Hack Dev Code's structured multi-agent workflows: the `hackdev` mission pipeline with specialist builders and review gates, `hackdev_swarm` parallel teams on a shared board, `hackdev_roundtable` structured debates, host-managed builder worktrees, and the Web UI run card.

## Table of Contents

- [Packages](#packages)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`tool-hackdev/`](tool-hackdev/README.md) | `hackdev`, `hackdev_review`, `hackdev_swarm`, and `hackdev_roundtable` tools and mission orchestrator | registers on `ctx.tools` |
| [`hackdev-worktree/`](hackdev-worktree/README.md) | Host-managed Git worktree creation and sequential merge for mission and swarm builders | — |
| [`client-ui-hackdev/`](client-ui-hackdev/README.md) | Web UI run cards for Hack Dev Code missions, swarms, and roundtables | — |

<a id="dev-note"></a>
## Dev Note

None.
