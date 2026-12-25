---
name: kxmd-runs
description: Create, drive, and inspect local KXMD runs, manage worktree lanes, land a branch, and run the developer assignment loop. kxmd runs drive with --simulated executes a run model-free and settles it with a verified receipt. Use when asked to start a workflow run, check its status, read its receipt, cancel it, smoke-test a workflow, create a lane, land the current branch, or call kxmd assign (run, witness, plan-current, attribute, observe-cost, accept, change-report).
---

# KXMD runs

`kxmd run` creates a run of a project workflow in the local Runtime and starts
the Runtime supervisor. A created run stays `created` until
`kxmd runs drive` executes the pinned plan. Live drive is the default and spends
an admitted model; `--simulated` is the model-free producer. Do not invent get,
create, or logs verbs under `runs`.

`kxmd docs build` regenerates the docs site from the roadmap state by running
`node plans/kxmd-roadmap/update-dashboard.mjs` at the project root. `kxmd docs
serve` serves that site with `python3 ops/docs-site/serve.py` and passes
`--port` through when it is set. Both require a KXMD project.

## Commands

| Command | Purpose | Options / arguments |
|---|---|---|
| `kxmd run [workflow] [prompt...]` | Create a run; the full prompt is kept on disk (see below) | `--brief <file>`, `--lane <unit>`, `--dry-run` (plan only), `--json` |
| `kxmd runs drive <runId>` | Drive a run; with `--wait`, exits 0 only for a verified completed settlement | `--simulated`, `--wait`, `--timeout-ms <n>` (default 60000, max 600000), `--lane <unit>`, `--json` |
| `kxmd runs status <runId>` | Projected run status plus drive receipt state (open, receipt verified, unsettled, orphaned) | `--lane <unit>`, `--json` |
| `kxmd runs receipt <runId>` | Newest drive receipt for a run | `--all`, `--lane <unit>`, `--json` |
| `kxmd runs cancel <runId>` | Durably request cancellation | `--lane <unit>`, `--json` |
| `kxmd runs list` | Recent runs for the current project | `--json` |
| `kxmd lane create <unit>` | Add a worktree lane at a resolved base sha. Default base is origin/main | `--base <ref>`, `--json` |
| `kxmd lane list` | List lanes with dirty, ahead, behind, and exists | `--json` |
| `kxmd lane status <unit>` | One lane plus its last run status, or unknown when the supervisor is not answering | `--json` |
| `kxmd lane drop <unit>` | Remove the worktree and the record. The branch is not deleted | `--force`, `--json` |
| `kxmd lane run <unit>` | Create the lane if needed, start a run from a brief, and drive it | `--brief <file>` (required), `--workflow <id>`, `--base <ref>`, `--wait`, `--timeout-ms <n>`, `--json` |
| `kxmd land` | Verify, regenerate docs, push, open or reuse a pull request, rebase, unblock, squash-merge, watch the release, and note a milestone | `--pr <n>`, `--stage <name>`, `--body-file <path>`, `--json`, `--dry-run` |
| `kxmd supervise status` | Show persisted in-flight lanes, pull request and CI state, and backoff timers | `--json` |
| `kxmd supervise record --lane <unit>` | Record one lane observation in `.kxmd/state/supervisor.json` | `--pr`, `--merge-state`, `--ci-status`, `--ci-conclusion`, `--backoff-ms`, `--settled` |
| `kxmd supervise tick` | Clear elapsed backoff timers and append `.kxmd/logs/supervisor.log` | `--json`, `--dry-run` |
| `kxmd assign run` | Dispatch one assignment manifest. The runner performs every check | `--manifest <path>` |
| `kxmd assign witness` | Run the fixed witness for an existing record | `--record-dir <path>` |
| `kxmd assign plan-current` | Stamp or advance the current-plan pointer | `--task-dir <path>`, `--plan <path>`, `--sha256 <hex>`, `--base-commit <sha>`, `--expected-generation <n>` |
| `kxmd assign attribute` | Attach a private note. It is not proof | `--task-dir <path>`, `--record-dir <path>`, `--class <class>`, `--explanation-file <path>` |
| `kxmd assign observe-cost` | Import one cost-only observation | `--task-dir <path>`, `--input <path>` |
| `kxmd assign accept` | Bind a witnessed commit and two critic records | `--task-dir <path>`, `--commit <sha>`, `--record-dir <path>`, `--critic <path>` twice, optional `--observed-pr <id>`, `--observed-ci <id>` |
| `kxmd assign change-report` | Report attempts, rework, and spend | `--task-dir <path>` |
| `kxmd docs build` | Regenerate the docs site from roadmap state | `--dry-run`, `--json` |
| `kxmd docs serve` | Serve the built site on the tailnet address | `--port <port>`, `--dry-run`, `--json` |

