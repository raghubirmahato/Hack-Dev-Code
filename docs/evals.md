# Measuring Hack Dev Code

`pnpm run eval` runs the shipped headless CLI on a task set and writes a scorecard: how many tasks passed, how long they took and how many tokens they used, for a single agent, the `hackdev` mission pipeline and the `hackdev_swarm` swarm. Every change in the [autonomy plan](autonomy-plan.md) is judged against these numbers.

## Run it

1. Build the CLI once: `pnpm run build:artifacts`.
2. Put the provider's API key in the environment, as for any headless run (for example `DEEPSEEK_API_KEY`). A local Ollama model needs no key.
3. Run a set:

```sh
pnpm run eval --set coding-basic --mode single,hackdev,swarm --label baseline-2026-12
```

| Option | Meaning |
|---|---|
| `--set <name>` | Task set: `coding-basic`, `coding-hard`, `deep`, `tool-use` or `local-model`. |
| `--mode <list>` | `single`, `hackdev`, `swarm`, separated by commas or spaces. Default `single`. |
| `--patch <file>` | A profile overlay passed to the CLI as `--patch`, usually to choose the model (repeatable). Without one, the headless profile's default model is used. |
| `--tasks <ids>` | Run only these task ids. |
| `--timeout-min <n>` | Limit per task; default 15. |
| `--parallel <n>` | Tasks at the same time; default 1. |
| `--label <name>` | Scorecard name; default `<set>-<date>`. |
| `--out <file>` | Scorecard path; default `docs/evals/<label>.json`. |
| `--keep-failed` | Keep a failed run's workspace in the system temp folder (`hackdev-eval/`) for inspection. |

A model overlay is an ordinary profile patch. [scripts/eval/models/](../scripts/eval/models/) has two examples:

- `token-harbor.example.yml`: DeepSeek V4.1 Flash (free tier) through the Token Harbor gateway, the model used for the recorded baselines. Put the key, or several keys separated by commas, in `TOKEN_HARBOR_API_KEYS`; the key pool rotates them and rests a throttled key.
- `ollama.example.yml`: a local Ollama model. It is fine for checking the harness, but too weak to compare versions.

```powershell
$env:TOKEN_HARBOR_API_KEYS = '<key>,<key>'
pnpm run eval --set coding-basic --mode 'single,hackdev,swarm' --patch scripts/eval/models/token-harbor.example.yml
```

In PowerShell, quote the mode list: unquoted, `a,b` becomes an array. The harness accepts commas or spaces between modes either way.

## How a task is judged

Each task runs in a new workspace with a new Hack Dev Code home, so runs share no sessions, settings or memory. Before the agent starts, the harness runs the task's check and requires it to fail; a fixture that already passes is reported as broken. After the agent stops, the harness:

1. Fails the task if the agent changed a protected file, such as the test it was asked to make pass.
2. Runs the check itself, outside the agent, and passes the task only when it exits with 0.

Token counts are summed from the `step_end` events of the CLI's `--json` stream. They cover the lead session only: in `hackdev` and `swarm` modes, the members' own tokens are not yet included, so those modes look cheaper than they are.

## Task sets

- **`coding-basic`**: five small Node.js tasks (fix a bug, fix two off-by-one errors, implement a function to a specification, rename a function across files, add a command-line flag). [scripts/eval/tasks/coding-basic.ts](../scripts/eval/tasks/coding-basic.ts). The harness tests prove each fixture fails before the fix and passes with a reference solution.

- **`tool-use`**: nine jobs that are easy to understand and easy to do clumsily: a large log, look-alike passages, 36 files, quoted CSV, a long module, Windows line endings, odd paths, a background server, and a program that explains its own mistakes. The report counts steps, tool calls, failed calls and repeated calls.

- **`deep`**: five jobs whose obvious first solution fails: a formula engine, a three-way merge, booking queries over 200,000 entries, reminders across time zones, and path patterns. Every rule the hidden checks use is in the prompt. On 2026-12-24 DeepSeek V4.1 Flash solved all five in 2 to 20 minutes each, so this set shows speed better than success.

