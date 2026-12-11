---
description: "The working method every agent follows on tasks nobody has solved before: research, first principles, prototypes and persistence instead of declaring them impossible."
kind: "package-reference"
---

# @hackdevcode/dsh-frontier-method

## Summary

Models tend to answer an unprecedented request ("design an aircraft" asked before 1903) with "that is not possible", because nothing in their training shows how. This row adds one fixed system-prompt section that turns such a request into work: reduce it to first principles, research, generate approaches, build the smallest prototype, simulation or calculation that tests the riskiest assumption, iterate, and keep going across turns with a goal. When a requirement truly conflicts with an established law, the agent names the law and keeps working on the closest design that serves the person's goal. It must still report exactly what it verified and never claim a result it has not demonstrated.

## Use this package

The base bundle mounts it at the root, so every agent and subagent reads it right after the persona's work method.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `text` | built-in method | Replacement text for the section; empty keeps the built-in text. |

## Model Experience

### Unprecedented tasks section

#### What the model sees

A `# Unprecedented tasks` section in the system prompt, after the persona and before the tool guidance; the text is `FRONTIER_METHOD_TEXT` in [src/index.ts](src/index.ts).

#### Token effect

About 450 tokens in every system prompt.

#### KV Cache effect

Stable: the text is fixed, so it is part of the cached prefix from the first request.

## Known Limitations and Deferred Work

- **Guidance, not capability.** The section changes how the agent approaches a task; whether it succeeds still depends on the model, its tools and the time it is given. A long task does best as a goal (`/goal`) or a `hackdev` mission.
