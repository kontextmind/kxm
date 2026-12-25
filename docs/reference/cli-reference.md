# KXMD CLI reference

This page documents every command and subcommand the `kxmd` operator CLI registers (`@kontextmind/kxmd`). For each command it states what the command does, which files and services it reads and writes, whether it needs a running hub or the KXMD Runtime supervisor, what `--json` returns, and the exit codes and refusal codes you are likely to see. Environment variables are described in [Environment variables and limits](configuration.md); this page names them only where a command reads them directly.

Output shown under examples was captured from a source checkout, inside a throwaway Git repository, with `HOME`, `KXMD_STATE_HOME`, `KXMD_USER_CONFIG_DIR`, and the XDG directories pointed at a temporary directory, no harness CLIs on `PATH`, and (where a hub was needed) a disposable hub on a random loopback port. Paths are shortened to `/work/proj` (the project), `/work/kxmd` (the KXMD checkout), `/state` (the user state root), and `~/.config/kxmd` (the user config directory); session tokens are replaced with `<token>`, the machine's host name with `host.local`, and long JSON is trimmed with `...`. Every command either plans under `--dry-run` without changing anything or refuses the flag (see [Dry runs](#dry-runs)); the dry-run examples were captured from the current source tree, with a digest of the throwaway tree taken before and after to confirm that nothing was written. An example captioned "Not run" was not executed for this reference because it starts a long-lived process, writes durable state, stores credentials, or calls an external service; its output is not shown.

## Contents

