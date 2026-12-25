---
schema: "kxmd.doc.v1"
id: "RES-OPENCODE-EFFORT-CATALOG"
type: "research"
title: "Evidence: OpenCode cutover and effort catalog"
project: "kxmd"
status: "approved"
owner: "@operator"
created: "2026-12-23"
updated: "2026-12-23"
authority: "evidence"
confidence: "verified"
summary: "Documents the verified OpenCode CLI v2.6.7 flags and supported effort levels per harness for P6 effort catalog validation."
tags: ["routing", "opencode", "efforts"]
related: []
details:
  research_status: "complete"
  target_decision_date: "2026-12-23"
---

# OpenCode cutover and effort catalog

Dated 2026-12-23. Local probe confirmed `opencode v2.6.7` at `/opt/homebrew/bin/opencode` supporting:

- `opencode run --standalone --archived [--auto] --model provider/model[#variant] --format json`
- `opencode auth list --format json --standalone`
- `opencode models --standalone`
- `opencode plugin add <package>` / `opencode plugin update`

## Verified harness effort ceilings

| Harness | Supported efforts |
| --- | --- |
| `opencode` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` (model variant passed via `#<effort>`) |
| `claude` | `low`, `medium`, `high`, `xhigh`, `max` |
| `codex` | `low`, `medium`, `high` |
| `grok` | `low`, `medium`, `high` |
| `agy` | `low`, `medium`, `high` |
