---
schema: "kxmd.doc.v1"
id: "RES-PI-OMP-CONTEXT-COMPACTION"
type: "research"
title: "Pi 1.7.0 and omp compaction knobs kxmd can pass at spawn"
project: "kxmd"
status: "approved"
owner: "kxmd"
created: "2026-12-10"
updated: "2026-12-10"
authority: "evidence"
confidence: "verified"
summary: "Pi 1.7.0 cannot take a last-N tool-call or running-summary policy at spawn. omp can take a one-run config overlay, and that overlay is still a token budget."
tags: ["pi", "omp", "compaction", "context"]
related:
  - omp-config-settings-18.3.1.md
  - ../plan-pi-context-trimming.md
details:
  research_status: "complete"
  retrieved: "2026-12-10"
---

# Pi and omp context compaction, retrieved 2026-12-10

Pi-hosted routes such as `pi-qwen3-7-plus-openrouter` and `pi-glm-5-3-flash-openrouter` cannot be given `full`, `last-n`, or `last-n-summary` at spawn. The pinned Pi package compacts by a token budget stored in a settings file. Oh My Pi (`omp`) can load an extra settings file for one run, and that file still sets a token budget, not a count of tool calls.

This file records the documents that were read. No `pi` or `omp` binary was executed on the machine that wrote it. The product spawns whatever `pi` or `omp` is on `PATH`. The repository pins `@earendil-works/pi-coding-agent` `1.7.0` as a devDependency (`package.json`) and accepts any version as an optional peer.

## What the study measured

