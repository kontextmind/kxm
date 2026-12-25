# Studio screens for the shared hub

Status: done. Horizon: soon.

Source: `plans/plan-studio-cloud-host.md`.

Updated: 2026-12-25.

Closed/superseded: standalone Studio cloud hosting (studio-s0 through studio-s6) is retired in favor of per-workspace /_studio/ (:4242) and primary web portal consolidation.

## Tasks

### S0 shared sequence gate with the first-run plan

`studio-s0`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Superseded by per-workspace Studio and primary web portal consolidation.

Evidence needed: None.

Plan section: `plans/plan-studio-cloud-host.md#9-sequence`.

Evidence: `test/core/studio-layout.test.ts`.

### S1 read-only dash routes and S2 hub SSE fan-out

`studio-s1`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Superseded by per-workspace Studio and primary web portal consolidation.

Evidence needed: None.

Plan section: `plans/plan-studio-cloud-host.md#10-phases`.

Evidence: `test/core/studio-layout.test.ts`.

### S3 through S6 setup, policy PRs, bind, motion, and breakpoints

`studio-s3`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Superseded by per-workspace Studio and primary web portal consolidation.

Evidence needed: None.

Plan section: `plans/plan-studio-cloud-host.md#7-design-motion-and-accessibility`.

Evidence: `test/core/studio-layout.test.ts`.

## Blockers

None.

## Questions

- Superseded on 2026-12-23 and closed on 2026-12-24: Studio runs/DAG, agents, roles, gates, and spend views live in per-workspace Studio and the primary web portal.

[Dashboard](../dashboard.md)
