# Python control plane and Temporal integration

Status: done. Horizon: soon.

Source: `plans/plan-python-migration.md`.

Updated: 2026-12-24.

Track B: MG0/MG1 foundations are delivered; MG2, MG3, MG6, MG7, and MG8 are closed/superseded by the hybrid embedded TypeScript Runtime and FTS5 knowledge store. Remaining active work is folding hosted 18-route hub coordination into PostgreSQL/Temporal (MG4) and bridging cron schedules to Runtime runs with model-backed decision checks (MG5).

## Tasks

### MG0 baseline, recovery witness, and redacted corpus checked in

`py-mg0`. Status: done. Detail: ready.

Template: [test-report](../../../docs/templates/test-report.md).

Done criterion: The baseline, restore witness, and redacted corpus are reproducible from checked-in evidence without exposing live credentials.

Evidence needed: plans/evidence/python-migration-mg0.json and plans/evidence/python-migration-mg0-corpus.json

Evidence: `plans/evidence/python-migration-mg0.json`.

### MG1 Python foundation, registry, identity, and Studio contract checked in

`py-mg1`. Status: done. Detail: ready.

Template: [test-report](../../../docs/templates/test-report.md).

Done criterion: Wrong-tenant and caller-selected infrastructure are denied; a published revision round-trips; OpenAPI and the Studio path inventory match the FastAPI app and the checked generator emits the revision helper; only an owner or admin can rename a tenant; tokens require exp; registration removal leaves source state untouched and later registry calls return registration_unavailable. Host and guest install changes are outside this slice.

Evidence needed: python/kxmd-control/tests/test_mg1.py, test/core/studio-layout.test.ts, and the Python/PostgreSQL lane in .github/workflows/ci.yml

Evidence: `python/kxmd-control/tests/test_mg1.py`.

### MG2 Python importers and read-only Studio

`py-mg2`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Superseded by hybrid architecture: portal reads guest Runtime envelopes directly and per-workspace Studio serves local views without a Python Studio importer.

Evidence needed: None.

Evidence: `python/kxmd-control/tests/test_mg1.py`.

### MG3 TypeScript bridge and Python runner

`py-mg3`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Delivered via unified Python CLI embedding the TypeScript and SQLite Runtime module; full Python runner rewrite retired.

Evidence needed: None.

Evidence: `python/kxmd-cli/tests/test_cli.py`.

### MG4 Hosted PostgreSQL and Temporal 18-route hub bus in Python control plane

`py-mg4`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Fold the 18 allowlisted presence, durable inbox, and fenced lease routes into the Python control plane over PostgreSQL and Temporal while keeping local SQLite hub mode for offline single-project development.

Evidence needed: Python control-plane integration tests for presence, queued messages, and fenced leases against PostgreSQL and Temporal.

Evidence: `python/kxmd-control/tests/test_hub_bus.py`.

### MG5 Temporal cron-to-Runtime dispatch bridge and model-backed decision evaluation

`py-mg5`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Due 5-field cron schedules dispatch real workspace or worker Runtime runs via Temporal, harvest run episodes into the review inbox, and replace hash-placeholder decision checks with model-backed evaluation.

Evidence needed: End-to-end scheduled run receipt test and model-backed decision evaluation test.

Evidence: `python/kxmd-control/tests/test_hub_bus.py`.

### MG6 Python knowledge and improvement

`py-mg6`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Delivered via Python FTS5 knowledge retrieval, Git-to-knowledge projection, universal context packets, and the governed self-improvement review inbox.

Evidence needed: None.

Evidence: `plans/implementation-plan.md`.

### MG7 project and package cutover

`py-mg7`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Delivered via unified top-level Python CLI, single user config directory, and lockstep package release verification.

Evidence needed: None.

Evidence: `python/kxmd-cli/tests/test_cli.py`.

### MG8 Node runtime retirement

`py-mg8`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Retired by hybrid architecture decision: the event-sourced TypeScript Runtime and MCP server remain permanently embedded rather than rewritten.

Evidence needed: None.

Evidence: `plans/implementation-plan.md`.

## Blockers

None.

## Questions

- Hybrid architecture locked on 2026-12-23: Python owns the top-level CLI and hosted control plane while the TypeScript and SQLite Runtime stays permanently embedded for offline single-project development.

[Dashboard](../dashboard.md)
