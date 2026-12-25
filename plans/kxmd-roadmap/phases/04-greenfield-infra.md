# Greenfield infra

Status: done. Horizon: soon.

Source: `plans/plan-greenfield-infra.md`.

Updated: 2026-12-25.

Complete: PostgreSQL 17, Temporal, and HTTP/SSE are selected and installed; Redis Streams, NATS, raw WebSockets, and the A2A Python SDK are explicitly excluded unless multi-node scale triggers fire.

## Tasks

### Loopback database and workflow engine recorded as installed, with KXMD still writing SQLite

`gf-installed`. Status: done. Detail: scoped.

Template: `none`.

Done criterion: None.

Evidence needed: None.

Evidence: `plans/implementation-plan.md`.

### Control-plane registration and token checks recorded as passed

`gf-control`. Status: done. Detail: scoped.

Template: `none`.

Done criterion: None.

Evidence needed: None.

Evidence: `plans/implementation-plan.md`.

### Redis Streams, NATS, raw WebSockets, and the A2A Python SDK stay backlog

`gf-backlog`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Closed by architectural exclusion: PostgreSQL 17, Temporal, and HTTP/SSE are the selected stack; Redis Streams, NATS, raw WebSockets, and the A2A SDK are rejected unless multi-node fan-in triggers fire.

Evidence needed: None.

Evidence: `plans/implementation-plan.md`.

## Blockers

None.

## Questions

None.

[Dashboard](../dashboard.md)
