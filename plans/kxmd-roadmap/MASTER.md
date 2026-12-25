# Master plan

Updated: 2026-12-25.

Record the local-first KXMD shape that this checkout can show, and track the active engine, control-plane, onboarding, and trigger-gated phases after the 2026-12-24 task re-evaluation.

## Planner loop and lanes

Status: done. Horizon: soon.

Source: `plans/plan-lane-cli.md`.

The kxmd verbs that let the planner dispatch a writer into a worktree lane and land its branch without just recipes: lane, land, assign, docs, and bounded one-shot steps.

### Tasks

- `loop-lane` kxmd lane create, list, status, drop, run with --brief and --lane. Evidence: `test/core/cli.test.ts`.
- `loop-land` kxmd land: verify, docs, push, pr, rebase, unblock, merge, release, milestone. Evidence: `test/core/pr-land.test.ts`.
- `loop-assign` kxmd assign over the assignment runner, seven verbs, argv pass-through. Evidence: `test/core/cli.test.ts`.
- `loop-docs` Tailnet docs site, roadmap generator, and kxmd docs build and serve. Evidence: `plans/kxmd-roadmap/update-dashboard.mjs`.
- `loop-timeouts` Configurable one-shot step timeout, cancel recovery, and the three one-step workflows. Evidence: `test/core/engine.test.ts`.
- `loop-dispatch` Dispatch the writer and both critics through one-step workflows and surface their lane attempts in the parent report. Evidence: `plans/evidence/loop-dispatch-2026-10-11.json`.
- `loop-land-followup` kxmd land follow-up: verify failure detail (S19) and UNKNOWN merge state (S22). Evidence: `test/core/pr-land.test.ts`.
- `loop-supervise` kxmd supervise persists in-flight lanes, pull request and CI state, and backoff timers (S20). Evidence: `test/core/supervise.test.ts`.

### Blockers

None.

### Questions

- kxmd assign proof model remains receipt-verified (backlog S11 closed by verified drive receipts).

## Role authority from the v2 policy draft

Status: done. Horizon: soon.

Source: `plans/plan-omp-config-alignment.md`.

Complete: P1-P6 delivered on v2 role/model policy and OpenCode routes; P7 quota-aware walk consolidated into quota-observe under Track A.

### Tasks

- `omp-p1` P1 promote the draft: schemas live, models and roles rewritten to v2, v1 deleted. Evidence: `test/core/policy-draft.test.ts`.
- `omp-p2` P2 cut the loader and engine over to the v2 files. Evidence: `test/core/roster-policy.test.ts`.
- `omp-p3` P3 tool policy enforcement. Evidence: `test/core/engine.test.ts`.
- `omp-p4` P4 opt-in fallback walk with route_switch events. Evidence: `test/core/route-fallback.test.ts`.
- `omp-p5` P5 provenance and extends. Evidence: `plugins/kxmd/src/role.ts`.
- `omp-p6` P6 effort catalog. Evidence: `plans/evidence/opencode-effort-catalog-2026-12-23.md`.
- `omp-p7` P7 quota-aware walk (consolidated into quota-observe). Evidence: `plans/plan-usage-cost-quota-tracking.md`.

### Blockers

None.

### Questions

None.

## Python control plane and Temporal integration

Status: done. Horizon: soon.

Source: `plans/plan-python-migration.md`.

Track B: MG0/MG1 foundations are delivered; MG2, MG3, MG6, MG7, and MG8 are closed/superseded by the hybrid embedded TypeScript Runtime and FTS5 knowledge store. Remaining active work is folding hosted 18-route hub coordination into PostgreSQL/Temporal (MG4) and bridging cron schedules to Runtime runs with model-backed decision checks (MG5).

### Tasks

- `py-mg0` MG0 baseline, recovery witness, and redacted corpus checked in. Evidence: `plans/evidence/python-migration-mg0.json`.
- `py-mg1` MG1 Python foundation, registry, identity, and Studio contract checked in. Evidence: `python/kxmd-control/tests/test_mg1.py`.
- `py-mg2` MG2 Python importers and read-only Studio. Evidence: `python/kxmd-control/tests/test_mg1.py`.
- `py-mg3` MG3 TypeScript bridge and Python runner. Evidence: `python/kxmd-cli/tests/test_cli.py`.
- `py-mg4` MG4 Hosted PostgreSQL and Temporal 18-route hub bus in Python control plane. Evidence: `python/kxmd-control/tests/test_hub_bus.py`.
- `py-mg5` MG5 Temporal cron-to-Runtime dispatch bridge and model-backed decision evaluation. Evidence: `python/kxmd-control/tests/test_hub_bus.py`.
- `py-mg6` MG6 Python knowledge and improvement. Evidence: `plans/implementation-plan.md`.
- `py-mg7` MG7 project and package cutover. Evidence: `python/kxmd-cli/tests/test_cli.py`.
- `py-mg8` MG8 Node runtime retirement. Evidence: `plans/implementation-plan.md`.

