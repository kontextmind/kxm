# Cross-host

Status: done. Horizon: soon.

Source: `plans/plan-cross-host-phase.md`.

Updated: 2026-12-25.

Complete: P0-P6 delivered. Cross-box peer witness, presence, queued offline delivery, fenced hub leases, coordinator role intake via OpenCode one-shot, sync-event outbox and Runtime presence, and the Phase 8 gate witness.

## Tasks

### P0 cross-box peer witness

`xhost-p0`. Status: done. Detail: scoped.

Template: `none`.

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/cross-host-witness.test.ts`.

### P1 presence across boxes

`xhost-p1`. Status: done. Detail: scoped.

Template: `none`.

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/cross-host-witness.test.ts`.

### P2 queued delivery to a known offline peer

`xhost-p2`. Status: done. Detail: scoped.

Template: `none`.

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/hub-api.test.ts`.

### P3 fenced hub leases

`xhost-p3`. Status: done. Detail: scoped.

Template: `none`.

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/hub-api.test.ts`.

### P4 coordinator role intake via OpenCode one-shot (trigger-gated, absorbs intake follow-ups)

`xhost-p4`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: When a cross-box request targets a role slot, versioned coordinator history, durable arrival_seq, byte-bounded read checks, and outbound hub-to-intake pull dispatch once via the audited OpenCode one-shot route and reply from the verified receipt.

Evidence needed: test/core/intake.test.ts and test/core/oneshot-producer.test.ts cases once the cross-box role trigger fires.

Evidence: `test/core/intake.test.ts`.

### P5 sync-event outbox and Runtime presence

`xhost-p5`. Status: done. Detail: scoped.

Template: `none`.

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/runtime.test.ts`.

### P6 Phase 8 gate witness in the driver

`xhost-p6`. Status: done. Detail: scoped.

Template: `none`.

Done criterion: None.

Evidence needed: None.

Evidence: `test/core/driver.test.ts`.

## Blockers

None.

## Questions

- P0-P6 delivered, including P4 coordinator role intake via OpenCode one-shot (PR #464, test/core/intake.test.ts).

[Dashboard](../dashboard.md)
