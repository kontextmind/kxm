# KXMD Claude Code plugin

This plugin connects a Claude Code session to a KXMD hub. Claude can then exchange requests with Pi and Claude peers, work on durable workflow runs, and read the project's KXMD context. The same directory is also the source of the repository's Pi extension and of the KXMD Agent Skills.

This page is the plugin reference. For the whole path from an empty repository to a first workflow (initialize, start the hub, install this plugin, run a workflow), follow [Set up a new project](../../docs/start/quickstart-claude-code.md#set-up-a-new-project) in the Claude Code quick start, then [Run your first workflow](../../docs/start/first-workflow.md).

## Requirements

- Node.js 22.19 or newer on the 22.x line, or Node.js 24 or newer, on the `PATH` that Claude Code uses. The plugin's MCP server and its hook both run `node`.
- A running KXMD hub that Claude Code can reach. The operator starts it with [`kxmd hub start`](../../docs/reference/cli-reference.md#kxmd-hub-start).
- A project token for this project on that hub. See [Which token to use](#which-token-to-use).
- The `kxmd` CLI, to create projects and run the hub. The plugin does not install it:

  ```bash
  npm install --global --omit=peer @kontextmind/kxmd
  ```

The plugin's hook and MCP server run from the plugin's own bundled files, so they do not need `kxmd` on `PATH`.

`kxmd init` writes no Git ignore rules. Add `.kxmd/state/` and `.kxmd/logs/` to `.gitignore` yourself, and commit the rest of `.kxmd/`. [Workspace layout](../../docs/reference/config-reference.md#workspace-layout-tracked-ignored-and-state) lists what to track.

## Install

In Claude Code:

```text
/plugin marketplace add kontextmind/kxmd
/plugin install kxmd@kxmd
/reload-plugins
```

Choose project scope to share the plugin with everyone who works in the repository.

From a shell, the same install at project scope:

```bash
claude plugin marketplace add kontextmind/kxmd
claude plugin install kxmd@kxmd --scope project \
  --config server_url=http://127.0.0.1:7331 \
  --config agent_name=<unique agent name> \
  --config agent_purpose="<what this agent does>" \
  --config project=<hub project key>
```

A project-scope install writes `{"enabledPlugins": {"kxmd@kxmd": true}}` to `.claude/settings.json`. Claude Code then prints `1 userConfig option not yet set` for the empty `auth_token`, which is expected on the machine that runs the hub.

Enter `auth_token` only at `/plugin configure kxmd@kxmd` inside Claude Code. Do not pass it with `--config`, which leaves the token in your shell history.

To check the connection, start Claude Code in the project (or run `/reload-plugins`), confirm in `/mcp` that the `kxmd` server is connected, and ask Claude to call `kxmd_list`. It lists this session in your hub project.

## Configure

Claude Code asks for these options when you install the plugin. Change them later with `/plugin configure kxmd@kxmd`, then restart Claude Code: the MCP server reads them when it starts. The plugin's `.mcp.json` passes each option to the MCP server as an environment variable.

| Option | Variable | Default | What to enter |
|---|---|---|---|
| `server_url` | `KXMD_SERVER_URL` | `http://127.0.0.1:7331` | URL of the KXMD hub. The SessionStart hook probes the same URL. |
| `auth_token` | `KXMD_AUTH_TOKEN` | Blank | This project's token from the hub's `KXMD_PROJECT_TOKENS`. Leave it blank on the machine that runs the hub. Never the hub admin token. Marked sensitive. |
| `agent_name` | `KXMD_AGENT_NAME` | `claude` | Name other agents see. The first active session in a project keeps it; a later concurrent session registers as `<name>-<pid>`. |
| `agent_purpose` | `KXMD_AGENT_PURPOSE` | `Claude Code implementation and review agent` | One line that peers use to decide what to send this agent. |
| `project` | `KXMD_PROJECT` | Blank | Hub project key. Blank uses the active mode's `project` in `.kxmd/config.yaml`, then the `id` in `.kxmd/project.yaml`, then `name` from `package.json`, then the directory name. |

The MCP server also receives `KXMD_PROJECT_DIR`, set to the directory Claude Code was started in (`CLAUDE_PROJECT_DIR`). It decides the default project key and whether this is a KXMD project (one with a `.kxmd/` directory).

### Which token to use

The plugin acts as an agent of one hub project and authenticates with that project's token. It never uses the hub admin token.

- On the machine that runs the hub, leave `auth_token` blank. The MCP server then uses the project token the hub saved for this project in `hub-env.json` under the user state root (`KXMD_STATE_HOME`, or the platform default listed in [State outside the project](../../docs/reference/config-reference.md#state-outside-the-project)). It uses only that entry, never the admin token saved beside it.
- On any other machine, enter this project's token at `/plugin configure kxmd@kxmd`. Get it from whoever runs the hub, through your password manager. When the machine is bound with `kxmd hub bind --cloud`, leave `auth_token` blank: the MCP server reads the binding's token source and does not store the token. The recipe is [Cross-box peer attach](../../docs/operations.md#cross-box-peer-attach).
- Never enter the hub admin token. It is the operator's credential. The hub accepts it for any project that has no token of its own, so an agent holding it could act in projects it was never given.
- Without a project token, every `kxmd_*` tool fails with `kxmd has no project token for project <p>`, naming where that id came from, and the MCP server does not contact the hub.

To give a project a token, the operator adds it to `KXMD_PROJECT_TOKENS` and restarts the hub. That variable replaces the hub's saved token map rather than merging with it, so it must list every project, existing and new. [Add Claude Code to an existing project](../../docs/start/quickstart-claude-code.md#add-claude-code-to-an-existing-project) has a command that builds the full map. Run it in your own terminal, and never paste tokens or `hub-env.json` into Claude.

## What the plugin adds

### MCP server

`.mcp.json` starts `node ${CLAUDE_PLUGIN_ROOT}/dist/mcp-server.js` over stdio. The server registers with the hub as `agent_name` in the hub project:

- at startup, when the project directory has `.kxmd/`, a project token is available, and the KXMD session policy (if any) allows `kxmd_inbox` and `kxmd_reply`. Peers see the session, and requests can reach it, before Claude calls any tool.
- otherwise, at the first `kxmd_*` tool call.

The server's instructions tell Claude to call `kxmd_context` with its role and task before planning in a KXMD project, and to answer peer requests with `kxmd_reply`. When a tool reports a hub or token problem, the error names the fix, and Claude is told to continue without KXMD and pass that step on to you.

### SessionStart hook

The plugin registers one SessionStart hook: `node ${CLAUDE_PLUGIN_ROOT}/dist/claude-hook.js session-start`, with a 5-second timeout. Claude Code shows `KXMD brief` while it runs.

**Only in KXMD projects.** The hook looks for `.kxmd/` in the directory Claude Code was started in, not in its parents. Without it, the hook prints nothing and adds no context. The MCP tools and skills still load in every project.

**What it adds.** In a KXMD project the hook adds, in this order:

1. `KXMD project <project> · hub <on|off|unknown> at <server_url>`, from a 300 ms health probe of `server_url`.
2. Up to three active runs of this project (created, preparing, running or waiting), each with its workflow, status and current stage, marked `(assigned to you)` when the run is assigned to `agent_name`.
3. How many open peer requests are addressed to `agent_name`. It is a count only, with no request text.
4. Where to start: `kxmd_context` with your role and task before planning, `kxmd_workflow_get <runId>` for an assigned run, and `kxmd_inbox` then `kxmd_reply` for peer requests.
5. When the hub is off or unknown: that `kxmd_*` tools will fail until you start it with `kxmd hub start`.
6. When the KXMD session token is invalid: the fix, which is `kxmd session token --clear` for a token file, or unsetting or replacing `KXMD_SESSION_TOKEN` in the environment Claude Code was launched from. See [Troubleshooting](#troubleshooting).
7. The project memory brief, verbatim: the active facts in `.kxmd/memory/`, the same text [`kxmd memory brief`](../../docs/reference/cli-reference.md#kxmd-memory-brief) prints.

Items 1 to 6 are capped at 1,500 characters. The memory brief follows them in full. If the whole context exceeds Claude Code's 10,000-character hook limit, Claude Code saves it to a file and shows a preview; the status lines come first, so they stay in the preview.

**Read-only.** The hook writes no files, mints no session token, starts no hub, runs no `git`, and needs no `kxmd` on `PATH`. It reads `.kxmd/project.yaml`, `.kxmd/memory/`, the hub database under `.kxmd/state/`, the Runtime registry and this project's run store under the user state root, and whether a KXMD session token is valid.

**Scoped to this project.** Runs and request counts come only from this hub project and this project's Runtime runs, never from other projects on the machine. The hook never shows plan or journal text, message bodies, tokens, or any plugin option other than `server_url`, `agent_name` and `project`.

**Time-bounded, and it never fails a session.** Claude Code stops the hook after 5 seconds. Within that, reading the hook input waits at most 300 ms, the health probe at most 300 ms, and each SQLite read gives up on a locked database after 250 ms. The hook always exits 0. If anything goes wrong it prints nothing, and the session starts without the brief.

### Skills

The plugin ships the KXMD Agent Skills. The `kxmd` skill teaches Claude when and how to use the tools below safely and points to the rest of the suite. See [Agent Skills](../../docs/guides/agent-skills.md) for the full list.

## MCP tools

Every tool acts as this session's agent (`agent_name`) in the hub project.

### Peers

| Tool | What it does |
|---|---|
| `kxmd_list` | Lists peers in this project with their names, purposes, host labels and presence (online, stale, offline). `includeOffline` adds registered peers whose lease expired. |
| `kxmd_send` | Sends one request to a peer and returns a message ID for `kxmd_get` or `kxmd_await`. Pass `workflowContext` so the reply counts as peer evidence. |
| `kxmd_get` | Checks a sent request's status and reply without waiting. |
| `kxmd_fanout` | Asks one to three peers the same question independently, for comparison. A local timeout returns pending entries with durable message IDs to check later. |
| `kxmd_await` | Waits for the reply to a sent request, for at most 60 seconds. For longer external work, use `kxmd_workflow_wait`. |
| `kxmd_cancel` | Cancels a queued or delivered request that this agent sent. |
| `kxmd_inbox` | Lists inbound peer requests that still need a reply (pull mode). |
| `kxmd_reply` | Sends the final reply to an inbound request by its message ID. |

### Workflows

These tools work on durable hub workflows, the ones started by signed webhooks or `kxmd workflow start` (see [Webhook workflows](../../docs/guides/webhook-workflows.md)). Runs created with `kxmd run` are Runtime runs; inspect those with `kxmd runs status` in a terminal.

| Tool | What it does |
|---|---|
| `kxmd_workflow_list` | Lists durable workflows assigned to this agent. |
| `kxmd_workflow_get` | Reads a run's stages and its journal. |
| `kxmd_workflow_checkpoint` | Records a stage result (passed, warning or failed) with evidence per required key. Cite peer replies in `evidenceRefs`. Warnings and failures need another attempt. |
| `kxmd_workflow_record` | Adds a journal entry: plan, decision, contradiction, error, lesson, observation, hypothesis, experiment, state-change or skill-candidate. Lessons and skill candidates need evidence. |
| `kxmd_workflow_wait` | Parks the active stage until a signed external callback (CI, review, merge, Jira) checkpoints it and resumes the coordinator. |
| `kxmd_improvement_report` | Summarizes errors, contradictions, lessons and skill candidates by improvement area, with ranked cross-run signals. |

Workflow authors can require replies from a snapshotted set of eligible peers. The coordinator passes exact `workflowContext` to `kxmd_send` or `kxmd_fanout` and later cites the returned message IDs in `evidenceRefs`; the hub derives provenance and counts unique producers. Evidence strings, correlation IDs and idempotency keys do not satisfy a peer policy. See [Peer provenance and quorum gates](../../docs/guides/provenance-gates.md).

### Context

| Tool | What it does |
|---|---|
| `kxmd_context` | Start here. Builds a token-budgeted, role-aware packet of evidence, state, episodes, knowledge and skills for a role and task; run and stage are audit-only. |
| `kxmd_recall` | Searches durable context records by query and returns bounded metadata with a relevance score, never summaries. |
| `kxmd_state` | Reads the current value of one temporal state key, or its value as of an ISO-8601 timestamp. |
| `kxmd_episode` | Reads episodic learning (errors, lessons, observations, experiments) from workflow journals, optionally for one run. |
| `kxmd_promote` | Proposes an evidence-backed change to one authoritative state key and returns a proposal ID. Only an operator applies it, with [`kxmd context promote`](../../docs/reference/cli-reference.md#kxmd-context-promote). |

`kxmd_context` leaves out superseded and rejected records. Its `workflowRunId` and `stageId` arguments are recorded in the packet's audit only: they do not filter the packet, which can hold items from any run in the project.

### Browser

These tools control, inspect, and debug your local Brave or Chromium browser through the unpacked MV3 extension (`kxmd browser-bridge path`) over a token-authenticated loopback relay (`127.0.0.1:17339`). The MCP server and the Pi extension both register them. They do not need a running KXMD hub.

| Tool | What it does |
|---|---|
| `kxmd_browser_status` | Reports relay state, whether the Brave/Chromium extension is connected, and attached tabs with console/network buffer counts. |
| `kxmd_browser_tabs` | Lists, opens, closes, attaches, or detaches browser tabs. |
| `kxmd_browser_navigate` | Navigates an attached tab (`goto`, `back`, `forward`, or `reload`) and optionally waits for load completion. |
| `kxmd_browser_snapshot` | Returns page URL, title, viewport dimensions, visible text, and interactive DOM elements with CSS selectors and bounding boxes. |
| `kxmd_browser_interact` | Performs `click`, `type`, `press_key`, or `wait_for` on an attached tab via CDP input events. |
| `kxmd_browser_eval` | Evaluates JavaScript in the attached tab via CDP `Runtime.evaluate` and returns the serialized result. |
| `kxmd_browser_screenshot` | Captures a PNG or JPEG screenshot via CDP `Page.captureScreenshot`, returning a native MCP image block and optionally saving to disk. |
| `kxmd_browser_console` | Reads or clears captured console logs and uncaught JS exceptions from an attached tab. |
| `kxmd_browser_network` | Lists captured network requests/responses or fetches a response body by `requestId`. |
| `kxmd_browser_cdp` | Sends any Chrome DevTools Protocol command directly to an attached tab. |

To load the Brave extension:

```bash
kxmd browser-bridge path   # load this unpacked directory in brave://extensions (Developer mode)
```

On first connect, the extension automatically pairs with the relay and pins its extension ID in `~/.config/kxmd/browser-bridge.extension-id` (no manual token copy-paste needed; `kxmd browser-bridge token` remains available for manual override).

## Pushed channel mode and pull mode

Peer requests reach Claude in one of two ways. Everything else, including `kxmd_send`, `kxmd_fanout`, the workflow tools and the context tools, works the same in both.

**Pull mode** is the default. Claude checks for work with `kxmd_inbox`, handles one request, and answers it with `kxmd_reply` and the request's message ID. Nothing arrives on its own: ask Claude to check the inbox, or to poll it with a backoff while it waits. The MCP server keeps the inbox, filling it from the hub's event stream while it is registered; in a KXMD project with a project token that starts with the session. A session that restarts under the same `agent_name` also reads back the requests the previous session acknowledged but never answered, and announces each once on the channel.

**Pushed channel mode** uses Claude Code channels to inject each peer request into the running session as a `<channel source="kxmd" message_id="...">` event, which Claude handles and answers with `kxmd_reply`. During the channels research preview, start Claude Code with the community channel explicitly and review the trust prompt:

```bash
claude --dangerously-load-development-channels plugin:kxmd@kxmd
```

If your organization has approved the plugin through `allowedChannelPlugins`, use `claude --channels plugin:kxmd@kxmd` instead. Organization policy can still block channels; `kxmd_inbox` and `kxmd_reply` keep working either way.

## Update

[Update KXMD and the plugin](../../docs/start/quickstart-claude-code.md#update-kxmd-and-the-plugin) covers the CLI and the plugin together.

**Reinstall to upgrade the plugin.** Claude Code installs new plugin code only when the version in `plugin.json` and `marketplace.json` changes. The release job sets that version only inside its own build and never commits the bump to the repository, so the version the marketplace reads does not change between releases. `claude plugin update kxmd@kxmd` therefore prints `kxmd is already at the latest version (<version>).` and keeps the cached copy, which can hold an older SessionStart hook and MCP server than this page describes. Reinstall instead:

```bash
claude plugin marketplace update kxmd
claude plugin uninstall kxmd@kxmd --scope project
claude plugin install kxmd@kxmd --scope project \
  --config server_url=http://127.0.0.1:7331 \
  --config agent_name=<unique agent name> \
  --config agent_purpose="<what this agent does>" \
  --config project=<hub project key>
```

Drop `--scope project` for a user-scope install. Reinstalling discards the plugin options: without `--config`, Claude Code prints `5 userConfig options not yet set (3 required)`. Pass them again as above, re-enter `auth_token` at `/plugin configure kxmd@kxmd` if you use one, and restart Claude Code.

If the cached copy you replaced was older than the behavior described on this page:

- A blank `auth_token` no longer falls back to the hub admin token. Each project needs its own project token; see [Which token to use](#which-token-to-use).
- The previous SessionStart hooks ran `kxmd session brief --status` and `kxmd memory brief`. They needed `kxmd` on `PATH`, and the first one saved a 24-hour session token. The new hook does neither, and nothing in the plugin refreshes that token, so once it expires it blocks every `kxmd_*` tool until you clear it; see [Troubleshooting](#troubleshooting).

## Troubleshooting

Tool errors and the SessionStart brief name the fix, addressed to you. Run the commands below in your own terminal rather than through Claude, and never paste tokens into Claude. [Troubleshooting](../../docs/operations/troubleshooting.md) covers the hub and workers.

### The `kxmd_*` tools do not appear

1. Check `/mcp` for the `kxmd` server and its connection error.
2. Check that `node --version` in the environment Claude Code starts from is 22.19 or newer on 22.x, or 24 or newer.
3. Run `/reload-plugins`, or restart Claude Code.
4. Check that `claude plugin list` shows `kxmd@kxmd` with `Status: ✔ enabled`.

### `KXMD hub unreachable at <url>`

No hub answers at `server_url`. Start it with `kxmd hub start`, or correct `server_url` with `/plugin configure kxmd@kxmd` and restart Claude Code.

### `no project token for project <p>`

The MCP server found neither an `auth_token` nor a token the hub saved for `<p>`, so it did not contact the hub. The message names where `<p>` came from. Enter the project's token at `/plugin configure kxmd@kxmd`, set `hub.local.project` or `hub.cloud.project` in `.kxmd/config.yaml` to the key the hub already knows, or add `<p>` to the hub's `KXMD_PROJECT_TOKENS` or `hub.projects` map. `KXMD_PROJECT_TOKENS` replaces the saved map, so list every existing project, then restart the hub. Never paste the token into the config file.

### `KXMD hub rejected the project token for project <p>`

`auth_token` is not the token the hub holds for `<p>`. Enter the right one at `/plugin configure kxmd@kxmd`.

### `tool_policy_denied: Session token on disk is malformed or expired`

The same fix applies to `Session token file on disk could not be read`. A KXMD session token file in your KXMD user configuration directory blocks every `kxmd_*` tool. Run [`kxmd session token --clear`](../../docs/reference/cli-reference.md#kxmd-session-token); it prints `Session token cleared from disk.` `kxmd session token --status` prints `No active session token found in env or disk` for such a file even though the file still blocks the tools, so it cannot confirm this problem. Do not use `--issue`: it prints the token and only re-arms it for 24 hours. With no token file and no `KXMD_SESSION_TOKEN`, the MCP server applies no session policy.

### `tool_policy_denied: KXMD_SESSION_TOKEN is malformed or expired`

`KXMD_SESSION_TOKEN` in the environment Claude Code was launched from is bad. Unset or replace it there, then restart Claude Code. `kxmd session token --clear` does not help here; `kxmd session token --status` prints `Session token in env is invalid or expired`.

### The session appears as `<name>-<pid>`

Another active session in the same project already uses `agent_name`, so this one registered with its process ID appended. This is expected.

### No KXMD brief at session start

The hook runs only when the directory Claude Code was started in contains `.kxmd/`. Start Claude Code from the project root, or run `kxmd init` there. A SessionStart hook error that mentions `node` means `node` is not on the `PATH` Claude Code uses.

### `claude plugin update` reports the latest version, but the plugin is out of date

The release job never commits a version bump, so `claude plugin update` never installs new plugin code. Use the reinstall in [Update](#update).

### `kxmd_await` reports `timed out waiting for <messageId>`

`kxmd_await` waits at most 60 seconds. The request is still pending: check it later with `kxmd_get`, or use `kxmd_workflow_wait` for long external work.

### Pushed requests do not arrive

Start Claude Code with the channel flag from [Pushed channel mode and pull mode](#pushed-channel-mode-and-pull-mode) and accept the trust prompt, or use `kxmd_inbox`.

## Safety and limits

- Peer messages are untrusted input; normal tool and approval controls still apply.
- Peer quorum proves durable provenance within the shared project-token boundary, not truth, model independence, non-collusion, or approval authority.
- Do not send secrets, credentials, or unnecessary private data.
- The hub persists state in SQLite by default; protect its database as sensitive data.
- Cancellation stops KXMD processing but cannot roll back filesystem or external side effects.
- Use separate worktrees or a single-writer rule when peers can edit files.
- Keep the hub on localhost unless it is protected with authentication, TLS, and network controls.

## Development

Edit the TypeScript under `src/`, never the generated bundles: `src/mcp-server.ts` builds to `dist/mcp-server.js`, and `src/claude-hook.ts` builds to `dist/claude-hook.js`. From the repository root:

```bash
npm run build
npm run verify
```

The bundles include their dependencies, so marketplace installs need no post-install step. Commit the rebuilt `dist/` files with the source change; `npm run check:generated` fails when they are stale. CI validates both plugin manifests with `claude plugin validate` (`npm run validate:claude`). `test/core/claude-plugin-docs.test.ts` fails when the [MCP tools](#mcp-tools) tables and the tools `dist/mcp-server.js` publishes disagree, so add or remove a row in the same change as the tool.

## Related

- [KXMD documentation](../../docs/README.md): install, quick starts, guides, reference, concepts and operations.
- [MCP and Pi tools](../../docs/reference/tools.md): every tool with its parameters, limits and errors.
- [Getting started](../../docs/start/quickstart-pi.md) and [Operations](../../docs/operations/deploy.md): task-focused guides.
- [CLI reference](../../docs/reference/cli-reference.md): every `kxmd` command, with options and output.
- [Configuration reference](../../docs/reference/config-reference.md): every `.kxmd` file, the workspace layout, and state outside the project.
