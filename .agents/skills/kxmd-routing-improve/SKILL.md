---
name: kxmd-routing-improve
description: Run the KXMD self-improvement loop. Capture evidence-backed journal lessons, read kxmd_improvement_report, find repeated asks with kxmd improve report (proposed gate, skill, or workflow-step candidates), and read recorded route spend with kxmd routing report. Use when asked what KXMD learned, what keeps failing or repeating, what to automate next, or what a model route cost. Everything is a proposal and nothing auto-applies.
---

# KXMD self-improvement loop

Capture what a run taught, read what repeats, and turn a repeat into a
reviewed change. Every output here is a proposal: nothing applies itself,
grants a tool, or skips a gate. Use recorded telemetry only; unknown spend
stays unknown.

## 1. Capture

Record learning in the workflow journal while you work (`kxmd-workflow`). A
`lesson` needs `--evidence`, and the hub refuses one without it:

```bash
kxmd workflow record run_12345 lesson "Retries hid a race in the sync test" --stage-id verify --evidence https://ci.example.com/run/42 --json
```

## 2. Read the journal report

`kxmd_improvement_report` summarizes errors, contradictions, lessons, and skill
candidates per improvement area, each area listing its priority entries sorted
by severity. Its ranked `signals` merge the same entry across runs and score
it by frequency x severity x run-attempt cost x evidence confidence, with
security signals first. Text is redacted.

## 3. Find repeats

| Command | Purpose | Options |
|---|---|---|
| `kxmd improve report` | Group Runtime routing records and telemetry and propose coded-repeat candidates (the default `improve` command) | `--file <path>`, `--out-dir <path>`, `--dry-run`, `--json` |

Run it from the project root, and run `kxmd improve report --dry-run --json`
first; the dry run writes nothing. Without `--file` it reads this checkout's
Runtime event store (read-only) and then `.kxmd/logs/telemetry.jsonl`; `--file`
reads only that file. It prints the `sources` it read, and an unreadable store
exits 1 with `improve_source_unreadable`. Simulated drives are excluded, and a
Runtime attempt is `accepted` only when its run completed without the step
being re-entered.

- Grouping is by workflow, step, agent role and ask. The ask is a digest of
  the step's definition, so one step keeps one ask across runs.
- A coded-repeat candidate needs the same objective decided in at least 2
  runs (`askRecurrence`), an accepted share of at least 0.75, and a step that
  writes no repository. A passing group that misses says `writes-repository`
  or `ask-not-repeated`.
- Each candidate has kind `gate`, `skill`, or `workflow-step` and status
  `proposed`.
- Without `--dry-run` it writes `<candidateId>.diff` and `<candidateId>.json`
  under `.kxmd/candidates/` (or `--out-dir`) and the report under
  `.kxmd/assets/improvements/`.
- Promotion readiness (`improvement.promotionPolicy`, `readyForReview`) never
  authorizes anything.

## 4. Act through review

Never apply a candidate diff yourself or treat `readyForReview` as approval.

- Gate: propose the `.kxmd/gates.yaml` edit and the step change, run
  `kxmd trust diff`, and ask the user to review and commit any EXPANSION.
- Skill: take the candidate through `kxmd-skill-lifecycle`; do not write it
  into `.kxmd/skills`.
- Workflow step: edit the workflow definition with the user (see
  `kxmd workflow add --help` and `kxmd workflow modify --help`), validate with
  `kxmd init --dry-run --json`, then review it with `kxmd trust diff`.

## 5. Route spend

| Command | Purpose | Options |
|---|---|---|
| `kxmd routing report` | Compare verified completion, cost, and rework per behavioral configuration. `--by-stage` adds per-stage and rework-edge loop value | `-f/--file`, `-l/--equivalent-list-cost`, `--list-prices`, `--by-stage`, `--prices <path>` |
| `kxmd routing benchmark` | Placeholder side-by-side comparison | `--task`, `--arms`, `--runs` |
| `kxmd prices acknowledge` | Stamp the existing `.kxmd/prices.yaml` list as today's estimate without fetching vendor rates | `--json` |

`kxmd routing report` reads the same sources as `kxmd improve`, and
`routing report --json` includes the `sources`. `kxmd routing benchmark` prints
fixed placeholder figures in this build; never cite them as measured cost or
quality. Use `kxmd routing report` for recorded spend.
Estimates stay unknown until the catalog carries today's stamp, and a routing
total is null when any attempt has no cost.

`--equivalent-list-cost` loads the price catalog (`.kxmd/prices.yaml`, or
`--prices <path>`) without a freshness check, so an old catalog quotes old
prices. A missing or invalid catalog leaves the equivalent list cost empty
(`-` in text). Check the catalog's `date` before citing an equivalent list
cost.

```bash
kxmd routing report --json
kxmd routing report --by-stage
kxmd routing report --equivalent-list-cost --json
kxmd improve report --dry-run --json
```

`--by-stage` reports each rework edge (for example `reviewer-arch->writer`): how many transitions, the fraction whose next attempt reached a verify pass, the median added latency, and the added cost when every next attempt has a metered cost. Records that show rework and carry no edge are `unknown`. The flag does not change a workflow.

Do not invent list, get, compare, or top-models verbs, prices, or a ranking
from missing cost. Never present an equivalent list cost from an old catalog
as current. Improvement candidates still need Git-reviewed activation;
telemetry cannot grant tools or skip a gate.
