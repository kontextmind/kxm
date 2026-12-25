# Routing and cost telemetry

> **Status.** `kxmd.routing-record.v1` is parse-only for legacy records.
> `kxmd.routing-record.v2` is **implemented and active**: emitted at engine
> attempt settlement (`routing.attempt.recorded` event in `plugins/kxmd/src/engine.ts`),
> enforced with fail-closed `costBasis` requirement. Price catalog `.kxmd/prices.yaml`
> (`kxmd.prices.v1`) is implemented, dated, and hashed. `kxmd routing report`
> is implemented (`plugins/kxmd/src/routing.ts`) and ranks routes quality-first,
> then cost per accepted attempt, ranking any route with an unknown-cost attempt
> after every route of equal quality that has none, and reporting metered,
> unmetered, and unknown populations separately. By default
> `kxmd routing report` and `kxmd improve` read two sources: the current project's
> Runtime event store (read-only) and then `.kxmd/logs/telemetry.jsonl`; `--file`
> reads only the named file (see [Readers](#readers-kxmd-routing-report-and-kxmd-improve)).
> Dev-helper telemetry (`scripts/harness-run.mjs`) and the issue 127 assignment runner
> (`scripts/assignment-run.mjs`, `just assign`) are implemented developer tools.

This document describes what the tree does today versus what Tracking still
plans. It does not invent prices or close product enums.

## Implemented: v1 record (parse-only)

Schema id: `kxmd.routing-record.v1` (`plugins/kxmd/src/routing.ts`). v1 is parsed, never
written by the product: the Runtime writes v2.

Always present or defaulted by `parseRoutingRecord`: `schema`,
`behavioralHashVersion`, `behavioralSha256`, `skills` (default `[]`),
`contextItemIds` (default `[]`), `retries` / `transitions` /
`humanInterventions` (default `0`).

Optional when present and valid: `workflowRunId`, `stageId`, `attempt`,
`requestedModel`, `effectiveModel`, `reasoningEffort`, `agentRole`,
`rolePromptSha256`, `contextPolicyVersion`, `toolPolicyVersion`,
`workflowDefinitionSha256`, `verifierConfigSha256`, `tokensIn`, `tokensOut`,
`cacheReadTokens`, `costUsd`, `verifierOutcome`, `finalOutcome`,
`transitionFrom`, `transitionOutcome`, `eventSequence`, bounded
`providerMetadata`.

The behavioral hash covers the configuration tuple (normalized models, role,
prompt/skill/tool/workflow/verifier hashes). Outcome telemetry (tokens, cost,
retries, outcomes) is outside the hash.

**No built-in product producer.** The worker envelope validates a `routing`
field when present. Nothing in `plugins/kxmd/src` or `scripts/kxmd-worker.mjs`
writes a v1 record. The developer assignment runner (`scripts/assignment-run.mjs`)
writes v1 records with `finalOutcome: "pending"` and a per-assignment
`rolePromptSha256`, so the improvement report counts them as undecided and never
groups two assignments as one ask. Other repo records are test-built. External
JSONL can be ingested.

v1 has **no dedicated fields** for harness, provider, latency, cost basis,
cache-write tokens, or context occupancy. Bounded `providerMetadata` may
carry extra keys (at most 32; values are strings, numbers, or booleans;
a key containing `prompt`, `body`, `content` or `message`, in any case, is
rejected), but those keys are **not standardized**. The ranked report reads only
`providerMetadata.harness` from a v1 record, to label its harness column.

The `configurations` block of `kxmd routing report` groups v1 records by
behavioral hash, sorts by run count (then hash), and sums missing `costUsd` as
**zero**. That silent underquote is why the block is **not** a ranking source;
the ranked table described under [report and price catalog](#implemented-report-and-price-catalog) is.

## Implemented: dev helper telemetry

`scripts/harness-run.mjs` emits `kxmd.harness-result.v2` after a
`kxmd.harness-request.v1`. It is not a Phase 11 adapter and is not persisted as
a routing record. Helper `status` is transport-only (`completed`, `failed`,
`interrupted`) and must not be read as product `routing-record.v1`
`finalOutcome`. Obsolete `kxmd.harness-result.v1` files are diagnosed (file,
observed known schema or `unrecognized`, obsolete schema id) and left
untouched; there is no v1 parser or upgrade lane. Public result fields are
a closed allowlist with type checks (no arbitrary objects in scalar
positions); raw model/stdio text is not copied into metadata.

Observed normalization (not an invoice; none of these paths reconcile
against an invoice or usage API):

- Token basis is `cumulative`. Context occupancy is always `unknown`.
  Values above the routing v1 int cap stay in metadata and are not clamped.
- Helper cost-basis labels are `provider-reported`, `list`, `unmetered`, and
  `unknown`. `billed` is reserved for invoice provenance and is **not**
  emitted here. `just runs` can still print a `billed` label if a v2 file
  already has that string.
- Claude/Grok (`normalizeClaudeOrGrok`): when the payload has a provider
  cost, that number is copied into **both** `costUsd` and
  `providerReportedCostUsd`. Explicit `modelUsage` `costBasis: "list"` stays
  `list`. Grok `total_cost_usd` without that list basis is
  `provider-reported`. After parse, subscription Claude
  (`authStatus.method === "claude.ai"`) sets `costBasis` to `unmetered` and
  **clears `costUsd`**, leaving `providerReportedCostUsd` when it was present.
- Pi (`normalizePi`): sums `usage.cost.total` from assistant
  `message_end` events into `costUsd` only. Basis is `list` when that
  aggregate exists, otherwise `unknown`. There is **no**
  `providerReportedCostUsd` field on this path.
- Codex (`normalizeCodex`): emits `costBasis: "unmetered"` (empty payload
  is `unknown`). Root-verified helper auth preflight permits Codex
  **ChatGPT only** (`scripts/harness-run.mjs` ChatGPT login parse). The
  post-normalize ChatGPT branch also clears `costUsd`. Do not invent an
  API-key billing path here; B3 inventory of other Codex surfaces is a
  **separate** product/inventory question, not this helper.
- Formatter `formatRunCost` still prints `billed $…` when a listing file
  already has `costBasis: "billed"`. The helper itself does not emit that
  label. That is display of a supplied label, not invoice reconciliation.

Do not relabel provider-reported or list-basis amounts as billed. Partial
usage after failure or interruption is kept and marked `usagePartial`;
missing counters stay absent, not zero.

## Implemented/unreleased: assignment runner (issue 127)

`scripts/assignment-run.mjs` is the normal **dev** entry. It is not `kxmd run`
and does not replace Phase 3/4 gates.

Working commands (absolute paths; flags from the script, not invented):

```text
just assign /abs/manifest.json
# node scripts/assignment-run.mjs run --manifest /abs/manifest.json

just witness /abs/record-dir
# witness --record-dir /abs/record-dir

just attribute /abs/task-dir /abs/record-dir orchestration /abs/note.txt
# attribute --task-dir --record-dir --class --explanation-file

just observe-cost /abs/task-dir /abs/observation.json
# observe-cost --task-dir --input

just accept /abs/task-dir <commit> /abs/writer-record /abs/arch-review /abs/cli-review
# accept --task-dir --commit --record-dir --critic --critic
# optional observed PR/CI (direct script; the five-argument just recipe cannot forward them):
# node scripts/assignment-run.mjs accept --task-dir /abs/task --commit <sha> --record-dir /abs/writer --critic /abs/arch --critic /abs/cli [--observed-pr <id>] [--observed-ci <id>]

kxmd assign plan-current --task-dir /abs/task-dir --plan /abs/plan.md --sha256 <sha256> --base-commit <base-commit> --expected-generation <expected-generation>
just change-report /abs/task-dir
```

`kxmd lane run` remain harness transport. They do not
create assignment identity, witness receipts, or `accepted.json`.

Distinctions the report and docs must keep:

- **Manifest / current plan / gate / acceptance / cost** are different
  records. Completions are not acceptance. Witness receipts are not critic
  PASS. `attribute` history does not edit `completion.json`. Cost-only
  imports never gain witness or acceptance eligibility.
- `change-report` separates provider-reported sums, list estimates,
  unmetered, unknown, not-dispatched (`provider_calls` 0), and partial
  markers. Missing is not `0`. Unmetered is not free. Cumulative tokens are
  not context occupancy. True elapsed time is separate from summed latency
  and summed witness duration. The effort table is descriptive, not a
  ranking. Orchestration/root usage is unavailable unless imported.
- Observed PR/CI identifiers are unvalidated observations.
- Private handoff notes live in `attribute` explanations and private model
  summaries; the report references them and does not print the prose.

Evidence-informed **effort defaults** for transport recipes and operator
manifests: medium implementation/planning/architecture, low CLI review. Not a
learned policy and not a catalog feed. Phase 9 may use this report to
**propose** harness or model changes; activation still requires Git review.

Per-candidate acceptance requires an actual native writer, the fixed witness,
and both designated native reviews. PR/CI/merge complete issue 127. This
document does not assert those gates have passed. Low-level
`kxmd lane run` recipes remain harness transport.

## Implemented: v2 record

Schema id: `kxmd.routing-record.v2` (`plugins/kxmd/src/routing.ts`).

Fields carried on `RoutingRecordV2`:

- Identity & scoping: `schema`, `recordedAt`, `project`, `runId`, `stepId`, `assignmentId`, `attemptId`.
- Routing configuration: `harness`, `provider`, `requestedModel`, `effectiveModel`, optional `thinking`, optional `agentRole`, optional `outputStyle` (`terse` or `default`), `behavioralSha256`. `outputStyle` is outside the behavioral hash. Records written before the field existed omit it.
- Execution metrics: `latencyMs`, `contextTokens`, `tokensIn`, `tokensOut`, `cacheReadTokens`, `cacheWriteTokens`.
- Outcomes: `verifierOutcome` (`passed` | `warning` | `failed`), `finalOutcome` (`accepted` | `blocked` | `failed` | `pending`), `retries`, optional `transitions`, optional `humanInterventions`, optional `providerMetadata`.
- Loop linkage, optional: `transitionFrom` (the stage whose transition entered this attempt) and `transitionOutcome` (the outcome that selected it). Absent on records written before this linkage, and on a run's first entry. `eventSequence` is reader-attached from the event log and is not stored by the engine.
- Cost accounting: `costBasis` (`"metered" | "unmetered" | "unknown"`), `costUsd` (required when metered), optional `priceRef`.

The KXMD engine settle transaction appends a `routing.attempt.recorded` event carrying the v2 record and refuses to settle without a valid `costBasis`. Attempt dispatch enforces `limits.maxModelCost` against metered cost before invocation (`budget_model_cost`). No producer records `metered` cost today, so the cap cannot trip on a live run; the separate limit of 100 unmetered or unknown attempts per run (`budget_unmetered_attempts`) is the only cost-side limit that can stop one.

What the engine writes on every settled attempt (`producerRoutingRecord` and the
failure path in `settleMember`, `plugins/kxmd/src/engine.ts`):

- **Engine-reserved `providerMetadata` keys.** Four keys are written after the
  producer's keys, so a producer key with the same name is dropped and cannot spoof
  them. A producer keeps at most 28 keys of its own, so the record stays within the
  32-field limit.

  | Key | Value |
  |---|---|
  | `workflowId` | The compiled workflow's id |
  | `askSha256` | `kxmdStepAskSha256`: a digest of the workflow id, step id, step kind, agent id, instructions, declared outcomes and required evidence keys. It is equal across runs for one step and agent, and excludes the run, assignment and attempt ids, the run objective, repositories, model and context packet |
  | `objectiveSha256` | The run's accepted prompt digest (`sha256:<hex>`); the prompt text is never read here |
  | `stepWrites` | `true` when the step has any repository with `write` access |

  The key names avoid the parser's refusal (`/prompt|body|content|message/i`), which
  is why the ask digest is not called a prompt hash.
- **`agentRole`** is the producer's value when it supplies one, otherwise the
  dispatched agent id.
- **Record-time `finalOutcome`** is only ever `blocked` (the declared outcome takes a
  back edge) or `failed` (a producer error, an outcome the step does not declare, or a
  terminal that is not `completed`). A forward edge or a completed terminal leaves it
  unset: acceptance is not known when the attempt settles. The engine never writes
  `accepted` or `pending`.
- `retries` is the step attempt minus one. Every record from one step attempt shares
  it, including panel members and any assignment retried inside that step attempt, so
  the improvement report's rule that a later retry supersedes an earlier attempt never
  separates them.
- **`transitionFrom` / `transitionOutcome`** are copied from the latest
  `step.transitioned` whose `toStepId` is this step, when one exists at settle
  time. The copy is telemetry. It does not choose a transition or change a budget.
  `schemas/run-event.schema.json` allows those two optional strings on the v2
  record. `eventSequence` is not stored on the event.

**Read-time resolution.** Readers of the event store resolve each Runtime attempt's
outcome in memory and never write it back (`readEngineRoutingRecords`,
`plugins/kxmd/src/improve-sources.ts`). The first rule that applies wins:

1. a record-time `blocked` or `failed` stands;
2. a later `step.entered` for the same step makes it `reworked`;
3. a `completed` run makes it `accepted`;
4. a `failed` run makes it `failed`;
5. anything else (a cancelled or still-running run) is undecided and has no
   `finalOutcome`.

`reworked` is a read-time value only; it is outside the stored v2 vocabulary.
Attempts whose `harness` is `driver-simulated` are dropped and counted as
`excludedSimulated`. Records written before the engine carried these keys are not
backfilled: they still resolve an outcome, but they group per run.

## Implemented: report and price catalog

- **Price catalog:** `.kxmd/prices.yaml` (`kxmd.prices.v1`, dated and hashed) defines input, output, cache-read, cache-write rates, and context tiers for active models. Missing rows or uncataloged models evaluate to `costBasis: "unknown"`.
- **Ranked report:** `kxmd routing report` (`plugins/kxmd/src/routing.ts`, CLI command `kxmd routing report`) groups records by `(harness, model, thinking, role, outputStyle)`. Each row includes `medianTokensOut`, so a terse run and a `default` run of the same route can be compared. A record with no `outputStyle` is grouped as `unset`.
- **Ranking order:** Quality first (`verifyPassRate` descending, then `reworkRate` ascending where rework measures back-edge re-entries `transitions > 0`), followed by `costPerAcceptedUsd` ascending.
- **Underquote prevention:** Routes with unknown cost are flagged (`*`). Any unknown-cost attempt makes a route's cost unknown: `costPerAcceptedUsd` is `null` (displayed `-`), never a partial sum, and the route ranks after every route of equal quality that has no unknown-cost attempt. Per-configuration comparisons likewise report `totalCostUsd: null` with a `missingCostRuns` count when any record lacks a cost.
- **Population separation:** Reports metered cost, unmetered attempt counts, unknown-cost attempt counts, and quota-exhausted attempt counts as separate metrics rather than a single misleading total.
- **List prices flag:** Supports `--equivalent-list-cost` / `--list-prices` to display estimated list rates for comparison alongside actual recorded spend.
- **Rework column:** reads `transitions`, which Runtime records never set, so Runtime rework shows up only as a resolved `reworked` outcome, which the report does not count as a pass.
- **Loop value (`--by-stage`):** adds `report.loopValue` and leaves the ranked rows unchanged. Routing records already carry `stepId` or `stageId`, `runId`, latency, and cost. Run events already carry each edge on `step.transitioned` (`fromStepId`, `toStepId`, `outcome`) plus the run's terminal status. Those two were not joined, and a routing record alone had no edge, so a file of older records cannot name `reviewer-arch->writer`. The report now joins `step.transitioned` when it reads the event store. New records also store `transitionFrom` and `transitionOutcome`, so a later file of routing records can name the edge without the event log. A record that shows rework (`finalOutcome: reworked` or `transitions > 0`) and has neither an edge nor a `step.transitioned` event counts under `unknown`.

  A rework edge is a transition onto a stage whose outcome is not `passed`. The default workflow's loops are `reviewer-arch->writer`, `reviewer-cli->writer`, and `verify->writer`. Stage rows group those edges by the stage that sent the work back. For each row the report counts transitions, the fraction whose next attempt reached a later `verify` pass before the next rework, the median added latency of that next attempt, and the added metered cost. The fraction is null when any transition in the row has no verify outcome. The cost is null when any next attempt lacks a metered cost (unmetered and unknown included). A completed run with no `verify` observation stays unknown rather than counting as a verify pass. This view measures loops. It does not change workflow transitions or `maxTransitions`.
- **Post-MVP:** Dynamic catalog price feeds (`kxmd update --models`) and budget roll-over. Coded-repeat candidates from `kxmd improve` only propose; activation is a reviewed Git change.

## Readers: `kxmd routing report` and `kxmd improve`

Both commands load routing records the same way (`loadRoutingSources`,
`plugins/kxmd/src/improve-sources.ts`):

1. With `--file <path>`, only that JSONL file is read. It may hold bare v1 or v2
   records, records nested under `routing` or `envelope.routing`, or
   `routing.attempt.recorded` events.
2. Otherwise, when the current directory is inside a KXMD project, the project's
   Runtime event store is read first:
   `<state root>/runtime/projects/<key>/run-events.db`, where the key is derived from
   the checkout's real path exactly as the Runtime derives it. It is opened read-only
   for one `SELECT` over the `events` table (routing, `step.entered`,
   `step.transitioned`, and `run.status_changed` events only); the runs table, run plans and the prompt sidecar
   are never read, and nothing is created, written or migrated. Outcomes are resolved
   as described above.
3. Then `telemetry.jsonl` in the workspace logs directory.

A v2 record whose `attemptId` an earlier source already supplied is dropped and
counted as `duplicatesDropped` on the later source. Every source is reported in a
`sources` array with `kind` (`engine`, `telemetry` or `file`), `path`, `exists`,
`records` and, for the store, `skippedInvalid`, `excludedSimulated` and `undecided`.
`kxmd improve` prints the sources in text and JSON and adds `projectRoot`;
`kxmd routing report` adds `sources` to its JSON only, and keeps `file` set to the
telemetry path. A store that exists but cannot be read stops either command with exit
1 and `improve_source_unreadable`, naming the path. Each checkout reads only its own
store: there is no cross-worktree aggregation.

## Precedence

[AGENTS.md](../../AGENTS.md) and
Tracking (the implementation plan in the repository's `plans/` directory, which is not shipped)
win where they differ from historical 2026-09-04 reviews.
Issue 86 stays open for later-phase remainder (see Tracking).