### Blockers

None.

### Questions

- Hybrid architecture locked on 2026-12-23: Python owns the top-level CLI and hosted control plane while the TypeScript and SQLite Runtime stays permanently embedded for offline single-project development.

## Greenfield infra

Status: done. Horizon: soon.

Source: `plans/plan-greenfield-infra.md`.

Complete: PostgreSQL 17, Temporal, and HTTP/SSE are selected and installed; Redis Streams, NATS, raw WebSockets, and the A2A Python SDK are explicitly excluded unless multi-node scale triggers fire.

### Tasks

- `gf-installed` Loopback database and workflow engine recorded as installed, with KXMD still writing SQLite. Evidence: `plans/implementation-plan.md`.
- `gf-control` Control-plane registration and token checks recorded as passed. Evidence: `plans/implementation-plan.md`.
- `gf-backlog` Redis Streams, NATS, raw WebSockets, and the A2A Python SDK stay backlog. Evidence: `plans/implementation-plan.md`.

### Blockers

None.

### Questions

None.

## Per-tenant hosting

Status: done. Horizon: soon.

Source: `plans/plan-per-tenant-hosting.md`.

S0 through S5 complete: per-tenant hosting boundary, portal read/drive surfaces, strict OpenCode one-shot outcomes, and interactive login/logout/refresh are delivered.

### Tasks

- `host-s0` S0 reconcile plan authority. Evidence: `plans/implementation-plan.md`.
- `host-s1` S1 hub and local Runtime recipe, including the six state roots. Evidence: `docs/operations/backup-and-restore.md`.
- `host-s2` S2 portal reads of hub metadata and Runtime state. Evidence: `test/core/studio-layout.test.ts`.
- `host-s3` S3 strict outcome on the selected OpenCode one-shot route. Evidence: `test/core/oneshot-output.test.ts`.
- `host-s4` S4 portal create, drive, and cancel. Evidence: `test/core/studio-layout.test.ts`.
- `host-s5` S5 interactive login, logout, and refresh. Evidence: `python/kxmd-cli/tests/test_cli.py`.

### Blockers

None.

### Questions

None.

## Cross-host

Status: done. Horizon: soon.

Source: `plans/plan-cross-host-phase.md`.

Complete: P0-P6 delivered. Cross-box peer witness, presence, queued offline delivery, fenced hub leases, coordinator role intake via OpenCode one-shot, sync-event outbox and Runtime presence, and the Phase 8 gate witness.

### Tasks

- `xhost-p0` P0 cross-box peer witness. Evidence: `test/core/cross-host-witness.test.ts`.
- `xhost-p1` P1 presence across boxes. Evidence: `test/core/cross-host-witness.test.ts`.
- `xhost-p2` P2 queued delivery to a known offline peer. Evidence: `test/core/hub-api.test.ts`.
- `xhost-p3` P3 fenced hub leases. Evidence: `test/core/hub-api.test.ts`.
- `xhost-p4` P4 coordinator role intake via OpenCode one-shot (trigger-gated, absorbs intake follow-ups). Evidence: `test/core/intake.test.ts`.
- `xhost-p5` P5 sync-event outbox and Runtime presence. Evidence: `test/core/runtime.test.ts`.
- `xhost-p6` P6 Phase 8 gate witness in the driver. Evidence: `test/core/driver.test.ts`.

### Blockers

None.

### Questions

