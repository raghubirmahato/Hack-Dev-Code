---
description: "The Hack Dev Code mission pipeline: the hackdev, hackdev_swarm, hackdev_roundtable and hackdev_review tools that run fixed multi-agent build, swarm, discussion and gate-review workflows."
kind: "package-reference"
---

# @hackdevcode/dsh-tool-hackdev

## Summary

Four tools for the lead agent. `hackdev` runs a mission end to end: a council plans a team, builders work in parallel waves, a read-only fact-checker checks their claims and evidence, selected gates verify, review and harden the result, and an integrator iterates until every acceptance criterion is met and verified. `hackdev_swarm` has named workers build in parallel and coordinate on one message board while verifiers send problems back. `hackdev_roundtable` has a captain and specialists debate a question on one board and agree on an answer. `hackdev_review` runs only the gates on existing work. The design is in [docs/hack-dev-code.md](../../../docs/hack-dev-code.md).

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Mount the tool where agents run, with the workflow engine and subagents available:

```yaml
- id: tool-hackdev
  name: '@hackdevcode/dsh-tool-hackdev'
```

| Field | Default | Meaning |
|---|---|---|
| `subagentProvider` | `spawn` | Fresh structured-output provider for every pipeline agent |
| `maxTasks` | `24` | Ceiling on planned tasks per wave |
| `maxParallel` | `6` | Builder agents that may run at the same time |
| `maxWaves` | `3` | Ceiling on build waves per mission |
| `visionModel` | `''` | Image-capable model for the quality/UX gate; empty uses the default route |
| `maxFixRounds` | `2` | Review-fix rounds after the first review of each gate |
| `maxMinutes` | `360` | Longest time one mission may take; the workflow engine alone would stop it after 30 minutes |
| `maxMemoryChars` | `6000` | Shared memory placed in any one agent prompt |
| `maxResultChars` | `16384` | Size of the report returned to the lead agent |
| `maxFactChecks` | `8` | Read-only inspection commands the fact-checker may re-run per wave |
| `builderIsolation` | `shared` | `shared` workspace with disjoint owned paths, or `worktree` per task, created and merged back one at a time by host code ([`dsh-hackdev-worktree`](../hackdev-worktree/README.md)); a merge resolver agent starts only when git reports a conflict |
| `autonomy` | `full` | `full` acts without asking; `bounded` avoids destructive or irreversible actions and defers large additions to a person |
| `customInstructions` | `''` | Standing orders every pipeline agent follows |
| `models.planner` | `''` | Model for the council, splitter, integrator, chronicler and swarm coordinator; empty inherits the conversation's model |
| `models.builder` | `''` | Model for builders, merge resolvers and swarm workers |
| `models.verifier` | `''` | Model for the gates, the fact-checker and swarm verifiers (`visionModel` still wins for the visual gate) |
| `maxWorkers` | `8` | Ceiling on workers in one swarm |
| `maxSwarmRounds` | `3` | Ceiling on swarm rounds: the first build plus the rounds that wake workers again |

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [src/index.ts](src/index.ts) | Config, prompt sections, agent budgets and the four tool registrations |
| [src/script.ts](src/script.ts) | The shared script library (blackboard, gates, worktrees, chronicle), the task vocabulary, and the mission and review scripts the workflow engine runs |
| [src/swarm.ts](src/swarm.ts) | The swarm script: coordinator, message board, rounds of named workers and verifiers, monitor rule, final report |
| [src/roundtable.ts](src/roundtable.ts) | The roundtable script: captain and specialist angles, shared board, discussion rounds with early consensus, final answer |
| [src/render.ts](src/render.ts) | The report returned to the lead agent and the card data |
| [src/host.ts](src/host.ts) | Host facts placed in agent prompts |