Add a set by writing an array of `EvalTask` and listing it in `TASK_SETS` in [scripts/eval.ts](../scripts/eval.ts).

## SWE-sweep

[SWE-sweep](https://swesweep.com) (facebookresearch/swe-sweep) gives the agent a real repository with many known bugs and no hint where they are. It grades the agent's diff with hidden tests in its own containers, and scores zero if any test that passed before now fails. The best published result is under 10% of bugs fixed, so it measures progress over our own baseline, not a pass or fail.

The harness prepares a submission; the benchmark's CLI grades it:

```sh
pnpm run eval -- --swesweep <checkout of the task repository at its base commit> --diff submission.diff --patch model.yml
sweep eval <task> submission.diff
```

The checkout must have no local changes. The agent gets the benchmark's broad instruction, and every change it leaves, including new files, goes into the diff.

## Scorecards

Scorecards are JSON files under `docs/evals/`. Each records the commit, the overlays used, a per-mode summary and every task's result with its reason.

| Scorecard | Model | single | hackdev | swarm |
|---|---|---|---|---|
| [baseline-2026-12-04-gemma4-e2b](evals/baseline-2026-12-04-gemma4-e2b.json) | gemma4:e2b (local Ollama) | 5/5, 848 s | not run | not run |
| [baseline-2026-12-04-deepseek-v4.1-flash](evals/baseline-2026-12-04-deepseek-v4.1-flash.json) | DeepSeek V4.1 Flash free (Token Harbor) | 5/5, 905 s | 5/5, 1716 s | 5/5, 1957 s |
| [lsp-2026-12-05-deepseek-flash](evals/lsp-2026-12-05-deepseek-flash.json) | `deepseek-flash` (official DeepSeek API), LSP on (item 2.4) | 5/5, 862 s | 5/5, 1337 s | 5/5, 1408 s |

## Self-improvement loop

`pnpm run improve` runs one round of the self-improvement loop against this repository. It needs the built CLI (`pnpm run build:artifacts`) and the same model `--patch` overlays and provider keys as `pnpm run eval`.

1. **Failure.** It takes the open failure the feedback miner saw most often (`<DSH_HOME>/memory/feedback-miner.sqlite`), or the text given with `--failure`.
2. **Parent.** It reads `<DSH_HOME>/self-improve/lineage.jsonl` and builds on the newest kept change, or one time in five on an older kept change, so the search does not only climb from the current best. With nothing kept yet it builds on the current commit.
3. **Draft.** The agent works in a fresh git worktree on a `self-improve/<id>` branch and is asked for the smallest fix with a test.
4. **Scorer guard.** A change to `scripts/eval`, `scripts/improve*`, `packages/guard`, `packages/memory/self-improve`, `packages/memory/feedback-miner`, the vitest configuration or `.github` is refused, so the improver cannot change how it is scored.
5. **Outside checks.** The worktree is installed, the changed packages' tests run, the artifacts are built, and the eval set is scored with the candidate's own CLI on two splits: the tasks the improver may see and about 30% held out from it (a fixed hash of each task id, `scripts/eval/split.ts`).
6. **Verdict.** The change is kept only when neither split's pass rate drops and at least one rises. A jump of more than a third of the tasks at once is kept as `needs-review` instead of `accepted`, since that is more often a gamed scorer than real progress. A kept change stays on its branch for a person to review and merge; main is never changed. A dropped one is removed with its worktree and branch.

Every round is recorded in the lineage with its parent, commit and both scores. `pnpm run improve -- --rollback` retires the newest kept change, so the next round builds on the one before it. `pnpm run improve -- --compare a.yml,b.yml` scores model overlays on both splits and writes `<DSH_HOME>/self-improve/model-routing.json`, naming the overlay that did best on the held-out split.

To run it unattended, start it on a schedule from the operating system (Task Scheduler, cron or a systemd timer) in this checkout. The model runtime does not read `model-routing.json` yet.
