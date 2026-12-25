# Wave 11 clean-slate V2 architecture

Status: done. Horizon: soon.

Source: `plans/implementation-plan.md`.

Updated: 2026-12-25.

Ship the 7 clean-slate V2 architecture pillars: unified PostgreSQL schema, privilege split, immutable Firecracker + /32 TAP + SSH CA, zero-reload edge wake, Temporal sagas, single-binary TypeScript CLI/SDK bundle, and isolated tenant services.

## Tasks

### Unified PostgreSQL kxmd_v2 schema, RLS, and Temporal saga workflows

`v2-unified-state`. Status: done. Detail: ready.

Template: [architecture](../../../docs/templates/architecture.md).

Done criterion: None.

Evidence needed: None.

Evidence: `python/kxmd-control/tests/test_unified_state.py`.

### Native TypeScript remote client, hosted CLI commands, and single-binary bundler

`v2-sdk-bundle`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/remote-client.test.ts`.

## Blockers

None.

## Questions

None.

[Dashboard](../dashboard.md)
