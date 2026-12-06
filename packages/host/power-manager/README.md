---
description: "Power manager that keeps the machine awake while agents run and reports waking from sleep, for users and maintainers of unattended runs."
kind: "package-reference"
---

# @hackdevcode/dsh-power-manager

## Summary

This package keeps the machine from sleeping while any agent runs, and tells the Host when the machine wakes, so an overnight goal or schedule is not cut off by sleep and catches up right after it. The wake lock is a small child process held by the platform's own tool, and it ends by itself when the Host process ends, so a crash never leaves the machine awake. The Web profile enables it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The Web app bundle mounts it. Options:

| Field | Default | Meaning |
|---|---|---|
| `keepAwake` | `true` | Hold a wake lock while any agent is running |
| `wakeCheckSeconds` | `30` | Seconds between wake checks; a gap longer than twice this plus 60 seconds counts as a sleep |

After a sleep it emits `power/resumed` with how long the Host was held. The schedule service then delivers what fell due at once, and the MCP manager reconnects servers that were waiting out a backoff or had given up.

<a id="understand-the-implementation"></a>
## Understand the implementation

`agent/status` running and idle transitions add and remove holders of one reference-counted `WakeLock`; the first holder starts the lock process and the last stops it. The lock process is:

| Platform | Process |
|---|---|
| Windows | PowerShell calling `SetThreadExecutionState(ES_CONTINUOUS \| ES_SYSTEM_REQUIRED)`, then waiting while the Host's process exists |
| Linux | `systemd-inhibit --what=sleep:idle` around a shell loop that waits while the Host's process exists |
| macOS | `caffeinate -i -w <Host pid>` |

Wake detection compares wall-clock time between interval ticks, which a sleep holds back.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The lock commands, `WakeLock`, and the plugin |

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The display may still turn off.** The lock keeps the system awake, not the screen.
- **A lid close or a forced sleep wins.** Some machines sleep on lid close whatever a wake lock says; the wake check then reports it.
- **Linux needs systemd.** Without `systemd-inhibit`, the lock fails with a logged warning and the run continues.
