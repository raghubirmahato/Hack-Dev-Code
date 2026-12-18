---
description: "Computer-use capability packages for selecting and registering one desktop provider."
kind: "package-group"
---

# packages/computer-use

## Summary

Computer-use providers let models observe and operate a desktop. This group contains the shared registry that prevents multiple providers from being enabled in one composition, the shared CUA implementation and tool surface, and the macOS and Cua Driver native providers. The Computer Use bundle mounts the feature on opt-in profiles, while the experimental Windows .NET provider and installed Cua Driver MCP provider remain under `experimental`.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Choose one provider and mount the shared registration service.

| Package | Role | ctx key |
|---|---|---|
| [`computer-use`](computer-use/README.md) | Exclusive named provider registration | `ctx.computerUse` |
| [`cua`](cua/README.md) | Shared app/window objects, `cua` and `cua_run_code` tools, application consent, and program runtime | Registers `dsh-cua` on `ctx.computerUse` |
| [`cua-macos`](cua-macos/README.md) | macOS native provider backed by the Swift helper | Registers on `ctx.computerUse` |
| [`computer-use-cua-driver-native`](computer-use-cua-driver-native/README.md) | Cua Driver native provider backed by the Rust SDK | Registers `cua-driver-native` on `ctx.computerUse` |

<a id="related-documentation"></a>
## Related documentation

- [Computer use](../../docs/subsystems/computer-use.md) — capability ownership and provider choices.
- [Computer Use bundle](../bundle/cua-bundle/README.md) — enable native CUA and access its permission controls.
- [Experimental packages](../experimental/README.md) — the experimental Windows .NET provider and installed Cua Driver MCP provider.

<a id="dev-note"></a>
## Dev Note

None.
