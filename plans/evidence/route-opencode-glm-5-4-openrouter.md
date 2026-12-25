---
schema: "kxmd.doc.v1"
id: "RES-OPENCODE-GLM-5-4-OPENROUTER"
type: "research"
title: "Research: opencode-glm-5-4-openrouter fallback admission"
project: "kxmd"
status: "approved"
owner: "@operator"
created: "2026-12-25"
updated: "2026-12-25"
authority: "evidence"
confidence: "verified"
summary: "OpenRouter GLM 5.4 is a read-only OpenCode fallback for reviewer-arch because Z.ai has no native harness here."
tags: ["routing", "glm", "opencode"]
related: []
details:
  research_status: "complete"
  target_decision_date: "2026-12-25"
---

# opencode-glm-5-4-openrouter

Dated 2026-12-25. Route id `opencode-glm-5-4-openrouter`. Harness `opencode`. Model id `openrouter/z-ai/glm-5.4`. Vendor `z-ai` (billed through OpenRouter). Read-only fallback for `reviewer-arch`. Z.ai has no supported native harness on this runner. The refreshed `.kxmd/models/inventory.yaml` catalog (2026-12-25) lists `z-ai/glm-5.4` at $1.40 input, $4.40 output, and $0.26 cache read per million tokens, context length 1048576, with thinking supported. The route is not a required critic: `claude-fable` stays first.
