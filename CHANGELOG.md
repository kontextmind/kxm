# Changelog

All notable user-facing changes are documented here. The project follows [Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- **`kxmd.doc.v1` accepts `blocked` as a document status.**
  Plans and artifact templates may use `blocked` with `draft`, `in_review`,
  `approved`, `superseded`, and `archived`. `schemas/doc.schema.json` is the
  frontmatter schema, and docs lint checks every file that declares it.
  Decision records keep `proposed`, `accepted`, `deprecated`, and `rejected`.
  `plans/plan-pi-context-trimming.md` stays `blocked`.

- **One-shot writer and reviewer prompts can ask for terse output.**
  A new dispatch uses `outputStyle: terse` unless the role or the workflow
  sets `default`. Terse tells a writer not to restate the task or shorten
  code and diffs, and tells both reviewers to report findings as bullets
  with `file:line` while keeping required finding fields. The JSON outcome
  suffix is unchanged. `kxmd routing report` groups records by `outputStyle`
  and shows median `tokensOut`, so the two styles can be compared. The
  writer lineup is unchanged.

- **`kxmd routes check <selector>` is a live tool-call canary.**
  It spawns the route once in a scratch checkout with the edit profile and
  passes only when the worktree witness shows `canary.txt` changed to the
  expected nonce. Text that describes the file fails. The command writes
  `kxmd.route-canary.v1` evidence under `plans/evidence/`, honors `--json`,
  and exits non-zero on failure. It does not edit `.kxmd/routes.yaml`, and it
  does not run on dispatch. A catalog `tools` flag is not this check.

- **Third-party skill intake and `kxmd skills audit`.**
  [Review a third-party skill or plugin](docs/contributing/third-party-skills.md)
  is the checklist for importing a skill or plugin that did not originate in
  this repository: original maintainer, exact commit SHA, diff review, every
  bundled file justified, no trust in a signature on one file, no unjustified
  network or credential access, and a fresh review on update. `kxmd skills audit [path]`
  reports unreferenced files, executables, binaries, hooks, install scripts,
  suspicious patterns, and a missing pin. `--json` prints the report. A remaining
  high-severity finding exits 1. Declared suite skills stay first-party, pinned
  by the commit of this repository.

- **`kxmd routing report --by-stage` shows whether a rework loop reached verify.**
  For each stage that sent work back, and for each rework edge such as
  `reviewer-arch->writer`, the report counts transitions, the fraction whose
  next attempt reached a verify pass, the median added latency, and the added
  cost when a metered cost was recorded. New routing records store
  `transitionFrom` and `transitionOutcome`. The event store already records
  `step.transitioned`, and the report joins those events. Older records with
  no edge show as `unknown`. Workflow transitions are unchanged.

- **Pi in-session context trimming stays on the harness default.**
  Pi 1.7.0 has no spawn flag for a last-N tool-call window or a running
  summary of evicted calls. Oh My Pi can load a one-run `--config` file, and
  that file still sets a token budget. No route default and no writer lineup
  changed. The sources and the blocked design are
  `plans/evidence/pi-omp-context-compaction-2026-12-10.md` and
  `plans/plan-pi-context-trimming.md`.

- **OpenRouter model prices and the inventory refresh weekly.**
  `.github/workflows/refresh-models.yml` runs Monday at 13:00 UTC, or on
  demand, and opens one pull request on `automation/model-refresh` when
  `.kxmd/prices.yaml` or the OpenRouter slice of `.kxmd/models/inventory.yaml`
  changes. A model still named by `.kxmd/routes.yaml` or a roster is kept when
  it leaves the catalog, and the `model-catalog-guard` check fails until a
  human decides. Run it locally with
  `node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/refresh-model-catalog.mjs`.

- **The witnessed MG1 Python control-plane foundation is now reproducible from this repository.**
  `python/kxmd-control` provides the pinned Python 3.13 uv workspace, fixed
  `kxmd` Postgres/Temporal caller, Authentik user and runner verification
  that requires token expiry, tenant/project/repository registration,
  owner/admin tenant rename, revision and artifact APIs, and a probe entry
  point. OpenAPI and the Studio path inventory are derived from the FastAPI
  app. The checked generator emits the revision helper. Studio exposes the
  bounded `/api/control/account` relay with a three-second bound and explicit
  failure states. Removing registration leaves source state untouched and
  later registry calls return `registration_unavailable` until the schema is
  installed again. The package does not change host or guest installs. The
  required CI aggregate runs the Python contracts against PostgreSQL 17. This
  does not move the hub or Runtime from their existing Node and SQLite owners.

- **KXMD configuration now has one owner-validated terminal editor.**
  `kxmd config edit --scope project|user` and OMP/Pi `/kxmd config` publish the
  same `kxmd.config.v1` surface. Accepted writes are saved and re-read; rejected
  values leave file bytes unchanged; clear removes only the selected scope's
  override. Non-TTY and dry-run calls render one plain frame without writing.
  The editor excludes endpoints, key references, credentials, arrays, dynamic
  maps, roster, routes, gates, roles, and workflow definitions. Pi/OMP package
  discovery now loads the tracked extension bundle, so the private TUI
  workspace is bundled rather than becoming an unresolved runtime dependency.
- **OMP can opt into a focused KXMD status band with live subscription limits.**
  `kxmd plugin install --omp --status-band` installs the shared extension and
  selects an OMP custom layout with native active-subscription usage, metered
  cost, context, model, mode, branch, pull request, and subagent signals. The KXMD hook line
  omits idle, zero-count, clean-ship, cost, and normal local-hub noise while
  retaining degraded hub, active work, inbox, waiting, dirty/ahead, and update
  signals. The work widget retains known metered cost and suppresses unknown
  cost. The flag is explicit because it changes OMP user configuration; restart
  OMP after applying it.
- Plugin installation now treats an interrupted harness process with no exit
  status as a failure for Pi, OMP, and Claude Code instead of reporting success.

- **Hub project identity and its access key live in `.kxmd/config.yaml`.**
  `hub.local` and `hub.cloud` hold the URL, the project id to present, and a
  key reference (`key.op` is an `op://` reference, `key.env` is an environment
  variable name). A literal token is refused. `op read` runs at use time and
  the resolved value is not saved. The same order is used everywhere: flag,
  `KXMD_PROJECT`, the active mode's config project, `.kxmd/project.yaml`, the
  package name, then the directory name. `kxmd hub bind` and
  `kxmd hub bind --cloud` write the non-secret fields, and `kxmd hub view`
  prints the mode, URL, project id, and key source. The hub's
  `hub.projects` map uses the same references. `KXMD_PROJECT_TOKENS` still
  replaces that map. Setups whose hub map is keyed by the package name should
  set `hub.local.project` or `hub.cloud.project` to that name, or keep passing
  `KXMD_PROJECT`: a checkout with `.kxmd/project.yaml` otherwise sends that id
  and gets `project_token_missing`. See
  [Operate a KXMD hub](docs/operations.md#hub-identity-in-config).

- **`kxmd hub bind --cloud` attaches a client to a remote hub reached through a loopback forward.**
  The binding records `--token-env` and/or `--token-command` and never the token.
  Later commands, including the environment for a Pi worker, use that source and
  do not fall back to this machine's hub-env token. Peer commands and
  `kxmd tenant status` resolve one project id: flag or `KXMD_PROJECT`, then
  `.kxmd/project.yaml`, then `package.json`, then the directory name. The
  SSH-forward recipe is in
  [Operate a KXMD hub](docs/operations.md#cross-box-peer-attach).

- **A live agent step uses a configurable one-shot timeout, and a cancelling run recovers when its child has already exited.**
  The bound is the step `timeoutMs`, or the project `limits.agentStepTimeoutMs`
  when the step omits it (minimum 60 seconds, default one hour). A wider step
  is refused at prerequisites (`step_unsupported`, field `timeoutMs`). The
  effective value is written on the one-shot evidence. A `cancelling` run whose
  executing attempt's child already exited settles `executing_unrecorded`.
  Admission is released when a drive closes with a handoff, so a later drive
  is admitted, and `runs status` names the attempt. `writer-only`,
  `reviewer-arch-only`, and `reviewer-cli-only` are one-step workflows
  (`implement-only`, `review-arch-only`, and `review-cli-only` still resolve), driven with
  `kxmd lane run <unit> --workflow <id> --brief <file>`. See
  [kxmd lane](docs/reference/cli-reference.md#kxmd-lane),
  [runs status](docs/reference/cli-reference.md#kxmd-runs-status),
  [project limits](docs/reference/config-reference.md#kxmdprojectyaml-kxmdprojectv1),
  [step fields](docs/reference/config-reference.md#step-fields),
  [developer workflows](docs/reference/workflow-catalog.md#repository-developer-workflows),
  and the [transport recipes](docs/contributing/assignment-runner.md#transport-only-recipes).

- **`kxmd land` verifies, regenerates docs, and squash-merges the current branch.**
  The stages are `verify`, `docs`, `push`, `pr`, `rebase`, `unblock`, `merge`,
  `release`, and `milestone`. `npm run verify` is the first stage and is not
  replaced. Rebase resolves only the dist rebuild, the CHANGELOG Unreleased
  union, and the tracker "Landed in this tree" union, for at most five rounds.
  A required review is reported. The `land` workflow in `.kxmd/workflows/land.yaml`
  runs the same gates and may be refused until gate-only workflows are supported.
  See the [CLI reference](docs/reference/cli-reference.md#kxmd-land).

- **`kxmd assign` is the entry to the developer assignment runner.**
  `run`, `witness`, `plan-current`, `attribute`, `observe-cost`, `accept` and
  `change-report` spawn `scripts/assignment-run.mjs` with the same flags as the
  just recipes. The runner still performs every check and writes every file.
  The just recipes stay until one real unit has been accepted through
  `kxmd assign`. See the
  [CLI reference](docs/reference/cli-reference.md#kxmd-assign).

- **`kxmd lane` keeps one git worktree per unit beside the control checkout.**
  `create`, `list`, `status`, `drop` and `run` store a 0600 record in
  `.kxmd/state/lanes.json` keyed by the resolved base sha, and `drop` never
  deletes the branch. `kxmd run --brief <file>` and `--lane <unit>` start that
  work, and `--lane` is also accepted by `kxmd runs status`, `drive`, `receipt`
  and `cancel`. The `just worktree` and `just worktree-drop` recipes now call
  those verbs. The refusals a user can see are `lane_exists`, `lane_missing`,
  `lane_base_unresolved`, `lane_dirty`, `lane_run_open`, `brief_unreadable` and
  `brief_and_prompt`. A live writer step through `kxmd lane run` is bounded by
  the step's `timeoutMs` or the project's `limits.agentStepTimeoutMs`, default
  one hour. See the
  [CLI reference](docs/reference/cli-reference.md#kxmd-lane).

- **The tailnet docs site is built and served with `kxmd docs build` and `kxmd docs serve`.**
  `kxmd docs build` runs `node plans/kxmd-roadmap/update-dashboard.mjs` from the
  project root and returns its exit code. `kxmd docs serve` runs
  `python3 ops/docs-site/serve.py`, streams its output, and passes `--port`
  through when it is set. Both refuse `project_required` outside a KXMD project,
  and `docs_generator_missing` or `docs_server_missing` when the file is absent.
  `--dry-run` prints the command and starts nothing. The header wordmark is the
  portal mark, and the slate palette uses `#0e0d0b`, `#3068da`, and `#f2eee7`.
  `kxmd docs build` validates the roadmap state file and refuses when it does not match the schema.
  See the [CLI reference](docs/reference/cli-reference.md#kxmd-docs).

- **Claude-only workflow recommendations now fail honestly when execution is unavailable.**
  `suggest` honors explicit harness constraints, uses flat installable IDs and verified
  capability-appropriate routes, refuses unchecked existing definitions, and never substitutes a
  different writer. `workflow add` validates IDs and runner-compatible YAML before
  writing; picked/imported dry runs leave configuration untouched. `gate validate
  --file` accepts local YAML without changing webhook environment-source validation.
  Run output distinguishes creation from execution and names live prerequisites and
  `runs drive/status/receipt`; incompatible `task run` requests leave tasks unchanged.
  Harness inventory reflects the project default, and initialization explains the
  generic Pi/npm starter settings. Claude's one-shot profile remains read-only; Pi/Grok
  writer recommendations require audited writer admission. See the [CLI reference](docs/reference/cli-reference.md#kxmd-suggest).

- **`kxmd workflow add --template <name>` writes a valid first workflow.**
  `implement-and-verify` (the `implementer` agent, then the project's `test` gate; a
  failing gate sends the work back to `implement` at most twice), `dual-critic-review` (two
  review steps run as the `coordinator` agent between them) and `spec-and-plan` (plan, then
  review the plan, both as `coordinator`, read-only) are written under the workflow id you
  give. Each uses only what `kxmd init` creates, the `coordinator` and `implementer` agents,
  the `control` repository and the `test` gate, so it loads and plans as generated.
  `--template` needs a workflow id (`workflow_id_required`), cannot be combined with
  `--file` or `--pick` (`workflow_add_conflict`), and names the three templates when the
  name is unknown (`workflow_template_unknown`); the three refusals exit 2 and honour
  `--json`.

- **Fenced hub leases, and shared external effects that will not run without one.**
  `POST /v1/leases/:resource/acquire|renew|release` are agent-authenticated and
  project-scoped (the hub prefixes the caller's project onto the resource name). Each call
  is a compare-and-set inside one store transaction on the **hub clock**, with TTLs bounded
  to 5 s–10 min. The fencing token starts at 1, survives renewal unchanged, and increments
  only when a new holder takes over an expired lease, so a holder that returns after its
  deadline is told its token was superseded instead of writing behind its replacement.
  Shared external effects (`git-push` to a ref the run does not own, `pr-create`,
  `tracker-issue`, `webhook`) acquire a lease keyed by `targetRef` before executing, record
  `{leaseResource, fencingToken}` in the receipt, renew on the existing Q6 heartbeat, and
  re-present the token at commit; a superseded token leaves the effect `in-flight` and the
  attempt `blocked_uncertain` with nothing retrying. An unreachable hub refuses the effect
  (`effect_lease_unavailable`) rather than executing it unfenced. Unique-namespace kinds
  (`git-branch`, `git-commit`, and a push to the run's own branch) stay lease-free.

- **`kxmd peer send --allow-offline` queues to a registered offline peer.**
  `POST /v1/messages` accepts `allowOffline: true` (also `kxmd_send.allowOffline`): a
  registered agent in the same project is stored `queued` instead of `target_not_found`,
  real-time `publish` is skipped, and the existing reconnect cursor delivers the message
  once on resumption. Unknown names still fail closed. TTL expiry is unchanged; queued
  messages are not evidence unless `workflowContext` was hub-authorized at send.

- **Per-tenant hosting operations, and a backup that covers the whole state set.**
  `docs/operations.md` gained a *Per-tenant hosted deployment* section (one tenant = one box
  = one hub; loopback-only hub and supervisor; the tenant's proxy owns TLS and the browser
  session; a reverse-proxy contract states what must hold without shipping generated proxy
  config) and a rewritten *Backup and restore* that enumerates tenant state **by root**,
  because the roots are not interchangeable and two of them are easy to mistake for one:
  `$R` the fixed checkout `.kxmd` tree (project, model, role, route, price and provenance
  definition, environment, goals, tasks, memory, improvement candidates, skills — none of
  which follow any workspace override); `$D` the workspace directories (config, logs,
  assets, state — moved by `--workspace`/`KXMD_WORKSPACE_DIR`, each individually
  overridable, and `--workspace` ignores those overrides); `$W` the workspace state
  directory (hub database, worker routing and recovery manifests, Pi sessions); `$S`
  host-local machine state (`KXMD_STATE_HOME`, absolute or rejected: Runtime `registry.db`
  holding the supervisor claim as a registry row, per-project `run-events.db` **and its
  full-filename `.run-prompts.json` sidecar**, repository bindings, `update.yaml`, hub
  binding and credential records); `$C` user configuration; and `$T` federated telemetry,
  resolved independently of `$C` and written by an exporter that currently has no
  production caller. It separates recovery-critical manifests from Pi model histories whose
  backup is an existing policy **choice**, marks what is disposable (PID and claim files,
  `session-brief.json`, the re-generable supervisor token), applies WAL consistency to
  every SQLite store, records each override as part of the backup, and notes that a bound
  member repository's own `.kxmd/repo/` files live on that member's filesystem — so copying
  the binding JSON alone is not a restore path for an external member. The previous recipe
  stopped the hub and copied `kxmd.db`, which is a hub-only backup: a restore can pass every
  hub check and still lose run history, the prompts that explain it, the project definition,
  and the bindings that make the box reproducible.

- **Playwright uses Obscura by default.** `resolveBrowserCdpEndpoint()` returns `OBSCURA_CDP_URL` or `http://127.0.0.1:${OBSCURA_PORT:-9222}`. `KXMD_BROWSER=steel` still returns the Steel session CDP URL. `node scripts/obscura.mjs` downloads pinned Obscura v0.2.3 and serves it with `--allow-private-network`. `npm run e2e` runs the Playwright smoke test in `test/e2e/` over CDP and does not run `playwright install`. Steel remains the path for human takeover, MFA, and the live session viewer. See [ADR-0005](docs/adr/ADR-0005-obscura-default-playwright.md) and [How do I connect Playwright to Obscura?](docs/kb/how-to-connect-playwright-to-obscura.md).

- **An opted-in role continues a failed attempt on the next admitted route.**
  `policy.fallback.onError` lists `rate_limit`, `transport`,
  `provider_unavailable`, and `context_overflow`. An empty or absent list is
  unchanged: the attempt fails on the first route. The walk is bounded by
  `maxSwitches` (default 1), skips a critic-vendor collision when the role
  requires vendor independence, and records `routing.route_switched` plus a
  `route_switch` log line. A bounded redacted transcript is appended to the
  next prompt. `revert: never` keeps the successful route for later steps in
  the same run. `kxmd routing report` and `kxmd improve report` show the switch.
  Cancellation, policy refusal, authentication, an unhosted model, a gate
  failure, tool policy, and admission errors do not walk. See
  [role fallback](docs/reference/config-reference.md#kxmdrolesroleyaml-kxmdrolev2)
  and [mid-attempt fallback](docs/reference/harness-routing.md#mid-attempt-fallback).

### Changed

- **OpenRouter list prices for Gemini 4 Carbon and Argon, GPT-5.6 Sol, and GLM 5.3 Flash.**
  Verified against `https://openrouter.ai/api/v1/models` on 2026-12-03.
  `.kxmd/prices.yaml` is dated 2026-12-03. `google/gemini-4-carbon` and
  `google/gemini-4-argon` (high, medium, and low share the Argon anchor) are
  $4 / $20 per 1M tokens (batch $2 / $10, cache read $0.20, cache write $0.375).
  `openai/gpt-5.6-sol` and `openai/gpt-5.6-sol-pro` are $5 / $30 (batch
  $2.50 / $15, cache read $0.50, cache write $6.25).
  `openrouter/z-ai/glm-5.3-flash` is $0.15 / $0.50 (cache read $0.03). That
  list price is volatile. The `zai-coding-cn` coding-plan row is unchanged.
  Writer, planner, and critic rosters are unchanged.

- **Model catalog prices for GPT-6.2, Fable 5.2, and Gemini 4 Hydrogen and Carbon.**
  Verified against `https://openrouter.ai/api/v1/models` on 2026-11-18.
  `.kxmd/prices.yaml` is dated 2026-11-18. `openai/gpt-6.2-sol` and
  `gpt-6.2-sol-pro` are $2 / $10 through 272,000 prompt tokens, then $4 / $15
  (batch $1 / $5, 1.05M context). `openai/gpt-6.2-astra` and `gpt-6.2-astra-pro`
  are $8 / $40, then $16 / $60 (batch $4 / $20). GPT-6.2 Astra Pro is the
  current Tier 3 list option. Workflow-catalog role lines still name
  GPT-6 Astra Pro. `anthropic/fable` follows Claude Fable 5.2 at $8 / $40
  (batch $4 / $20, 1M context), including `~anthropic/claude-fable-latest`.
  `claude-fable-5` and `claude-fable-5.1` stay resolvable at $10 / $50.
  `google/gemini-4-hydrogen` is $1.50 / $7.50 (batch $0.75 / $3.75). Its
  default effort setting can inflate cost. `google/gemini-4-carbon` is
  $2 / $10 through 2026-11-30, then $4 / $20 (batch $1 / $5), and it uses
  more thinking tokens. Planner, writer, reviewer-cli, and agy defaults are
  unchanged. `docs/workflow-guide.md` points at the workflow catalog.

- **Workflow catalog prices were re-verified against OpenRouter on 2026-11-04.**
  Candidate prices in [the workflow catalog](docs/reference/workflow-catalog.md)
  match `https://openrouter.ai/api/v1/models` from that day.
  `deepseek/deepseek-v4-pro-0813` is $0.115 input and $4.60 output per 1M
  tokens, so it leaves the Tier 1 workhorse picks for `qwen/qwen3.7-plus` or
  `google/gemini-3.8-flash`. The adversarial security slot names
  `moonshotai/kimi-k3.1-pro` ($2 / $10), which also replaces `kimi-k3` on long
  agentic work. It is slow and not interactive. `openai/gpt-6.1-terra`
  ($1 / $5, then $2 / $7.50 above 272,000 prompt tokens) is the cost-sensitive
  Tier 1/2 workhorse and the third `reviewer-cli` fallback. Primary stays
  GPT-6.1 Sol and the backup stays GPT-5.6 Sol. The planner stays Fable, then
  Sonnet 5.5. The writer roster is unchanged. `openai/gpt-6-luna` ($0.10 / $0.50)
  replaces GPT-5.6 Luna in Tier 0. `anthropic/claude-haiku-5.5` ($0.10 / $0.50,
  1M context) replaces Haiku 4.5. `poolside/laguna-s-2.1` is gone; that slot
  names `qwen/qwen3.8-flash`. `z-ai/glm-5.3-flash` is $0.0269 / $0.0996 and
  the list price is volatile. `z-ai/glm-5.3` is $0.08 / $3.60.
  `.kxmd/prices.yaml` is dated 2026-11-04. The retired
  `qwen/qwen3-coder-plus` row stays marked historical. The weekly refresh
  still does not rewrite `zai-coding-cn/glm-5.3` or the flash coding-plan row.

- **Workflow catalog prices were re-verified against OpenRouter on 2026-10-29.**
  Candidate context windows and list prices in
  [the workflow catalog](docs/reference/workflow-catalog.md) match
  `https://openrouter.ai/api/v1/models` from that day. `openai/o3-mini-high`
  and `kwaipilot/kat-coder-pro-v2.5` are gone. The semantic equivalence
  verifier ranks `openai/gpt-6.1-sol` first, the CLI critic, then
  `openai/gpt-5.6-sol`. The old Kat Coder slots name `qwen/qwen3-coder`.
  Catalog roles that named `x-ai/grok-4.6` now name `x-ai/grok-4.7`. The
  writer roster is unchanged. Guided setup follows the software-engineering
  lists, so a signed-in `grok` harness is admitted as `xai/grok-4.7`, and
  the equivalence verifier can select `gpt-6.1-sol`. `.kxmd/prices.yaml` is
  dated 2026-10-29. `z-ai/glm-5.3-flash` is still $0.15 input and $0.50
  output per 1M tokens (cache read $0.03), context 1,048,576. That list
  price is volatile. `zai-coding-cn/glm-5.3` follows the public list price,
  $0.0699 input and $1.40 output (cache read $0.0689).
  `qwen-token-plan/deepseek-v4.1-flash` follows the public list price for
  its alias, $0.045 input and $0.50 output (cache read $0.006). The weekly
  refresh still does not rewrite those two non-OpenRouter rows. Inventory
  `standard` rates were refreshed the same day. GLM 4.6 remains $0.50 / $2.00
  at 204,800 context.
- **OpenRouter GLM 5.3 Flash is $0.15 / $0.50 again.**
  Checked 2026-10-21 against `https://openrouter.ai/api/v1/models`
  (`z-ai/glm-5.3-flash`: prompt `0.00000015`, completion `0.0000005`,
  cache read `0.00000003`). `openrouter/z-ai/glm-5.3-flash` moves from
  $0.047076 input and $0.12 output (cache read $0.006) to $0.15 input and
  $0.50 output (cache read $0.03) per 1M tokens. The coding-plan row
  `zai-coding-cn/glm-5.3-flash` keeps its own tier at $0.15 / $0.50 (cache
  read $0.03). This list price is volatile
  and has flipped between those two tiers for several days. Trust the weekly
  OpenRouter   refresh over the static row. The inventory `standard` rates for
  `z-ai/glm-5.3-flash` match. The 2026-10-21 catalog recorded that move.
- **`kxmd vision assert` defaults to the admitted OpenRouter GLM route.**
  The built-in route is `openrouter/z-ai/glm-5.3-flash`, invoked as
  `pi --model openrouter/z-ai/glm-5.3-flash`. The old default
  `zai-coding-cn/glm-5.3-flash` is not allowlisted, and that id no longer
  has a special argv. `kxmd init` admits the vision route and does not add
  a model file or a roster entry for it. A live accuracy witness is
  `test/core/vision-accuracy.test.ts`. It calls Pi only when
  `OPENROUTER_API_KEY` is set; otherwise it checks
  `test/fixtures/vision/` and does not use the network.
- **`kxmd init` starts the writer on Grok 4.7.** The starter model file is
  `.kxmd/models/grok-grok-4-7.yaml` (`grok` / `grok-4.7`, selector
  `xai/grok-4.7`, alias `grok-default`). The writer roster, the built-in
  coder and browser modes, the general subagent default, the Pi producer
  default, and the `kxmd routing benchmark` arm list use the same model.
  Selector examples may still show `grok-4.6`. Guide candidates name
  `grok-4.7`. `.kxmd/prices.yaml` keeps both price rows.

- **The planner fallback is Claude Sonnet 5.5.** `claude-fable` stays the
  planner primary. `claude-claude-sonnet-5-5` (`claude` / `claude-sonnet-5.5`,
  selector `anthropic/claude-sonnet-5.5`, read-only, effort `medium`) is the
  next route, ahead of `pi-qwen3-8-flash-openrouter`. The October 2026
  bake-off scored Sonnet 126 and Fable 110 out of 150, at about one fifth
  the list cost, which was not enough to replace the primary. OpenRouter
  listed `anthropic/claude-sonnet-5.5` on 2026-10-20 at $2 input and $10
  output per 1M tokens. See
  [Planner bake-off, October 2026](docs/evals/planner-bakeoff-2026-10.md).
- **Writer #2 is OpenRouter Qwen3.7 Plus.** `pi-qwen3-7-plus-openrouter`
  (`openrouter/qwen/qwen3.7-plus`) replaces `pi-qwen3-coder-plus-openrouter`.
  OpenRouter no longer lists `qwen/qwen3-coder-plus`. The live catalog on
  2026-10-17 prices Qwen3.7 Plus at $0.32 input and $1.28 output per 1M
  tokens, with a 1,000,000-token context and tool support. The old model
  file stays `status: retired`, off every roster, and `qwen-openrouter-pi`
  no longer resolves. `.kxmd/prices.yaml` keeps the last Coder Plus row and
  adds the Qwen3.7 Plus base tier. The dev helper's only Pi writer is
  `openrouter/qwen/qwen3.7-plus`.
- **The CLI critic is Codex GPT-6.1 Sol.** `codex-gpt-6-1-sol` is the
  `reviewer-cli` primary (`codex` / `gpt-6.1-sol`, effort `low`).
  `pi-qwen3-8-flash-openrouter` stays the other-vendor fallback, and
  `codex-gpt-5-6-sol` stays admitted as the last fallback. Architecture
  review stays `claude-fable`, then `pi-glm-5-3-flash-openrouter`. Pro is
  the same model with reasoning mode `pro`, not a separate route. List
  price is $2 / $10 per 1M tokens through 272,000 prompt tokens ($0.10
  cached input, $2.50 cache write), then $4 / $15.

- **The writer rotation's agy routes are Gemini 4 Argon.** `agy-gemini-4-argon-high`
  (alias `gemini-agy`) and `agy-gemini-4-argon-medium` are writer #3 and #4.
  `agy-gemini-3-8-flash-medium` stays #5 because Argon needs a paid Google AI
  Pro, Ultra, or Enterprise plan and `agy -p` exits when the pinned model is
  missing. `agy-gemini-3-8-flash-high` stays #6 so that admitted model file
  remains on a roster. `.kxmd/routes.yaml` admits `google/gemini-4-argon-high`
  and `google/gemini-4-argon-medium`. `.kxmd/prices.yaml` is dated 2026-10-17
  and follows the live OpenRouter list, including Argon at $2 / $10 per 1M
  tokens through 2026-11-30 ($4 / $20 after that). `.kxmd/models/inventory.yaml`
  was refreshed from OpenRouter and Nous. Pi, Grok, and agy were not installed,
  so CLI-only rows stay, and the new agy Argon and Claude 5.5 rows were added
  by hand.

- **`kxmd update --kxmd` defaults to npm.** Missing or source-less `update.yaml` now
  uses the public `@kontextmind/kxmd` package instead of the GitHub release tarball.
  `source: github` still selects the digest-checked tarball. When the working
  directory is this repository, `--kxmd` installs the local files and does not fetch.
- **`kxmd update` is a full update by default.** Bare `kxmd update` and `--all` run
  detected harness `--self` first (default harness leading), then the kxmd package,
  then extensions and models. `--kxmd` remains kxmd-only. Detected harness updater
  failures on `--all` degrade the receipt and do not fail the command; an unknown
  harness id still exits 2.
- **`kxmd land` runs `npm` on Windows.** The verify stage launches `npm.cmd` through `cmd.exe` when `npm` is not an `.exe`.
- **npm 12 `pack --json`.** The install smoke and pack tests accept the package-keyed object as well as the older one-element array.
- **Roadmap links on Windows.** `kxmd land` keeps the git symlink text when this process cannot create the `docs/roadmap` links.

- **Tool policy is enforced at load and before dispatch.**
  `coordinator` and `read-only` select the read-only one-shot profile.
  `workspace-writer` and `tests-writer` select the edit profile. Dispatch
  uses the narrowest of the role `permission`, that preset profile, and the
  step's repository access. An agent preset wider than its role is
  `tool_preset_exceeds_role` at load, and `step_unsupported` before a
  producer starts if those files were already loaded. A write step whose
  resolved profile is read-only is the same handoff. The detail names the
  role permission and the step access. `tools.allow` and `tools.deny` stay
  on the MCP surface through `enforceToolPolicy`. See
  [agent files](docs/reference/config-reference.md#kxmdagentsidyaml-kxmdagentv1).

- **The checked-in price catalog and model inventory match the live OpenRouter and Nous feeds.**
  `.kxmd/prices.yaml` is dated 2026-09-28. It adds `xai/grok-4.7` (alias
  `x-ai/grok-4.7`) at $1.60 input and $4.80 output per 1M tokens, with cache
  read $0.40. `openrouter/z-ai/glm-5.3-flash` moves from $0.09 / $0.30 to
  $0.15 / $0.50 (cache read $0.03); the anchored `zai-coding-cn/glm-5.3-flash`
  row moves with it. `qwen-token-plan/deepseek-v4.1-flash` (alias
  `deepseek/deepseek-v4.1-flash`) moves from $0.15 / $0.60 to $0.014 / $0.40
  (cache read $0.004) because the routing docs still name that selector.
  `xai/grok-4.6` stays: its base rate still matches the live catalog, and code
  and tests still name it. `.kxmd/models/inventory.yaml` was refreshed with
  `kxmd models inventory-refresh`. Pi, Grok, and agy were not installed for that
  fetch, so models that exist only in those CLIs remain the 2026-09-16 rows.

- **Windows pull-request unit lanes finish inside the job limit.** The light
  lane on `windows-latest` was cancelled at 20 minutes on #361, #362, and
  #363 after it stopped reporting tests. `package-install.test.ts` (171s on
  that lane, 67s on Linux) now runs with the serial files. The other light
  files are split into `light-1` and `light-2`. POSIX `#!/bin/sh` shims in
  the land tests are skipped on Windows. A missing Windows `.cmd` is not
  reported as an installed harness: `cmd.exe` answers for a command that is
  not on `PATH`, and that answer was counted as detection. Unix `0600` mode
  checks, 8.3-versus-long temp paths, and forward-slash path checks in the
  unit tests match what Windows can report. A spawned MCP server is stopped
  by closing stdin, which runs its unregister path, before its temp directory
  is removed. A directory that is still locked is retried for about three
  seconds and then left behind, instead of a 20-by-250ms backoff (about 52
  seconds) that the Windows light lane still paid once per locked directory.
  The portal supervisor test uses that same cleanup after shutdown: a raw
  `rmSync` raised `EPERM` on Windows, failed `light-2`, and cancelled the
  other Windows lanes. `CI / required` still fails when a lane fails or is
  cancelled.
  See [CI and release](docs/contributing/ci-and-release.md).

- **Workforce ids use one convention, and old ids still resolve.**
  Role ids stay `planner`, `writer`, `reviewer-arch`, and `reviewer-cli`.
  Agent ids and agent-step ids use those same names. Route ids are
  `<harness>-<model-slug>[-<provider>]`. `kxmd init` writes `planner.yaml`
  and `writer.yaml`; `coordinator` and `implementer` remain aliases.
  `opus-claude` is removed because `opus` is not an admitted selector.
  `qwen-token-plan/*` and `zai-coding-cn/*` left `.kxmd/routes.yaml` because
  those harnesses are not allowlisted.   `node scripts/workforce-lint.mjs`
  fails `npm run check` and `npm run validate:pr` when a route, a roster
  entry, or an id breaks the convention, and when a roster entry omits
  `effort` or names one outside `off`, `minimal`, `low`, `medium`, `high`,
  `xhigh`, and `max`. An admitted selector with no route is a warning.
  The Claude helper accepts `fable` only. #343's architecture critic ran on
  `opus` because the justfile recipe review-arch hardcoded that model while
  `reviewer-arch` listed only `fable-claude`. That recipe is gone; a request
  for `opus` fails closed.

- **Dispatch reads role and model files, and agents bind a role.**
  `scripts/roster-policy.mjs` builds the developer policy from
  `.kxmd/models/*.yaml` and `.kxmd/roles/*.yaml` at `refs/remotes/origin/main`.
  The engine resolves harness, model, and effort from the agent's `role`
  and that role's roster. A step `model` does not override that route.
  `kxmd routes` prints `policy` (`admitted`, `disabled`) and `membership`
  from the role files. `.kxmd/routes.yaml` keeps admitted and disabled
  selectors. `reviewer-arch` resolves to `claude-fable` (alias `fable-claude`).
  `agy-gemini-3-8-flash-high` (alias `gemini-agy`) is in the writer lineup.
  An agent `tools.preset`
  may only narrow its role preset; that rule is recorded and enforced in P3.

- **Role and model files are live `kxmd.role.v2` and `kxmd.model.v2`.**
  `schemas/role.schema.json` and `schemas/model.schema.json` are the files
  `kxmd config` validates. Each admitted roster route is a
  `.kxmd/models/<route-id>.yaml` (`harness`, `model`, `vendor`, `status`,
  `permissions`, and `origin` when the route records one). Native routes may now carry an `origin` block; the validator's `origin_unexpected` refusal was removed. `kxmd role modify`
  takes `--add-route <route-id>` and `--remove-route <route-id>`. `kxmd role add`
  takes repeatable `--route <route-id>` (the first id is primary) instead of
  `--harness` and `--model`. Adding a
  route exits 1 when `.kxmd/models/<route-id>.yaml` is missing
  (`kxmd: route '<route-id>' is not a file under .kxmd/models/`).
  The writer roster again includes `google/gemini-3.8-flash-high` as
  `gemini-agy`. These selectors stayed off the v2 rosters because nothing
  in the developer ceilings or the harness inventory can dispatch them:
  `zai-coding-cn/glm-5.3-flash`, `qwen-token-plan/qwen3.8-flash`,
  `qwen-token-plan/qwen3.8-max`, and `zai-coding-cn/glm-5.3`.
  Dispatch resolves harness, provider, model, and effort from the role roster.
  A live request with no harness is refused. A roster entry with no effort
  leaves thinking unset.

- **Usage errors under `--json` print a `usage_error` envelope and exit 2.**
  A missing required option, unknown command, or other Commander usage error
  writes `kxmd.cli-result.v1` to stdout with `command`, `error`, and `detail`.
  Text mode still prints the Commander line on stderr.

- **Windows Validate legs run again on GitHub-hosted `windows-latest`.** The PR gate
  still requires only `Validate (linux, Node 22.19.0)` and `Validate (linux, Node 24)`
  on ARC `kontextmind-doks`. Windows Node 22.19.0 and 24 report `validate:pr` but are
  not protect-main required checks. Nightly complete coverage and release stay on
  Linux. See [CI and release](docs/contributing/ci-and-release.md).

- **The rotation surface drive uses is the one setup writes.** Guide setup appends only
  reviewed selectors to `.kxmd/routes.yaml`. It skips Google guide candidates: Google's
  route is the Pi `antigravity` provider, which a Runtime drive cannot reach yet, so a
  Google role falls to its next reviewed candidate or is not written.

- **CLI and Studio stop reporting work they did not do.** Drive help no longer
  describes the default as a model-free simulation. A Studio mutation with no handler returns 501 and `mappedToCli: false`.

- **Missing cost stays unknown.** `kxmd prices acknowledge` restamps the local catalog
  as today without fetching vendor rates, which is what an estimate will accept.
  Routing totals are null when any attempt has no cost, and those rows sort after
  complete-cost rows. `kxmd improve` stays proposal-only. Wiki compile writes a file
  only with `--out` and does not ingest.

- **The workflow loader refuses a gate step that can never settle
  (`gate_outcome_impossible`).** A gate step settles only on `passed` or
  `implementation-failure` when `expect` is `pass`, and only on `passed` or `repro-missing`
  when `expect` is `fail`. A step that declares an outcome it never produces (typically
  `failed`) and leaves one it does produce undeclared is now a load error naming the
  outcomes to declare, so `kxmd init`, `kxmd run` and `kxmd run --dry-run` report it before a
  run exists. Such a workflow used to load, and a failing gate attempt could not settle:
  the run was handed off with `attempt_unsettled` and later gate steps in the project were
  held with `gate_recovery_pending`. An extra outcome next to every produced one still
  loads, as in the `verify` step `kxmd init` writes. This repository's `default` workflow,
  the example project and the unsupported-gate fixture now route gate failures on
  `implementation-failure`. **Check your workflows:** a gate step that routes failures only
  on `failed` no longer loads.

- **`kxmd run` prints how to drive the run it created, and drive refusals say why.** The
  text output's second line is
  `drive it model-free: kxmd runs drive <runId> --simulated --wait (or cancel: kxmd runs cancel <runId>)`,
  and the command's help now reads "Create a KXMD run (offline-first;
  `kxmd runs drive <runId> --simulated` executes it model-free)" instead of saying no steps
  execute until the run engine lands. The JSON result and its
  `phase` are unchanged. A `run_handoff_required` refusal from `kxmd runs drive` now ends
  with `(handoff reason …; field …; detail …)`, each part capped at 200 characters; a run of
  a workflow that declares `limits.maxAgentTimeMs`, for example, reports `limit_unsupported`
  on that field. Top-level help names the product KXMD instead of KontextMind,
  and `kxmd init` text output lists each validation issue as `file: code: message`.

- **`kxmd suggest` recommends only KXMD command skills.** Suggested skills come from the
  command skills shipped in `plugins/kxmd/skills` (such as `kxmd-workflow`, `kxmd-runs`,
  `kxmd-peer` and `kxmd-context-memory`), never from skills that do not ship
  (`troubleshooting`, `modern-web-guidance`) or from the KontextMind knowledge-plane
  skills.

- **The Claude plugin's MCP errors name the user's next step, and a session appears to
  peers before its first tool call.** An unreachable hub names the URL and `kxmd hub start`
  or `/plugin configure kxmd@kxmd`; `invalid_auth` names the project token; a
  `session_token_invalid` denial says to unset or replace `KXMD_SESSION_TOKEN` when the token
  came from the environment, or to run `kxmd session token --clear` when it came from the
  token file. Denials still fail closed. A second concurrent session whose agent name is
  already active registers once as `<name>-<pid>` and says so on stderr. In a KXMD project
  with a project token and a session policy that allows `kxmd_inbox` and `kxmd_reply`, the
  server registers right after the MCP handshake instead of at the first tool call, and it
  leaves the hub when stdin closes. The server instructions point Claude at `kxmd_context`
  and at telling the user the next step, in under 800 characters.

- **The Claude plugin README is rewritten, and its tool table is pinned to the MCP
  server.** It covers requirements (`node` on `PATH`, a hub, and the `kxmd` CLI for the
  operator only), installing from Claude Code or the shell, each `userConfig` option and
  which token to use (this project's token, never the hub admin token), what the MCP server
  and the SessionStart hook do, every published MCP tool, pushed channel mode versus pull
  mode, the 0.7.1 version pin with the uninstall-and-reinstall refresh (plugin options must
  be entered again), and troubleshooting for each user-directed error. A test fails when
  the README's `## MCP tools` rows and the server's `tools/list` disagree in either
  direction. The configuration docs now say that `kxmd_await` waits at most 60 seconds.

- **The skill suite is rescoped: every command has one owning skill, and `kxmd-setup` is
  renamed `kxmd-mind-setup` with no alias.** `skill-suite.json` declares all 29 bundled
  skills (13 KXMD command skills, 7 browser skills, 9 KontextMind knowledge-plane skills),
  and each of the 34 registered top-level `kxmd` commands is owned by exactly one of them
  (`models`, `routes` and `ssh` by `kxmd-harness-auth`, `tenant` by `kxmd-hub-ops`, `explain`
  by `kxmd-context-memory`). The nine knowledge-plane skills are kept; their descriptions now
  start by saying they cover only the separate `kontext` CLI and `km_` tools, so they
  trigger only when the user names KontextMind. The command skills were rewritten against
  the current CLI help and drop stale claims (the run engine "not landed", port 8787,
  `gate validate` on YAML, `fanout --idempotency-key`). `kxmd-project-setup` now walks from
  `kxmd init` through a trust-reviewed first workflow to a simulated, receipt-verified run,
  stopping where the user reviews and commits `.kxmd` changes, and `kxmd session brief`
  (which saves a 24-hour operator token) appears only under its operator steps. **Rename:**
  anything that names the `kxmd-setup` skill must name `kxmd-mind-setup`.

- **Context packets rank by deterministic task relevance.** `kxmd context get`,
  `kxmd_context` and Runtime dispatch order eligible items by nine keys: open
  contradictions first, project before `_shared` defaults, items that share a word with
  the task before items that do not, role kind priority, a lexical BM25 score over the
  item's summary and state key, confidence, authority, recency (newest first), then id.
  Scoring uses a fixed English stopword list and no model, clock or randomness, so the
  same records and request give the same packet. Contradiction and project-first order
  are unchanged. The token budget is filled first-fit, so one oversized item no longer
  stops smaller ones from fitting, and non-current state and proposed skills no longer
  consume budget. `audit.relevance` reports numbers only (`taskTokens`,
  `matchedCandidates`, and a rounded score per selected item).

- **`kxmd_improvement_report` returns ranked, redacted cross-run signals.** Alongside the
  per-area reports, `GET /v1/improvements` returns `signals`: journal entries from the
  project's runs merged by evidence class, then an error's stage, then a normalized
  summary that is redacted before it becomes a key. Only errors, open contradictions,
  lessons and still-proposed skill candidates count. Priority is distinct runs × severity
  (3/2/1) × mean run attempts × evidence confidence; an unknown run cost counts as 1 and
  is labelled `unknown`, never 0; security signals rank first. The journal and
  retrospective loop covers hub webhook runs only; `kxmd run` (Runtime) runs have no
  journal yet.

- **Recall ranks exact phrases, then token relevance, then id, and returns a relevance
  per item.** `kxmd context recall` and `kxmd_recall` previously returned substring matches
  in id order. Items that neither contain the query nor share a word with it are still
  left out, and results still carry metadata only, never summaries.

- **The hub logs task and query sizes, not their text.** `context_packet_assembled` now
  records `taskChars`, `taskTokens` and `matchedCandidates`, and `context_recall` records
  `queryChars` and `queryTokens`. The caller still receives its own request in the
  response.

- **Engine routing records carry an ask identity and only gate-negative outcomes.** Every
  `routing.attempt.recorded` record carries four engine-reserved `providerMetadata` keys,
  written after the producer's so a producer cannot spoof them: `workflowId`, `askSha256`
  (the same for one step and agent across runs, whatever the run was asked to do),
  `objectiveSha256` (the run prompt's digest) and `stepWrites`. A producer keeps up to 28
  keys of its own. `agentRole` defaults to the dispatched agent. `finalOutcome` is written
  only as `blocked` (a back edge) or `failed` (a producer error, an undeclared outcome or a
  failing terminal); acceptance is resolved later from the event log. Records written
  before this change are not backfilled.

- **`improvement.promotionPolicy` reports review readiness and never authorizes.**
  `kxmd improve` now reads `improvement.*` and reports, per candidate, `readyForReview` and a
  reason under the configured policy: `manual_pr` is always ready for an operator PR,
  `critic_quorum` waits for two critic receipts (the CLI supplies none, so it reports not
  ready), and `auto_threshold` needs `minRuns` distinct runs, `minPassRate`, and a mean
  recorded cost of at least `minCostSavings` over at least one cost sample. Every policy
  ends at an operator PR; the old `authorized` result is gone. Values fail closed field by
  field: an unknown policy is `manual_pr`, a half-life outside (0, 3650] days is 14, and
  out-of-range thresholds fall back to 10, 0.95 and 0.5.
  `improvement.telemetryHalfLifeDays` orders report rows through `weightedRecurrence` and
  never decides candidacy.

- **`kxmd routing report` reads Runtime records by default and counts only event-log
  acceptance as a Runtime pass.** Without `--file` it reads the current project's Runtime
  event store and then `.kxmd/logs/telemetry.jsonl` (the same sources as `kxmd improve`),
  and `--json` output gains `sources`. A Runtime attempt counts as a pass only when its run
  completed and the step was not re-entered. The ranking code is unchanged, and the rework
  column still reads `transitions`, which Runtime records do not set.

- **`kxmd improve --target` is removed.** It was accepted and never applied. Passing it
  is now an unknown-option error. `KXMD_IMPROVE_TARGET` still labels telemetry when it is
  written; no report reads that label.

- **Hub store schema v3 → v4, external-effects ledger v1 → v2.** The hub store gains a
  `leases` table and the ledger gains `lease_resource`/`fencing_token` columns. Neither has
  a migration lane: an older file is refused at open with `runtime_schema_outdated`, and the
  hub backup/restore ceiling in `database.ts` moves to 4 with the bump, so a v3 backup must
  be restored with the release that produced it. Delete the state file to start fresh and
  let `kxmd hub start` recreate it.

- **`kxmd tenant status`: one composed read for the portal, with the authorities labelled.**
  The portal needs hub metadata (roster, message queue, the hub's run projection) *and* the
  Runtime's authoritative run state, and the failure mode S2 exists to prevent is rendering
  one as the other. The new command reads both and labels every value with its source
  (`hub-projection` vs `runtime-authoritative`); an unreadable upstream becomes
  `unavailable` with a stable reason instead of being filled from the surviving source;
  projection/authoritative disagreements are listed as `discrepancies` rather than averaged;
  and `degraded` marks a partial read so `ok: true` never means "everything was seen". The
  hub read resolves the **admin** credential only — a project token would 401 on the snapshot route —
  and a malformed persisted record degrades that one source as `hub_credential_unreadable` rather than
  aborting the Runtime read with it. Reads run concurrently with a 5 s hub deadline, a 200 with an
  unusable body is `hub_response_invalid` rather than a healthy empty snapshot, and Runtime rows are
  event-log folded (the listing endpoint now folds, so a cached row can no longer be presented as
  state). A run whose fold refuses is labelled `runtime-cached` — the cache, not state — and is
  excluded from the cross-check, which reports `unverifiedFoldRuns` (or `runtime_fold_failed`)
  instead of letting a corrupt event log print "agree"; `kxmd runs list` names the same failure on
  the row instead of hiding it. The cross-check is honest about id spaces: hub runs and Runtime
  runs mint ids independently, so zero shared ids reports `unverified` (`run_identity_link_absent`)
  — never agreement — and only cleanly folded shared ids are compared. The Runtime read **attaches** to a live supervisor
  (`attachKxmdSupervisor`, new) and never starts one — a portal poller must not conjure a daemon, and
  "nothing is running" is an answer to render, not a condition to repair. Exits non-zero only when
  neither source could be read.

- **A Pi producer reply can no longer mint its own success.** `determineOutcome` scanned the
  reply for any declared outcome *word* and, failing that, returned `passed`. So
  `"the gate did not pass, so I would not call this passed"` settled the step as passed — the
  word was all it took — and an empty or prose-only reply was passed by default. Only a declared
  result counts now, and only when the step declares that outcome. Anything else is
  `failed`; an undeclared value still lands in `outcome_unknown` and terminates as `failed`, so a
  step without a `failed` transition cannot pass on a bad reply either. This matches the rule the
  one-shot producer already enforced, and `docs/contracts/lifecycles.md` now states it where
  `result_recorded` is defined. Three usage-capture fixtures that had been replying in prose now
  declare their result, which is what they were always supposed to do; the new test in
  `test/core/pi-producer.test.ts` covers prose, empty, and out-of-vocabulary replies.
  Cancellation fell through to `allowedOutcomes[0]` when a step declared neither
  `cancelled` nor `failed`, so aborting a `passed`-only step reported `passed`; a cancel now
  reports `cancelled` unconditionally and the engine terminates it `failed` when the step
  does not declare that outcome.

- **`kxmd migrate` is gone, and so is the state that only it could unlock.** Deleting the
  migration lanes left a converter with nothing to convert into: `plugins/kxmd/src/migrate.ts`
  (1,848 lines), its 1,598-line suite, the `migrate plan|apply|verify` commands, the
  `kxmd.migration-plan.v1` / `-decision.v1` / `-receipt.v1` schemas and their registry
  validators, the receipt reader / self-hash / byte-record helpers, and the
  `.kxmd/migration-receipt.yaml` path are all removed. A tree that still holds legacy
  `.kxmd/config` JSON now fails closed at load with `legacy_state_unsupported`, one issue per
  legacy file, and no receipt, plan, or option unlocks it — previously a verified receipt made
  a mixed tree loadable, which is exactly the dual-read surface this decision retires.
  `kxmd init` classifies such a tree as `mode: "legacy"` (was `"migrate"`), reports
  `legacyInputs`, and writes nothing. `docs/contracts/migration.md` is rewritten as a
  supported/refused matrix instead of a conversion spec, and the packed-install suite now
  builds its trust and run-lifecycle fixture by initialising a project directly, so that
  coverage survived rather than being deleted with the command. A new test asserts
  `kxmd migrate` is rejected as an unknown command: a retired verb must fail loudly, not
  resolve to nothing.

- **No schema migration lanes, no legacy stamp tolerance (single-operator tool).** Stepwise
  schema migration lanes are removed from the hub store and the per-project event store, and
  the external-effects store no longer runs an in-place `ALTER TABLE ... ADD COLUMN` whose
  failure it swallowed (that column is declared in the fresh schema, so the lane could only
  ever fire on an older store; the store has no production caller yet, so this closes the
  lane rather than fixing a live upgrade).
  A database stamped behind this build now fails closed with `runtime_schema_outdated` and
  a message naming the process that recreates the store (`kxmd hub start` for hub state, the Runtime for registry/event stores; `kxmd init` is project-only) — and the refusal never
  advances `user_version`, so the store stays identifiably old (WAL sidecars may still be
  checkpointed by opening the file, so the whole state set remains the backup unit — see
  [`docs/operations.md`](docs/operations/deploy.md)). Relabelling a store it refused to open would
  only hide the problem until a query hit a missing column. The coordinator fingerprint no
  longer recomputes over stored authority to forgive rows written before set canonicalisation:
  a stale coordinator is re-bound. Intake tests go from 23 to 22; the two forced-race tests
  now win against ordinary current-format rows, and one refusal test asserts the untouched
  stamp.

- **`kxmd hub bind` no longer stores a remote URL it cannot authenticate to.** A remote
  binding is a deliberate network decision, so it is now refused when no credential resolves
  (explicit `KXMD_AUTH_TOKEN`, or the persisted hub record's admin or project tokens) —
  mirroring the rule the hub already applies to its own listener, which refuses to bind
  beyond loopback without a token. The refusal carries `nextAction` and the same hint string
  in both the JSON payload and the prose line, so `--json` consumers are not left with a bare
  code and no way forward; a stored-but-unusable binding otherwise reads later like a
  network fault and gets debugged as one.

- **`kxmd hub view` and the session brief label the binding `loopback` or `remote`.**
  "Attached across a network" and "attached on this box" looked identical before, and only
  one of them puts a bearer on a wire. `localhost`, `127.0.0.1`, `::1` and `*.localhost` are
  loopback; `0.0.0.0`, LAN addresses and host names are remote. The **bind** guard is
  scoped to remote URLs — a damaged host record must not cost a local operator their start,
  and the first cut of the guard did exactly that. That is a statement about `hub bind`
  only: other client paths resolve credentials whatever the scope, so loopback commands can
  still fail on a malformed record.

- **Naming sweep:** the retired `vnext` naming is gone from file and folder names,
  symbols, constants, schema `$id` segments, and error codes (`vnext_*` is now
  `initialization_failed`, `initialization_io_failed`, `wait_failed`); package and
  folder names dropped the `kxmd-` prefix. `docs/vnext/` is `docs/contracts/`,
  `examples/vnext/` is `examples/project/`. Dated evidence under `plans/` and
  `.kxmd/logs/` keeps its original wording.

- **Read-only run projection:** `GET /v1/runs/:id` folds the event log without
  persisting a projection write, so a read cannot mutate run state or surface a
  false `run_projection_divergent`.

- **Steel clients authenticate to Authentik with `Authorization: Basic`.**
  `STEEL_AUTH_BASIC`, or `STEEL_AUTH_USER` and `STEEL_AUTH_TOKEN`, set that
  header on Steel HTTP requests and on the CDP options from `formatCDPConnect()`.
  `KXMD_BROWSER=steel` passes those headers through `connectBrowserOverCdp()`
  into `chromium.connectOverCDP`. Obscura stays the default and sends no Steel
  headers. `STEEL_AUTH_HEADER` overrides the value. The CDP URL omits the credential when
  those variables are set. A 302 to the identity provider fails closed and does
  not follow the login redirect. `STEEL_API_KEY` still sends the legacy
  `x-steel-api-key` header and `apiKey` query parameter for the temporary proxy
  shim, and warns once. See
  [Browser automation](docs/guides/browser-automation.md).

- **Pull-request CI runs the unit suite on Linux Node 24, and `CI / required` is the aggregate check.**
  Docs and plan markdown skip the code jobs. `engine.test.ts` is split by
  test name. `permission.test.ts`, `runtime.test.ts`, and
  `package-install.test.ts` run one file at a time, and every other unit file
  runs in two light shards. Pushes to `main`
  still run `validate:pr` on Linux and Windows for Node 22.19.0 and Node 24.
  A pull request that touches path, process, shell, spawn, package, lockfile,
  or workflow files also runs the unit lanes on Windows. Playwright stays on
  Obscura. See [CI and release](docs/contributing/ci-and-release.md).

- **Docs match the 2026-09-27 Steel and machine-account infrastructure.**
  Steel (`steel.kontextmind.com`, alias `steel.theneuro.me`) is reached only
  through Caddy on `kxmd-proxy` (VM 230) and Authentik forward auth. Direct
  LAN, tailnet, and host-forward access is blocked. Sessions return
  `websocketUrl` `wss://steel.kontextmind.com/` (previously
  `ws://steel-browser/`). The CDP path is `/v1/devtools` with an
  `Authorization` header. Allowed groups are `steel-users`, `kxmd-users`,
  `kxmd-admins`, and `kxmd-owners`. `STEEL_API_URL` defaults to
  `https://steel.kontextmind.com`. `STEEL_API_KEY` is deprecated and is not
  enforced by Steel or Caddy. Migrate to `STEEL_AUTH_HEADER`, then
  `STEEL_AUTH_BASIC`, then `STEEL_AUTH_USER` and `STEEL_AUTH_TOKEN`; those
  override the key. The `svc-steel` credential is 1Password vault
  `kontextmind`, item `Steel (svc-steel)`, field `basic_auth`, read with
  `op read` and never written to disk. Steel requires `kxmd` 0.7.135 or
  newer. Playwright stays on Obscura ([ADR-0005](docs/adr/ADR-0005-obscura-default-playwright.md)).
  The Proxmox boot order and VM names are in
  [Deploy KXMD](docs/operations/deploy.md#boot-the-kxmd-proxmox-host).
  Machine accounts follow
  [ADR-0006](docs/adr/ADR-0006-machine-account-names.md). The DOKS deployment
  record is superseded by
  [ADR-0007](docs/adr/ADR-0007-steel-caddy-authentik.md).

- **Steel clients authenticate to Authentik with `Authorization: Basic`.**
  `STEEL_AUTH_BASIC`, or `STEEL_AUTH_USER` and `STEEL_AUTH_TOKEN`, set that
  header on Steel HTTP requests and on the CDP options from `formatCDPConnect()`.
  `KXMD_BROWSER=steel` passes those headers through `connectBrowserOverCdp()`
  into `chromium.connectOverCDP`. Obscura stays the default and sends no Steel
  headers. `STEEL_AUTH_HEADER` overrides the value. The CDP URL omits the credential when
  those variables are set. A 302 to the identity provider fails closed and does
  not follow the login redirect. `STEEL_API_KEY` is deprecated. Steel and
  Caddy do not enforce it. `STEEL_AUTH_HEADER`, then `STEEL_AUTH_BASIC`, then
  `STEEL_AUTH_USER` and `STEEL_AUTH_TOKEN` override it. A client that still
  has only the legacy key warns once and is not authenticated. See
  [Browser automation](docs/guides/browser-automation.md).

### Removed

- **The developer roster file and the transport just recipes.**
  The single roster document and the `impl`, `plan`, `review-arch`,
  `review-cli`, `impl-bg`, and `dispatch` recipes are gone. One-step
  workflows are the transport: `kxmd lane run <unit> --brief <file> --workflow implement-only`,
  and the same command with `review-arch-only` or `review-cli-only`.
  Transfer policy from `.kxmd/roster.yaml` to the role and model files and
  delete the retired roster before running KXMD. KXMD refuses a leftover
  `.kxmd/roster.yaml`.

- **`.kxmd/template-provenance.yaml` was removed from this project, a repository
  change rather than a product change,** because the installed kxmd no longer
  recognizes its recorded revision and a project without the file validates as
  ready.

### Fixed

- **The bundled MCP server no longer prints Node 22's SQLite ExperimentalWarning on stderr.**
  After the V2 state cutover, `dist/mcp-server.js` loads `node:sqlite` at startup.
  Node 22 still marks that module experimental, and MCP clients spawn the bundle
  with plain `node`, so the warning broke the empty-stderr contract on the
  Release Node 22.19.0 gate. `sqlite.ts` now drops only that warning. Node 24
  never emitted it, which is why pull-request CI stayed green.

- **Wave 12 CLI and browser-bridge tests now pass on Windows, and `kxmd browser` / `kxmd state` have skill owners.**
  Native Messaging manifest paths for Linux and macOS use POSIX separators even when resolved on Windows.
  Windows installs write the host manifest under `~/.kxmd/run/native-messaging/`, register HKCU NativeMessagingHosts keys, and launch a `.cmd` shim.
  The local bridge listen path is a named pipe on Windows instead of a Unix socket file.
  `kxmd-browser-bridge` owns `browser`; `kxmd-hub-ops` owns `state`.

- **History plan task links resolve again, and leftover Pi fixtures use OpenCode.**
  The nine previously tracked `.kxmd/tasks/*.yaml` records are restored with
  `kxmd.task.v1` schemas so the history plan links resolve. Dry-run,
  route-canary, and vision-gate tests now use the OpenCode catalog.

- **A rate-limit response that mentions abort can still fall back.**
  `classifyRouteFailure` treated any text containing `abort` as cancellation
  before it read HTTP 429, so an opted-in role did not walk. Status 429, 408,
  413, 500, 502, 503, and 504 are classified first. `AbortError`,
  `process_aborted`, and an explicit cancellation stay cancelled.
  `tool_policy` is its own class instead of `policy_refusal`. Neither class
  walks.

- **`kxmd suggest` matches workflow keywords as whole words.**
  A substring match sent "guide" and "build" to the feature workflow because
  they contain `ui`, "author" to vulnerability remediation because it contains
  `auth`, and "change" to bug-fix because it contains `hang`. Hyphenated
  keywords such as `circuit-breaker` still match as one token.
- **A first run says what to do next when Git or the hub is missing.**
  `kxmd init` outside a Git worktree still exits 1 with `git_root_required` and
  now says to run `git init`, then `kxmd init` again. `kxmd hub view` adds
  `hint` when both probes are unreachable or time out: on loopback, start a
  hub with `kxmd hub start`; on a remote URL, check the address and
  `kxmd hub bind`.
- **`kxmd vision assert --route` selects the Pi model, and an unadmitted route names the fix.**
  The flag used to change only the admission check. Pi still ran
  `zai-coding-cn/glm-5.3-flash`. Another admitted id is now `pi --model <id>`
  after the native-vendor brake. The verified default invocation is unchanged.
  `route_not_admitted` includes the route id and `kxmd routes admit --model`.
  This checkout does not admit the default; pass
  `--route openrouter/z-ai/glm-5.3-flash`.
- **The weekly model refresh opens its pull request with a GitHub App.**
  `.github/workflows/refresh-models.yml` uses `actions/create-github-app-token`
  with repository secrets `KXMD_REFRESH_APP_ID` and
  `KXMD_REFRESH_APP_PRIVATE_KEY`. The App is installed on `kontextmind/kxmd`
  only, with Contents read and write and Pull requests read and write. A
  missing secret fails the job and names both. `GITHUB_TOKEN` is not used to
  create the pull request. Setup is in
  [Refresh model prices and inventory](docs/contributing/development.md#refresh-model-prices-and-inventory).
- **GLM 5.3 prices no longer share one YAML anchor.**
  `openrouter/z-ai/glm-5.3-flash` tracks the OpenRouter models API on
  2026-10-20: $0.047076 input, $0.12 output, and $0.006 cache read per 1M
  tokens. `zai-coding-cn/glm-5.3-flash` keeps the coding-plan rate of $0.15 /
  $0.50 (cache read $0.03). `zai-coding-cn/glm-5.3` output is $1.40, matching
  OpenRouter `z-ai/glm-5.3` (input $0.079 and cache read $0.078 were already
  the same). The refresh does not rewrite a shared anchor that a
  non-OpenRouter row depends on. `.kxmd/prices.yaml` is dated 2026-10-20.
  The OpenRouter `standard` rates for those two inventory rows match.
- **`kxmd improve report` and `kxmd routing report` include attempts settled in a registered lane.**
  Inside a KXMD project, a present user-state `registry.db` is opened read-only at schema version 2. One query loads the home row and every lane row for that project id. Event-store paths come from the stored project keys, so a stale checkout path cannot hide a lane. A missing store stays a zero-record source. An absent registry, or a checkout that is not registered, still reads only that checkout's own store. `--file` still reads only the named file. See
  [kxmd improve report](docs/reference/cli-reference.md#kxmd-improve-report).

- **Browser integration tests isolate the Steel credential environment.**
  Each test restores the operator's variables afterward, so ambient Authentik
  credentials cannot override a case that deliberately exercises the legacy
  API-key path.

- **`kxmd supervise` keeps supervisor state across a restart.**
  `status`, `record`, and `tick` store in-flight lanes, the last-seen pull
  request and CI state, and backoff timers in `.kxmd/state/supervisor.json`.
  A later process reads that file. `tick` clears a backoff whose deadline
  has passed and appends `.kxmd/logs/supervisor.log`. An unknown schema is
  refused and left unchanged. See the
  [CLI reference](docs/reference/cli-reference.md#kxmd-supervise).

- **`kxmd land` names a verify failure and refuses an UNKNOWN merge state.**
  A failed `verify` records the exit code, the failing step, and a short
  excerpt on the stage line and in `.kxmd/logs/land-verify-<tree>.json`, and
  writes the full output to `.kxmd/logs/land-verify-<tree>.log`. The rebase
  and merge stages poll `mergeStateStatus` while it is `UNKNOWN` and refuse
  `land_merge_state_unknown` if it does not resolve. `CLEAN` and `HAS_HOOKS`
  proceed; `BEHIND` and `DIRTY` still rebase; any other known state refuses
  `land_merge_not_ready`. See the
  [CLI reference](docs/reference/cli-reference.md#kxmd-land).

- **`kxmd hub view` and `kxmd hub bind` require a kxmd hub body.** HTTP 200 HTML
  (an Authentik login page) and 30x redirects are not healthy. The JSON
  `health` field is `{ "error": "auth_proxy" }`, not the page. Bind refuses
  with `hub_not_kxmd` unless `--force` is set. A timeout or a dead host still
  binds. `kxmd hub view` names the key source that would supply the token
  (`env:<NAME>` only when that variable is set, `op:<ref>`, `token-command`,
  `hub-env`, or `missing`).
- **A cloud bind no longer breaks a 0.7.159 Runtime supervisor.** Cloud fields
  live in `hub-binding.cloud.json`. `hub-binding.json` stays a three-key local
  record or is omitted, so the old reader falls back to the local hub instead
  of throwing `malformed hub binding` and stopping sync. A newer schema is a
  warning and `no_hub`, not a stalled tick. Restart the supervisor, hub, and
  workers after upgrading and before `kxmd hub bind --cloud`.
- **`kxmd update --kxmd` downloads with curl when `gh` is missing**, and still
  verifies the release sha256.
- **The npm publish job waits until `npm view` shows the version** (bounded)
  before it reports success. GitHub release log lines no longer say "published"
  in a way that means the package is on npm.
- **A one-shot outcome is the last top-level JSON object that ends the reply.** It is accepted only when the prefix before it leaves every string, object, and array closed (a naive state machine plus a container lexer over the last container openers). Anything ambiguous, truncated, or followed by prose fails closed. The authoring witness counts `HEAD`, so a writer that commits is credited.

- **The test suite no longer passes `--test-timeout`.** Under `node --test` that flag bounds each file, so coverage on CI timed out `test/core/engine.test.ts` at three minutes. The wall clock in `scripts/run-bounded.mjs` still bounds each script.

- **A git worktree lane registers under its project.** The Runtime registry
  keeps the home row and adds the lane as its own control root and event
  store, with the same project id and home runtime (`lane_of` on the lane
  row). A foreign clone with that id is still `project_home_conflict`. A
  registered root whose directory is gone is replaced, and that replacement
  logs one `project_registration_replaced` event. `kxmd lane drop` unregisters
  the lane root when the Runtime is running, and still drops the worktree
  when the Runtime is stopped. `kxmd runs status` and `kxmd lane status` print
  the root they read. On the first read-write open, the registry table is
  rebuilt and the registry advances from schema 1 to 2, copying every row
  forward with `lane_of` empty. `kxmd lane drop` refuses `lane_run_open` and names every
  unsettled run in that lane's event store unless `--force` is set. Unregister
  answers 409 `runtime_project_busy` or `runtime_project_has_lanes` unless the
  body sets `force`.

- **`npm test` exits when the suite finishes.** The script passes
  `--test-force-exit`, so a green run does not sit in the event loop and a
  red run still prints its failures. Two full runs of the suite without the
  flag also exited once the files finished; the handle that kept an earlier
  run alive was not reproduced in this tree.

- **`kxmd land` names the pull request from the first commit subject and matches the Release run by time.**
  `--title` sets the title; otherwise the subject of the first commit on the
  branch is used, and a missing subject refuses `land_pr_title_missing`. The
  title is never the branch name. The squash commit title stays `<title> (#n)`.
  After Auto-Release succeeds, the Release run is the first `release.yml` run
  created after that Auto-Release run, with no title filter. Both run ids are
  recorded and printed, and each wait logs one JSON line every two minutes.

- **A local `kxmd workflow add` writes only what the project loader accepts, where it reads
  it.** Local scope needs a KXMD project (`project_not_found` outside one, creating nothing)
  and writes to the project root's `.kxmd/workflows/` from any subdirectory. Before writing,
  also under `--dry-run`, the project loader checks the project with the new document; if
  it would not load, the command exits 2 with `workflow_invalid`, lists the issues and
  writes nothing. A `--file` in the shape written through 0.7.92 is refused, and
  `--overwrite` repairs a file left in that shape. See
  `docs/reference/cli-reference.md#kxmd-workflow-add`.

- **`kxmd workflow add --pick <global-id>` copies the global definition.** In local scope,
  picking a global definition wrote the one-step scaffold under its id and reported
  success. It now writes the global definition's content, with `--description` replacing
  its description, and the loader check refuses one the project cannot load.

- **`kxmd role add --pick <global-id>` copies the global role.** In local scope, picking a
  global role wrote an empty `Role <id>` with no skills or roster under its ID. It now
  writes the global role's content, with `--description`, `--skills` and `--model`
  replacing those fields the way they do for a built-in template.

- **`kxmd role add` no longer leaves a project that refuses to load.** A local add now needs
  a KXMD project (`project_not_found` otherwise, and no stray `.kxmd/` that would make
  `kxmd init` refuse), writes under the project root from any subdirectory, and is checked
  by the project loader first with the new role in place of any file of that ID. A
  `writer` role whose roster leaves out the `implementer` agent's model, including the
  built-in `writer` template for such a project, is refused with `role_invalid`, exit 2,
  and nothing is written, also under `--dry-run`.

- **Live `kxmd runs drive` can author on an audited writer profile.** A write-repository
  step on pi (`-a`, with extensions, skills, and the session off) or grok
  (`--always-approve`, with subagents and web search off) runs against the checkout.
  A live write that leaves the tree unchanged settles `failed` with `authored: false`.
  A read-only step that changes the tree cannot settle `passed`. Harnesses without a
  writer profile still hand off. Simulated drive does not require a diff. The witness
  fingerprints the one checkout, so a live write step must be a single assignment
  (`assignments.maximum: 1`) in a project whose `limits.maxConcurrentRuns` is 1; a
  panel of writers or a project that admits concurrent runs hands off with
  `step_unsupported` instead of crediting one writer's change to another.

- **Fresh `kxmd init` can be driven.** The current template drops `limits.maxAgentTimeMs`,
  names coordinator `claude` / `anthropic/fable` and implementer `grok` / `xai/grok-4.6`,
  and admits those two routes. One-shot production no longer falls through to an
  unadmitted `claude-3-7-sonnet`.

- **`kxmd backup` includes this project's Runtime event store, and never another
  project's unless asked.** Discovery copies the checkout's own
  `$S/runtime/projects/<projectKey>/run-events.db`, with the key derived from the
  canonical checkout path as the Runtime derives it, plus its
  `run-events.db.run-prompts.json` sidecar. `kxmd backup` and `kxmd restore` act for the
  checkout the Runtime would use (the Git root holding `.kxmd/project.yaml`), so running
  them from a subdirectory finds the same stores. The shared `$S/runtime/registry.db` and
  every other project's event store are copied only with `kxmd backup --all-projects`, and
  a restore of a backup that holds them is refused with `restore_requires_all_projects`
  unless `kxmd restore --all-projects` is given; a project restore therefore never rolls
  back another project's runs, receipts or sync outbox, or the registry. A project
  restore writes the event store where the Runtime looks for the checkout being
  restored, under the current `KXMD_STATE_HOME`; `--all-projects` rebases the shared
  stores onto the current user state root. The manifest records `scope`, `stateRoot`
  and `runtimeProjectKey`. A copy that misses a discovered store is `complete: false`:
  `kxmd backup` exits 1 with `ok: false`, and restore refuses that manifest.
  `kxmd backup --help` no longer says Runtime stores are left out.

- **`kxmd restore` refuses while the Runtime supervisor or a hub is running.** Before any
  write, and under `--dry-run` too, it fails with `restore_runtime_running` when the
  supervisor is live by the same test `kxmd runtime status` uses (running state, fresh
  heartbeat, live PID), read through a read-only open of the registry, and with
  `restore_hub_running` when a live `hub.pid` claim sits beside a hub store it would
  overwrite. A registry too broken to read fails closed with
  `restore_runtime_unverified`, which says to stop the Runtime and move the registry
  aside. Replacing a SQLite file under an open writer could lose commits or corrupt the
  store.

- **Signed webhooks cannot be replayed.** KXMD's own webhook senders now sign the
  timestamp, delivery ID, definition, run and signal key along with the body
  (`x-kxmd-signature`, `x-kxmd-timestamp`, `x-kxmd-delivery-id`; see
  `docs/guides/webhook-workflows.md#kxmd-sender-contract`), and the hub refuses a signature
  more than 300 seconds old. Every `generic` workflow start and every signal callback
  must use this contract; a body-only `X-Hub-Signature-256` there is refused. Jira and
  GitHub deliveries keep their provider signature, and a signed body starts at most one
  run (`webhook_payload_replayed`). A reused delivery ID with a different body is
  refused with 409 `webhook_delivery_conflict`, and a duplicate start returns only
  `duplicate`, `runId` and `status`. Update any custom sender to the new contract.

- **Agents never borrow the hub admin token.** With `KXMD_AUTH_TOKEN` unset, the Pi
  extension and the `kxmd peer` / `kxmd workflow` agent commands used the persisted admin
  token. They now use only this project's saved project token, as the Claude MCP server
  does, and otherwise stop with a message naming the fix (`project_token_missing`, exit 2,
  on the CLI).

- **The hop limit bounds agent forwarding chains.** `kxmd_send` and `kxmd_fanout` from Pi
  or the Claude MCP server send one hop past the inbound request being handled, so a
  chain of agents forwarding to each other stops at `hop_limit_reached`.

- **Workflow prompts no longer point agents at `.kxmd/config`**, a path KXMD refuses.

- **`kxmd gate signal`, `kxmd workflow wait` and `kxmd role resume` inside a KXMD project reach
  the hub for hub runs.** They go to the local Runtime only for a run its store holds, and
  the lookup leaves no files behind, so `--dry-run` changes nothing.

- **`kxmd peer inbox` lists the requests waiting for a named CLI agent.** It returned
  `{"messages":[]}` every time. The hub now serves `GET /v1/agents/:id/inbox`
  (agent-authenticated, project-scoped): the caller's queued and delivered requests,
  oldest first, acknowledging nothing. Run with a stable `KXMD_AGENT_NAME` (for example
  `codex`) to list requests peers queued for it while it was offline, then answer them
  with `kxmd peer reply`. The Pi extension's `kxmd_inbox` tool now refuses instead of
  returning an empty list, because Pi activates each inbound request as a turn itself.

- **A restarted Claude Code session keeps the requests it acknowledged but never answered.**
  The MCP server acknowledges a request on arrival, and the hub pushes only unacknowledged
  requests again on reconnect, so a session that restarted under the same agent name (the
  plugin's `agent_name`) resumed its agent id but lost those requests from `kxmd_inbox` and
  the channel until they expired. After it registers, the server now reads them back from
  the hub into `kxmd_inbox` and announces each once as a channel event; one cancelled or
  expired meanwhile is dropped, not announced. A tool call waits for that read, and a failed
  read fails the call instead of listing a partial inbox.

- **The Claude plugin's SessionStart hook is one bundled, read-only, project-scoped
  script.** The two shell hooks it replaces (`kxmd session brief --status` and
  `kxmd memory brief`) exited 127 without `kxmd` on `PATH`, ran whichever `kxmd` was on
  `PATH`, minted a 24-hour operator token and wrote `.kxmd/state/session-brief.json` at
  every session start, ignored the `server_url` option, and had no timeout. The new hook is
  `node ${CLAUDE_PLUGIN_ROOT}/dist/claude-hook.js session-start` with a 5-second timeout.
  It reads only the project Claude Code opened (no walk-up), prints nothing outside a KXMD
  project, writes no files, mints no token, spawns nothing and always exits 0. Its context
  is at most 1,500 characters of status (hub state probed at the plugin's `server_url`, up
  to three of this project's active runs, the count of open requests for this agent, and
  user-directed fixes) followed by the unchanged memory brief. The plugin version stays
  0.7.1, so an existing install gets the hook only after the reinstall described in the
  plugin README.

- **The Claude plugin's MCP server never authenticates with the hub admin token.** With a
  blank `auth_token` it fell back to the admin token saved in `hub-env.json` and registered
  the agent in a project nobody had issued it a token for. It now uses `KXMD_AUTH_TOKEN` or
  this project's saved project token, and with neither it refuses before contacting the
  hub. The operator CLI and the Runtime supervisor resolve credentials as before.

- **`kxmd workflow add` writes workflows that load.** The one-step scaffold and the three
  built-in templates used `role:` where an agent step needs `agent:`, the scaffold added a
  top-level `id`, and the templates' gate steps named a `verify-gate` no project defines
  and routed failures on `failed`. One such file in `.kxmd/workflows/` made `kxmd run` fail
  with `run_failed` for every workflow in the project. The scaffold is now one
  `implementer` step, and the templates are the ones described under Added.

- **`kxmd improve` sees the Runtime's settled attempts and flags only same-ask repeats
  across runs.** It read only `.kxmd/logs/telemetry.jsonl`, which no Runtime step writes, so
  it never saw an agent step; and on engine records it grouped per run and scored every pass
  rate 0. It now reads the current checkout's Runtime event store read-only (one query over
  the events table; it never creates, writes or migrates a store) plus telemetry, dropping
  a telemetry copy of an attempt the store already supplied; `--file` still reads only the
  named file. Each attempt's outcome is resolved from the event log: `accepted` when the run
  completed and the step was not re-entered, `reworked` when the step was entered again,
  `failed` when the run failed, and undecided otherwise. Simulated attempts are excluded
  and counted. Groups key on workflow, step, agent role and ask; a coded-repeat candidate
  needs the same ask decided in at least 2 runs, an accepted share of at least 0.75, and a
  step that writes no repository, and a passing group that misses says why
  (`writes-repository` or `ask-not-repeated`). The output names every source it read, with
  counts; an unreadable store exits 1 with `improve_source_unreadable` and its path.
  Workflow-step candidates now propose a `kind: gate` step and a `gates.yaml` entry with a
  placeholder command, and skill candidates are labelled consolidation. Candidates remain
  proposals; nothing is applied.

- **Runtime-dispatched agents receive committed, pinned project memory and hash-verified
  promoted skills.** The engine built each agent's context packet with no project items, so
  `.kxmd/memory` and promoted skills never reached a `kxmd run` agent. Now, when either
  exists, the Runtime delivers active memory in project or operator scope and promoted
  skills whose hash verifies, selected for the agent's role and step within 4,000 tokens,
  and only when those files are tracked and clean at HEAD and still match the run's pinned
  memory revision. Otherwise the context is withheld with a `dispatch_context_*` gap in the
  packet (never in the prompt) and the step still runs. Promoted skills render under a new
  `### Active Skills` heading. No hub call is made at dispatch.

- **Journal entries accept all ten categories and stage provenance.** The shared
  `kxmd_workflow_record` tool (MCP, Pi and `kxmd workflow record`) offered 5 of the 10
  categories, required an area and dropped `stageId`. It now takes every category and an
  optional `stageId`; area defaults to the stage's declared area; and the hub, not the
  caller, derives the attempt: the current attempt for an active or waiting stage, the last
  one consumed for a finished stage (previously always one past it). Entries the hub writes
  itself (checkpoint results, signal results, wait timeout, prompt expiry, degraded-quorum
  approval and premature settlement) carry the stage and attempt; the checkpoint and
  premature-settlement cases are the ones under test. `kxmd workflow record` gained
  `--stage-id` and accepts `record <runId> <category> <summary>` when area is omitted.

- **Late journal entries and promotions refresh the exported retrospective.** A terminal
  run's retrospective is re-exported when an entry is recorded or a promotion decided
  afterwards. Retrospectives also count only error entries as recurring error classes and
  propose up to 12 ranked error and lesson signals. A promotion now publishes its update to
  the run's project rather than to the run id.

- **Context packets deliver the evidence they select.** Evidence items could be selected
  and budgeted but no packet section carried them; packets now have an `evidence` section,
  and the repro and implementer roles receive evidence, so the error, observation and
  state-change entries they recall reach them.

- **`kxmd memory sync` no longer writes this repository's agent policy into other
  projects.** A missing `CLAUDE.md` or `GEMINI.md` used to be created from a header
  copied from KXMD's own instruction files — the planner/architecture-critic role, the
  Grok writer rotation, and Tracking admission rules — so every project that ran sync
  inherited another project's development policy. Sync now touches only the
  `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` a project already has, replaces or appends
  just the `<!-- kxmd:memory:start -->`…`<!-- kxmd:memory:end -->` block, reports
  `updated`, `unchanged` and `missing` files, and exits non-zero without writing when
  none exist. The block is placed at the end of a file that has no markers yet, rather
  than before a `## Do not` heading that only this repository uses.

- **`kxmd memory sync` refuses malformed memory markers instead of eating text.** Sync
  used to replace from the first `<!-- kxmd:memory:start -->` to the first
  `<!-- kxmd:memory:end -->` wherever they appeared, so an orphan start marker got a new
  block appended and the following sync deleted everything between the orphan and that
  block; an end before its start duplicated text; a second block went stale. A file
  must now hold exactly one start marker followed by one end marker, or neither.
  Otherwise sync exits non-zero naming the file and the problem, and writes no file.

- **Release version surfaces cover workspace packages:** a merged PR no longer
  breaks the release pipeline. `scripts/kxmd-bump-version.mjs` now writes the
  version into every package manifest under `packages/`, using the same package
  scan that `scripts/check-versions.mjs` enforces (both import
  `scripts/package-surfaces.mjs`), and patches `package-lock.json` by key rather
  than by searching for the old version string — a third-party dependency that
  happens to share the product's version is left alone, and a workspace package
  with no lock entry fails loudly instead of releasing half-bumped.

- **`kxmd hub start` no longer generates and persists an admin token when it is
  about to refuse** because another hub already owns the claim. A refused start
  used to leave behind credentials the running hub never issued.

- **Runtime intake contract fixes (released in 0.7.46, found in review):**
  a lost intake insert race accepted different content under an already-used
  idempotency key; resume drained only one page, so held intent beyond 500
  messages was stranded; pause, ingress and admission were not atomic, which could
  strand a message as `held_paused` in an unpaused project; a coordinator rebind
  could widen a tool ceiling by lifting a denial, changing the preset, or dropping
  the tool policy; relabelling a stored message's classification on a duplicate is
  now refused; coordinators now record the real loaded configuration revision
  instead of a hash of project path and runtime id; dispatch order is Runtime
  arrival order, so a backdated timestamp cannot jump the queue; persisted records
  are cross-checked against every duplicated column on read; and the intake schema
  no longer admits contradictory states.

- **A coordinator rebind could widen a tool ceiling by clearing its allow list.**
  An absent or empty allow list imposes no restriction, so dropping a populated one
  is now refused (`coordinator_rebind_clears_allowlist`). Resume drains held intent
  to exhaustion instead of stopping at a page cap, and fails loudly rather than
  half-resuming. Coordinator fingerprints are computed over the normalised
  authority, so identities bound by 0.7.46 with unordered effect lists no longer
  require a policy rebind after upgrade — and the equivalence test is shared, so a
  row written by 0.7.46 is not a `coordinator_write_lost` conflict just because it
  was found by losing an insert race instead of reading the slot.

- **A failed `BEGIN` poisoned the database connection.** The transaction marker was
  claimed before `BEGIN` and the statement sat outside the `try/finally`, so a
  `BEGIN` that gave up on a busy writer left every later transaction failing with a
  misleading "nested transactions are not allowed". The marker is now claimed only
  after a successful `BEGIN`, genuine lock contention surfaces as
  `runtime_transaction_busy` — decided by SQLite's **result code**, on both runtimes
  this ships on: Node's `errcode` and `bun:sqlite`'s `errno` (extended codes land on
  their primaries, so `SQLITE_BUSY_RECOVERY`, `SQLITE_BUSY_SNAPSHOT` and
  `SQLITE_LOCKED_SHAREDCACHE` all count), then a symbolic `SQLITE_BUSY*` /
  `SQLITE_LOCKED*` / `SQLITE_PROTOCOL*` name, with anchored message text used only
  when an error carries neither. A code **or** a SQLite result name wins over the text
  in both directions, so a permanent error — `SQLITE_FULL`, `SQLITE_CANTOPEN` — quoting
  "database is locked" is not mistaken for contention, and `bun:sqlite`'s symbolic
  `code` is read as the result name it is while Node's own `ERR_SQLITE_ERROR` is not.
  Any other `BEGIN` failure keeps its own error instead of looking retryable. A contended connection then refuses further write-mode `BEGIN`s for one
  second (`TRANSACTION_BUSY_BACKOFF_MS`), so retries **inside that window** fail fast
  rather than paying the 5-second busy timeout once per attempt; a retry after the
  window can pay it again. The window is measured with `process.hrtime` and belongs to
  the clock that armed it, so neither a system clock change nor an injected test clock
  can extend, shorten or clear another caller's throttle, and a clock that returns a
  non-finite number is refused rather than trusted (`runtime_transaction_clock_invalid`)
  wherever a reading is taken — checking a pending deadline, and arming a fresh one. The
  clock is read at two call sites, not on every `BEGIN`. Zero reads are limited to
  successful write-mode transactions with no pending deadline, successful `DEFERRED`
  transactions with or without one, permanent `BEGIN` failures with no pending deadline, and
  a nested-transaction rejection; a `DEFERRED` transaction skips the deadline check, but a
  contended `BEGIN DEFERRED` failure still reads the clock and arms a deadline. Two further
  cases are measured rather than asserted by the committed suite — a clean success, and a
  permanent failure, each following an expired deadline, read it once. So this guards the
  seam rather than every transaction, and the counts we assert are named separately from the
  counts we observed. The throttle is per connection
  object in this process — it is not cross-process, and it does not leak to another
  connection to the same database.

- **`kxmd vision` is owned by the browser-verify skill.** `plugins/kxmd/skill-suite.json` lists `vision` on `kxmd-browser-verify`, the skill that already teaches `kxmd vision assert`.

- **Dry-run ship status no longer rewrites `.git/index`.** `git status` refreshes the index under an optional lock. The ship-status read passes `--no-optional-locks`, so a dry run leaves the checkout untouched.

## 0.7.0 - 2026-09-11

### Added

- **KXMD Architecture Engine and Multi-Phase Isolation (Phases 0–4):**
  - **Dead Route Brake (Phase 0):** Fails closed and asserts 404 on obsolete `/dispatch`
    endpoint in supervisor API to eliminate legacy unmonitored dispatch routes.
  - **Objective Propagation (Phase 1):** Propagates accepted run objectives into the producer
    context packet with cryptographic SHA-256 hash validation against execution drift.
  - **Dynamic Permission Ceilings (Phase 2):** Dynamically derives sandbox permissions from step
    repository access declarations (`birthMember`), failing closed immediately on unauthorized
    live write access outside declared repository scopes.
  - **Pinned Route Admission & Roster Verification (Phase 3):** Strictly validates producer model
    resolution (`step.model -> agent.model -> refuse`), enforcing model admission policies and role
    roster alignment before birth.
  - **Asynchronous Scheduler & Graceful Lifecycle (Phase 4):** Asynchronous `/drive` execution via
    `KxmdRunScheduler` returning `202 Accepted` with `/v1/runs/:id` poll endpoints, duplicate run
    rejection (`409 Conflict`), and supervisor graceful shutdown that awaits active drives.
- **Oneshot Harness Isolation, Pricing Safety & Async Probes:**
  - Standardized one-shot harness execution across Anthropic Claude, OpenAI Codex, Kimi, and Google AGY
    with unmetered subscription vs metered cost separation, process stdin piping, and timeout protection.
- **Universal KontextMind Knowledge-Plane Skill Suite:**
  - Portable, harness-agnostic skill suite under `.agents/skills/` including repository delivery skills,
    context memory recall, and lifecycle governance.
- **Pi Workflow Progress TUI & Studio Dashboard:**
  - Interactive Pi extension workflow progress terminal user interface with live status bars and web studio layout.
- **Public npm Release Automation Unlatched (E7):**
  - Unlatched `publish-npm` job in `.github/workflows/release.yml` with `environment: npm-publish`.
  - Added `scripts/kxmd-publish-npm.mjs` verifying published GitHub release assets, digests, and
    publishing to npm registry.

## 0.6.0 - 2026-09-08

### Added

- **Improvement report and candidates (E8, issue #97):** Replaced gate-count
  bucketing in `improve.ts` with routing record grouping by
  `(workflowHash, step, agentRole, promptHash)`. Rows compute recurrence, mean cost,
  mean latency, verify-pass rate, and rework; high recurrence with high pass rate
  emits coded-repeat candidates. Single candidate format `kxmd.candidate.v1` in
  tracked `.kxmd/candidates/` with kind (`gate`, `skill`, `workflow-step`), evidence refs,
  baseline metrics, declared outcome, measure, and proposed diff patch. Skills carry
  standard YAML frontmatter (`name`, `description`). `skills promote` emits a unified diff
  patch (`.patch`) instead of moving a directory. Added `improve.yaml` workflow in
  `examples/project/.kxmd/workflows/` completing on the driver. Un-gitignored retrospective exports.
- **Database backup, restore, and migrations (E6, issue #102):** Unified SQLite
  lifecycle via `openDatabase` with fail-closed schema checks, WAL journal mode with
  retry loop, busy timeout, and transaction helper with a nesting guard. Stepwise
  legacy migrations for `MeshStore` (v1 -> v2, v2 -> v3) replace unconditional version
  stamping. Added `kxmd backup [--out <dir>]` and `kxmd restore <manifest>` utilizing
  SQLite's backup API (`VACUUM INTO`), WAL checkpoint, PRAGMA integrity checks, and
  hashed manifest generation (`kxmd.backup-manifest.v1`).
- **Harness-agnostic Git memory (E5b, issue #101):** Project memory authored in
  `.kxmd/memory/` using schema `kxmd.memory.v1` with YAML frontmatter. Memory notes
  recorded to `.kxmd/memory/candidates/` with evidence authority, promoted exclusively
  via PR/commit. Projections regenerated across `AGENTS.md`, `CLAUDE.md`, and
  `GEMINI.md` via `kxmd memory sync` with drift checks enforced in CI. Unified memory
  brief available via `kxmd memory brief [--json]`, Claude Code `SessionStart` hook,
  and Pi `/kxmd memory` slash command.
- **E5 memory floor and test tiering (issue #100):** Enforced memory security rules
  (Rule 1 admin-authenticated state promotion without loopback bypass; Rule 2
  exclusion of proposed candidates from currentState and content-hashed promoted
  skill verification; Rule 3 control-plane field rejection, secret redaction, and
  `scope` validation). Pins canonical `memoryRevision` (`ctxrev_<sha256>`) at run
  creation. Reorganized tests into `test/core/` (PR gate) and `test/simulations/`
  (heavy simulations) with parallel `--test-concurrency=4` and scheduled nightly
  coverage.
- Agent-only KXMD run loop (`engine.ts`): pins a D1 compiled plan in an
  immutable hashed envelope, folds schema-valid `kxmd.run-event.v1` events with
  a run_state projection, and drives a model-free simulated producer under
  transition/step budgets. Public drive, step, and scheduler share one
  admission bound. Sync and async producer failures settle as
  `producer_rejected` without leaking the attempt capability. A process
  restart of an executing attempt is unreconciled; operator cancel before pin
  still rebuilds. Duration/cost limits and the default/fix driver gate stay
  fail-closed for later slices. Event store is schema v3 with immutable gate
  rows; version-1 and version-2 files and `kxmd.run-plan.v1` envelopes are
  refused (E6). Gate dispatch stays S3/S4. Evaluated gate settlement applies
  transition-budget failure, and complete/no-start observation facts are
  closed on both insert and replay.
- Pure KXMD workflow compile (`engine-compile.ts`) turns a validated
  `kxmd.workflow.v1` into a frozen JSON plan. Compile is not execution; D3/D4
  remain open.
- Routing contract doc (`docs/contracts/routing.md`) and synchronization status
  (schema-tested; Phase 8 implementation).
- Tag-triggered `release.yml` packs `kxmd-<v>.tgz`, creates or reuses only a
  **draft** GitHub release, and fails unless the REST asset digest equals the
  local sha256. A published release for the tag is never modified; reruns skip
  upload only when the existing digest matches. npm publish stays `if: false`
  until a later published-release + `npm-publish` environment gate.
- Hosted `Plugin validation` CI job runs native `claude plugin validate` with
  `@anthropic-ai/claude-code@2.1.261` (no model calls). After
  `--ignore-scripts` install, the job runs that package's `install.cjs` so
  the native binary is present.
- Session brief `AGENTS.md` / `CLAUDE.md` and Tracking in
  `docs/contracts/implementation-plan.md` (roles, provider-native harness routing,
  cost/insights, plan hygiene).
- Hub-local session chrome: `kxmd session brief [--status]`, Pi TUI picker and
  status line on new/fork sessions, `/kxmd` (`status`/`hub`/`help`), skill
  `kxmd-session`. `kxmd hub bind <url>` / `kxmd hub unbind` persist a host-level
  hub URL; `kxmd init` is project-only.
  Pi widget `ship` line shows git dirty/ahead vs verify/CI (does not run tests).
- `kxmd hub bind <url>` writes `kxmd.hub-binding.v1` and probes `/health` in
  300 ms (`on` / `off` / `unknown`). Hub listening line reports `auth=token`
  or `auth=none`.
- `kxmd update --check` / `--kxmd` notices and applies operator package updates.
  GitHub releases are the current install path; npm is for after the public
  package. Git `.kxmd/update.yaml` `auto` applies on `kxmd update`.
- Opt-in Nous Pi providers `nous/*` (direct API, `NOUS_API_KEY` only) and
  `nous-proxy/*` (local Hermes subscription proxy). Unset `KXMD_NOUS_PROVIDERS`
  leaves startup offline: no fetch and no `registerProvider`. Bounded live
  `/v1/models` catalog discovery (or a matching dated pin) fail-closes on
  unknown tokens, non-loopback proxy URLs, and incomplete or malformed rates
  rather than guessing zero. Context-tier estimates are labeled upper bounds
  in both direct and proxy display names (proxy keeps
  `subscription proxy, market ref`) and are not registered as a Pi
  `cost.tiers` schedule. Mac/Linux setup order is in `docs/configuration.md`.
  On 2026-09-07, tests verified one streamed tool call plus usage on
  `qwen/qwen3-coder-plus` for the direct API and an OAuth-backed Hermes
  proxy. Other models and automatic auth refresh remain unverified.
  Official Nous native Messages is for `anthropic/*`; Qwen uses
  chat/completions, so direct Claude→Nous→Qwen is unsupported by that
  documented route.

### Fixed

- **Windows Claude Code / npm shim detection (issue #168):** `kxmd harness list`
  treated Claude Code as `not_detected` when the CLI was only an npm
  `claude.cmd` shim (no `claude.exe` on `PATH`). The probe now tries `.exe`,
  then the allowlisted inner package `claude.exe` next to `claude.cmd`, then
  `.cmd` on win32. Allowlisted `name.cmd` probes still use `shell: true` and
  record `windows_shim` when that is what answered. Auth still requires
  parseable `claude auth status`. Headless assignment (`just assign` /
  `harness-run`) scans every PATH directory for `name.exe` before any `.cmd`
  (so a user-bin `codex.cmd` cannot hide `codex.exe`), then unwraps the inner
  npm `claude.exe` and Pi's `node.exe` plus `cli.js`, without running
  unverified `.cmd` launchers through a shell.
- Concurrent Runtime registry and event-store initialization now checks and
  creates the schema under one write transaction, preventing duplicate-table
  failures when a supervisor and status reader first open the same database.
- Historical (before the 2026-09-05 platform pause): PR CI no longer skipped
  Validate or Plugin validation for docs-only diffs, so the then-required
  contexts (four expanded Validate names plus Plugin validation) still ran.
- Draft GitHub release lookup lists releases (including drafts, every page)
  after a by-tag 404 so a retry reuses one draft instead of creating another.
  Duplicate drafts, a published match, and list/pagination failures fail
  closed with no mutation.
- Headless helper reads `prompt_file` and `output_schema` against the
  invocation cwd before any auth or assignment spawn. Missing or unreadable
  inputs fail closed with zero spawn and no child left waiting on stdin.
  File-consuming argv tokens are absolute so the assignment can run in
  `request.cwd`.
- Headless helper preflight requires `harness`, `role`, `model`, `permission`,
  and `prompt_file` as nonempty strings, so omitted permission no longer
  launches Pi with `-a` and omitted model no longer falls through to a CLI
  default. Pi planner and reviewer roles cannot `edit`; only `experiment` may.
  `max_cost_usd` and `timeout_ms` reject non-numbers, non-finite values, and
  zero instead of dropping the flag. `just` recipes pass user paths as quoted
  positional arguments and `JSON.stringify` them; `just runs` prints
  `billed` / `list` / `unmetered` / `unknown` instead of `$0.0000` for absent
  cost.
- Pi git installs no longer fail to load the extension when production
  `node_modules` omits `yaml`. Update-config YAML parsing stays on the bundled
  CLI path.
- Explicit `kxmd update --kxmd` refuses non-global installs (`install_kind_*`)
  even when already current or the release check is unavailable. Auto-apply
  still hints only when an update is available.

### Changed

- CI, release, and smoke workflows select the ARC scale set
  `kontextmind-doks` (scalar `runs-on`, not a label tuple). Plugin
  validation moved off GitHub-hosted runners. Manual smoke is
  equality-gated on `KXMD_SMOKE_RUNNER` and stays disabled until Pi
  credentials exist in ephemeral pods. Release/npm `if: false` and the
  Windows pause are unchanged.
- Operator-authorized platform pause (2026-09-05): PR CI keeps two Linux
  Validate legs (Node 22.19.0 and 24) plus Classify changes, Docs lint, and
  Plugin validation (five jobs). Windows CI legs, hosted Windows probes, and
  `release.yml` are paused (`release` job `if: false`); Windows is not
  deprecated and no Windows source or tests were removed. Local verification
  remains `npm run verify` on macOS. No new paid macOS runner.
- Headless `scripts/harness-run.mjs` now emits `kxmd.harness-result.v2`:
  transport `completed|failed|interrupted` is separate from closed model-claim
  metadata and from product `routing-record.v1` `finalOutcome`. Direct-child
  signal facts keep a null `exitCode` and the exact `signal`. Natural
  successful exit waits for stdio drain; lingering pipes settle bounded
  without signaling an already-exited child. Public result types are closed
  (no object leak in token/cost scalars). Malformed optional text and
  post-spawn stdin/pid writes fail at run stage with retained usage.
  Timeout SIGTERM then SIGKILL can settle without a `close` and does not
  claim descendant death. Public metadata is a closed allowlist; raw
  model/stdio text stays in private sidecars. Grok adds `--no-subagents` and
  `--disable-web-search` plus optional `max_turns`; Codex adds
  `--ignore-user-config`. Obsolete v1 result files are diagnosed, not
  upgraded.
- `kxmd harness list` auth is tri-state `yes` / `no` / `unknown`. Codex
  distinguishes ChatGPT vs API-key login status (text keeps `auth=yes` and
  adds an `API key` note); Claude parses JSON `loggedIn`; Grok is an
  observational catalog entry (`mode: either`) with a confirmed login probe.
  Recognized logged-out payloads stay `no` on a normal nonzero CLI; spawn,
  unparsed, and contradictory `ok`/`code` stay `unknown`. Pi without a named
  provider/model is `unknown`. `eligibleHarnesses` selects only detected and
  authenticated inventory entries and fail-closes when empty.
- Headless `scripts/harness-run.mjs` helper now fail-closes on native auth
  preflight, unverified harnesses, native-provider Pi impersonation, and
  unsupported Windows launchers. Read-only Claude uses `--safe-mode` and
  `Read,Glob,Grep` (no `--bare`, no Bash). Usage is cumulative per assignment;
  context occupancy is explicit unknown. Answer and stderr stay in private
  sidecars. There is no `impl-pi` Grok fallback. This is a dev helper, not a
  Phase 11 adapter.
- Pi install instructions pin `@main`; an older checkout tracking `master` must
  `pi remove` then reinstall.
- `kxmd mesh` (including `init`/`smoke` and `--json`) fails closed with a stderr
  brake naming `kxmd init`, `kxmd hub`, and `scripts/smoke-multi-pi.mjs`. The
  command stays absent from help.
- `MeshClient`/`MeshHttpError` are `HubClient`/`HubHttpError`; `MeshDashboard`
  is `KxmDashboard`.
- Operator copy says `hub:off`; a docs brake test fails on leftover Mesh
  operator tokens.
- Session readiness on `startup`/`new`/`fork` (status, widget, picker
  skip/select, online/offline hub, RPC and opt-out, single registration) is a
  deterministic extension test.
- Coverage include inverted to `plugins/kxmd/src/**/*.ts`. Excludes are only
  `server.ts` and `mcp-server.ts` (spawned bundles attribute to `dist`; see
  CONTRIBUTING). Measured on Windows Node 22.21.0 locally (one leg; CI legs
  were not read because this unit does not push): lines 93.75, branches 80.87,
  functions 93.53. Thresholds set to 93/80/93 (per-leg minimum truncated to a
  whole percent). **This is not a weakened gate**: the old 95/80/90 measured 13
  hand-listed files, while 93/80/93 measures all 42 non-excluded files, so the
  enforced surface roughly triples and functions actually rises from 90 to 93.
  Lines reads lower only because the denominator changed. From here the values
  may only ratchet up; 95/80/90 is a milestone, not the gate. `npm run verify` now ends with `check:generated`, which diffs
  built `dist` against the staged copy. `kxmd-hub` and `kxmd-worker` bins are
  removed (`kxmd` remains; scripts still ship). Peers
  `@earendil-works/pi-coding-agent` and `typebox` are optional, pinned as
  devDependencies at lockfile versions 0.84.3 and 1.3.19.
  `.kxmd/config/workflows/provenance-quorum.json` now ships in `files`.
- CI classifies each push and pull request: documentation-only changes run
  only the docs lint job, while code changes run the full matrix. Every leg
  still runs coverage: dropping instrumentation on Windows would be faster,
  but `--experimental-test-coverage` sets `NODE_V8_COVERAGE`, which child
  processes inherit and which changes their shutdown path, so an
  uninstrumented Windows leg fails the worker pre-ack test on Node 24.
  A newer push cancels an older pull-request run. `check:generated` runs on
  every validate leg; the standalone `generated` job is removed. `node_modules`
  is cached per lockfile. Dependabot groups minor and patch npm updates and all
  Actions updates.
- Product identity is **KXMD** (`@kontextmind/kxmd`, plugin `kxmd`). Hub CLI is
  `kxmd hub start|view|stop`; live screens are `kxmd dash`. Default database is
  `.kxmd/state/kxmd.db`. Agent tools use the `kxmd_*` prefix; env vars use `KXMD_*`.
- `kxmd dash` is a tabbed list/detail dashboard (agents, tasks, workflows, plans,
  inbox, procs). `kxmd harness list` / `kxmd update` observe and update harnesses
  without a second preferences store.
- First-run path is install, `kxmd init`, foreground `kxmd hub start`, `kxmd hub
  bind <url>`, `kxmd session brief`, then `pi` and `/kxmd hub`. Hub start prints
  a cached update notice before spawn and refreshes in the background; a first
  start with an empty cache may print the notice only after the hub is up.
  Malformed `.kxmd/update.yaml` is a stderr warning and does not block start;
  `kxmd update` still fails closed.
- **Breaking:** `kxmd init --hub` and `--hub-url` are unknown options. Bind
  with `kxmd hub bind <url>`; remove the binding with `kxmd hub unbind`.
- The `kxmd mesh` group is deleted. Commander reports it as an unknown command.
- **Breaking renames (A2, no aliases):** wire headers `x-mesh-agent-id`,
  `x-mesh-agent-key`, `x-mesh-delivery-id`, and `x-mesh-events-mode` are now
  `x-kxmd-agent-id`, `x-kxmd-agent-key`, `x-kxmd-delivery-id`, and
  `x-kxmd-events-mode`; hub and workers ship in one package and upgrade
  together, with no header version check. The administrative caller id
  `mesh-admin` is `kxmd-admin` in context provenance, journal promotions, and
  degradation approvals. Telemetry and session-manifest `host` is `local` or
  `hub` (was `mesh`). Pi extension custom message types are `kxmd-inbound` and
  `kxmd-recovery`; the status line reads `hub:<agent>`. Bin script and worker
  messages say KXMD. Prometheus `pi_mesh_*` metric names are unchanged until E3.
- CLI honesty: `kxmd --version` prints the package version; every JSON payload
  carries `schema: "kxmd.cli-result.v1"` (worker envelopes keep
  `kxmd.worker-result.v1`); `ok:false` payloads go to stderr in both text and
  JSON modes; `kxmd runs status|cancel|list` report themselves as `runs ...`;
  `kxmd run` says that runs remain created until Phase 3a lands and its JSON
  carries `phase: "pre-3a"`.
- Future slices do not add backwards-compat shims.

## 0.5.1 - 2026-09-01

### Changed

- `/fix` captures the immutable reproduction oracle only after independent two-critic `repro-review`. A sibling-API or newer-stack draft is invalid even if it fails. `repro-write` retries on `failed` instead of treating a wrong seam or `new DbContext()` as `blocked`.

## 0.5.0 - 2026-08-31

KXMD v0.5 extends the durable multi-agent communication/workflow plane into a **context operating system**. Everything is additive: existing v0.4 workflows, gates, telemetry, and CLI behavior are unchanged unless new context/transition features are enabled.

### Added

- **Context schemas** (`kxmd.context-item.v1`/`request`/`packet`): fail-closed validation, immutable provenance, explicit authority/confidence dimensions, lifecycle status, project isolation, deterministic token estimation. Storage in SQLite with a v2→v3 schema upgrade.
- **Temporal project state** (`kxmd state`): one current value per key (or explicitly set-valued), `asOf` historical queries, supersession graph queries, contradiction detection, evidence-bound admin-only promotion. Agents may propose; only the control plane promotes.
- **Role-aware context arbiter**: deterministic packet assembly per role (repro/planner/critic/implementer/verifier or custom) with fixed token budgets; superseded/rejected records excluded by default; unresolved gaps reported. Surfaces: `kxmd context get/recall/state/episode/promote/explain/wiki-compile/wiki-lint`, Pi tools `kxmd_context/kxmd_recall/kxmd_state/kxmd_episode/kxmd_promote`, and the same five MCP tools.
- **Authority lattice** (issue #36): deterministic grant floor per origin — human/workflow → `policy`, git → `instruction`, peer/tool/external/derived → `evidence`. Reserialization privilege escalation fails closed; derived/summarized content is evidence at best with bounded transitive lineage; control-plane fields cannot be smuggled inside context items.
- **Compiled knowledge wiki** under `.kxmd/knowledge/wiki/`: deterministic source-linked generation, current/superseded state preserved, open contradictions rendered explicitly, secrets redacted, and lint gates for broken refs, orphan pages, stale state links, and unsurfaced contradictions.
- **Typed workflow back-edges**: per-stage `on` outcome maps with `$terminal`, global/per-stage/per-edge budgets, durable transition journal, attempt-bound evidence on re-entry, and definition-load validation that rejects unknown targets, forward skips over approval/gate stages, and budgetless cycles.
- **Reference `/fix` workflow** (`.kxmd/config/workflows/fix.json`): two-phase reproduction (read-only explore → tests-only write), immutable reproduction oracle (`weakened_reproduction`), approved plan-hash gating, human-approval security gate, bounded rework via back-edges, and a ready-for-human-acceptance final state with no auto-merge.
- **Governed skill lifecycle** under `.kxmd/skills/` (`kxmd skills create/evaluate/promote/reject/list/verify`): content-addressed candidates, four protected evaluations gating promotion, automatic quarantine on functional/safety failure, hash-pinned immutable promoted skills, explicit cross-model compatibility, and a gated skillopt hook. See `docs/skills.md`.
- **Routing telemetry** (`kxmd.routing-record.v1`): behavioral configuration hash over model route + role prompt + skills + tool/context policy + workflow + verifier config; `kxmd routing report` computes verified completion/cost/rework comparisons without reading raw prompts.
- **Governed journal promotion** (issue #32): new journal categories (`observation`, `hypothesis`, `experiment`, `state-change`, `skill-candidate`), mandatory evidence for lessons and skill candidates, and an admin-only, append-only promotion lifecycle (`POST /v1/journal/:id/promotion`).
- Journal entries can carry stage/attempt provenance; client supports `stageId`.

### Changed

- Renamed the operator CLI from `pi-mesh` to `kxmd` and rebuilt it on Commander.
- `kxmd` now has first-class tools: `agent`, `session`, `workflow`, `gate`, `mesh`, and `improve`.
- Examples: `kxmd agent worker`, `kxmd session status`, `kxmd workflow start`, `kxmd gate validate`, `kxmd mesh hub`.
- Agents (AI-driven) and gates (code-driven) share `kxmd.worker.v1` and emit `kxmd.worker-result.v1`.
- Source equivalent is `node scripts/kxmd.mjs`. Hub startup output is `kxmd mesh hub listening`.
- Added a live `@earendil-works/pi-tui` mesh dashboard with responsive toggle panels and authenticated metadata-only operations SSE for real-time agent/message/workflow state; the Node 22 minimum is now 22.19 to match the TUI runtime.
- Long-lived Pi workers now leave waiting work queued in the hub, activate one message at a time, prioritize safe steering, normalize autonomous `nextTurn`, and restart when a delivered message never starts.
- Long-lived Pi workers can isolate model context by durable workflow run: `--session-isolation workflow` keeps ordinary work in a stable default session, gives every hub-authorized run a bounded run-specific session, and uses pre-ack child swapping to preserve one JSONL writer and durable replay. The upgrade-compatible default remains `off` so existing shared Pi histories are not silently abandoned.
- Added the wiki-ready `docs/kxmd-handbook.md` covering installation, configuration, the complete CLI, Pi, Claude Code, workflows, gates, observability, security, and recovery.
- Improvement telemetry now classifies any named project/workflow generically instead of hardcoding one consumer; `KXMD_IMPROVE_TARGET` remains an explicit `cli`/`project` override.
- `kxmd mesh init` now creates empty project-owned workspace directories instead of copying the package repository's provider-specific dogfood configuration.
- The TUI's project-token fallback now negotiates a presence-only SSE stream and refuses unmarked legacy streams, preserving the no-message-bodies observer contract when admin operations access is unavailable.
- Workflow validation mirrors the hub's file/inline XOR source contract; active definitions supply start/callback credentials, with the start secret as callback fallback.
- Added the runnable `artifacts-exist` gate, fail-closed roster/session parsing, secret-free workflow definition hashes, and dry-run telemetry suppression.

## 0.4.3 - 2026-08-26

### Added

- Per-requirement `peer-reply` evidence policies with run-start eligible-producer snapshots, immutable run/stage/requirement/attempt message context, hub-verified message references, and quorum by unique stable producer ID.
- Explicit admin-only, policy-declared, current-attempt quorum degradation through `pi-mesh workflow degrade`, including durable approval and degraded-stage audit records.
- Optional metadata-only peer-evidence audit fields in `pi-mesh.retrospective.v1`, preserving producer/context/timestamp/hash provenance and degradation approvals without prompt or reply bodies.
- Command-first provenance workflow example plus security, operations, protocol, troubleshooting, and trust-boundary guidance.

### Changed

- Pi extension and Claude MCP send/fanout tools accept `workflowContext`; checkpoint and wait tools accept `evidenceRefs` with matching behavior across both harnesses.
- Caller-authored evidence strings, correlation IDs, and idempotency keys cannot satisfy a declared peer policy. Only exact durable replied messages for the active workflow context count.
- Long-lived workers can opt into path-delimited exact extension and skill sets. Each configured category disables discovery, validates resource types before supervision, and leaves default discovery unchanged when unset.
- Final provider failures no longer settle durable inbound work as a successful peer reply. The Pi extension retains the message and records metadata-only diagnostics; supervised workers restart after graceful RPC shutdown and can rotate through bounded fallback models while preserving session context.
- Long-lived workers support an explicit Pi tool allowlist and a bounded tool-execution watchdog. This lets read-only review peers operate without shell/write capabilities and recovers delivered work when an enabled tool never returns. The default watchdog includes one minute of supervisor grace beyond the longest local mesh wait.
- Worker-owned PID, control, recovery, context, and default log paths use a collision-resistant identity derived from the exact project and agent name; legacy name-only recovery files migrate only when their embedded owner matches exactly.

### Fixed

- Workflow-context retries canonicalize field order and requirement-key spelling before hashing and compare hub state field-by-field, so semantically identical objects reuse one durable request while context-free retries retain their pre-0.4.3 hash.
- Typed workflow definitions may omit `acceptedStatuses`, matching the JSON parser and documented default of `["replied"]`.
- Supervised Pi restarts revalidate every exact extension and skill path and stop on static resource drift instead of silently restarting without a required skill.
- The release dogfood launcher separates administrative and worker project credentials, withholds webhook secrets from agents, and proves exact coordinator/reviewer readiness before starting a run.
- `--fresh-start` skips only the initial session resume, while later supervised recovery can use `--continue`; final quota/provider errors wait for Pi's own retries, preserve durable work, and use a configurable provider retry delay when no fallback remains.
- Hub and worker wrappers claim their PID files exclusively, refuse unverifiable stale claims, and clean up only their own recorded generation, so duplicate starts and sanitized-name collisions cannot orphan the process managed by `pi-mesh stop`.
- RPC supervision handles oversized provider and tool frames with bounded streaming metadata extraction. Raw RPC bytes stay only in the protected agent log and are never forwarded to supervisor stdout or structured lifecycle logs.
- Structurally unresumable settled sessions take the fresh-session path before provider rotation, while completed oversized tool results still cancel their watchdog.
- Recovery telemetry is attached only to its exact persisted workflow run. Unbound worker events are consumed without guessing an active workflow, and fresh provider/tool-timeout recovery relies on one durable inbound replay instead of injecting a duplicate turn.
- The release launcher reuses one delivery ID across workflow-start retries and requires a deterministic run/stage/attempt fanout key with a local wait below the supervisor watchdog.

### Upgrade note

- Provenance fields are additive inside existing SQLite schema-v2 JSON records; no destructive database migration is required and existing history remains readable. Legacy evidence continues to work for ordinary requirements but never satisfies a declared peer policy.
- Peer quorum proves durable provenance within the shared project-credential boundary. It does not prove truth, model identity, independent inference, non-collusion, or human approval.

## 0.4.2 - 2026-08-26

### Fixed

- Fan-out local wait deadlines and caller aborts now return recoverable `pending` results with the durable message ID, current hub status, expiry, and wait outcome instead of a terminal-looking error that encouraged duplicate work.
- Fan-out performs a final status read at the wait boundary, preserves request handles after a successful send, and accepts Pi or Claude MCP cancellation signals without cancelling the durable request.
- Pi workers now reconcile expired or cancelled active requests, skip terminal queued work, automatically retry transient settlement failures with capped backoff, and always release terminal settlement state so the next valid request can run.
- Claude MCP inboxes now reconcile missed terminal events, evict expired and cancelled requests, survive reconnect/restart through delivered-message replay, and remove terminal reply races instead of presenting stale work.
- The real multi-Pi smoke harness no longer shortens message TTL to its local phase timeout.

### Changed

- Operator guidance now distinguishes message TTL from local wait duration, recommends the 24-hour default for model work, and requires `kxmd_get` or an exact idempotent retry while a peer remains pending.
- Pending peers explicitly do not count as planning, review, or workflow-checkpoint evidence.

### Upgrade note

- `kxmd_fanout` adds the nonterminal `pending` result state and the optional `messageStatus`, `expiresAt`, and `waitStatus` fields. Consumers that exhaustively switch on result status should handle `pending` by inspecting the returned message ID rather than dispatching a replacement request.

## 0.4.1 - 2026-08-26

### Fixed

- Signed workflow callbacks now reject any supplied `workflow.run`, `workflow.stage`, or `workflow.signal` evidence that disagrees with the callback route or active wait, without advancing or recording the rejected delivery.
- Operator installation guidance now distinguishes Pi's extension-and-skill Git install from the PATH CLI and uses the authenticated packed release asset for command-first setup.

## 0.4.0 - 2026-08-26

### Added

- Additive `pi-mesh` operator CLI for workspace init, validation, status, dry-run workflow planning, GitHub check watching, and retrospective export.
- Allowlisted diagnostic classification for failed workflow tools and 401/403 identity-scope errors, including bounded `operation`, `nextAction`, and assigned coordinator name.
- Command-first GitHub check watcher that posts the existing signed workflow signal, binds evidence to the exact run/stage/signal key, and posts `github_watch_timeout` as failed before exiting 4.
- Worker drain, `--continue` fallback, and a redacted recovery envelope under `.kxmd/state`.
- Atomic Markdown/JSON retrospective export under `.kxmd/assets/retrospectives` with `reviewDecision=proposed`.
- Opt-in real multi-Pi release harness that launches two authenticated Pi RPC workers in an isolated `.kxmd`, verifies discovery, request/reply, fanout, durable restart/resume, journal, and checkpoint flows, and skips only when Pi or model credentials are unavailable.

### Changed

- Failed-tool journal summaries now include an allowlisted diagnostic class instead of a generic "tool failed" sentence.
- Long-lived workers wait longer for a graceful SIGTERM drain and retry once without `--continue` after a fast failure.
- The npm artifact now ships self-contained JavaScript runtimes for `pi-mesh` and `kxmd-hub`, so installed commands do not depend on Node stripping TypeScript inside `node_modules`.
- Workflow gates now accumulate evidence by normalized requirement identity across local waits and passing callbacks; unrelated check or context volume cannot satisfy a missing review, artifact, or retrospective requirement.
- Generated-runtime CI now rejects missing, untracked, or stale CLI, hub, and MCP artifacts after rebuilding them.
- GitHub watching requests complete 100-item check-run pages, treats `startup_failure` as failed, and uses a new delivery generation for each watcher invocation while preserving one ID across its transport retries.
- Default `pi-mesh signal` delivery IDs are unique per command invocation so a corrected callback after re-waiting cannot conflict with the prior failed attempt.

### Upgrade note

- Extra 401/403 JSON fields are additive. 0.3.1 clients ignore them. Coordinator journal writes after a failed run remain allowed; checkpoints and waits still require a running or waiting run.
- Workflow checkpoint, wait, callback, and `pi-mesh signal` evidence changed from string arrays to keyed string objects. Use the canonical `requiredEvidence` value as each key. Pre-0.4 array evidence remains readable for history but does not satisfy a new keyed gate.

## 0.3.1 - 2026-08-26

### Added

- Durable external workflow waits that safely release coordinator turns and resume from signed CI, review, merge, or Jira result callbacks.
- Retry-deduplicated signal receipts, bounded wait deadlines, timeout journaling, and optional least-privilege callback secrets.
- Atomic signal transitions, minimal callback-secret responses, and durable timeout notifications to the coordinator.
- `kxmd_workflow_wait` for Pi and Claude plus an executable signed callback example.
- Canonical `.kxmd` workspace directories for tracked configuration and assets, ignored logs and state, and persisted hub/worker log files.
- Retry and nonzero failure handling when a long-lived worker cannot spawn Pi.
- Windows-safe long-lived worker launch through `ComSpec` for Pi command scripts.
- Cross-platform CI at the exact Node 22.13 floor and current Node 24 release.
- Bounded peer replies that return a terminal truncated response instead of leaving the sender blocked when model output exceeds the message limit.

### Changed

- Expanded Pi to twelve tools and Claude MCP to fourteen tools.
- Replaced the native `better-sqlite3` dependency with Node's built-in SQLite runtime so Pi package installation does not require a C++ toolchain; the supported runtime is Node 22.13+ on the 22.x line or Node 24+.
- Scoped `kxmd_fanout` idempotency to the caller prefix, correlation ID, and normalized target so retained messages from an earlier workflow cannot block a later run.

### Upgrade note

- Fanout retry keys created before 0.3.1 used a different format. Finish or inspect outstanding fanouts before upgrading; an exact retry that crosses the upgrade can dispatch a new peer request and does not provide cross-version exactly-once behavior.

## 0.3.0 - 2026-08-25

### Added

- Signed Jira, GitHub, and generic webhook ingress with SHA-256 HMAC verification, provider delivery-ID deduplication, event filtering, and payload-path filters.
- Ordered durable workflow stages, evidence requirements, bounded warning/failure retries, and premature-settlement detection.
- `kxmd_fanout` for up to three independent peer responses and coordinator synthesis.
- Structured capture for plans, decisions, contradictions, errors, and lessons plus project-scoped improvement reports.
- Restarting headless Pi RPC worker for long-lived coordinator agents.
- Complete Jira In Progress-to-reproduction, multi-agent planning, implementation, gates, documentation, push/watch, merge, Jira update, and retrospective example.

### Changed

- Expanded Pi to eleven tools and Claude MCP to thirteen tools, covering fanout, cancellation, workflows, journals, and improvement reports.
- Extended SQLite schema versioning to durable workflow runs and learning journals.
- Added workflow code to the measured CI coverage gate.

## 0.2.0 - 2026-08-25

### Added

- Product, onboarding, configuration, architecture, operations, and troubleshooting guides.
- Strict TypeScript checking, CI configuration, and package-version consistency checks.
- Contributor, security, and community policies.
- Durable SQLite message and identity storage with schema compatibility checks.
- Per-project tokens, request IDs, security headers, rate limiting, and bounded client requests.
- Readiness and Prometheus metrics endpoints plus structured, content-redacted logs.
- Message TTL, cancellation, idempotent sends, terminal-record retention, and restart recovery.
- Executable Pi-to-Pi examples and a feature-to-test coverage matrix.
- Native Pi extension, Agent Skill, and Claude marketplace packaging from one repository.

### Changed

- Reorganized the package as a clean Pi extension and Claude marketplace monorepo.
- Bundled the Claude MCP runtime for dependency-free marketplace installation.
- Made measured coverage part of the CI gate.

## 0.1.0 - 2026-08-25

### Added

- In-memory HTTP/SSE mesh hub with authentication and project-scoped presence.
- Native Pi tools for peer discovery, request sending, polling, and waiting.
- Pushed inbound Pi work with automatic settled-response replies.
- Claude Code MCP tools and optional channel delivery.
- Portable `pi-mesh-comms` Agent Skill.
- Pi package and Claude marketplace manifests.
- Mesh store schema version is now 3 (`context_items` table); v0.4 databases upgrade in place.
- `npm pack` ships the `/fix` workflow definition.
- Package version surfaces aligned at 0.5.0.

### Security

- Authority grant floors are enforced at parse time (`context_authority_violation`, HTTP 403).
- Weak or edited reproductions against a `/fix` run are rejected (`weakened_reproduction`).
- Promotion of temporal state and journal entries requires authorized, evidence-bound control-plane decisions; authors can never self-promote.
- The authority lattice is documented in `docs/provenance-gates.md`; the skill lifecycle in `docs/skills.md`.
