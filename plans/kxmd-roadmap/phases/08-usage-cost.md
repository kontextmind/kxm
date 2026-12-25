# Usage and cost

Status: done. Horizon: soon.

Source: `plans/plan-usage-cost-quota-tracking.md`.

Updated: 2026-12-24.

Track A: consume sanitized provider quota/allowance snapshots (never raw harness credentials) and enforce maxEstimatedCostUsd from prices.yaml alongside metered cost.

## Tasks

### Consume sanitized quota and allowance snapshots with optional quota-below-reserve fallback

`quota-observe`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Read sanitized provider-usage and tenant-allowance snapshots without scraping raw harness credentials, and support optional quota_below_reserve route switching in v2 role fallback walks.

Evidence needed: Unit tests for fresh, stale, and exhausted quota snapshots plus fallback walk route_switch events.

Evidence: `test/core/route-fallback.test.ts`.

### Distinct metered vs list-estimated cost accounting and maxEstimatedCostUsd run guard

`quota-split`. Status: done. Detail: scoped.

Template: `feature`.

Done criterion: Keep metered cost, .kxmd/prices.yaml list-cost estimates, subscription quota, and unknown distinct in routing records, and enforce maxEstimatedCostUsd so budget caps work on OpenCode, Codex, and Antigravity runs.

Evidence needed: Engine and routing tests proving maxEstimatedCostUsd halts runs when producers emit tokens without metered USD.

Evidence: `test/core/route-admission.test.ts`.

## Blockers

None.

## Questions

- Promoted to Track A on 2026-12-24 and absorbs retired omp-p7 quota-aware route switching.

[Dashboard](../dashboard.md)
