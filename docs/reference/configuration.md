# Environment variables and limits

This page lists every environment variable KXMD reads, what it controls and its default, and the fixed limits the [hub](../glossary.md#hub) and its clients enforce. Use it when you run a hub, a long-lived Pi worker, or an agent against a hub. The files under `.kxmd/` and the `kxmd.config.v1` preference keys are in the [configuration file reference](config-reference.md); commands are in the [CLI reference](cli-reference.md).

## Where settings come from

KXMD reads settings from four places. The first three merge key by key into one `kxmd.config.v1` view; environment variables configure processes and never override a `kxmd.config.v1` key. The [configuration layering diagram](config-reference.md#configuration-layers) shows the same order.

| Layer | Location | Written by | Wins over |
|---|---|---|---|
| Built-in defaults | `plugins/kxmd/src/config.ts` | Nobody; ships with KXMD | Nothing |
| User preferences | `~/.config/kxmd/config.yaml`, or `$KXMD_USER_CONFIG_DIR/config.yaml` | `kxmd config set <key> <value> --scope user` | Built-in defaults |
| Project preferences | `<project root>/.kxmd/config.yaml` | `kxmd config set <key> <value>` (project is the default scope) | User preferences |
| Environment variables | The shell, service manager, container, or secret manager that starts the process | You | Values persisted on this machine by `kxmd hub start` and `kxmd hub bind` |

Only `hub.autoStart` and the `improvement.*` keys change behavior today. The reviewed project files (`project.yaml`, `agents/`, `workflows/`, `gates.yaml` and the rest) are a separate, Git-tracked bundle that no environment variable overrides.

> [!WARNING]
> Keep tokens and secrets in environment variables or a secret manager. Never commit them, put them in a `.kxmd/*.yaml` file, or pass them as command-line arguments.

## Environment-variable classification

Names that start with `KXMD_` are not all operator settings. This map covers every name the KXMD source reads from the environment.

| Group | Variables | Documented in |
|---|---|---|
| Hub process | `KXMD_HOST`, `KXMD_PORT`, `KXMD_AUTH_TOKEN`, `KXMD_PROJECT_TOKENS`, `KXMD_DATA_PATH`, `KXMD_LOG_PATH`, `KXMD_MESSAGE_*`, `KXMD_RATE_LIMIT_*` | [Hub settings](#hub-settings) |
| Workspace directories | `KXMD_WORKDIR`, `KXMD_WORKSPACE_DIR`, `KXMD_CONFIG_DIR`, `KXMD_LOGS_DIR`, `KXMD_ASSETS_DIR`, `KXMD_STATE_DIR` | [Workspace directories](#workspace-directories) |
| Webhook workflows | `KXMD_WEBHOOK_WORKFLOWS`, `KXMD_WEBHOOK_WORKFLOWS_FILE`, plus each definition's `secretEnv` and `signalSecretEnv` | [Webhook workflow settings](#webhook-workflow-settings) |
| Agents | `KXMD_SERVER_URL`, `KXMD_AUTH_TOKEN`, `KXMD_PROJECT`, `KXMD_AGENT_NAME`, `KXMD_AGENT_PURPOSE` | [Agent settings](#agent-settings) |
| Long-lived Pi workers | `KXMD_PI_COMMAND`, `KXMD_WORKER_*` (operator settings), `KXMD_AGENT_LOG_PATH` | [Long-lived worker settings](#long-lived-worker-settings) |
| Runtime supervisor | `KXMD_STATE_HOME`, `KXMD_RUNTIME_SYNC_INTERVAL_MS`, `KXMD_RUNTIME_STOP_GRACE_MS` | [Runtime supervisor settings](#runtime-supervisor-settings) |
| Studio and Python control plane | `KXMD_CONTROL_URL`, `KXMD_DB_*`, `KXMD_AUTHENTIK_*`, `KXMD_POSTGRES_*`, `KXMD_DATABASE`, `KXMD_DB_USER`, `KXMD_TEMPORAL_*` | [Studio and Python control-plane settings](#studio-and-python-control-plane-settings) |
| Operator CLI and sessions | `KXMD_USER_CONFIG_DIR`, `KXMD_USER_TELEMETRY_DIR`, `KXMD_SESSION_TOKEN`, `KXMD_SESSION_BRIEF`, `KXMD_WORKFLOW_*`, `GITHUB_TOKEN`, and others | [CLI and session settings](#cli-and-session-settings) |
| Nous model providers | `KXMD_NOUS_PROVIDERS`, `KXMD_NOUS_PROXY_URL`, `KXMD_NOUS_DISCOVERY_TIMEOUT_MS`, `KXMD_NOUS_CATALOG_FILE`, `NOUS_API_KEY` | [Nous providers](../guides/nous-providers.md) |
| Browser automation | `KXMD_BROWSER`, `OBSCURA_CDP_URL`, `OBSCURA_PORT`, `STEEL_API_URL`, `STEEL_UI_URL`, `STEEL_AUTH_HEADER`, `STEEL_AUTH_BASIC`, `STEEL_AUTH_USER`, `STEEL_AUTH_TOKEN`, `STEEL_API_KEY` (legacy), `USE_PASS_CLI` | [Browser settings](#browser-automation) |
| Set by a harness, not by you | `KXMD_PROJECT_DIR` (Claude Code plugin), `KXMD_ATTEMPT_TOKEN` (Runtime attempts), `KXMD_WORKER_IDENTITY_KEY`, `KXMD_WORKER_GENERATION`, `KXMD_WORKER_CHILD_INCARCATION`, `KXMD_WORKER_SESSION_SCOPE` (worker supervisor to its Pi child) | [Internal variables](#internal-variables) |
| Maintainer and test only | `KXMD_SMOKE*`, `KXMD_ASSET*`, `KXMD_RELEASE_TAG`, `KXMD_PUBLISH_WAIT_MS`, `KXMD_DETERMINISTIC_TEST_CLOCK`, `KXMD_WORKER_STOP_AFTER_MS`, `KXMD_STUDIO_ONCE` | [Development](../contributing/development.md) |
| Maintainer critic script | `KXMD_CRITIC_DIR`, `KXMD_REVIEW_TARGET` | [Maintainer critic script](#maintainer-critic-script) |
| Not environment variables | `KXMD_SLASH_SUBCOMMANDS`, `KXMD_UPDATE_CACHE`, `KXMD_UPDATE_SCHEMA`, and other `KXMD_*_SCHEMA` constants | Source constants; do not set them |

## Hub settings

`kxmd hub start` reads these when it starts the hub. Restart the hub after you change one.

| Variable | Default | Effect |
|---|---|---|
| `KXMD_HOST` | `127.0.0.1` | Listening interface. Any non-loopback value requires `KXMD_AUTH_TOKEN`, or the hub refuses to start |
| `KXMD_PORT` | `7331` | TCP port, an integer from 0 to 65535; `0` picks a free port |
| `KXMD_AUTH_TOKEN` | Persisted or generated (see below) | Administrative bearer token. Also accepted as the project token for any project without its own entry |
| `KXMD_PROJECT_TOKENS` | Persisted value, else none | JSON object mapping project names to project tokens, for example `{"web":"replace-with-a-web-token"}`. Replaces the whole saved map |
| `KXMD_DATA_PATH` | `$KXMD_STATE_DIR/kxmd.db` | SQLite database. `:memory:` keeps nothing across a restart; use it only for disposable runs |
| `KXMD_LOG_PATH` | `$KXMD_LOGS_DIR/kxmd-hub.jsonl` | Structured JSON Lines hub log |
| `KXMD_MESSAGE_TTL_MS` | `86400000` (24 hours) | Default request lifetime, at least `1000` |
| `KXMD_MESSAGE_RETENTION_MS` | `604800000` (7 days) | How long replied, cancelled and expired messages are kept, at least `1000` |
| `KXMD_RATE_LIMIT_MAX` | `600` | Requests accepted per client and window, at least `1` |
| `KXMD_RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window, at least `100` |

### Hub credentials

When `KXMD_AUTH_TOKEN` is unset, `kxmd hub start` reuses the admin token saved in `hub-env.json` under the [user state root](config-reference.md#state-outside-the-project). On first start it generates one, saves it with `0600` permissions, and reuses it on every restart, so workers and dashboards on the same machine share one credential. Delete the file and restart the hub to rotate a generated token.

Explicit `KXMD_AUTH_TOKEN` and `KXMD_PROJECT_TOKENS` values win and are saved for later restarts. `KXMD_PROJECT_TOKENS` replaces the saved map rather than merging with it: a value that omits a project drops that project's token. List every project each time you set it; [Start the hub](../start/quickstart-claude-code.md#3-start-the-hub) shows a command that merges a new project into the saved map.

A project token is an authorization boundary: it registers agents only in its project and sees only that project's agents, messages and runs. Give agents project tokens and keep the admin token for operators. The [trust model](../concepts/trust-model.md) shows which credential reaches which endpoint.

> [!IMPORTANT]
> A hub on loopback with no admin token trusts every local caller and prints `auth=none`. `kxmd hub start` always resolves or generates a token, so this happens only when you run the hub entry point directly.

### Hub auto-start from the Pi extension

The `hub.autoStart` preference controls whether the Pi extension starts a hub itself. The default is `background`: on load the extension reuses a healthy bound hub, a live local hub claim, or a hub already answering at `KXMD_SERVER_URL`, and only otherwise starts one in the background, logging to `.kxmd/logs/hub-autostart.log`. Set `hub.autoStart: off` with `kxmd config set hub.autoStart off` to disable it. The Claude Code plugin never starts a hub.

### Hub log contents

The hub log records metadata, not message bodies. A context request is logged by size only: `context_packet_assembled` carries `taskChars`, `taskTokens` and `matchedCandidates`, and `context_recall` carries `queryChars`, `queryTokens`, `limit` and `results`. The task and query text appear only in the caller's own response. The SQLite database stores message bodies as sent and is not encrypted by KXMD, so protect `.kxmd/state/`.

## Workspace directories

The hub, the CLI and the worker supervisor keep runtime files under one workspace directory. Set only `KXMD_WORKSPACE_DIR` and the four derived directories move with it.

| Variable | Default | Effect |
|---|---|---|
| `KXMD_WORKDIR` | The current directory | Base for relative paths; the repository a Pi worker runs in |
| `KXMD_WORKSPACE_DIR` | `.kxmd` | Root of the derived directories below |
| `KXMD_LOGS_DIR` | `$KXMD_WORKSPACE_DIR/logs` | Hub, worker and Pi logs |
| `KXMD_ASSETS_DIR` | `$KXMD_WORKSPACE_DIR/assets` | Durable workflow assets and exported retrospectives |
| `KXMD_STATE_DIR` | `$KXMD_WORKSPACE_DIR/state` | Hub database, Pi sessions, worker manifests and recovery files |
| `KXMD_CONFIG_DIR` | `$KXMD_WORKSPACE_DIR/config` | Legacy. Created on start; read only by `kxmd session start`. JSON files there make a project unloadable (`legacy_state_unsupported`) |

These variables never move the project configuration files, which always live in `<project root>/.kxmd/`. The CLI's `--workspace <dir>` flag overrides all of them for one command. See [Workspace layout](config-reference.md#workspace-layout-tracked-ignored-and-state) for what to commit and what to ignore.

## Webhook workflow settings

Configure exactly one of these on the hub. With both set, the hub refuses to start.

| Variable | Default | Effect |
|---|---|---|
| `KXMD_WEBHOOK_WORKFLOWS_FILE` | None | Path to a JSON file holding an array of [webhook workflow definitions](workflow-definitions.md#webhook-workflow-definitions) |
| `KXMD_WEBHOOK_WORKFLOWS` | None | The same JSON array, inline |

Each definition names the variables that hold its secrets (`secretEnv`, `signalSecretEnv`); those variables must be set in the hub's environment when it starts, and in the environment of `kxmd workflow start`, `kxmd gate signal` and `kxmd gate github watch`. Check a file with `kxmd gate validate --file <path>` before you restart the hub.

## Agent settings

Every agent client (the Pi extension, the Claude Code MCP server, and the `kxmd peer` commands) reads these.

| Variable | Default | Effect |
|---|---|---|
| `KXMD_SERVER_URL` | `http://127.0.0.1:7331` | Hub base URL. For the CLI, the machine's `kxmd hub bind` URL is used when this is unset |
| `KXMD_AUTH_TOKEN` | See below | The project token for this agent's project |
| `KXMD_PROJECT` | Active mode's `project` in `.kxmd/config.yaml`, else `id` in the nearest `.kxmd/project.yaml`, else `name` in `package.json` in the working directory, else the directory name | Project for discovery and authentication. An explicit `--project` flag wins over this variable, and this variable wins over the config file. The same resolver is used by peer commands, tenant status, workers, the Pi extension, dash, and the Claude Code MCP server |
| `KXMD_AGENT_NAME` | Harness-specific (see below) | Name peers see; unique among online agents in the project, compared case-insensitively |
| `KXMD_AGENT_PURPOSE` | Harness-specific (see below) | One line peers use to decide what to send this agent |

| Harness | Default name | Default purpose | Token when `KXMD_AUTH_TOKEN` is unset |
|---|---|---|---|
| Pi extension | The Pi session name, else `pi-<pid>` | `General-purpose coding agent` | This project's saved project token only; never the admin token |
| Claude Code MCP server | `claude` from the plugin settings, else `claude-<pid>` | `Claude Code implementation and review agent` | This project's saved project token only; never the admin token |
| `kxmd peer` and `kxmd workflow` agent commands | `cli-<pid>` | `CLI agent client` | This project's saved project token only; never the admin token (`project_token_missing`, exit 2) |

A clean shutdown marks an identity offline. Reconnecting with the same project and name resumes its durable agent ID and rotates its agent key. If the Claude Code name is already online in the project, the MCP server registers once more as `<name>-<pid>`.

A cloud hub mode replaces this table's token lookup for every client, including agents. The token comes from that mode's key reference in `.kxmd/config.yaml` (`key.env`, then `key.op` via `op read`), then from the binding's `--token-env` or `--token-command`. It never comes from this machine's hub-env file, and it is not written to disk. `kxmd agent worker` copies it into the child process environment as `KXMD_AUTH_TOKEN`. Local mode uses `KXMD_AUTH_TOKEN`, then the local key reference, then the saved project token, and still never the admin token.

Also check plugin.json is valid JSON.

And configuration table cell might be very long. That's ok.

Look at harness table "never the admin token" - the new paragraph clarifies cloud. Good.

Plugin README add one sentence under which token.

## Claude Code plugin settings

The plugin asks for `server_url`, `auth_token`, `agent_name`, `agent_purpose` and `project` when you install it, and passes them to its MCP server as `KXMD_SERVER_URL`, `KXMD_AUTH_TOKEN`, `KXMD_AGENT_NAME`, `KXMD_AGENT_PURPOSE` and `KXMD_PROJECT`. It also sets `KXMD_PROJECT_DIR` to the directory Claude Code started in. Change them with `/plugin configure kxmd@kxmd`. Every field, default and token rule is in [Claude Code plugin settings](config-reference.md#claude-code-plugin-settings) and the [plugin README](../../plugins/kxmd/README.md).

## Long-lived worker settings

`kxmd agent worker` starts a supervised headless Pi process and passes these to it. The command's flags (`--model`, `--tools`, `--session-isolation` and the rest) set the same values; see [`kxmd agent worker`](cli-reference.md#kxmd-agent). How to run workers safely is in [Pi workers](../guides/pi-workers.md).

| Variable | Default | Effect |
|---|---|---|
| `KXMD_AGENT_NAME`, `KXMD_PROJECT` | None; required | The worker's identity in the hub |
| `KXMD_PI_COMMAND` | `pi`, or `pi.cmd` on Windows | Pi executable when it is not on `PATH` |
| `KXMD_WORKER_MODEL` | Pi's default | Primary model selector. Must pass the Pi native-vendor brake, or the worker exits with `pi_native_impersonation_blocked` before Pi starts |
| `KXMD_WORKER_FALLBACK_MODELS` | None | Up to eight comma-separated selectors, tried in order after a final provider failure. Requires `KXMD_WORKER_MODEL`. Each must pass the same brake |
| `KXMD_WORKER_PROVIDER_RETRY_MS` | `60000` | Retry delay after a final provider failure with no unused fallback, `1000` to `3600000` |
| `KXMD_WORKER_TOOLS` | Pi's defaults | Allowlist of 1 to 64 comma-separated Pi tool names |
| `KXMD_WORKER_EXTENSION_PATHS` | Discovery | 1 to 16 extension files, separated by `:` (`;` on Windows); relative paths resolve inside `KXMD_WORKDIR` |
| `KXMD_WORKER_SKILL_PATHS` | Discovery | 1 to 16 skill files or directories, same separator and base |
| `KXMD_WORKER_CONTINUE` | `true` | Resume the active Pi session after a restart; `false` never resumes |
| `KXMD_WORKER_INITIAL_CONTINUE` | Same as `KXMD_WORKER_CONTINUE` | `false` starts this supervisor's first child fresh and still resumes later restarts |
| `KXMD_WORKER_SESSION_ISOLATION` | `off` | `workflow` gives each workflow run its own Pi session beside a stable default session |
| `KXMD_WORKER_MAX_RUN_SESSIONS` | `128` | Workflow-specific sessions kept per worker, `1` to `1024`; least recently used inactive ones are evicted |
| `KXMD_WORKER_TOOL_TIMEOUT_MS` | `1860000` (31 minutes) | Watchdog for one Pi tool call, `1000` to `86400000`; `0` disables it |
| `KXMD_WORKER_ACTIVATION_TIMEOUT_MS` | `60000` | Deadline for a delivered request to start a model turn, `1000` to `600000`; expiry restarts the child and keeps the request |
| `KXMD_WORKER_DRAIN_MS` | `15000` | Graceful shutdown wait before the child is killed |
| `KXMD_WORKER_MAX_RESTARTS` | Unlimited | Non-negative restart limit |
| `KXMD_WORKER_LOG_PATH` | `$KXMD_LOGS_DIR/kxmd-worker-<project>-<agent>-<id>.jsonl` | Structured supervisor lifecycle log |
| `KXMD_AGENT_LOG_PATH` | `$KXMD_LOGS_DIR/pi-agent-<project>-<agent>-<id>.log` | Captured Pi stdout and stderr. May contain model output; protect it |

Two rules matter for safety. Setting either resource-path variable turns off discovery for that category only, and the listed extensions and skills run with the worker's repository, network and model credentials, so review them like executable dependencies and never derive them from a webhook payload. The tool allowlist bounds tool names, not file paths: a worker that keeps `write`, `edit` or a shell tool can change any file its OS user can reach.

For example, a review-only worker that cannot edit the checkout:

```bash
export KXMD_WORKER_TOOLS="read,grep,find,ls,kxmd_list,kxmd_get,kxmd_reply"
kxmd agent worker --name reviewer --project <project> --model openrouter/qwen/qwen3.7-plus
```

<details><summary>PowerShell</summary>

```powershell
$env:KXMD_WORKER_TOOLS = "read,grep,find,ls,kxmd_list,kxmd_get,kxmd_reply"
kxmd agent worker --name reviewer --project <project> --model openrouter/qwen/qwen3.7-plus
```

</details>

## Runtime supervisor settings

The Runtime supervisor runs `kxmd run` workflows and syncs their summaries to the hub. See [Runtime sync](../operations/runtime-sync.md).

| Variable | Default | Effect |
|---|---|---|
| `KXMD_STATE_HOME` | macOS `~/Library/Application Support/KXMD`; Windows `%LOCALAPPDATA%\KXMD`; Linux `$XDG_STATE_HOME/kxmd`, else `~/.local/state/kxmd` | User state root: Runtime event stores, supervisor token, `hub-env.json`, `hub-binding.json`, `update.yaml`. Must be absolute (`local_state_root_not_absolute`) |
| `KXMD_RUNTIME_SYNC_INTERVAL_MS` | `10000` | How often the supervisor heartbeats and pushes its outbox, clamped to `250` through `60000` |
| `KXMD_RUNTIME_STOP_GRACE_MS` | `30000` | How long a stopping supervisor waits for open drives, `0` to `600000`; an invalid value warns and uses the default |

## Studio and Python control-plane settings

The MG1 Python service is additive: these values do not redirect the Node hub
or Runtime from SQLite. Requests cannot override its database host, database,
role, Temporal target, or namespace.

| Variable | Default | Effect |
|---|---|---|
| `KXMD_CONTROL_URL` | Unset | Python control API base URL used by Studio's `GET /api/control/account` relay. The relay returns `control_unconfigured` when absent, and aborts a nonresponding upstream after three seconds with `control_unreachable` |
| `KXMD_DB_PASSWORD` | None; required | PostgreSQL password for the fixed `kxmd` role. Keep it in the deployment secret manager |
| `KXMD_POSTGRES_HOST` | `127.0.0.1` | PostgreSQL host selected by the service deployment, including an operator-owned tunnel |
| `KXMD_POSTGRES_PORT` | `5432` | PostgreSQL port, from 1 through 65535 |
| `KXMD_DATABASE` | `kxmd` | Fixed database assertion. Any other value refuses startup-time account resolution |
| `KXMD_DB_USER` | `kxmd` | Fixed PostgreSQL role assertion. Any other value is refused |
| `KXMD_TEMPORAL_TARGET` | `127.0.0.1:7233` | Temporal endpoint selected by the service deployment |
| `KXMD_TEMPORAL_NAMESPACE` | `kxmd` | Fixed Temporal namespace assertion. Any other value is refused |
| `KXMD_ARTIFACTS` | `/var/lib/kxmd/artifacts/kxmd` | Root for bounded per-tenant artifacts |
| `KXMD_AUTHENTIK_ISSUER` | None; required for authenticated routes | Exact token issuer |
| `KXMD_AUTHENTIK_AUDIENCE` | None; required for authenticated routes | Exact token audience |
| `KXMD_AUTHENTIK_JWKS_URL` | None; required for authenticated routes | JWKS endpoint used to verify RS256 user and runner tokens |

## CLI and session settings

| Variable | Default | Effect |
|---|---|---|
| `KXMD_USER_CONFIG_DIR` | `~/.config/kxmd` | User preferences, global roles and workflows, `session.token`, shell completions |
| `KXMD_USER_TELEMETRY_DIR` | `~/.config/kxmd/telemetry` | User telemetry directory |
| `KXMD_SESSION_TOKEN` | None | Session token whose tool policy limits the `kxmd_*` tools. When unset, the `session.token` file applies if present. An invalid or expired token blocks every tool |
| `KXMD_SESSION_BRIEF` | Picker on | `off` disables the Pi task and plan picker at session start; the status line still shows |
| `KXMD_WORKFLOW_ID` | None | Default definition for `kxmd workflow start`; required by `kxmd gate signal` and `kxmd gate github watch` for a hub run |
| `KXMD_WORKFLOW_SECRET`, `KXMD_WORKFLOW_SIGNAL_SECRET` | None | Start and callback secrets, used only when no active definition source is configured |
| `GITHUB_TOKEN`, `GH_TOKEN` | None | GitHub API token for `kxmd gate github watch` and `kxmd update` |
| `KXMD_IMPROVE_TARGET` | Inferred | `cli` or `project`; overrides the `target` label written on telemetry events. Nothing reads the label yet |
| `KXMD_SKIP_COMPLETION_PROMPT`, `KXMD_SKIP_GUIDE_SETUP_PROMPT` | Unset | Any value skips the interactive `kxmd init` prompts for shell completion and workflow-catalog setup |
| `KXMD_OPENROUTER_MODELS_URL` | OpenRouter's public model list | Catalog URL for `kxmd models inventory-refresh`; `OPENROUTER_API_KEY` is sent when set |
| `KXMD_BIN` | `kxmd` | CLI the Pi `/kxmd memory` command runs |
| `NO_COLOR`, `KXMD_TUI_NO_COLOR` | Unset | Any value turns off color in `kxmd dash` and the terminal panels |
| `KXMD_PICK_SELECT` | Unset | Answers an interactive role picker with an index or ID, for scripts |
| `KXMD_DAEMON` | Unset | `1` or `true` stops structured loggers from echoing to stdout |
| `KXMD_ENTRY` | The running script | Entry point `kxmd completion install` resolves the CLI directory from |
| `KXMD_SESSION_ID` | Unset | Session ID stamped on gate command result envelopes |

## Browser automation

Playwright testing and verification use Obscura. Steel is for remote and hosted browsing, human takeover, MFA, and the live session viewer. `resolveBrowserCdpEndpoint()` in `plugins/kxmd/src/browser.ts` returns the CDP URL. `resolveBrowserCdpConnect()` returns that URL and the handshake headers, and `connectBrowserOverCdp()` passes them to `chromium.connectOverCDP`. `node scripts/obscura.mjs` downloads pinned Obscura v0.2.3 and serves it. Steel needs `kxmd` 0.7.135 or newer. See [Browser automation](../guides/browser-automation.md) and [ADR-0007](../adr/ADR-0007-steel-caddy-authentik.md).

| Variable | Default | Effect |
|---|---|---|
| `KXMD_BROWSER` | `obscura` | `obscura` selects the Obscura CDP URL and sends no Steel headers. `steel` selects `/v1/devtools` plus `Authorization` and requires a session id. Any other value throws |
| `OBSCURA_CDP_URL` | `http://127.0.0.1:${OBSCURA_PORT:-9222}` | CDP URL passed to `chromium.connectOverCDP()`. When set, it wins over `OBSCURA_PORT` for that URL |
| `OBSCURA_PORT` | `9222` | TCP port for `obscura serve`. Used in the default CDP URL when `OBSCURA_CDP_URL` is unset. The launcher refuses to start when this port disagrees with the port in `OBSCURA_CDP_URL` |
| `STEEL_API_URL` | `https://steel.kontextmind.com` | Base URL of the Steel API. `steel.theneuro.me` is an alias of that server |
| `STEEL_UI_URL` | `$STEEL_API_URL/ui` | Base URL of the Steel session viewer |
| `STEEL_AUTH_HEADER` | unset | Full `Authorization` value. First among the Steel auth variables |
| `STEEL_AUTH_BASIC` | unset | `base64(user:token)`, with or without a leading `Basic` prefix. Sent as `Authorization: Basic` |
| `STEEL_AUTH_USER` | unset | Authentik username `svc-steel`. Used with `STEEL_AUTH_TOKEN`. An incomplete pair fails closed |
| `STEEL_AUTH_TOKEN` | unset | Authentik app password. Used with `STEEL_AUTH_USER` |
| `STEEL_API_KEY` | unset | Deprecated. Steel and Caddy do not enforce it. The three variables above override it. The library warns once |
| `USE_PASS_CLI` | enabled | Set to `false` to skip the legacy `STEEL_API_KEY` lookup. That lookup does not authenticate |

`STEEL_AUTH_HEADER`, then `STEEL_AUTH_BASIC`, then `STEEL_AUTH_USER` with `STEEL_AUTH_TOKEN`, override `STEEL_API_KEY`. Load field `basic_auth` from 1Password vault `kontextmind`, item `Steel (svc-steel)`, with `op read` into `STEEL_AUTH_BASIC`. Do not write the value to disk. The CDP path is `/v1/devtools` with an `Authorization` header. Sessions return `websocketUrl` `wss://steel.kontextmind.com/`.

Obscura's own `OBSCURA_TIMEZONE` (default `Europe/Berlin`) and `OBSCURA_CDP_TOKEN` (required only for a non-loopback bind) are read by the Obscura process, not by KXMD.

## Internal variables

KXMD sets these for its own child processes. Do not set them yourself.

| Variable | Set by | Purpose |
|---|---|---|
| `KXMD_PROJECT_DIR` | Claude Code plugin (`.mcp.json`) | Directory Claude Code started in; decides the default project and whether this is a KXMD project |
| `KXMD_ATTEMPT_TOKEN` | Runtime attempt dispatch | Attempt-scoped tool policy; `kxmd_promote` needs an explicit grant in it |
| `KXMD_WORKER_IDENTITY_KEY`, `KXMD_WORKER_GENERATION`, `KXMD_WORKER_CHILD_INCARCATION` | Worker supervisor | Binds the Pi child to its supervisor generation and incarnation |
| `KXMD_WORKER_SESSION_SCOPE` | Worker supervisor | `default`, `legacy` or `workflow:<run-id>`: the session scope the child may serve |
| `KXMD_USER_STATE_DIR`, `KXMD_STATE_ROOT` | None (legacy aliases) | Read only by the local snapshot reader when `KXMD_STATE_HOME` is unset; use `KXMD_STATE_HOME` |

## Maintainer critic script

`scripts/native-critic.mjs`, a maintainer tool in the KXMD repository, runs a read-only Claude or Codex review, saves the result as a JSON artifact, and posts a notice through the hub. It reads two variables of its own. Neither is part of the shipped CLI.

| Variable | Default | Effect |
|---|---|---|
| `KXMD_CRITIC_DIR` | `.kxmd/assets/critic-reviews` in the current directory | Where the review artifact is written, with `0600` permissions |
| `KXMD_REVIEW_TARGET` | The critic's own agent ID | Online agent, by name or ID, that receives the `review completed` notice |

The notice is transport only: it is not approval or hub peer-reply evidence.

## Protocol limits

The hub and its clients enforce these fixed values. None of them is configurable except where the table names a variable.

### Messages and transport

| Limit | Value |
|---|---|
| Message content | 32,000 characters |
| HTTP request body | 256 KiB (`payload_too_large`) |
| Request lifetime (`ttlMs`) | 1 second to 7 days; default 24 hours (`KXMD_MESSAGE_TTL_MS`) |
| Terminal message retention | 7 days (`KXMD_MESSAGE_RETENTION_MS`) |
| Hop limit (`maxHops`) | Default 5, at most 20 |
| Idempotency key, correlation ID | 128 characters each |
| Agent name, purpose, project, host label | 64, 256, 128 and 64 characters |
| Rate limit | 600 requests per 60 seconds per agent or address (`KXMD_RATE_LIMIT_*`) |

### Presence, waits and timeouts

| Limit | Value |
|---|---|
| Agent heartbeat interval | 10 seconds |
| Agent stale threshold (presence lease) | 30 seconds |
| SSE heartbeat | 15 seconds |
| Client request timeout | 15 seconds |
| `kxmd_await` wait | 60 seconds, default and maximum |
| `kxmd_fanout` local wait (`timeoutMs`) | 100 ms to 30 minutes; default 30 minutes |
| Workflow signal wait | 1 second to 30 days; default 24 hours |
| Fenced lease TTL | 5 seconds to 10 minutes; default 5 minutes |
| Runtime sync batch | 100 events |

### Workflows and context

| Limit | Value |
|---|---|
| Evidence per checkpoint or wait | 64 keys; each key 128 characters, each value 1,000 characters |
| Evidence references | 32 requirements; 1 to 16 message IDs each |
| Checkpoint or wait summary | 4,000 characters |
| Journal entry | Summary 1,000 characters, details 8,000, 32 evidence strings, 16 related entries |
| Context task, role | 2,000 and 64 characters |
| Context budget (`budgetTokens`) | 512 to 200,000; default by role, 32,000 for an unknown role |
| Recall results | 1 to 100; default 25 |
| Finished hub workflow runs and their journal | Purged 7 days after they finish; not configurable. Exported retrospectives remain |

Limits on webhook workflow definitions are in [Workflow definitions](workflow-definitions.md#limits).

### Timeouts, retries and idempotency

`ttlMs` bounds how long a request stays valid, including time queued behind other work. `kxmd_fanout.timeoutMs` bounds only how long the caller waits. A local wait that ends first returns `status: pending` with the durable `messageId`; it does not cancel the request. Normally omit `ttlMs` for model work.

An automated sender should set a stable `idempotencyKey`, so an exact retry returns the original message instead of a duplicate. Reusing a key with different content fails with `idempotency_conflict`. While a request is pending, check it with `kxmd_get` or repeat the exact call; do not mint a new key. `kxmd_fanout` derives each target's key from `idempotencyKeyPrefix`, the correlation ID and the target name.

Correlation IDs and idempotency keys never prove where evidence came from. For a peer-reply requirement, pass `workflowContext` and cite the replies in `evidenceRefs`; see [Peer provenance and quorum gates](../guides/provenance-gates.md).

When a Pi peer's final response exceeds 32,000 characters, the extension replies with a truncated response and a note instead of leaving the request pending. The full output may remain in that peer's Pi session or `pi-agent-*.log`.

## Delivery modes

A request's `delivery` tells the receiving harness when to handle it.

| Mode | Use it when | Effect |
|---|---|---|
| `followUp` | Normal delegation; the default | Handled after the receiver's current work settles |
| `steer` | An active blocker needs a course change | Delivered at the receiver's next decision boundary |
| `nextTurn` | Context that should not interrupt | Stored with the message. The Pi extension handles it like `followUp`; the Claude MCP server passes it on as `delivery` metadata |

Webhook workflow definitions accept only `followUp` and `steer`, and `kxmd_fanout` always sends `followUp`.

## Related

- [Configuration file reference](config-reference.md): every `.kxmd` file and `kxmd.config.v1` key
- [CLI reference](cli-reference.md): every command and flag
- [Agent tools](tools.md): the `kxmd_*` tools and their parameters
- [Hub HTTP API](http-api.md): routes, credentials and error codes
- [Trust model](../concepts/trust-model.md): which credential reaches what
- [Nous providers](../guides/nous-providers.md): opt-in Nous model providers for Pi
