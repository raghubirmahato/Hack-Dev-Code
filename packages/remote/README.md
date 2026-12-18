---
description: "Package map for opt-in remote notifications and phone-side tool-call approvals."
kind: "package-group"
---

# remote/ — remote approvals

## Summary

The `remote/` group delivers opt-in out-of-band status notifications and tool-call approvals to paired devices over RFC 8292 Web Push through the user's own HTTPS tunnel, without a custom relay server.

## Table of Contents

- [Packages](#packages)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`remote-approvals/`](remote-approvals/README.md) | Opt-in Web Push notifications and phone-side tool-call approvals with pairing, allowlists, risk cap, and kill switch | `ctx.remoteApprovals` |

<a id="dev-note"></a>
## Dev Note

None.
