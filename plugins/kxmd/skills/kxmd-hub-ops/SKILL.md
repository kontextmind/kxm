---
name: kxmd-hub-ops
description: Start, inspect, stop, bind, and unbind the KXMD hub (default http://127.0.0.1:7331), read tenant status, inspect or migrate ~/.kxmd state, and back up or restore SQLite stores. Use when kxmd_list or peer commands cannot reach the hub, when binding to a local or authenticated remote hub, or before upgrades.
---

# KXMD hub operations

The hub serves peers and webhook workflows on `http://127.0.0.1:7331` by
default. Its CLI is `start`, `view`, `stop`, `bind`, and `unbind`. Do not
invent restart or status subcommands.

## Agent steps

| Command | Purpose | Options / arguments |
|---|---|---|
| `kxmd hub view` | Check `/health` and `/ready`; exits 1 when the hub is down | `--json` |
| `kxmd tenant status` | Hub metadata and Runtime run state as one labeled view; reads only and never starts the supervisor | `--json` |
| `kxmd backup` | Verified SQLite backup of this project's hub store and Runtime event store with a hashed manifest; exits 1 when the backup is incomplete | `--out <dir>`, `--all-projects`, `--json` |
| `kxmd state status` | Show the unified `~/.kxmd/` layout, workspace UID, legacy roots, and migration receipt; reads only | `--json` |
| `kxmd state migrate` | Copy legacy OS-divergent KXMD state into `~/.kxmd/` without deleting originals | `--dry-run`, `--json` |

```bash
kxmd hub view --json
kxmd tenant status --json
kxmd backup --out .kxmd/backups/pre-upgrade --json
```

`kxmd tenant status` reports an unreadable source as `unavailable` with a
reason such as `hub_unreachable` or `runtime_supervisor_not_running`, and sets
`degraded`. It exits 0 when at least one source was read. Hub runs and Runtime
runs have separate ID spaces, so a comparison with no shared ID is
`unverified`, never agreement.

The durable hub store defaults to `.kxmd/state/kxmd.db` (`KXMD_DATA_PATH`). Do not
hand-edit it. `kxmd backup` also copies this project's Runtime event store and
prompt sidecar from the user state root. The shared Runtime registry and other
projects' event stores are copied only with `--all-projects`, and only
`kxmd restore --all-projects` restores them, rolling back every project on the
machine. Do not pass `--all-projects` unless the user asked for a whole-machine
backup or restore.

## Operator steps

Ask the user to run these in their own terminal. Never read, print, or store
the hub admin token or a project token.

| Command | Purpose | Options / arguments |
|---|---|---|
| `kxmd hub start` | Start the hub in the foreground | `--json` |
| `kxmd hub stop` | Request managed hub and worker shutdown | `--wait-ms <ms>` |
| `kxmd hub bind <url>` | Bind this machine to a running hub and record the non-secret endpoint in `.kxmd/config.yaml` | http or https URL. `--token-env` and `--key-op` for either mode. `--cloud` with `--token-env`, `--token-command`, or `--key-op` for an SSH forward to loopback. The token is not stored |
| `kxmd hub unbind` | Remove this machine's hub binding | `--json` |
| `kxmd restore <manifest>` | Replace this project's live stores from a verified backup manifest | `--all-projects`, `--json` |

```bash
kxmd hub start
kxmd hub bind http://127.0.0.1:7331
kxmd restore .kxmd/backups/pre-upgrade/manifest.json
```

- `kxmd hub start` needs no token setup on a fresh machine. When
  `KXMD_AUTH_TOKEN` is unset it generates a long random admin token once and
  persists it in `hub-env.json` (schema `kxmd.hub-env.v1`, mode `0600`) under
  the user state root, then reuses it on every restart.
- `KXMD_PROJECT_TOKENS` must list every project's token when it is set. It
  replaces the saved token map rather than merging with it, and the
  replacement is saved. The same map can instead live in `.kxmd/config.yaml`
  as `hub.projects`, with `op://` references or environment variable names.
  That map is resolved in memory and is not saved. When a hub already serves
  other projects, build the full map with the merge command in the KXMD
  documentation's Claude Code quick start
  (docs/start/quickstart-claude-code.md, section "Start the hub") before
  restarting the hub.
- `kxmd hub view` prints the mode, URL, project id, and key source. It does
  not print the token. The project id is the flag, then `KXMD_PROJECT`, then
  `hub.local.project` or `hub.cloud.project`, then `.kxmd/project.yaml`, then
  the package name, then the directory name.
- `kxmd hub bind` to a remote (non-loopback) URL fails closed with
  `hub_bind_unauthenticated` unless a credential for the current project
  resolves from `KXMD_AUTH_TOKEN` or the persisted `hub-env.json`.
- `kxmd hub bind --cloud` is the bind for a loopback SSH forward of a remote
  hub (`http://127.0.0.1:17331`). `https://hub.kxmd.dev` is an Authentik login
  page, not a client URL. Bind refuses an HTML 200 or a 30x (`hub_not_kxmd`)
  unless `--force` is set. It never falls back to this machine's hub-env
  token. Pass `--token-env KXMD_HUB_TOKEN`, `--key-op op://Private/kxmd/project-token`,
  or `--token-command "op read op://..."`. `--token-command` is stored only in
  the machine-wide `hub-binding.cloud.json`, not in `.kxmd/config.yaml`.
  `kxmd hub view` names the source that would supply the token. See
  docs/operations.md, section "Cross-box peer attach". Restart the supervisor,
  hub, and workers after an upgrade and before a cloud bind.
- Hub PID claims record the wrapper and server child PID. A dead wrapper's
  claim is reclaimed automatically, an orphaned server is terminated first,
  and `kxmd hub stop` recovers such orphans directly.
- `kxmd restore` replaces the live stores. Preview it with
  `kxmd restore <manifest> --dry-run`, and never skip restore verification. It
  refuses before writing while the Runtime supervisor runs
  (`restore_runtime_running`) or a hub holds the hub store
  (`restore_hub_running`), so stop both first (`kxmd runtime stop`,
  `kxmd hub stop`). A backup that holds the registry or another project's
  event store is refused with `restore_requires_all_projects`.
