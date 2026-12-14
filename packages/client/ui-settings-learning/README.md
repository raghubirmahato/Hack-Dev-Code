# `@hackdevcode/dsh-client-ui-settings-learning`

## Summary

Adds a **Learning** page in Settings backed by the `learning` Host Remote. Lists open known pitfalls from `feedback-miner` and stored procedural playbooks from `memory-store`, letting the person resolve or dismiss pitfalls and delete playbooks.

## Key behaviors

- **Host Remote (`learning`)**: exposes `list`, `resolveProposal`, `dismissProposal`, and `deletePlaybook` over optional `ctx.feedbackMiner` and `ctx.memoryStore` services, classified owner-only for Live Share.
- **Settings page (`settings.section`, id `learning`)**: renders open known pitfalls (title, domain, summary, evidence count, recent excerpts, **Resolve** and **Dismiss** buttons) and stored playbooks (name, domain, trigger, steps, outcome counts, **Delete** button).

## Model Experience

### Learning Settings management

#### What the model sees

This package adds no direct tools, system-prompt sections, or messages. When the person resolves or dismisses an open known pitfall or deletes a stored playbook in Settings, `dsh-feedback-miner` and `dsh-memory-store` omit that entry from future Sessions' known-pitfalls and memory-digest sections.

#### Token effect

Zero direct tokens; resolving open pitfalls or deleting unused playbooks reduces the size of future Sessions' known-pitfalls and memory-digest prompt sections.

#### KV Cache effect

None on active Sessions; `dsh-feedback-miner` and `dsh-memory-store` keep each Session's digest fixed once started, so changes take effect cleanly on later Sessions without invalidating active prompt caches.

## Known Limitations and Deferred Work

- **Manual refresh for concurrent changes** — changes made by an agent mid-Session appear after reopening Settings or clicking Refresh rather than streaming live.
- **No inline playbook editing** — playbooks can be inspected and deleted; editing steps directly in Settings is deferred.
