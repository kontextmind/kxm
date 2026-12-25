# Workflow modes

Status: done. Horizon: soon.

Source: `plans/plan-workflow-modes-selective-loading.md`.

Updated: 2026-12-25.

Track C (complete): declarative modes and selective loading scoped to real portable skill bundles and kxmd_* MCP tool filters intersected with kxmd.role.v2 presets.

## Tasks

### Selective context and skill activation intersected with v2 role tool presets

`modes-activate`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Active major mode selects context files, prompt snippets, and skill bundles in context-packet assembly while intersecting strictly with kxmd.role.v2 tool presets.

Evidence needed: Context-packet and adapter tests proving unused optional skills stay unloaded and role ceilings cannot widen.

Evidence: `test/core/modes.test.ts`.

### Replace fictional domain tool names with portable skill bundles and MCP tool filters

`modes-domain`. Status: done. Detail: scoped.

Template: `bug-fix`.

Done criterion: Domains in modes.ts map to real portable skill bundles and kxmd_* MCP tool subsets rather than non-existent host tool names.

Evidence needed: modes.test.ts verifying domain resolution against real MCP and skill registries.

Evidence: `test/core/modes.test.ts`.

### kxmd explain reports role provenance, context packet budgets, and omitted skills

`modes-explain`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: kxmd explain --json and text output report effective role provenance, loaded vs omitted skill/context token budgets, estimator identity, and price catalog status.

Evidence needed: CLI explain test covering role provenance, omitted bundles, and stale/verified catalog labels.

Evidence: `test/core/modes.test.ts`.

## Blockers

None.

## Questions

- Delivered on 2026-12-24: modes narrow context, skills, and MCP tool filters inside kxmd.role.v2 ceilings instead of naming fictional host tools.

[Dashboard](../dashboard.md)
