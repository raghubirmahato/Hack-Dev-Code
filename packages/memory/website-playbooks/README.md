# `@hackdevcode/dsh-website-playbooks`

## Summary

Self-improving per-domain website playbooks built on `@hackdevcode/dsh-memory-store` (E1), `@hackdevcode/dsh-feedback-miner` (E2), and `@hackdevcode/dsh-self-improve` (E3), paired with a one-click React acceptance card (`PlaybookProposalCard`).

## Key behaviors

- **SQLite-backed playbooks**: persists normalized per-domain playbooks (`website:<domain>`) in `ctx.memoryStore` so they survive restarts and surface in `memory_recall` and Session digests.
- **Failure-to-proposal mining**: `recordSiteOutcome` updates playbook success/failure counts and routes site failures into `ctx.feedbackMiner` to produce pending proposals with evidence and candidate step updates.
- **One-click eval-gated accept & automatic rollback**: `acceptProposal` runs candidate playbook changes through `ctx.selfImprove.evaluateDataMutation`, committing the new version and approving the E2 proposal only when evals pass with zero regressions, or automatically restoring the prior snapshot on regression.
- **One-click Client UI**: `PlaybookProposalCard` (`./client`) renders domain, evidence snippets, current vs proposed steps, and a single-click `Accept change` button with inline applied and rolled-back feedback.

## Model Experience

Indirectly, through `dsh-memory-store`, whose Session digest and `memory_recall` results list the `website:<domain>` playbooks this package keeps.

#### KV Cache effect

Independent of its own: playbook changes reach the model only in the memory digest of later Sessions, which is fixed when each Session starts.

## Known Limitations and Deferred Work

- **Card not mounted** — `PlaybookProposalCard` is exported from `./client` but no bundle mounts it yet, so proposals are accepted through the service.
- **Default check is structural** — unless the caller passes an `evalRunner`, `acceptProposal` validates the candidate steps' structure rather than running them against the site, so a well-formed but wrong playbook passes.
- **Domain keys** — playbooks are keyed by normalized domain, so different sites on one domain share a playbook.
