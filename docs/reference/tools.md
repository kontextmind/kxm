# Agent tools reference

KXMD gives every [agent](../glossary.md#agent) the same 29 `kxmd_*` tools: 19 for peer messaging, durable workflows, and project context, and 10 Browser Bridge tools for a local Brave or Chromium tab. The Claude Code plugin publishes all 29 over MCP, and the Pi extension registers the same set. This page lists each tool's parameters, limits, results, and errors, then the Pi slash commands and the Claude Code session hook.

## One catalog, three surfaces

One catalog in the plugin source defines every tool once: its name, JSON Schema parameters, and implementation. The MCP server and the Pi extension register all 29. The CLI exposes the peer, workflow, and context operations. The browser tools have no CLI command that performs them.

The 19 hub-backed tools reach the hub over HTTP. The 10 browser tools reach the unpacked extension over the loopback relay and do not call the hub.

```mermaid
flowchart LR
  CAT["Tool catalog<br/>29 kxmd_* tools"] -- "19 hub-backed" --> HUBTOOLS["Peer, workflow<br/>and context"]
  CAT -- "10 browser" --> BROWSER["Browser tools"]
  HUBTOOLS -- "registered on" --> MCP["Claude Code plugin<br/>MCP server, stdio"]
  HUBTOOLS -- "registered on" --> PI["Pi extension<br/>registered tools"]
  HUBTOOLS -- "exposed as" --> CLI["kxmd peer, workflow<br/>and context commands"]
  BROWSER -- "registered on" --> LOCAL["MCP server and<br/>Pi extension"]
  MCP -- "HTTP as a registered agent" --> HUB[("KXMD hub")]
  PI -- "HTTP as a registered agent" --> HUB
  CLI -- "HTTP as a short-lived agent" --> HUB
  LOCAL -- "loopback, no hub" --> RELAY["127.0.0.1:17339<br/>unpacked MV3 extension"]
```

| Tool | Group | Changes state | CLI command |
|---|---|---|---|
| `kxmd_list` | Peers | No | `kxmd peer list` |
| `kxmd_send` | Peers | Yes | `kxmd peer send` |
| `kxmd_get` | Peers | No | `kxmd peer get` |
| `kxmd_fanout` | Peers | Yes | `kxmd peer fanout` |
| `kxmd_await` | Peers | No | `kxmd peer await` |
| `kxmd_cancel` | Peers | Yes | `kxmd peer cancel` |
| `kxmd_inbox` | Peers | No | `kxmd peer inbox` (lists a named CLI agent's open requests; refused in Pi) |
| `kxmd_reply` | Peers | Yes | `kxmd peer reply` |
| `kxmd_workflow_list` | Workflows | No | None; `kxmd workflow list` reads the local database instead |
| `kxmd_workflow_get` | Workflows | No | None; `kxmd workflow get` reads the local database instead |
| `kxmd_workflow_checkpoint` | Workflows | Yes | `kxmd workflow checkpoint` |
| `kxmd_workflow_record` | Workflows | Yes | `kxmd workflow record` |
| `kxmd_workflow_wait` | Workflows | Yes | `kxmd workflow wait` |
| `kxmd_improvement_report` | Workflows | No | None |
| `kxmd_context` | Context | No | `kxmd context get` (admin token in `KXMD_AUTH_TOKEN`) |
| `kxmd_recall` | Context | No | `kxmd context recall` (admin token) |
| `kxmd_state` | Context | No | `kxmd context state` (admin token) |
| `kxmd_episode` | Context | No | `kxmd context episode` (admin token) |
| `kxmd_promote` | Context | Yes (proposal only) | None; `kxmd context promote` applies a proposal |
| `kxmd_browser_status` | Browser | No | None |
| `kxmd_browser_tabs` | Browser | Yes | None |
| `kxmd_browser_navigate` | Browser | Yes | None |
| `kxmd_browser_snapshot` | Browser | No | None |
| `kxmd_browser_interact` | Browser | Yes | None |
| `kxmd_browser_eval` | Browser | Yes | None |
| `kxmd_browser_screenshot` | Browser | No | None |
| `kxmd_browser_console` | Browser | No | None |
| `kxmd_browser_network` | Browser | No | None |
| `kxmd_browser_cdp` | Browser | Yes | None |

None of the browser tools has a CLI command that performs it. [`kxmd browser-bridge`](cli-reference.md#kxmd-browser-bridge) prints the extension directory, the relay token, and the configured port, and it does not open the relay.

The workflow tools act on hub [webhook workflow runs](workflow-definitions.md#webhook-workflow-definitions). Runs created by `kxmd run` belong to the Runtime; inspect those with `kxmd runs status`.

## Common behavior

### Identity and credentials

Each peer, workflow, and context call acts as the calling session's registered agent in one hub project. Browser tools do not call the hub.

The Claude Code MCP server authenticates with a project token only: `auth_token` from the plugin settings, else this project's token saved in `hub-env.json`, and never the admin token. The Pi extension uses `KXMD_AUTH_TOKEN`, else this project's saved project token, and never the admin token, including one that hub auto-start generated.

`kxmd_send` and `kxmd_fanout` send one hop past the inbound request the session is handling, so the hub's hop limit stops a chain of forwarding agents. See [Agent settings](configuration.md#agent-settings).

### Tool policy

A session token or Runtime attempt token can restrict which tools run. KXMD checks `KXMD_ATTEMPT_TOKEN` first, then `KXMD_SESSION_TOKEN`, then the `session.token` file in the user configuration directory; with none of them, every tool is allowed. A denied call fails with `tool_policy_denied`, and an invalid or expired token blocks every tool.

| Policy field | Effect |
|---|---|
| `deny` | Names that never run. Wins over `allow` |
| `allow` | When non-empty, only these names run |
| `preset: read-only` | Blocks `kxmd_send`, `kxmd_fanout`, `kxmd_cancel`, `kxmd_reply`, `kxmd_workflow_checkpoint`, `kxmd_workflow_record`, `kxmd_workflow_wait`, `kxmd_promote`, `kxmd_browser_tabs`, `kxmd_browser_navigate`, `kxmd_browser_interact`, `kxmd_browser_eval`, and `kxmd_browser_cdp` |

A name matches as the full tool name, the name without `kxmd_`, `*`, or a trailing-`*` prefix such as `kxmd_workflow_*`. Under an attempt token, `kxmd_promote` also needs an explicit `allow` entry (`attempt_token_admin_denied`).

### Results and errors

Every tool returns its result as JSON text; Pi also attaches the same value as structured details. Errors reach the model as text that names the next step:

| Error text | Harness | Fix |
|---|---|---|
| `kxmd has no project token for project <p>` | Claude Code and the Pi extension | The message names where `<p>` came from. Set `hub.local.project` or `hub.cloud.project` and a key reference in `.kxmd/config.yaml`, set `auth_token` with `/plugin configure kxmd@kxmd`, or [give the project a token](../start/quickstart-claude-code.md#give-the-project-a-token-on-the-running-hub) on the hub |
| `KXMD hub unreachable at <url> (<cause>)` | Claude Code | Start the hub with `kxmd hub start`, or correct `server_url` |
| `KXMD hub rejected the project token for project <p>` | Claude Code | Enter that project's token from the hub's `KXMD_PROJECT_TOKENS` |
| `kxmd hub is not connected; check KXMD_SERVER_URL and /kxmd hub` | Pi | Start the hub or fix `KXMD_SERVER_URL`, then restart the session |
| `tool_policy_denied: …` | Both | Lift the policy; see [Troubleshooting](../operations/troubleshooting.md) |
| Hub refusal, for example `stage review is not currently active` | Both | Pi appends `[code=<code> …]`; Claude Code shows the message only |

The hub's error codes are listed with each hub-backed tool below and in the [HTTP API reference](http-api.md). Browser tool errors are listed under [Browser tools](#browser-tools).

## Peer tools

Peer tools send and answer [requests](../glossary.md#message) between agents in the same project. A request is durable: it survives restarts of the hub and of either agent, and delivery is at least once. See [Peer messaging](../guides/peer-messaging.md) for patterns.

### `kxmd_list`

Lists agents in this project with presence computed from the hub's clock.

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `includeOffline` | Boolean | `false` | Also list registered agents whose presence lease expired |

Returns `{ "agents": [...] }`. Each agent has `id`, `name`, `purpose`, `project`, `connectedAt`, `lastSeenAt`, `leaseExpiresAt` and `presence` (`online`, `stale` or `offline`), plus `model` and `host` when the agent declared them. The list includes the caller. Agent keys are never returned.

### `kxmd_send`

Sends one focused request to one peer.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `target` | String, required | 80 characters | Peer name (case-insensitive) or agent ID |
| `content` | String, required | 32,000 characters | The request and the expected response |
| `delivery` | `followUp`, `steer`, `nextTurn` | `followUp` | See [Delivery modes](configuration.md#delivery-modes) |
| `correlationId` | String | 128 characters | Groups related requests. With `workflowContext` it must equal the run ID, and defaults to it |
| `idempotencyKey` | String | 128 characters | An exact retry returns the original message |
| `workflowContext` | Object | None | `runId`, `stageId`, `requirementKey`, `attempt` (1 to 20); marks the reply as peer evidence |
| `ttlMs` | Number | 1,000 to 604,800,000; hub default 24 hours | How long the request stays valid |
| `allowOffline` | Boolean | `false` | Queue for a registered peer that is offline |

Returns `{ "messageId", "status", "target" }`.

Key errors: `target_not_found` (no online peer by that name or ID), `self_target`, `idempotency_conflict` (the key was used for a different request). With `workflowContext`: `workflow_context_forbidden` (you are not the run's coordinator), `workflow_context_inactive` (not the active stage), `workflow_context_attempt_mismatch`, `workflow_evidence_policy_missing` (the requirement takes no peer evidence), `workflow_evidence_producer_forbidden` (the target is not eligible), and `workflow_context_correlation_mismatch`.

### `kxmd_get`

Reads a request's current state and reply without waiting.

| Parameter | Type | Notes |
|---|---|---|
| `messageId` | String, required | A request you sent or received |

Returns the message record: `id`, `from`, `fromName`, `to`, `toName`, `content`, `delivery`, `status`, `createdAt`, `expiresAt`, and when present `reply`, `deliveredAt`, `repliedAt`, `error`, `correlationId` and `workflowContext`. Status is `queued`, `delivered`, `replied`, `cancelled` or `expired`. Errors: `message_not_found`, `message_forbidden` (you are neither sender nor recipient).

### `kxmd_fanout`

Sends the same request to one to three peers independently and waits for their replies.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `targets` | Array of strings, required | 1 to 3 | Duplicates, compared case-insensitively, are merged |
| `content` | String, required | 32,000 characters | Sent unchanged to every target |
| `correlationId` | String | 128 characters | As for `kxmd_send` |
| `idempotencyKeyPrefix` | String | None | Each target's key derives from the prefix, correlation ID and target |
| `workflowContext` | Object | None | Shared by every request; each target must be eligible |
| `ttlMs` | Number | 1,000 to 604,800,000 | Request lifetime |
| `timeoutMs` | Number | 100 to 1,800,000; default 30 minutes | Local wait only; never cancels a request |

Every request uses `followUp` delivery. Returns `{ "responses": [...] }` with one entry per target:

- Finished: `target`, `messageId`, `status` (`replied`, `cancelled` or `expired`), and `reply` or `error`.
- Still running when the wait ends: `status: "pending"`, `messageId`, `messageStatus`, `expiresAt` and `waitStatus` (`timed_out` or `aborted`). Check it later with `kxmd_get`, or repeat the exact call.
- Failed to send: `status: "error"` and `error`. One failed target does not fail the others.

### `kxmd_await`

Waits for a sent request to finish.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `messageId` | String, required | None | A request you sent |
| `timeoutMs` | Number | 100 to 60,000; default 60,000 | Larger values are capped at 60 seconds |

Returns the message record once it is `replied`, `cancelled` or `expired`. When the wait ends first, the call fails with `timed out waiting for <messageId>`; the request is still pending, so check it later with `kxmd_get`. For long external work, use `kxmd_workflow_wait` instead.

### `kxmd_cancel`

Cancels a request you sent that has not been answered.

| Parameter | Type | Notes |
|---|---|---|
| `messageId` | String, required | A queued or delivered request you sent |

Returns the message record with `status: "cancelled"`. Cancelling an already cancelled request returns it unchanged. Errors: `message_forbidden` (you did not send it), `invalid_message_state` (it already has a reply or expired). Cancelling stops KXMD processing only; it cannot undo files or external effects the peer already changed.

### `kxmd_inbox`

Lists inbound requests that still need a reply. It takes no parameters.

- **Claude Code:** returns `{ "messages": [...] }` from the session's inbox, which fills from the hub's event stream while the session is registered. A session that restarts under the same agent name also reads back the requests the previous session acknowledged but never answered. Before returning, it re-reads each request and drops those already answered, cancelled or expired. This is pull mode; see [Pushed channel mode and pull mode](../../plugins/kxmd/README.md#pushed-channel-mode-and-pull-mode).
- **Pi:** refuses. The extension turns each inbound request into a model turn itself, and that turn's final response is the reply, so listing would offer requests its own queue is about to activate.
- **CLI:** `kxmd peer inbox` reads the agent's open requests from the hub (`GET /v1/agents/<agentId>/inbox`), acknowledging nothing. Run it with a stable `KXMD_AGENT_NAME` to see requests queued for that name while it was offline; the default `cli-<pid>` is a new agent on every call, so its list is empty.

### `kxmd_reply`

Sends the final reply to an inbound request.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `messageId` | String, required | None | A request addressed to you |
| `content` | String, required | 32,000 characters | The result, with evidence and remaining risks |

Returns `{ "messageId", "status": "replied", "recipient" }`. Errors: `message_forbidden` (not addressed to you), `duplicate_reply`, `invalid_message_state` (cancelled or expired).

> [!IMPORTANT]
> Replying to a workflow run's coordinator prompt while the run is still `running` fails the run. Pass every checkpoint, or call `kxmd_workflow_wait`, before you reply.

In Pi you rarely call `kxmd_reply`: the extension sends the settled final response as the reply automatically, truncated to 32,000 characters with a note if it is longer.

## Workflow tools

Workflow tools are for the coordinator a webhook workflow run is assigned to. Only that agent can read, checkpoint, wait on or journal the run; any other agent gets `workflow_forbidden`, with the assigned coordinator's name. See [Webhook workflows](../guides/webhook-workflows.md) for the coordinator procedure.

### `kxmd_workflow_list`

Lists the webhook workflow runs in this project assigned to you, in any status, until the hub purges them. It takes no parameters and returns `{ "runs": [...] }`.

### `kxmd_workflow_get`

Reads one run and its journal.

| Parameter | Type | Notes |
|---|---|---|
| `runId` | String, required | A run assigned to you |

Returns `{ "run", "journal" }`. The run holds `status` (`running`, `waiting`, `completed` or `failed`), `currentStage`, every stage's instructions, required evidence, attempts and evidence, any active `waiting` state, and typed transitions. Errors: `workflow_not_found`, `workflow_forbidden`.

### `kxmd_workflow_checkpoint`

Records the result of the active stage.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `runId` | String, required | None | The run |
| `stageId` | String, required | None | Must be the current stage |
| `status` | `passed`, `warning`, `failed`, required | None | The stage outcome |
| `summary` | String, required | 4,000 characters | Changes, verification and remaining risks |
| `evidence` | Object of strings | 64 keys; values 1,000 characters | Keyed by required evidence name |
| `evidenceRefs` | Object | 32 requirements; 1 to 16 message IDs each | `{ "<requirement>": { "messageIds": [...] } }` for peer-reply requirements; only on `passed` |

Evidence keys are compared after trimming, collapsing whitespace and lowercasing. A `passed` checkpoint must cover every required key; a key with a peer-reply policy is satisfied only by verified `evidenceRefs`, never by an evidence string. A `warning` or `failed` checkpoint consumes an attempt and asks you to fix and retry; when the attempts reach the stage's `maxAttempts`, the run fails. A stage can route outcomes or escalate instead; see [Transitions and outcome keys](workflow-definitions.md#transitions-and-outcome-keys).

Returns `{ "run", "retry", "completed", "instruction" }`. The instruction tells you to retry, continue with the next stage, or finish.

Key errors: `workflow_evidence_incomplete` (lists `missingRequirements`), `workflow_stage_out_of_order`, `workflow_terminal`, `workflow_provenance_invalid` (a cited message does not match the run, stage, requirement, attempt or eligible producer), `invalid_workflow_evidence_refs`, `weakened_reproduction`, `plan_hash_required`. The [provenance guide](../guides/provenance-gates.md) explains peer evidence.

### `kxmd_workflow_record`

Adds an entry to the run's learning journal.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `runId` | String, required | None | The run |
| `category` | String, required | None | `plan`, `decision`, `contradiction`, `error`, `lesson`, `observation`, `hypothesis`, `experiment`, `state-change` or `skill-candidate` |
| `area` | String | The stage's area | `harness`, `gates`, `implementation`, `workflow`, `documentation`, `security` or `other`; required unless `stageId` names a stage that declares one |
| `stageId` | String | None | Binds the entry to that stage; the hub derives the attempt |
| `severity` | `info`, `warning`, `error` | `info` | |
| `summary` | String, required | 1,000 characters | |
| `details` | String | 8,000 characters | |
| `evidence` | Array of strings | 32 items of 1,000 characters | Required for `lesson` and `skill-candidate` |
| `relatedEntryIds` | Array of strings | 16 | Entries in the same run |

Returns `{ "entry" }`. Errors: `invalid_journal_category`, `invalid_improvement_area`, `journal_evidence_required`, `invalid_journal_relation`, `invalid_journal_severity`. The journal covers hub webhook runs only; a Runtime run ID fails with `workflow_not_found`.

### `kxmd_workflow_wait`

Parks the active stage until a signed external callback reports its result, so long work (CI, review, a merge) does not hold a model turn.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `runId` | String, required | None | The run |
| `stageId` | String, required | None | Must be the current stage |
| `signalKey` | String, required | 128 characters | Letters, digits, `.`, `_`, `:` and `-`, starting with a letter or digit, for example `github-pr-42-checks` |
| `summary` | String, required | 4,000 characters | What is running and what result is expected |
| `evidence` | Object of strings | As for checkpoints | Saved now and merged with the callback's evidence |
| `evidenceRefs` | Object | As for checkpoints | Peer evidence verified now |
| `timeoutMs` | Number | 1,000 to 2,592,000,000; default 24 hours | When the wait expires, the run fails |

Returns `{ "run", "instruction" }` with the run in `waiting` status. Then reply to settle your turn: a reply while the run waits does not fail it. The callback (for example from `kxmd gate github watch` or `kxmd gate signal`) checkpoints the stage and, when work remains, sends you a fresh request. Errors: `invalid_signal_key`, `workflow_not_running`, `workflow_stage_out_of_order`, `workflow_wait_invalid`.

### `kxmd_improvement_report`

Summarizes learning across this project's webhook workflow runs. It takes no parameters.

Returns `{ "reports", "signals", "entries" }`. Each report covers one improvement area with counts of errors, contradictions and lessons and up to 10 priority entries. `signals` holds up to 20 duplicates merged across runs, security signals first, then scored by frequency × severity × run-attempt cost × evidence confidence, with redacted text. The report proposes; it changes no workflow or policy. See [Continuous improvement](../guides/continuous-improvement.md).

## Context tools

Context tools read the project's durable context and propose state changes. `project` is optional on every context tool and must equal your own project (`context_isolation_violation` otherwise). See [Context and memory](../guides/context-and-memory.md) for what the packet contains.

### `kxmd_context`

Builds a token-budgeted context packet for a role and task. Call it before planning.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `role` | String, required | 64 characters | `repro`, `planner`, `critic`, `implementer`, `verifier`, or a custom role |
| `task` | String, required | 2,000 characters | What the role is trying to do; drives relevance ranking |
| `workflowRunId`, `stageId` | String | None | Recorded in the audit and hub log only; they do not filter the packet |
| `budgetTokens` | Integer | 512 to 200,000 | Defaults: `repro` and `verifier` 8,000, `critic` 12,000, `planner` and `implementer` 16,000, custom roles 32,000 |
| `includeKinds` | Array | All kinds | Any of `evidence`, `state`, `episode`, `knowledge`, `skill` |

Returns `{ "packet", "audit" }`. Superseded and rejected records are excluded. Selection draws on the whole project whether or not you pass `workflowRunId` and `stageId`. The audit echoes your request, including the `task` text, under `audit.request`, then selected IDs, provenance counts, token estimate and relevance numbers. Only the hub's log records sizes instead of the task text.

### `kxmd_recall`

Searches durable context records.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `query` | String | 500 characters | An empty query returns every record, ordered by ID |
| `kinds` | Array of strings | All | Item kinds to include |
| `limit` | Integer | 1 to 100; default 25 | |

Returns `{ "items", "unresolvedGaps" }`. Exact-phrase matches rank first, then token relevance, then ID. Each item is bounded metadata with a numeric `relevance`, never a summary.

### `kxmd_state`

Reads one temporal state key.

| Parameter | Type | Notes |
|---|---|---|
| `key` | String, required | 200 characters |
| `asOf` | ISO-8601 timestamp | The value in force at that time |

Returns `{ "state", "key" }`, with `state` set to `null` when the key has no value.

### `kxmd_episode`

Reads episodes (`error`, `lesson`, `observation` and `experiment` journal entries) from this project's workflow runs, oldest first, at most 50.

| Parameter | Type | Notes |
|---|---|---|
| `workflowRunId` | String | Limit to one run |

Returns `{ "episodes": [...] }`.

### `kxmd_promote`

Proposes a change to one authoritative state key. Despite its name, it only proposes: nothing changes until an operator promotes the proposal with [`kxmd context promote`](cli-reference.md#kxmd-context-promote), which needs the admin token and a promoter other than the proposer.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `key` | String, required | 200 characters | The state key |
| `summary` | String, required | 4,000 characters | The proposed value and why |
| `authority` | `evidence`, `hypothesis`, required | None | An agent's proposal is peer origin, so `evidence` at most |
| `confidence` | `verified`, `probable`, `uncertain`, required | None | |
| `evidenceRefs` | Array of strings, required | 1 to 32 | Context item or journal references backing it |

Returns `{ "proposalId" }`. Blocked by the `read-only` preset; under an attempt token it needs an explicit grant.

## Browser tools

Browser tools control, inspect, and debug a local Brave or Chromium window through the unpacked MV3 extension. The MCP server and the Pi extension both register them. Each call uses a token-authenticated loopback relay at `127.0.0.1:17339` (`KXMD_BROWSER_BRIDGE_PORT`) and does not need a running hub. Playwright testing stays on Obscura. Do not point Playwright at this relay.

Load the directory from [`kxmd browser-bridge path`](cli-reference.md#kxmd-browser-bridge) as an unpacked extension in `brave://extensions` or `chrome://extensions` with Developer mode. On first connect the extension pairs itself and pins its id in `browser-bridge.extension-id` beside the token file. `kxmd browser-bridge token` is the manual override. `kxmd browser-bridge status` prints the port, the extension directory, and the token path, and it does not open the relay.

A `read-only` tool policy allows `kxmd_browser_status`, `kxmd_browser_snapshot`, `kxmd_browser_screenshot`, `kxmd_browser_console`, and `kxmd_browser_network`. It blocks `kxmd_browser_tabs`, `kxmd_browser_navigate`, `kxmd_browser_interact`, `kxmd_browser_eval`, and `kxmd_browser_cdp`.

A call other than `kxmd_browser_status` fails when the extension is not connected. The error names the relay URL and tells you to load the extension and paste the token. Calls that need a tab use the `tabId` you pass when that tab is already attached. With no `tabId`, they use the active attached tab, then the first attached tab.

If no tab is attached and the extension popup has remote attach disabled, the call fails with `No attached tab available. Open the KXMD Browser Bridge popup and attach a tab.` Most relay calls time out after 30 seconds. `kxmd_browser_status` waits 5 seconds for the extension. `kxmd_browser_navigate` and `kxmd_browser_screenshot` wait 45 seconds.

### `kxmd_browser_status`

Reports relay state, whether the extension is connected, and the attached tabs with console and network buffer counts. It takes no parameters.

Returns the relay record: `mode`, `host`, `port`, `listening`, `extensionConnected`, `followerCount`, `extensionDir`, and `tokenPath`. `mode` is `leader` when this session owns the relay, and `follower` when another process already owns it.

When the extension answers, the result also includes `wsPort`, `hasToken`, `allowRemoteAttach`, `wsConnected`, `lastError`, and `attachedTabs`. Each attached tab has `tabId`, `title`, `url`, `active`, `consoleCount`, and `networkCount`.

When the extension is not connected, `attachedTabs` is empty. A leader that has not yet seen the extension also returns a `hint` that names `kxmd browser-bridge token`. If the status call to the extension fails, the tool still returns, with `extensionConnected` set to false and an `error` string.

### `kxmd_browser_tabs`

Lists, opens, closes, attaches, or detaches browser tabs.

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `action` | `list`, `open`, `close`, `attach`, `detach` | `list` | Which tab operation to run |
| `tabId` | Integer | None | Required for `close` and `detach`. `attach` uses the active tab when omitted |
| `url` | String | None | Required when `action` is `open` |
| `active` | Boolean | `true` | Focus a newly opened tab |
| `attach` | Boolean | `true` | Attach the debugger to a newly opened tab |

Returns one shape per `action`:

- `list`: `{ "tabs": [...] }` with `tabId`, `windowId`, `active`, `title`, `url`, and `attached`.
- `open`: `{ "tabId", "url", "title", "attached" }`.
- `close`: `{ "tabId", "closed": true }`.
- `attach`: `{ "tabId", "attached": true, "url", "title" }`.
- `detach`: `{ "tabId", "attached": false }`.

Errors include `url is required`, `tabId is required`, `No active tab found to attach`, and `Unsupported kxmd_browser_tabs action`.

### `kxmd_browser_navigate`

Navigates an attached tab with `goto`, `back`, `forward`, or `reload`.

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `url` | String | None | Required when `action` is `goto` |
| `action` | `goto`, `back`, `forward`, `reload` | `goto` | Navigation to perform |
| `tabId` | Integer | Active attached tab | |
| `waitUntilLoad` | Boolean | `true` | Wait until the document finishes loading |

Returns `{ "tabId", "url", "title" }`. The relay wait is 45 seconds. Errors include `url is required for goto` and `Unsupported navigate action`.

### `kxmd_browser_snapshot`

Returns the page URL, title, viewport, visible text, and interactive elements with CSS selectors and bounding boxes.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `tabId` | Integer | Active attached tab | |
| `maxTextChars` | Integer | 8,000 | 100 to 50,000 visible-text characters |
| `maxElements` | Integer | 120 | 1 to 500 interactive elements |

Returns `{ "tabId", "url", "title", "viewport", "elementCount", "elements", "text", "textTruncated" }`. `viewport` holds `width`, `height`, `scrollX`, and `scrollY`. Each element includes `selector`, `tag`, `text`, and `rect`, plus any of `type`, `role`, `ariaLabel`, `placeholder`, `value`, `disabled`, `checked`, and `href` that the page set. Password field values are omitted. `text` is visible page text, cut at `maxTextChars`.

### `kxmd_browser_interact`

Performs `click`, `type`, `press_key`, or `wait_for` on an attached tab through Chrome DevTools Protocol input events.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `action` | `click`, `type`, `press_key`, `wait_for`, required | None | Interaction to perform |
| `selector` | String | None | CSS selector for click, type, or `wait_for` |
| `x` | Number | None | Viewport X for click when `selector` is omitted |
| `y` | Number | None | Viewport Y for click when `selector` is omitted |
| `button` | `left`, `right`, `middle` | `left` | Mouse button for click |
| `clickCount` | Integer | 1 | 1 to 3 |
| `text` | String | None | Text to type, or visible text for `wait_for` |
| `clear` | Boolean | `true` | Clear the control before typing |
| `submit` | Boolean | `false` | Press Enter after typing |
| `key` | String | None | Required for `press_key` |
| `modifiers` | Array of `Alt`, `Control`, `Meta`, `Shift` | None | Keys held with `press_key` |
| `state` | `visible`, `hidden`, `attached` | `visible` | Selector state for `wait_for` |
| `urlIncludes` | String | None | Substring the page URL must contain |
| `timeoutMs` | Integer | 10,000 | 100 to 60,000 for `wait_for` |
| `tabId` | Integer | Active attached tab | |

The extension treats a missing `timeoutMs` as 10,000. The relay allows 30 seconds in that case, and `timeoutMs` plus 5 seconds when you pass a number.

Returns one shape per `action`:

- `click`: `{ "tabId", "clicked": true, "x", "y", "button", "clickCount" }`.
- `type`: `{ "tabId", "typed": true, "length", "submitted" }`.
- `press_key`: `{ "tabId", "key" }`.
- `wait_for`: `{ "tabId", "matched": true, "url" }`.

Errors include a missing selector or coordinates, `Element not found for selector`, `selector is required for type`, `text is required for type`, `key is required`, and `wait_for timed out after <milliseconds>ms`.

### `kxmd_browser_eval`

Evaluates JavaScript in the attached tab through Chrome DevTools Protocol `Runtime.evaluate` and returns the serialized value.

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `expression` | String, required | None | Expression or function to evaluate in the page |
| `tabId` | Integer | Active attached tab | |
| `awaitPromise` | Boolean | `true` | Wait when the expression returns a Promise |

Returns `{ "tabId", "value" }`. `value` is the JSON-serialized result. Errors include `expression is required`.

### `kxmd_browser_screenshot`

Captures a PNG or JPEG screenshot of an attached tab through Chrome DevTools Protocol `Page.captureScreenshot`. You can also save the image to a local file.

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `tabId` | Integer | Active attached tab | |
| `fullPage` | Boolean | `false` | Capture the scrollable page, not only the viewport |
| `format` | `png`, `jpeg` | `png` | Image format |
| `quality` | Integer | None | JPEG quality from 1 to 100 |
| `savePath` | String | None | Local path. When set, the tool writes the image |

Claude Code returns a native MCP image block plus JSON text with `tabId`, `format`, `bytes`, and `savedPath` when you set a path. Pi returns the same record as JSON, including the image bytes. The relay wait is 45 seconds. An invalid image fails with `Browser extension returned an invalid screenshot payload`.

### `kxmd_browser_console`

Reads captured console logs and uncaught JavaScript exceptions from an attached tab.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `tabId` | Integer | Active attached tab | |
| `level` | `all`, `error`, `warning`, `log`, `info`, `debug` | `all` | Severity filter |
| `limit` | Integer | 100 | 1 to 500 entries |
| `clear` | Boolean | `false` | Empty the buffer after selecting entries |

Returns `{ "tabId", "count", "totalBuffered", "entries" }`. `clear` empties the whole buffer after `entries` is chosen, and `totalBuffered` is the size left. The `read-only` preset allows this tool.

### `kxmd_browser_network`

Lists captured network requests and responses, or fetches one response body by `requestId`.

| Parameter | Type | Default or limit | Notes |
|---|---|---|---|
| `tabId` | Integer | Active attached tab | |
| `urlIncludes` | String | None | Keep requests whose URL contains this text |
| `onlyFailed` | Boolean | `false` | Failed requests, or HTTP status 400 and above |
| `limit` | Integer | 100 | 1 to 500 requests |
| `clear` | Boolean | `false` | Empty the buffer after selecting entries |
| `requestId` | String | None | When set, return that response body instead |
| `maxBytes` | Integer | 100,000 | 1 to 1,048,576, and only with `requestId` |

Without `requestId`, returns `{ "tabId", "count", "totalBuffered", "entries" }`. `clear` empties the buffer after `entries` is chosen. With `requestId`, returns `{ "tabId", "requestId", "base64Encoded", "truncated", "body" }`. A body longer than `maxBytes` is cut and `truncated` is true.

### `kxmd_browser_cdp`

Sends any Chrome DevTools Protocol command to an attached tab.

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `method` | String, required | None | Protocol method, such as `DOM.getDocument` |
| `params` | Object | None | Method parameters. Extra fields are allowed |
| `tabId` | Integer | Active attached tab | |

Returns `{ "tabId", "method", "result" }`. `result` is the protocol response, or `null` when the command returns nothing. The `read-only` preset blocks this tool. Errors include `method is required`.

## Pi and OMP extension commands

The shared Pi-compatible extension connects the session to the hub at start, registers the 29 tools, and adds two slash commands. It also keeps a concise `kxmd` status line and `kxmd-work` and `kxmd-progress` widgets, refreshed after every turn.

In Pi or OMP:

```text
/kxmd
/kxmd status
/kxmd progress
```

| Command | Effect |
|---|---|
| `/kxmd`, `/kxmd brief` | Refreshes the status line and work widget; in the Pi TUI, also opens the task picker described below |
| `/kxmd status` | Recomputes the session brief and shows its status line |
| `/kxmd progress`, `/kxmd workflow`, `/workflow` | Shows the active workflow run's stage progress, roles and model metrics from local state, or `kxmd: no active workflow run found in state.` |
| `/kxmd hub` | Probes the hub's `/health` at `KXMD_SERVER_URL` and shows this agent's name and the online agent count |
| `/kxmd memory` | Shows the project memory brief by running `kxmd memory brief` (or `$KXMD_BIN`) |
| `/kxmd help` | Lists the subcommands. Any unknown subcommand shows the same help |

The task picker, `Continue KXMD work?`, lists recent tasks and plans and puts the chosen prompt in the editor. It also appears when a Pi or OMP TUI session starts, begins a new session or forks, unless `KXMD_SESSION_BRIEF=off`.

OMP can also show the active OAuth subscription's quota windows in its native status band. Install the extension and opt into KXMD's focused layout with `kxmd plugin install --omp --status-band`, then restart OMP. The layout keeps model, mode, branch, pull request, subagent, subscription usage, metered cost, and context signals; it does not add OMP's inline `status` segment because OMP already renders the KXMD hook status on its own line. If `statusLine.showHookStatus` is disabled, the native usage and cost segments remain but the separate KXMD line stays hidden.

Inbound requests arrive as a displayed message that starts a model turn: `steer` at the next decision boundary, `followUp` (and `nextTurn`, which an unattended worker cannot wait on) after the current work. The final response is returned as the reply. If the model provider fails, the request stays `delivered` so a supervised worker can recover it. The extension also registers model providers; see [Harness routing](harness-routing.md) and [Nous providers](../guides/nous-providers.md).

## Claude Code plugin

The plugin's MCP server serves exactly the 29 tools above over stdio. The 10 browser tools use the loopback relay and do not call the hub.

When the project directory has `.kxmd/`, a project token resolves and the tool policy allows `kxmd_inbox` and `kxmd_reply`, it registers with the hub at startup so peers can reach the session before its first tool call; otherwise it registers on the first call. Its instructions tell Claude to call `kxmd_context` before planning and to answer peer requests with `kxmd_reply`.

The plugin also adds:

- **A SessionStart hook**, `node ${CLAUDE_PLUGIN_ROOT}/dist/claude-hook.js session-start`, with a 5-second limit. Only in a directory with `.kxmd/`, it adds the hub state, up to three active runs, the open request count, where to start, any fix hints, and the project memory brief. It is read-only, needs no `kxmd` on `PATH`, and never fails the session.
- **Pushed channel delivery**, where peer requests arrive as `<channel source="kxmd" message_id="…">` events, with pull mode through `kxmd_inbox` as the fallback.
- **Five settings** (`server_url`, `auth_token`, `agent_name`, `agent_purpose`, `project`), described in [Claude Code plugin settings](config-reference.md#claude-code-plugin-settings).

The [plugin README](../../plugins/kxmd/README.md) covers installation, the hook's exact output, channel mode and troubleshooting.

## Related

- [Peer messaging](../guides/peer-messaging.md): request patterns, fanout and pull mode
- [Webhook workflows](../guides/webhook-workflows.md): the coordinator procedure the workflow tools serve
- [Peer provenance and quorum gates](../guides/provenance-gates.md): `workflowContext` and `evidenceRefs`
- [Context and memory](../guides/context-and-memory.md): packets, recall, state and promotion
- [Browser Bridge](cli-reference.md#kxmd-browser-bridge): extension directory, relay token, and loopback port
- [Hub HTTP API](http-api.md): the routes these tools call
- [Environment variables and limits](configuration.md): credentials, delivery modes and protocol limits
