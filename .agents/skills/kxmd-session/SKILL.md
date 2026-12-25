---
name: kxmd-session
description: Read KXMD session and hub status with kxmd session status and kxmd hub view, create a session manifest with kxmd session start, open kxmd dash screens, and lay out workflows with kxmd studio layout. Use at the start of a session, when asked what is in flight, or when opening the dashboard. kxmd session brief, kxmd session stop, and kxmd studio serve are operator steps because they save a 24-hour session token, stop the hub, or open a listener.
---

# KXMD session

Start a session by reading status. The agent steps below write no token and
start no process.

## Agent steps

| Command | Purpose | Options / arguments |
|---|---|---|
| `kxmd session status` | Session claims and recovery envelopes | `--json` |
| `kxmd hub view` | Hub `/health` and `/ready`; exits 1 when the hub is down | `--json` |
| `kxmd session start` | Create an agent/gate or workflow session manifest; launches nothing | `--id`, `--workflow`, `--mix`, `--json` |
| `kxmd dash` | Live screens for agents, tasks, workflows, and plans | `--screen agents\|tasks\|workflows\|plans\|inbox\|procs\|spend` |
| `kxmd studio layout [workflowPath]` | DAG, stepper, and swimlane layout JSON for a workflow | `--json` |

At the start of a session, run `kxmd session status` and `kxmd hub view`. In a
repository with no session token file both leave the user config directory
and the Git tree unchanged. `kxmd session status` prints
`0 session claim(s), 0 recovery envelope(s)` on a fresh project, and
`kxmd hub view` prints `hub health=false ready=false · loopback hub` and exits 1
while the hub is down.

## Hub binding

| Track | When | What to do |
|---|---|---|
| Local only | `kxmd init` without a hub | Work with runs and Git memory; skip hub status chrome |
| Local hub | The user ran `kxmd hub bind http://127.0.0.1:7331` | Read status with `kxmd hub view` |
| Remote hub | The user ran `kxmd hub bind <https-url>` | Binds when a credential resolves; otherwise it fails closed with `hub_bind_unauthenticated` |

`KXMD_SERVER_URL` overrides a bound URL. Binding is an operator step owned by
`kxmd-hub-ops`.

## Harness support (fail closed)

| Harness | Picker | Status line | First reply |
|---|---|---|---|
| Pi TUI | Yes, kxmd extension | Yes, `setStatus` plus widget | Load the kxmd extension (default from the package) |
| Pi RPC / worker | No | Only if UI helpers exist; never a picker | Skip chrome |
| Claude Code | No picker | The plugin's SessionStart hook adds a short KXMD brief only in projects with `.kxmd`; a statusLine is optional and an operator step | Run `kxmd session status` and `kxmd hub view` |
| Codex, Kimi, Gemini, DeepSeek | Unknown | None unless that CLI documents a status command | Run `kxmd session status` and `kxmd hub view` |

Interactive Pi TUI: on `startup`, `/new`, and `/fork`, the kxmd extension offers
recent tasks and plans and paints the footer and widget, including a `ship`
line (dirty tree, local commits, PR after CI). `/kxmd` reopens the picker,
`/kxmd status` refreshes chrome only, and `/kxmd hub` is the hub view. Workers,
RPC, and print mode never prompt. `KXMD_SESSION_BRIEF=off` disables the picker
only.

This skill never grants tools or permissions.

## Operator steps

Ask the user to run these in their own terminal.

Until kxmd session brief stops minting tokens, running it saves a 24-hour
operator session token; when that token expires every kxmd_* tool fails with
tool_policy_denied. Its plain output prints a Session token line, so never
paste it into a conversation.

| Command | Purpose | Options |
|---|---|---|
| `kxmd session brief` | Recent tasks (hub workflow runs from the local hub store and Runtime runs under the user state root) and plans (journal `plan` rows); every form saves the session token | `--status` (status line only), `--json` |
| `kxmd session token --status` | Report the active session token | `--json` |
| `kxmd session token --clear` | Delete the session token file | `--json` |
| `kxmd session stop` | Request managed hub and worker shutdown | `--wait-ms <ms>` |
| `kxmd studio serve` | Start the Web Studio listener (default `http://localhost:4242`) | `--port`, `--host`, `--token` |

- `kxmd session token --status` reports
  `No active session token found in env or disk` for an expired or malformed
  file, even though that file still blocks every kxmd_* tool. `--clear` is the
  fix for such a file.
- Claude Code statusLine: the user may point `statusLine` at
  `kxmd session brief --status`, which saves the same 24-hour token.
- Pi operator loop: `kxmd hub view`, then `kxmd session brief` or Pi `/kxmd`, pick
  a task or plan or start fresh, and keep `kxmd dash` open for a live view.
