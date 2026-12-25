---
name: kxmd-harness-auth
description: Check which coding-agent harnesses are installed and authenticated, update kxmd, harness CLIs and the Claude plugin, manage the Runtime supervisor, refresh the model inventory, admit or disable model routes, run remote SSH workers, and start Pi workers. Use when a dispatch fails on auth, a route is not admitted, the runtime is down, or the operator asks to update.
---

# KXMD harness and auth

`kxmd harness list` is observational (`yes|no|unknown`); `unknown` and `no` are
never eligible. Native harnesses keep their own login; do not silently bill
through Pi. Do not invent install, login, or status verbs.

## Harnesses and tokens

| Command | Purpose | Options / arguments |
|---|---|---|
| `kxmd harness list` | Installed harnesses, auth, and native updaters | `--json` |
| `kxmd doctor` | Read-only check of harnesses, project policy, hub scope, and onboarding state | `--offline`, `--json` |
| `kxmd auth token --status` | Report the local session token | `--json` |
| `kxmd auth token --clear` | Delete the local session token file | `--json` |

Issuing a token is an operator action. When kxmd_* tools fail with
`tool_policy_denied` for an expired or malformed session token file,
`kxmd auth token --clear` removes it; `--status` reports
`No active session token found in env or disk` for such a file even though it
still blocks the tools.

## Plugins

| Command | Purpose | Options |
|---|---|---|
| `kxmd plugin install` | Install KXMD plugin for discovered or specified harnesses | `--all`, `--claude`, `--omp`, `--pi`, `--dry-run`, `--json` |

## Updates

| Command | Purpose |
|---|---|
| `kxmd update --check` | Check for a kxmd package update without applying it |
| `kxmd update` / `--all` | Harness `--self` first, then kxmd, extensions, and models |
| `kxmd update --kxmd` | Apply only the kxmd package update |
| `kxmd update [harness] --self` | Update only the harness CLI |
| `kxmd update [harness] --extensions` | Update only extensions and plugins (Pi packages, the Claude kxmd plugin) |
| `kxmd update [harness] --models` | Refresh model catalogs where the harness supports it |

- Bare `kxmd update` (and `--all`) updates detected harness CLIs first, then kxmd,
  then extensions and models. `--kxmd` is kxmd-only. kxmd installs from npm by default;
  it needs an authenticated `gh` only when `update.yaml` sets `source: github`.
  It uses `gh` when that CLI answers `gh --version`, and otherwise curl with the same
  sha256 check. A host with neither can follow the curl commands in
  docs/operations/upgrade.md.
  Inside the kxmd repository it installs the local files. Detected harness updater
  failures on `--all` are degraded, not fatal.
- `kxmd update claude --extensions` updates only a user-scope plugin install;
  its dry run prints `claude extensions: would claude plugin update kxmd -y`.
  A project-scope install is the operator's `claude plugin update kxmd@kxmd --scope project`.
- Preview any update with `--dry-run`.

## Runtime supervisor

| Command | Purpose |
|---|---|
| `kxmd runtime start` | Start the Runtime supervisor if it is not running |
| `kxmd runtime status` | Supervisor liveness and per-project sync state; exits 1 when it is down |
| `kxmd runtime sync-retry` | Re-queue outbox rows the hub durably refused, after the hub-side state is corrected |
| `kxmd runtime stop` | Gracefully stop the supervisor |

`kxmd run` starts the supervisor on demand. Stop it with `kxmd runtime stop` when
work is finished.

## Models and routes

| Command | Purpose | Options |
|---|---|---|
| `kxmd models inventory-refresh` | Refresh `.kxmd/models/inventory.yaml` from the OpenRouter and Nous catalogs (alias `refresh`) | `--dry-run`, `--json` |
| `kxmd routes list` | List admitted and disabled routes | `--json` |
| `kxmd routes count` | Count admitted and disabled routes | `--json` |
| `kxmd routes admit` | Admit a model route from the inventory | `--model <id>`, `--dry-run` |
| `kxmd routes disable` | Disable a model route | `--model <id>`, `--dry-run` |
| `kxmd routes check <selector>` | Live tool-call canary for one route | `--json` |

`kxmd routes admit` and `kxmd routes disable` write `.kxmd/routes.yaml`, and the
model must exist in the inventory. Without `--model` in a non-interactive
shell they exit 2 with `model_selection_required`. Run them only when the user
asks, then show `kxmd trust diff` and let the user review and commit the
change. A listed or admitted route is not proof of authentication.

`kxmd routes check <selector>` spawns that route once in a scratch checkout
with the edit profile. The selector is a route id, an alias, or the model
selector on `.kxmd/models/<id>.yaml`. It passes only when the worktree witness
shows `canary.txt` changed to the expected nonce. Text that describes the file
fails. It writes `plans/evidence/route-canary-*.json` (`kxmd.route-canary.v1`)
and exits non-zero on failure. It does not edit `.kxmd/routes.yaml` or a roster,
and `--dry-run` is refused. A catalog `tools` flag is not this check.

## SSH workers

| Command | Purpose | Options / arguments |
|---|---|---|
| `kxmd ssh info [host]` | Discover SSH host aliases and parameters without opening sockets | `--json` |
| `kxmd ssh run <host> <command...>` | Run a command on a host over a multiplexed ControlMaster socket | `--sudo` |
| `kxmd ssh file <host> <path>` | Read or write a remote file | `--read`, `--content <text>`, `--append`, `--sudo` |
| `kxmd ssh close <host>` | Close the host's ControlMaster socket | `--json` |

`kxmd ssh run` and `kxmd ssh file` act on the remote host. Confirm the host and
command with the user first and never use `--sudo` unasked.

## Pi workers

| Command | Purpose | Options |
|---|---|---|
| `kxmd agent worker` | Start a long-lived Pi worker | `--name`, `--project`, `--model`, `--fallback-models`, `--tools`, `--session-isolation`, `--no-continue`, `--fresh-start` |

Only Pi is a supervised RPC worker (`kxmd agent worker`, `pi --mode rpc`).
Grok and agy are one-shot headless CLIs, not workers. Listing a harness does
not grant edit permission or writer admission.

```bash
kxmd harness list --json
kxmd auth token --status --json
kxmd update --check --json
kxmd runtime status --json
kxmd routes list --json
kxmd ssh info --json
```
