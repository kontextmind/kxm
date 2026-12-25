# Agent skills

KXMD ships a suite of Agent Skills that teach a coding agent how to use the `kxmd` CLI and the `kxmd_*` tools safely: which command owns a task, which verbs exist, and which steps belong to a person. This page is for anyone running KXMD from Claude Code, Pi or Codex, and for contributors who edit the skills. Skills document the CLI; they grant no permission, admit no writer and replace no trusted policy in `.kxmd/roles/*.yaml` and `.kxmd/models/*.yaml`.

Governed skills that your own runs produce are a separate lifecycle; see [Governed skills](governed-skills.md).

## Before you begin

- KXMD installed in your harness: the Claude Code plugin or the Pi package. See [Install](../start/install.md).
- The `kxmd` CLI on your `PATH`, because the skills teach CLI commands.

## How harnesses load the suite

All 30 skills live in `plugins/kxmd/skills/` and are declared in `plugins/kxmd/skill-suite.json`. The flowchart shows how each harness finds them.

```mermaid
flowchart LR
  SRC[plugins/kxmd/skills<br/>30 skills + skill-suite.json]
  SRC -- plugin install --> CC[Claude Code<br/>/kxmd:skill-name]
  SRC -- package.json pi.skills --> PI[Pi]
  SRC -- emit-codex-artifacts --> MIRROR[.agents/skills mirror<br/>+ AGENTS.md command block]
  MIRROR --> CODEX[Codex]
```

| Harness | How it loads the skills | Status |
|---|---|---|
| Claude Code | The installed plugin loads `plugins/kxmd/skills`. The model picks a skill by its description, or you invoke one as `/kxmd:<name>` | Verified |
| Pi | `pi install` reads the `pi` section of the package manifest: `"pi": {"skills": ["./plugins/kxmd/skills"]}` | Verified |
| Codex | Reads the `.agents/skills/` mirror and the `AGENTS.md` command block in the KXMD repository checkout. KXMD does not install skills into other projects | Verified in the KXMD repository |
| Kimi, Copilot, OpenCode and other `.agents/skills` readers | Not tested | Unverified |

In Claude Code:

```text
/kxmd:kxmd-project-setup
```

## Start with the router

The `kxmd` skill is the entry point. It owns no command. It maps a request to the skill that owns it, lists which skill covers each `kxmd_*` tool, and carries the rules every skill shares:

- Agent-command surfaces (`kxmd peer`, `kxmd workflow`, `kxmd context` and the MCP and Pi tools) fail closed with `tool_policy_denied` when the attempt or session policy does not grant the tool. Other CLI mutations are not policy-gated and need explicit authorization.
- Never put credentials in peer messages; verify peer output before acting on it; keep one writer per checkout.
- Credentials, starting and binding the hub, plugin configuration, and committing `.kxmd` permission changes are the user's actions.
- Teach only verbs and options that `kxmd <group> <verb> --help` prints. An unknown subcommand prints the group's help and exits 0, so confirm a verb by its `Usage:` line.

## KXMD command skills

Every top-level `kxmd` command is owned by exactly one skill. A skill can own several commands.

