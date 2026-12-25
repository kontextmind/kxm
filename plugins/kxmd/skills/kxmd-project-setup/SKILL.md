---
name: kxmd-project-setup
description: Set up KXMD in a new or existing Git repository and run a first workflow, especially with Claude Code. The agent runs kxmd init, adds a first workflow from the spec-and-plan template, runs kxmd trust diff and check, and drives a model-free first run, while the user starts the hub, installs the kxmd Claude Code plugin, and reviews and commits .kxmd permission changes. Use when asked to install, set up, onboard, initialize, upgrade, or get started with KXMD.
---

# KXMD project setup and first workflow

One guide from a Git repository to a completed first run. Run the agent steps
in order and stop at every STOP. Everything under Operator steps is the user's
to run in their own terminal or in Claude Code.

- Read `kxmd <group> <verb> --help` before a mutation; flags differ per command.
- Never commit `.kxmd` changes yourself. The user's reviewed commit is the trust
  approval, and `kxmd trust --help` lists only `diff` and `check`.
- Never generate, print, read, or store a hub admin token or project token.

## Agent steps

### Initialize the project

1. `kxmd init --dry-run --json` plans without writing. `mode` is `create`,
   `ready`, `repair`, or `legacy`, and `issues` lists anything to fix first.
2. `kxmd init --name "<display name>"` prints
   `initialized KXMD project at <root>`. It writes `.kxmd/project.yaml`,
   `.kxmd/agents/planner.yaml`, `.kxmd/agents/writer.yaml`,
   `.kxmd/gates.yaml`, `.kxmd/repo/repo.yaml`, `.kxmd/template-provenance.yaml`,
   and `.kxmd/workflows/default.yaml`. Outside Git it fails with
   `git_root_required`. In an existing project, plain `kxmd init` validates,
   prints `validated KXMD project at <root>`, and keeps local edits; there is
   no `--force`.
3. Add `.kxmd/state/` and `.kxmd/logs/` to `.gitignore`. `kxmd init` writes no
   ignore rules.
4. `kxmd hub view` reads hub health. It exits 1 with `hub health=false` until
   the user has started a hub; that does not block the first workflow or the
   first run.
5. STOP. Ask the user to review `.kxmd/` and `.gitignore` and commit them.
   Until they do, `kxmd trust diff` fails with `resource_missing` for
   `.kxmd/project.yaml` at base `HEAD`.

### Add a first workflow from a template

After the user's commit:

1. `kxmd workflow add first --template spec-and-plan` prints
   `Added workflow 'first' to local (<root>/.kxmd/workflows/first.yaml)`. Add
   `--dry-run` first to see the path without writing. The template has two
   steps, `plan` then `reviewer-arch`, both run by the `planner` agent with
   `repositories: control: read`. It writes nothing and runs no test command,
   and a failed review goes back to `plan` at most twice.
2. `kxmd init` validates it and prints `validated KXMD project at <root>`.
3. `kxmd workflow definitions` lists `default` and `first`.
4. `kxmd trust diff`, then `kxmd trust check`. Both print
   `EXPANSION  .kxmd/workflows/first.yaml added (expansion)` and
   `1 expansion(s) require explicit reviewed trust action`. `kxmd trust check`
   adds `trust check failed: review every expansion above before merging` and
   exits 1.
5. STOP. Show the user each EXPANSION line, ask them to review the file and
   commit it themselves, and wait. Never commit `.kxmd` changes yourself; the
   reviewed commit is the trust approval.

### Drive a model-free first run

After the user's commit:

1. `kxmd trust check` prints `no authority-bearing or prose changes` and exits 0.
2. `kxmd run first "<prompt>" --dry-run` prints
   `run plan: workflow first at sha256:… (no run created)`. Keep secrets out of
   the prompt: its full text is kept on disk (`kxmd-runs`).
3. `kxmd run first "<prompt>"` prints `run created: run_<id> …` and starts the
   Runtime supervisor.
4. `kxmd runs status <runId>` prints `created`.
5. `kxmd runs drive <runId> --simulated --wait --timeout-ms 60000` prints a
   `kxmd.drive-receipt.v1` whose settlement is terminal `completed`, and exits 0.
   The run moves from `plan` to `reviewer-arch` to `completed`. Always pass
   `--simulated`; without it, drive calls live harnesses.
