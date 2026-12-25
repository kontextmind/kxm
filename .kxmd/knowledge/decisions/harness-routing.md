---
title: Harness routing and rosters
summary: Writer, planner, CLI-reviewer, and architecture-reviewer rosters as of Wave 16 (2026-12-25).
tags: [routing, roster, writer, reviewer, planner]
updated: "2026-12-25"
sources:
  - .kxmd/roles/writer.yaml
  - .kxmd/roles/reviewer-cli.yaml
  - .kxmd/roles/reviewer-arch.yaml
  - .kxmd/roles/planner.yaml
  - .kxmd/routes.yaml
  - .kxmd/models/grok-grok-4-7.yaml
  - .kxmd/models/opencode-qwen4-35b-a3b-openrouter.yaml
  - .kxmd/models/opencode-qwen3-7-plus-openrouter.yaml
  - .kxmd/models/opencode-qwen3-8-flash-openrouter.yaml
  - .kxmd/models/opencode-glm-5-4-openrouter.yaml
  - .kxmd/models/opencode-glm-5-3-flash-openrouter.yaml
  - .kxmd/models/agy-gemini-4-neon-high.yaml
  - .kxmd/models/agy-gemini-4-carbon-high.yaml
  - .kxmd/models/agy-gemini-helium-high.yaml
  - .kxmd/models/agy-gemini-4-argon-high.yaml
  - .kxmd/models/agy-gemini-4-argon-medium.yaml
  - .kxmd/models/agy-gemini-3-8-flash-medium.yaml
  - .kxmd/models/agy-gemini-3-8-flash-high.yaml
  - .kxmd/models/codex-gpt-6-2-sol.yaml
  - .kxmd/models/codex-gpt-6-3-astra.yaml
  - .kxmd/models/codex-gpt-6-1-sol.yaml
  - .kxmd/models/codex-gpt-5-6-sol.yaml
  - .kxmd/models/codex-gpt-6-1-terra.yaml
  - .kxmd/models/claude-fable.yaml
  - .kxmd/models/claude-claude-sonnet-5-6.yaml
  - .kxmd/models/claude-claude-sonnet-5-5.yaml
  - docs/reference/harness-routing.md
  - plugins/kxmd/src/workforce-names.mjs
---

# Harness routing and rosters

A live step walks the role roster in order and uses the first admitted route whose model file is readable. The selector must be under `admitted` in `.kxmd/routes.yaml` and not under `disabled`. A missing model file is a refusal, not a skip. Native harness first, and do not bill one vendor through another harness. Aggregators run through OpenCode (`opencode`). The procedure is `docs/reference/harness-routing.md`.

Route ids are `<harness>-<model-slug>`, with `.` written as `-`. Selectors in `.kxmd/routes.yaml` are `<vendor>/<model>` or `openrouter/<vendor>/<model>`.

Wave 16 (2026-12-25) updates the rosters to the latest admitted models across Claude, Codex, Antigravity (`agy` 1.6.4), and OpenCode/OpenRouter while keeping prior admitted fallbacks readable where still active. Retired files stay on disk with `status: retired` and on no roster: `claude-claude-sonnet-5-5`, `agy-gemini-3-8-flash-high`, and `agy-gemini-3-8-flash-medium`.

## Writer

From `.kxmd/roles/writer.yaml`. Permission is `edit`. Effort on every entry is `medium`.

| Order | Route | File |
|---|---|---|
| 1 | `grok-grok-4-7` | `.kxmd/models/grok-grok-4-7.yaml` |
| 2 | `opencode-qwen4-35b-a3b-openrouter` | `.kxmd/models/opencode-qwen4-35b-a3b-openrouter.yaml` |
| 3 | `agy-gemini-4-neon-high` | `.kxmd/models/agy-gemini-4-neon-high.yaml` |
| 4 | `agy-gemini-4-carbon-high` | `.kxmd/models/agy-gemini-4-carbon-high.yaml` |
| 5 | `agy-gemini-helium-high` | `.kxmd/models/agy-gemini-helium-high.yaml` |
| 6 | `opencode-qwen3-7-plus-openrouter` | `.kxmd/models/opencode-qwen3-7-plus-openrouter.yaml` |
| 7 | `agy-gemini-4-argon-high` | `.kxmd/models/agy-gemini-4-argon-high.yaml` |
| 8 | `agy-gemini-4-argon-medium` | `.kxmd/models/agy-gemini-4-argon-medium.yaml` |

