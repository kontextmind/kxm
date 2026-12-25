---
title: Architecture overview
summary: How the hub, harnesses, MCP plugin, and Runtime engine connect on this checkout.
tags: [architecture, hub, runtime, mcp]
updated: "2026-10-17"
sources:
  - docs/architecture/platform.md
  - docs/architecture/agent-path.md
  - docs/concepts/architecture.md
  - docs/contracts/README.md
  - docs/contracts/architecture.md
  - plugins/kxmd/README.md
  - plugins/kxmd/src/engine.ts
  - plugins/kxmd/src/hub.ts
  - plugins/kxmd/src/mcp-server.ts
  - plugins/kxmd/src/oneshot-producer.ts
  - python/kxmd-control/src/kxmd_control/api.py
  - plans/research-a2a-cross-host.md
---

# Architecture overview

KXMD on this checkout is local-first. The operator entry is the `kxmd` CLI (`plugins/kxmd/src/cli.ts`, launched through `scripts/kxmd.mjs`). Reviewed configuration lives in Git under `.kxmd/`.

```mermaid
flowchart LR
  cli["kxmd CLI"]
  hub["Node hub"]
  sup["Runtime supervisor"]
  eng["workflow engine"]
  mcp["MCP plugin"]
  shot["one-shot harness"]
  control["Python control API"]
  cli -->|"kxmd hub start"| hub
  mcp -->|"HTTP to hub"| hub
  cli -->|"kxmd run"| sup
  sup --> eng
  eng -->|"spawn producer"| shot
  cli -->|"optional account read"| control
```

## Hub

The hub is one Node.js HTTP and server-sent-events process. `scripts/kxmd-hub.mjs` loads `plugins/kxmd/dist/server.js`. `createHub` defaults the listener to `127.0.0.1` and port `7331` (`plugins/kxmd/src/hub.ts`, `DEFAULT_PORT` in `plugins/kxmd/src/protocol.ts`). State is SQLite at `.kxmd/state/kxmd.db`. The hub authenticates agents, stores messages, runs signed webhook workflows, keeps the journal and context, and accepts Runtime sync events. It does not run a model.

## Harnesses

A harness is the CLI that runs a model. Native ids are `claude`, `codex`, `grok`, `agy`, `kimi`, and `deepseek`. Pi is the long-lived worker and the host for allowlisted aggregators such as `openrouter/…`. `grok` and `agy` are one-shot CLIs. Dispatch spawns them from the producer in `plugins/kxmd/src/oneshot-producer.ts`. Which harness a step uses comes from the selected `.kxmd/models/<route>.yaml`, not from the agent file. The routing rules and the current rosters are on [Harness routing and rosters](../decisions/harness-routing.md).

## MCP plugin

`plugins/kxmd` is the Claude Code plugin and the source of the Pi extension. The MCP server (`plugins/kxmd/src/mcp-server.ts`) uses stdio. It has no TCP listener. It calls the hub at `KXMD_SERVER_URL` or `http://127.0.0.1:7331`. The plugin authenticates as one project agent. On the hub machine it uses that project's saved token and does not use the admin token. Peer, workflow, and context tools are the `kxmd_*` surface documented in `plugins/kxmd/README.md`.

## Runtime engine

The accepted architecture contract says one local Runtime owns execution and the hub does not execute agents (`docs/contracts/architecture.md`). Plans call that accepted target vNext (`plans/research-a2a-cross-host.md`). The implementation that appends run, step, assignment, attempt, and effect events is `plugins/kxmd/src/engine.ts` (`docs/contracts/README.md`).

`kxmd run` posts `POST /v1/runs` to the Runtime supervisor (`plugins/kxmd/src/runtime-supervisor.ts`). The supervisor listens on `127.0.0.1` and an ephemeral port unless one is requested. Drive then posts `POST /v1/runs/<runId>/drive`. Around a live spawn the engine fingerprints the checkout, invokes the one-shot producer, and fingerprints again. A write step that does not change the tree cannot stay `passed`. A read-only step that changes the tree cannot stay `passed` (`docs/architecture/agent-path.md`).

## Python control API

`python/kxmd-control` is an additive FastAPI control API for central registration and bounded tenant artifacts. It does not replace the Node hub, Runtime, CLI, or their SQLite stores (`docs/architecture/platform.md`). Studio can relay `GET /api/control/account` when `KXMD_CONTROL_URL` is set.

## What is not authority

Git is the authority for executable project behavior. The hub's compiled wiki and this authored tree are notes. Memory and learned content cannot grant tools, secrets, approvals, or policy (`docs/contracts/README.md`).