The run record and its events keep only the prompt's hash, but the full
prompt text is kept in a local `run-events.db.run-prompts.json` file (mode
`0600`) next to the project's run store under the user state root. Keep
secrets out of run prompts.

`kxmd runs drive <runId> --simulated --wait [--timeout-ms <n>]` executes the run
with the model-free simulation producer. Always pass `--simulated`; without it,
drive calls live harnesses. When you are finished, stop the supervisor with
`kxmd runtime stop`.

## Smoke-test the first workflow

Run this only after the user has reviewed and committed
`.kxmd/workflows/first.yaml`, which `kxmd-project-setup` adds with
`kxmd workflow add first --template spec-and-plan`, so `kxmd trust check`
exits 0.

```bash
kxmd run first "Plan a hello script" --dry-run
kxmd run first "Plan a hello script" --json
kxmd runs status run_12345
kxmd runs drive run_12345 --simulated --wait --timeout-ms 60000 --json
kxmd runs status run_12345
kxmd runs receipt run_12345 --json
kxmd runs list
kxmd runtime stop
```

The dry run prints `run plan: workflow first at sha256:… (no run created)`.
After the drive, `kxmd runs status` prints `completed … (receipt verified)` and
the receipt's settlement is terminal `completed`.

`kxmd lane` keeps one git worktree per unit in the control checkout's
`.kxmd/state/lanes.json`. `kxmd run --brief <file>` reads the prompt from that
file. `kxmd run --lane <unit>` and `kxmd runs status|drive|receipt|cancel --lane`
discover the project from the lane worktree. `kxmd lane run <unit> --brief <file>`
creates the lane when it is missing, starts the run, and drives it.

`kxmd land` lands the current branch. With no `--stage` it runs these stages in
order: `verify`, `docs`, `push`, `pr`, `rebase`, `unblock`, `merge`,
`release`, `milestone`. `verify` runs `npm run verify` on a clean tree and is
not replaced by the later stages. `docs` regenerates the roadmap when
`plans/kxmd-roadmap/update-dashboard.mjs` is present and commits only those
generated pages. `push` publishes the branch. `pr` reuses the open pull
request or creates one from `--body-file`. `rebase` rebases onto
`origin/main` for at most five rounds, resolving only the dist rebuild, the
CHANGELOG Unreleased union, and the tracker "Landed in this tree" union.
`UNKNOWN` is polled and never treated as ready; `CLEAN` and `HAS_HOOKS`
proceed, `BEHIND` and `DIRTY` rebase, and any other known state blocks. A
failed `verify` names the exit code, the failing step, and a short excerpt,
and writes the full log under `.kxmd/logs/`.
`kxmd supervise` stores in-flight lanes, last-seen pull request and CI state,
and backoff timers in `.kxmd/state/supervisor.json`. A later process loads
that file. `tick` clears a backoff whose deadline has passed.
`unblock` reruns one failed check and reports a required review. `merge`
squash-merges. `release` waits for the tag and the npm publish. `milestone`
reports `deep_review_required` when a phase flips to done or the body contains
a `Milestone:` line, and does not run the review. `--dry-run` prints each
stage's plan and does not mutate.
`kxmd assign` spawns `node scripts/assignment-run.mjs` from the project root and returns the child's exit code. Paths are passed through as given. `--dry-run` prints that argv and does not spawn. `--json` formats this command's own output and is not forwarded. The group does not load a working-directory `.env`. A project without `scripts/assignment-run.mjs` is refused with `assign_runner_missing`. Outside a KXMD project the refusal is `project_required`. Witness, roster, and acceptance checks belong to the runner, documented in `docs/contributing/assignment-runner.md`.

## Refusals

- `run_workflow_unknown`: the workflow ID is not a project workflow. Run only
  IDs that `kxmd workflow definitions` lists.
- `run_handoff_required`: the Runtime does not execute a field the workflow
  uses (such as `limits.maxAgentTimeMs`, which a fresh `kxmd init` no longer
  writes), so drive fails with `runtime request failed with HTTP 409` and the
  run stays `preparing`. Cancel the run with `kxmd runs cancel <runId>` and drive
  a workflow without the field, such as `first`.

Listing or status alone is not proof that steps ran; a verified receipt is.
A read-only step that settles `passed` did not author a checkout change.
`kxmd workflow list` shows hub webhook runs, not these runs.
