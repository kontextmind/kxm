---
schema: "kxmd.doc.v1"
id: "PLAN-PI-CONTEXT-TRIMMING"
type: "feature"
title: "In-session context trimming for Pi-hosted routes"
project: "kxmd"
status: "blocked"
owner: "kxmd"
created: "2026-12-10"
updated: "2026-12-10"
authority: "hypothesis"
confidence: "high"
summary: "Blocked. Pi 1.7.0 has no spawn knob for full, last-n, or last-n-summary. Do not add a no-op contextPolicy or change the writer lineup."
tags: ["pi", "omp", "context", "evals", "routing"]
related:
  - evidence/pi-omp-context-compaction-2026-12-10.md
  - evidence/omp-config-settings-18.3.1.md
  - research-omp-config-schema.md
  - implementation-plan.md
  - ../docs/evals/writer-bakeoff-2026-10.md
  - ../docs/reference/harness-routing.md
depends_on:
  - evidence/pi-omp-context-compaction-2026-12-10.md
blocked_by: []
details:
  describes: "blocked"
  writer_route: "not started; Pi exposes no usable spawn knob"
  branch: "cursor/pi-context-trimming-evidence-db9f"
---

# In-session context trimming for Pi-hosted routes

Read [the evidence](evidence/pi-omp-context-compaction-2026-12-10.md) first.
This file is proposed work, and it is blocked. It is not scheduled in
[the execution tracker](implementation-plan.md).

## Status

**Blocked.** Pi 1.7.0, the package this repository pins, cannot take
`full`, `last-n`, or `last-n-summary` at spawn. This pull request is the
evidence note plus this plan. It does not add `contextPolicy`, does not
change one-shot or RPC argv, and does not change any route default or the
writer lineup.

## Request and acceptance

The request was an optional per-route `contextPolicy` of `full`, `last-n`,
or `last-n-summary`, mapped onto Pi or omp compaction knobs, plus a bake-off
on the same task set that reports completion, verify pass, tokens, latency,
`medianContextTokens`, and a small-sample significance check.

Acceptance for an implementation, once a knob exists:

- Omitted `contextPolicy` leaves argv, settings, and RPC commands unchanged.
- A set policy on a Pi route is passed through a documented spawn or RPC
  field that selects that policy, or the attempt records an explicit warning
  and does not pretend the policy ran.
- The writer lineup and every admitted route file stay as they are unless
  Eddie approves a lineup change.
- The bake-off scorer refuses to name a winner from an underpowered sample.
- `npm run lint:docs`, typecheck, and the unit suite cover the new code.
  Playwright, if a later change has a UI, runs on Obscura.

This document meets the blocked-path acceptance: the evidence is in
`plans/evidence/`, and the product behavior is unchanged.

## Why it is blocked

