---
description: "Linux sudo for agent shells: the password saved in Settings reaches sudo through an askpass helper, never the model."
kind: "package-reference"
---

# @hackdevcode/dsh-shell-sudo

## Summary

On Linux, commands that need root ask for the person's password, and an agent's shell has no terminal to type it in. This plugin lets the person save their sudo password once, in **Settings → General → Linux sudo password**. sudo checks the password before it is saved, and it stays in the credential store. From then on `sudo` in every model shell call gets it without a prompt. The password is handed only to sudo itself, through an askpass helper, so it never appears in a prompt, a command line, an environment variable, a file or the transcript.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts `dsh-shell-sudo` on Linux Hosts only, beside the credential store; `dsh-tool-bash` asks it for each call's environment through `ctx.get('shellSudo')`. The Settings row (in `dsh-client-ui-settings-general`) appears while the Host serves the `shellSudo` remote service, so it shows on Linux Hosts only.

- `status()` returns the state (`ready`, `unconfigured`, `rejected` or `no-sudo`) and the login name sudo authenticates.
- `save(password)` runs `sudo -k -A -- true` with the candidate password and saves it only when sudo accepts it. A refusal says why: wrong password, user not allowed to use sudo, or another sudo error.
- `check()` asks sudo about the saved password again, for example after it was changed on the machine.
- `forget()` forgets the password.
- `environment()` returns the variables a shell call needs (`PATH` with the wrapper's folder first, and `SUDO_ASKPASS`), or nothing while no working password is saved.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `passwordEnv` | `HACKDEV_SUDO_PASSWORD` | Credential reference the password is stored under. |
| `sudoPath` | the first `sudo` on `PATH` | Test seam: the sudo program. |
| `runtimeRoot` | the system temporary folder | Test seam: where the private runtime folder is made. |
| `procRoot` | `/proc` | Test seam: where parent processes are read. |

<a id="understand-the-implementation"></a>
## Understand the implementation

- **The runtime folder.** On first use the plugin makes a folder only this user can open (`hdc-sudo-*` in the temporary folder). It holds three files and a socket:
  - `sudo`, a wrapper that runs the real sudo with `-A`; options that already choose how a password is read (`-A`, `-S`, `-n`) pass through unchanged.
  - `askpass`, the program sudo runs for the password.
  - `askpass.cjs`, the Node client `askpass` starts with this Host's own runtime.
  - `askpass.sock`, the socket the Host answers on.
  - The folder is deleted when the plugin stops.
- **Who gets the password.** The client sends its parent process id. The Host answers only when that parent is named `sudo`, runs with effective user id 0 and was started by this user, which only a real sudo asking for a password can be.
- **A refused password.** If the same sudo invocation (process id and start time) asks a second time, sudo refused the password. The Host answers no from then on and marks the state `rejected`, so a password changed on the machine costs one failed attempt instead of locking the account. A password saved or checked again clears that.
- **Checks.** `save` and `check` run sudo with a one-time id in `HDC_SUDO_CHECK`. The helper passes the id along, and the Host answers that check once with the candidate password, so a wrong one is tried a single time.

| File | Contents |
|---|---|
| [src/index.ts](src/index.ts) | The `shellSudo` service: runtime folder, askpass socket, checks, system prompt section |
| [src/types.ts](src/types.ts) | The status and check-result shapes the Settings row reads |

## Model Experience

### sudo section

#### What the model sees

A `policy:shell-sudo` system prompt section after the bash tool's, headed `# sudo`, in one of three forms:

- **Saved.** `sudo` works without a prompt; run root commands with plain `sudo`. The model never sees the password and must not ask for, print or store it. Sandboxed commands cannot use sudo.
- **Not saved.** A command that needs sudo fails; give the person the exact command, or point them to the Settings row. Never ask for the password in the chat.
- **Refused.** sudo refused the saved password; the model tells the person to save the right one.

The section is omitted when the machine has no sudo.

#### Token effect

About 90 to 120 tokens on every request of a Linux Host with sudo installed.

#### KV Cache effect

The section changes only when the saved state changes (saved, removed, refused), so the cached prefix holds between those events.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Same-user programs.** Any program running as this user, an agent's command included, can start its own sudo with a helper of its choice and so obtain the password. Saving it grants agents root, and the check above keeps it out of transcripts and files rather than away from a determined program.
- **Stored like API keys.** The password is kept in the credential store's private file, readable only by this user, as provider API keys are.
- **Classic sudo.** The helper relies on sudo's `-A` askpass support and on `/proc`; a `sudo` replacement without askpass gets no password.
- **Bash only.** Only the bash tool's calls get the wrapper; other ways of running commands (a terminal the person opens, MCP servers) do not.
- **Sandboxed commands.** sudo cannot raise privileges inside the sandbox, so a command that needs root has to run with full access.
