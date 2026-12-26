# `@hackdevcode/dsh-client-ui-settings-learning`

## Summary

Adds a **Learning** page in Settings backed by the `learning` Host Remote. It makes the self-improvement loop transparent: open known pitfalls from `feedback-miner`, bounded cross-domain experience metrics, learned Live voice preferences, stored/self-healed procedural playbooks with version history and fallback anchors from `website-playbooks` and `memory-store`, and pending website playbook proposals. From the page the person can resolve or dismiss pitfalls, inspect website playbook history, approve proposals through the staged eval gate, roll back a website playbook, delete playbooks from either store, forget learned voice preference values, see and forget what is remembered about them, and take everything learned to another computer.

## Key behaviors

- **Host Remote (`learning`)**: exposes `list`, `resolveProposal`, `dismissProposal`, `deletePlaybook`, `inspectPlaybook`, `approvePlaybookProposal`, `rollbackPlaybook`, `deleteVoicePreference`, `forgetFact`, `saveAll` and `bringIn` over optional `ctx.feedbackMiner`, `ctx.memoryStore`, `ctx.websitePlaybooks` and `ctx.brain` services, classified owner-only for Live Share. `list` reads each source independently and contains failures per section in `errors` (`source`, `action`, original `code`, `message`) instead of failing the whole call. It composes published website playbooks first and then plain `memory-store` playbooks (excluding `website:`-prefixed rows owned by `website-playbooks`), each view tagged with `source: 'website' | 'memory'`; it also composes metrics cards, learned voice preferences, pending website proposals, versioned insights (version, confidence, latency, step selectors/fallbacks, latest version source), and availability flags. Missing website playbook, proposal, version, feedback proposal, or memory playbook records map to `learning/not-found`; every other backing-store failure from feedback, memory, or website actions maps to `learning/action-failed` with the original action and code.
- **Keeping and moving what was learned**: `saveAll` writes facts, lessons and studied sources with their notes to `hack-dev-code-learning-YYYY-MM-DD.json` in the Downloads folder of the Host's user, readable by that user only and not encrypted. `bringIn` reads such a file from a path on the Host's machine and adds what is not known there; nothing that is there is lost.
- **Settings page (`settings.section`, id `learning`)**: renders **What it remembers about you** with **Forget** for each fact (at most 100, preferences first), the card for saving to and bringing in a file, an **Experience metrics** card grid (key dimensions, attempts/outcomes/success rate, p50/p95 latency, retries/takeovers/aborts/corrections, token cost, last error) with explicit unavailable and empty states; **Live voice preferences** with family, value, evidence count, confidence, latest correction sample and **Forget**; **Known pitfalls** with domain, summary, evidence count, recent excerpts, and **Resolve** / **Dismiss** actions; **Playbook changes** with pending proposals, rationale, proposed steps and fallback anchors, and **Approve** buttons; and **Stored playbooks** with source label, name, domain, version, confidence, outcome counts, latency, step details, per-step fallback anchors, **Inspect** and **Rollback** only for `website-playbooks` rows (version 1 or busy disables Rollback), and **Delete** with inline confirmation for either source.
- **Lazy loading and recovery**: the page sends no `learning/list` request until the Learning section first mounts; concurrent loads share one in-flight request, and `connection/reset` reloads only after the section was opened. A failed load renders a dedicated error state with **Retry** instead of empty cards; a per-section list failure renders an inline error in the affected card while healthy cards keep their data; every Remote action exposes per-item busy/disabled state, applies list updates after success, and shows action failures in a localized alert with **Reload**. Approval outcomes that evaluation rolls back surface the Host reason inline and through the alert while leaving the proposal pending for re-inspection.
- **Typed English localization**: every string lives in the typed `settings.learning` dictionary (`src/client/locales.ts` and `locale/en.json` kept in sync).

## Model Experience

### Learning Settings management

#### What the model sees

This package adds no direct tools, system-prompt sections, or messages. Experience metrics, voice preferences, and playbook insights are views over Host RSI state. When the person resolves or dismisses an open known pitfall, accepts or rejects a playbook change, rolls back a playbook, deletes a stored playbook, or forgets a voice preference, the corresponding `dsh-feedback-miner`, `dsh-memory-store`, and `dsh-website-playbooks` records change what future Sessions' known-pitfalls, memory-digest, or Live talk voice-preference sections contain.

#### Token effect

Zero direct tokens. Resolving pitfalls and deleting unused playbooks reduces future known-pitfalls and memory-digest prompt size; approving or healing playbooks only changes later Session digests.

#### KV Cache effect

None on active Sessions; each backing store keeps the Session's known-pitfalls and memory digest fixed once started, so changes take effect cleanly on later Sessions without invalidating active prompt caches.

## Known Limitations and Deferred Work

- **What a saved file leaves out** — experience metrics, known pitfalls, website playbooks, Live voice preferences, website sign-ins and conversations stay on the computer; the file holds facts, lessons and studied sources.
- **Manual refresh for concurrent changes** — metrics, playbooks, proposals, and pitfalls are fetched when the section first opens or on Refresh rather than streaming live while Settings is open.
- **No inline playbook editing** — playbooks can be inspected, rolled back, deleted, or healed through Host services/proposals, but step text cannot be edited directly in Settings.
- **Memory playbooks have no version history** — plain `memory-store` playbooks are listed and deletable but do not support Inspect or Rollback; only `website-playbooks` rows expose version history. `website:`-prefixed records are hidden from the memory source even when `website-playbooks` is not mounted.
- **Metrics view is bounded summaries** — the page shows at most 100 metric keys and summarized latency percentiles; there is no raw sample browser, time-series chart, or pagination for larger metric sets.
- **Heuristic transparency, not explanation** — playbook insights display deterministic fields (version source, confidence, anchors) from `dsh-website-playbooks`; they do not run or display semantic model synthesis or live shadow-eval traces beyond what those services record.
- **Approval runs without a progress stream** — clicking Approve shows a busy state until the staged eval gate settles; per-evaluation step logs are not streamed to the page.