The policy names match the Microsoft study
([arXiv:2606.10209](https://arxiv.org/abs/2606.10209)):

| Policy | Study arm | Mechanism |
| --- | --- | --- |
| `full` | C2 | Keep the whole tool history |
| `last-n` | C3 | Keep the last 5 tool call/response pairs and drop the rest |
| `last-n-summary` | C4 | Keep those 5 pairs and summarize the 3 most recently evicted interactions |

Pi 1.7.0 compaction is `keepRecentTokens` (default 20000) plus an LLM summary
when context exceeds the window minus `reserveTokens` (default 16384). Those
values live in `settings.json`. The CLI has no overlay flag. RPC can compact
once or toggle automatic compaction. It cannot set N or W. `--agent-dir`
replaces auth and models along with settings, and the file it would point at
is still the token budget.

omp `--config` is a real one-run overlay, and it is the wrong instrument for
these routes. `pi-qwen3-7-plus-openrouter` and `pi-glm-5-3-flash-openrouter`
are harness `pi`. omp's `keepRecentTokens`, `dropUseless`, and
`supersedeReads` do not count tool calls. Scoring an omp token budget as if
it were C3 or C4 would over-read the study.

The Runtime also never starts the long-lived Pi RPC producer, so a
post-spawn `set_auto_compaction` would not run on a normal step even if it
could express the policy.

## Non-goals

- No change to `.kxmd/models/*.yaml`, `.kxmd/routes.yaml`, or role rosters.
- No silent fallback that bills another vendor.
- No copy of `auth.json` into a temporary agent directory.
- No project `.pi/settings.json` written by kxmd.
- No claim that the hotel-expense result predicts a KXMD writer task.

## Design to build when Pi grows a knob

Add optional `contextPolicy` on `kxmd.model.v2` (`schemas/model.schema.json`),
enum `full` | `last-n` | `last-n-summary`, omitted by default. Load it next
to the other route fields. Pass it only when the active harness documents a
matching control.

| Harness | `full` | `last-n` | `last-n-summary` |
| --- | --- | --- | --- |
| `pi`, today | no spawn field | no spawn field | no spawn field |
| `omp`, today | `compaction.enabled: false` is a token-compaction switch, not C2 | no tool-call count | no summary window of evicted pairs |

Until the Pi cell is a real field, do not ship the schema key. A key that
always warns is an unused contract.

When the field exists, the one-shot and RPC spawn paths record the policy on
the attempt (`providerMetadata.contextPolicy` and `contextPolicyApplied`:
`applied` or `unsupported`). `unsupported` is a warning on the attempt, and
the process argv stays the harness default. Do not fail the step closed for
an explicit experiment flag; do fail closed if a caller asks to require the
policy and the harness cannot apply it.

`last-n` needs a count. If the future Pi field is only `keepRecentTokens`,
that is a different policy and must be reported as `unsupported` for
`last-n` and `last-n-summary`.

## Bake-off, after the knob works

Reuse the writer bake-off layout under `docs/evals/`:

- `tasks.json` lists the same tasks for every arm. A task that did not run
  stays absent. A missing arm is not a zero.
- `score.py` reads committed raw results. It does not call a model.
- Report, per arm: completion rate, verify-pass rate, total tokens, latency,
  and `medianContextTokens`.
- Today's `parsePiOneShotUsage` stores `contextTokens: null`. The scorer
  must treat a null context reading as missing. A later parser change can
  copy Pi `contextUsage.tokens` when the event actually carries it. That
  parser change is part of the implementation, not this plan's landing.

Significance, so a six-task sample cannot crown a winner:

- Pair arms on `task id`. The estimand is the paired difference.
- Print a two-proportion z-test for completion and for verify pass:
  pooled proportion `p = (x1 + x2) / (n1 + n2)`,
  `z = (p1 - p2) / sqrt(p * (1 - p) * (1/n1 + 1/n2))`,
  two-sided. Skip the z-test when a pooled proportion is 0 or 1, or when
  either `n` is 0, and say why.
- Also print a paired bootstrap 95% interval for the completion difference
  (percentile, 10,000 resamples of the task-level paired outcomes, fixed
  seed recorded in the output).
- When either arm has fewer than 20 paired tasks, or the interval contains
  0, print `underpowered` and do not recommend a default change.
- The scorer never edits route files.

Document the flag in [harness routing](../docs/reference/harness-routing.md)
and the bake-off page in `docs/evals/` in the same change as the code.
Point both at this plan and at the evidence file.

## Roles

| Role | Who | This delivery |
| --- | --- | --- |
| Delivery lead | this change | Scope held to evidence plus plan |
| Documentation researcher | this change | Pi 1.7.0 package docs and current omp docs |
| Implementer | later writer | Starts only after a Pi knob exists |
| Test engineer | later writer | Schema, spawn argv, scorer |
| Reviewer | Fable and Sol, when implementation is proposed | Required for acceptance of code |

Lineup changes stay with Eddie.

## Validation for this delivery

- `node scripts/check-plan-links.mjs` and `npm run lint:docs` on the new
  Markdown.
- No unit test, because no source changed.
- No Playwright run, because no UI changed.
- `npm run verify` is the repository commit gate when source or `dist`
  changes. This delivery changes neither.

## Rollback

Revert the documentation commit. No migration, no route rewrite, no
generated bundle.
