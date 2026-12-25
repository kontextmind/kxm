# Engine hardening and runtime hygiene

Status: done. Horizon: soon.

Source: `plans/implementation-plan.md`.

Updated: 2026-12-24.

Track A: focused hardening tasks remaining after retiring duplicate proposals, internal Nx splitting, and superseded queues.

## Tasks

### Operator confirmation of the self-improvement defaults Q-B through Q-K

`open-q`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Confirmed: proposal-only promotion readiness, lexical BM25 retrieval, bounded dispatch context packets, and size-only hub logging are ratified and live.

Evidence needed: None.

Evidence: `test/core/improve.test.ts`.

### Lockstep plugin manifest versions (plugin.json and marketplace.json) in check-versions

`open-plugin`. Status: done. Detail: scoped.

Template: `bug-fix`.

Done criterion: Bump Claude Code and OpenCode plugin manifests in lockstep with package.json verified by scripts/check-versions.mjs while keeping unverified hook-only tools unpublished.

Evidence needed: test/core/version-surfaces.test.ts and commands-drift.test.ts.

Evidence: `test/core/version-surfaces.test.ts`.

### Derive Runtime run episodes and retrospectives directly from run-events.db (no 4th SQLite store)

`open-journal`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Fold terminal run-events.db logs read-only into .kxmd/episodes/<runId>.json and retrospective exports so kxmd improve report covers local Runtime runs without adding a new database.

Evidence needed: test/core/retrospective.test.ts and improve.test.ts covering terminal Runtime runs.

Evidence: `test/core/retrospective.test.ts`.

### Guard local hub context and skill pool by matching project.yaml identity

`open-pool`. Status: done. Detail: scoped.

Template: `bug-fix`.

Done criterion: Local hub serves working-tree .kxmd/memory and .kxmd/skills only when caller projectId matches the hub checkout project.yaml id, preventing cross-project context bleed.

Evidence needed: test/core/hub-api.test.ts cross-project context isolation test.

Evidence: `test/core/hub-api.test.ts`.

### Store user-state runtime DB paths relative to KXMD_STATE_HOME in backup manifests

`open-backup`. Status: done. Detail: scoped.

Template: `bug-fix`.

Done criterion: kxmd backup records user-state runtime stores relative to the state root and kxmd restore remaps them cleanly onto a target state directory.

Evidence needed: test/core/e6-backup-restore-migrations.test.ts cross-root restore test.

Evidence: `test/core/e6-backup-restore-migrations.test.ts`.

### Consult structured receipt status on peer-quorum workflow checkpoints (trigger-gated)

`open-policy`. Status: done. Detail: scoped.

Template: `bug-fix`.

Done criterion: Peer-evidence settlement verifies structured pass status on workflowContext replies when a workflow gates acceptance on peer quorum.

Evidence needed: test/core/workflow-quorum.test.ts failed-peer rejection case.

Evidence: `test/core/workflow-quorum.test.ts`.

### Purge residual Pi constants, nous-pi, and fictional deepseek binary probe; enforce routes.yaml on OpenCode workers

`open-routing`. Status: done. Detail: scoped.

Template: `bug-fix`.

Done criterion: Remove legacy PI_ALLOWED_PROVIDERS/nous-pi.ts/package.json pi keys and unbacked deepseek binary probe, leaving .kxmd/routes.yaml as sole route admission across drives and scripts/kxmd-worker.mjs.

Evidence needed: test/core/harness.test.ts and route-admission.test.ts.

Evidence: `test/core/route-admission.test.ts`.

### Owner-validated kxmd.config.v1 editor in the CLI and OMP/Pi

`open-config-editor`. Status: done. Detail: ready.

Template: [feature](../../../docs/templates/feature.md).

Done criterion: None.

Evidence needed: None.

Plan section: `plans/implementation-plan.md#tracking-working-tree-not-a-release`.

Evidence: `test/core/config-editor.test.ts`.

### Package restructure slices after packages/core/tui

`open-packages`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Closed by architectural decision: @kontextmind/kxmd ships as one embedded module with no external subpackage consumers beyond packages/core/tui; further internal splitting skipped to avoid build churn.

Evidence needed: None.

Evidence: `test/core/package-layers.test.ts`.

### Replace elapsed-time waits with deterministic barriers in admission-bound and supervisor-misuse tests

`open-timing`. Status: done. Detail: scoped.

Template: `bug-fix`.

Done criterion: Both remaining timing-sensitive assertions use deterministic barriers or injected clocks with zero load-induced flakes under concurrency 4.

Evidence needed: test/core/runtime-supervisor.test.ts deterministic barrier assertions.

Evidence: `test/core/engine.test.ts`.

### Intake contract follow-ups behind their trigger

`open-intake`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Consolidated into xhost-p4 behind the cross-box role-intake trigger to eliminate duplicate tracking.

Evidence needed: None.

Evidence: `test/core/intake.test.ts`.

### Unified M0 through M9 packets stay proposed

`open-m`. Status: done. Detail: scoped.

Template: `adr`.

Done criterion: Demoted 36-fork catalog closed as reference-only design record; all selected MVP, OpenCode, unified CLI, and knowledge slices are tracked and delivered in primary phases.

Evidence needed: None.

Evidence: `plans/plan-unified-kxmd-milestones.md`.

## Blockers

None.

## Questions

- Replanned on 2026-12-24: open-q, open-packages, open-intake, and open-m are closed/consolidated; 7 crisp engine hardening tasks remain.

[Dashboard](../dashboard.md)
