# Role authority from the v2 policy draft

Status: done. Horizon: soon.

Source: `plans/plan-omp-config-alignment.md`.

Updated: 2026-12-25.

Complete: P1-P6 delivered on v2 role/model policy and OpenCode routes; P7 quota-aware walk consolidated into quota-observe under Track A.

## Tasks

### P1 promote the draft: schemas live, models and roles rewritten to v2, v1 deleted

`omp-p1`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: just verify green; every .kxmd/roles and .kxmd/models file validates through validatePolicyDraft with the developer ceilings; role list, get, add, modify, remove read and write v2 only.

Evidence needed: The validator test named in the P1 row and the CHANGELOG entry.

Plan section: `plans/plan-omp-config-alignment.md#5-phases`.

Evidence: `test/core/policy-draft.test.ts`.

### P2 cut the loader and engine over to the v2 files

`omp-p2`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: roster-policy.mjs and engine.ts read roles and routes from the v2 files at origin/main; roster.yaml and the justfile literals are gone.

Evidence needed: test/core/roster-policy.test.ts rewritten, one engine test per refusal path.

Plan section: `plans/plan-omp-config-alignment.md#5-phases`.

Evidence: `test/core/roster-policy.test.ts`.

### P3 tool policy enforcement

`omp-p3`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: A step whose tool preset is wider than its role permission is refused at load and again at dispatch, before a producer starts. Landed in #378, published v0.7.169.

Evidence needed: A fixture per preset pair.

Plan section: `plans/plan-omp-config-alignment.md#5-phases`.

Evidence: `test/core/engine.test.ts`.

### P4 opt-in fallback walk with route_switch events

`omp-p4`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: An attempt continues on the next admitted route when the role opts in, and the reports show the switch.

Evidence needed: Simulated 429 and transport fixtures.

Plan section: `plans/plan-omp-config-alignment.md#5-phases`.

Evidence: `test/core/route-fallback.test.ts`.

### P5 provenance and extends

`omp-p5`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Role files carry per-field and per-roster provenance and resolve cycle-guarded extends chains.

Evidence needed: Unit tests.

Evidence: `plugins/kxmd/src/role.ts`.

### P6 effort catalog

`omp-p6`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Harness effort ceilings are probed and invalid efforts are rejected at edit and policy-validation time.

Evidence needed: Probe evidence under plans/evidence and a validator test.

Evidence: `plans/evidence/opencode-effort-catalog-2026-12-23.md`.

### P7 quota-aware walk (consolidated into quota-observe)

`omp-p7`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Retired under OMP alignment and consolidated into quota-observe on OpenCode and native routes.

Evidence needed: The usage-cost plan's gate.

Evidence: `plans/plan-usage-cost-quota-tracking.md`.

## Blockers

None.

## Questions

None.

[Dashboard](../dashboard.md)
