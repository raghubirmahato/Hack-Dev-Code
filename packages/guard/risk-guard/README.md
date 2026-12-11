---
description: "Risk guard for unattended runs that refuses destructive and credential-reading tool calls, asks with a time limit for risky ones, and checkpoints before destructive ones, for users and maintainers of unattended runs."
kind: "package-reference"
---

# @hackdevcode/dsh-risk-guard

## Summary

This package makes runs nobody watches safe to leave alone. While a Session uses the `unattended-safe` permission preset, every tool call gets a deterministic risk score. Calls that must never happen unattended are refused. Risky or asking calls are routed to `@hackdevcode/dsh-experimental-auto-review` (failing closed) when mounted, or otherwise wait for your approval in the app up to a time limit and are refused when it passes. A destructive call is preceded by a git checkpoint of the workspace. Sessions under other presets are not affected. The `dsh` base bundle mounts it and adds the preset, and the `hackdev daemon` Web Host selects `unattended-safe` automatically for schedule-started and boot-resumed Sessions while leaving interactive Sessions on their default preset.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Pick **Unattended Safe** in the composer's permission menu, or set `defaultPreset: unattended-safe` on the `permission` row. The preset gives full read and write access with approval on ask; this guard adds the scoring and is the preset's only limit.

| Field | Default | Meaning |
|---|---|---|
| `presets` | `['unattended-safe']` | Permission presets under which the guard acts |
| `approvalTimeoutSeconds` | `600` | How long a risky call waits for approval before it is refused |
| `checkpoint` | `true` | Take a git checkpoint before a destructive call |

| Score | Examples |
|---|---|
| Refused | `rm -rf` or `Remove-Item -Recurse` reaching outside the workspace, `git push --force` (also `-f`, `--force-with-lease`, `+ref`), reading or writing credential files (`.ssh` keys, `.aws/credentials`, `.netrc`, `.git-credentials`, `.npmrc`, `credentials.yaml`, `.pem`), wiping a disk, shutting the machine down |
| Approval with a time limit | `rm -rf` inside the workspace, `git push`, `git reset --hard`, `git clean -f`, `git branch -D`, `sudo`, publishing packages or images, piping a download into a shell, writing outside the workspace |
| Allowed | Everything else |

A checkpoint is the workspace's state, uncommitted changes included, stored as `refs/hackdev/checkpoints/<time>` without touching the working tree; restore it with `git checkout <ref> -- .`.

<a id="understand-the-implementation"></a>
## Understand the implementation

A `tools/pre-execute` listener runs after the other policies. For an allowed or asking call of a Session whose current preset is in `presets`, it scores the call's final arguments (`command` for shell tools, `file_path` or `path` for file tools) against the working directory. A refusal returns `RiskGuardError` `RISK_DENIED`. For risky or asking calls, if `ctx.riskAutoReviewer` (provided by `@hackdevcode/dsh-experimental-auto-review`) is mounted, it reviews the call first and fails closed on denial, timeout, or error; otherwise a risky call goes through `ctx.approval` with a signal that ends at the time limit, so an unanswered request settles as cancelled and is refused. Without an approval service or auto-reviewer, risky calls are refused.

| File | Role |
|---|---|
| [`src/risk.ts`](src/risk.ts) | The deterministic score |
| [`src/index.ts`](src/index.ts) | The plugin and `gitCheckpoint` |

<a id="model-experience"></a>
## Model Experience

### Refused calls

#### What the model sees

A refused call fails with one message naming the reason.

##### Refusal

```markdown
Error: <tool> was refused in an unattended run: <reason>. Choose a safer way, or leave this step for the user.
```

#### Token effect

One short error per refused call.

#### KV Cache effect

Append-only, like any tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shell commands are read as text.** A command built at run time (variables, scripts written then run, aliases) can hide what it does; the score is a conservative filter, not a sandbox, and the preset runs with full access, so a command that hides what it does is not stopped. Set the preset's sandbox to `workspace-write` on the `permission` row to add a filesystem boundary back.
