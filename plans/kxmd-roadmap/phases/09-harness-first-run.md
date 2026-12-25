# Bare kxmd first run

Status: done. Horizon: soon.

Source: `plans/plan-kxmd-harness-first-run.md`.

Updated: 2026-12-24.

Track A/C: P0 dependencies are landed and Option B hybrid workflow composition is skipped to keep static Git-reviewed workflows authoritative. Remaining work unifies TS/Python kxmd doctor and opens kxmd dash onboarding on an interactive TTY for OpenCode and native CLIs.

## Tasks

### P0 sequence gate: dependencies on main before any product change

`first-run-p0`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Cloud hub bind, workforce naming lint, P3/P4 policy enforcement, and OpenCode P5/P6 provenance and effort catalog are all landed.

Evidence needed: Commit or PR links in the plan change log.

Plan section: `plans/plan-kxmd-harness-first-run.md#6-sequence`.

Evidence: `scripts/workforce-lint.mjs`.

### P1 unify TypeScript module kxmd doctor with top-level Python CLI doctor

`first-run-p1`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Embedded TS CLI exposes read-only kxmd doctor --json (async harness auth/version probes, .kxmd project provenance, hub-binding scope) and merges cleanly into top-level Python kxmd doctor.

Evidence needed: Named doctor tests in test/core/cli.test.ts and python/kxmd-cli/tests/test_cli.py.

Plan section: `plans/plan-kxmd-harness-first-run.md#7-phases`.

Evidence: `test/core/cli.test.ts`.

### Bare kxmd interactive TTY opens dash onboarding for OpenCode and native CLIs

`first-run-wizard`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: On an interactive TTY, bare kxmd opens kxmd dash (showing OpenCode/native CLI readiness and login guidance on first run); non-TTY still exits 2; no secrets written into .kxmd; retired OMP/Pi/DeepSeek wizard scenes removed.

Evidence needed: CLI tests for TTY dash launch, non-TTY exit 2, --yes, and zero secret persistence.

Plan section: `plans/plan-kxmd-harness-first-run.md#4-target-experience`.

Evidence: `test/core/cli.test.ts`.

### P6 through P8 hybrid workflow catalog (skipped: static Git-reviewed workflows retained)

`first-run-hybrid`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Skipped by architectural decision: static Git-reviewed kxmd.workflow.v1 files and workspace starter templates remain sole workflow authority to preserve hash-pinned critic gates.

Evidence needed: Catalog tests and a receipt that names the workflow hash.

Plan section: `plans/plan-kxmd-harness-first-run.md#53-recommendation`.

Evidence: `plans/plan-kxmd-harness-first-run.md`.

## Blockers

None.

## Questions

- Option B hybrid workflow composer was skipped on 2026-12-24: static Git-reviewed kxmd.workflow.v1 files remain sole trust anchor.

[Dashboard](../dashboard.md)