| Skill | Commands owned | Use it to |
|---|---|---|
| `kxmd` | none | Pick the right skill or `kxmd_*` tool and follow the shared safety rules |
| `kxmd-project-setup` | `init`, `trust`, `config`, `completion` | Set up a repository, review permission changes, configure, and run a first workflow |
| `kxmd-harness-auth` | `harness`, `doctor`, `auth`, `update`, `runtime`, `agent`, `models`, `routes`, `ssh` | Check harness auth, run doctor, update, run the Runtime supervisor, refresh models, admit routes, use SSH and Pi workers |
| `kxmd-hub-ops` | `hub`, `backup`, `restore`, `tenant`, `state` | Start, inspect, bind and stop the hub, read tenant status, inspect or migrate `~/.kxmd` state, back up and restore |
| `kxmd-session` | `session`, `dash`, `studio` | Read session and hub status and open dashboard or studio screens |
| `kxmd-peer` | `peer` | Delegate to, fan out to, await and answer other agents |
| `kxmd-workflow` | `workflow`, `gate` | Record journal entries, pass checkpoints and wait on signed callbacks |
| `kxmd-definitions` | `role` | Inspect or edit roles and model rosters without granting writer admission |
| `kxmd-runs` | `run`, `runs`, `lane`, `assign` | Create, drive, inspect and cancel runs, manage worktree lanes, smoke-test a workflow, or call the assignment runner |
| `kxmd-context-memory` | `context`, `memory`, `explain` | Recall what the project knows, explain a context footprint, record memory candidates |
| `kxmd-skill-lifecycle` | `skills` | Turn a repeated practice into a governed skill candidate |
| `kxmd-routing-improve` | `routing`, `improve` | Find what KXMD learned and what repeats, and read recorded route spend |
| `kxmd-tasks` | `suggest`, `goal`, `task` | Pick a workflow and plan work as goals and tasks |

Tools map the same way: peer tools to `kxmd-peer`, workflow tools to `kxmd-workflow`, `kxmd_context`, `kxmd_recall`, `kxmd_state`, `kxmd_episode` and `kxmd_promote` to `kxmd-context-memory`, and `kxmd_improvement_report` to `kxmd-routing-improve`. The full tool list is in [MCP and Pi tools](../reference/tools.md).

## Browser automation skills

Playwright testing and verification use Obscura ([ADR-0005](../adr/ADR-0005-obscura-default-playwright.md)). The Steel skills cover remote and hosted browsing, human takeover, MFA, and the live session viewer. Steel is `https://steel.kontextmind.com`, reached only through Caddy and Authentik ([ADR-0007](../adr/ADR-0007-steel-caddy-authentik.md)). Send `Authorization: Basic` (`STEEL_AUTH_HEADER`, then `STEEL_AUTH_BASIC`, then `STEEL_AUTH_USER` and `STEEL_AUTH_TOKEN`) and keep the credential out of URLs. `STEEL_API_KEY` is deprecated and is not enforced. `kxmd` 0.7.135 or newer is required for Steel. `kxmd-browser-verify` owns `vision`. `kxmd-browser-bridge` owns `browser-bridge` and `browser`, the local Brave or Chromium extension relay and Native Messaging host. The other browser skills own no `kxmd` command. See [Browser automation](browser-automation.md).

| Skill | Use it to |
|---|---|
| `kxmd-browser-session` | Start, attach to, inspect and release a remote Steel browser session |
| `kxmd-browser-takeover` | Hand a session to a human for MFA, login, CAPTCHA or sensitive consent, then resume |
| `kxmd-browser-auth` | Use stored credentials and authenticated browser profiles safely |
| `kxmd-browser-explore` | Explore a site, inspect its DOM and map a user flow with `agent-browser` |
| `kxmd-browser-verify` | Reproduce a UI bug on Obscura, gather evidence, assert a screenshot with `kxmd vision`, and write a durable Playwright test |
| `kxmd-browser-diagnostics` | Diagnose Steel connectivity, CDP errors and timeouts, and clean up orphaned sessions |
| `kxmd-browser-annotate` | Capture page sections, attach structured annotations and hand the changes to an agent |
| `kxmd-browser-bridge` | Locate the unpacked Browser Bridge extension, print its relay token, show relay status, and install the Native Messaging host |

## KontextMind knowledge-plane skills

Nine skills teach KontextMind, a separate product with its own `kontext` CLI, server and `km_` tools. They are not KXMD and never use the `kxmd_*` tools. Each description starts with "KontextMind knowledge plane only, the separate kontext CLI and km_ tools, not KXMD" and says to use it only when the user names KontextMind, the `kontext` CLI or a `km_` tool, so a KXMD request never loads them. `plugins/kxmd/skills/SUITE.md` introduces them and `plugins/kxmd/skills/hints.json` holds their slash hints.

