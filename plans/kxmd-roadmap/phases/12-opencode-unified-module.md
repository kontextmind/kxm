# OpenCode harness cutover and unified CLI module

Status: done. Horizon: soon.

Source: `plans/implementation-plan.md`.

Updated: 2026-12-25.

Complete: replaced both OMP and Pi producer adapters with OpenCode (alongside native vendor CLIs), embedded the TypeScript and SQLite runtime as a module under the unified Python CLI, finished v2 role provenance and effort catalog on OpenCode routes, and shipped the native OpenCode worker loop in scripts/kxmd-worker.mjs.

## Tasks

### Replace OMP and Pi producer adapters with the OpenCode SDK adapter

`oc-sdk`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/harness.test.ts`.

### Embed the TypeScript and SQLite runtime as a module of the unified top-level CLI

`oc-module`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: None.

Evidence needed: None.

Evidence: `python/kxmd-cli/tests/test_cli.py`.

### Migrate plugin installer and config surfaces from OMP and Pi to OpenCode

`oc-plugins`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/cli.test.ts`.

### Complete role provenance, extends, and effort catalog on OpenCode routes

`oc-policy`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: None.

Evidence needed: None.

Evidence: `plans/evidence/opencode-effort-catalog-2026-12-23.md`.

## Blockers

None.

## Questions

None.

[Dashboard](../dashboard.md)
