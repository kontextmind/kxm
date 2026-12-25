# Data and storage

KXMD keeps its state in a few SQLite databases and a handful of files, split between your project checkout and a per-user state root. This page explains what each store holds, where it lives, what is kept as a hash instead of as content, how long data stays, and why KXMD refuses old stores instead of migrating them. Read it before you back up, wipe, or audit a KXMD installation.

## Where data lives

The diagram shows which process owns each store and which root it lives under.

```mermaid
flowchart LR
  subgraph Project["Project checkout"]
    CFG[".kxmd/*.yaml<br/>reviewed config in Git"]
    HDB[(".kxmd/state/kxmd.db<br/>hub store")]
    LOGS[".kxmd/logs<br/>hub and worker logs"]
    RETRO[".kxmd/assets/retrospectives"]
  end
  subgraph StateRoot["User state root"]
    ENV["hub-env.json<br/>hub credentials"]
    REG[("runtime/registry.db")]
    EVT[("run-events.db per project<br/>+ run-prompts.json")]
  end
  HUB["KXMD hub"] -->|"writes"| HDB
  HUB -->|"writes"| LOGS
  HUB -->|"exports"| RETRO
  ENV -.->|"credentials"| HUB
  RT["Runtime supervisor"] -->|"writes"| REG
  RT -->|"writes"| EVT
  CFG -.->|"read at run start"| RT
  RT -->|"sync events"| HUB
```

KXMD uses three locations:

- **The project workspace**, `.kxmd/` at the project root. Reviewed configuration is tracked in Git. `state/`, `logs/`, and `assets/` hold what the hub and workers write. `KXMD_WORKSPACE_DIR`, `KXMD_STATE_DIR`, `KXMD_LOGS_DIR`, `KXMD_ASSETS_DIR`, and `KXMD_DATA_PATH` move those parts; configuration always stays under `<project root>/.kxmd/`.
- **The user state root**, for machine-level state that must never be committed.
- **The user configuration directory**, `KXMD_USER_CONFIG_DIR` (default `~/.config/kxmd`), for personal `config.yaml`, global roles and workflows, and the local session token.

The user state root is `KXMD_STATE_HOME` when set; it must be an absolute path. Otherwise it depends on the operating system:

| Operating system | User state root |
|---|---|
| macOS | `~/Library/Application Support/KXMD` |
| Linux | `$XDG_STATE_HOME/kxmd`, default `~/.local/state/kxmd` |
| Windows | `%LOCALAPPDATA%\KXMD` |

The hub writes its database under the workspace of the directory it starts in. Start it from the project root so that `kxmd.db` lands in that project's `.kxmd/state/`.

## The hub store