Only an agent the person talks to sees the tools: a delegated agent (a mission's council, builders and gates, a swarm worker, any subagent) does not, so a mission never starts another one inside itself. When the person's message asks for one of the tools by name ("use hackdev to …", "use a swarm (hackdev_swarm) to …"), a one-line note just before that message, at the first step of its turn, tells the agent to call that tool first with the request as the mission; small local models otherwise tend to do the work themselves.

Roles that plan, check or report (the council, the splitter, the fact-checker, the integrator, the chronicler, the gate selector, the roundtable and the swarm coordinator) may write only notes inside `.hackdev`. Their prompts say so and end with a line telling them not to carry out the mission. A central tool-executor guard enforces a fail-closed read-only policy for them: `write`, `edit`, `str_replace_editor` and `apply_patch` may write only notes paths; delegation, messaging and agent-control tools are refused; only proven observation tools and a single unquoted, unredirected, glob-free allowlisted read-only shell command (`git status`, `git diff`, `git log`, `ls`, `cat`, `find` without actions, and similar) are allowed; `structured_output`, with which a role hands in its own result, is allowed; an unknown tool or shell command is refused and the refusal tells them to finish their own part and report. A plan is not rejected for the shorthand weaker models write: a `dependsOn` entry of `-`, `none` or `n/a` is dropped, one written as another task's title points at that task, and a missing id, description or acceptance is derived from the title. The kind of a swarm board post is only a label: an unlisted one counts as `status` (`warning` as `problem`) instead of failing the worker's report.

A run that times out, is cancelled or fails returns an error, not a report. After the reason, the error lists up to 40 of the run's agents within 3,000 characters: those stopped before finishing, those that failed and those that ended normally. It tells the lead agent to check the project and `.hackdev/PROGRESS.md` and continue from there if the work is still wanted. A call that ends because the person stopped the lead agent's turn records the same error, which the model reads in the next turn.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Design and operations](../../../docs/hack-dev-code.md) — phases, waves, gates, files written under `.hackdev/`.
- [Mission card](../client-ui-hackdev/README.md) — how results are shown.

<a id="model-experience"></a>
## Model Experience

### Mission tools

#### What the model sees

Four tool definitions, `hackdev` (a `mission` plus optional caps on tasks, waves and fix rounds), `hackdev_swarm` (a `mission`, optional caps on workers and rounds, `review`, `notes` and a model per role), `hackdev_roundtable` (a `question`, optional `agents`, `rounds`, `notes` and a model for the captain and the members) and `hackdev_review` (a `mission`, optional `focus` and fix-round cap), and a policy prompt section explaining when to use them. `hackdev`, `hackdev_swarm` and `hackdev_review` also take optional `gates` (the built-in gates the work needs: `verifier`, `quality`, `security`) and `customGates` (up to three `{ name, check, visual }` gates of the agent's own); leaving `gates` out lets the planner or a read-only gate selector choose from what changed. A build call returns one bounded report: the plan, which gates ran and who chose them, each task's outcome, gate verdicts with findings, unmet criteria and the files written; a roundtable returns the answer, agreements, disputes and the board. A run that ends early returns an error with the reason and the list of its finished and unfinished agents.

#### Token effect

The three definitions and the policy section cost a fixed amount on every request where the tools are visible; the named-tool note adds about 50 tokens to the turn that asks for a tool. A mission's own agents run in separate contexts; the lead agent receives only the report, at most `maxResultChars`, or for a run that ends early at most 3,000 characters after the reason.

#### KV Cache effect

Stable definitions and prompt text keep the prefix reusable; the report is appended as a tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A skipped worker starts one round after what it depends on** — when a worker crashes, those that depend on it are skipped, and each starts in the round after its dependencies have produced their part. A chain moves one worker per round, so with the default `maxSwarmRounds` of 3 only the first level after a crash in round 1 is made up for.
- **Worktree workers keep their worktree** — a swarm worker in its own git worktree keeps it, on `hackdev/swarm/<name>`, and its conversation across rounds; the mission pipeline's builders still get a new worktree per task, since each task runs once.
- **Read-only roles use a closed allowlist** — they can inspect files and run a narrow set of proven read-only shell commands, but cannot run tests, builds, installs or arbitrary tools. The shell check is a conservative syntactic allowlist over the command text, not an operating-system sandbox; allowed programs such as `git` still rely on the repository's configured behavior.
- **Cost and time** — a mission runs many agents; the caps bound it, but a large mission is still long and expensive on paid models.
- **Shared workspace** — `shared` isolation relies on disjoint owned paths; overlapping edits are caught by the gates, not prevented. Use `worktree` in a Git repository for strict isolation.
- **Full autonomy by default** — pipeline agents act without asking; set `autonomy: bounded` where a person must approve risky steps.