6. `kxmd runs status <runId>` prints `completed … (receipt verified)`.
7. `kxmd runs receipt <runId>` and `kxmd runs list`. Cancel a stuck run with
   `kxmd runs cancel <runId>`.
8. `kxmd runtime stop` when you are done.

To add more workflows, run `kxmd workflow add <id> --template <name>` with
`implement-and-verify` (an `implement` step with write access, then the `test`
gate) or `dual-critic-review` (`implement`, two reviews, then the `test` gate),
or write the YAML by hand; see `kxmd workflow add --help`. A gate step runs its
command from `.kxmd/gates.yaml` even in a simulated drive. Validate any new
definition with `kxmd init --dry-run --json`, then repeat the trust review and
the user's commit.

## Operator steps

Ask the user to run these in their own terminal. Never generate, print, read,
or store the admin or project token in the conversation. The user enters
`auth_token` at the plugin prompt.

1. Create a project token and export `KXMD_PROJECT_TOKENS` before starting the
   hub. The map must list every project's token, because it replaces the saved
   map rather than merging with it. When a hub already serves other projects,
   use the merge command in the KXMD documentation's Claude Code quick start
   (docs/start/quickstart-claude-code.md, section "Start the hub").
2. `kxmd hub start` in a second terminal. It generates and persists an admin
   credential in `hub-env.json` under the user state root; that token never
   goes to an agent.
3. `kxmd hub bind http://127.0.0.1:7331`.
4. In Claude Code, `/plugin marketplace add kontextmind/kxmd`,
   `/plugin install kxmd@kxmd`, then `/plugin configure kxmd@kxmd` for
   `server_url`, `auth_token`, `agent_name`, `agent_purpose`, and `project`.
5. Review and commit `.kxmd/` and `.gitignore` after `kxmd init`, and every
   `kxmd trust diff` EXPANSION after adding a workflow, for example
   `git add .kxmd .gitignore && git commit`.
6. `kxmd session token --clear` when kxmd_* tools report `tool_policy_denied`
   for an expired or malformed session token file.
7. `kxmd session brief`, in any form including `--status`. Until kxmd session
   brief stops minting tokens, running it saves a 24-hour operator session
   token; when that token expires every kxmd_* tool fails with
   tool_policy_denied.

## Pitfalls

- `kxmd init` says `legacy state is not migrated by this build`: run
  `kxmd init --dry-run --json` and fix every listed issue whose code is not
  `legacy_state_unsupported`, for example a `schema_additionalProperties` typo
  in a workflow step, then run `kxmd init` again. Only when
  `.kxmd/project.yaml` does not exist yet, ask the user to follow the README's
  move-aside workaround; never do that in a committed project.
- The template `default` workflow can be driven, but even a simulated drive
  runs its `npm test` gate, and a live drive spends Claude and Grok and lets
  Grok edit the checkout. Use `first` for the first run.
- `kxmd run` starts the Runtime supervisor. Stop it with `kxmd runtime stop`.
- Only run workflow IDs that `kxmd workflow definitions` lists; any other ID
  fails with `run_workflow_unknown`.
- `kxmd workflow list` shows hub webhook runs, not these runs; use
  `kxmd runs list`.
- `KXMD_SKIP_COMPLETION_PROMPT=1` and `KXMD_SKIP_GUIDE_SETUP_PROMPT=1` suppress
  the interactive offers after `kxmd init`.

## Commands

| Command | Purpose | Options / arguments |
|---|---|---|
| `kxmd init` | Create, validate, repair, or join a KXMD project (a legacy tree is reported as `mode: "legacy"` and never converted) | `--json`, `--dry-run`, `--name`, `--project-id`, `--repository <id=absolute-path>` |
| `kxmd trust diff` | Structured permission diff against a Git revision | `--base <revision>` (default `HEAD`) |
| `kxmd trust check` | Exit 1 when the working tree expands permissions | `--base <revision>` (default `HEAD`) |
| `kxmd config get <key>` | Get a configuration value | `--json` |
| `kxmd config set <key> <value>` | Set a configuration value | `--scope user\|project` |
| `kxmd config list` | List resolved configuration | `--json` |
| `kxmd completion install` | Install tab completion for the detected shell and ensure kxmd is on `PATH` | `--shell <bash\|zsh\|fish>`, `--no-path`, `--dry-run`, `--json` |

`kxmd completion <shell>` prints the script without installing it. `kxmd trust`
reviews configuration permission diffs; it does not add website domains.
`kxmd init` is project-only and does not start the hub.