The hub store is `.kxmd/state/kxmd.db` (or `KXMD_DATA_PATH`). Like every KXMD store, it records its schema version and refuses any other; see [Schema versions: refuse, do not migrate](#schema-versions-refuse-do-not-migrate). It has ten `STRICT` tables:

| Table | What it holds | Sensitive content |
|---|---|---|
| `agents` | Agent ID, name, purpose, project, model, host label, timestamps, and the current agent key | Agent keys in plain text |
| `messages` | Each request and reply with routing metadata and any workflow context | Request and reply bodies, as sent |
| `consumer_cursors`, `agent_sequences` | Each agent's delivery position and next message sequence | None |
| `workflow_runs` | Hub workflow runs: stages, evidence, waits, signal receipts, transitions, verified peer snapshots, hashes | Evidence strings |
| `workflow_journal` | Journal entries with category, area, stage, and attempt | Summaries, details, and evidence |
| `context_items` | Context items and state proposals with provenance and validity | Summaries, pattern-redacted |
| `leases` | Fenced leases with holder and fencing token | None |
| `sync_events` | Runtime events the hub accepted, once per project, run, and sequence | Sync-safe summaries |
| `runtime_presence` | Runtime heartbeats per project | Host label |

A coordinator message holds the rendered workflow prompt, which can include fields from the webhook payload. The raw webhook body is not stored; the run keeps only its SHA-256.

Some readers open `kxmd.db` directly and read-only: `kxmd workflow list` and `get`, `kxmd session brief`, the Claude Code SessionStart hook, and parts of `kxmd dash`. They see hub runs only on the hub's machine. The session brief and the hook also open this machine's Runtime stores read-only, and report what they found as `source`: `runtime` or `both` when a Runtime store exists, otherwise `legacy`.

## The Runtime stores

The Runtime keeps a registry for the machine and one event store for each project, all under `runtime/` in the user state root.

The **registry** is `runtime/registry.db`. Its `supervisor` table holds one row: the Runtime ID, process ID, port, a hash of the supervisor token, heartbeat, and state. Its `projects` table records each project's ID, canonical root path, project key, and home Runtime.

Each **event store** is `runtime/projects/<key>/run-events.db`. The key is the first 24 hex characters of the SHA-256 of the canonical project root. The store has 14 `STRICT` tables:

| Tables | What they hold |
|---|---|
| `runs`, `events`, `commands` | Each run with pinned revisions and a prompt hash; the append-only event log; idempotent command results |
| `run_plans`, `run_state` | The pinned compiled plan; the materialized projection |
| `attempt_capabilities` | Attempt bindings and the hash of each capability secret |
| `gate_attempts`, `gate_observations`, `gate_evidence` | Gate identity, process outcome with output hashes and sizes, and settled evidence |
| `drive_receipts` | The final receipt of each drive |
| `coordinators`, `intake_messages`, `project_controls` | Intake bindings, idempotent intake, and the project pause switch |
| `outbox` | One sync row per event, with its acknowledgement or refusal |

Gate rows are checked again every time the Runtime folds a run: their content hashes must recompute and match the events that name them, or the run is refused with a `gate_evidence_*` code such as `gate_evidence_hash_mismatch` or `gate_evidence_orphan`. A gate command that never starts fails its run with the reason `gate_start_failed`.

Next to each event store, `run-events.db.run-prompts.json` (`0600`) holds the **full prompt text** of every run. The `runs` table keeps only its hash, so the sidecar is the one place a prompt survives. Event payloads, command results, and run plans can also contain instructions, summaries, and evidence.

Every event commits in the same transaction as its outbox row. The supervisor pushes those rows to the bound hub, and a row the hub durably refuses stays parked until you run `kxmd runtime sync-retry`. See [Runtime sync](../operations/runtime-sync.md).

## Other files

| File | What it holds | Notes |
|---|---|---|
| `hub-env.json` (state root) | The raw admin token and project-token map | Written `0600` through a temporary file; the hub's primary credential file |
| `hub-binding.json` (state root) | This machine's hub URL and when it was bound | No credential |
| `runtime/supervisor.token` (state root) | The raw supervisor token | `0600`; the registry stores only its hash |
| `runtime/logs/kxmd-runtime.jsonl` (state root) | The supervisor's structured log, including sync state changes | Rotates at 2 MiB |
| `session.token` (user configuration directory) | An unsigned local session token with a tool policy | `0600`; 24-hour default lifetime |
| `.kxmd/state/hub.pid`, `hub.stop` | Hub process claim and stop request | Process control only; let `kxmd hub stop` manage them |
| `.kxmd/state/pi-sessions/<worker>/` | Pi conversation history for a supervised worker | At most `KXMD_WORKER_MAX_RUN_SESSIONS` (default 128) run histories per worker |
| `.kxmd/logs/kxmd-hub.jsonl` | The hub's structured log, without message bodies | Rotates at 10 MiB and keeps three rotated files |
| `.kxmd/logs/pi-agent-<worker>.log` | Raw Pi standard output and error | Can contain model and tool output verbatim |
| `.kxmd/logs/telemetry.jsonl` | Result envelopes from gate commands | Read by `kxmd improve` |
| `.kxmd/assets/retrospectives/<runId>.json`, `.md` | Exported retrospectives of finished hub runs | `0600`; no message bodies |

Every SQLite database also has `-wal` and `-shm` sidecars while in use. The write-ahead log can hold copies of any recent row, so treat it as sensitively as the database.

## What is stored, hashed, or never kept

**Stored as sent**, without encryption and without general redaction:

- message request and reply bodies, and rendered workflow prompts;
- workflow evidence and journal entries;
- agent keys, and the admin and project tokens in `hub-env.json`;
- Runtime prompts, event payloads, command results, and run plans;
- Pi session histories and raw Pi logs.

**Kept only as a hash:**

- the raw webhook body (`payloadHash`);
- the request and reply behind each verified peer snapshot, which therefore survives message purging;
- the Runtime prompt, in the event store's `runs` table (the sidecar keeps the text);
- attempt capability secrets and, in the registry, the supervisor token;
- gate command standard output and error, with their sizes;
- the workflow definition (`definitionHash`, computed without its secrets), and the reproduction oracle and plan hash of a hub run.

**Never persisted:** webhook signatures, which are checked and discarded, and workflow secrets, which stay in the environment variables that `secretEnv` and `signalSecretEnv` name.

## Redaction

KXMD redacts with known credential patterns, such as API keys, bearer tokens, and named token variables. It applies them to:

- the hub's structured log, which also redacts by key name;
- context item summaries and source references;
- retrospectives, ranked improvement signals, and some diagnostics;
- every Runtime event before it enters the outbox, together with the allowlist transform described in the [trust model](trust-model.md#redaction-and-what-stays-local).

Nothing redacts messages, hub workflow runs, the journal, or the Runtime's own stores at write time. Pattern redaction also misses unfamiliar secret formats, and its rule for 64-character hex strings masks ordinary SHA-256 digests too. Keep credentials out of prompts and evidence.

## Retention

| Data | How long it stays |
|---|---|
| Terminal messages (`replied`, `cancelled`, `expired`) | `KXMD_MESSAGE_RETENTION_MS` after they end; default 7 days |
| Finished hub workflow runs and their journal | 7 days after their last update; not configurable |
| Journal entries whose run is gone | 7 days |
| Superseded, rejected, or expired context items | 7 days after they end |
| Expired leases | 7 days past their deadline, so a fencing token never restarts |
| Agents, cursors, sequences, sync events, Runtime presence | Kept |
| Runtime registry and event stores | Kept; the event log is append-only |
| Retrospectives | Kept; purging a run does not remove them |

Purging a hub run also ends webhook delivery deduplication for it and removes the episodes derived from its journal. Purging superseded state limits `--as-of` queries to roughly the last 7 days.

## Schema versions: refuse, do not migrate

Each database records its schema version in SQLite's `user_version`. When a process opens a store:

- a newer store fails with `runtime_schema_newer`;
- an older store fails with `runtime_schema_outdated`;
- a store with tables but no version fails with `runtime_schema_shape_invalid`.

KXMD does not upgrade hub stores or Runtime event stores in place, because the code would otherwise have to keep working against schema shapes it no longer tests. To cross one of those versions, stop the owner, back up if you need the history, delete the store with its `-wal` and `-shm` files, and let the owner recreate it: `kxmd hub start` for `kxmd.db`, and the Runtime for event stores. The Runtime registry is the exception: schema 1 opens as schema 2, and each existing row keeps its root with `lane_of` left empty. `kxmd init` rebuilds no database. Legacy `.kxmd/config/*.json` files are refused the same way.

Every store opens in WAL mode with a 5-second busy timeout, `synchronous=NORMAL`, and foreign keys on. A database or sidecar that is a symbolic link is refused. [ADR-0003](../adr/ADR-0003-sqlite-only-store.md) records why SQLite is the only store.

## Reset a store

> [!CAUTION]
> Deleting a store erases its history for good. Back it up first if you might need it. `kxmd backup` copies the hub store and this project's Runtime event store; `kxmd backup --all-projects` adds the Runtime registry and every project's event store.

Stop every writer first, then delete each database together with its sidecars:

```bash
kxmd hub stop
kxmd runtime stop
```

- Hub messages, workflow runs, and context: `.kxmd/state/kxmd.db`, `kxmd.db-wal`, and `kxmd.db-shm`.
- Runtime runs for one project: `runtime/projects/<key>/` in the user state root, including `run-events.db`, its sidecars, and `run-events.db.run-prompts.json`.
- Runtime registration: `runtime/registry.db` and its sidecars. Deleting it alone leaves event stores that nothing points to.
- Hub credentials: `hub-env.json`, only when you intend to rotate them. The next `kxmd hub start` generates a new admin token, and every client that used the old one fails until you reconfigure it.

Never delete a live database, and never delete only the main file while its `-wal` remains. [Back up and restore](../operations/backup-and-restore.md) covers `kxmd backup` and `kxmd restore`, and [Upgrade KXMD](../operations/upgrade.md) covers version changes.

## V2 unified home layout and browser bridge

Wave 12 introduces the consolidated V2 local state layout (`kxmd.home-layout.v2`) alongside backward-compatible readers for existing stores. Setting `KXMD_HOME` (must be an absolute path) overrides the default `~/.kxmd/` root uniformly across macOS, Linux, and Windows.

| Path under `~/.kxmd/` | Owner / Purpose | Permissions |
|---|---|---|
| `config.json` | Non-secret user preferences | `0600` |
| `state.sqlite` | Consolidated WAL-mode state index (`schema_migrations`, `kv_meta`, `workspaces`, `repo_bindings`, `hub_bindings`, `sync_watermarks`, `bridge_peers`) | `0600` |
| `workspaces/<workspaceUid>/` | Per-workspace runtime state (`runs/`, `cache/`, `snapshots/`), surviving directory moves, worktrees, and multiple clones | `0700` |
| `run/bridge.sock` | Unix domain socket for the multi-profile browser bridge relay on POSIX; Windows uses a named pipe derived from the home path | `0600` |
| `logs/` | Rotated machine-level logs | `0700` |

### Immutable workspace identity

Each project checkout carries an immutable identity file at `.kxmd/workspace.json` (`kxmd.workspace-identity.v2`) with a generated `ws_<24-hex>` UID (`ensureWorkspaceUid` / `readWorkspaceUid`). Mutable runtime files live exclusively under `~/.kxmd/workspaces/<workspaceUid>/` rather than inside `.kxmd/` or `.git/kxmd/`.

### Non-destructive legacy migration

Run `kxmd state status [--json]` to inspect the resolved `~/.kxmd/` layout, current workspace UID, discovered legacy roots (`~/.config/kxmd`, `~/Library/Application Support/KXMD`, `~/.local/state/kxmd`, `%LOCALAPPDATA%\KXMD`), and migration status. Run `kxmd state migrate [--json]` to copy legacy files non-destructively into `~/.kxmd/`, leaving originals untouched and recording a receipt under `kv_meta` in `state.sqlite`.

### Reference-only auth broker

`KxmdAuthBroker` stores only credential references (`keychain://kxmd/<account>`, `op://...`, `env://...`) in `state.sqlite` and rejects raw secret literals (`sk_`, `rk_`, `pk_`, `whsec_`, `ops_`, `re_`, `ghp_`, `ghs_`, and PEM private-key blocks). When resolving `op://` references via `kxmd-op` or `op`, reveal flags are never used.

### Native Messaging and MV3 extension rehydration

The browser bridge (`com.kontextmind.kxmd.bridge`) supports both the legacy loopback relay and a local IPC endpoint with multi-profile routing (`?role=extension&profile=<id>`): a `0600` Unix domain socket (`~/.kxmd/run/bridge.sock`) on POSIX, and a named pipe (`\\.\pipe\kxmd-bridge-<id>`) on Windows. Install pinned Chromium Native Messaging host manifests (`0600`) with `kxmd browser install-native-host --extension-id <id> [--json]`. On Windows the installer writes the manifest under `~/.kxmd/run/native-messaging/` and registers HKCU NativeMessagingHosts keys for Chrome, Brave, and Chromium. Extension `0.2.0` persists its `prof_<16-hex>` ID in `chrome.storage.local`, stores bounded tab metadata in `chrome.storage.session`, and calls `chrome.debugger.getTargets()` during service-worker rehydration to restore attached tabs and badges after idle unload.

## Related

- [Trust model](trust-model.md)
- [Architecture](architecture.md)
- [Back up and restore](../operations/backup-and-restore.md)
- [Configuration file reference](../reference/config-reference.md#workspace-layout-tracked-ignored-and-state)
- [ADR-0003: SQLite as the only store](../adr/ADR-0003-sqlite-only-store.md)
