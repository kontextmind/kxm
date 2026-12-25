---
schema: kxmd.doc.v1
id: plan-v2-cli-and-browser-state
type: plan
title: "Clean-Slate V2 CLI and Browser State Architecture"
project: kxmd
status: approved
owner: kxmd-core
created: "2026-12-24"
updated: "2026-12-24"
authority: decision
confidence: high
summary: "Converge OS-divergent KXMD config/state roots into ~/.kxmd/, introduce immutable ws_<24-hex> workspace UIDs, consolidate JSON bindings into WAL state.sqlite, enforce reference-only credential storage via KxmdAuthBroker, and harden Chromium Native Messaging + MV3 rehydration."
tags:
  - architecture
  - state
  - cli
  - browser-extension
  - wave-12
related:
  - implementation-plan.md
---

# Clean-Slate V2 CLI and Browser State Architecture

## Goal

Eliminate the five-root state sprawl across CLI, runtime, and browser bridge by
converging onto one unified `~/.kxmd/` layout (`kxmd.home-layout.v2`) with
immutable per-workspace UIDs, a single WAL-mode SQLite metadata store,
reference-only credential brokering, and resilient Chromium MV3 transport.

## Wave 12 Slices

1. **W12.1 — Unified Home Layout (`plugins/kxmd/src/state-paths.ts`)**:
   `resolveKxmdHome()` honors `KXMD_HOME` (absolute path required) or
   `~/.kxmd` across macOS, Linux, and Windows. `migrateLegacyStateToKxmdHome()`
   performs idempotent, non-destructive imports from `~/.config/kxmd` and legacy
   OS state roots, recording a receipt in `state.sqlite` while leaving original
   files untouched.
2. **W12.2 — Immutable Workspace UID (`plugins/kxmd/src/workspace-uid.ts`)**:
   Stores only an immutable `ws_<24-hex>` identity record in
   `<projectRoot>/.kxmd/workspace.json` (`kxmd.workspace-identity.v2`). Mutable
   runtime state (`runs/`, `cache/`, `snapshots/`) moves to
   `~/.kxmd/workspaces/<workspaceUid>/`, surviving directory moves, worktrees,
   and multiple clones.
3. **W12.3 — Consolidated WAL State Store (`plugins/kxmd/src/state-store.ts`)**:
   Replaces scattered `hub-binding.json`, `repository-bindings.json`, and
   watermark JSON files with `~/.kxmd/state.sqlite` opened via portable
   `DatabaseSync` (`WAL`, `synchronous = NORMAL`, `foreign_keys = ON`,
   `busy_timeout = 5000`).
4. **W12.4 — Reference-Only Auth Broker (`plugins/kxmd/src/auth-broker.ts`)**:
   `KxmdAuthBroker` dispatches `keychain://`, `op://` (no `--reveal`), and
   `env://` references across pluggable backends while rejecting raw secret
   literals and PEM blocks from metadata persistence.
5. **W12.5 — Native Messaging and Unix Socket Bridge (`plugins/kxmd/src/native-bridge.ts`, `plugins/kxmd/src/browser-bridge.ts`)**:
   Adds `com.kontextmind.kxmd.bridge` manifest management, length-prefixed stdio
   framing, `0600` Unix domain socket relay at `~/.kxmd/run/bridge.sock`, and
   multi-profile routing while preserving loopback TCP compatibility.
6. **W12.6 — MV3 Service Worker Rehydration (`plugins/kxmd/browser-extension/`)**:
   Persists `profileId` and session state in `chrome.storage.session`, probes
   live attachments via `chrome.debugger.getTargets()`, and automatically falls
   back from Native Messaging to loopback WebSocket.

## Verification

- `node --disable-warning=ExperimentalWarning --experimental-strip-types --test test/core/v2-state-foundation.test.ts`
- `node --disable-warning=ExperimentalWarning --experimental-strip-types --test test/core/browser-bridge.test.ts test/core/browser-bridge-v2.test.ts`
- `npm run check`
