---
schema: "kxmd.doc.v1"
id: "RB-0001"
type: "runbook"
title: "Operational runbook title"
project: "kxmd"
status: "draft" # draft | in_review | approved | superseded | archived | blocked
owner: "@ops"
created: "2026-09-08"
updated: "2026-09-08"
authority: "instruction"
confidence: "verified"
summary: "Procedures for diagnosing and mitigating <operational incident>."
tags: ["operations", "runbook", "triage"]
related: []
details:
  service: "hub" # hub | runtime | worker | plugin
  target_environment: "local-or-server"
---

# Operational runbook: <incident or procedure name>

## Symptoms and alerts

- **Observable signal:** <alert, log event, error code, or metric>
- **Impact:** <stuck workflow run, idle worker, refused sync, or failed signal>

## Triage

Check the hub first, then the Runtime, then the workers.

```mermaid
flowchart TD
    Detect[Signal detected] --> Hub{kxmd hub view healthy?}
    Hub -->|No| Start[Restart the hub]
    Hub -->|Yes| Runtime{kxmd runtime status running?}
    Runtime -->|No| RtStart[kxmd runtime start]
    Runtime -->|Yes| Procs["Inspect workers in kxmd dash --screen procs"]
    Procs --> Logs[Read .kxmd/logs/ for the failing component]
```

1. Check hub health and readiness:

   ```bash
   kxmd hub view
   ```

2. Check the Runtime supervisor:

   ```bash
   kxmd runtime status
   ```

3. Inspect supervised worker processes:

   ```bash
   kxmd dash --screen procs
   ```

4. Check SQLite integrity, read-only, after taking a backup:

   ```bash
   kxmd backup --out <backup-dir>
   sqlite3 -readonly .kxmd/state/kxmd.db "PRAGMA integrity_check;"
   ```

## Safe mitigation commands

| Issue | Command | Expected outcome |
|---|---|---|
| Hub unhealthy or wedged | `kxmd hub stop`, then `kxmd hub start` | Hub restarts; queued messages are pushed again until acknowledged, and delivered messages are not replayed |
| Runtime run stuck | `kxmd runs cancel <run-id>` | A durable cancellation request is recorded for the run |
| Model route misbehaving | `kxmd routes disable --model <provider/model>` | The route moves to the disabled list in `.kxmd/routes.yaml`; commit it |
| Sync rows refused by the hub | Fix the hub-side cause, then `kxmd runtime sync-retry` | Refused outbox rows are queued again |
| Hub workflow waiting on a lost callback | `kxmd gate signal <run-id> <signal-key> failed "<summary>"` | The wait settles with a `failed` result; needs the callback secret |

## Rollback and escalation

- **Rollback:** restore the last verified backup with
  `kxmd restore <manifest>` while the hub and the Runtime are stopped; it
  refuses while either is running.
- **Escalation:** <primary on-call or human operator contact>
