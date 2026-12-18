---
description: "Host-side secret redaction that keeps API keys, tokens and private keys out of cloud model requests and telemetry, for users and maintainers choosing, configuring, or debugging the plugin."
kind: "package-reference"
---

# @hackdevcode/dsh-secret-redaction

## Summary

This package keeps secrets in a conversation (pasted API keys, tokens, private keys, and secret-named environment variable values) from leaving the Host. Before a cloud model request, each secret is replaced with a stable placeholder such as `[secret:github-token:1a2b3c4d]`; the session log keeps what the person typed. Tools receive the real value back on the Host, and tool results, errors, telemetry and other echoed content are redacted again before they persist or return to the model. The `dsh` base bundle enables it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The base bundle mounts it with the defaults. Name your local providers so their requests go unredacted:

```yaml
- name: '@hackdevcode/dsh-secret-redaction'
  config:
    localProviders: [ollama]
    envNames: ['*_API_KEY', '*_TOKEN', '*_SECRET', '*_PASSWORD']
    fillToolArguments: true
```

| Field | Default | Meaning |
|---|---|---|
| `localProviders` | `[]` | Provider ids on this machine whose requests are sent unchanged |
| `envNames` | `*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD` | Environment variable name patterns whose values (12 characters or more) are secrets wherever they appear |
| `fillToolArguments` | `true` | Put the real value back into tool call arguments that carry a placeholder |

Recognised shapes: PEM private keys, `sk-` API keys (OpenAI, Anthropic, DeepSeek style), GitHub and GitLab tokens, AWS access key ids, Slack tokens, and Google API keys.

<a id="understand-the-implementation"></a>
## Understand the implementation

Five listeners share one `SecretRedactor`:

- `llm/outbound` (the last step before an adapter call, after file, image and tool-update projection) returns a redacted copy of `messages` and `system` for every provider not in `localProviders`. Placeholders are the secret's label and the start of its SHA-256, so the same secret gets the same placeholder every time and the provider's prompt cache keeps hitting.
- `tools/pre-execute` replaces placeholders this process made with their values through `updatedArguments`, which the tool pipeline checks against the tool's schema. The pipeline's note to the model about the changed arguments omits their values.
- `tools/execute` wraps dispatch only to redact deferred contexts registered by the tool. `tools/sanitize-result` redacts the finalized result's content, error message and error metadata, value, metadata, and additional contexts back into placeholders before the pipeline freezes it or persists it, so echo through renders, `presentationMeta`, `finalizeContent`, or raw arguments cannot write plaintext into the session log.
- `session-telemetry/record` redacts each exported record.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The shared patterns, the redactor, and the five listeners |

<a id="model-experience"></a>
## Model Experience

### Redacted secrets

#### What the model sees

A secret in any message or the system prompt arrives as a placeholder, and passing a placeholder to a tool works as if the secret had been passed.

##### Placeholder

```markdown
[secret:<label>:<8 hex digits>]
```

#### Token effect

A placeholder is usually shorter than the secret it replaces.

#### KV Cache effect

Placeholders are stable, so a redacted request prefix stays the same from one request to the next.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Detection is by shape and by environment variable.** A secret with no recognised shape that is not in a matching environment variable passes through.
- **Placeholders are process-local.** After a restart, a placeholder from an earlier process is filled back in only once the same secret is seen again.
- **Only messages, the system prompt, and tool results are redacted.** Tool schemas and descriptions, which come from code and configuration, are sent as they are.
