---
description: "Choose JSONL or SQLite as the Session store for every process on a Hack Dev Code home, switch with a backup, and export SQLite Sessions to JSONL."
kind: "package-library"
---

# @hackdevcode/dsh-session-store-switch

## Summary

A home keeps its Sessions either as JSONL logs (the shipped default) or in the SQLite database of [`dsh-session-persistence-sqlite`](../session-persistence-sqlite/README.md). This library records that choice in one file, `config/session-store-switch/store.json` under the home, which every bundle (`base`, `sdk-minimal`, `cua-mcp`) reads at boot through the boot-provided `dshSessionStore()` accessor. Because all of them read the same file, two processes on one home never write the same Sessions folder in different formats. It also moves a home between the stores and exports SQLite Sessions back to JSONL, so the switch can always be undone. It is a library, not a Cordis plugin.

## Use this package

From the command line:

```sh
hackdev sessions store                 # print the current store and the choice file
hackdev sessions store sqlite          # back up the Sessions folder, then use SQLite
hackdev sessions store jsonl           # export every Session to JSONL, then use JSONL again
hackdev sessions export-jsonl <dir>    # copy every SQLite Session to JSONL in a new folder
```

Close every Hack Dev Code window and process on the home before switching: a running process keeps the store it booted with until it restarts.

- **To SQLite.** The Sessions folder is copied to `backup/session-store-switch/sessions-jsonl-<time>`, then the choice is recorded. The SQLite provider imports each JSONL history the first time it opens it and leaves the JSONL files in place.
- **To JSONL.** Every Session is exported to a sibling folder. If any Session fails, the export is removed, nothing else changes, and the command lists the failures. Otherwise the SQLite Sessions folder moves to `backup/session-store-switch/sessions-sqlite-<time>`, the export takes its place, and the choice is recorded.
- **A bad choice file** (not JSON, or a store other than `jsonl` or `sqlite`) stops boot with `SESSION_STORE_INVALID` instead of guessing, because a guess could start a second format. Fix or delete the file; a missing file means JSONL.

From code: `readSessionStore()`, `writeSessionStore()`, `switchSessionStore()`, `exportSessionsToJsonl()`, and `copySessions(from, to)`, which copies every Session between two mounted providers with its header, inherited-prefix length and events. The target must copy fork history rather than share it, as JSONL does.

## Model Experience

None, as the choice decides where Sessions are stored, not the events a Session holds or replays to the model.

#### KV Cache effect

Independent: both stores replay the same events in the same order, so a switch leaves request prefixes unchanged.

## Known Limitations and Deferred Work

- The JSONL-only opt-in cleanups (attachments, and checkpoints of deleted Sessions) refuse to run on a SQLite home and delete nothing, because they find Sessions by their log files.
- The switch does not detect a process that is still running on the home; on Windows a running process usually makes the move to JSONL fail on a locked file, and nothing changes.