`grok-grok-4-7` is harness `grok`, model `grok-4.7`, vendor `xai`, status `admitted`. `opencode-qwen4-35b-a3b-openrouter` is the primary OpenRouter writer fallback ahead of `opencode-qwen3-7-plus-openrouter`.

`agy-gemini-4-neon-high`, `agy-gemini-4-carbon-high`, and `agy-gemini-helium-high` replace the retired `agy-gemini-3-8-flash-high` and `agy-gemini-3-8-flash-medium` routes. `agy-gemini-4-argon-high` and `agy-gemini-4-argon-medium` stay admitted as fallbacks so every admitted model file remains on a roster (`plugins/kxmd/src/workforce-names.mjs`).

## reviewer-cli

From `.kxmd/roles/reviewer-cli.yaml`. Permission is `read-only`. Effort on every entry is `low`.

| Order | Route | File |
|---|---|---|
| 1 | `codex-gpt-6-2-sol` | `.kxmd/models/codex-gpt-6-2-sol.yaml` |
| 2 | `opencode-qwen3-8-flash-openrouter` | `.kxmd/models/opencode-qwen3-8-flash-openrouter.yaml` |
| 3 | `codex-gpt-6-3-astra` | `.kxmd/models/codex-gpt-6-3-astra.yaml` |
| 4 | `codex-gpt-6-1-sol` | `.kxmd/models/codex-gpt-6-1-sol.yaml` |
| 5 | `codex-gpt-5-6-sol` | `.kxmd/models/codex-gpt-5-6-sol.yaml` |
| 6 | `codex-gpt-6-1-terra` | `.kxmd/models/codex-gpt-6-1-terra.yaml` |

`codex-gpt-6-2-sol` is the primary CLI critic (harness `codex`, model `gpt-6.2-sol`, vendor `openai`). `opencode-qwen3-8-flash-openrouter` provides cross-vendor fallback, followed by `codex-gpt-6-3-astra` and the legacy Codex fallbacks.

## reviewer-arch

From `.kxmd/roles/reviewer-arch.yaml`. Permission is `read-only`. Effort is `medium`.

| Order | Route | File |
|---|---|---|
| 1 | `claude-fable` | `.kxmd/models/claude-fable.yaml` |
| 2 | `opencode-glm-5-4-openrouter` | `.kxmd/models/opencode-glm-5-4-openrouter.yaml` |
| 3 | `opencode-glm-5-3-flash-openrouter` | `.kxmd/models/opencode-glm-5-3-flash-openrouter.yaml` |

`claude-fable` is harness `claude`, model `fable`, vendor `anthropic`. `opencode-glm-5-4-openrouter` is the primary cross-vendor fallback ahead of `opencode-glm-5-3-flash-openrouter`.

## Planner

From `.kxmd/roles/planner.yaml`. Permission is `read-only`. Effort on every entry is `medium`.

| Order | Route | File |
|---|---|---|
| 1 | `claude-fable` | `.kxmd/models/claude-fable.yaml` |
| 2 | `claude-claude-sonnet-5-6` | `.kxmd/models/claude-claude-sonnet-5-6.yaml` |
| 3 | `opencode-qwen3-8-flash-openrouter` | `.kxmd/models/opencode-qwen3-8-flash-openrouter.yaml` |

`claude-fable` stays the primary. `claude-claude-sonnet-5-6` replaces the retired `claude-claude-sonnet-5-5` as the same-vendor fallback. `opencode-qwen3-8-flash-openrouter` stays the cross-vendor fallback.