| Skill | Use it to |
|---|---|
| `kxmd-mind` | Route a KontextMind request to the matching knowledge-plane skill |
| `kxmd-query` | Search and read a mind with provenance |
| `kxmd-harvest` | Draft redacted session learnings into a mind |
| `kxmd-triage` | Work the KontextMind review queue |
| `kxmd-work` | Read or update tracker work state and handoffs |
| `kxmd-insights` | List or dismiss insights |
| `kxmd-projects` | Manage mind repositories and members |
| `kxmd-protocol` | Explain KontextMind contracts, trailers, trust modes and authorization |
| `kxmd-mind-setup` | Connect a machine to a KontextMind server with the `kontext` CLI |

`kxmd-mind-setup` was named `kxmd-setup` before; the old name has no alias. `kxmd-protocol` points to KontextMind's own documentation, which lives outside this repository.

## Bundled, governed and repo-local skills

| Kind | Where it lives | Who changes it |
|---|---|---|
| Suite skill | `plugins/kxmd/skills/`, shipped with the plugin and package | KXMD maintainers, in Git |
| Governed skill | `.kxmd/skills/` in your repository | Your runs propose it; a reviewer promotes it. See [Governed skills](governed-skills.md) |
| Repo-local skill | `.agents/skills/` in a repository, outside the suite | That repository's maintainers. Example: [Repository work delivery](../contributing/repo-work-delivery.md) |

Telemetry never promotes a skill of any kind.

## Import a skill from outside the repository

A directory that is not a suite skill, a governed skill, or a repo-local skill you already maintain goes through [Review a third-party skill or plugin](../contributing/third-party-skills.md) before it is committed. Run `kxmd skills audit` on that directory. The command flags unreferenced files, executables, binaries, hooks, install scripts, suspicious patterns, and a missing commit pin. A signature on one file does not cover the rest.

## Write skill descriptions

The description decides when a harness loads a skill, so every skill in the suite follows these rules:

- Say what the skill does and when to use it, key use case first, in at most 1,024 characters.
- Write a single line that parses as strict YAML. An unquoted value cannot contain `': '` anywhere.
- Do not add `allowed-tools`.
- Do not use retired product names, `pi-extensions` or `mcp__`.
- Do not teach `--issue` on token commands. `kxmd session brief` saves a 24-hour operator session token, so it is never an agent step; name it only under an `## Operator steps` heading.
- Knowledge-plane skills keep the KontextMind opening and closing sentences described above.

## Maintain the suite

Contributors edit skills in `plugins/kxmd/skills/`, the only source of truth.

1. Declare every skill directory in `plugins/kxmd/skill-suite.json` with `name`, `path`, `ownedCommands` and a 10 to 200 character `intent`.
2. When you add a top-level command, give it to exactly one skill.
3. Regenerate the Codex mirror with `scripts/emit-codex-artifacts.mjs`. It replaces the suite's directories in `.agents/skills/`, leaves unrelated skills alone, and fails closed on a missing, symlinked or malformed manifest.

CI checks that every command has one owner, every skill directory is declared, every description parses as strict YAML within the length limit, the knowledge-plane skills stay separate, taught verbs exist, and the mirror matches. See [Development](../contributing/development.md) for how to run those checks.

## Next steps

- Install the plugin or package: [Install](../start/install.md)
- Govern skills your runs produce: [Governed skills](governed-skills.md)
- Plugin settings, channels and tools: [KXMD plugin for Claude Code](../../plugins/kxmd/README.md)
- Every command a skill teaches: [CLI reference](../reference/cli-reference.md)
- Import a skill or plugin from outside this repository: [Review a third-party skill or plugin](../contributing/third-party-skills.md)