- [Invoking the CLI](#invoking-the-cli)
- [Global options](#global-options)
- [Output conventions](#output-conventions)
- [Where commands read and write](#where-commands-read-and-write)
- [Task to command](#task-to-command)
- Setup: [`init`](#kxmd-init), [`doctor`](#kxmd-doctor), [`config`](#kxmd-config), [`completion`](#kxmd-completion), [`trust`](#kxmd-trust)
- Hub and sessions: [`hub`](#kxmd-hub-view), [`session`](#kxmd-session), [`dash`](#kxmd-dash), [`studio`](#kxmd-studio)
- Browser bridge: [`browser-bridge`](#kxmd-browser-bridge), [`browser`](#kxmd-browser)
- Local state: [`state`](#kxmd-state)
- Harnesses, models, and roles: [`harness`](#kxmd-harness), [`plugin`](#kxmd-plugin), [`auth`](#kxmd-auth), [`update`](#kxmd-update), [`models`](#kxmd-models), [`routes`](#kxmd-routes), [`vision`](#kxmd-vision), [`role`](#kxmd-role)
- Running work: [`lane`](#kxmd-lane), [`land`](#kxmd-land), [`assign`](#kxmd-assign), [`run`](#kxmd-run), [`runs`](#kxmd-runs), [`docs`](#kxmd-docs), [`runtime`](#kxmd-runtime), [`agent`](#kxmd-agent), [`workflow`](#kxmd-workflow), [`gate`](#kxmd-gate), [`peer`](#kxmd-peer), [`task`](#kxmd-task), [`goal`](#kxmd-goal), [`suggest`](#kxmd-suggest), [`explain`](#kxmd-explain)
- Context and learning: [`context`](#kxmd-context), [`memory`](#kxmd-memory), [`skills`](#kxmd-skills), [`improve`](#kxmd-improve), [`routing`](#kxmd-routing), [`prices`](#kxmd-prices)
- Operations: [`backup`](#kxmd-backup), [`restore`](#kxmd-restore), [`tenant`](#kxmd-tenant), [`state`](#kxmd-state), [`ssh`](#kxmd-ssh), [`help`](#kxmd-help)
- [Known behavior gaps](#known-behavior-gaps)

## Invoking the CLI

An installed CLI is on `PATH` as `kxmd`. Install it as described in [Install KXMD](../start/install.md).

```bash
kxmd --help
```

```text
Usage: kxmd [options] [command]

KXMD local-first orchestration CLI
...
```

From a source checkout, run the wrapper script instead. It executes the committed `plugins/kxmd/dist/cli.js`, so run `npm run build` after changing CLI source.

```bash
node scripts/kxmd.mjs --help
```

Everywhere this page shows `kxmd`, a source checkout can substitute `node scripts/kxmd.mjs`.

Help is available at every level and exits 0:

```bash
kxmd workflow --help
```

```bash
kxmd help workflow
```

```bash
kxmd workflow help start
```

Running a command group without a subcommand prints that group's help and exits 2. Five groups have a default subcommand instead: `kxmd config` runs `config list`, `kxmd role` runs `role list`, `kxmd goal` runs `goal list`, `kxmd task` runs `task list`, and `kxmd improve` runs `improve report`. `kxmd models` opens an interactive screen.

## Global options

| Option | Argument | Default | Description |
|---|---|---|---|
| `--json` | none | off | Print machine-readable JSON |
| `--dry-run` | none | off | Plan without making changes |
| `--workspace` | `<dir>` | `.kxmd` (or `KXMD_WORKSPACE_DIR`) | Workspace directory |
| `-V`, `--version` | none | none | Print the installed kxmd version |
| `-h`, `--help` | none | none | display help for command |

- `--json`, `--dry-run`, and `--workspace` are registered on the root, on every group, and on every subcommand, so `kxmd --json config list`, `kxmd config --json list`, and `kxmd config list --json` are equivalent.
- `kxmd init` registers only `--json` and `--dry-run`. It, `kxmd trust diff`, `kxmd trust check`, `kxmd run`, and `kxmd task run` refuse `--workspace` (including a root-level `--workspace`) with exit 2 and error `workspace_option_unsupported`, because they discover the project from the current directory.
- `--workspace <dir>` resolves against `KXMD_WORKDIR` (or the current directory) and derives `config/`, `logs/`, `assets/`, and `state/` under it, overriding `KXMD_CONFIG_DIR`, `KXMD_LOGS_DIR`, `KXMD_ASSETS_DIR`, and `KXMD_STATE_DIR`. Only commands that use workspace directories are affected; see [Where commands read and write](#where-commands-read-and-write).
- `--version` ignores `--json` and prints the bare version.

```bash
kxmd -V
```

```text
0.7.1
```

## Output conventions

### JSON results

- Every JSON result carries a `schema` field. Most commands print `kxmd.cli-result.v1` with `ok` and `command` fields plus command-specific keys.
- A usage error under `--json` (unknown command or option, missing argument, or missing required option) prints one `kxmd.cli-result.v1` object on stdout and exits 2. `ok` is false, `error` is `usage_error`, `command` is the command path, and `detail` is the Commander message. Text mode still prints that message on stderr.
- Gate-style commands print a `kxmd.worker-result.v1` envelope, which adds `worker`, `createdAt`, `outcome` (`passed`, `warning`, or `failed`), and `summary`: `gate validate`, `gate artifacts-exist`, `gate degrade`, `gate signal`, `workflow signal`, `gate github watch`, and `agent worker --dry-run`. Outside `--dry-run`, the `gate` subcommands and `workflow signal` also append the envelope to `.kxmd/logs/telemetry.jsonl`.
- `session brief` prints `kxmd.session-brief.v1` and `tenant status` prints `kxmd.tenant-status.v1`.
- The `command` field is not always the words you typed: `hub stop` and `session stop` report `stop`, `session token` reports `auth token`, `routes admit` and `routes disable` report `routes admitted` and `routes disabled`, `models inventory-refresh` reports `models inventory refresh`, `workflow export` reports `retrospective export`, `gate degrade` reports `workflow degrade`, `gate signal` and `workflow signal` report `signal`, `gate github watch` reports `github watch`, `agent worker` reports `worker`, and `improve report` reports `improve`.
- A result with `ok: false` is written to stderr in both text and JSON mode; everything else goes to stdout. `runtime status` is the exception: when the supervisor is down it prints `ok: true, running: false` on stdout and exits 1.
- `peer` subcommands and `workflow checkpoint|record|wait` print the hub's result object as returned, tagged with `schema` but without `ok` or `command`. Their failures print `{"ok":false,"error":"command_failed","detail":"..."}`. Text mode prints the same JSON.
- Several error paths ignore `--json` and print one plain line on stderr: argument checks in `agent worker`, `session start`, `workflow start`, `gate degrade`, `gate signal`, and `gate github watch`; errors from `config`, `role`, `workflow definitions|remove|modify`, `goal`, `task` outside run admission, `memory`, `skills` (other than `skills create --dry-run`), `studio`, and `completion`. `suggest` and `workflow add` failures honor `--json`. Check the exit code before parsing stdout.
- Every `context` subcommand exits 1 with a Node.js stack trace and no JSON when the hub cannot be reached.
- Output is redacted. Values of environment variables whose names contain `TOKEN`, `SECRET`, `KEY`, or `PASSWORD` are replaced with `[redacted]`, and 64-character hex strings are replaced unless they appear in a known digest field such as `configRevision` or `sha256`. `session brief` and `auth token` print the session token itself, and `browser-bridge token` prints the relay token itself; treat those outputs as credentials.

### Dry runs

`--dry-run` changes nothing: no file is written, deleted, or moved, no request that changes hub or Runtime state is sent, no process is started, and no remote command runs. A command that cannot say what it would do without doing some of it refuses the flag instead of acting.

- Plan with `planned`: `backup`, `restore`, `config set`, `role add|remove|modify|resume`, `workflow add|remove|modify`, `goal create`, `task create|run|sync`, `memory note|sync`, `skills evaluate|promote|reject`, `context promote`, `context wiki-compile --out`, `auth token`, `session token`, `session brief`, and `ssh run|file|close`. Each prints its normal result plus `dryRun: true` and `planned`, a list of `{action, target}` entries whose `action` is `write`, `delete`, `move`, `request`, or `ssh`. Text mode prints `dry run: <summary>` and one indented `would <action> <target>` line per entry (`session brief` appends `dry run: would write <file>` lines to the brief instead).
- Plan in their own shape (described in each section): `init`, `run`, `runs drive|cancel`, `docs build|serve`, `runtime start|stop|sync-retry`, `hub start|stop|bind|unbind`, `session start|stop`, `agent worker`, `dash`, `studio serve`, `models inventory-refresh`, `routes admit|disable`, `update`, `completion install`, `workflow start|signal|export|checkpoint|record|wait`, every `peer` subcommand, `gate degrade|signal`, `skills create`, `improve report`, `config edit`, `state migrate`, and `browser install-native-host`. `config edit --dry-run` prints one plain frame and writes nothing. `gate github watch --dry-run` still polls GitHub but does not post the signal.
- Read-only commands run as usual, without leaving a trace: a local SQLite store is opened without creating `-wal` or `-shm` files, and `runs status|list|receipt` only attach to a running Runtime supervisor. With no supervisor running they exit 2 with `dry_run_unsupported` instead of starting one. `context wiki-compile --dry-run` still asks the hub to compile, which is a read.
- Refused: `kxmd models` (the interactive screen), `kxmd vision assert`, `kxmd prices acknowledge`, and `kxmd routes check` exit 2 with `dry_run_unsupported`. The canary cannot be planned without spawning the route and writing evidence. The CLI keeps one list of the commands that answer `--dry-run` and refuses every other command the same way before it runs, so a command added without dry-run support fails closed.

```bash
kxmd config set user.theme light --dry-run
```

```text
dry run: set user.theme = light in project config
  would write /work/proj/.kxmd/config.yaml
```

```bash
kxmd models --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"models","dryRun":true,"error":"dry_run_unsupported","detail":"this command cannot plan without making changes; rerun without --dry-run"}
```

For this page, 63 `--dry-run` invocations (every command in the first list, the refusals, and a sample of the others) ran in a throwaway project seeded with a role, a global workflow, a task, a goal, a skill candidate with passing evaluations, a WAL-mode hub store, and a backup, with no harness CLIs on `PATH`. A digest of every file under the temporary root before and after showed nothing created, changed, or removed; no Runtime supervisor was started; and the hub saw only the wiki compile. Harness probes (`update`, `suggest`, `harness list`) run the installed harness CLIs to read their versions and login state, and those CLIs can write their own files: Codex creates `~/.codex/tmp/` whenever it runs. Those 63 invocations predate `kxmd routes check`, which refuses `--dry-run` the same way.

### Exit codes

| Code | Meaning |
|---|---|
| 0 | Success, including `--help`, `--version`, and dry-run plans. |
| 1 | The command ran and failed or found a problem (see below). |
| 2 | Usage error: the command refused before acting (see below). |
| 4 | `gate github watch` timed out and posted (or, under `--dry-run`, would have posted) a signed `failed` signal. |
| other | `hub start` and `agent worker` return the exit code of the foreground process; `ssh run` returns the remote command's exit code. |

Exit 1 covers an `ok: false` result, an unreachable hub for `hub view`, permission expansions for `trust check`, a stopped supervisor for `runtime status`, missing local state, and a planning-only `init`.

Exit 2 covers an unknown command or option, a missing argument or required option, a value KXMD rejects before acting, `--workspace` where unsupported, conflicting flags, a group run without a subcommand, a removed command (`removed_command`), and `--dry-run` on a command that cannot plan (`dry_run_unsupported`). With `--json`, Commander usage errors are `usage_error` envelopes on stdout and exit 2.

## Where commands read and write

| Location | Contents | Used by |
|---|---|---|
| Project files under `<project>/.kxmd/` (reviewed in Git) | `project.yaml`, `agents/`, `workflows/`, `gates.yaml`, `repo/`, `template-provenance.yaml`, `routes.yaml`, `models/inventory.yaml`, `roles/`, `roles`, `modes.yaml`, `prices.yaml` | `init`, `trust`, `run`, `models`, `routes`, `role`, `workflow definitions\|add\|remove\|modify`, `explain`, `studio` |
| Local project records under `<project>/.kxmd/` | `config.yaml` (project scope), `goals/`, `tasks/`, `memory/`, `skills/`, `candidates/`, `backups/`, `run/ssh-sockets/` | `config`, `goal`, `task`, `memory`, `skills`, `improve`, `backup`, `ssh` |
| Workspace directories (`.kxmd/state`, `.kxmd/logs`, `.kxmd/assets`, `.kxmd/config`; moved by `--workspace` or `KXMD_*_DIR`) | hub SQLite store `state/kxmd.db` (or `KXMD_DATA_PATH`), `state/hub.pid`, `state/session-brief.json`, `state/lanes.json` (mode 0600 lane records), `logs/telemetry.jsonl`, `logs/kxmd-hub.jsonl`, `assets/sessions/`, `assets/workflows/`, `assets/improvements/`, `assets/retrospectives/`, legacy `config/agents.json` and `config/gates.json` | `hub`, `session`, `dash`, `lane`, `agent worker`, `workflow list\|get\|export`, `gate`, `improve`, `routing report` |
| User config directory (`KXMD_USER_CONFIG_DIR`, default `~/.config/kxmd`) | `config.yaml` (user scope), `session.token`, global `roles/` and `workflows/`, `roles`, `completions/` | `config --scope user`, `auth token`, `session brief\|token`, `role`/`workflow` with `--scope global`, `studio serve`, `completion install` |
| User state root (`KXMD_STATE_HOME`; macOS `~/Library/Application Support/KXMD`; Linux `$XDG_STATE_HOME/kxmd` or `~/.local/state/kxmd`; Windows `%LOCALAPPDATA%\KXMD`) | `hub-env.json` (persisted hub credentials), `hub-binding.json`, `runtime/` (Runtime supervisor registry and per-project run stores), `update.yaml`, repository bindings | `hub start\|bind\|unbind`, every hub client, `run`, `runs`, `runtime`, `tenant status`, `update`, `init --repository`, and (read-only, the project's run store) `improve` and `routing report` |

`init`, `trust`, `run`, `runs`, `docs build`, `docs serve`, `runtime sync-retry`, `tenant status`, and `studio layout` find the project root by walking up from the current directory. `improve` and `routing report` use the current directory's Git root when it holds `.kxmd/project.yaml`, to find the project's Runtime run store (and, for `improve`, its configuration and default candidate directory). `config`, `role`, `workflow definitions|add|remove|modify`, `goal`, `task`, `memory`, `skills`, `backup`, `restore`, `studio serve`, and `ssh` (socket directory) use `.kxmd` in the current directory. Run those from the project root.

## Task to command

| Task | Commands |
|---|---|
| Set up a project | [`kxmd init`](#kxmd-init), [`kxmd doctor`](#kxmd-doctor), [`kxmd trust check`](#kxmd-trust-check), [`kxmd config set`](#kxmd-config-set) |
| Start or bind a hub | [`kxmd hub start`](#kxmd-hub-start), [`kxmd hub bind`](#kxmd-hub-bind), [`kxmd hub view`](#kxmd-hub-view) |
| Check harness installs and authentication | [`kxmd harness list`](#kxmd-harness-list), [`kxmd update --dry-run`](#kxmd-update) |
| Create and drive a run | [`kxmd run`](#kxmd-run), [`kxmd runs drive`](#kxmd-runs-drive), [`kxmd runtime status`](#kxmd-runtime-status) |
| Work in an isolated checkout | [`kxmd lane`](#kxmd-lane), [`kxmd run --lane`](#kxmd-run) |
| Land the current branch | [`kxmd land`](#kxmd-land) |
| Resume the roadmap supervisor | [`kxmd supervise`](#kxmd-supervise) |
| Delegate and accept a developer assignment | [`kxmd assign`](#kxmd-assign) |
| Inspect runs | [`kxmd runs list`](#kxmd-runs-list), [`kxmd runs status`](#kxmd-runs-status), [`kxmd runs receipt`](#kxmd-runs-receipt), [`kxmd tenant status`](#kxmd-tenant-status), [`kxmd workflow list`](#kxmd-workflow-list) |
| Message peers | [`kxmd peer list`](#kxmd-peer-list), [`kxmd peer send`](#kxmd-peer-send), [`kxmd peer await`](#kxmd-peer-await), [`kxmd peer fanout`](#kxmd-peer-fanout) |
| Operate gates and evidence | [`kxmd gate validate`](#kxmd-gate-validate), [`kxmd gate artifacts-exist`](#kxmd-gate-artifacts-exist), [`kxmd gate signal`](#kxmd-gate-signal), [`kxmd workflow checkpoint`](#kxmd-workflow-checkpoint) |
| Query context and memory | [`kxmd context get`](#kxmd-context-get), [`kxmd context recall`](#kxmd-context-recall), [`kxmd memory brief`](#kxmd-memory-brief), [`kxmd memory note`](#kxmd-memory-note) |
| Read improvement and routing reports | [`kxmd improve report`](#kxmd-improve-report), [`kxmd routing report`](#kxmd-routing-report), [`kxmd prices acknowledge`](#kxmd-prices-acknowledge) |
| Back up and restore | [`kxmd backup`](#kxmd-backup), [`kxmd restore`](#kxmd-restore) |
| Update KXMD and harnesses | [`kxmd update --check`](#kxmd-update), [`kxmd update --kxmd`](#kxmd-update) |

## `kxmd init`

```text
kxmd init [--name <name>] [--project-id <id>] [--repository <id=absolute-path>]...
```

Creates, validates, repairs, resumes, or joins a KXMD project at the Git root that contains the current directory. A new project gets a minimal configuration: one coordinator agent, one implementer agent, a `test` command gate, and a `default` plan-implement-verify workflow. An existing project is validated without rewriting. Conflict-free template updates to non-authority fields are applied; authority changes, overlapping edits, and provenance-free or legacy state stay planning-only. `init` does not start a hub or the Runtime.

The starter `defaultHarness: pi` and `npm test` gate are generic settings, not repository detection. Initialized agents bind roles. Harness, model, and effort are set in `.kxmd/roles/*.yaml` and `.kxmd/models/*.yaml`. Creation and create-planning output include `guidance`: for Claude, set `defaultHarness: claude` in `.kxmd/project.yaml`; for .NET or other non-npm repositories, set `.kxmd/gates.yaml` → `gates.test.argv` to the repository's actual test command. Preflight reports an actionable prerequisite for `npm test` without a readable `package.json` test script; `task run` refuses it before creating a run.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--name` | `<name>` | Git root directory name | Project display name for a new project |
| `--project-id` | `<id>` | generated | Stable project ID for controlled provisioning |
| `--repository` | `<id=absolute-path>` | `[]` | Bind a member repository outside Git configuration |

- Global options: `--json` and `--dry-run` only; `--workspace` exits 2 with `workspace_option_unsupported`.
- `--project-id` must match `prj_` followed by 6 to 128 letters, digits, `_`, or `-`. `--repository` is repeatable; each value must be `<id>=<absolute path>`, and a repeated ID fails with `repository_binding_argument_duplicate`.
- Needs a Git repository. Does not need a hub or the Runtime.
- Writes `.kxmd/project.yaml`, `.kxmd/agents/planner.yaml`, `.kxmd/agents/writer.yaml`, `.kxmd/gates.yaml`, `.kxmd/repo/repo.yaml`, `.kxmd/workflows/default.yaml`, and `.kxmd/template-provenance.yaml`, using a `.kxmd-init-transaction` directory at the Git root while a create or repair is in flight. `planner.yaml` keeps the alias `coordinator`, and `writer.yaml` keeps the alias `implementer`. Repository bindings are written under the user state root, never into Git. `--dry-run` writes nothing.
- On an interactive terminal without `--json` or `--dry-run`, a successful create or join offers to install shell completion (suppress with `KXMD_SKIP_COMPLETION_PROMPT=1`) and to write workflow-guide agents (suppress with `KXMD_SKIP_GUIDE_SETUP_PROMPT=1`). Guided setup keeps a role only when one of its guide candidates is on a fixed map of reviewed harness/model pairs and that harness is authenticated; it writes the agent and workflow files, appends those selectors to `.kxmd/routes.yaml`, and skips every other candidate. Google candidates are not on the map and are always skipped, because the Runtime's Pi one-shot cannot reach Google's `antigravity` Pi provider yet (see [Harness routing](harness-routing.md#google-through-the-antigravity-pi-provider)).
- JSON keys: `action` (`planned`, `created`, `joined`, `repaired`, `resumed`, or `validated`), `mode`, `inspectedFrom`, `projectRoot`, `changesRequired`, `legacyInputs`, `issues`, `configRevision`, `files`, `plannedOnly`, and, when relevant, `guidance`, `localBindingFile`, `bindingsChanged`, `repairPlan`, `resumePending`, `transactionKind`.
- Exit 0 for every completed action and every dry-run plan. Exit 1 when the result is planning-only (legacy state, blocked repair, partial state without provenance) or for `initialization_failed` (with `issues`) and `initialization_io_failed`. A planning-only text result prints the reason and then one `<file>: <code>: <message>` line per validation issue, for example `.kxmd/workflows/first.yaml: gate_outcome_impossible: ...`.

Preview what a new project would contain:

```bash
kxmd init --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"init","action":"planned","mode":"create","inspectedFrom":"/work/proj","projectRoot":"/work/proj","changesRequired":true,"legacyInputs":[],"issues":[],"files":[".kxmd/agents/planner.yaml",".kxmd/agents/writer.yaml",".kxmd/gates.yaml",".kxmd/models/claude-fable.yaml",".kxmd/models/grok-grok-4-7.yaml",".kxmd/project.yaml",".kxmd/repo/repo.yaml",".kxmd/roles/planner.yaml",".kxmd/roles/writer.yaml",".kxmd/routes.yaml",".kxmd/template-provenance.yaml",".kxmd/workflows/default.yaml"],"plannedOnly":true}
```

Create the project:

```bash
kxmd init --name "Demo"
```

```text
initialized KXMD project at /work/proj
```

Validate it again later:

```bash
kxmd init --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"init","action":"validated","mode":"ready",...,"configRevision":"sha256:80457232cbfc...","files":[],"plannedOnly":false}
```

Join a cloned multi-repository project (Not run):

```bash
kxmd init --repository api=/absolute/path/to/api
```

## `kxmd doctor`

```text
kxmd doctor [--offline]
```

Read-only check of harnesses, project policy, hub scope, and onboarding state. `--offline` skips live harness auth probes. `--dry-run` runs the same read-only report. The command writes nothing.

- Reads harness detection, `.kxmd/project.yaml` when a project is present, the hub binding, and `<KXMD_USER_CONFIG_DIR>/onboarding.json`. No hub is required.
- JSON keys: `version`, `installKind`, `harnesses`, `project`, `hub`, `onboarding`.
- Exit 0 when the report is complete, including when a harness is missing or logged out.

Captured outside a project, with no harness CLIs on `PATH`:

```bash
kxmd doctor --offline
```

```text
kxmd module v0.7.231 (source)
project: none
hub: unbound
onboarding: not run
harnesses: opencode=missing, claude=missing, kimi=missing, codex=missing, grok=missing, agy=missing
```

```bash
kxmd doctor --offline --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"doctor","version":"0.7.231","installKind":"source","harnesses":[{"id":"opencode","detected":false,"authenticated":false,"version":null,"issues":[]},{"id":"claude","detected":false,"authenticated":false,"version":null,"issues":[]},{"id":"kimi","detected":false,"authenticated":false,"version":null,"issues":[]},{"id":"codex","detected":false,"authenticated":false,"version":null,"issues":[]},{"id":"grok","detected":false,"authenticated":false,"version":null,"issues":[]},{"id":"agy","detected":false,"authenticated":false,"version":null,"issues":[]}],"project":{"present":false,"root":null},"hub":{"scope":"unbound","url":null,"hubEnvPresent":false},"onboarding":{"present":false,"setupVersion":null}}
```

## `kxmd config`

Reads and writes personalization settings (`kxmd.config.v1`). The merged view layers built-in defaults, the user file `<KXMD_USER_CONFIG_DIR>/config.yaml`, and the project file `.kxmd/config.yaml` in the current directory. `kxmd config` with no subcommand runs `config list`. None of the subcommands needs a hub.

### `kxmd config list`

```text
kxmd config list
```

Prints the resolved configuration. Text output shows `schema`, `user`, `defaults`, `dash`, `sync`, and `loadedFrom`; the JSON `config` object also contains `hub`, `improvement`, `routing`, and `telemetry`. An empty `loadedFrom` means no file supplies values yet.

No command-specific options.

- Reads only. JSON keys: `config`.
- Exit 0; exit 1 with a plain `config list failed:` line when a file cannot be parsed.

```bash
kxmd config list
```

```text
schema: kxmd.config.v1
user:
  theme: dark
  preferredCritics:
    - reviewer-arch
    - reviewer-cli
  tokenBudget: 16000
defaults:
  workflow: software-engineering/feature-implementation
  harness: pi
dash:
  defaultScreen: agents
  refreshIntervalMs: 1000
  autoOpen: false
sync:
  defaultTracker: none
loadedFrom: {}
```

```bash
kxmd config list --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"config list","config":{"schema":"kxmd.config.v1",...,"hub":{"autoStart":"background"},...,"loadedFrom":{}}}
```

### `kxmd config get`

```text
kxmd config get <key>
```

Prints one value by dotted key from the merged view.

- Arguments: `<key>`, a dotted path such as `hub.autoStart`.
- No command-specific options. Reads only.
- An unknown key prints `(undefined)` (JSON: no `value` key) and exits 0.
- JSON keys: `key`, `value`.

```bash
kxmd config get hub.autoStart
```

```text
background
```

```bash
kxmd config get defaults.harness --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"config get","key":"defaults.harness","value":"pi"}
```

### `kxmd config set`

```text
kxmd config set <key> <value> [--scope user|project]
```

Writes one value into exactly one scope file.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--scope` | `<scope>` | `project` | Configuration scope: user or project (default: project) |

- Arguments: `<key>` (dotted path) and `<value>`. The value is parsed as JSON when it parses (`true`, `5`, `"text"`, `{"a":1}`); otherwise it is stored as a string. Keys are not validated.
- `--scope user` writes `<KXMD_USER_CONFIG_DIR>/config.yaml`; any other value writes `.kxmd/config.yaml` in the current directory.
- Mutates. `--dry-run` names the file it would write and writes nothing.
- JSON keys: `key`, `value`, `scope` (plus `dryRun` and `planned` under `--dry-run`). Exit 1 with a plain `config set failed:` line on error.

```bash
kxmd config set user.theme light --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"config set","key":"user.theme","value":"light","scope":"project","dryRun":true,"planned":[{"action":"write","target":"/work/proj/.kxmd/config.yaml"}]}
```

Stop harness extensions from starting a hub (Not run):

```bash
kxmd config set hub.autoStart off --scope user
```

### `kxmd config edit`

```text
kxmd config edit --scope project|user
```

Opens the terminal editor for one fixed list of scalar `kxmd.config.v1` preferences. The same editor is `/kxmd config` inside the OMP/Pi TUI, and that command mounts only when the session mode is `tui`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--scope` | `project` or `user` | none | Which file a write or clear changes. Required |

- `--scope project` writes `.kxmd/config.yaml` and shows built-in, then user, then project. `--scope user` writes `$KXMD_USER_CONFIG_DIR/config.yaml` (default `~/.config/kxmd/config.yaml`) and shows built-in, then user. The project file does not mask the user view.
- A write checks the section and field together, then checks the value. A refusal leaves that file's bytes unchanged. Clear deletes only that scope's key.
- The editor accepts workflow and harness ids that contain `@`. Whitespace and control characters are refused.
- A stored scalar whose runtime type does not match the field is shown with `stored type does not match this field`. The text `true` is not a boolean.
- It does not edit hub URLs, key references, credentials, arrays, dynamic maps, roster, routes, gates, roles, or workflow YAML. `kxmd config get`, `set`, and `list` are unchanged and still accept keys this editor does not.
- No TTY, and `--dry-run`, each print one plain frame and write nothing. `--json`, or a scope other than `project` or `user`, exits 2 and writes nothing.

```bash
kxmd config edit --scope project --dry-run
```

```text
KXMD configuration
...
```

## `kxmd completion`

```text
kxmd completion <bash|zsh|fish>
```

Prints a shell completion script to stdout. With no shell, prints `usage: kxmd completion <bash|zsh|fish> | kxmd completion install [--shell <shell>] [--no-path]` on stderr and exits 2; an unsupported shell exits 1. The script is printed as text even with `--json`. The generated command list lags the CLI (see [Known behavior gaps](#known-behavior-gaps)).

- Arguments: `[shell]`, one of `bash`, `zsh`, `fish` (or the `install` subcommand).
- Reads only.

Print the bash script:

```bash
kxmd completion bash
```

```text
#!/usr/bin/env bash
# Bash completion for kxmd
...
```

Save the zsh script into a directory on your `fpath` (Not run):

```bash
kxmd completion zsh > ~/.zfunc/_kxmd
```

### `kxmd completion install`

```text
kxmd completion install [--shell <shell>] [--no-path]
```

Installs tab completion for the detected or given shell and, unless `--no-path` is set, adds the directory containing `kxmd` to `PATH` in the shell's rc file.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--shell` | `<shell>` | detected from `$SHELL` | Shell to install for (bash, zsh, fish; default: detect from $SHELL) |
| `--no-path` | none | off | Only install completion; do not add a PATH entry |

- Writes `<KXMD_USER_CONFIG_DIR>/completions/kxmd.<shell>` and a source stanza in `~/.bashrc` (or `~/.bash_profile`) or `$ZDOTDIR/.zshrc` (or `~/.zshrc`); fish writes `~/.config/fish/completions/kxmd.fish` (or under `XDG_CONFIG_HOME`) and needs no rc edit. Idempotent. Honors `--dry-run`.
- JSON keys: `shell`, `scriptPath`, `rcFile`, `rcModified`, `alreadyInstalled`, `path`, `dryRun`. Exit 1 with `shell_not_detected` when the shell cannot be determined.

Preview the change (Not run):

```bash
kxmd completion install --shell zsh --dry-run
```

## `kxmd trust`

Compares the authority-bearing fields of the project configuration against a base Git revision. The base is materialized into a temporary shadow with a sanitized environment; nothing in the project is written. Both subcommands refuse `--workspace` (exit 2) and need no hub.

The comparison covers the loaded bundle only: `project.yaml`, `agents/`, `models/`, `workflows/`, `gates.yaml`, `project/env.yaml`, and each member repository's `repo.yaml` and `env.yaml`. It does not read `routes.yaml`, `roles/`, `the role files`, or `prices.yaml`, so a new route admission, roster entry, developer policy route, or price change never counts as an expansion. Review those files by hand.

### `kxmd trust diff`

```text
kxmd trust diff [--base <revision>]
```

Prints the structured `kxmd.permission-diff.v1` report: every authority-bearing change classified as an expansion, narrowing, or neutral change, with per-field value hashes.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--base` | `<revision>` | `HEAD` | Base Git revision (default: HEAD) |

- Reads only. Exit 0 even when expansions exist.
- JSON keys: `baseRevision`, `candidateRevision`, `requiresReview`, `expansions`, `narrowings`, `neutralChanges` (counts), `changes` (each with `resource`, `path`, `field`, `direction`, `summary`, `baseValueSha256`, `candidateValueSha256`).
- Errors: `trust_diff_failed` with `issues` (for example `resource_missing` when the base revision has no `.kxmd/project.yaml`), `trust_diff_io_failed`. Both exit 1.

After widening the coordinator's repository access from `read` to `write`:

```bash
kxmd trust diff
```

```text
permission diff: sha256:80457232cbfc… -> sha256:7428fde55ca4…
EXPANSION  .kxmd/agents/planner.yaml /repositories/control repository-access changed (expansion)
1 expansion(s) require explicit reviewed trust action
```

Compare against an older commit:

```bash
kxmd trust diff --base main --json
```

Not run against `main`; a base without `.kxmd/project.yaml` fails with `resource_missing`.

### `kxmd trust check`

```text
kxmd trust check [--base <revision>]
```

Same comparison as `trust diff`, but exits 1 when any expansion exists so an authority-widening change cannot merge without review. Formatting and description-only changes never fail the check.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--base` | `<revision>` | `HEAD` | Base Git revision (default: HEAD) |

- Reads only. JSON keys are the same as `trust diff`; `ok` is `false` when review is required.
- Exit 0 with no expansions, 1 with expansions or on failure.

```bash
kxmd trust check
```

```text
permission diff: sha256:80457232cbfc… -> sha256:7428fde55ca4…
EXPANSION  .kxmd/agents/planner.yaml /repositories/control repository-access changed (expansion)
1 expansion(s) require explicit reviewed trust action
trust check failed: review every expansion above before merging
```

```bash
kxmd trust check --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"trust check",...,"requiresReview":true,"expansions":1,"narrowings":0,"neutralChanges":0,"changes":[{"resource":".kxmd/agents/planner.yaml","path":"/repositories/control","field":"repository-access","direction":"expansion",...}]}
```

<a id="hub-commands"></a>

## `kxmd hub`

Starts, inspects, and stops the local KXMD hub, and binds this machine to a hub. Hub clients pick their target in this order: `KXMD_SERVER_URL`, the binding written by `kxmd hub bind`, then `http://127.0.0.1:7331`.

### `kxmd hub view`

```text
kxmd hub view
```

Calls `GET /health` and `GET /ready` on the target hub and reports whether the URL is loopback or remote, plus the mode, project id, and key source in effect. A probe counts only when the response is JSON (`application/json`, or `text/plain` with a JSON object) of the hub shape: `/health` is `{ "ok": true, "agents": <number> }` and `/ready` is `{ "ok": true, "storage": "sqlite"|"memory" }`. An HTTP 200 HTML login page, or a 30x redirect, is not healthy. The JSON `health` and `ready` fields then hold `{ "error": "auth_proxy" }` and never the HTML. The key source is the one that would supply the token: `env:<NAME>` only when that variable is non-empty, `op:<ref>`, `token-command`, `hub-env`, or `missing`. The token is not printed.

No command-specific options.

- Needs a hub to succeed. Reads only.
- JSON keys: `target` (`url`, `scope`, and `source: "env"` when `KXMD_SERVER_URL` overrides a binding), `identity` (`mode`, `modeSource`, `url`, `urlSource`, `project`, `projectSource`, `keySource`), `health`, `ready`, and `hint` when both probes are unreachable or time out. An unreachable hub reports `{"error":"hub_unreachable"}` for both probes. On a loopback URL the hint is `Nothing is listening on this loopback URL. Start a local hub with kxmd hub start.` A remote URL names `kxmd hub bind`. An auth proxy or redirect reports `{"error":"auth_proxy"}` and has no hint.
- Exit 0 when both probes succeed, 1 otherwise. A cloud mode with no resolvable key exits 2 with `cloud_token_missing`.

```bash
kxmd hub view
```

```text
hub health=true ready=true · loopback hub · mode=local project=prj_example (.kxmd/project.yaml id) key=hub-env
```

```bash
kxmd hub view --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"hub view","target":{"url":"http://127.0.0.1:46315","scope":"loopback"},"health":{"ok":true,"agents":0},"ready":{"ok":true,"storage":"sqlite"}}
```

### `kxmd hub start`

```text
kxmd hub start
```

Runs the hub in the foreground through `scripts/kxmd-hub.mjs`, passing the workspace directories and `KXMD_SERVER_URL` to it. The hub listens on `KXMD_HOST` (default `127.0.0.1`) and `KXMD_PORT` (default `7331`) and refuses a non-loopback bind without `KXMD_AUTH_TOKEN`. When `KXMD_AUTH_TOKEN` is unset, the admin token is read from, or generated once into, `hub-env.json` under the user state root.

No command-specific options.

- Writes `.kxmd/state/hub.pid`, the SQLite store `.kxmd/state/kxmd.db` (or `KXMD_DATA_PATH`), and `.kxmd/logs/kxmd-hub.jsonl`.
- On installs other than a source checkout, prints a cached update notice and refreshes it from the release source.
- `--dry-run` prints the plan (JSON key `workspace`) and starts nothing. Otherwise there is no JSON result; the exit code is the hub process's exit code.

Start a hub on a chosen port:

```bash
KXMD_PORT=46315 KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd hub start
```

```text
kxmd hub listening at http://127.0.0.1:46315; storage=/work/proj/.kxmd/state/kxmd.db; auth=token
```

```bash
kxmd hub start --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"hub start","dryRun":true,"workspace":"/work/proj/.kxmd"}
```

### `kxmd hub stop`

```text
kxmd hub stop [--wait-ms <ms>]
```

Requests a generation-matched shutdown of every managed hub and worker in the workspace by writing `hub.stop` and `worker-*.stop` control files next to the live `*.pid` claims, then waits for the claims to clear. An orphaned hub server whose wrapper died is sent `SIGTERM`, then `SIGKILL` if it lingers.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--wait-ms` | `<ms>` | `5000` | How long to wait for PID files to clear |

- `--wait-ms` is clamped to 100 through 30000.
- Mutates process state. `--dry-run` lists the PID files (JSON key `pidFiles`) and signals nothing.
- JSON keys: `requested`, `stopped`, `timedOut`, `orphans` (when any), `ignored`.
- Exit 1 when the state directory has no claims (`no_pid_files`), when no claim belongs to a live process, or when the wait times out.

```bash
kxmd hub stop --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"stop","dryRun":true,"pidFiles":["hub.pid"]}
```

```bash
kxmd hub stop --wait-ms 8000 --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"stop","requested":["hub.pid"],"stopped":["hub.pid"],"timedOut":[],"ignored":[]}
```

### `kxmd hub bind`

```text
kxmd hub bind <url> [--cloud] [--token-env <name>] [--token-command <command>] [--key-op <op://vault/item/field>] [--force]
```

Binds this machine to a running hub by writing the binding under the user state root and the non-secret endpoint (mode, URL, project id, key reference) into `.kxmd/config.yaml`, then probes the hub's health for up to 300 ms. A local bind writes `hub-binding.json` (`schema`, `url`, `boundAt` only). A `--cloud` bind writes `hub-binding.cloud.json` and leaves a three-key local file in place, or omits `hub-binding.json`, so a 0.7.159 reader does not throw `malformed hub binding` and stop sync. `--token-command` is stored only in that cloud file, not in `.kxmd/config.yaml`. Every hub client uses that endpoint when `KXMD_SERVER_URL` is unset. The token is never written.

- Arguments: `<url>`, Hub base URL (http or https).
- A URL with credentials, a query, a fragment, or a scheme other than http or https fails with `hub_url_invalid` (exit 2).
- A remote (non-loopback) URL is refused with `hub_bind_unauthenticated` (exit 2, `nextAction: "export_kxmd_auth_token"`) unless a credential for the current project resolves from `KXMD_AUTH_TOKEN` or the persisted `hub-env.json`. A malformed record fails with `hub_credential_unreadable` (exit 2). A loopback URL without `--cloud` still binds with no credential.
- `--cloud` marks the binding remote even when the URL is a loopback forward. It requires `--token-env`, `--token-command`, `--key-op`, or a combination. The token is not written. A non-empty variable wins; otherwise an `op://` reference is read with `op read`, or the command runs. `--token-command` without `--cloud` fails with `cloud_flag_required`. `--token-env` and `--key-op` are also valid on a local bind and are stored only as references in config. A missing cloud source later fails with `cloud_token_missing` and does not fall back to hub-env. See [Cross-box peer attach](../operations.md#cross-box-peer-attach).
- The probe accepts a kxmd `/health` body. A timeout (`health=unknown`) or a connection failure (`health=off`) still writes the binding. An HTML login page or a 30x redirect is `hub_not_kxmd` (exit 2, `kind` `auth_proxy` or `redirect`) and writes nothing. The error names an auth proxy or a redirect. `--force` writes anyway. `https://hub.kxmd.dev` is an Authentik login page; clients use the SSH forward at `http://127.0.0.1:17331`.
- Mutates the binding file and `.kxmd/config.yaml`. `--dry-run` validates and prints the plan without writing.
- JSON keys: `url`, `scope`, `file`, `configFile`, `project`, `health` (`on`, `off`, or `unknown`), `probeMs`. A cloud bind also returns `cloud`, and `tokenEnv` or `tokenCommand` when set.

```bash
kxmd hub bind http://127.0.0.1:7331 --dry-run
```

```text
would bind hub http://127.0.0.1:7331 (loopback)
```

```bash
kxmd hub bind https://hub.example.com --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"hub bind","error":"hub_bind_unauthenticated","url":"https://hub.example.com","scope":"remote","project":"proj","nextAction":"export_kxmd_auth_token","hint":"export KXMD_AUTH_TOKEN (or point KXMD_STATE_HOME at the hub-env record that already holds one), then re-run; the hub itself requires a token beyond loopback (needs a token for project proj)"}
```

### `kxmd hub unbind`

```text
kxmd hub unbind
```

Removes this machine's hub binding, including a malformed binding record, and clears `hub.mode` in `.kxmd/config.yaml`. The `hub.local` and `hub.cloud` blocks stay.

No command-specific options.

- Mutates the binding file. `--dry-run` prints the file it would remove.
- JSON keys: `url`, `file`. Exit 1 with `hub_not_bound` when there is no binding.

```bash
kxmd hub unbind --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"hub unbind","dryRun":true,"file":"/state/hub-binding.json"}
```

## `kxmd session`

Session manifests, process claims, the session-start briefing, and local session tokens. None of these commands launches an agent.

### `kxmd session status`

```text
kxmd session status
```

Lists the `*.pid` claim files and `worker-recovery-*.json` envelopes in the workspace state directory and whether each claimed process is alive. It does not read session manifests.

No command-specific options.

- Reads only. No hub needed.
- JSON keys: `claims` (`file`, `role`, `pid`, `startedAt`, `live`), `recoveries` (`file`, `reason`, `agentName`, `project`, `createdAt`, `runId`, `stageId`, `freshSession`).

```bash
kxmd session status
```

```text
0 session claim(s), 0 recovery envelope(s)
```

With a hub running:

```bash
kxmd session status --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"session status","claims":[{"file":"hub.pid","role":"hub","pid":81619,"startedAt":"2026-09-23T13:53:08.896Z","live":true}],"recoveries":[]}
```

### `kxmd session brief`

```text
kxmd session brief [--status] [--token]
```

Prints recent tasks (workflow runs) and plans (journal entries) from the local hub store, with a status line for harness chrome. It probes the hub at `KXMD_SERVER_URL` or the bound URL for up to 300 ms; with neither set it reports the hub as off (`evidence: "unconfigured"`). It never starts a hub and never prints message bodies.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--status` | none | off | Print only the status line |
| `--token` | none | off | Issue interactive session token with operator policy |

- Side effects: on first use it mints a 24-hour operator session token and writes it to `<KXMD_USER_CONFIG_DIR>/session.token` (mode 0600), and it caches the brief in `.kxmd/state/session-brief.json`. Under `--dry-run` it still probes the hub and prints the brief, but it mints no token, writes neither file, and appends a `dry run: would write <file>` line for each (JSON: `dryRun` and `planned`); with no saved token the output carries no token. `--token --dry-run` plans only the token file.
- The default text output ends with the session token, and `--token` prints only the token. Treat the output as a credential.
- JSON (`kxmd.session-brief.v1`) keys: `generatedAt`, `staleSeconds`, `source`, `hub` (`state`, `evidence`, `online`, `url`, `scope`), `stats`, `tasks`, `plans`, `statusLine`, `widgetLines`, `sessionToken`.
- The status line omits cost because harness-native bands already own that signal. The work widget includes known metered cost and suppresses unknown cost.

```bash
kxmd session brief
```

```text
kxmd · dirty

No recent tasks or plans.

Session token: <token>
```

```bash
kxmd session brief --status
```

```text
kxmd
```

```bash
kxmd session brief --json
```

```text
{"schema":"kxmd.session-brief.v1","generatedAt":"2026-09-23T13:49:55.253Z","staleSeconds":5,"source":"legacy","hub":{"state":"off","evidence":"probed","online":false,"url":"http://127.0.0.1:59998","scope":"loopback"},"stats":{"activeTasks":0,"waitingTasks":0,"planCount":0,"inbox":0,"runTotal":0},"tasks":[],"plans":[],"statusLine":"kxmd · hub:off",...,"sessionToken":"<token>"}
```

Before the first token exists:

```bash
kxmd session brief --status --dry-run
```

```text
kxmd · dirty
dry run: would write ~/.config/kxmd/session.token
dry run: would write /work/proj/.kxmd/state/session-brief.json
```

### `kxmd session token`

```text
kxmd session token [--status] [--clear] [--issue]
```

Identical to [`kxmd auth token`](#kxmd-auth-token), including its JSON (`command` is `auth token`).

| Option | Argument | Default | Description |
|---|---|---|---|
| `--status` | none | off | Check status of the active session token |
| `--clear` | none | off | Clear persisted disk session token |
| `--issue` | none | off | Force issuing a fresh session token |

```bash
kxmd session token --status --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"auth token","source":"disk","valid":true,"sessionId":"session-280238cf-867f-4852-a09a-0ae88fe5d01c","issuedAt":"2026-09-23T13:49:55.195Z","expiresAt":"2026-09-24T13:49:55.195Z","path":"~/.config/kxmd/session.token"}
```

### `kxmd session start`

```text
kxmd session start (--workflow <id> | --mix <names>) [--id <id>]
```

Writes a `kxmd.session.v1` manifest and creates asset directories. It does not start any process or dispatch a workflow.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--id` | `<id>` | `session_<12 hex>` | Session id |
| `--workflow` | `<id>` | none | Workflow definition id |
| `--mix` | `<names>` | none | Comma-separated agent and gate names |

- Exactly one of `--workflow` or `--mix` is required (exit 2 otherwise).
- Names are resolved against the legacy workspace files `.kxmd/config/agents.json` and `.kxmd/config/gates.json`. A project created by `kxmd init` has neither, so `--mix` fails there with `unknown worker name in session roster` (exit 2) and `--workflow` records an empty roster.
- Writes `.kxmd/assets/sessions/<id>/session.json` with `inputs/` and `outputs/`; `--workflow` also creates `.kxmd/assets/workflows/<id>/{inputs,outputs,generated}`. `--dry-run` writes nothing.
- JSON keys: `session` (`schema`, `id`, `host`, `mode`, `workers`, `createdAt`, `assetDir`, `workflowId`), `created`, `dryRun`.

```bash
kxmd session start --id demo --workflow default --dry-run
```

```text
session demo (workflow)
```

```bash
kxmd session start --id review-pass --mix reviewer,test-gate
```

Not run: needs `.kxmd/config/agents.json` and `gates.json` entries with those names.

### `kxmd session stop`

```text
kxmd session stop [--wait-ms <ms>]
```

The same operation as [`kxmd hub stop`](#kxmd-hub-stop): it stops every managed hub and worker in the workspace and is not scoped to one session.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--wait-ms` | `<ms>` | `5000` | How long to wait for PID files to clear |

```bash
kxmd session stop --dry-run
```

```text
would signal pid files
```

## `kxmd dash`

```text
kxmd dash [--screen <name>]
```

Opens the live dashboard over the hub's server-sent events and a read-only snapshot of the local hub store. On a terminal it is interactive (`1`–`7` switch tabs, `h` help, `q` quit). Without a terminal it prints one plain snapshot and exits.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--screen` | `<name>` | `agents` | agents, tasks, workflows, plans, inbox, procs, or spend |

- Needs a hub for live data. Treat it as an observer: its action keys `a`, `r`, `s` and `c` post to hub routes that do not exist, so they change nothing even though the status line reports success, and `d` creates a git branch and worktree (see [Monitor KXMD](../operations/monitoring.md#watch-live-work-with-kxmd-dash)).
- `--json` is refused (exit 2); use `kxmd hub view`. An unknown screen exits 2 with `unknown_screen`. `--dry-run` prints `serverUrl`, `transport`, and `screen`.

```bash
kxmd dash --screen workflows
```

```text
 kxmd dash       ● hub ok  ● ready  live ops  0/5 online  updated 13:53:46 UTC · http://127.0.0.1:46315
  1 Agents 0/5   2 Tasks 0  [3 Workflows 0]  4 Plans 0   5 Inbox 0   6 Procs 1/1   7 Spend 0
 list                          detail
 Nothing here yet              No run selected
 tab Workflows · list · 1–7 tabs · h help · a/r/d/s/c · q quit · live
```

```bash
kxmd dash --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"dash","dryRun":true,"serverUrl":"http://127.0.0.1:59998","transport":"sse"}
```

## `kxmd studio`

Web Studio layout utilities. Neither subcommand needs a hub.

### `kxmd studio layout`

```text
kxmd studio layout [workflowPath]
```

Compiles a workflow definition and prints the Studio layout JSON (`kxmd.studio-layout.v1`): a stepper, a DAG of nodes and edges, and role swimlanes. Without a path it reads `.kxmd/workflows/default.yaml` under the discovered project root, or a built-in sample workflow when that file does not exist. Swimlane timings are placeholders, and `workflowId` is always reported as `default`.

- Arguments: `[workflowPath]`, a workflow YAML file.
- No command-specific options. Reads only. Text mode prints the same layout as indented JSON.
- JSON keys: `layout` (`schema`, `workflowId`, `generatedAt`, `stepper`, `dag`, `temporalSwimlanes`).

```bash
kxmd studio layout --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"studio layout","layout":{"schema":"kxmd.studio-layout.v1","workflowId":"default",...,"stepper":[{"id":"plan","label":"plan","kind":"agent","status":"pending"},{"id":"implement",...},{"id":"verify","label":"verify","kind":"gate","status":"pending"}],...}}
```

### `kxmd studio serve`

```text
kxmd studio serve [-p <port>] [--host <host>] [--token <token>]
```

Serves the Web Studio on `http://127.0.0.1:4242` until interrupted. It serves `/`, `/health`, `GET /api/layout`, and `POST /api/mutate`. The plan comes from `.kxmd/workflows/default.yaml` in the current directory, or the first YAML file in `.kxmd/workflows/`.

> [!WARNING]
> Every response carries `Access-Control-Allow-Origin: *`, so any web page open in a browser on this machine can read `/api/layout` (your workflow plan). `POST /api/mutate` requires `Authorization: Bearer <session token>` only when a session token resolves (`--token`, `KXMD_SESSION_TOKEN`, or the on-disk token); with none, it accepts any caller. An allowlisted command name gets HTTP 501 with `ok: false`, `executed: false`, `mappedToCli: false` and `error: "mutation_handler_missing"`, because `kxmd studio serve` wires no mutation handler; it executes nothing. Keep the default loopback `--host`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `-p`, `--port` | `<port>` | `4242` | Port to bind (default: 4242) |
| `--host` | `<host>` | `127.0.0.1` | Host address to bind |
| `--token` | `<token>` | `KXMD_SESSION_TOKEN`, then the on-disk session token | Session token for mutation authentication |

- Honors `--dry-run` (JSON keys `port`, `host`). A live server prints `port`, `host`, `url` and runs until `SIGINT` or `SIGTERM`.

```bash
kxmd studio serve --dry-run
```

```text
would start studio server on http://127.0.0.1:4242
```

```bash
kxmd studio serve --port 5000
```

Not run: starts a long-lived server.

## `kxmd browser-bridge`

Utilities for the local Brave or Chromium Browser Bridge. The unpacked MV3 extension talks to a token-authenticated loopback relay at `127.0.0.1:17339`. The `kxmd_browser_*` tools use that relay from the MCP server and the Pi extension, and they do not need a hub. Playwright tests stay on Obscura. This command does not start a Steel session.

`--dry-run` is refused (exit 2, `dry_run_unsupported`).

### `kxmd browser-bridge path`

```text
kxmd browser-bridge path
```

Prints the unpacked extension directory. Load that directory in `brave://extensions` or `chrome://extensions` with Developer mode. Text mode prints the path. JSON keys: `command` (`browser-bridge.path`), `extensionDir`.

### `kxmd browser-bridge token`

```text
kxmd browser-bridge token [--path]
```

Prints the relay token. The first call without `--path` creates `browser-bridge.token` at mode `0600` on POSIX under `KXMD_BROWSER_BRIDGE_TOKEN_PATH`, or under `KXMD_USER_CONFIG_DIR` (default `~/.config/kxmd`) when that override is unset. Windows does not honor that mode. `KXMD_BROWSER_BRIDGE_TOKEN`, when set, is printed and no file is written. `--path` prints only the token file path and does not create the file. Text mode prints the token alone. JSON keys: `command` (`browser-bridge.token`), `tokenPath`, and `token` unless `--path` was set. Treat the token as a credential.

On first connect the extension pairs itself and pins its id in `browser-bridge.extension-id` next to the token file. This command remains the manual override.

### `kxmd browser-bridge status`

```text
kxmd browser-bridge status
```

Prints the relay port, extension directory, and token path. It does not open the relay. The port is `KXMD_BROWSER_BRIDGE_PORT` or `17339`. Text mode prints `port=`, `extension=`, and `tokenPath=`. JSON keys: `command` (`browser-bridge.status`), `port`, `extensionDir`, `tokenPath`.

## `kxmd browser`

Native Messaging host utilities for the local Browser Bridge. `native-host` is the Chromium stdio entrypoint. `install-native-host` writes pinned manifests and, by default, a host shim under `~/.kxmd/run/`.

### `kxmd browser native-host`

```text
kxmd browser native-host [origin]
```

Runs the Native Messaging stdio bridge to the local relay (`~/.kxmd/run/bridge.sock` on POSIX, a named pipe on Windows). Chrome starts this process; it is not an interactive operator command.

### `kxmd browser install-native-host`

```text
kxmd browser install-native-host --extension-id <id> [--host-binary <path>] [--dry-run] [--json]
```

Writes Chromium Native Messaging host manifests restricted to the given 32-character extension ID. `--extension-id` is repeatable. Without `--host-binary`, the command writes a host shim (`kxmd-native-host` on POSIX, `kxmd-native-host.cmd` on Windows). `--dry-run` prints the shim and target paths and writes nothing. On POSIX, manifests land in the Chrome, Brave, and Chromium user NativeMessagingHosts directories. On Windows, one manifest is written under `~/.kxmd/run/native-messaging/` and HKCU NativeMessagingHosts keys are registered. JSON keys include `command` (`browser.install-native-host`), `hostBinaryPath`, `shimPath`, `writtenPaths` or `targetPaths`, and `allowedOrigins`.

## `kxmd state`

Unified `~/.kxmd/` home layout. `KXMD_HOME` overrides the root when it is an absolute path.

### `kxmd state status`

```text
kxmd state status [--json]
```

Reads the resolved layout, workspace UID, legacy roots, and migration receipt. Opens `state.sqlite` read-only and does not create `-wal` or `-shm` files. JSON keys: `command` (`state.status`), `layout`, `workspaceIdentity`, `legacyRoots`, `stateDbExists`, `migrationReceipt`.

### `kxmd state migrate`

```text
kxmd state migrate [--dry-run] [--json]
```

Copies legacy config and state files into `~/.kxmd/` without deleting the originals, then records a receipt in `state.sqlite`. `--dry-run` prints the layout and discovered legacy roots and writes nothing. JSON keys: `command` (`state.migrate`), `receipt`, or `dryRun` plus `layout` and `legacyRoots`.

## `kxmd vision`

Judge one captured screenshot through an admitted Pi route. The gate sends a bounded yes/no prompt and accepts only `{"verdict": true}` or `{"verdict": false}`. Any other answer fails closed. It does not replace a Playwright assertion.

### `kxmd vision assert`

```text
kxmd vision assert --image <path> --question <text> [--route <id>] [--timeout-ms <n>] [--expect <true|false>]
```

| Option | Argument | Default | Description |
|---|---|---|---|
| `--image` | `<path>` | required | Screenshot file. A missing file fails closed with `image unreadable` |
| `--question` | `<text>` | required | Yes/no assertion, trimmed to 500 characters inside the prompt |
| `--route` | `<id>` | `openrouter/z-ai/glm-5.3-flash` | Admitted route id. Pi is invoked as `pi --model <id>` after the native-vendor brake |
| `--timeout-ms` | `<n>` | `90000` | Integer from 5000 through 300000 |
| `--expect` | `true` or `false` | none | Exit 0 only when the verdict equals this value |

- Global options apply, except `--dry-run`, which exits 2 with `dry_run_unsupported` because the command calls Pi.
- The route must be listed under `admitted` in `.kxmd/routes.yaml`. Otherwise the command exits 1 and the `divergence` names the id and `kxmd routes admit --model <id>`. `kxmd init` admits the default. This repository already admits `openrouter/z-ai/glm-5.3-flash`.
- A live accuracy witness for that id is `test/fixtures/vision/manifest.json` plus `test/core/vision-accuracy.test.ts`. It calls Pi only when `OPENROUTER_API_KEY` is set. Otherwise it checks the fixture set and does not call the network. Run it with `node --disable-warning=ExperimentalWarning --experimental-strip-types --test --test-force-exit test/core/vision-accuracy.test.ts`.
- A native-vendor id such as `xai/grok-4.7` or `anthropic/fable` is refused before Pi starts, even when that id is admitted. The `divergence` is the Pi brake message.
- Exit 0 when the verdict resolves and, if `--expect` is set, matches it. Exit 1 for a fail-closed divergence. Exit 2 when `--image` or `--question` is missing, `--expect` is not `true` or `false`, or `--timeout-ms` is not an integer.
- JSON keys: `ok`, `command` (`vision assert`), `verdict` (`true`, `false`, or `null`), `route`, `raw`, `divergence` when the gate fails closed, and `expect` when `--expect` is set.
- Text mode prints `verdict true` or `verdict false`, or `vision gate fail-closed: <divergence>`.

Not run. The command calls Pi.

```bash
kxmd vision assert --image .kxmd/artifacts/browser/shot.png --question "Does the page show the error banner?" --route openrouter/z-ai/glm-5.3-flash --expect false
```

## `kxmd harness`

### `kxmd harness list`

```text
kxmd harness list
```

Probes the built-in harness catalog (`pi`, `claude`, `kimi`, `codex`, `deepseek`, `grok`, `agy`) and reports which are installed, which are authenticated, whether KXMD can dispatch to them, and which native updaters exist. Detection runs `<harness> --version`; authentication runs the harness's own status command (`claude auth status`, `kimi provider list`, `codex login status`, `grok models`, `agy models`), which may contact that harness's service.

No command-specific options.

- Reads only. No hub needed. In a KXMD project, `defaultHarness` and the inventory's default marker reflect `.kxmd/project.yaml`; outside a project they default to Pi. Invalid project configuration must be repaired before the project default can be resolved.
- JSON keys: `defaultHarness`, `harnesses` (each with `id`, `label`, `default`, `mode`, `detected`, `authenticated`, `dispatch` (`status`, `supported`, `reason`), `canUpdate` (`self`, `extensions`, `models`), `issues`).
- Errors: `harness_list_failed` with configuration `issues`, or `harness_list_io_failed` (exit 1); both honor `--json` and write to stderr without claiming a fallback project default.
- `dispatch` is `yes` only when the harness is detected, has an audited read-only one-shot profile, and is authenticated. Otherwise the first failing check gives the reason: `not_detected`, `no_headless_mode`, `permission_profile_unaudited` (a detected `deepseek`), `not_authenticated`, or the auth issue when login state is unknown (`auth_context_required` for Pi, `auth_unknown`, `auth_unparsed`, or another `auth_*` code).

Captured with no harness CLIs on `PATH`:

```bash
kxmd harness list
```

```text
default harness: pi (used when an agent omits harness:)
enable/disable = Git YAML (.kxmd/agents, .kxmd/models) or the harness's own plugin CLI
governed kxmd skills are not auto-updated
id        default  detected  auth     dispatch                   updates
pi        yes      no        no       no (not_detected)          self,extensions,models
claude    no       no        no       no (not_detected)          self,extensions
kimi      no       no        no       no (not_detected)          self
codex     no       no        no       no (not_detected)          self
deepseek  no       no        no       no (not_detected)          self
grok      no       no        no       no (not_detected)          self
agy       no       no        no       no (not_detected)          self
```

```bash
kxmd harness list --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"harness list","defaultHarness":"pi","harnesses":[{"id":"pi","label":"Pi","default":true,"mode":"headless","detected":false,"authenticated":false,"dispatch":{"status":"no","supported":false,"reason":"not_detected"},"canUpdate":{"self":true,"extensions":true,"models":true},"issues":[]},...]}
```

## `kxmd plugin`

### `kxmd plugin install`

```text
kxmd plugin install [--all | --pi | --omp | --claude] [--status-band]
```

Installs the KXMD extension into every discovered supported harness, or only the explicitly selected harnesses. `--status-band` is an explicit OMP-only opt-in: after installing the extension, it switches OMP to a focused custom status layout with model, mode, branch, pull request, subagent, active-subscription usage, metered cost, and context signals. It uses OMP's native background usage fetch and does not call `omp usage`. To support safe rollback, KXMD parses OMP's global config file and retains only the three existing `statusLine` entries for the duration of the command; it does not use credential values.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--all` | none | on when no harness flag is present | Install into every discovered supported harness |
| `--pi` | none | off | Install into Pi |
| `--omp` | none | off | Install into OMP |
| `--claude` | none | off | Install into Claude Code |
| `--status-band` | none | off | Replace OMP's status layout with the focused subscription layout |

- Mutates the selected harness installations. `--status-band` asks OMP for its global config directory, snapshots the three global status-line entries from `config.yml` or `config.yaml`, writes through `omp config set`, and verifies the effective values in the current working directory. On failure it restores prior values and resets entries that were previously absent or `null`. Restart OMP afterward.
- `--dry-run` reports the install and status-band intent without invoking a harness command.
- `--status-band` fails when OMP is not selected or detected. A failed or locally shadowed OMP configuration is reported as a failed OMP result rather than a successful install; verification covers the directory where the command runs, not every other project's OMP overrides.

```bash
kxmd plugin install --omp --status-band
```

Not run in this reference: installs a plugin and changes OMP user configuration.

## `kxmd auth`

### `kxmd auth token`

```text
kxmd auth token [--status] [--clear] [--issue]
```

Inspects, issues, or clears the local session token that scopes CLI agent-tool commands (`peer`, `workflow checkpoint|record|wait`). A token is a `kxmd.session-token.v1` record with an operator tool policy and a 24-hour expiry, stored in `<KXMD_USER_CONFIG_DIR>/session.token`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--status` | none | off | Check status of the active session token |
| `--clear` | none | off | Clear persisted disk session token |
| `--issue` | none | off | Force issuing a fresh session token |

- With no flag, prints the valid on-disk token, minting and saving one if none exists. `--issue` always mints and saves a new one. `--clear` deletes the file. `--status` checks `KXMD_SESSION_TOKEN` first, then the file.
- Mutates (except `--status`). Under `--dry-run`, `--issue` (or no flag with no saved token) plans the token file write and prints no token, `--clear` plans the deletion (`cleared` reports whether the file exists), and no flag with a saved token prints that token as usual. No hub needed.
- JSON keys: `token`; `cleared`; or for `--status`: `source` (`env` or `disk`), `valid`, `sessionId`, `issuedAt`, `expiresAt`, `path`. Dry runs add `dryRun` and `planned`.
- `--status` exits 1 with `no_token` when neither source has a token, and 1 when the environment token is invalid or expired.
- A malformed or expired `KXMD_SESSION_TOKEN` or token file makes agent-tool commands fail with `session_token_invalid`; a policy that excludes a tool fails with `tool_policy_denied`.

```bash
kxmd auth token --status
```

```text
No active session token found in env or disk
```

```bash
kxmd auth token --issue --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"auth token","dryRun":true,"planned":[{"action":"write","target":"~/.config/kxmd/session.token"}]}
```

```bash
kxmd auth token --issue --json
```

Not run: stores a credential.

## `kxmd update`

```text
kxmd update [harness] [--check | --kxmd] [--all | --self | --extensions | --models]
```

Checks for or applies a KXMD operator package update, and runs the native updaters of detected harnesses.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--check` | none | off | Check for a kxmd package update without applying |
| `--all` | none | off | Update harness CLIs first (`--self`), then kxmd, extensions, and models (default for a bare `kxmd update`) |
| `--kxmd` | none | off | Apply only the kxmd operator package update (npm by default, GitHub tarball when configured, or local files in this repo) |
| `--self` | none | off | Update only harness CLIs |
| `--extensions` | none | off | Update only extensions/plugins (Pi packages, Claude kxmd) |
| `--models` | none | off | Refresh model catalogs where the harness supports it |

- Arguments: `[harness]`, Harness id (default: every detected harness).
- `--check` cannot be combined with any other update flag or a harness (exit 2, `scope_conflict`), and at most one of `--all`, `--self`, `--extensions`, `--models` is allowed (exit 2).
- Default `source` is npm. Set `update.yaml` `source: github` for the release tarball. When the working directory is this repository (`@kontextmind/kxmd` plus `.git`), `--check` reports `source: local` without a network fetch and `--kxmd` runs `npm install --global --omit=peer <cwd>`. From a source-built binary used outside this repo, `--check` reports the running version without network access, and `--kxmd` is refused (exit 2, `install_kind_source`) with an instruction to `git pull`. Only npm-global installs can apply a registry or GitHub `--kxmd`; other install kinds exit 2 with `install_kind_<kind>`. A GitHub release must publish a sha256 digest for `kxmd-<version>.tgz` or the install fails closed (`release_digest_missing`, `release_digest_mismatch`). When `gh` is missing, the github source downloads that same asset with `curl --fail --silent --show-error --location` and still verifies the digest before `npm install -g`.

On a host with neither `gh` nor a working `kxmd`, download and check it yourself:

```bash
version=0.7.166
curl --fail --silent --show-error --location \
  --output "kxmd-${version}.tgz" \
  "https://github.com/kontextmind/kxmd/releases/download/v${version}/kxmd-${version}.tgz"
# Compare with the sha256 digest published on the GitHub release asset.
sha256sum "kxmd-${version}.tgz"
npm install --global --omit=peer "./kxmd-${version}.tgz"
```

- Settings come only from `update.yaml` under the user state root (`auto: true` enables auto-apply); a project `.kxmd/update.yaml` is ignored with a warning.
- Without `--check` or a lone `--kxmd`, KXMD probes harnesses (as `harness list` does) and runs each updater for the selected scope. An unknown harness id exits 2 (`unknown_harness` step); a failed step exits 1, except under `--all` (the default), where a failed harness updater sets `degraded: true` and exits 0.
- Honors `--dry-run`: steps are planned, not run, and the cached update notice is not refreshed.
- JSON keys: `--check` gives `current`, `available`, `auto`, `source`, `latest`, `message`, `installKind`, `root`; otherwise `dryRun`, `scope`, `notice`, `kxmd` (when applying), `steps` (`harness`, `scope`, `command`, `args`, `outcome`, `detail`), `installKind`, `root`.

```bash
kxmd update --check --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"update check","current":"0.7.1","available":false,"auto":false,"source":"npm","installKind":"source","root":"/work/kxmd","message":"kxmd 0.7.1 (running from source at /work/kxmd)"}
```

```bash
kxmd update --dry-run
```

```text
nothing to update
```

```bash
kxmd update --kxmd --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"update","error":"install_kind_source","installKind":"source","root":"/work/kxmd","instruction":"kxmd is running from source at /work/kxmd; update it with git pull there, not kxmd update --kxmd"}
```

## `kxmd models`

```text
kxmd models
```

Opens an interactive screen over `.kxmd/models/inventory.yaml` that shows each model's route state and role bindings. Keys: `a` admit, `d` disable, `r` add a role binding, `x` remove a role binding, `q` quit. Changes are written to `.kxmd/routes.yaml` and `.kxmd/roles/<role>.yaml` in `KXMD_WORKDIR` or the current directory.

- Needs an interactive terminal. With `--json` or without a TTY it exits 2 with `interactive_tty_required`.
- `r` and `x` also mark the model `admitted` in `.kxmd/routes.yaml`. So `x` re-admits a disabled route while it removes the role binding, and `r` admits the route as well as binding it.
- `r` binds the role only when a `kxmd.model.v2` file matches the inventory id (`model`, or `vendor/model`). It appends `{route: <route-id>}` and creates a v2 role file when the role is new. A selector with no matching model file is refused with `unknown route` before either file is written. `kxmd models` does not write a v1 roster entry.

```bash
kxmd models --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"models","error":"interactive_tty_required"}
```

### `kxmd models inventory-refresh`

```text
kxmd models inventory-refresh
kxmd models refresh
```

Refreshes the YAML model inventory from the OpenRouter (`https://openrouter.ai/api/v1/models`) and Nous (`https://inference-api.nousresearch.com/v1/models`) catalogs, recording standard and discount prices. `OPENROUTER_API_KEY` and `NOUS_API_KEY` are sent when set; `KXMD_OPENROUTER_MODELS_URL` and `KXMD_NOUS_MODELS_URL` override the endpoints. `refresh` is an alias.

No command-specific options.

- Writes `.kxmd/models/inventory.yaml`. Calls external services. Honors `--dry-run`.
- JSON keys: `output`, `models`, `sources` (per source: `url`, `ok`, `error`). Exit 1 when any source failed.

```bash
kxmd models refresh --dry-run
```

```text
would refresh .kxmd/models/inventory.yaml
```

## `kxmd routes`

Admits, disables, or canary-checks model routes recorded in `.kxmd/routes.yaml` (`kxmd.routes.v2`) and `.kxmd/models/` in `KXMD_WORKDIR` or the current directory. A retired `.kxmd/producers.yaml` makes these commands fail. None needs a hub. `routes check` does not write `.kxmd/routes.yaml`.

### `kxmd routes list`

```text
kxmd routes list
```

Lists admitted and disabled routes.

No command-specific options.

- Reads only. JSON keys: `policy` (`schema`, `updatedAt`, `admitted`, `disabled`) and `membership` (strings `<role> <route-id>` from `.kxmd/roles/*.yaml`). `policy` has no `roles` field. A model file named by no roster is absent from `membership`, and this repository's workforce lint fails on that file.

```bash
kxmd routes list
```

```text
admitted anthropic/claude-sonnet-5.5
admitted anthropic/fable
admitted google/gemini-3.8-flash-high
admitted google/gemini-3.8-flash-medium
admitted google/gemini-4-argon-high
admitted google/gemini-4-argon-medium
admitted openai/gpt-5.6-sol
admitted openai/gpt-6.1-sol
admitted openai/gpt-6.1-terra
admitted openrouter/qwen/qwen3.7-plus
admitted openrouter/qwen/qwen3.8-flash
admitted openrouter/z-ai/glm-5.3-flash
admitted xai/grok-4.7
planner claude-fable
planner claude-claude-sonnet-5-5
planner pi-qwen3-8-flash-openrouter
reviewer-arch claude-fable
reviewer-arch pi-glm-5-3-flash-openrouter
reviewer-cli codex-gpt-6-1-sol
reviewer-cli pi-qwen3-8-flash-openrouter
reviewer-cli codex-gpt-5-6-sol
reviewer-cli codex-gpt-6-1-terra
writer grok-grok-4-7
writer pi-qwen3-7-plus-openrouter
writer agy-gemini-4-argon-high
writer agy-gemini-4-argon-medium
writer agy-gemini-3-8-flash-medium
writer agy-gemini-3-8-flash-high
```

```bash
kxmd routes list --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"routes list","policy":{"schema":"kxmd.routes.v2","updatedAt":"2026-11-04T00:00:00.000Z","admitted":["anthropic/claude-sonnet-5.5","anthropic/fable","google/gemini-3.8-flash-high","google/gemini-3.8-flash-medium","google/gemini-4-argon-high","google/gemini-4-argon-medium","openai/gpt-5.6-sol","openai/gpt-6.1-sol","openai/gpt-6.1-terra","openrouter/qwen/qwen3.7-plus","openrouter/qwen/qwen3.8-flash","openrouter/z-ai/glm-5.3-flash","xai/grok-4.7"],"disabled":[]},"membership":["planner claude-fable","planner claude-claude-sonnet-5-5","planner pi-qwen3-8-flash-openrouter","reviewer-arch claude-fable","reviewer-arch pi-glm-5-3-flash-openrouter","reviewer-cli codex-gpt-6-1-sol","reviewer-cli pi-qwen3-8-flash-openrouter","reviewer-cli codex-gpt-5-6-sol","reviewer-cli codex-gpt-6-1-terra","writer grok-grok-4-7","writer pi-qwen3-7-plus-openrouter","writer agy-gemini-4-argon-high","writer agy-gemini-4-argon-medium","writer agy-gemini-3-8-flash-medium","writer agy-gemini-3-8-flash-high"]}
```

### `kxmd routes count`

```text
kxmd routes count
```

Counts admitted and disabled routes.

No command-specific options.

- Reads only. JSON keys: `admitted`, `disabled`, `summary`.

```bash
kxmd routes count
```

```text
0 admitted / 0 disabled
```

### `kxmd routes check`

```text
kxmd routes check <selector>
```

Runs a live tool-call canary for one model route. `<selector>` is a route id (`pi-qwen3-7-plus-openrouter`), an alias, or the model selector stored on that file (`openrouter/qwen/qwen3.7-plus`). The match is exact.

The command resolves the route from `.kxmd/models/<id>.yaml`, then spawns that harness once in a scratch git checkout with the edit profile. The prompt tells the model to write `canary.txt` containing a random nonce and to read it back. The canary passes only when `captureWorktreeWitness` / `applyAuthoringWitness` report the checkout changed and `canary.txt` contains that nonce. One trailing newline is accepted. The model's own `passed` text is not the pass signal: text that describes the file fails with `canary_unchanged`, and a different file body fails with `canary_nonce_mismatch`.

It writes `plans/evidence/route-canary-<route>-<timestamp>-<id>.json` with schema `kxmd.route-canary.v1`. Fields are `route`, `model`, `harness`, `timestamp`, `result` (`pass` or `fail`), and `reason`. The nonce is not written. The scratch checkout is removed. The command does not admit the route, and it does not edit `.kxmd/routes.yaml` or a roster. It does not run on dispatch.

The spawn bound is 120 seconds. Harnesses without an audited edit profile (`claude`, `codex`, `agy`, `kimi`) fail before spawn with `writer_profile_unaudited`. `--dry-run` is refused.

No command-specific options. `--json` is the global flag.

- Reads `.kxmd/models/<id>.yaml`. Writes one evidence file under `plans/evidence/`. Calls the route's harness.
- Exit 0 on pass. Exit 1 when the canary fails. Exit 2 when the selector is empty, unknown, ambiguous, or the model file is incomplete, and for `--dry-run`.
- JSON keys: `selector`, `route`, `model`, `harness`, `result`, `reason`, `authoringWitness`, `evidence`, `timestamp`. Failures add `error` (`route_unresolved`, `route_ambiguous`, `route_incomplete`, `canary_evidence_unwritten`, or `dry_run_unsupported`). `ok: false` is printed on stderr.

```bash
kxmd routes check openrouter/qwen/qwen3.7-plus --json
```

Not run here: a live check spends a model call. With no matching model file the command exits 2 and writes no evidence.

### `kxmd routes admit`

```text
kxmd routes admit [--model <id>]
```

Admits a model route from the inventory.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--model` | `<id>` | interactive picker | Exact model id; omit to choose interactively |

- The model must exist in `.kxmd/models/inventory.yaml` (case-insensitive match). Without `--model`, a terminal shows a numbered picker of up to 100 models. With no inventory, no TTY, or `--json`, it exits 2 with `model_selection_required`.
- Writes `.kxmd/routes.yaml`. Honors `--dry-run`.
- JSON keys: `model`, `policy` (or `dryRun`).

```bash
kxmd routes admit --model x-ai/grok-4.6 --dry-run
```

Not run with an inventory; without one it exits 2 with `model_selection_required`.

### `kxmd routes disable`

```text
kxmd routes disable [--model <id>]
```

Disables a model route from the inventory. Same selection rules, output, and errors as `routes admit`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--model` | `<id>` | interactive picker | Exact model id; omit to choose interactively |

```bash
kxmd routes disable --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"routes disabled","error":"model_selection_required"}
```

## `kxmd role`

Manages role definitions (`kxmd.role.v2`). A role file is `.kxmd/roles/<role>.yaml` in the project, or `<KXMD_USER_CONFIG_DIR>/roles/<role>.yaml` for global scope. A local role with the same ID overrides a global one. `kxmd role` with no subcommand runs `role list`. For `--pick` without a value on a non-interactive shell, set `KXMD_PICK_SELECT` to an index or ID. Errors from this group are plain text on stderr, even with `--json`.

A roster entry is `{route, effort, mode}`. `route` names `.kxmd/models/<route-id>.yaml`. The first entry is the primary route. `kxmd role add --route` writes that roster. `kxmd role modify --add-route` and `--remove-route` change it.

### `kxmd role list`

```text
kxmd role list [--scope all|global|local]
```

Lists configured roles across scopes.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--scope` | `<scope>` | `all` | Filter by scope: all, global, or local |

- Reads only. JSON keys: `roles`.

```bash
kxmd role list
```

```text
No roles configured.
```

### `kxmd role get`

```text
kxmd role get <roleId> [--scope all|global|local]
```

Prints a role definition as YAML.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--scope` | `<scope>` | `all` | Filter by scope: all, global, or local |

- Reads only. JSON keys: `roleId`, `scope`, `filePath`, `role`. A missing role prints `kxmd: role '<id>' not found` and exits 1.

```bash
kxmd role get writer --scope local
```

In a fresh project this exits 1 with `kxmd: role 'writer' not found`. This checkout's writer is the `kxmd role get writer --json` example under [`kxmd role modify`](#kxmd-role-modify).

### `kxmd role add`

```text
kxmd role add [roleId] [--file <path>] [--description <text>] [--skills <skills>] [--route <route-id>] [--scope global|local] [--overwrite] [--pick [selection]]
```

Adds a role definition. Without a role ID, or with `--pick`, local scope offers existing global roles. The choice is written under its own ID: a copy of the global role file, with `--description`, `--skills`, and `--route` replacing its description, skills, and roster. Repeat `--route`. The first id is the primary roster entry. With `--file`, the YAML file is used and its `id` is replaced by the role ID. `--route` does not replace the file's roster. Otherwise a role with only the given options is written.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--file` | `<path>` | none | Path to YAML role definition file |
| `--description` | `<text>` | `Role <id>` | Role description |
| `--skills` | `<skills>` | none | Comma-separated skills list |
| `--route` | `<route-id>` | none | Route id under `.kxmd/models/`. Repeatable. The first id is primary |
| `--scope` | `<scope>` | `local` | Configuration scope: global or local (default: local) |
| `--overwrite` | none | off | Overwrite existing role definition if present |
| `--pick` | `[selection]` | none | Pick a global role to copy (index or id) |

- Writes `.kxmd/roles/<id>.yaml` in local scope, or `<KXMD_USER_CONFIG_DIR>/roles/<id>.yaml` in global scope. `--dry-run` plans the write and writes nothing.
- Each `--route` is checked the same way as `kxmd role modify --add-route`. If `.kxmd/models/<route-id>.yaml` is missing, the command exits 1 and writes `kxmd: route '<route-id>' is not a file under .kxmd/models/` to stderr. It does not write the role file, including under `--dry-run`. `--file` checks every `roster[].route` the same way before writing, in local scope and in global scope.
- Local scope belongs to a KXMD project: the file lands in the project root's `.kxmd/roles/` from any subdirectory, and outside a project the command refuses with `project_not_found` and creates nothing. Before writing, the project loader checks the project with the new role in place of any file of that ID. Validation is the role file schema, and every roster route must exist under `.kxmd/models/`. If the project would not load, the command refuses with `role_invalid`, lists each issue and writes nothing, also under `--dry-run`, and `--overwrite` replaces a role file the loader refuses. Global scope is not checked, because no loader reads it.
- Refusals exit 2 and honor `--json`: `project_not_found` and `role_invalid` (with `issues`, each `{phase, code, file, message}`). A missing `--route` file, and an existing role without `--overwrite`, exit 1 with a plain stderr line, also under `--dry-run` (`kxmd: route '<route-id>' is not a file under .kxmd/models/`, or `role add failed: role_already_exists: ...`).
- JSON keys: `roleId`, `id`, `filePath`, `scope`.

```bash
kxmd role add demo-role --description "Demo role" --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"role add","roleId":"demo-role","id":"demo-role","filePath":"/work/proj/.kxmd/roles/demo-role.yaml","scope":"local","dryRun":true,"planned":[{"action":"write","target":"/work/proj/.kxmd/roles/demo-role.yaml"}]}
```

Add a reviewer whose primary route is `claude-fable`, with `grok-grok-4-7` second (Not run):

```bash
kxmd role add reviewer --description "Independent reviewer" --route claude-fable --route grok-grok-4-7 --skills kxmd
```

```bash
kxmd role add --pick reviewer --scope local
```

### `kxmd role remove`

```text
kxmd role remove [roleId] [--scope global|local] [--pick [selection]]
```

Removes a role definition file.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--scope` | `<scope>` | `local` | Configuration scope: global or local (default: local) |
| `--pick` | `[selection]` | none | Pick a role to remove (index or id) |

- Deletes a file. `--dry-run` plans the deletion, deletes nothing, and reports `removed: false`.
- JSON keys: `roleId`, `id`, `removed`, `filePath`, `scope`.

```bash
kxmd role remove demo-role --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"role remove","roleId":"demo-role","id":"demo-role","removed":false,"filePath":"/work/proj/.kxmd/roles/demo-role.yaml","scope":"local","dryRun":true,"planned":[{"action":"delete","target":"/work/proj/.kxmd/roles/demo-role.yaml"}]}
```

### `kxmd role modify`

```text
kxmd role modify [roleId] [--description <text>] [--add-skill <skill>] [--remove-skill <skill>] [--add-route <route-id>] [--remove-route <route-id>] [--scope global|local] [--pick [selection]]
```

Updates an existing role's description, skills, or route roster and rewrites its file.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--description` | `<text>` | unchanged | Updated description |
| `--add-skill` | `<skill>` | none | Skill to add |
| `--remove-skill` | `<skill>` | none | Skill to remove |
| `--add-route` | `<route-id>` | none | Route id to add. Must be `.kxmd/models/<route-id>.yaml` |
| `--remove-route` | `<route-id>` | none | Route id to remove from the roster |
| `--scope` | `<scope>` | first match | Configuration scope: global or local |
| `--pick` | `[selection]` | none | Pick a role to modify (index or id) |

- `--add-route` checks that `.kxmd/models/<route-id>.yaml` exists in the project. If it does not, the command exits 1 and writes `kxmd: route '<route-id>' is not a file under .kxmd/models/` to stderr. It does not write the role file. `--remove-route` drops a roster entry by id and does not require the model file. `--dry-run` returns the modified role and plans the write without making it, after the same existence check.
- JSON keys: `roleId`, `id`, `role`, `filePath`, `scope`.

```bash
kxmd role get writer --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"role get","roleId":"writer","scope":"local","filePath":"/work/kxmd/.kxmd/roles/writer.yaml","role":{"schema":"kxmd.role.v2","id":"writer","purpose":"writer","permission":"edit","description":"Primary implementation agent.","outputStyle":"terse","skills":[],"roster":[{"route":"grok-grok-4-7","effort":"medium"},{"route":"pi-qwen3-7-plus-openrouter","effort":"medium"},{"route":"agy-gemini-4-argon-high","effort":"medium"},{"route":"agy-gemini-4-argon-medium","effort":"medium"},{"route":"agy-gemini-3-8-flash-medium","effort":"medium"},{"route":"agy-gemini-3-8-flash-high","effort":"medium"}]}}
```

Captured from this checkout with `node scripts/kxmd.mjs role get writer --json`. The path is shortened to `/work/kxmd`.

```bash
kxmd role modify writer --add-skill kxmd --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"role modify","roleId":"writer","id":"writer","role":{"schema":"kxmd.role.v2","id":"writer","purpose":"writer","permission":"edit","description":"Primary implementation agent.","outputStyle":"terse","skills":["kxmd"],"roster":[{"route":"grok-grok-4-7","effort":"medium"},{"route":"pi-qwen3-7-plus-openrouter","effort":"medium"},{"route":"agy-gemini-4-argon-high","effort":"medium"},{"route":"agy-gemini-4-argon-medium","effort":"medium"},{"route":"agy-gemini-3-8-flash-medium","effort":"medium"},{"route":"agy-gemini-3-8-flash-high","effort":"medium"}]},"filePath":"/work/kxmd/.kxmd/roles/writer.yaml","scope":"local","dryRun":true,"planned":[{"action":"write","target":"/work/kxmd/.kxmd/roles/writer.yaml"}]}
```

Add an existing route to a role's roster (Not run):

```bash
kxmd role modify reviewer --add-route claude-fable --add-skill kxmd-peer
```

### `kxmd role resume`

```text
kxmd role resume <runId> [ruling]
```

Resumes an audit-escalated run with an operator directive. The default ruling is `operator_ruling: waived and resumed`.

- Arguments: `<runId>`; `[ruling]`, free text recorded with the decision.
- Inside a project, a run that this project's Runtime store holds gets an `audit_escalation` signal with action `unblock` in the Runtime, starting the supervisor if needed. Hub workflow runs share the `run_` + 32-hex shape, so the store, not the ID, decides. `--dry-run` plans the request without starting the supervisor. JSON keys: `runId`, `ruling`, `unblocked`.
- Any other run ID, including a hub workflow run of the same shape, updates the hub store at `.kxmd/state/kxmd.db` in the current directory directly (ignoring `--workspace` and `KXMD_DATA_PATH`) and adds a `decision` journal entry. `--dry-run` reads the store read-only, reports the stage it would resume and the resulting `status`, and plans the write. JSON keys: `runId`, `stageId`, `ruling`, `status`.
- The hub-run path bypasses the hub even while one is running: it writes SQLite directly, without authentication, in two statements outside one transaction. A running hub keeps runs in memory, so it does not see the change until it restarts, and its next write to that run overwrites it; it also pushes no event and sends the coordinator no resume message. Stop the hub first, or resume a live hub's run with a signed `audit_escalation` signal (see [Waits, signals and escalation](workflow-definitions.md#waits-signals-and-escalation)).
- Errors: `resume_failed` (exit 1), or a plain `not found` line (exit 1).

A run the project's Runtime holds:

```bash
kxmd role resume run_0123456789abcdef0123456789abcdef "waive the audit" --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"role resume","runId":"run_0123456789abcdef0123456789abcdef","ruling":"waive the audit","dryRun":true,"planned":[{"action":"request","target":"POST kxmd-runtime /v1/runs/run_0123456789abcdef0123456789abcdef/signal (audit_escalation unblock)"}]}
```

A hub workflow run waiting on an audit escalation:

```bash
kxmd role resume wf_dry_run "carry on" --dry-run
```

```text
dry run: resume workflow run wf_dry_run (stage: review)
  would write /work/proj/.kxmd/state/kxmd.db (workflow_runs wf_dry_run, one workflow_journal decision)
```

## `kxmd lane`

One lane is one git worktree, one branch named the unit, and one recorded base sha. The record lives in the control checkout's state directory, `.kxmd/state/lanes.json` (`kxmd.lanes.v1`, mode 0600). The worktree path is `../<control-dir-basename>-<unit>`, next to the control checkout. Creating a lane resolves the base ref to a sha and does not fetch. There is no push, merge, pull request, or branch delete. Selecting a lane sets the discovery cwd to that lane's path and rebuilds workspace directories from it; `KXMD_WORKDIR` still selects the workspace root when it is set, so the lane path is the workspace root only when `KXMD_WORKDIR` is unset. A lane worktree of an already registered repository registers in the Runtime registry under that project: the same project id, its own control root and event store, and the same home runtime. A foreign clone with the same id is refused with `project_home_conflict`.

```text
kxmd lane create <unit> [--base <ref>]
kxmd lane list
kxmd lane status <unit>
kxmd lane drop <unit> [--force]
kxmd lane run <unit> --brief <file> [--workflow <id>] [--base <ref>] [--wait] [--timeout-ms <n>]
```

```bash
kxmd lane run omp-align-p1 --brief .kxmd/briefs/omp-align-p1.md --wait
```

### `kxmd lane create`

Resolves `<ref>` (default `origin/main`) with `git rev-parse --verify <ref>^{commit}` in the control checkout, then `git worktree add -b <unit> <path> <sha>`. The new worktree must contain `.kxmd/project.yaml`. Writes the record and prints it.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--base` | `<ref>` | `origin/main` | Ref to resolve before adding the worktree |

Refusals (exit 1): `lane_unit_invalid`, `lane_exists` (record, path, or branch already present), `lane_base_unresolved` (the text names `git fetch origin`), `lane_not_project` (worktree removed again), `lane_git_failed`, `lanes_unreadable`.

### `kxmd lane list`

Prints one line per lane: unit, branch, base sha, `dirty` (porcelain line count), `ahead` and `behind` against the recorded base sha, and `exists`. JSON key: `lanes`.

### `kxmd lane status`

The list row for one unit, plus `status` of `lastRunId` when the Runtime supervisor is already running and answers. Otherwise `status=unknown`. The text ends with `root=<path>`, the lane root that status read. JSON includes the same path as `root`. `kxmd lane status` never starts the Runtime supervisor.

Refusals (exit 1): `lane_missing`, `lane_unit_invalid`, `lanes_unreadable`.

### `kxmd lane drop`

Removes the worktree and the record, and unregisters that lane root from the Runtime registry. When the supervisor is running, drop calls `POST /v1/projects/unregister`. A stopped supervisor is not an error: drop takes the registry write lock, deletes the row when that transaction still sees no live supervisor, and continues when the registry is absent. If the lock finds a live supervisor, drop uses the unregister route instead of editing the file. The route answers 409 `runtime_project_busy` when that root has an unsettled run, and 409 `runtime_project_has_lanes` when the root is the home row and other lanes are still registered, unless the body sets `force` to true. Refuses `lane_dirty` when porcelain is nonempty. Refuses `lane_run_open` when any run in the lane event store is not `completed`, `failed`, or `cancelled`. The text names each unsettled run id, and JSON includes `runIds`. That list is the same read as `kxmd runs list` when the supervisor is running, and a direct read of the lane event store when the supervisor is stopped. A lane with no event store keeps the earlier check: `lane_run_open` when `lastRunId` is set and that run is not settled. `--force` overrides both refusals and sends `force: true` on the unregister request. `git worktree remove --force` is used only with `--force`. The branch is not deleted; the text says so (`branchDeleted: false`). Unless `--force` is set, the `lastRunId` check may start the Runtime supervisor. The event-store list only attaches to a supervisor that is already running. `--dry-run` only attaches and does not unregister. `kxmd lane status` never starts the supervisor.

`lane_run_open` also uses the detail `lane <unit> runs could not be read: <detail>` when the lane's project or store could not be read, so the drop fails closed and does not remove the worktree. `<detail>` is the error message, cut to 200 characters, or `run list failed` when the thrown value is not an `Error`. The unsettled-run details stay `lane <unit> run <ids> is unsettled` (with `runIds`) and `lane <unit> run <lastRunId> is <status>`.

`lane_unregister_failed` uses the detail `lane <unit> could not be unregistered: <detail>`. `<detail>` is cut to 300 characters. It appears when a live supervisor refused the unregister or the request failed: the error message, `lane root could not be unregistered` when the failure is not an `Error`, or `runtime supervisor is live but could not be reached` when the registry lock finds a live supervisor that drop cannot attach to.

Refusals (exit 1): `lane_missing`, `lane_dirty`, `lane_run_open`, `lane_git_failed`, `lane_unregister_failed`.

### `kxmd lane run`

Creates the lane when the record is absent (same rules as `create`), refuses `lane_run_open` when the last run is not settled, then runs the same path as `kxmd run --lane <unit> --brief <file>` and `kxmd runs drive <runId> --lane <unit>`. `--wait` and `--timeout-ms` are passed through. The run id is stored on the record. Prints the run envelope and the drive result. That open-run check may start the Runtime supervisor; `--dry-run` only attaches to a supervisor that is already running. `kxmd lane status` never starts the supervisor.

`--brief` is required. `--workflow` defaults to the lane project's `defaultWorkflow`. `--base` applies only when the lane is created. A live agent step uses the step `timeoutMs` when it is set, otherwise the project `limits.agentStepTimeoutMs` (default 3,600,000). This repository's `writer-only`, `reviewer-arch-only`, and `reviewer-cli-only` workflows are the lane forms of the retired transport recipes. `implement-only`, `review-arch-only`, and `review-cli-only` still resolve.

Refusals (exit 1): `brief_unreadable`, `lane_unit_invalid`, `lane_exists`, `lane_base_unresolved`, `lane_run_open`, `lane_git_failed`, `lane_not_project`, `lanes_unreadable`.

## `kxmd land`

Land the current branch. `npm run verify` is the first stage and is not replaced. The command spawns `scripts/pr-land.mjs` from the project root and streams one JSON line per stage. With no `--stage`, the stages run in order and stop at the first refusal. `--dry-run` prints each stage's plan and does not mutate. Squash is the only merge. A required review is reported and not bypassed.

```text
kxmd land [--pr <n>] [--stage <name>] [--title <text>] [--body-file <path>]
```

```bash
kxmd land --stage verify --dry-run
```

| Option | Argument | Default | Description |
|---|---|---|---|
| `--pr` | `<n>` | the open pull request for this branch | Pull request number to reuse |
| `--stage` | `<name>` | all stages | One of `verify`, `docs`, `push`, `pr`, `rebase`, `unblock`, `merge`, `release`, `milestone` |
| `--title` | `<text>` | subject of the first commit on the branch | Pull request title passed to `gh pr create`. Never the branch name |
| `--body-file` | `<path>` | none | Body file for `gh pr create`. Required when creating a pull request |

Outside a KXMD project the command refuses `project_required` (exit 1). Unknown arguments and an unknown stage exit 2.

### Stages

| Stage | What it does |
|---|---|
| `verify` | Refuses `land_dirty_tree` unless `git status --porcelain` is empty. Skips when `.kxmd/logs/land-verify-<tree>.json` for `HEAD^{tree}` is younger than 30 minutes and records `ok: true`. Otherwise runs `npm run verify` and writes that receipt. A failure writes the full output to `.kxmd/logs/land-verify-<tree>.log` and a receipt with `ok: false`, the exit code, the failing step, and a short excerpt. The stage line names that exit code, the failing lines, and the log path. |
| `docs` | Runs `plans/kxmd-roadmap/update-dashboard.mjs` when that file exists. Commits changes under `docs/roadmap/`, `plans/kxmd-roadmap/`, or `docs/architecture/` as `docs(roadmap): regenerate after verify`. Any other path, including `state.json`, is `land_docs_failed`. When the generator is absent the stage passes with `docs: skipped (generator absent)`. |
| `push` | `git push -u origin <branch>`. After a rebase in this run, the push uses `--force-with-lease`. |
| `pr` | Reuses the branch's open pull request, or creates one with `gh pr create --body-file`. The title is `--title` when that option is set; otherwise it is the subject of the first commit (`git log --reverse --format=%s origin/main..HEAD`). `--dry-run` prints that title. |
| `rebase` | Polls `mergeStateStatus` while it is `UNKNOWN`, with bounded backoff (`KXMD_LAND_MERGE_STATE_POLL_MS`, default 1 second, doubling up to 30 seconds, for at most `KXMD_LAND_MERGE_STATE_WAIT_MS`, default 2 minutes). `UNKNOWN` at that bound is `land_merge_state_unknown` and is never treated as ready. `CLEAN` and `HAS_HOOKS` proceed. `BEHIND` and `DIRTY` fetch and rebase onto `origin/main`, resolving only three conflicts (take `plugins/kxmd/dist` from main and rebuild; union CHANGELOG Unreleased bullets, ours first; union the tracker "Landed in this tree" list, newest first). Any other known state, including `BLOCKED`, is `land_merge_not_ready`. Runs `docs` again when the tree changed, re-verifies unless `git merge-tree --write-tree origin/main HEAD` was clean, and pushes with the lease. Five rounds, then `land_conflict_manual`. |
| `unblock` | Reads `statusCheckRollup` and `reviewDecision`. Reruns one failed check with `gh run rerun --failed`. A second failure or `REVIEW_REQUIRED` is `land_blocked`. |
| `merge` | Refuses `land_merge_state_unknown` when `mergeStateStatus` stays `UNKNOWN`, and `land_merge_not_ready` for any known state other than `CLEAN` or `HAS_HOOKS`. Otherwise enables auto-merge with `enablePullRequestAutoMerge` and `mergeMethod: SQUASH`. When the response contains "clean status", squash-merges with `PUT /repos/{owner}/{repo}/pulls/{n}/merge` and commit title `<title> (#n)`. Polls `gh pr view --json state` every 30 seconds for up to 20 minutes. |
| `release` | Records the newest `v*` tag before the merge, waits for the Auto-Release run whose title contains the pull request title, requires a newer tag from `git ls-remote --tags origin`, then waits for the first `release.yml` run whose `createdAt` is after that Auto-Release run, with no title filter. Both run ids are written to `.kxmd/logs/land-release-context.json` and printed in the stage detail (`PUBLISHED <version> auto-release <id> release <id>`). Each wait prints one JSON line every 2 minutes (`waiting auto-release.yml 4m`). The npm poll is `npm view @kontextmind/kxmd@<version> version` every 30 seconds for 10 minutes. |
| `milestone` | Compares `plans/kxmd-roadmap/state.json` from before and after `docs`. When a phase goes from an open task to all tasks `done`, or the pull request body contains a `Milestone:` line, prints `deep_review_required: true` and exits 0. The review is the `/reanalyze-roadmap` skill, not this command. An absent state file passes with skipped. |

Refusals (exit 1): `project_required`, `land_dirty_tree`, `land_verify_failed`, `land_docs_failed`, `land_push_rejected`, `land_pr_body_missing`, `land_pr_title_missing`, `land_conflict_manual`, `land_merge_state_unknown`, `land_merge_not_ready`, `land_blocked`, `land_merge_failed`, `land_release_failed`, `land_publish_timeout`, `land_milestone_failed`.

`land_pr_title_missing`: the `pr` stage was not given `--title`, and the first commit subject on `origin/main..HEAD` is empty.

`land_verify_failed`: `npm run verify` exited non-zero. The stage line and `.kxmd/logs/land-verify-<tree>.json` include `exitCode`, the failing step when the output names one, a short excerpt of the failing lines, and `log` (the full output).

`land_merge_state_unknown`: `mergeStateStatus` stayed `UNKNOWN` until the wait bound. The stage does not pass and does not merge.

`land_merge_not_ready`: GitHub reported a known merge state that is not `CLEAN` or `HAS_HOOKS`, and the rebase stage is not going to rebase it (`BLOCKED`, and on the merge stage also `BEHIND` or `DIRTY`). The detail names the status.

## `kxmd supervise`

Persist the roadmap supervisor's memory in `.kxmd/state/supervisor.json` (`kxmd.supervisor.v1`, mode `0600`). The file holds in-flight lanes, the last-seen pull request number and merge state, the last-seen CI status and conclusion, and backoff timers. A missing file is empty. A malformed file or any other schema is refused and left unchanged. A later process reads the same file and continues.

```text
kxmd supervise status
kxmd supervise record --lane <unit> [--pr <n> --merge-state <status>] [--ci-status <status> --ci-conclusion <conclusion>] [--backoff-ms <n>] [--settled]
kxmd supervise tick
```

`record` updates one lane and keeps fields that this call does not set. `--settled` marks the lane not in flight. `--backoff-ms 0` clears the timer. `tick` clears backoff timers whose deadline has passed, leaves the lane in flight with its last-seen pull request and CI state, and appends one line to `.kxmd/logs/supervisor.log`. A timer still in the future is unchanged. `--dry-run` prints the writes and does not change the file or the log. `KXMD_SUPERVISE_NOW` overrides the clock with an ISO-8601 UTC timestamp.

Outside a KXMD project the command refuses `project_required` (exit 1).

Refusals (exit 1): `project_required`, `supervisor_unreadable`, `supervisor_schema_unsupported`, `supervisor_clock_invalid`, `lane_unit_invalid`, `supervisor_pr_invalid`, `supervisor_ci_invalid`, `supervisor_backoff_invalid`.

## `kxmd assign`

`kxmd assign` is the entry to this repository's developer assignment runner. Each verb spawns `node scripts/assignment-run.mjs <verb> ...` from the project root with that argument list, `stdio: "inherit"`, and the process environment unchanged. The command returns the child's exit code. It does not load a `.env` file, resolve paths, or repeat any runner check. Every validation rule, refusal code, and file the runner writes stays in [`scripts/assignment-run.mjs`](../../scripts/assignment-run.mjs). The loop, the records, and those codes are documented in [Assignment runner](../contributing/assignment-runner.md).

The command does not start the hub or the Runtime supervisor. It writes nothing itself. `--dry-run` prints the argv that would run and exits 0 without spawning. `--json` formats this command's own refusals and that dry-run plan. The runner's usage text documents no `--json` flag, and `accept` already prints JSON, so `--json` is not forwarded.

Outside a KXMD project the command exits 1 with `project_required`. A project that has no `scripts/assignment-run.mjs` exits 1 with `assign_runner_missing`. A missing required flag is a usage error and exits 2. If `node` cannot be started, the command exits 1 with `assign_spawn_failed`.

```text
kxmd assign run --manifest <path>
kxmd assign witness --record-dir <path>
kxmd assign plan-current --task-dir <path> --plan <path> --sha256 <hex> --base-commit <sha> --expected-generation <n>
kxmd assign attribute --task-dir <path> --record-dir <path> --class <class> --explanation-file <path>
kxmd assign observe-cost --task-dir <path> --input <path>
kxmd assign accept --task-dir <path> --commit <sha> --record-dir <path> --critic <path> --critic <path> [--observed-pr <id>] [--observed-ci <id>]
kxmd assign change-report --task-dir <path>
```

```bash
kxmd assign run --manifest /abs/tasks/fix-improve-sources/asg-writer-1.json
```

### `kxmd assign run`

Dispatches one closed manifest. The runner validates the route, the base, and the plan pointer, then writes the assignment record.

| Option | Argument | Description |
|---|---|---|
| `--manifest` | `<path>` | Absolute path to the `kxmd.assignment.v1` manifest. Passed through as given |

### `kxmd assign witness`

Runs the fixed witness named in the manifest against the staged tree.

| Option | Argument | Description |
|---|---|---|
| `--record-dir` | `<path>` | Absolute path to the assignment record directory |

### `kxmd assign plan-current`

Stamps or advances `plan-current.json` in the task directory.

| Option | Argument | Description |
|---|---|---|
| `--task-dir` | `<path>` | Absolute path to the task directory |
| `--plan` | `<path>` | Absolute path to the plan file |
| `--sha256` | `<hex>` | SHA-256 the runner expects for that file |
| `--base-commit` | `<sha>` | Commit the pointer records |
| `--expected-generation` | `<n>` | Generation the pointer must currently have |

### `kxmd assign attribute`

Attaches one private note under the record's `attribution/` directory. The note is not proof.

| Option | Argument | Description |
|---|---|---|
| `--task-dir` | `<path>` | Absolute path to the task directory |
| `--record-dir` | `<path>` | Absolute path to the assignment record directory |
| `--class` | `<class>` | `orchestration`, `model`, `environment`, or `unclassified` |
| `--explanation-file` | `<path>` | Absolute path to the note file |

### `kxmd assign observe-cost`

Imports one cost observation. The record is cost-only and cannot authorize acceptance.

| Option | Argument | Description |
|---|---|---|
| `--task-dir` | `<path>` | Absolute path to the task directory |
| `--input` | `<path>` | Absolute path to the observation file |

### `kxmd assign accept`

Binds the witnessed commit and two critic records. Optional observation ids are forwarded when present. `accept` prints JSON and takes no `--json` flag.

| Option | Argument | Description |
|---|---|---|
| `--task-dir` | `<path>` | Absolute path to the task directory |
| `--commit` | `<sha>` | Commit whose tree must equal the witnessed tree |
| `--record-dir` | `<path>` | Absolute path to the writer record directory |
| `--critic` | `<path>` | Absolute path to a critic record directory. Pass it twice |
| `--observed-pr` | `<id>` | Observed pull request id. Omitted unless set |
| `--observed-ci` | `<id>` | Observed CI run id. Omitted unless set |

### `kxmd assign change-report`

Prints the task's attempts, rework, and spend. The runner keeps provider-reported, list, unmetered, and unknown cost apart.

| Option | Argument | Description |
|---|---|---|
| `--task-dir` | `<path>` | Absolute path to the task directory |

## `kxmd docs`

Build and serve the tailnet docs site from this checkout. Both subcommands need a KXMD project: the Git root that contains `.kxmd/project.yaml`. They run from that root. No hub and no Runtime supervisor.

```text
kxmd docs build
kxmd docs serve [--port <port>]
```

```bash
kxmd docs build --dry-run
kxmd docs serve --dry-run --port 8765
```

### `kxmd docs build`

Runs `node plans/kxmd-roadmap/update-dashboard.mjs` and returns that process's exit code. The generator refreshes the roadmap pages and the MkDocs inputs from `plans/kxmd-roadmap/state.json`. `kxmd docs build` validates the state file and refuses on schema failure.

The build needs either `mkdocs` on `PATH` or `uv`. The command that works on this machine is `uv tool run --from mkdocs-material mkdocs build`. `uv tool install mkdocs-material` does not, because the package exposes no executable. When neither executable exists, the generator refuses with that same pair of options.

- No command-specific options.
- Honors `--dry-run`: prints `node plans/kxmd-roadmap/update-dashboard.mjs` and does not start the process. JSON key: `detail` (that command line), plus `dryRun: true`.
- Errors (exit 1): `project_required`, `docs_generator_missing` when `plans/kxmd-roadmap/update-dashboard.mjs` is absent.

### `kxmd docs serve`

Runs `python3 ops/docs-site/serve.py` with output streamed to the terminal, and returns that process's exit code. `--port` is appended as `--port <port>` when it is set. The server binds a tailnet address. With `--port`, it binds only that port and exits if the port is taken. Without `--port`, it tries 80 and then 8765 through 8780. See `ops/docs-site/serve.py`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--port` | `<port>` | the server's own port list | Port passed through to `serve.py` |

- Honors `--dry-run`: prints `python3 ops/docs-site/serve.py` (and `--port <port>` when given) and does not start the process. JSON key: `detail`.
- Errors (exit 1): `project_required`, `docs_server_missing` when `ops/docs-site/serve.py` is absent.

```bash
kxmd docs build --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"docs build","dryRun":true,"detail":"node plans/kxmd-roadmap/update-dashboard.mjs"}
```

```bash
kxmd docs serve --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"docs serve","dryRun":true,"detail":"python3 ops/docs-site/serve.py"}
```

A live `kxmd docs serve` runs until the server exits. Not run for this page.

## `kxmd run`

```text
kxmd run <workflow> [--brief <file>] [--lane <unit>] [prompt...]
```

Create a KXMD run without executing steps. The run pins the project's `homeRuntimeId`, config revision, and executor and tool policy revisions. Events store the prompt's SHA-256; its full text is kept in a local mode-0600 sidecar, `run-events.db.run-prompts.json`, and dispatch refuses a hash mismatch (`run_prompt_mismatch`). The Runtime supervisor starts if needed. Output explicitly reports no execution, live prerequisites, and separate drive/status/receipt commands. Use `kxmd runs drive <runId> --wait` for supported live one-shot calls; no hub or Pi worker is required. `--simulated` is a model-free experiment, not evidence that implementation ran. Local runs are inspected with `kxmd runs`, not the webhook-only `kxmd workflow get`.

- Arguments: `<workflow>`, Workflow id to run (a file under `.kxmd/workflows/`); `[prompt...]`, Run prompt (events keep its hash; the full text is kept in a local 0600 sidecar file).
- `--brief <file>` reads that file from the invocation directory, trims it, and uses the text as the prompt. The JSON envelope includes `brief` set to the path as given. `--brief` together with a positional prompt is `brief_and_prompt`. A file that cannot be read is `brief_unreadable`.
- `--lane <unit>` selects the recorded worktree before project discovery. A missing lane is `lane_missing`. A last run that is not settled is `lane_run_open`.
- Refuses `--workspace` (exit 2, `workspace_option_unsupported`).
- Needs a KXMD project. Starts and uses the Runtime; no hub needed. Honors `--dry-run`, which validates the project and prints the plan without starting the supervisor.
- JSON keys: `idempotent`, `run` (`runId`, `homeRuntimeId`, `status`, `configRevision`), `supervisor` (`runtimeId`, `port`, `started`), and `execution` (`status: not_started`, `mode: live`, `defaultHarness`, `authentication: not_checked`, `prerequisites`, `nextSteps`). Dry run: `projectRoot`, `workflowId`, `configRevision`, `defaultHarness`, `prerequisites`. The obsolete `phase: pre-3a` field is no longer returned.
- Errors: `workflow_required` (exit 2), `project_required`, `run_workflow_unknown`, `brief_and_prompt`, `brief_unreadable`, `lane_missing`, `lane_run_open`, `run_failed` with `issues` (any invalid file in the project fails the load, for example `gate_outcome_impossible`), `run_io_failed` (exit 1). `project_home_conflict` means this checkout is not the registered home for that project id: a different repository already owns it, the home runtime is immutable, or the primary checkout is already the home row. Use the original checkout, or a worktree of that repository. Do not copy the project id into an unrelated clone, and do not delete the database. `runtime_schema_newer` means the store was written by a newer release than this build. Upgrade KXMD. Do not delete the database.
- The `default` workflow that `kxmd init` writes does not set `limits.maxAgentTimeMs`, so it can be driven. A workflow that sets that limit is created, but `kxmd runs drive` refuses it with `run_handoff_required` (`limit_unsupported`); projects from older `kxmd init` templates carry it on `default`.

```bash
kxmd run default "Fix the flaky login test" --dry-run
```

```text
run plan: workflow default at sha256:80457232cbfc… (no run created)
```

```bash
kxmd run default "Fix the flaky login test" --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"run","dryRun":true,"projectRoot":"/work/proj","workflowId":"default","configRevision":"sha256:80457232cbfc0d1a88c53a2b693061083c83df6e95409e3ae7f75ccfc9f93cf4"}
```

Create a run (this starts the Runtime supervisor; stop it afterwards with `kxmd runtime stop`):

```bash
kxmd run default "Fix the flaky login test"
```

```text
run created: run_a80e84c98f514299b82f0157f4537ea3 (home rtm_1a42e069…, config sha256:b45f8f51a506…)
No steps executed. Project default harness: pi; per-agent harness settings take precedence.
Live prerequisite (...): ...
Live execution uses one-shot harness calls; no hub or Pi worker is required. Check installation/authentication with kxmd harness list.
Resolve the prerequisites above, then execute: kxmd runs drive run_a80e84c98f514299b82f0157f4537ea3 --wait
Inspect: kxmd runs status run_a80e84c98f514299b82f0157f4537ea3 --json; receipt: kxmd runs receipt run_a80e84c98f514299b82f0157f4537ea3 --json; cancel: kxmd runs cancel run_a80e84c98f514299b82f0157f4537ea3
These are local Runtime runs, not webhook workflows; use kxmd runs, not kxmd workflow get.
```

## `kxmd runs`

Reads and drives runs through the Runtime supervisor. Every subcommand needs a KXMD project, and every subcommand except a dry run starts the supervisor if it is not running. Under `--dry-run`, `status`, `list`, and `receipt` read from a supervisor that is already running and otherwise exit 2 with `dry_run_unsupported`; `drive` and `cancel` print a plan without contacting it. The run ID is the `runId` printed by `kxmd run`. Errors carry `issues` from the Runtime, for example `run_unknown`.

### `kxmd runs status`

```text
kxmd runs status <runId> [--lane <unit>]
```

Show the projected status of a run, including durable drive receipt state (open / receipt verified / unsettled / orphaned).

- Arguments: `<runId>`, Run id. `--lane <unit>` discovers the project from that lane's worktree (`lane_missing` when the record or path is absent, `lane_unit_invalid` when the unit is not a KXMD identifier, `lanes_unreadable` when the record cannot be read). Reads run state, but starts the supervisor if needed (not under `--dry-run`).
- Text: `run <id>: <status> (workflow <id>, updated <time>)`, then `root <path>` (the checkout the status read, which is the lane worktree when `--lane` is set), plus a drive line such as `drive <id>: open`, `completed (receipt verified)`, `unsettled <reason>`, `handoff`, `cancelled (<reason>)`, or `no receipt (orphaned)`.
- JSON keys: `projectRoot` (that same checkout), `run` (`runId`, `status`, `workflowId`, `configRevision`, `updatedAt`, ...), `drive` (`driveId`, `mode`, `openedAt`, `receipt`, `verified`, `divergence`).
- Errors: `project_required`, `run_status_failed`, `run_status_io_failed` (exit 1).

```bash
kxmd runs status run_a80e84c98f514299b82f0157f4537ea3
```

```text
run run_a80e84c98f514299b82f0157f4537ea3: preparing (workflow default, updated 2026-09-23T17:47:29.682Z)
root /work/proj
```

With no supervisor running:

```bash
kxmd runs status run_0123456789abcdef0123456789abcdef --dry-run
```

```text
kxmd runs status --dry-run refused: the Runtime supervisor is not running and --dry-run will not start it
```

### `kxmd runs drive`

```text
kxmd runs drive <runId> [--simulated] [--wait] [--timeout-ms <n>] [--lane <unit>]
```

Opens a drive of the run. With `--simulated`, a model-free producer reports every agent step as passed. Without `--simulated` the drive runs in live mode: each agent step invokes its harness through a one-shot producer, and the agent's model must be an admitted route (otherwise `producer_route_not_admitted`). When the role's `policy.fallback.onError` lists the failure class, the same attempt continues on the next admitted route and records `routing.route_switched`; an empty or absent list fails the attempt on the first route. A read-only step runs with the harness's read-only flags. A step with `write` access runs with an audited writer profile, which only `pi` and `grok` have; it must be a single assignment in a project whose `limits.maxConcurrentRuns` is 1, and its route must be on the writer roster in `.kxmd/roles/writer.yaml`. Otherwise the drive hands the run off with `step_unsupported`. Around each live attempt the Runtime fingerprints the checkout with `git rev-parse HEAD`, `git status`, and `git diff`: a write step settles `passed` only when the checkout changed (routing metadata `authored: true`), and a read-only step that changed it settles `failed` (`authoringWitness: readonly_mutated`).

| Option | Argument | Default | Description |
|---|---|---|---|
| `--simulated` | none | off | Use the model-free simulation producer |
| `--wait` | none | off | Wait until a drive receipt is recorded; exits 0 only for a VERIFIED COMPLETED settlement |
| `--timeout-ms` | `<n>` | `60000` | Wait timeout in milliseconds (default 60000, max 600000) |
| `--lane` | `<unit>` | none | Discover the project from this lane's worktree |

- Arguments: `<runId>`, Run id. `--lane` refuses `lane_missing` when the record or path is absent, and also `lane_unit_invalid` and `lanes_unreadable`.
- `--timeout-ms` applies only with `--wait` and must be an integer from 1 to 600000 (`run_drive_timeout_invalid`, exit 1).
- Mutates run state. Honors `--dry-run`.
- JSON keys without `--wait`: `runId`, `driveId`, `poll`, `mode`, `status` (`accepted`). With `--wait`: `receipt`, `verified`; a timeout prints `error: "timeout"`.
- Exit 0 when accepted, or with `--wait` only for a verified completed settlement; otherwise 1. Runtime refusals include `run_handoff_required` and `run_busy`, printed as `run drive failed: <request path>: <code>: <message>` (JSON: `error: "run_drive_failed"` with the code in `issues`). A `run_handoff_required` message ends with `(handoff reason <reason>; field <field>; detail <detail>)`, each part capped at 200 characters, so the refusal names what to change.

```bash
kxmd runs drive run_0123456789abcdef0123456789abcdef --simulated --dry-run
```

```text
drive plan: run run_0123456789abcdef0123456789abcdef in simulated mode (no events written)
```

A workflow that declares `limits.maxAgentTimeMs`, such as `default` in a project from an older `kxmd init` template, is handed off (see [`kxmd run`](#kxmd-run)):

```bash
kxmd runs drive run_a80e84c98f514299b82f0157f4537ea3 --simulated
```

```text
run drive failed: /v1/runs/run_a80e84c98f514299b82f0157f4537ea3/drive?projectRoot=%2Fwork%2Fproj: run_handoff_required: runtime request failed with HTTP 409 (handoff reason limit_unsupported; field limits.maxAgentTimeMs; detail agent-time budget enforcement is not available in this slice)
```

```bash
kxmd runs drive run_0123456789abcdef0123456789abcdef --simulated --wait --timeout-ms 120000
```

Not run: starts the Runtime and writes run events.

### `kxmd runs receipt`

```text
kxmd runs receipt <runId> [--all] [--lane <unit>]
```

Print the newest drive receipt for a run.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--all` | none | off | Print the capped receipt list for the run |
| `--lane` | `<unit>` | none | Discover the project from this lane's worktree |

- Arguments: `<runId>`, Run id. Text mode prints the newest receipt's settlement as JSON; `--all` prints the list. Starts the supervisor if needed (not under `--dry-run`). `--lane` refuses `lane_missing` when the record or path is absent, and also `lane_unit_invalid` and `lanes_unreadable`.
- JSON keys: `receipt`, or `receipts` with `--all`. Exit 1 with `no_receipts` when the run was never driven.

```bash
kxmd runs receipt run_0123456789abcdef0123456789abcdef --all --json
```

Not run: starts the Runtime supervisor.

### `kxmd runs cancel`

```text
kxmd runs cancel <runId> [--lane <unit>]
```

Durably request cancellation of a run: records `run.cancel_requested` then `run.status_changed`. Cancelling a terminal run is an idempotent no-op.

- Arguments: `<runId>`, Run id. `--lane <unit>` discovers the project from that lane's worktree (`lane_missing` when the record or path is absent, `lane_unit_invalid` when the unit is not a KXMD identifier, `lanes_unreadable` when the record cannot be read).
- Mutates run state. Honors `--dry-run`.
- JSON keys: `idempotent`, `run` (`runId`, `status`).

```bash
kxmd runs cancel run_0123456789abcdef0123456789abcdef --dry-run
```

```text
cancel plan: run run_0123456789abcdef0123456789abcdef (no events written)
```

### `kxmd runs list`

```text
kxmd runs list
```

List recent runs for the current project. A run whose event log could not be folded is marked `[state unverified: <reason>]`.

No command-specific options.

- JSON keys: `runs` (`runId`, `status`, `workflowId`, `createdAt`, `projectionError`). Text prints `no runs` when empty. Starts the supervisor if needed (not under `--dry-run`).

```bash
kxmd runs list
```

Not run: starts the Runtime supervisor.

## `kxmd runtime`

Manages the detached KXMD Runtime supervisor: a token-authenticated API on a random `127.0.0.1` port with a stable logical runtime identity, state under `<state root>/runtime/`, and an outbox that syncs run state to the hub.

### `kxmd runtime start`

```text
kxmd runtime start
```

Start the Runtime supervisor if not running.

No command-specific options.

- Starts a detached process. Honors `--dry-run`.
- JSON keys: `runtimeId`, `port`, `started`.

```bash
kxmd runtime start --dry-run
```

```text
runtime supervisor would auto-start
```

### `kxmd runtime status`

```text
kxmd runtime status
```

Show Runtime supervisor liveness, judged by its heartbeat as well as its PID. When it is running, also shows each project's outbox sync state (`pending`, `acked`, `refused` counts and the refusal codes).

No command-specific options.

- Reads only. Never starts the supervisor.
- JSON keys: `running`, `runtimeId`, `pid`, `port`, `state`, `heartbeatAt`, `startedAt`, `sync`.
- Exit 0 when running, 1 when not (the JSON still says `ok: true`).
- When the supervisor process is up but `GET /v1/sync/status` fails, the text line is `sync: the supervisor is running but did not answer /v1/sync/status`. The usual causes are a hung supervisor, a token the status command does not hold, or a supervisor started before an upgrade. `kxmd runtime stop` and `kxmd runtime start` replace it. A binding this build cannot read is a warning and `no_hub`, not a stalled sync; restart after upgrading and before a cloud bind. See [Check sync status](../operations/runtime-sync.md#check-sync-status).

```bash
kxmd runtime status
```

```text
runtime supervisor is not running
```

```bash
kxmd runtime status --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"runtime status","running":false}
```

### `kxmd runtime sync-retry`

```text
kxmd runtime sync-retry
```

Re-queue outbox rows the hub durably refused, after the hub-side state is corrected.

No command-specific options.

- Needs a running supervisor (it never starts one) and a KXMD project. Honors `--dry-run`, but still checks the supervisor first.
- JSON keys: `retried`, `projectId`, and the Runtime's result fields.
- Errors: `runtime_not_running`, `project_required` (exit 1).

```bash
kxmd runtime sync-retry --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"runtime sync-retry","error":"runtime_not_running"}
```

### `kxmd runtime stop`

```text
kxmd runtime stop
```

Gracefully stop the Runtime supervisor.

No command-specific options.

- Honors `--dry-run`. When nothing is running it prints `stopped: false` and exits 0.
- JSON keys: `stopped`.

With no supervisor running (the not-running check happens before the dry-run check):

```bash
kxmd runtime stop --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"runtime stop","stopped":false}
```

## `kxmd agent`

### `kxmd agent worker`

```text
kxmd agent worker --name <name> --project <project> [--model <id>] [--fallback-models <ids>] [--tools <names>] [--session-isolation workflow|off] [--no-continue] [--fresh-start]
```

Starts a long-lived, supervised Pi RPC worker in the foreground through `scripts/kxmd-worker.mjs`. The worker does not read models, tools, roles, or ownership from any workspace file; pass them explicitly.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--name` | `<name>` | `KXMD_AGENT_NAME` | Agent name |
| `--project` | `<project>` | `KXMD_PROJECT` | Hub project |
| `--model` | `<id>` | `KXMD_WORKER_MODEL`, else the Pi default | Primary model |
| `--fallback-models` | `<ids>` | `KXMD_WORKER_FALLBACK_MODELS` | Comma-separated fallback models |
| `--tools` | `<names>` | `KXMD_WORKER_TOOLS`, else Pi defaults | Comma-separated Pi tool allowlist |
| `--session-isolation` | `<mode>` | `off` | Pi session isolation: workflow or off (default: off for upgrade compatibility) |
| `--no-continue` | none | continue on | Disable every session resume |
| `--fresh-start` | none | off | Skip only the initial session resume |

- Needs Pi and a reachable hub. Runs until stopped (`kxmd hub stop` stops managed workers too). The exit code is the worker's.
- A name and project are required (exit 2 otherwise); an invalid isolation mode exits 2.
- `--dry-run` prints a `kxmd.worker-result.v1` envelope with `workspace`, `name`, `project`, `model`, `fallbackModels`, `tools`, `sessionIsolation`, `continue`, `freshStart`.
- Before Pi starts, the worker runs `--model` and every `--fallback-models` entry through the Pi native-vendor brake. A model whose vendor has its own harness (for example `xai/…`, `openai-codex/…`, `openrouter/x-ai/…` or `antigravity/claude-…`) exits 1 with `pi_native_impersonation_blocked: <message>` on stderr; use the native harness, or an admitted Pi route such as `openrouter/qwen/qwen3.7-plus`. `--dry-run` does not run this check. See [Harness routing](harness-routing.md#what-the-brake-refuses).
- The remaining worker variables are described in [Long-lived worker settings](configuration.md#long-lived-worker-settings).

```bash
kxmd agent worker --name reviewer --project demo --model openrouter/qwen/qwen3.7-plus --tools read,grep,find,ls --session-isolation workflow --fresh-start --dry-run
```

```text
would start worker
```

```bash
kxmd agent worker --name coordinator --project demo --model openrouter/qwen/qwen3.7-plus --session-isolation workflow
```

Not run: starts a long-lived Pi worker.

## `kxmd workflow`

Hub workflow runs (signed-webhook workflows with stages, evidence, waits, and a journal) and workflow definition files. `list`, `get`, and `export` read the local hub store, not a remote hub. `checkpoint`, `record`, and `wait` call the hub as an agent, like the [`peer`](#kxmd-peer) commands, and share their policy checks and output shape. `definitions`, `add`, `remove`, and `modify` edit `kxmd.workflow.v1` files in `.kxmd/workflows/` (local) or `<KXMD_USER_CONFIG_DIR>/workflows/` (global).

### `kxmd workflow list`

```text
kxmd workflow list
```

List local workflow runs: the newest 200 runs in `.kxmd/state/kxmd.db` (or `KXMD_DATA_PATH`), opened read-only.

No command-specific options.

- JSON keys: `runs`. Exit 1 with `state_unavailable` when the store does not exist.

```bash
kxmd workflow list --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"workflow list","runs":[]}
```

### `kxmd workflow get`

```text
kxmd workflow get <runId>
```

Show one local workflow run with its stages, evidence, waits, and journal.

- Arguments: `<runId>`, Workflow run ID. No command-specific options. Reads only.
- JSON keys: `run`, `journal`. Exit 1 with `workflow_not_found` or `state_unavailable`.

```bash
kxmd workflow get wf_missing --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"workflow get","error":"workflow_not_found"}
```

### `kxmd workflow checkpoint`

```text
kxmd workflow checkpoint [runId] [stageId] [status] [summary] [--evidence <json>] [--evidence-refs <json>]
```

Record a workflow stage checkpoint with evidence. Warnings and failures require another attempt until the stage passes or its attempts are exhausted. Peer-reply requirements must cite durable message IDs through `--evidence-refs`; caller-written evidence strings cannot satisfy them.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--run-id` | `<id>` | none | Workflow run ID |
| `--stage-id` | `<id>` | none | Active stage ID |
| `--status` | `<status>` | none | passed, warning, or failed |
| `--summary` | `<text>` | none | Stage summary |
| `--evidence` | `<json>` | none | Key-value evidence JSON |
| `--evidence-refs` | `<json>` | none | Peer evidence references JSON |
| `--payload` | `<json>` | none | JSON payload |

- Positional arguments and options are interchangeable; `--payload` supplies any of the fields as one JSON object, and explicit flags override it. `--evidence` is an object of up to 64 string values; `--evidence-refs` maps each requirement to `{"messageIds":[...]}` (1 to 16 IDs).
- Needs a hub. Mutates the run. Honors `--dry-run` (prints the parsed `args`).
- Output is the hub's checkpoint result. Policy refusals: `tool_policy_denied`, `session_token_invalid`, `attempt_token_invalid`.

```bash
kxmd workflow checkpoint wf_123 implement passed "Tests pass" --evidence '{"implementation-diff":"commit abc123"}' --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"workflow checkpoint","dryRun":true,"args":{"evidence":{"implementation-diff":"commit abc123"},"runId":"wf_123","stageId":"implement","status":"passed","summary":"Tests pass"}}
```

```bash
kxmd workflow checkpoint --run-id wf_123 --stage-id review --status passed --summary "Two reviews agree" --evidence-refs '{"independent peer reviews":{"messageIds":["msg_a","msg_b"]}}'
```

Not run: writes to a hub workflow.

### `kxmd workflow record`

```text
kxmd workflow record [runId] [category] [area] [summary] [--stage-id <id>] [--severity <level>] [--details <text>] [--evidence <items...>] [--related-entry-ids <ids...>]
```

Record workflow journal knowledge in one of ten categories: plan, decision, contradiction, error, lesson, observation, hypothesis, experiment, state-change, or skill-candidate.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--run-id` | `<id>` | none | Workflow run ID |
| `--category` | `<category>` | none | plan, decision, contradiction, error, lesson, observation, hypothesis, experiment, state-change, skill-candidate |
| `--area` | `<area>` | the stage's area with `--stage-id` | harness, gates, implementation, workflow, documentation, security, other (defaults to the stage area with --stage-id) |
| `--stage-id` | `<id>` | none | Stage the entry is about; the hub derives attempt and default area |
| `--severity` | `<level>` | `info` | info, warning, error |
| `--summary` | `<text>` | none | Entry summary |
| `--details` | `<text>` | none | Detailed text |
| `--evidence` | `<items...>` | none | Evidence strings |
| `--related-entry-ids` | `<ids...>` | none | Related entry IDs |
| `--payload` | `<json>` | none | JSON payload |

- `--evidence` (up to 32) and `--related-entry-ids` (up to 16) take space-separated values. `lesson` and `skill-candidate` entries require evidence.
- Area is optional. With three positionals and no `--summary`, the third positional is the summary: `record <runId> <category> <summary>`. The four-positional form `record <runId> <category> <area> <summary>` still works.
- `--stage-id` binds the entry to that stage. The hub derives the attempt (the current attempt for an in-progress or waiting stage, the last attempt consumed for a finished stage); callers cannot set it. Without `--area`, the entry takes the stage's declared area. With neither an area nor a stage that declares one, the hub answers 400 `invalid_improvement_area`; a stage that is not part of the run answers `invalid_journal_relation`.
- The journal covers hub webhook runs only. A `kxmd run` ID answers `workflow_not_found`.
- Needs a hub. Mutates the journal. Honors `--dry-run`.

```bash
kxmd workflow record wf_123 lesson gates "Flaky test hid a race" --severity warning --evidence https://ci.example.com/run/42 --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"workflow record","dryRun":true,"args":{"severity":"warning","evidence":["https://ci.example.com/run/42"],"runId":"wf_123","category":"lesson","area":"gates","summary":"Flaky test hid a race"}}
```

Bound to a stage, with the area taken from the stage:

```bash
kxmd workflow record wf_123 lesson "Flaky test hid a race" --stage-id verify --evidence https://ci.example.com/run/42 --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"workflow record","dryRun":true,"args":{"stageId":"verify","evidence":["https://ci.example.com/run/42"],"runId":"wf_123","category":"lesson","summary":"Flaky test hid a race"}}
```

### `kxmd workflow wait`

```text
kxmd workflow wait [runId] [stageId] [signalKey] [summary] [--evidence <json>] [--evidence-refs <json>] [--timeout-ms <ms>]
```

Wait for a workflow signal callback: pauses the active stage until a signed external callback checkpoints it. Inside a project, a run that this project's Runtime store holds goes to the Runtime instead of the hub (the supervisor starts if needed); any other run ID, including a hub workflow run of the same `run_` + 32-hex shape, goes to the hub. The Runtime has no wait state yet: it checks that the run exists, answers `waiting: true`, and records nothing, so the command prints `waiting for signal on KXMD run <id>` although the run is unchanged.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--run-id` | `<id>` | none | Workflow run ID |
| `--stage-id` | `<id>` | none | Active stage ID |
| `--signal-key` | `<key>` | none | Wait signal key |
| `--summary` | `<text>` | none | Expected result summary |
| `--evidence` | `<json>` | none | Evidence JSON |
| `--evidence-refs` | `<json>` | none | Peer evidence refs JSON |
| `--timeout-ms` | `<ms>` | hub default (24 hours) | Wait timeout in milliseconds |
| `--payload` | `<json>` | none | JSON payload |

- `--timeout-ms` accepts 1000 through 2592000000 (30 days).
- Needs a hub (or the Runtime for KXMD runs). Mutates a hub run; changes nothing for a Runtime run. Honors `--dry-run`.

```bash
kxmd workflow wait wf_123 verify github-pr-42-checks "Waiting on CI" --timeout-ms 3600000 --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"workflow wait","dryRun":true,"args":{"timeoutMs":3600000,"runId":"wf_123","stageId":"verify","signalKey":"github-pr-42-checks","summary":"Waiting on CI"}}
```

### `kxmd workflow signal`

```text
kxmd workflow signal <runId> <signalKey> <status> <summary> [evidence...] [--delivery-id <id>]
```

Post a signed workflow callback or unblock a KXMD run. It is [`kxmd gate signal`](#kxmd-gate-signal) without `--recovery-action`; see that section for credentials, output, and errors.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--delivery-id` | `<id>` | `cli-signal:<uuid>` | Stable callback delivery ID |

- Arguments: `<runId>` Workflow run ID; `<signalKey>` Wait signal key; `<status>` passed, warning, or failed; `<summary>` Callback summary; `[evidence...]` required-key=evidence pairs.

```bash
KXMD_WORKFLOW_ID=provenance-review KXMD_WORKFLOW_SIGNAL_SECRET="$SIGNAL_SECRET" kxmd workflow signal wf_123 ci-checks passed "CI green" --dry-run --json
```

```text
{"schema":"kxmd.worker-result.v1","ok":true,"command":"signal","runId":"wf_123","signalKey":"ci-checks","status":"passed","evidence":{},...,"outcome":"passed","summary":"would post signed signal"}
```

### `kxmd workflow start`

```text
kxmd workflow start [definitionId] [--payload <json|@file>] [--delivery-id <id>] [--event <name>]
```

POST a signed workflow-start webhook to `<hub>/v1/webhooks/<definitionId>` under the [KXMD sender contract](../guides/webhook-workflows.md#kxmd-sender-contract): `x-kxmd-signature` is an HMAC-SHA256 over the timestamp (`x-kxmd-timestamp`), the delivery ID (`x-kxmd-delivery-id`), the definition ID and the body, so a captured request cannot start a second run under another delivery ID. Repeating a delivery ID with the same body returns the existing run ID as a duplicate; with a different body the hub answers 409 `webhook_delivery_conflict`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--payload` | `<json>` | `{}` | JSON object or @file |
| `--delivery-id` | `<id>` | `cli-<uuid>` | Stable provider delivery ID |
| `--event` | `<name>` | none | Optional provider event name |

- Arguments: `[definitionId]`, Workflow definition ID (default `KXMD_WORKFLOW_ID`).
- The secret comes from the definition's `secretEnv` when `KXMD_WEBHOOK_WORKFLOWS` or `KXMD_WEBHOOK_WORKFLOWS_FILE` is configured (never both), otherwise from `KXMD_WORKFLOW_SECRET`. `--event` is sent as `x-github-event` and added to the payload as `event` when the payload has none.
- Needs a hub. Creates a run. Honors `--dry-run`.
- JSON keys: `definitionId`, `deliveryId`, `status`, `runId`, `duplicate` (dry run: `definitionId`, `deliveryId`, `event`).
- Errors: missing definition ID or secret (plain text, exit 2), `invalid_payload` (exit 2, the payload must be a JSON object), `workflow_start_failed` (exit 1).

```bash
KXMD_WORKFLOW_SECRET="$SECRET" kxmd workflow start provenance-review --payload '{"task":{"id":"T-1","summary":"Review auth change"}}' --dry-run
```

```text
would POST a signed workflow webhook
```

```bash
KXMD_WEBHOOK_WORKFLOWS_FILE=workflows.json kxmd workflow start provenance-review --payload @payload.json --delivery-id jira-T-1 --event issue_updated
```

Not run: posts to a hub and starts a workflow.

### `kxmd workflow export`

```text
kxmd workflow export <runId> [--input <file>] [--out-dir <dir>]
```

Export a proposed retrospective: writes `<runId>.json` and `<runId>.md` built from the run and its journal. The source is the local hub store, or an offline snapshot (`{"run":...,"journal":[...]}`) with `--input`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--input` | `<file>` | local store | Offline snapshot JSON |
| `--out-dir` | `<dir>` | `.kxmd/assets/retrospectives` | Directory under workspace assets |

- Arguments: `<runId>`, Workflow run ID.
- `--out-dir` must resolve inside the workspace assets directory (`output_outside_workspace_assets`, exit 2).
- Writes two files. Honors `--dry-run`.
- JSON keys: `jsonPath`, `mdPath`, `reviewDecision`. Errors (exit 1): `state_database_not_found`, `workflow_not_found`, `snapshot_missing`, `run_id_mismatch`.

```bash
kxmd workflow export wf_missing --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"retrospective export","error":"workflow_not_found"}
```

### `kxmd workflow definitions`

```text
kxmd workflow definitions [--scope all|global|local]
```

List workflow definitions across scopes.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--scope` | `<scope>` | `all` | Filter by scope: all, global, or local |

- Reads only. JSON keys: `workflows` (`id`, `description`, `scope`, `filePath`, `stepCount`, `roles`).

```bash
kxmd workflow definitions
```

```text
WORKFLOW DEFINITIONS:
  default                  [local]          3 steps (roles: coordinator, implementer) Plan, implement, and verify a local change.
```

### `kxmd workflow add`

```text
kxmd workflow add [workflowId] [--template <name> | --file <path> | --pick [selection]] [--description <text>] [--scope global|local] [--overwrite]
```

Add a workflow definition to global or local configuration. With `--template <name>`, the named built-in template is written under the workflow ID. Without a workflow ID, or with `--pick`, you choose from the built-in templates and, for local scope, existing global definitions; a global definition with a template's ID is not offered. The choice is written under its own ID with its content: the template, or a copy of the global definition's file, with `--description` replacing its description. With `--file`, the YAML file is copied as-is once it passes the local check below. Otherwise a one-step scaffold is written: one `implementer` agent step with write access to `control` that ends the run `completed` on `passed` and `failed` on `failed`.

IDs are flat, portable lowercase slugs, at most 64 characters: use `bug-fix`, not `software-engineering/bug-fix`. Paths, traversal, and reserved platform names fail before writing. Imported definitions must use `kxmd.workflow.v1`, with `agent` rather than legacy `role` steps and no top-level `id`; installation validates the runner's restricted YAML, schema, and transitions before creating directories or replacing a file. `--pick` copies a selected global definition, honors `--description`, and preserves an explicit destination ID. A global definition is not silently replaced with a scaffold.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--file` | `<path>` | none | Path to YAML workflow definition file |
| `--description` | `<text>` | `Workflow <id>`, or the template's | Workflow description |
| `--scope` | `<scope>` | `local` | Configuration scope: global or local (default: local) |
| `--overwrite` | none | off | Overwrite existing workflow definition if present |
| `--pick` | `[selection]` | none | Pick from available workflow templates (index or id) |
| `--template` | `<name>` | none | Start from a built-in template: `implement-and-verify`, `dual-critic-review`, or `spec-and-plan` |

- Templates: `implement-and-verify` runs the `implementer` agent, then the project's `test` gate, and a failing gate (`implementation-failure`) sends the work back to `implement` at most twice. `dual-critic-review` adds two review steps between them, both run as the `coordinator` agent with read access; point `review-arch` and `review-cli` at your own agents for independent critics. `spec-and-plan` plans and then reviews the plan, both as `coordinator`, reading the repository only.
- The templates and the scaffold are valid `kxmd.workflow.v1` definitions that use only what `kxmd init` creates: the `coordinator` and `implementer` agents, the `control` repository, and the `test` gate. Each was checked with `kxmd init --json` and `kxmd run <id> --dry-run` for this page. A new file under `.kxmd/workflows/` is a permission expansion that `kxmd trust check` asks you to review before you commit it.
- Writes `<scope dir>/workflows/<id>.yaml`. `kxmd run` loads only `.kxmd/workflows/`, so a `--scope global` definition is not runnable until it is copied into a project. `--dry-run` plans the write and writes nothing.
- Local scope belongs to a KXMD project: the file lands in the project root's `.kxmd/workflows/` from any subdirectory, and outside a project the command refuses with `project_not_found` and creates nothing. Before writing, the project loader checks the project with the new document in place of any file of that ID, using the parser, schema and bundle rules `kxmd run` uses. If the project would not load, the command refuses with `workflow_invalid`, lists each issue and writes nothing, also under `--dry-run`. So `--file` or a picked global definition with a top-level `id` or a `role:` step, the shape `workflow add` wrote through 0.7.92, is refused, and `--overwrite` replaces a file left in that shape. Global definitions receive ID, schema and transition checks, but have no project references to validate.
- Refusals exit 2 and honor `--json`: `workflow_template_unknown` (the text names the three templates), `workflow_id_required` (no workflow ID), `workflow_add_conflict` (`--template` combined with `--file` or `--pick`), `project_not_found`, and `workflow_invalid` (with `issues`, each `{phase, code, file, message}`). Other input, file and overwrite failures exit 1 with `workflow_add_failed` and `message`. No failure writes the destination, and dry runs do not create missing local, global, or runtime directories.
- JSON keys: `workflowId`, `id`, `filePath`, `scope`.

Start a first workflow from a template:

```bash
kxmd workflow add implement --template implement-and-verify
```

```text
Added workflow 'implement' to local (/work/proj/.kxmd/workflows/implement.yaml)
```

```bash
kxmd workflow add demo-flow --description "Demo" --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"workflow add","workflowId":"demo-flow","id":"demo-flow","filePath":"/work/proj/.kxmd/workflows/demo-flow.yaml","scope":"local","dryRun":true,"planned":[{"action":"write","target":"/work/proj/.kxmd/workflows/demo-flow.yaml"}]}
```

```bash
kxmd workflow add implement --template nope
```

```text
workflow add failed: unknown template nope; choose implement-and-verify, dual-critic-review, spec-and-plan
```

Add a definition you wrote yourself (Not run):

```bash
kxmd workflow add release-check --file ./release-check.yaml
```

### `kxmd workflow remove`

```text
kxmd workflow remove [workflowId] [--scope global|local] [--pick [selection]]
```

Remove a workflow definition.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--scope` | `<scope>` | `local` | Configuration scope: global or local (default: local) |
| `--pick` | `[selection]` | none | Pick a workflow to remove (index or id) |

- Deletes a file. `--dry-run` plans the deletion, deletes nothing, and reports `removed: false`. JSON keys: `workflowId`, `id`, `removed`, `filePath`, `scope`.

```bash
kxmd workflow remove release-check --dry-run
```

```text
dry run: remove workflow 'release-check' from local
  would delete /work/proj/.kxmd/workflows/release-check.yaml
```

### `kxmd workflow modify`

```text
kxmd workflow modify [workflowId] [--description <text>] [--scope global|local] [--pick [selection]]
```

Modify a workflow definition's description and rewrite its file.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--description` | `<text>` | unchanged | Updated description |
| `--scope` | `<scope>` | first match | Configuration scope: global or local |
| `--pick` | `[selection]` | none | Pick a workflow to modify (index or id) |

- Rewrites the file (re-serialized YAML). `--dry-run` returns the modified definition and plans the write without making it. JSON keys: `workflowId`, `id`, `workflow`, `filePath`, `scope`.

```bash
kxmd workflow modify default --description "Changed" --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"workflow modify","workflowId":"default","id":"default","workflow":{"schema":"kxmd.workflow.v1","description":"Changed","coordinator":"coordinator",...},"filePath":"/work/proj/.kxmd/workflows/default.yaml","scope":"local","dryRun":true,"planned":[{"action":"write","target":"/work/proj/.kxmd/workflows/default.yaml"}]}
```

## `kxmd gate`

Validates workflow definitions and operates evidence gates. The group has exactly five gates; names declared in a workspace `gates.json` that do not map to one of them have no runner, and there is no generic subcommand that runs a gate by name. Results use the `kxmd.worker-result.v1` envelope and, outside `--dry-run`, are appended to `.kxmd/logs/telemetry.jsonl`.

### `kxmd gate validate`

```text
kxmd gate validate [--file <path>]
```

Validate workflow definitions without printing secrets. An explicit `--file` accepts a local `kxmd.workflow.v1` YAML/JSON mapping or a webhook JSON array. Local mappings use the runner's restricted YAML parser, schema, and transition compiler; use `kxmd init --dry-run` to also validate project references. Without `--file`, `KXMD_WEBHOOK_WORKFLOWS_FILE` or inline `KXMD_WEBHOOK_WORKFLOWS` remain webhook-only JSON sources, exactly as the hub loads them.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--file` | `<path>` | configured source | Workflow definition file |

- For webhook definitions, each `secretEnv` must name a set variable holding at least 16 characters (likewise `signalSecretEnv` when declared); otherwise parsing fails.
- Reads definitions; appends telemetry. No hub needed.
- JSON keys: `source`, `file`, `workflows`, `warnings`; local entries contain `id` and `schema`, while webhook entries contain `id`, `secretConfigured`, and `signalSecretConfigured`. `outcome` is `warning` when warnings exist.
- Exit 2 for `workflow_source_required` or `ambiguous_workflow_source` (both variables set); exit 1 for `file_not_found` or a parse error.

Validate an installed local template:

```bash
kxmd gate validate --file .kxmd/workflows/bug-fix.yaml
```

```bash
KXMD_WORKFLOW_SECRET="$SECRET" kxmd gate validate --file workflows.json
```

```text
validated 1 workflow(s) from file with 1 warning(s)
```

```bash
KXMD_WORKFLOW_SECRET="$SECRET" kxmd gate validate --file workflows.json --json
```

```text
{"schema":"kxmd.worker-result.v1","ok":true,"command":"validate","source":"file","file":"/work/proj/workflows.json","workflows":[{"id":"provenance-review","secretConfigured":true,"signalSecretConfigured":false}],"warnings":["workflow provenance-review stage review evidence policy independent peer reviews: degradation.minProducers is 1 (< 2); a single producer can satisfy the degraded peer-reply quorum"],...,"outcome":"warning",...}
```

### `kxmd gate artifacts-exist`

```text
kxmd gate artifacts-exist --path <file>
```

Verify a non-empty file under workspace assets. The path resolves against the current directory and must be a regular, non-empty file inside the workspace assets directory both lexically and after resolving links.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--path` | `<file>` | required | Artifact file under workspace assets |

- Reads the file; appends telemetry.
- JSON keys: `path`, `bytes`. Exit 1 with `artifact_missing`, `artifact_empty`, `artifact_not_file`, `artifact_unreadable`, or `artifact_outside_workspace_assets`; a missing `--path` exits 2.

```bash
kxmd gate artifacts-exist --path .kxmd/assets/reports/summary.md
```

```text
artifact exists and is non-empty under workspace assets
```

```bash
kxmd gate artifacts-exist --path README.md --json
```

```text
{"schema":"kxmd.worker-result.v1","ok":false,"command":"artifacts-exist","error":"artifact_outside_workspace_assets","path":"/work/proj/README.md",...,"outcome":"failed","summary":"artifact verification failed: artifact_outside_workspace_assets"}
```

### `kxmd gate degrade`

```text
kxmd gate degrade <runId> <stageId> --requirement <key> --reason <text>
```

Approve a configured lower peer quorum for the current attempt of a stage, as allowed by that requirement's evidence policy. Uses the administrative token in `KXMD_AUTH_TOKEN`; do not put secrets in the reason.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--requirement` | `<key>` | none | Canonical requirement key |
| `--reason` | `<text>` | none | Non-secret operator reason |

- Arguments: `<runId>` Workflow run ID; `<stageId>` Active stage ID.
- Both options and `KXMD_AUTH_TOKEN` are required (plain text, exit 2).
- Needs a hub. Mutates the run. Honors `--dry-run`.
- JSON keys: `runId`, `stageId`, `requirementKey`, `status`, `duplicate`, `approvalId`. Failure: `workflow_degradation_failed` (exit 1).

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd gate degrade wf_123 review --requirement "independent peer reviews" --reason "one reviewer offline" --dry-run
```

```text
would approve configured degraded quorum for wf_123/review/independent peer reviews
```

### `kxmd gate signal`

```text
kxmd gate signal <runId> <signalKey> <status> <summary> [evidence...] [--delivery-id <id>] [--recovery-action <action>]
```

Post a signed workflow callback that checkpoints a waiting stage.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--delivery-id` | `<id>` | `cli-signal:<uuid>` | Stable callback delivery ID |
| `--recovery-action` | `<action>` | none | KXMD recovery action: retry, fail, cancel, unblock |

- Arguments: `<runId>` Workflow run ID; `<signalKey>` Wait signal key; `<status>` passed, warning, or failed; `<summary>` Callback summary; `[evidence...]` required-key=evidence pairs.
- Inside a project, a run that this project's Runtime store holds is signaled in the Runtime (the supervisor starts if needed) and `--recovery-action` is passed through. JSON keys: `runId`, `signalKey`, `status`, `unblocked`, `deliveryId`. Hub workflow runs share the `run_` + 32-hex shape, so the store, not the ID, decides.
- Otherwise it is a hub webhook callback: `KXMD_WORKFLOW_ID` names the definition, and the secret is the definition's `signalSecretEnv` (falling back to `secretEnv`) when a definition source is configured, else `KXMD_WORKFLOW_SIGNAL_SECRET`. The callback is signed under the [KXMD sender contract](../guides/webhook-workflows.md#kxmd-sender-contract), bound to its timestamp, delivery ID, definition, run and signal key. JSON keys: `duplicate`, `deliveryId`.
- Reuse `--delivery-id` to retry one unchanged callback without a duplicate; each send re-signs with a fresh timestamp.
- Honors `--dry-run`. Exit 2 for a missing argument, an invalid status, malformed or duplicate evidence keys, or missing `KXMD_WORKFLOW_ID` or secret; exit 1 for `signal_failed`.

```bash
KXMD_WORKFLOW_ID=provenance-review KXMD_WORKFLOW_SIGNAL_SECRET="$SIGNAL_SECRET" kxmd gate signal wf_123 ci-checks passed "CI green" "tests=https://ci.example.com/run/42" --dry-run --json
```

```text
{"schema":"kxmd.worker-result.v1","ok":true,"command":"signal","runId":"wf_123","signalKey":"ci-checks","status":"passed","evidence":{"tests":"https://ci.example.com/run/42"},...,"outcome":"passed","summary":"would post signed signal"}
```

```bash
kxmd gate signal run_0123456789abcdef0123456789abcdef verify passed "operator verified" --recovery-action unblock --dry-run
```

```text
would post signal to KXMD run
```

### `kxmd gate github`

GitHub adapters. The only adapter is `watch`.

### `kxmd gate github watch`

```text
kxmd gate github watch --run-id <id> --stage-id <id> --signal-key <key> --repo <owner/name> --pr <number> [--required <names>] [--timeout-ms <ms>] [--interval-ms <ms>] [--delivery-id <id>]
```

Poll required checks and post the signed signal. The adapter polls the pull request's head commit check runs on `api.github.com` until every required check concludes or the timeout expires, then posts a signed `passed`, `warning`, or `failed` callback. On timeout it posts `failed` with summary `github_watch_timeout` and exits 4.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--run-id` | `<id>` | required | Workflow run ID |
| `--stage-id` | `<id>` | required | Waiting stage ID |
| `--signal-key` | `<key>` | required | Wait signal key |
| `--repo` | `<owner/name>` | required | GitHub repository |
| `--pr` | `<number>` | required | Pull request number |
| `--required` | `<names>` | none | Comma-separated required check names |
| `--timeout-ms` | `<ms>` | `1800000` | Watch timeout |
| `--interval-ms` | `<ms>` | `15000` | Poll interval |
| `--delivery-id` | `<id>` | generated per wait | Stable callback delivery ID |

- Needs `KXMD_WORKFLOW_ID`, a signal secret (as for `gate signal`), and `GITHUB_TOKEN` or `GH_TOKEN`. Without a GitHub token it exits 1 with summary `github_auth_unavailable` and `skipped: true`, without calling GitHub.
- Calls GitHub and the hub. `--dry-run` still polls GitHub but does not post.
- JSON keys: `posted`, `status`, `summary`, `evidence`, `deliveryId`, `skipped`. Failure summaries include `github_pr_unavailable`, `github_head_unavailable`, `github_checks_unavailable`, `workflow_not_waiting`, `signal_failed`. A payload that would contain a secret is refused with `redaction_failure`.

```bash
KXMD_WORKFLOW_ID=provenance-review KXMD_WORKFLOW_SIGNAL_SECRET="$SIGNAL_SECRET" kxmd gate github watch --run-id wf_123 --stage-id review --signal-key github-pr-42-checks --repo acme/web --pr 42 --required build,test --dry-run --json
```

```text
{"schema":"kxmd.worker-result.v1","ok":false,"command":"github watch","posted":false,"evidence":{},"skipped":true,...,"outcome":"failed","summary":"github_auth_unavailable"}
```

Captured without a GitHub token. With `GITHUB_TOKEN` set, the same command polls GitHub (Not run).

## `kxmd peer`

Peer agent messaging through the hub. Each invocation connects to the hub as a short-lived agent named `KXMD_AGENT_NAME` (default `cli-<pid>`). The project id is `--project`, then `KXMD_PROJECT`, then the active mode's `project` in `.kxmd/config.yaml`, then the `id` in `.kxmd/project.yaml`, then the `package.json` name, then the directory name. The token is `KXMD_AUTH_TOKEN`, else the active mode's key reference, else this project's saved project token from `hub-env.json`. It never uses the persisted admin token: with none of those, the command exits 2 with `project_token_missing` (`nextAction: "configure_hub_project"`) and names the project id and where it came from, before contacting the hub. The `kxmd workflow` agent verbs (`checkpoint`, `record`, `wait`, `get`, `list`) connect the same way. That agent appears in `peer list` and the dashboard. Every subcommand accepts `--payload <json>` with the tool's fields as one object; explicit flags override it. Tool policy from `KXMD_ATTEMPT_TOKEN`, `KXMD_SESSION_TOKEN`, or the on-disk session token is enforced first (`tool_policy_denied`, `session_token_invalid`, `attempt_token_invalid`).

All subcommands need a hub, honor `--dry-run` (printing the parsed `args` without connecting), print the hub's result object on success, and print `{"ok":false,"error":"command_failed","detail":"..."}` with exit 1 on failure. Malformed `--payload` exits 2 with `invalid_payload`.

### `kxmd peer list`

```text
kxmd peer list [--include-offline]
```

List peer agents in this project's hub pool with host and presence.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--include-offline` | none | off | Also list registered peers whose hub lease has expired |
| `--payload` | `<json>` | none | JSON payload |

- Reads the roster (the call itself registers the CLI agent). Output keys: `agents` (`id`, `name`, `purpose`, `project`, `connectedAt`, `lastSeenAt`, `online`, `host`, `leaseExpiresAt`, `presence`).

```bash
kxmd peer list --json
```

```text
{"schema":"kxmd.cli-result.v1","agents":[{"id":"agt_0c91aef519734fc1bd36518d2fc1cf4e","name":"cli-85922","purpose":"CLI agent client","project":"proj","connectedAt":"2026-09-23T13:53:24.142Z","lastSeenAt":"2026-09-23T13:53:24.156Z","online":true,"host":"host.local","leaseExpiresAt":"2026-09-23T13:53:54.156Z","presence":"online"}]}
```

### `kxmd peer send`

```text
kxmd peer send [target] [content] [--delivery <mode>] [--correlation-id <id>] [--idempotency-key <key>] [--workflow-context <json>] [--ttl-ms <ms>] [--allow-offline]
```

Send a focused request to a peer agent. Returns a message ID for `peer get` and `peer await`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--target` | `<name>` | none | Peer name or agent ID |
| `--content` | `<text>` | none | Focused request content |
| `--delivery` | `<mode>` | `followUp` | steer, followUp, or nextTurn |
| `--correlation-id` | `<id>` | none | Task grouping ID |
| `--idempotency-key` | `<key>` | none | Deduplication key |
| `--workflow-context` | `<json>` | none | Workflow context JSON |
| `--ttl-ms` | `<ms>` | hub default (24 hours) | Message TTL in milliseconds |
| `--allow-offline` | none | off | Queue the request if the target is registered but offline |
| `--payload` | `<json>` | none | JSON payload |

- `--workflow-context` is `{"runId","stageId","requirementKey","attempt"}` and is the only way a reply can count as peer evidence. `--ttl-ms` accepts 1000 through 604800000.
- Mutates (queues a message). Output keys: `messageId`, `status`, `target`.

```bash
kxmd peer send reviewer "Review the diff in PR 42 and list blocking issues" --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"peer send","dryRun":true,"args":{"target":"reviewer","content":"Review the diff in PR 42 and list blocking issues"}}
```

```bash
kxmd peer send reviewer "Independent review of the auth change" --workflow-context '{"runId":"wf_123","stageId":"review","requirementKey":"independent peer reviews","attempt":1}' --idempotency-key wf_123:review:1
```

Not run: sends a message through a hub.

### `kxmd peer get`

```text
kxmd peer get [messageId]
```

Check a peer request status and reply.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--message-id` | `<id>` | none | Message ID |
| `--payload` | `<json>` | none | JSON payload |

- Reads only. Output is the stored message.

```bash
kxmd peer get msg_missing --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"error":"command_failed","detail":"message not found"}
```

### `kxmd peer await`

```text
kxmd peer await [messageId] [--timeout-ms <ms>]
```

Wait for a peer request reply (capped at 60 seconds). Longer waits belong in a workflow wait step.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--message-id` | `<id>` | none | Message ID |
| `--timeout-ms` | `<ms>` | `60000` | Timeout in milliseconds (max 60000) |
| `--payload` | `<json>` | none | JSON payload |

- Reads only. Output is the reply or a terminal error.

```bash
kxmd peer await msg_abc --timeout-ms 30000 --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"peer await","dryRun":true,"args":{"timeoutMs":30000,"messageId":"msg_abc"}}
```

### `kxmd peer cancel`

```text
kxmd peer cancel [messageId]
```

Cancel a sent peer request. Only the agent that sent the request can cancel it, so run with the sender's `KXMD_AGENT_NAME`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--message-id` | `<id>` | none | Message ID |
| `--payload` | `<json>` | none | JSON payload |

- Mutates the message.

```bash
kxmd peer cancel msg_abc --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"peer cancel","dryRun":true,"args":{"messageId":"msg_abc"}}
```

### `kxmd peer fanout`

```text
kxmd peer fanout --targets <name>... --content <text> [--correlation-id <id>] [--idempotency-key-prefix <prefix>] [--workflow-context <json>] [--ttl-ms <ms>] [--timeout-ms <ms>]
```

Send the same request to one through three peers and return their replies for comparison. A local timeout returns pending entries with durable message IDs; repeat the exact command (same correlation ID and prefix) to retry without duplicates.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--targets` | `<items...>` | none | Target peer names (1-3) |
| `--content` | `<text>` | none | Request content |
| `--correlation-id` | `<id>` | none | Task grouping ID |
| `--idempotency-key-prefix` | `<prefix>` | none | Idempotency prefix |
| `--workflow-context` | `<json>` | none | Workflow context JSON |
| `--ttl-ms` | `<ms>` | hub default (24 hours) | Message TTL in milliseconds |
| `--timeout-ms` | `<ms>` | `1800000` (30 minutes) | Timeout in milliseconds |
| `--payload` | `<json>` | none | JSON payload |

- `--targets` takes space-separated names (a comma-joined value is sent as one name). `--timeout-ms` accepts 100 through 1800000.
- Mutates (queues messages). Output keys: `responses`.

```bash
kxmd peer fanout --targets reviewer critic --content "Independent review of PR 42" --correlation-id wf_123 --idempotency-key-prefix pr42 --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"peer fanout","dryRun":true,"args":{"targets":["reviewer","critic"],"content":"Independent review of PR 42","correlationId":"wf_123","idempotencyKeyPrefix":"pr42"}}
```

### `kxmd peer inbox`

```text
kxmd peer inbox
```

List the inbound peer requests addressed to this agent that still need a reply, oldest first, read from the hub (`GET /v1/agents/<agentId>/inbox`). Only a stable `KXMD_AGENT_NAME` has an inbox: a registered name that is offline keeps its agent ID, so a later call as the same name lists what peers queued for it with `peer send --allow-offline`. The default `cli-<pid>` is a new agent on every call, and its list is always empty. Answer each request with `peer reply` under the same name.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--payload` | `<json>` | none | JSON payload |

- Reads only. Listing acknowledges nothing, so a request stays `queued` for push delivery. Output key: `messages`, each a full message record (`id`, `fromName`, `content`, `status` `queued` or `delivered`, `expiresAt`).
- The call registers the name while it runs, so it exits 1 (`command_failed`, `agent name already active in project`) when another session holds that name online.

```bash
KXMD_AGENT_NAME=codex kxmd peer inbox --json
```

```text
{"schema":"kxmd.cli-result.v1","messages":[{"id":"msg_1f0c…","project":"kxmd","from":"agt_9d2e…","fromName":"reviewer","to":"agt_4b7a…","toName":"codex","content":"Review the retry loop in src/sync.ts","delivery":"followUp","hops":0,"maxHops":5,"seq":1,"createdAt":"2026-09-23T21:40:00.000Z","expiresAt":"2026-09-24T21:40:00.000Z","status":"queued"}]}
```

### `kxmd peer reply`

```text
kxmd peer reply [messageId] [content]
```

Reply to an inbound request. Only the request's recipient may reply (`message_forbidden` otherwise), so run with the recipient's `KXMD_AGENT_NAME`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--message-id` | `<id>` | none | Message ID |
| `--content` | `<text>` | none | Reply content |
| `--payload` | `<json>` | none | JSON payload |

- Mutates the message. Output keys: `messageId`, `status`, `recipient`.

```bash
kxmd peer reply msg_abc "LGTM with one nit" --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"peer reply","dryRun":true,"args":{"messageId":"msg_abc","content":"LGTM with one nit"}}
```

## `kxmd task`

Project tasks stored as `kxmd.task.v1` YAML in `.kxmd/tasks/` in the current directory. `kxmd task` with no subcommand runs `task list`. None needs a hub. Errors are plain text on stderr, even with `--json`.

### `kxmd task create`

```text
kxmd task create <title> [--goal <goalId>] [--objective <text>] [--workflow <id>] [--tracker github|jira] [--issue <key>]
```

Create a task with status `todo`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--goal` | `<goalId>` | none | Parent goal ID |
| `--objective` | `<text>` | the title | Task objective |
| `--workflow` | `<id>` | none | Assigned workflow ID |
| `--tracker` | `<tracker>` | none | Issue tracker (github or jira) |
| `--issue` | `<key>` | none | Issue number or Jira key |

- A tracker link is recorded only when both `--tracker` and `--issue` are given.
- Writes `.kxmd/tasks/<id>.yaml`. `--dry-run` shows the task it would create and plans the write; the ID is assigned when the task is created, so a dry run's ID is not the one a real run gets. JSON keys: `task`.

```bash
kxmd task create "Fix flaky test" --objective "Stabilize CI" --workflow default --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"task create","task":{"schema":"kxmd.task.v1","id":"task_0e77833bc462","title":"Fix flaky test","objective":"Stabilize CI","acceptanceCriteria":[],"status":"todo","assignedWorkflow":"default",...},"dryRun":true,"planned":[{"action":"write","target":"/work/proj/.kxmd/tasks/task_0e77833bc462.yaml"}]}
```

### `kxmd task list`

```text
kxmd task list [--goal <goalId>] [--status <status>]
```

List project tasks.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--goal` | `<goalId>` | none | Filter by goal ID |
| `--status` | `<status>` | none | Filter by status: todo, in_progress, blocked, in_review, done |

- Reads only. JSON keys: `count`, `tasks`.

```bash
kxmd task list
```

```text
[todo] task_4f79c0833e41: Fix flaky test -> default
```

### `kxmd task get`

```text
kxmd task get <taskId>
```

Get task details and linked workflow status.

- Reads only. JSON keys: `task`. A missing task prints `Task <id> not found` and exits 1.

```bash
kxmd task get task_4f79c0833e41
```

```text
Task: task_4f79c0833e41
Title: Fix flaky test
Status: todo
Objective: Stabilize CI
Workflow: default
```

### `kxmd task run`

```text
kxmd task run <taskId>
```

Prepare a local run from a task's objective and assigned workflow, or the project's `defaultWorkflow` when none is assigned. Read-only live preflight reports unsupported steps, limits, gates, harnesses, or model routes before creating a run. Unsupported work exits 1 with `run_execution_unavailable`, `defaultHarness`, and `execution.prerequisites`; neither the task nor Runtime is mutated. In particular, Claude-only writer work receives the read-only harness limitation instead of a dead-end created run.

- On compatible configuration, output is that of [`kxmd run`](#kxmd-run): creation only, `execution.status: not_started`, and explicit live drive/status/receipt commands. Authentication is checked on dispatch, not certified by creation. Task status is not changed to `in_progress` merely because a run exists.
- `--dry-run` applies the same live preflight and plans only the run request, with no task write or process start. JSON includes `taskId`, the unchanged task `status`, `projectRoot`, `workflowId`, `configRevision`, `defaultHarness`, `prerequisites`, `execution`, `dryRun`, and `planned`.

For a task assigned a configured, supported read-only workflow, a dry-run excerpt is:

```bash
kxmd task run task_4f79c0833e41 --dry-run
```

```text
dry run: create workflow architecture-spike for task task_4f79c0833e41; task status stays todo until work actually starts
  would request POST kxmd-runtime /v1/runs (starts the Runtime supervisor if it is not running)
```

### `kxmd task sync`

```text
kxmd task sync <taskId>
```

Sync task status and evidence with its linked issue board. Today this is local only: it marks the task's tracker link `synced` and updates timestamps without contacting GitHub or Jira.

- Writes the task file. `--dry-run` returns the synced task and plans the write without making it. JSON keys: `task`.
- Exit 1 when the task does not exist or has no tracker link.

```bash
kxmd task sync task_4f79c0833e41 --json
```

```text
task sync failed: Task task_4f79c0833e41 does not have an associated issue board tracker
```

## `kxmd goal`

Project goals stored as `kxmd.goal.v1` YAML in `.kxmd/goals/` in the current directory. `kxmd goal` with no subcommand runs `goal list`. No hub needed.

### `kxmd goal create`

```text
kxmd goal create <title> [--area <area>] [--metric <metric...>] [--target-date <date>]
```

Create a project goal with status `active`.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--area` | `<area>` | none | Workflow area (e.g. software-engineering, security-reliability) |
| `--metric` | `<metric...>` | none | Success metrics for this goal |
| `--target-date` | `<date>` | none | Target achievement date (ISO-8601 or YYYY-MM-DD) |

- Writes `.kxmd/goals/<id>.yaml`. `--dry-run` shows the goal it would create and plans the write; the ID is assigned when the goal is created. JSON keys: `goal`.

```bash
kxmd goal create "Ship v1" --area software-engineering --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"goal create","goal":{"schema":"kxmd.goal.v1","id":"goal_47c05405528d","title":"Ship v1","area":"software-engineering","status":"active","successMetrics":[],"createdAt":"2026-09-23T17:51:23.667Z","updatedAt":"2026-09-23T17:51:23.667Z"},"dryRun":true,"planned":[{"action":"write","target":"/work/proj/.kxmd/goals/goal_47c05405528d.yaml"}]}
```

With metrics and a target date (Not run):

```bash
kxmd goal create "Ship v1" --area software-engineering --metric "p95 < 300ms" "zero sev1" --target-date 2026-12-01
```

### `kxmd goal list`

```text
kxmd goal list
```

List project goals.

No command-specific options.

- Reads only. JSON keys: `count`, `goals`.

```bash
kxmd goal list
```

```text
[active] goal_cebbbf714ed4: Ship v1 (software-engineering)
```

## `kxmd suggest`

```text
kxmd suggest <prompt...>
```

Recommends a flat workflow ID backed by a shipped template, with category metadata and explicit execution prerequisites. The install command creates a definition only; it does not create or drive a run.

- Explicit `Claude only`, `Claude-only`, or `only Claude Code` constraints exclude other harnesses. A missing, unauthenticated, or unsupported required harness produces `harness_unavailable`; KXMD never silently substitutes Grok or Codex.
- A write workflow requires an audited writer profile for the selected harness. Only Pi and Grok currently have one; Claude-only bug fixes produce `live_write_unsupported` with direct-Claude implementation guidance, never a Grok substitution. No misleading create/drive command is emitted for an unsupported profile.
- For supported work, every suggested agent binding uses the selected detected, authenticated, dispatch-ready harness. Configure its compatible admitted model, install the exact template, validate project configuration, then use the separate create/live-drive/status/receipt commands. Writers also require single-assignment/single-run admission, any configured developer policy writer approval, and the repository's actual verification gate. An already-present recommended workflow ID produces `workflow_already_exists`; KXMD will not assume its agents or permissions match the template.
- Arguments: `<prompt...>`; no command-specific options. No hub needed. `--dry-run` skips native authentication probes to avoid their side effects and does not claim verified availability.
- JSON keys: `prompt`, `workflowId`, `template`, `area`, `confidence`, `reasons`, `suggestedSkills`, `roles` (an array of `{agent, harness, role}`), `suggestedCommand` (installation only), and `execution`. Supported execution includes `prerequisites`, `shell`, `createCommand`, `driveCommand`, `statusCommand`, and `receiptCommand`; refusal includes `error`, `reason`, and `nextSteps`, sets `ok: false`, and exits 1.

```bash
kxmd suggest "Fix a bug in an isolated worktree using Claude only" --json
```

```text
{"ok":false,"workflowId":"bug-fix","template":"implement-and-verify","roles":[],"suggestedCommand":"kxmd workflow add bug-fix --template implement-and-verify","error":"live_write_unsupported",...}
```

## `kxmd explain`

```text
kxmd explain [--mode <name>] [--domains <list>] [--model <id>]
```

Pre-flight context footprint and token cost inspection for workflow modes. The estimate uses a fixed base prompt size, the length of each configured context file (1500 characters when a file is missing), domain prompt snippets, and 650 characters per active tool, at about 3.8 characters per token. Modes come from `.kxmd/modes.yaml` or the built-in defaults; costs come from the project price catalog and stay unknown when it is missing or unverified.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--mode` | `<name>` | `coder` | Major mode (coder, planner, auditor, browser) |
| `--domains` | `<list>` | none | Comma-separated domain modules (git, k8s, database, browser) |
| `--model` | `<id>` | mode default | Target model identifier (e.g. grok/grok-4.6, claude/fable) |

- Reads only. No hub needed.
- JSON keys: `majorMode`, `enabledDomains`, `model`, `breakdown` (`name`, `chars`, `estimatedTokens`), `totalChars`, `totalTokens`, `contextWindowRatio`, `projectedCost`, `catalogStatus`, `catalogReason`.

```bash
kxmd explain
```

```text
════════════════════════════════════════════════════════════
KXMD PRE-FLIGHT CONTEXT EXPLAIN
════════════════════════════════════════════════════════════
Major Mode:       coder
Enabled Domains:  (none)
Target Model:     grok/grok-4.7
Catalog status:   price catalog missing

CONTEXT BREAKDOWN:
  • Base System Prompt (coder)                   843 tokens
  • Context File: AGENTS.md                      395 tokens
  • Tool Schemas (4 active tools)                685 tokens
────────────────────────────────────────────────────────────
  TOTAL PROMPT FOOTPRINT:                    1,923 tokens (1% of 200k window)
...
```

```bash
kxmd explain --mode planner --domains git,k8s --model grok/grok-4.6 --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"explain","majorMode":"planner","enabledDomains":["git","k8s"],"model":"grok/grok-4.6","breakdown":[...],"totalChars":10022,"totalTokens":2640,"contextWindowRatio":1.3,"projectedCost":{"inputCostUsd":null,"cacheReadCostUsd":null,"outputCostEstimateUsd":null},"catalogStatus":"missing","catalogReason":"price catalog missing"}
```

## `kxmd context`

KXMD context operating-system queries. Every subcommand POSTs to the hub's `/v1/context/*` API as the control plane, authenticating only with `KXMD_AUTH_TOKEN` (the persisted `hub-env.json` credential is not used; without the variable a hub that has an admin token answers 401 `invalid_auth`, while a loopback hub with no admin token accepts the call). The first argument is the project scope. Results carry the hub's HTTP `status` and response fields. Exit 0 on a 2xx response, 1 otherwise. An unreachable hub crashes the command with a stack trace (exit 1, no JSON). Agents reach the same data through the `kxmd_context`, `kxmd_recall`, `kxmd_state`, `kxmd_episode`, and `kxmd_promote` tools; there is no `kxmd_explain` tool.

### `kxmd context get`

```text
kxmd context get <project> --role <role> --task <task> [--run <runId>] [--stage <stageId>] [--budget <tokens>] [--kinds <kinds>]
```

Assemble a role-aware context packet within a token budget.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--role` | `<role>` | required | Requesting role (repro, planner, critic, implementer, verifier, or custom) |
| `--task` | `<task>` | required | What the role is trying to do |
| `--run` | `<runId>` | none | Workflow run scope |
| `--stage` | `<stageId>` | none | Workflow stage scope |
| `--budget` | `<tokens>` | hub default | Token budget for the packet |
| `--kinds` | `<kinds>` | all | Comma-separated item kinds to include |

- `--budget` must be an integer from 512 to 200000 (exit 2).
- `--run` and `--stage` do not filter the packet: selection draws on the whole project either way. The hub only echoes them in `audit.request` and its log.
- Reads only. Output keys: `status`, `packet` (`workingState`, `currentState`, `knowledge`, `evidence`, `episodes`, `skills`, `contradictions`, `unresolvedGaps`, `provenanceSummary`, `estimatedTokens`), `audit`.
- Selection is deterministic. Eligible items are ordered by open contradiction, project before `_shared`, task-matched before unmatched, role kind priority, lexical BM25 relevance to `--task`, confidence, authority, recency (newest first), then id. The budget is filled first-fit: an item that does not fit is skipped and smaller ones still fill it.
- `audit.relevance` holds numbers only: `taskTokens` (distinct task words after stopword removal), `matchedCandidates` (eligible items sharing a task word) and `selected` (each selected item's rounded score, in `selectedIds` order).

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context get proj --role planner --task "Plan the auth refactor" --budget 4000 --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"context get","status":200,"packet":{"workingState":{},"currentState":[],"knowledge":[],"evidence":[],"episodes":[],"skills":[],"contradictions":[],"unresolvedGaps":["no context records exist for this project yet"],"provenanceSummary":{},"estimatedTokens":0},"audit":{"request":{"project":"proj","role":"planner","task":"Plan the auth refactor"},"selectedIds":[],"provenanceSummary":{},"estimatedTokens":0,"budgetTokens":4000,"candidateCount":0,"excludedSuperseded":0,"unresolvedGaps":["no context records exist for this project yet"],"relevance":{"taskTokens":3,"matchedCandidates":0,"selected":[]}}}
```

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context get proj --role planner --task "Plan the auth refactor"
```

```text
context get assembled
```

Without `KXMD_AUTH_TOKEN`:

```bash
kxmd context get proj --role planner --task "Plan the auth refactor" --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"context get","status":401,"error":"invalid administrative authentication token","code":"invalid_auth",...,"nextAction":"check_project_token"}
```

### `kxmd context recall`

```text
kxmd context recall <project> [--query <text>] [--kinds <kinds>] [--limit <n>]
```

Search durable context records (metadata only).

| Option | Argument | Default | Description |
|---|---|---|---|
| `--query` | `<text>` | none | Query against summaries and state keys |
| `--kinds` | `<kinds>` | all | Comma-separated item kinds to include |
| `--limit` | `<n>` | hub default | Maximum results (1-100) |

- Ranking: items whose summary or state key contains the whole query (ignoring case) come first, then items that share a word with it, by BM25 relevance, then id. Items with neither are left out; an empty query returns every item in id order.
- Reads only. Output keys: `status`, `items` (metadata plus a numeric `relevance`; never summaries), `unresolvedGaps`.

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context recall proj --query auth --limit 5 --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"context recall","status":200,"items":[],"unresolvedGaps":["no matching context records"]}
```

### `kxmd context state`

```text
kxmd context state <project> <key> [--as-of <iso>]
```

Current or historical value for one state key.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--as-of` | `<iso>` | now | Historical timestamp query |

- Reads only. Output keys: `status`, `state` (`null` when unset), `key`.

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context state proj release.freeze --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"context state","status":200,"state":null,"key":"release.freeze"}
```

### `kxmd context episode`

```text
kxmd context episode <project> [--run <runId>]
```

Episodic learning records from workflow journals.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--run` | `<runId>` | all runs | Limit to one workflow run |

- Reads only. Output keys: `status`, `episodes`.

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context episode proj --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"context episode","status":200,"episodes":[]}
```

### `kxmd context promote`

```text
kxmd context promote <project> <proposalId> --evidence <refs>
```

Promote an approved state proposal (control plane).

| Option | Argument | Default | Description |
|---|---|---|---|
| `--evidence` | `<refs>` | required | Comma-separated durable evidence references |

- `--evidence` must contain at least one reference (exit 2).
- Mutates hub state. `--dry-run` sends nothing and plans the request (`POST <hub>/v1/context/state/promote`).
- Errors from the hub include `state_proposal_not_found` (404).

```bash
kxmd context promote proj prop_1 --evidence wf_1:journal:1 --dry-run
```

```text
dry run: promote proposal prop_1 in proj
  would request POST http://127.0.0.1:7331/v1/context/state/promote
```

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context promote proj prop_missing --evidence wf_1:journal:1 --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"context promote","status":404,"error":"state proposal prop_missing not found","code":"state_proposal_not_found",...}
```

### `kxmd context explain`

```text
kxmd context explain <project> <itemId>
```

Explain which evidence and lineage back a context item.

- Arguments: `<project>` Project scope; `<itemId>` Context item ID. No command-specific options. Reads only.
- Output keys: `status`, `found`, `lineage`, `evidenceRefs`, `sources`.

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context explain proj ctx_missing --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"context explain","status":200,"found":false,"lineage":[],"evidenceRefs":[],"sources":[]}
```

### `kxmd context wiki-compile`

```text
kxmd context wiki-compile <project> [--out <dir>]
```

Compile the Karpathy-style knowledge wiki for review. Without `--out` the pages are listed but not written.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--out` | `<dir>` | dry-run output only | Workspace root to write .kxmd/knowledge/wiki into (default: dry-run output only) |

- With `--out`, writes the pages under `<dir>/.kxmd/knowledge/wiki/`. With `--out` and `--dry-run`, the hub still compiles (a read) and the pages are listed as `planned` writes; nothing is written.
- Output keys: `project`, `pages`, `openContradictions`, and `written` and `outDir` or `dryRun: true` (plus `outDir` and `planned` for `--out --dry-run`).

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context wiki-compile proj --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"context wiki-compile","project":"proj","pages":[".kxmd/knowledge/wiki/architecture/proj-state.md",".kxmd/knowledge/wiki/contradictions/proj.md",".kxmd/knowledge/wiki/index.md"],"openContradictions":0,"dryRun":true}
```

### `kxmd context wiki-lint`

```text
kxmd context wiki-lint <project>
```

Lint a compiled wiki for broken refs, orphans, and stale state. Compiles on the hub and reports the lint findings without writing files.

- Reads only. Output keys: `project`, `issues` (`severity`, `rule`, `path`, `message`), `audit`.
- Exit 1 when any issue has severity `error`.

```bash
KXMD_AUTH_TOKEN="$ADMIN_TOKEN" kxmd context wiki-lint proj
```

Captured as JSON:

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"context wiki-lint","project":"proj","issues":[],"audit":{"project":"proj","pages":[...],"stateItems":0,"contextItems":0,"contradictions":0,"compiledAt":"2026-09-23T13:53:26.436Z"}}
```

## `kxmd memory`

Harness-agnostic Git memory. Active facts are Markdown files with `kxmd.memory.v1` front matter in `.kxmd/memory/`; candidates live in `.kxmd/memory/candidates/` and become facts when a reviewed PR moves them. All paths are relative to the current directory. No hub needed.

### `kxmd memory brief`

```text
kxmd memory brief
```

Show active project memory facts for harness context.

No command-specific options.

- Reads only. JSON keys: `brief` (`schema`, `generatedAt`, `count`, `facts`).

```bash
kxmd memory brief
```

```text
No active project memory facts.
```

```bash
kxmd memory brief --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"memory brief","brief":{"schema":"kxmd.memory-brief.v1","generatedAt":"2026-09-23T13:52:20.033Z","count":0,"facts":[]}}
```

### `kxmd memory note`

```text
kxmd memory note <fact> [--scope <scope>] [--kind <kind>] [--body <text>]
```

Record an evidence-based memory candidate (promoted via PR).

| Option | Argument | Default | Description |
|---|---|---|---|
| `--scope` | `<scope>` | `project` | Scope: agent, project, run, or operator (default: project) |
| `--kind` | `<kind>` | `learning` | Kind: decision, architecture, convention, policy, learning (default: learning) |
| `--body` | `<text>` | none | Detailed markdown context for the fact |

- Arguments: `<fact>`, Summary of the observed fact or learning.
- Writes `.kxmd/memory/candidates/<id>.md`. `--dry-run` shows the candidate and plans the write; the ID is assigned when the candidate is recorded.
- JSON keys: `candidate`, `path`.

```bash
kxmd memory note "Use pnpm, not npm" --kind convention --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"memory note","candidate":{"schema":"kxmd.memory.v1","id":"cand_project_bf337cc76dda","scope":"project","kind":"convention","summary":"Use pnpm, not npm",...,"lifecycle":"active","evidenceRefs":[]},"path":".kxmd/memory/candidates/cand_project_bf337cc76dda.md","dryRun":true,"planned":[{"action":"write","target":"/work/proj/.kxmd/memory/candidates/cand_project_bf337cc76dda.md"}]}
```

### `kxmd memory sync`

```text
kxmd memory sync
```

Regenerate the memory block in whichever of `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` exist in the current directory; never creates them.

No command-specific options.

- Writes only the project's memory block, the active authored facts from `.kxmd/memory/`, between `<!-- kxmd:memory:start -->` and `<!-- kxmd:memory:end -->`. A file without markers gets the block appended at its end. Nothing outside the markers changes, and KXMD adds no instructions of its own.
- Updates only the files that already exist. When none of the three exists, it writes nothing and exits 1 with `memory sync failed: none of AGENTS.md, CLAUDE.md, GEMINI.md exists in <dir>; …`.
- Refuses malformed markers. Each file must hold exactly one start marker followed by one end marker, or neither. An orphan marker, an end before its start, or a second block exits 1 with `memory sync failed: <file> has <problem>; wrote no file. …`, and no file is written. Keep one pair, or delete both so sync appends a fresh block.
- `--dry-run` runs the same checks, lists the files it would change, and writes nothing.
- Refusals are plain text on stderr, also under `--json`. JSON keys: `updated`, `unchanged`, `missing` (files that do not exist and were not created).

In a project that has only `AGENTS.md`, with no memory block yet:

```bash
kxmd memory sync --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"memory sync","updated":["AGENTS.md"],"unchanged":[],"missing":["CLAUDE.md","GEMINI.md"],"dryRun":true,"planned":[{"action":"write","target":"/work/proj/AGENTS.md"}]}
```

With a stray start marker in `CLAUDE.md`:

```bash
kxmd memory sync
```

```text
memory sync failed: CLAUDE.md has <!-- kxmd:memory:start --> with no <!-- kxmd:memory:end -->; wrote no file. Keep exactly one <!-- kxmd:memory:start --> followed by one <!-- kxmd:memory:end --> in each file, or delete both so sync appends a fresh block
```

## `kxmd skills`

Governed skill candidate lifecycle under `.kxmd/skills/` in `KXMD_WORKDIR` or the current directory: `candidates/`, `promoted/`, `quarantineds/`, `rejected/`, `history/<id>.jsonl`, and `patches/<id>.patch`. No hub needed. Errors are plain text on stderr.

### `kxmd skills create`

```text
kxmd skills create --file <path> --name <name> --created-by <id> --harness <name> --models <models> [--description <text>] [--run <ids>] [--journal <ids>] [--receipt <refs>] [--supersedes <id>]
```

Submit a skill candidate from verified episodes.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--file` | `<path>` | required | SKILL.md content file |
| `--name` | `<name>` | required | Skill name |
| `--description` | `<text>` | empty | Short description |
| `--created-by` | `<id>` | required | Author identity |
| `--run` | `<ids>` | none | Comma-separated source run IDs |
| `--journal` | `<ids>` | none | Comma-separated source journal entry IDs |
| `--receipt` | `<refs>` | none | Comma-separated evidence receipts |
| `--harness` | `<name>` | required | Harness compatibility (pi, claude-code, ...) |
| `--models` | `<models>` | required | Comma-separated compatible models |
| `--supersedes` | `<id>` | none | Prior skill this candidate supersedes |

- Writes a candidate. Honors `--dry-run`. JSON keys: `metadata` (or `name` for a dry run).

```bash
kxmd skills create --file SKILL.md --name retry-backoff --created-by alice --harness pi --models openrouter/qwen/qwen3.7-plus --run wf_123 --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"skills create","dryRun":true,"name":"retry-backoff"}
```

### `kxmd skills evaluate`

```text
kxmd skills evaluate <skillId> --kind <kind> --evaluator <version> [--fail] [--score <n>] [--details <text>]
```

Record a protected evaluation for a candidate. A failed evaluation can quarantine the candidate.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--kind` | `<kind>` | required | static-review, sandbox, functional, safety, or optimization |
| `--evaluator` | `<version>` | required | Evaluator version |
| `--fail` | none | off | Record a failed evaluation |
| `--score` | `<n>` | none | Numeric score |
| `--details` | `<text>` | none | Bounded evaluation details |

- Arguments: `<skillId>`, Skill candidate ID. Mutates. `--dry-run` returns the evaluation and whether it would quarantine the candidate, and plans the history write (and the move to `quarantineds/`) without making them.
- JSON keys: `skillId`, `quarantined`, `evaluation`.

```bash
kxmd skills evaluate skill_x --kind static-review --evaluator v1 --json
```

```text
skills evaluate failed: skill skill_x not found in candidate
```

### `kxmd skills promote`

```text
kxmd skills promote <skillId> --decided-by <id> --evidence <refs> [--reason <text>]
```

Promote a candidate that passed all protected evaluations (`static-review`, `sandbox`, `functional`, `safety`). The promoter must differ from the author. Writes the promoted skill and a patch that adds `.kxmd/skills/promoted/<id>/SKILL.md` for review.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--decided-by` | `<id>` | required | Promoter identity (must differ from the author) |
| `--evidence` | `<refs>` | required | Comma-separated durable evidence references |
| `--reason` | `<text>` | `passed protected evaluation` | Decision reason |

- Mutates. `--dry-run` checks the evaluations and the promoter as a real promotion does, returns the metadata with the patch it would write, and plans the promoted files, the patch, and the history entry without writing them. JSON keys: `skillId`, `metadata`, `patchPath`.

```bash
kxmd skills promote seed-skill.af5155e66be7 --decided-by promoter --evidence receipt:seed --dry-run
```

```text
dry run: promote skill seed-skill.af5155e66be7
  would write /work/proj/.kxmd/skills/promoted/seed-skill.af5155e66be7/SKILL.md
  would write /work/proj/.kxmd/skills/promoted/seed-skill.af5155e66be7/metadata.json
  would write /work/proj/.kxmd/skills/patches/seed-skill.af5155e66be7.patch
  would write /work/proj/.kxmd/skills/history/seed-skill.af5155e66be7.jsonl
```

```bash
kxmd skills promote skill_x --decided-by bob --evidence wf_123:journal:4
```

Not run: needs a candidate that passed every required evaluation.

### `kxmd skills reject`

```text
kxmd skills reject <skillId> --decided-by <id> [--reason <text>]
```

Reject a candidate; history is retained for learning.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--decided-by` | `<id>` | required | Decider identity |
| `--reason` | `<text>` | `rejected` | Decision reason |

- Mutates. `--dry-run` plans the move to `rejected/` and the history entry without making them. JSON keys: `skillId`, `metadata`.

```bash
kxmd skills reject skill_x --decided-by bob --reason "duplicates an existing skill"
```

Not run: needs an existing candidate.

### `kxmd skills list`

```text
kxmd skills list [--state <state>]
```

List skills by state.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--state` | `<state>` | `promoted` | candidate, promoted, quarantined, or rejected |

- Reads only. JSON keys: `state`, `skills` (`id`, `name`, `version`, `createdBy`, `createdAt`, `models`). An invalid state exits 1.

```bash
kxmd skills list --state candidate
```

```text
0 candidate skill(s)
```

### `kxmd skills verify`

```text
kxmd skills verify <skillId> [--state <state>]
```

Verify a stored skill against its pinned content hash.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--state` | `<state>` | `promoted` | candidate, promoted, quarantined, or rejected |

- Reads only. JSON keys: `skillId`, `state`, `contentSha256`. A missing skill or a hash mismatch exits 1.

```bash
kxmd skills verify skill_x --json
```

```text
skills verify failed: skill skill_x not found in promoted
```

### `kxmd skills audit`

```text
kxmd skills audit [path]
```

Audit a skill directory, or each immediate child directory that contains `SKILL.md`. With no path, the command audits `plugins/kxmd/skills` when that directory exists, and the current directory otherwise. It does not execute files or follow symlinks.

| Option | Argument | Default | Description |
|---|---|---|---|
| `path` | `[path]` | the suite directory, or the current directory | Skill directory, or a parent of skill directories |

- Reads only. `--dry-run` prints the same report. JSON keys: `root`, `skillCount`, `highCount`, `skills` (`path`, `name`, `provenance`, `findings`).
- `provenance.status` is `pinned` (maintainer, `https` repository, 40-character lowercase `pinnedSha`), `first-party` (a suite skill declared in this package, `pin` `git-commit`), or `missing`.
- Each finding has `severity` (`high` or `medium`), `rule`, `path`, optional `line`, `message`, `annotated`, and `reason` when an allow marker covers it. `highCount` counts high findings that are not annotated.
- Exit 0 when `highCount` is 0, exit 1 when it is not, and exit 2 for a missing path, a non-directory, a symlink path, or a directory with no `SKILL.md` (`skill_audit_not_found`, `skill_audit_not_a_directory`, `skill_audit_symlink`, `skill_audit_no_skills`, `skill_audit_unreadable`).
- The review steps are in [Review a third-party skill or plugin](../contributing/third-party-skills.md).

```bash
kxmd skills audit path/to/skill --json
```

Expected output when the skill is pinned and every extra file is referenced:

```text
audited 1 skill(s), 0 high finding(s)
```

## `kxmd improve`

Proposes coded-repeat candidates from this project's Runtime routing records and telemetry. `kxmd improve` with no subcommand runs `improve report`.

### `kxmd improve report`

```text
kxmd improve report [--file <path>] [--out-dir <path>]
```

Generate the improvement report and candidates from routing records. Inside a KXMD project (the current directory's Git root holds `.kxmd/project.yaml`) it reads that project's Runtime event stores, then `telemetry.jsonl` in the workspace logs directory; `--file` reads only the named file. Routing records (`kxmd.routing-record.v1` and `v2`, bare or nested under `routing`, `envelope.routing`, or a `routing.attempt.recorded` event) are grouped by workflow, step, agent role, and ask. Groups that qualify become proposed candidates, each written as a `.diff` and a `.json` file. Nothing is applied.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--file` | `<path>` | the Runtime stores, then `.kxmd/logs/telemetry.jsonl` | Read only this routing-record JSONL instead of the project's Runtime stores and telemetry |
| `--out-dir` | `<path>` | `<project>/.kxmd/candidates` | Directory for candidates (default .kxmd/candidates) |

- Each Runtime store is `<state root>/runtime/projects/<key>/run-events.db`. When `runtime/registry.db` is absent, or this checkout's project key is not in it, the command reads only the store derived from this checkout's real path and does not create the registry. When the registry is present and this checkout is registered, it is opened read-only with no migration and no write lock, requires schema version 2, and one query returns the home row and every lane row for that project id. The home store is listed first, then lanes by registration time and key. Store paths are built from those stored keys and `runtime/projects`, not from the checkout path saved on the row, so a stale path cannot change the key. A missing store is an engine source with `exists=false` and zero records. A registry that is not a regular database file, is not schema version 2, or does not have exactly one home row and 24-character lowercase hex keys exits 1 with `improve_source_unreadable`. Each store is opened read-only for one query over its events table and is never created, written, or migrated. Outside a KXMD project only telemetry is read, and the text output says `Runtime store not read`. The example below is an unregistered checkout, so it lists one engine source.
- A telemetry record whose `attemptId` an earlier source already supplied is dropped (`duplicatesDropped`). The same drop applies between the home store and a lane store: the first source wins. Attempts from simulated drives are excluded (`excludedSimulated`). Each Runtime attempt's outcome is resolved from the event log and never written back: `accepted` when the run completed and the step was not re-entered, `reworked` when the step was entered again, `failed` when the run failed, undecided (`undecided`) when the run was cancelled or is still running.
- A group becomes a candidate only when the same objective was decided in at least 2 runs, at least 0.75 of its decided records were accepted, and its step writes no repository. A group that passes but misses shows `no (writes-repository)` or `no (ask-not-repeated)`. `Weighted` is the recency-weighted record count (`improvement.telemetryHalfLifeDays`); it orders rows and never decides candidacy.
- Reads `improvement.*` from the project and user configuration (see [`kxmd.config.v1`](config-reference.md#personalization-settings-kxmdconfigv1)) and reports each candidate's promotion readiness under `improvement.promotionPolicy`. Readiness never authorizes anything. Under `critic_quorum` every candidate reports not ready, because this command cites no critic receipts. A configuration that cannot be loaded exits 1 with `config_invalid`.
- A Runtime store or registry that exists but cannot be read, and a registry whose identity is corrupt, exits 1 with `improve_source_unreadable`; `detail` names the path.
- Writes candidate files under `--out-dir` (relative to the current directory) and the report at `.kxmd/assets/improvements/<timestamp>.json`. Honors `--dry-run` (writes neither). No hub needed.
- JSON keys: `path`, `events`, `recordsCount`, `groupsCount`, `candidatesCount`, `candidates`, `report` (`schema`, `createdAt`, `reviewDecision`, `recordsCount`, `groups`, `candidates`, `promotionPolicy`, `promotion`, and `routeSwitches` when the store recorded any), `sources`, `projectRoot` (`null` outside a project). `routeSwitches` lists opted-in mid-attempt walks (`from`, `to`, `reason`, optional `effort`, `attemptId`, `stepId`). It is omitted when there are none.
- Each `sources` entry has `kind` (`engine`, `telemetry`, or `file`), `path`, `exists`, `records`, and `duplicatesDropped`; each `engine` entry also has `skippedInvalid`, `excludedSimulated`, and `undecided`. A registered project has one `engine` entry for the home store and one for each lane store.
- Each `report.groups` row has `workflowHash`, `workflowId` (Runtime records), `stepId`, `agentRole`, `promptHash`, `recurrence`, `distinctRuns`, `askRecurrence`, `undecidedRecords`, `meanCost`, `meanLatency`, `verifyPassRate` (accepted share of decided records), `rework`, `weightedRecurrence`, `undatedRecords`, `costSamples`, `writesRepository`, `evidenceRefs`, `isCandidate`, and, when they apply, `excludedReason`, `candidateKind`, and `candidateId`.
- Each `report.promotion` entry has `candidateId`, `policy`, `readyForReview`, and `reason`.

With no routing records yet, from the project root:

```bash
kxmd improve --dry-run
```

```text
Sources:
  engine    /home/me/.local/state/kxmd/runtime/projects/605a33e70739a298f89939ca/run-events.db (exists=false, records=0, skippedInvalid=0, excludedSimulated=0, undecided=0, duplicatesDropped=0)
  telemetry /work/proj/.kxmd/logs/telemetry.jsonl (exists=false, records=0, duplicatesDropped=0)
Project root: /work/proj

Improvement Report (0 record(s), 0 group(s), 0 candidate(s); promotion policy manual_pr)

Workflow       Step         Role         Prompt       Records  Runs  Asks  Weighted  Cost ($)  Latency (ms)  Accepted  Rework  Candidate
------------------------------------------------------------------------------------------------------------------------------------------
```

```bash
kxmd improve report --dry-run --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"improve","dryRun":true,"path":"/work/proj/.kxmd/assets/improvements/2026-09-23T16-42-18-170Z.json","events":0,"recordsCount":0,"groupsCount":0,"candidatesCount":0,"candidates":[],"report":{"schema":"kxmd.improvement-report.v2","createdAt":"2026-09-23T16:42:18.170Z","reviewDecision":"proposed","recordsCount":0,"groups":[],"candidates":[],"promotionPolicy":"manual_pr","promotion":[]},"sources":[{"kind":"engine","path":"/home/me/.local/state/kxmd/runtime/projects/605a33e70739a298f89939ca/run-events.db","exists":false,"records":0,"skippedInvalid":0,"excludedSimulated":0,"undecided":0,"duplicatesDropped":0},{"kind":"telemetry","path":"/work/proj/.kxmd/logs/telemetry.jsonl","exists":false,"records":0,"duplicatesDropped":0}],"projectRoot":"/work/proj"}
```

When the Runtime store exists but is not a readable database:

```bash
kxmd improve report --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"improve","error":"improve_source_unreadable","detail":"/home/me/.local/state/kxmd/runtime/projects/605a33e70739a298f89939ca/run-events.db: file is not a database"}
```

## `kxmd routing`

Model and harness routing telemetry. No hub needed.

### `kxmd routing report`

```text
kxmd routing report [-f <path>] [-l] [--by-stage] [--prices <path>]
```

Compare verified completion, cost, and rework per behavioral configuration. The table ranks routes quality-first with columns Harness, Model, Effort, Role, Att, Pass%, Rwk%, p50(ms), p95(ms), CtxTok, Metered($), $/Acc, Unm, Unk, Quota, and optionally ListEquiv($).

Without `--file` it reads the same sources as [`kxmd improve report`](#kxmd-improve-report): the registered home store and every lane store for that project (read-only), or only this checkout's store when the registry is absent or this checkout is unregistered, then the workspace `telemetry.jsonl`, dropping a later copy of an attempt an earlier source already supplied and excluding simulated drives. A Runtime attempt counts toward Pass% only when the event log shows its run completed without the step being re-entered.

| Option | Argument | Default | Description |
|---|---|---|---|
| `-f`, `--file` | `<path>` | the Runtime stores, then workspace telemetry | Read only this telemetry or event log JSONL file (default: this project's Runtime event stores plus workspace telemetry) |
| `-l`, `--equivalent-list-cost` | none | off | Include equivalent list price column using price catalog |
| `--list-prices` | none | off | Alias for --equivalent-list-cost |
| `--by-stage` | none | off | Add per-stage and rework-edge loop value (transition count, next-attempt verify pass, median added latency, added cost) |
| `--prices` | `<path>` | `.kxmd/prices.yaml` | Path to price catalog (default: .kxmd/prices.yaml) |

- Reads only. A price catalog that cannot be loaded is skipped silently.
- `--equivalent-list-cost` loads the catalog without the freshness check the producers apply, so it prices with a catalog of any date, including one the producers treat as stale. Check the catalog `date` before you rely on `ListEquiv($)`.
- A Runtime store or registry that exists but cannot be read exits 1 with `improve_source_unreadable`. `--file` does not read the registry or any event store.
- Ranking: quality first (Pass%, then Rwk%), then cost per accepted attempt. Among routes of equal quality, any route with an unknown-cost attempt ranks after every route without one. Such a route's cost is unknown, not a partial sum: `$/Acc` prints `-` (JSON `costPerAcceptedUsd: null`) and the `*` in `Unk` marks it.
- The `Quota` column counts attempts whose metadata looks quota-exhausted (a quota failure class, a `quota` flag, or text such as `rate limit` or `HTTP 429`). It is a count only. Quota is not an `onError` class, and the column does not choose a route. Walks a role opted into are listed under Route switches when the store has `routing.route_switched` events (`from`, `to`, `reason`, optional `effort`, `stepId`).
- The text output does not list the sources, and prints `no routing records in telemetry` when no source holds a record and `--by-stage` is off. The Rwk% column counts records with `transitions` greater than 0, which Runtime records never set.
- `--by-stage` appends loop value for each stage that sent work back and for each rework edge (`reviewer-arch->writer`, `reviewer-cli->writer`, `verify->writer` on the default workflow). A rework edge is a transition onto a stage whose outcome is not `passed`. Each row has the transition count (`Trans`), the fraction whose next attempt reached a `verify` pass before the next rework (`NextPass`), the median added latency of that next attempt (`Med(ms)`), and the added metered cost (`Added($)`). `NextPass` prints `-` when any transition in the row has no verify outcome. `Added($)` prints `-` when any next attempt lacks a metered cost. Records that show rework and carry no edge aggregate as `unknown`. The ranked route table stays the same. New routing records store optional `transitionFrom` and `transitionOutcome`. The event-store read joins existing `step.transitioned` events, so a store written before those fields still reports the edge. A `--file` JSONL can include `step.transitioned` and `run.status_changed` lines beside routing records. Older file records with neither an edge nor those events stay `unknown`.
- JSON keys: `file` (the telemetry path, also when the Runtime store was read), `sources` (without `--file`; the same shape as in `kxmd improve`), `configurations` (per behavioral hash for v1 records; `totalCostUsd` is `null` when any record lacks a cost, and `missingCostRuns` counts those records), `report` (`schema`, `generatedAt`, `totalAttempts`, `rows`, `routeSwitches` when the store recorded any, and `loopValue` with `stages` and `edges` when `--by-stage` is set).

With no routing records yet:

```bash
kxmd routing report
```

```text
no routing records in telemetry
```

```bash
kxmd routing report --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"command":"routing report","file":"/work/proj/.kxmd/logs/telemetry.jsonl","sources":[{"kind":"engine","path":"/home/me/.local/state/kxmd/runtime/projects/605a33e70739a298f89939ca/run-events.db","exists":false,"records":0,"skippedInvalid":0,"excludedSimulated":0,"undecided":0,"duplicatesDropped":0},{"kind":"telemetry","path":"/work/proj/.kxmd/logs/telemetry.jsonl","exists":false,"records":0,"duplicatesDropped":0}],"configurations":[],"report":{"schema":"kxmd.routing-report.v1","generatedAt":"2026-09-23T16:42:18.482Z","totalAttempts":0,"rows":[]}}
```

Read an explicit file and add the list-price column (the missing catalog is skipped):

```bash
kxmd routing report --file .kxmd/logs/telemetry.jsonl -l --prices .kxmd/prices.yaml
```

```text
no routing records in telemetry
```

Loop value for recorded rework (the route table above this section is omitted here):

```bash
kxmd routing report --by-stage
```

```text
Loop value by stage
Stage          Trans  NextPass  Med(ms)    Added($)
reviewer-arch      2     50.0%     2000     $0.3000
unknown            1         -        -           -

Loop value by rework edge
Edge                   Trans  NextPass  Med(ms)    Added($)
reviewer-arch->writer      2     50.0%     2000     $0.3000
unknown                    1         -        -           -
```

```bash
kxmd routing report --by-stage --json
```

`report.loopValue.edges[]` carries `id`, `fromStage`, `toStage`, `transitions`, `verifyPassFraction`, `verifyPassCount`, `verifyUnknownCount`, `medianAddedLatencyMs`, `addedCostUsd`, and `missingCostCount`. `verifyPassFraction` and `addedCostUsd` are JSON `null` where the text prints `-`.

### `kxmd routing benchmark`

```text
kxmd routing benchmark [--task <fixture>] [--arms <models>] [--runs <count>]
```

Dedicated offline benchmark for side-by-side model comparison (Decision Q12). Today this prints fixed placeholder figures: it does not run any model, read the task, or measure anything. Latency, tokens, cost, and outcome are constants chosen from the model name. Do not use its output for routing decisions.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--task` | `<fixture>` | `Deterministic benchmark task` | Task prompt or fixture path for benchmark comparison |
| `--arms` | `<models>` | `grok/grok-4.7,claude/fable,pi/qwen3.7-plus` | Comma-separated model routes to benchmark (e.g. grok/grok-4.6,claude/fable) |
| `--runs` | `<count>` | `1` | Benchmark runs per arm |

- Reads nothing. JSON keys: `task`, `runs`, `timestamp`, `arms` (`harness`, `model`, `latencyMs`, `tokensIn`, `tokensOut`, `costUsd`, `outcome`).

```bash
kxmd routing benchmark
```

```text
Routing Benchmark Results (task: Deterministic benchmark task, runs: 1)
Harness    Model                     Latency(ms)   TokensIn  TokensOut    Cost($)    Outcome
grok       grok-4.7                          420       1200        450      $0.17     passed
claude     fable                             680       1200        450      $0.45     passed
pi         qwen3.7-plus                  560       1200        450      $0.12     passed
```

## `kxmd prices`

### `kxmd prices acknowledge`

```text
kxmd prices acknowledge
```

Stamps the existing `.kxmd/prices.yaml` list as today's estimate. It rewrites the file with today's date and a new `sha256` over the same `models` rows, then reads it back and checks both. It does not fetch vendor rates or change any price. Cost estimates treat a catalog whose date is not today as stale and stay unknown, so run this only after you have checked the list against the vendors' current rates.

No command-specific options.

- Reads and rewrites `.kxmd/prices.yaml` in the current directory. Needs no hub and no Runtime.
- Refuses `--dry-run` with `dry_run_unsupported` (exit 2).
- JSON keys: `date`, `sha256`, `note`.
- Exit 1 with `prices_acknowledge_failed` and a `message`, for example `price catalog missing` when there is no `.kxmd/prices.yaml`.

```bash
kxmd prices acknowledge
```

```text
price catalog stamped 2026-09-23 (list estimate only; vendor rates were not fetched)
```

## `kxmd backup`

```text
kxmd backup [--out <dir>] [--all-projects]
```

Creates a verified SQLite backup of this checkout's hub store and Runtime event store, with a hashed `kxmd.backup-manifest.v1` manifest. It acts for the checkout the Runtime would use: the Git root that holds `.kxmd/project.yaml`, or the current directory outside one. Under that checkout it discovers the hub store `.kxmd/state/kxmd.db`, and any `registry.db`, `bindings.db`, and `events/*.db` under `.kxmd/runtime/`. Under the user state root (`KXMD_STATE_HOME` or the platform default) it discovers the checkout's own `runtime/projects/<key>/run-events.db`, with `<key>` derived from the canonical checkout path as the Runtime derives it, and that store's `run-events.db.run-prompts.json` prompt sidecar, which it copies as a plain file. The shared `runtime/registry.db` and other projects' event stores are left out unless you pass `--all-projects`. It ignores `--workspace` and `KXMD_DATA_PATH`. Bindings, `update.yaml` and the other state roots are not included; see [Backup and restore](../operations/backup-and-restore.md).

| Option | Argument | Default | Description |
|---|---|---|---|
| `--out` | `<dir>` | `.kxmd/backups/backup-<timestamp>` | Directory to write backup and manifest |
| `--all-projects` | | Off | Also back up the Runtime registry and the event store and prompt sidecar of every project under `runtime/projects/`. Restoring that backup needs `kxmd restore --all-projects` |

- Writes a copy of each store and sidecar and `manifest.json`. `--dry-run` lists the stores and files it found and the files it would write without opening any store, so no WAL is checkpointed (JSON: `scope`, `outDir`, `stores` with `storeId`, `sourcePath`, `backupFile`, `files` with `id`, `sourcePath`, `backupFile`, plus `dryRun` and `planned`).
- JSON keys: `ok`, `backupId`, `outDir`, `manifest` (`schema`, `backupId`, `createdAt`, `projectRoot`, `scope` (`project` or `all-projects`), `stateRoot`, `runtimeProjectKey`, `stores` with `storeId`, `sourcePath`, `backupFile`, `schemaVersion`, `sha256`, `bytes`, `integrity`; `files` with `id`, `sourcePath`, `backupFile`, `sha256`, `bytes`; `complete`; `omitted`; `manifestSha256`).
- A store or sidecar that cannot be copied, or that appears while the backup runs, is listed in `omitted` and the manifest records `complete: false`. The command then prints `Backup is incomplete (<n> omitted); not ok:`, sets `ok: false`, and exits 1; `kxmd restore` refuses that manifest.
- Exit 1 with `backup_failed`; `issues` carry codes such as `backup_no_stores` (no store found, or none could be copied) and `database_corrupted`.

```bash
kxmd backup --out ../bk
```

```text
Created SQLite backup with 2 store(s) (project scope):
  - hub-store: /work/proj/.kxmd/state/kxmd.db -> kxmd.db (schema v5, 110592 bytes, sha256 sha256:56c6d...)
  - events:38ed26cb8eeaa297f3b0b452: /home/me/.local/state/kxmd/runtime/projects/38ed26cb8eeaa297f3b0b452/run-events.db -> run-events.db (schema v7, 348160 bytes, sha256 sha256:27c13...)
Manifest: /work/bk/manifest.json
```

The summary lists stores; the prompt sidecar appears under `files` in the manifest.

In a project with a hub store and a Runtime event store:

```bash
kxmd backup --dry-run
```

```text
dry run: back up 2 store(s) and 1 file(s) (project scope) to /work/proj/.kxmd/backups/backup-2026-09-23T17-44-51-277Z (sources are not opened, so their WAL is not checkpointed)
  would write /work/proj/.kxmd/backups/backup-2026-09-23T17-44-51-277Z/kxmd.db
  would write /work/proj/.kxmd/backups/backup-2026-09-23T17-44-51-277Z/run-events.db
  would write /work/proj/.kxmd/backups/backup-2026-09-23T17-44-51-277Z/run-events.db.run-prompts.json
  would write /work/proj/.kxmd/backups/backup-2026-09-23T17-44-51-277Z/manifest.json
```

On a machine with no hub store and no Runtime event store for this checkout yet:

```bash
kxmd backup --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"backup","error":"backup_failed","issues":[{"phase":"semantic","code":"backup_no_stores","file":"/work/proj","message":"no existing SQLite stores found to backup"}]}
```

## `kxmd restore`

```text
kxmd restore <manifest> [--all-projects]
```

Restores SQLite stores and prompt sidecars from a verified backup manifest into the checkout the Runtime would use, found as for `kxmd backup`. It checks the manifest schema, refuses a manifest that records `complete: false` (`restore_incomplete`), checks that every backup file is present and each file's digest, and works out each target. A path under the manifest's project root is rebased onto this checkout. The backed-up checkout's own event store and its sidecar go to the store the Runtime derives for this checkout under the current user state root. Anything else under the user state root, such as the registry or another project's event store, is refused with `restore_requires_all_projects` unless you pass `--all-projects`, which rebases it onto the current user state root. A manifest written before backups were scoped records its Runtime stores as bare absolute paths; they count as machine-wide too, and `--all-projects` writes them back to those paths. A manifest without a `complete` field, from an older build, still restores.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--all-projects` | | Off | Also restore the Runtime registry and other projects' event stores the backup holds, rolling back every project on the machine |

- Arguments: `<manifest>`, path to `manifest.json` or the directory that holds it.
- Refuses before writing anything while the Runtime supervisor is running (`restore_runtime_running`), judged as `kxmd runtime status` judges it but through a read-only open of the registry, and while a live `hub.pid` claim sits beside a hub store it would overwrite (`restore_hub_running`). Stop both first.
- Before overwriting anything, a restore checks every store's recorded schema version against the ceiling for that store, so a store newer than this build is refused (`runtime_schema_newer`) before the first file is replaced. `--dry-run` runs the same manifest, file, digest, schema, scope, supervisor and hub checks and plans each target it would overwrite (and any `-wal` or `-shm` sidecar it would delete) without touching them. Dry-run JSON keys: `backupId`, `manifestPath`, `scope`, `stores` (`storeId`, `targetPath`, `schemaVersion`), `files` (`id`, `targetPath`), `dryRun`, `planned`.
- JSON keys: `backupId`, `manifestPath`, `scope`, `restoredStores` (`storeId`, `sourcePath`, `backupFile`, `schemaVersion`, `integrity`). `scope` is absent for a manifest written before backups were scoped.
- Exit 1 with `restore_failed`; `issues` carry codes such as `runtime_path_invalid`, `restore_manifest_invalid`, `restore_incomplete`, `restore_file_missing`, `restore_manifest_digest_mismatch`, `runtime_schema_newer`, `restore_requires_all_projects`, `restore_runtime_running`, `restore_runtime_unverified` (the registry could not be read to check the supervisor), and `restore_hub_running`.
- Two more checks run per store while restoring, after the plan checks: a backup file whose schema version differs from the version the manifest records is refused with `runtime_schema_mismatch`, and one that fails its SQLite integrity check with `database_corrupted`. In a multi-store restore, stores restored before the refused one stay restored.

```bash
kxmd restore ../bk/manifest.json --dry-run
```

```text
dry run: restore 2 store(s) and 1 file(s) from /work/bk/manifest.json; digests verified against the manifest
  would write /work/proj/.kxmd/state/kxmd.db
  would write /home/me/.local/state/kxmd/runtime/projects/38ed26cb8eeaa297f3b0b452/run-events.db
  would write /home/me/.local/state/kxmd/runtime/projects/38ed26cb8eeaa297f3b0b452/run-events.db.run-prompts.json
```

While the Runtime supervisor is running:

```bash
kxmd restore ../bk/manifest.json
```

```text
restore failed: /home/me/.local/state/kxmd/runtime/registry.db: restore_runtime_running: the Runtime supervisor is running (pid 48213); stop it with `kxmd runtime stop` and keep it stopped until the restore finishes
```

A missing manifest:

```bash
kxmd restore nope.json --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":false,"command":"restore","error":"restore_failed","issues":[{"phase":"semantic","code":"runtime_path_invalid","file":"/work/proj/nope.json","message":"manifest path /work/proj/nope.json does not exist"}]}
```

## `kxmd tenant`

### `kxmd tenant status`

```text
kxmd tenant status
```

Read hub metadata and authoritative Runtime run state as one labeled view, for machine clients such as the portal backend. It reads both sources concurrently (5 second hub deadline). The hub part covers the agent roster, message queue, plans, and the hub's own workflow runs; the Runtime part covers event-log-folded runs with their `homeRuntimeId`. It attaches to a running supervisor and never starts one, and it resolves only the administrative hub credential.

No command-specific options.

- Needs a KXMD project. Reads only.
- An unreadable source is reported as `unavailable` with a reason (`hub_unreachable`, `hub_timeout`, `hub_unauthorized`, `hub_response_invalid`, `hub_credential_unreadable`, `runtime_supervisor_not_running`), and `degraded` is `true`. Hub and Runtime runs have separate ID spaces, so a comparison with no shared ID is `unverified` (`run_identity_link_absent`), never agreement.
- JSON (`kxmd.tenant-status.v1`) keys: `project`, `generatedAt`, `hubUrl`, `bindingScope`, `hub` (`state`, `observedAt`, `value` or `reason`), `runtime`, `runComparison`, `degraded`.
- Exit 0 when at least one source was read; 1 with `tenant_status_no_source` when neither was, or `project_required`.

```bash
kxmd tenant status
```

```text
tenant prj_83994a28aa6b472992394a5936c6b7c2 @ http://127.0.0.1:46315 (loopback)
hub 0/0 agents online, 0 hub runs, 0 open messages
runtime unavailable (runtime_supervisor_not_running)
cross-check: unavailable (runtime_runtime_supervisor_not_running)
```

```bash
kxmd tenant status --json
```

```text
{"schema":"kxmd.tenant-status.v1","ok":true,"command":"tenant status","project":"prj_83994a28aa6b472992394a5936c6b7c2","generatedAt":"2026-09-23T13:53:27.391Z","hubUrl":"http://127.0.0.1:46315","bindingScope":"loopback","hub":{"state":"ok",...},"runtime":{"state":"unavailable","observedAt":"2026-09-23T13:53:27.384Z","reason":"runtime_supervisor_not_running"},"runComparison":{"state":"unavailable","reason":"runtime_runtime_supervisor_not_running"},"degraded":true}
```

## `kxmd ssh`

Multiplexed remote SSH execution. Commands reuse an OpenSSH ControlMaster socket in `.kxmd/run/ssh-sockets/` in the current directory (`ControlPersist=10m`, `BatchMode=yes`, `StrictHostKeyChecking=yes`; 120 second timeout, 60 seconds for `ssh file` writes).

Host keys must already be pinned: with those options, OpenSSH refuses a host whose key is not in your `known_hosts` instead of prompting, so add the key yourself (for example with `ssh <host>` once) before the first `kxmd ssh` call. KXMD also refuses any option that would weaken the check (`StrictHostKeyChecking=accept-new`, `no` or `off`, or `UserKnownHostsFile=/dev/null`). JSON results carry `ok`, `action`, `host`, and the fields below, but no `command` field except `ssh close`. Under `--dry-run`, `ssh run`, `ssh file`, and `ssh close` connect to nothing: they print a plan (`command`, `host`, the remote command or path, `dryRun`, and `planned` with action `ssh`) instead. `ssh info` reads only, with or without the flag.

### `kxmd ssh info`

```text
kxmd ssh info [host]
```

Discover SSH host aliases and parameters safely without opening sockets. Without a host it lists the aliases in `~/.ssh/config`; with a host it resolves that host's effective settings with `ssh -G`.

- Arguments: `[host]`. No command-specific options. Reads only; no network connection.
- JSON keys: `action`, `hosts` (`alias`, `hostName`, `user`, `port`), `durationMs`, and for one host `host`, `resolvedHost`, `user`, `port`.

```bash
kxmd ssh info
```

```text
No configured SSH host aliases found in ~/.ssh/config
```

```bash
kxmd ssh info --json
```

```text
{"schema":"kxmd.cli-result.v1","ok":true,"action":"info","hosts":[],"durationMs":0}
```

### `kxmd ssh run`

```text
kxmd ssh run <host> <command...> [--sudo]
```

Execute a command on a remote SSH host via multiplexed ControlMaster socket. Commands that match KXMD's destructive-command patterns (`rm` with recursive and force flags, `git reset --hard`, `git clean -f`, `git checkout --` with paths, and `git restore .` or `*`) are refused before connecting.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--sudo` | none | off | Execute remote command with sudo privileges |

- Connects to the remote host and runs the command. `--dry-run` connects to nothing and prints the command it would run.
- JSON keys: `exitCode`, `stdout`, `stderr`, `truncated`, `socketReused`, `durationMs`, `error`. The exit code is the remote command's.
- stdout and stderr are each capped at 50 KB and 2,000 lines. Longer output is cut, ends with `[kxmd: ssh output truncated to 50KB / 2000 lines]`, and sets `truncated: true`. Output over 10 MB fails the command. `ssh file --read` uses the same caps.

```bash
kxmd ssh run build-01 uptime --dry-run
```

```text
dry run: run a command on build-01
  would ssh build-01: uptime
```

```bash
kxmd ssh run build-01 uptime
```

Not run: connects to a remote host.

### `kxmd ssh file`

```text
kxmd ssh file <host> <path> (--read | --content <text> [--append]) [--sudo]
```

Read or write remote files over SSH.

| Option | Argument | Default | Description |
|---|---|---|---|
| `--content` | `<text>` | empty | Content to write to remote file |
| `--read` | none | off | Read remote file content |
| `--append` | none | off | Append content to remote file |
| `--sudo` | none | off | Use sudo privileges on remote file |

- Warning: without `--read` or `--append` the command overwrites the remote file, with empty content when `--content` is omitted.
- Connects to the remote host; `--dry-run` connects to nothing and names the read or write it would make. JSON keys include `stdout` for reads and `bytesProcessed` for writes.

```bash
kxmd ssh file build-01 /etc/hostname --read
```

Not run: connects to a remote host.

### `kxmd ssh close`

```text
kxmd ssh close <host>
```

Close active ControlMaster socket for an SSH host (`ssh -O stop`).

- Always exits 0. JSON keys: `closed`, `command`, `host`.

```bash
kxmd ssh close build-01
```

Not run: talks to a local SSH control socket for a real host.

## `kxmd help`

```text
kxmd help [command]
```

Shows help for the CLI or one command, like `--help`. Every group also has a `help` subcommand (`kxmd runs help status`). Exits 0.

```bash
kxmd help runs
```

```text
Usage: kxmd runs [options] [command]

Inspect KXMD runs
...
```

## Known behavior gaps

These are behaviors of the current build that differ from what the help text or the flag names suggest. Each is also noted in the command's section.

- `kxmd routing benchmark` prints constant placeholder figures.
- `kxmd task sync` does not contact GitHub or Jira.
- `kxmd context` subcommands crash with a stack trace when the hub is unreachable, and they ignore the persisted hub credential.
- `kxmd completion <shell>` generates a command list that includes a nonexistent `plan` command, omits `models`, `routes`, `explain`, and `ssh`, lists a nonexistent `goal get`, and omits `runs drive`, `runs receipt`, `runtime sync-retry`, and `improve report`.
- `kxmd backup` JSON shows `manifestSha256` redacted.
- `--help` after an unknown subcommand (for example `kxmd hub nope --help`) prints the parent group's help and exits 0, so `--help` cannot be used to test whether a subcommand exists; compare the `Usage:` line instead.

## Related

- [Environment variables and limits](configuration.md): every variable the commands read
- [Configuration file reference](config-reference.md): the files the commands read and write
- [Agent tools](tools.md): the `kxmd_*` tools behind `kxmd peer` and `kxmd workflow`
- [Hub HTTP API](http-api.md): the routes the commands call