Lodha, Varnosfaderani, Chakraborty, and Mithal, Microsoft, "Less Context, Better Agents" ([arXiv:2606.10209](https://arxiv.org/abs/2606.10209), HTML dated 2026-06-08). The comparison that holds the user model fixed is a 50-task hotel-expense itemization benchmark in Dynamics 365 Finance and Operations, GPT-5, five runs:

| Arm | Policy | Complete itemization | Total tokens |
| --- | --- | --- | --- |
| C2 | Full history | 71.0% | 1,480,996 |
| C3 | Last 5 tool call/response pairs, earlier pairs dropped | 79.0% | 535,274 |
| C4 | Last 5 pairs plus a summary of the 3 most recently evicted interactions | 91.6% | 553,374 |

The authors describe this as evidence for one enterprise tool-use workflow, not a universal coding-agent result. The unit is a whole tool call/response pair. `N = 5` and summary window `W = 3` are counts of interactions, not token budgets.

## What KXMD does today

Dispatch context is capped at `DISPATCH_CONTEXT_BUDGET_TOKENS` (`4_000`) in `plugins/kxmd/src/dispatch-context.ts`. A formal context packet defaults `allocatedTokens` to `16000` when the caller omits `tokenBudget` (`plugins/kxmd/src/context-packet.ts`). Both bounds apply to the packet assembled before a step starts. Neither trims tool results inside a live Pi session.

A search of `plugins/kxmd/src` for `keepRecentTokens`, `dropUseless`, `supersedeReads`, and `compaction` finds no session-compaction policy. The Runtime supervisor constructs the one-shot producer (`plugins/kxmd/src/runtime-supervisor.ts`). The harness routing reference states that the Runtime runs Pi through that one-shot producer, and that the long-lived Pi producer is not called by the Runtime.

One-shot Pi argv is built in `plugins/kxmd/src/oneshot-producer.ts` and `plugins/kxmd/src/harness.ts`:

| Permission | Arguments kxmd adds, besides the model and `-p --mode json` |
| --- | --- |
| read-only | `--no-tools --no-extensions --no-skills --no-prompt-templates --no-context-files --no-session` |
| edit | `-a --no-extensions --no-skills --no-prompt-templates --no-session` |

The unused RPC producer (`plugins/kxmd/src/pi-producer.ts`) spawns `pi --mode rpc --name <display>` and optionally `--session-dir` and `--model`. The commands it sends are `prompt` and `abort`. It does not send `compact` or `set_auto_compaction`.

`parsePiOneShotUsage` records input, output, cache read, and cache write from the final assistant message, and stores `contextTokens` as `null`.

The named routes are harness `pi`:

| Route file | Model |
| --- | --- |
| `.kxmd/models/pi-qwen3-7-plus-openrouter.yaml` | `openrouter/qwen/qwen3.7-plus` |
| `.kxmd/models/pi-glm-5-3-flash-openrouter.yaml` | `openrouter/z-ai/glm-5.3-flash` |

`omp` is a separate catalog entry (`commands: ["omp"]`). Those two routes do not select it.

## Pi 1.7.0

Sources, all from the published `1.7.0` package unless noted:

- [Command line](https://cdn.jsdelivr.net/npm/@earendil-works/pi-coding-agent@1.7.0/docs/cli.md)
- [Settings](https://cdn.jsdelivr.net/npm/@earendil-works/pi-coding-agent@1.7.0/docs/settings.md)
- [Compaction](https://cdn.jsdelivr.net/npm/@earendil-works/pi-coding-agent@1.7.0/docs/compaction.md)
- [RPC](https://cdn.jsdelivr.net/npm/@earendil-works/pi-coding-agent@1.7.0/docs/rpc.md)
- [RPC commands](https://cdn.jsdelivr.net/npm/@earendil-works/pi-coding-agent@1.7.0/docs/rpc-commands.md)
- [Configuration](https://docs.pi.dev/latest/configuration) and [environment variables](https://docs.pi.dev/latest/environment-variables), same retrieval day

Compaction settings:

| Setting | Default | Role |
| --- | --- | --- |
| `compaction.enabled` | `true` | Automatic compaction |
| `compaction.reserveTokens` | `16384` | Compact when context exceeds the window minus this reserve |
| `compaction.keepRecentTokens` | `20000` | Recent tokens left unsummarized |
| `compaction.modelOverrides` | none | Per-`provider/modelId` token overrides |

They are read from `~/.pi/agent/settings.json` (or `PI_CODING_AGENT_DIR` / `--agent-dir`) and, after project trust, from `.pi/settings.json`. The CLI reference has no `--config`, no `keepRecentTokens` flag, and no last-N or summary-window flag. `dropUseless` and `supersedeReads` are absent from that settings reference.

`--agent-dir <dir>` replaces the whole agent directory: settings, auth, models, and resources. A directory that does not contain the operator's `auth.json` is a different login. Copying `auth.json` into a temporary directory would be a new credential path, and the settings written there would still be the token budget above.

After the process is up, RPC accepts:

- `{"type":"compact","customInstructions":"..."}` — one manual summary, using the settings-file token budget
- `{"type":"set_auto_compaction","enabled":true|false}` — automatic compaction on or off

Neither command sets a tool-call count or a summary window. The Runtime does not open this RPC session.

`-a` on the writer one-shot trusts project-local configuration for that process. A project `.pi/settings.json` would apply to every trusted Pi process in the checkout, not to one route. The read-only one-shot does not pass `-a`, so that file is not granted on the read-only path. Default project trust in the settings reference is `ask`.

## omp

Sources retrieved 2026-12-10:

- [CLI reference](https://omp.sh/docs/cli) — `--config <file>` loads an extra settings file for this run, is repeatable, and is not saved
- [Context and compaction](https://omp.sh/docs/context)
- [Settings](https://github.com/can1357/oh-my-pi/blob/main/docs/settings.md)

The checked-in extract [omp 18.3.1](omp-config-settings-18.3.1.md) (2026-09-25) already lists `compaction.keepRecentTokens`, `compaction.dropUseless`, and `compaction.supersedeReads`. The 2026-12-10 docs still describe those, plus `compaction.methodOrder` (`remote`, `snapcompact`, `handoff`, `shake`, `soft`) and `compaction.summaryMaxTokens`. `keepRecentTokens` remains a token budget (default `20000`). `dropUseless` and `supersedeReads` drop particular stale tool results. They do not keep the last N call/response pairs, and they do not summarize the last W evicted pairs.

kxmd's omp one-shot argv does not pass `--config`.

## Conclusion

There is no Pi spawn knob that can express the three policies. An omp `--config` overlay can change omp's token-budget compaction for an `omp` harness route. Using that overlay as if it were the Microsoft last-5-plus-summary arm would measure a different intervention. Route files, the writer roster, and the one-shot argv are unchanged. The blocked design is [plan-pi-context-trimming.md](../plan-pi-context-trimming.md).
