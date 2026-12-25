# PR Checklist — KXMD Architecture, Roadmap & Flags Review

Slice issue: #N

Which code change aged the plan (or none):

Before pushing or marking this PR ready for review, verify and update every impacted surface:

- [ ] **Documents** reviewed & updated (`docs/`, `README.md`, and `kxmd-infra/docs/architecture/*.md` if interfaces change)
- [ ] **Roadmaps & plans** reviewed & updated (`plans/kxmd-roadmap/state.json`, `MASTER_EXECUTION_WAVES`)
- [ ] **Live state & topology** reviewed & updated (`architectureData.js` if runtimes, CLIs, or versions change)
- [ ] **Decisions (ADRs & open questions)** reviewed & updated (`ONBOARDING_DECISIONS`, Cortex `mind_decisions`)
- [ ] **Flags** reviewed & updated (contradictions, stale/orphan docs, overlaps, drift register, recommended improvements)
- [ ] **Checks green**: `npm run verify` (plus `kxmd-infra` `check-kxmd-lockstep.py` on CLI/version changes)

## Summary of Changes

## Verification Run
