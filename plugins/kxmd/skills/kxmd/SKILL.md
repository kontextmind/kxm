---
name: kxmd
description: Entry point for KXMD, the kxmd CLI and the Claude Code plugin kxmd_* MCP tools. Use when the user mentions KXMD or kxmd, asks which command or kxmd_* tool to use, or a task spans setup, hub, peers, workflows, runs, context and memory, or improvement.
---

# KXMD router

Pick the skill that owns the request, then follow it. These bundled skills
document the current CLI. They do not switch runtime YAML authority, admit
writers, or replace the trusted role and model policy.

## Route by request

| Request | Skill | Commands owned |
|---|---|---|
| Set up or upgrade a project, onboard, run a first workflow | `kxmd-project-setup` | `init`, `trust`, `config`, `completion` |
| Harness installs and auth, updates, the Runtime supervisor, model inventory, route admission, SSH workers, Pi workers | `kxmd-harness-auth` | `harness`, `doctor`, `auth`, `update`, `runtime`, `agent`, `models`, `routes`, `ssh` |
| Hub health, binding, tenant status, unified `~/.kxmd` state, backup and restore | `kxmd-hub-ops` | `hub`, `backup`, `restore`, `tenant`, `state` |
| Session status, dashboard screens, studio layout | `kxmd-session` | `session`, `dash`, `studio` |
| Delegate to or answer another agent | `kxmd-peer` | `peer` (`peer await` is capped at 60 seconds) |
| Work inside a durable workflow run, gates, signed callbacks | `kxmd-workflow` | `workflow`, `gate` |
| Role definitions and model rosters | `kxmd-definitions` | `role` |
| Create, drive, inspect, or cancel a run, use a worktree lane, land a branch, run the developer assignment loop, or build and serve the docs site | `kxmd-runs` | `run`, `runs`, `lane`, `land`, `assign`, `docs` |
| What we know or decided, recall, context footprint, Git memory | `kxmd-context-memory` | `context`, `memory`, `explain` |
| Turn a repeated practice into a governed skill, or audit a skill directory before import | `kxmd-skill-lifecycle` | `skills` |
| What KXMD learned, repeated asks, recorded route spend | `kxmd-routing-improve` | `routing`, `improve` |
| Which workflow fits, goals and tasks | `kxmd-tasks` | `suggest`, `goal`, `task` |
| Remote browser sessions, human takeover, exploration | `kxmd-browser-session`, `kxmd-browser-takeover`, `kxmd-browser-auth`, `kxmd-browser-explore`, `kxmd-browser-diagnostics`, `kxmd-browser-annotate` | none |
| Local Brave or Chromium Browser Bridge extension, relay token, relay status, and Native Messaging host | `kxmd-browser-bridge` | `browser-bridge`, `browser` |
| Reproduce a UI bug and assert a captured screenshot | `kxmd-browser-verify` | `vision` |
| KontextMind, the separate knowledge plane with its own kontext CLI | `kxmd-mind` | none |

## MCP tools

| Tools | Skill |
|---|---|
| `kxmd_list`, `kxmd_send`, `kxmd_get`, `kxmd_await`, `kxmd_cancel`, `kxmd_fanout`, `kxmd_inbox`, `kxmd_reply` | `kxmd-peer` |
| `kxmd_workflow_list`, `kxmd_workflow_get`, `kxmd_workflow_record`, `kxmd_workflow_checkpoint`, `kxmd_workflow_wait` | `kxmd-workflow` |
| `kxmd_context`, `kxmd_recall`, `kxmd_state`, `kxmd_episode`, `kxmd_promote` | `kxmd-context-memory` |
| `kxmd_improvement_report` | `kxmd-routing-improve` |
| `kxmd_browser_status`, `kxmd_browser_tabs`, `kxmd_browser_navigate`, `kxmd_browser_snapshot`, `kxmd_browser_interact`, `kxmd_browser_eval`, `kxmd_browser_screenshot`, `kxmd_browser_console`, `kxmd_browser_network`, `kxmd_browser_cdp` | `kxmd-browser-bridge` |

## Status

Check hub and session status with `kxmd hub view` and `kxmd session status`.
Both read only. `kxmd hub view` exits 1 when the hub is down.

## Universal Safety Rules

1. **Tool Policy Enforcement**: Agent-command dispatch (`kxmd peer`, `kxmd workflow`, `kxmd context`) and the generated MCP/extension surfaces fail closed with `tool_policy_denied` when the active attempt or session policy does not grant that tool. That guard is not applied to every CLI mutation (`role`, `config`, `skills`, and similar product commands); those require explicit authorization and must not be treated as already tool-policy gated.
2. **Credential Protection**: Never include credentials or raw secrets in peer messages or public contexts
3. **Verification Required**: Always verify outcomes from peer responses before acting on them
4. **Single Writer**: Never write concurrently to the same checkout; use separate worktrees or rotations
5. **User-owned actions**: Credentials, hub start and bind, plugin configuration, and reviewing and committing .kxmd permission changes are the user's actions. Ask the user to do them and never commit .kxmd changes yourself.

## Portable CLI Convention

- Use `--json` for structured output.
- Flags differ per command; read `kxmd <group> <verb> --help`. For example,
  `kxmd context get` scopes with `--run` and `--stage`, while
  `kxmd workflow checkpoint` uses `--run-id` and `--stage-id`.
- `--help` after an unknown subcommand prints the group's help and exits 0.
  Confirm a verb exists by checking that the `Usage:` line names it.
- Teach only verbs and options that the help prints; do not invent
  subcommands.

## References

- [Hub protocol reference](references/protocol.md): HTTP routes, message
  states, delivery modes, and the trust boundary behind the peer and workflow
  tools.
