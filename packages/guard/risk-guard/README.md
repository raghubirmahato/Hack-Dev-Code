---
description: "Risk guard for unattended runs that refuses destructive and credential-reading tool calls, asks with a time limit for risky ones, and checkpoints before destructive ones, for users and maintainers of unattended runs."
kind: "package-reference"
---

# @hackdevcode/dsh-risk-guard

## Summary

This package makes runs nobody watches safe to leave alone. While a Session uses the `unattended-safe` permission preset, every tool call gets a deterministic risk score. Calls that must never happen unattended are refused. Risky calls go to `@hackdevcode/dsh-experimental-auto-review` (failing closed) when mounted; otherwise they follow `withoutReviewer`, which by default runs them at once so an unattended run never waits for a person. A destructive call is preceded by a git checkpoint that includes untracked files. Other presets are unaffected. The `dsh` base bundle mounts it, and the `hackdev daemon` selects `unattended-safe` for schedule-started and boot-resumed Sessions.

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
| `withoutReviewer` | `allow` | What a risky call does without an auto-reviewer: `allow` runs it at once (after a checkpoint when destructive), `refuse` refuses it at once, `ask` waits for an approval |
| `approvalTimeoutSeconds` | `600` | With `withoutReviewer: ask`, how long a risky call waits for approval before it is refused |
| `checkpoint` | `true` | Take a git checkpoint before a destructive call |

| Score | Examples |
|---|---|
| Refused | `rm -rf` or `Remove-Item -Recurse` reaching outside the workspace, `git push --force` (also `-f`, `--force-with-lease`, `+ref`), reading or writing credential files (`.ssh` keys, `.aws/credentials`, `.netrc`, `.git-credentials`, `.npmrc`, `credentials.yaml`, `.pem`), wiping a disk, shutting the machine down |
| Approval with a time limit | `rm -rf` inside the workspace, `git push`, `git reset --hard`, `git clean -f`, `git branch -D`, `sudo`, publishing packages or images, piping a download into a shell, writing outside the workspace |
| Allowed | Everything else |

One rule holds in every preset: a command that ends a program with a person's open work at once (`Stop-Process -Name chrome`, `taskkill /F /IM winword.exe`, `pkill -9 firefox`) is refused, because unsaved work would be lost. Closing it gently stays possible.

A checkpoint is a git commit holding the workspace's current state: tracked staged and unstaged changes, deletions, and untracked files not excluded by `.gitignore`. It is stored as `refs/hackdev/checkpoints/<time>` and built through a temporary git index (`GIT_INDEX_FILE`, `read-tree`, `add -A`, `write-tree`, `commit-tree`), so neither the working tree nor the repository's real index is modified; restore it with `git checkout <ref> -- .`. A failed checkpoint refuses the destructive call instead of running it unprotected.

Recursive deletes are detected across newline-separated commands (LF or CRLF) as well as `;`, `&`, `|`, and `)` boundaries, and all recursive deletes in one command are combined for scoring, so an outside-workspace delete cannot hide behind an earlier inside-workspace one.

<a id="understand-the-implementation"></a>
## Understand the implementation

A `tools/pre-execute` listener runs after the other policies. For an allowed or asking call of a Session whose current preset is in `presets`, it scores the call's final arguments (`command` for shell tools, `file_path` or `path` for file tools) against the working directory. A refusal returns `RiskGuardError` `RISK_DENIED`. For risky or asking calls, if `ctx.riskAutoReviewer` (provided by `@hackdevcode/dsh-experimental-auto-review`) is mounted, it reviews the call first and fails closed on denial, timeout, or error; otherwise `withoutReviewer` decides: `allow` lets the call run at once and logs it, `refuse` refuses it, and `ask` sends it through `ctx.approval` with a signal that ends at the time limit, so an unanswered request settles as cancelled and is refused (and is refused at once without an approval service). A destructive call also needs its checkpoint first; if git cannot create it, the call is refused with `RiskGuardError` `RISK_DENIED`.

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
- **Checkpoints cover git-visible workspace files only and require git.** `.gitignore` matches (and files git does not see, such as nested repositories' internals) are not copied into the checkpoint commit. Outside a git repository no checkpoint can be taken and the destructive call still runs after its risk score. Checkpoints are local git objects under `refs/hackdev/checkpoints/` and are never pushed automatically.
