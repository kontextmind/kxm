# KXMD schemas

These draft 2020-12 JSON Schemas validate parsed YAML configuration, bounded
Runtime-local records, and JSON events/results for the planned KXMD contract.

| Schema | Identity |
|---|---|
| `project.schema.json` | `kxmd.project.v1` |
| `repository.schema.json` | `kxmd.repository.v1` |
| `agent.schema.json` | `kxmd.agent.v1` |
| `model.schema.json` | `kxmd.model.v2` |
| `role.schema.json` | `kxmd.role.v2` |
| `environment.schema.json` | `kxmd.environment.v1` |
| `workflow.schema.json` | `kxmd.workflow.v1` |
| `template-provenance.schema.json` | `kxmd.template-provenance.v1` |
| `local-repository-bindings.schema.json` | `kxmd.local-repository-bindings.v1` |
| `lanes.schema.json` | `kxmd.lanes.v1` |
| `init-operation.schema.json` | `kxmd.init-operation.v1` |
| `permission-diff.schema.json` | `kxmd.permission-diff.v1` |
| `run-event.schema.json` | `kxmd.run-event.v1` |
| `coordinator.schema.json` | `kxmd.coordinator.v1` |
| `intake-message.schema.json` | `kxmd.intake-message.v1` |
| `sync-event.schema.json` | `kxmd.sync-event.v1` |
| `assignment-result.schema.json` | `kxmd.assignment-result.v1` |
| `delivery-manifest.schema.json` | `kxmd.delivery-manifest.v1` |
| `context-candidate.schema.json` | `kxmd.context-candidate.v1` |
| `candidate.schema.json` | `kxmd.candidate.v1` |
| `doc.schema.json` | `kxmd.doc.v1` |

`doc.schema.json` validates `kxmd.doc.v1` Markdown frontmatter. Status is
`draft`, `in_review`, `approved`, `blocked`, `superseded`, or `archived`.
Decision records may also use `proposed`, `accepted`, `deprecated`, or
`rejected`.

`common.schema.json` supplies bounded shared definitions. JSON Schema is only
one validation layer; cross-file references, state-machine semantics,
permission diffs, model diversity, path portability, and snapshot reproduction
are deterministic semantic checks described in
[`docs/contracts/validation.md`](../docs/contracts/validation.md).

Unknown fields fail closed. A new field requires a reviewed schema revision;
do not add generic metadata escape hatches to event or synchronization payloads.

`kxmd.run-event.v1` `run.created` records declared inventory as `repositoryIds`
and `executorIds` (empty executor inventory is valid). `repositories` /
`executors` object arrays remain optional prepared snapshots/resolutions and
are not emitted by the D2 engine. `memoryRevision` is required;
`ctxrev_absent` is the explicit none value until E5. D2 event types have
closed payload contracts for the identity, status, and result fields the
engine emits. `assignment.result_recorded` requires `assignmentId` and
`resultClass`; class `outcome` requires `outcome`, and the non-outcome
classes forbid it. Shared future event types stay in the enum; this slice
does not emit `waiting` or `blocked_uncertain` run transitions.
