# KXMD Architecture

> Starter architecture doc for **KXMD** (`prj_kxmd_project`). Edit this file in Git; Cortex projects it read-only on sync.

## Core Boundaries
- **Control repository**: `.kxmd/`, `AGENTS.md`, `CLAUDE.md`, and `wiki/`.
- **Bot compute**: Dedicated Firecracker microVM with `/dev/vdb` secret-stripping project sync.
- **Agent CLIs**: `opencode` (`oc`), `claude`, `agy`, `grok`, and `codex`.
- **Per-VM Studio**: Served at `/_studio/` (this instance); fleet metrics & insights live on `kxmd.dev`.

## Overlaps & Sources of Truth
- Author rules and design docs in Git here; never treat Cortex chat summaries as the source of record.
- Update `.kxmd/gates.yaml` when adding build, lint, or browser checks.
