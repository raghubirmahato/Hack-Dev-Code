# Measuring Hack Dev Code

`pnpm run eval` runs the shipped headless CLI on a task set and writes a scorecard: how many tasks passed, how long they took and how many tokens they used, for a single agent, the `hackdev` mission pipeline and the `hackdev_swarm` swarm. Every change in the [autonomy plan](autonomy-plan.md) is judged against these numbers.

## Run it

1. Build the CLI once: `pnpm run build:artifacts`.
2. Put the provider's API key in the environment, as for any headless run (for example `DEEPSEEK_API_KEY`). A local Ollama model needs no key.
3. Run a set:

```sh
pnpm run eval -- --set coding-basic --mode single,hackdev,swarm --label baseline-2026-12
```

| Option | Meaning |
|---|---|
| `--set <name>` | Task set; today only `coding-basic`. |
| `--mode <list>` | `single`, `hackdev`, `swarm`, separated by commas or spaces. Default `single`. |
| `--patch <file>` | A profile overlay passed to the CLI as `--patch`, usually to choose the model (repeatable). Without one, the headless profile's default model is used. |
| `--tasks <ids>` | Run only these task ids. |
| `--timeout-min <n>` | Limit per task; default 15. |
| `--label <name>` | Scorecard name; default `<set>-<date>`. |
| `--out <file>` | Scorecard path; default `docs/evals/<label>.json`. |
| `--keep-failed` | Keep a failed run's workspace in the system temp folder (`hackdev-eval/`) for inspection. |

A model overlay is an ordinary profile patch. [scripts/eval/models/](../scripts/eval/models/) has two examples:

- `token-harbor.example.yml`: DeepSeek V4.1 Flash (free tier) through the Token Harbor gateway, the model used for the recorded baselines. Put the key, or several keys separated by commas, in `TOKEN_HARBOR_API_KEYS`; the key pool rotates them and rests a throttled key.
- `ollama.example.yml`: a local Ollama model. It is fine for checking the harness, but too weak to compare versions.

```powershell
$env:TOKEN_HARBOR_API_KEYS = '<key>,<key>'
pnpm run eval -- --set coding-basic --mode 'single,hackdev,swarm' --patch scripts/eval/models/token-harbor.example.yml
```

In PowerShell, quote the mode list: unquoted, `a,b` becomes an array. The harness accepts commas or spaces between modes either way.

## How a task is judged

Each task runs in a new workspace with a new Hack Dev Code home, so runs share no sessions, settings or memory. Before the agent starts, the harness runs the task's check and requires it to fail; a fixture that already passes is reported as broken. After the agent stops, the harness:

1. Fails the task if the agent changed a protected file, such as the test it was asked to make pass.
2. Runs the check itself, outside the agent, and passes the task only when it exits with 0.

Token counts are summed from the `step_end` events of the CLI's `--json` stream. They cover the lead session only: in `hackdev` and `swarm` modes, the members' own tokens are not yet included, so those modes look cheaper than they are.

## Task sets

- **`coding-basic`**: five small Node.js tasks (fix a bug, fix two off-by-one errors, implement a function to a specification, rename a function across files, add a command-line flag). [scripts/eval/tasks/coding-basic.ts](../scripts/eval/tasks/coding-basic.ts). The harness tests prove each fixture fails before the fix and passes with a reference solution.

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
