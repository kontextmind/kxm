# Wave 12 unified CLI and browser state architecture

Status: done. Horizon: soon.

Source: `plans/plan-v2-cli-and-browser-state.md`.

Updated: 2026-12-25.

Converge OS-divergent state roots into ~/.kxmd/, assign immutable workspace UIDs, consolidate JSON bindings into WAL state.sqlite, broker secrets by reference only, and harden Native Messaging and MV3 rehydration.

## Tasks

### Unified ~/.kxmd/ home layout and non-destructive legacy migration

`st-paths`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `test/core/v2-state-foundation.test.ts`.

### Immutable ws_<24-hex> workspace UID and per-UID runtime directory layout

`st-uid`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `test/core/v2-state-foundation.test.ts`.

### Consolidated WAL-mode ~/.kxmd/state.sqlite store and JSON importer

`st-sqlite`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `test/core/v2-state-foundation.test.ts`.

### Reference-only KxmdAuthBroker (keychain://, op://, env://) rejecting raw secrets

`st-auth`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `test/core/v2-state-foundation.test.ts`.

### Native Messaging host and 0600 Unix socket multi-profile browser bridge

`st-bridge`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `test/core/browser-bridge-v2.test.ts`.

### MV3 extension profile persistence and chrome.debugger.getTargets() rehydration

`st-mv3`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `test/core/browser-bridge-v2.test.ts`.

### TS consumer cutover to ~/.kxmd/ via isKxmdV2HomeActive with legacy override precedence

`st-consumer-cutover`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `test/core/v2-state-cutover.test.ts`.

### Python top-level kxmd CLI forwarding state/browser/remote and V2 home resolution

`st-python-cli-cutover`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `python/kxmd-cli/tests/test_cli.py`.

### Read-only V2 state and browser bridge health sections in kxmd doctor

`st-doctor-v2`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/plan-v2-cli-and-browser-state.md#wave-12-slices`.

Evidence: `test/core/v2-state-cutover.test.ts`.

## Blockers

None.

## Questions

None.

[Dashboard](../dashboard.md)
