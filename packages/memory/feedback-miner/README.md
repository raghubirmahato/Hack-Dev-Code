# `@hackdevcode/dsh-feedback-miner`

Mines thumbs-down message feedback, undo/fork turn reversals, and clusters of recurring tool errors into persisted SQLite proposal cards with structured evidence for human approval or rejection.

## Key behaviors

- **Lazy `node:sqlite`**: opens SQLite on first signal ingest or proposal query.
- **Three signal channels**: ingests `thumbs-down`, `undo-fork`, and `tool-error` both via direct `ctx.feedbackMiner` methods and via optional Cordis event listeners (`tools/result`, `feedback/committed`, and `session/event`).
- **Noise-free error clustering**: normalizes volatile IDs/paths/numbers into `(tool, normalizedSignature)` fingerprints and waits until `minErrorClusterSize` (default `2`) matching errors occur before raising one deduplicated proposal card carrying all clustered evidence.
- **Human review lifecycle**: exposes `listProposals`, `getProposal`, `approveProposal`, and `rejectProposal`, persisting decisions and notes across restarts.
