---
schema: "kxmd.doc.v1"
id: "RES-PI-GLM-5-3-FLASH-OPENROUTER"
type: "research"
title: "Research: pi-glm-5-3-flash-openrouter fallback admission"
project: "kxmd"
status: "approved"
owner: "@operator"
created: "2026-09-27"
updated: "2026-09-27"
authority: "evidence"
confidence: "verified"
summary: "OpenRouter GLM 5.3 Flash is a read-only Pi fallback for reviewer-arch because Z.ai has no native harness here."
tags: ["routing", "glm", "pi"]
related: []
details:
  research_status: "complete"
  target_decision_date: "2026-09-27"
---

# pi-glm-5-3-flash-openrouter

Dated 2026-09-27. Route id `pi-glm-5-3-flash-openrouter`. Harness `pi`. Model id `openrouter/z-ai/glm-5.3-flash`. Vendor `z-ai` (billed through OpenRouter). Read-only fallback for `reviewer-arch`. Z.ai has no supported native harness, and `zai-coding-cn` is not an allowlisted harness or Pi provider. The OpenRouter selector was already on the admitted list. The route is not a required critic: `claude-fable` stays first.
