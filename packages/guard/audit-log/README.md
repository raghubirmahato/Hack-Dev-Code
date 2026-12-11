---
description: "Opt-in append-only SHA-256 hash-chained JSONL audit log for tool calls and trust decisions."
kind: "package-reference"
---

# @hackdevcode/dsh-audit-log

## Summary

This opt-in plugin maintains an append-only JSONL audit log under the Hack Dev Code home (`<DSH_HOME>/audit/audit.jsonl`). Every tool call records its tool name, SHA-256 argument hash (never raw arguments), policy decision, approver, and final status; every durable permission or trust change records its scope, subject, decision, and approver. Each row carries a 1-based sequence number (`seq`), the previous row's hash (`prevHash`), and its own SHA-256 hash (`hash`) over canonical JSON so modifying, deleting, or reordering any row is detected offline by `hackdev audit verify [--file <path>]`.

## Use this package

The base bundle mounts `@hackdevcode/dsh-audit-log` disabled by default (`disabled: true`). Enable it in a profile patch to start logging:

```yaml
- id: audit-log
  disabled: false
```

Verify the log from the CLI:

```sh
hackdev audit verify
hackdev audit verify --file /path/to/audit.jsonl
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `filePath` | `<DSH_HOME>/audit/audit.jsonl` | Explicit output path for the append-only JSONL log. |
| `home` | Hack Dev Code home | Test seam overriding the home folder when `filePath` is unset. |

## Model Experience

### Audit log

#### What the model sees

Nothing. The audit log adds no tools, prompts, or messages to model requests.

#### Token effect

Zero.

#### KV Cache effect

Independent. It does not alter request prefixes.

## Known Limitations and Deferred Work

- **Local file integrity only.** Hash chaining detects post-hoc modification, deletion, or reordering of rows after they are written, but an attacker with write access who rewrites the entire file from row 1 with fresh hashes requires an external anchor (such as periodic hash export) to detect total replacement. Deleting the newest rows from the end of the file also leaves a valid chain; only an exported tip hash shows it.
- **A damaged tail stops recording.** When the existing file cannot be read or its last row has no valid `seq` and `hash`, appends are refused and logged instead of starting a new chain mid-file; archive the file to resume.
- **No automatic log rotation.** The file grows monotonically until archived externally.
