---
name: kxmd-tasks
description: Recommend workflows and manage goals and tasks, recording a GitHub issue or Jira key on a task without contacting either tracker. Use when asked what workflow fits, to plan work as goals and tasks, or to link a task to a GitHub or Jira issue. Run a kxmd suggest workflow ID only after kxmd workflow definitions lists it.
---

# KXMD suggest, goals, and tasks

A task can record a GitHub issue or Jira key, but no command contacts either
tracker: `kxmd task sync` marks only the local task record synced, and
`--tracker` is not validated. Do not invent `suggest workflows` or extra task
verbs.

## Commands

| Command | Purpose | Options / arguments |
|---|---|---|
| `kxmd suggest <prompt...>` | Recommend workflow, area, roles, and skills | `--json` |
| `kxmd goal create <title>` | Create a project goal | `--area`, `--metric`, `--target-date` |
| `kxmd goal list` | List project goals | `--json` |
| `kxmd task create <title>` | Create a task | `--goal`, `--objective`, `--workflow`, `--tracker github\|jira`, `--issue <number-or-key>` |
| `kxmd task list` | List project tasks | `--goal`, `--status todo\|in_progress\|blocked\|in_review\|done` |
| `kxmd task get <taskId>` | Task details and linked workflow status | `--json` |
| `kxmd task run <taskId>` | Launch a workflow run driven by this task | `--json` |
| `kxmd task sync <taskId>` | Mark the local task record synced; contacts no tracker | `--json` |

```bash
kxmd suggest "implement trusted roster policy brakes" --json
kxmd workflow definitions
kxmd goal create "Land the skills suite" --area software-engineering --json
kxmd task create "Repair trust loader" --goal goal_1 --tracker github --issue 127 --json
kxmd task list --status in_progress --json
kxmd task sync task_1 --json
```

## Suggested workflows

`kxmd suggest` picks its workflow ID from a built-in catalog, and that ID may
not exist in this project. Before running the suggested `kxmd run` command,
confirm that `kxmd workflow definitions` lists the ID; otherwise `kxmd run`
fails with `run_workflow_unknown`. Pick a listed workflow instead, or write
one with the user (`kxmd-project-setup`).

`--issue` on `kxmd task create` is a tracker issue number or Jira key, not a
credential. In this build `kxmd task sync` marks only the local task record
synced; it does not contact GitHub or Jira. `kxmd task create` accepts any
`--tracker` value and records it unchecked, so pass only `github` or `jira`,
and never report a task as synced with a tracker.