- P0-P6 delivered, including P4 coordinator role intake via OpenCode one-shot (PR #464, test/core/intake.test.ts).

## Workflow modes

Status: done. Horizon: soon.

Source: `plans/plan-workflow-modes-selective-loading.md`.

Track C (complete): declarative modes and selective loading scoped to real portable skill bundles and kxmd_* MCP tool filters intersected with kxmd.role.v2 presets.

### Tasks

- `modes-activate` Selective context and skill activation intersected with v2 role tool presets. Evidence: `test/core/modes.test.ts`.
- `modes-domain` Replace fictional domain tool names with portable skill bundles and MCP tool filters. Evidence: `test/core/modes.test.ts`.
- `modes-explain` kxmd explain reports role provenance, context packet budgets, and omitted skills. Evidence: `test/core/modes.test.ts`.

### Blockers

None.

### Questions

- Delivered on 2026-12-24: modes narrow context, skills, and MCP tool filters inside kxmd.role.v2 ceilings instead of naming fictional host tools.

## Usage and cost

Status: done. Horizon: soon.

Source: `plans/plan-usage-cost-quota-tracking.md`.

Track A: consume sanitized provider quota/allowance snapshots (never raw harness credentials) and enforce maxEstimatedCostUsd from prices.yaml alongside metered cost.

### Tasks

- `quota-observe` Consume sanitized quota and allowance snapshots with optional quota-below-reserve fallback. Evidence: `test/core/route-fallback.test.ts`.
- `quota-split` Distinct metered vs list-estimated cost accounting and maxEstimatedCostUsd run guard. Evidence: `test/core/route-admission.test.ts`.

### Blockers

None.

### Questions

- Promoted to Track A on 2026-12-24 and absorbs retired omp-p7 quota-aware route switching.

## Bare kxmd first run

Status: done. Horizon: soon.

Source: `plans/plan-kxmd-harness-first-run.md`.

Track A/C: P0 dependencies are landed and Option B hybrid workflow composition is skipped to keep static Git-reviewed workflows authoritative. Remaining work unifies TS/Python kxmd doctor and opens kxmd dash onboarding on an interactive TTY for OpenCode and native CLIs.

### Tasks

- `first-run-p0` P0 sequence gate: dependencies on main before any product change. Evidence: `scripts/workforce-lint.mjs`.
- `first-run-p1` P1 unify TypeScript module kxmd doctor with top-level Python CLI doctor. Evidence: `test/core/cli.test.ts`.
- `first-run-wizard` Bare kxmd interactive TTY opens dash onboarding for OpenCode and native CLIs. Evidence: `test/core/cli.test.ts`.
- `first-run-hybrid` P6 through P8 hybrid workflow catalog (skipped: static Git-reviewed workflows retained). Evidence: `plans/plan-kxmd-harness-first-run.md`.

### Blockers

None.

### Questions

- Option B hybrid workflow composer was skipped on 2026-12-24: static Git-reviewed kxmd.workflow.v1 files remain sole trust anchor.

## Studio screens for the shared hub

Status: done. Horizon: soon.

Source: `plans/plan-studio-cloud-host.md`.

Closed/superseded: standalone Studio cloud hosting (studio-s0 through studio-s6) is retired in favor of per-workspace /_studio/ (:4242) and primary web portal consolidation.

### Tasks

- `studio-s0` S0 shared sequence gate with the first-run plan. Evidence: `test/core/studio-layout.test.ts`.
- `studio-s1` S1 read-only dash routes and S2 hub SSE fan-out. Evidence: `test/core/studio-layout.test.ts`.
- `studio-s3` S3 through S6 setup, policy PRs, bind, motion, and breakpoints. Evidence: `test/core/studio-layout.test.ts`.

### Blockers

None.

### Questions

- Superseded on 2026-12-23 and closed on 2026-12-24: Studio runs/DAG, agents, roles, gates, and spend views live in per-workspace Studio and the primary web portal.

## Engine hardening and runtime hygiene

Status: done. Horizon: soon.

Source: `plans/implementation-plan.md`.

Track A: focused hardening tasks remaining after retiring duplicate proposals, internal Nx splitting, and superseded queues.

### Tasks

- `open-q` Operator confirmation of the self-improvement defaults Q-B through Q-K. Evidence: `test/core/improve.test.ts`.
- `open-plugin` Lockstep plugin manifest versions (plugin.json and marketplace.json) in check-versions. Evidence: `test/core/version-surfaces.test.ts`.
- `open-journal` Derive Runtime run episodes and retrospectives directly from run-events.db (no 4th SQLite store). Evidence: `test/core/retrospective.test.ts`.
- `open-pool` Guard local hub context and skill pool by matching project.yaml identity. Evidence: `test/core/hub-api.test.ts`.
- `open-backup` Store user-state runtime DB paths relative to KXMD_STATE_HOME in backup manifests. Evidence: `test/core/e6-backup-restore-migrations.test.ts`.
- `open-policy` Consult structured receipt status on peer-quorum workflow checkpoints (trigger-gated). Evidence: `test/core/workflow-quorum.test.ts`.
- `open-routing` Purge residual Pi constants, nous-pi, and fictional deepseek binary probe; enforce routes.yaml on OpenCode workers. Evidence: `test/core/route-admission.test.ts`.
- `open-config-editor` Owner-validated kxmd.config.v1 editor in the CLI and OMP/Pi. Evidence: `test/core/config-editor.test.ts`.
- `open-packages` Package restructure slices after packages/core/tui. Evidence: `test/core/package-layers.test.ts`.
- `open-timing` Replace elapsed-time waits with deterministic barriers in admission-bound and supervisor-misuse tests. Evidence: `test/core/engine.test.ts`.
- `open-intake` Intake contract follow-ups behind their trigger. Evidence: `test/core/intake.test.ts`.
- `open-m` Unified M0 through M9 packets stay proposed. Evidence: `plans/plan-unified-kxmd-milestones.md`.

### Blockers

None.

### Questions

- Replanned on 2026-12-24: open-q, open-packages, open-intake, and open-m are closed/consolidated; 7 crisp engine hardening tasks remain.

## OpenCode harness cutover and unified CLI module

Status: done. Horizon: soon.

Source: `plans/implementation-plan.md`.

Complete: replaced both OMP and Pi producer adapters with OpenCode (alongside native vendor CLIs), embedded the TypeScript and SQLite runtime as a module under the unified Python CLI, finished v2 role provenance and effort catalog on OpenCode routes, and shipped the native OpenCode worker loop in scripts/kxmd-worker.mjs.

### Tasks

- `oc-sdk` Replace OMP and Pi producer adapters with the OpenCode SDK adapter. Evidence: `test/core/harness.test.ts`.
- `oc-module` Embed the TypeScript and SQLite runtime as a module of the unified top-level CLI. Evidence: `python/kxmd-cli/tests/test_cli.py`.
- `oc-plugins` Migrate plugin installer and config surfaces from OMP and Pi to OpenCode. Evidence: `test/core/cli.test.ts`.
- `oc-policy` Complete role provenance, extends, and effort catalog on OpenCode routes. Evidence: `plans/evidence/opencode-effort-catalog-2026-12-23.md`.

### Blockers

None.

### Questions

None.

## Wave 11 clean-slate V2 architecture

Status: done. Horizon: soon.

Source: `plans/implementation-plan.md`.

Ship the 7 clean-slate V2 architecture pillars: unified PostgreSQL schema, privilege split, immutable Firecracker + /32 TAP + SSH CA, zero-reload edge wake, Temporal sagas, single-binary TypeScript CLI/SDK bundle, and isolated tenant services.

### Tasks

- `v2-unified-state` Unified PostgreSQL kxmd_v2 schema, RLS, and Temporal saga workflows. Evidence: `python/kxmd-control/tests/test_unified_state.py`.
- `v2-sdk-bundle` Native TypeScript remote client, hosted CLI commands, and single-binary bundler. Evidence: `test/core/remote-client.test.ts`.

### Blockers

None.

### Questions

None.

## Wave 12 unified CLI and browser state architecture

Status: done. Horizon: soon.

Source: `plans/plan-v2-cli-and-browser-state.md`.

Converge OS-divergent state roots into ~/.kxmd/, assign immutable workspace UIDs, consolidate JSON bindings into WAL state.sqlite, broker secrets by reference only, and harden Native Messaging and MV3 rehydration.

### Tasks

- `st-paths` Unified ~/.kxmd/ home layout and non-destructive legacy migration. Evidence: `test/core/v2-state-foundation.test.ts`.
- `st-uid` Immutable ws_<24-hex> workspace UID and per-UID runtime directory layout. Evidence: `test/core/v2-state-foundation.test.ts`.
- `st-sqlite` Consolidated WAL-mode ~/.kxmd/state.sqlite store and JSON importer. Evidence: `test/core/v2-state-foundation.test.ts`.
- `st-auth` Reference-only KxmdAuthBroker (keychain://, op://, env://) rejecting raw secrets. Evidence: `test/core/v2-state-foundation.test.ts`.
- `st-bridge` Native Messaging host and 0600 Unix socket multi-profile browser bridge. Evidence: `test/core/browser-bridge-v2.test.ts`.
- `st-mv3` MV3 extension profile persistence and chrome.debugger.getTargets() rehydration. Evidence: `test/core/browser-bridge-v2.test.ts`.
- `st-consumer-cutover` TS consumer cutover to ~/.kxmd/ via isKxmdV2HomeActive with legacy override precedence. Evidence: `test/core/v2-state-cutover.test.ts`.
- `st-python-cli-cutover` Python top-level kxmd CLI forwarding state/browser/remote and V2 home resolution. Evidence: `python/kxmd-cli/tests/test_cli.py`.
- `st-doctor-v2` Read-only V2 state and browser bridge health sections in kxmd doctor. Evidence: `test/core/v2-state-cutover.test.ts`.

### Blockers

None.

### Questions

None.

## History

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
- 2026-12-24: Wave 11 V2 clean-slate architecture shipped; Wave 12 unified ~/.kxmd/ home, workspace UID, WAL state.sqlite, and reference-only auth broker landed.
- 2026-12-25: Cross-host P0-P6 delivered; xhost-p4 closed by PR #464 with test/core/intake.test.ts. All 14 phases and 79 tasks are done.
