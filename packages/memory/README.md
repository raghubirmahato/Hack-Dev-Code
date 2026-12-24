---
description: "Package map for local episodic memory, feedback mining, sandboxed self-improvement, and website playbooks."
kind: "package-group"
---

# memory/ — persistent memory and learning

## Summary

The `memory/` group keeps durable knowledge across conversations in local SQLite storage: episodic facts and procedural playbooks (`memory-store`), recurring failure detection (`feedback-miner`), opt-in worktree-isolated self-improvement with eval gating (`self-improve`), and one-click website playbook proposals (`website-playbooks`).

## Table of Contents

- [Packages](#packages)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`memory-store/`](memory-store/README.md) | SQLite FTS5 episodic memory and procedural playbooks with fixed per-Session digest | `ctx.memoryStore` |
| [`brain/`](brain/README.md) | Studies books, pages and videos for good, links their concepts, and recalls what a request brings to mind | registers on `ctx.tools` |
| [`feedback-miner/`](feedback-miner/README.md) | Mines negative feedback, undos, and repeated tool errors into known pitfalls | `ctx.feedbackMiner` |
| [`self-improve/`](self-improve/README.md) | Opt-in sandboxed self-improvement runner with eval gates and rollback | `ctx.selfImprove` |
| [`website-playbooks/`](website-playbooks/README.md) | Opt-in one-click website playbook proposal workflow and Web card | `ctx.websitePlaybooks` |

<a id="dev-note"></a>
## Dev Note

None.
