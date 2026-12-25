# Roadmap

Updated: 2026-12-24.

Active blockers: 0. Active questions: 7. Later phases are excluded from both counts.

## Next

No open phase.

## Active phases

None.

## Later

### Cross-host

Status: later. Horizon: later.

Source: `plans/plan-cross-host-phase.md`.

Goal: Track D (trigger-gated): P0-P3 and P5-P6 are delivered. P4 stays behind its trigger (a cross-box request whose target is a role) and absorbs the intake contract follow-ups on OpenCode one-shot dispatch.

#### Open tasks

- `xhost-p4` P4 coordinator role intake via OpenCode one-shot (trigger-gated, absorbs intake follow-ups).

#### Blockers

- P4 stays behind its trigger: a cross-box request whose target is a role.

#### Questions

- P0, P1, P2, P3, P5, and P6 are delivered. P4 waits on a witnessed cross-box request targeting a role slot rather than a running peer process.

[Phase page](phases/06-cross-host.md)

## Phase index

| Phase | Status | Horizon | Page |
| --- | --- | --- | --- |
| Planner loop and lanes | done | soon | [page](phases/01-planner-loop.md) |
| Role authority from the v2 policy draft | done | soon | [page](phases/02-role-authority.md) |
| Python control plane and Temporal integration | done | soon | [page](phases/03-python-migration.md) |
| Greenfield infra | done | soon | [page](phases/04-greenfield-infra.md) |
| Per-tenant hosting | done | soon | [page](phases/05-per-tenant-hosting.md) |
| Cross-host | later | later | [page](phases/06-cross-host.md) |
| Workflow modes | done | soon | [page](phases/07-workflow-modes.md) |
| Usage and cost | done | soon | [page](phases/08-usage-cost.md) |
| Bare kxmd first run | done | soon | [page](phases/09-harness-first-run.md) |
| Studio screens for the shared hub | done | soon | [page](phases/10-studio-cloud-host.md) |
| Engine hardening and runtime hygiene | done | soon | [page](phases/11-still-open.md) |
| OpenCode harness cutover and unified CLI module | done | soon | [page](phases/12-opencode-unified-module.md) |

## Goal

Record the local-first KXMD shape that this checkout can show, and track the active engine, control-plane, onboarding, and trigger-gated phases after the 2026-12-24 task re-evaluation.

## Improvements

- Engine re-evaluation (2026-12-24): closed 18 delivered or superseded tasks and reorganized the 14 remaining tasks into four dependency-ordered tracks (A: core hardening/cost/episodes, B: PG+Temporal control plane, C: onboarding/modes, D: trigger-gated cross-host).
- Derive Runtime episodes and retrospectives directly from run-events.db read-only instead of introducing a fourth SQLite store.
- Enforce maxEstimatedCostUsd from prices.yaml alongside metered cost so budget caps actually halt OpenCode, Codex, and Antigravity runs.
- Scope declarative workflow modes to real portable skills and MCP tool filters intersected with kxmd.role.v2 presets instead of fictional host tool names.

## Architecture drift

Verified: 2026-12-24.

| Claim | Page | Status |
| --- | --- | --- |
| the legacy S3 producer test file is retired in favor of OpenCode one-shot coverage | `docs/roadmap/phases/05-per-tenant-hosting.md` | resolved |
| 18 open roadmap tasks were already delivered or superseded by hybrid, OpenCode, and portal Studio decisions | `plans/kxmd-roadmap/state.json` | resolved |

## Constraints

- Local offline hubs keep SQLite; hosted multi-workspace hub routes fold into PostgreSQL and Temporal in the Python control plane.
- The docs site binds only a tailnet address and is not published on a public edge.
- A draft plan does not change a phase gate unless the tracker selects the slice.
- No hostname, address, tenant name, email, or secret is written into this state file.

## Contacts

No confirmed contacts.

## History

- 2026-09-27: P4 opt-in fallback walk records routing.route_switched and continues the attempt.
- 2026-09-28: P3 tool policy landed (#378, v0.7.169). Cross-host P0 bind unblocked (#348, #375, #376). MG1 is off-repo. CI pause text retired.
- 2026-09-28: Land follow-up: verify names the failing check, and UNKNOWN merge state is polled until it resolves.
- 2026-09-28: kxmd supervise stores lane, pull request, CI, and backoff state and resumes it after a restart.
- 2026-10-11: The kxmd.config.v1 terminal editor now shares one owner-validated surface across the CLI and OMP/Pi.
- 2026-10-11: loop-dispatch completed: a live writer and both critics settled from verified drives, and the parent improvement report included all three lane attempts.
- 2026-10-11: MG1 Python control-plane source is checked in without host or guest install changes. OpenAPI and the Studio path inventory come from FastAPI, and PostgreSQL-backed CI is required. Node and SQLite remain authoritative.
- 2026-12-23: Hybrid product architecture locked: Python owns the top-level unified CLI and platform control plane while the TypeScript and SQLite runtime remains an embedded module. Full Node runtime retirement waves MG3-MG8 are superseded.
- 2026-12-23: OpenCode selected to replace both OMP and Pi harnesses alongside native Claude and Codex CLIs. Standalone Studio cloud hosting is superseded by consolidating Studio views into the primary web portal.
- 2026-12-24: Waves 0-4 complete: lockstep 0.7.231 unified CLI, OpenCode 2.6.7, isolated bot microVMs with scoped environments, per-workspace Studio, FTS5 knowledge store with review inbox, cron schedule dispatch, and PR sync checks.
- 2026-12-24: Engine re-evaluation closed 18 delivered or superseded tasks across omp, py, gf, studio, first-run, and open; replanned 14 remaining tasks into Tracks A-D.
