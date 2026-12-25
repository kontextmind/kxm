---
description: Rebuild the docs site from the roadmap state without reanalyzing
---

From the repository root, run `kxmd docs build` (`node plans/kxmd-roadmap/update-dashboard.mjs` is the fallback).

Do not edit `plans/kxmd-roadmap/state.json`. Do not reanalyze the roadmap.

When the command finishes, show the Next section of `docs/roadmap/dashboard.md`.
