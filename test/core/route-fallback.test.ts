import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeGitRoot } from "../helpers/git-root.ts";
import { loadKxmdProject } from "../../plugins/kxmd/src/project-config.ts";
import {
  createKxmdSimulatedProducer,
  driveKxmdRun,
  pinKxmdCompiledPlan,
} from "../../plugins/kxmd/src/engine.ts";
import { readEngineRoutingRecords } from "../../plugins/kxmd/src/improve-sources.ts";
import { buildImprovementReport } from "../../plugins/kxmd/src/improve.ts";
import {
  acceptKxmdRun,
  closeKxmdRuntimeContext,
  openKxmdRuntimeContext,
} from "../../plugins/kxmd/src/runtime-service.ts";
import { formatRoutingReport, generateRoutingReport } from "../../plugins/kxmd/src/routing.ts";
import {
  buildFallbackChain,
  carryForwardPrompt,
  classifyRouteFailure,
  decideRouteSwitch,
  loadAgentFallback,
  parseSessionCarry,
  preflightQuotaFallbackWalk,
  type ChainModel,
  type FallbackPolicy,
} from "../../plugins/kxmd/src/route-fallback.ts";
import { isProviderBelowReserve, loadQuotaSnapshot, QUOTA_SNAPSHOT_SCHEMA } from "../../plugins/kxmd/src/quotas.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOME = "rtm_01JROUTEFALLBACK00000000";
// A Windows absolute execPath contains backslashes. Gate argv[0] must be a
// bare executable or an absolute POSIX path, so Windows uses `node` on PATH.
const NODE = process.platform === "win32" ? "node" : process.execPath;

function model(partial: Partial<ChainModel> & Pick<ChainModel, "routeId" | "model" | "vendor">): ChainModel {
  return {
    harness: "claude",
    status: "admitted",
    permissions: ["read-only"],
    tags: [],
    capabilities: [],
    priority: 0,
    fallbacks: [],
    hosted: true,
    writerReady: false,
    onWriterRoster: false,
    ...partial,
  };
}

const policy: FallbackPolicy = { onError: ["rate_limit", "transport", "provider_unavailable"], maxSwitches: 1, revert: "next_run" };

test("classifies retryable provider failures and refuses cancellation, policy, and auth", () => {
  assert.equal(classifyRouteFailure({ httpStatus: 429 }).class, "rate_limit");
  assert.equal(classifyRouteFailure({ text: "HTTP 429 Too Many Requests" }).walkable, true);
  assert.equal(classifyRouteFailure({ code: "process_timeout", text: "process_timeout" }).class, "transport");
  assert.equal(classifyRouteFailure({ text: "connect ECONNRESET" }).class, "transport");
  assert.equal(classifyRouteFailure({ httpStatus: 503, text: "model unavailable" }).class, "provider_unavailable");
  assert.equal(classifyRouteFailure({ text: "maximum context length exceeded" }).class, "context_overflow");
  assert.equal(classifyRouteFailure({ text: "context_overflow" }).walkable, true);

  for (const text of ["user_cancelled", "content_policy refusal", "grok_not_authenticated: logged out", "harness_unhosted_model", "gate_failed", "permission_profile_unaudited", "producer_route_not_admitted"]) {
    const failure = classifyRouteFailure({ code: text.split(":")[0], text, name: text.startsWith("user_") ? "AbortError" : undefined });
    assert.equal(failure.walkable, false, text);
  }
  assert.equal(classifyRouteFailure({ name: "AbortError", text: "The operation was aborted" }).class, "cancelled");
  assert.equal(classifyRouteFailure({ httpStatus: 401, text: "unauthorized" }).class, "auth");
  assert.equal(classifyRouteFailure({ httpStatus: 429, text: "request aborted by the provider" }).class, "rate_limit");
  assert.equal(classifyRouteFailure({ httpStatus: 429, text: "request aborted by the provider" }).walkable, true);
  assert.equal(classifyRouteFailure({ name: "AbortError", httpStatus: 429, text: "aborted" }).class, "cancelled");
  assert.equal(classifyRouteFailure({ text: "The operation was aborted" }).class, "cancelled");
  assert.equal(classifyRouteFailure({ code: "tool_policy", text: "tool_policy denied" }).class, "tool_policy");
});

test("selects the next admitted selector and skips a critic vendor collision", () => {
  const models = [
    model({
      routeId: "primary",
      model: "claude-sonnet-4-6",
      vendor: "anthropic",
      fallbacks: [{ profile: "backup" }, { tag: "spare", capabilities: ["tools"] }, { provider: "google", model: "gemini-3-flash" }],
    }),
    model({ routeId: "backup", model: "claude-fable-5-1", vendor: "anthropic", priority: 10 }),
    model({ routeId: "tagged", model: "claude-haiku", vendor: "anthropic", tags: ["spare"], capabilities: ["tools"], priority: 5 }),
    model({ routeId: "untagged", model: "claude-other", vendor: "anthropic", tags: ["spare"], capabilities: [] }),
    model({ routeId: "gemini", harness: "agy", model: "gemini-3-flash", vendor: "google" }),
    model({ routeId: "retired", model: "claude-old", vendor: "anthropic", status: "retired" }),
    model({ routeId: "extended", model: "claude-extended", vendor: "openai", harness: "codex" }),
  ];
  const chain = buildFallbackChain({
    roster: [{ route: "primary", effort: "medium" }],
    extendsRoster: [{ route: "extended", effort: "high" }],
    models,
    admitted: [
      "anthropic/claude-sonnet-4-6",
      "anthropic/claude-fable-5-1",
      "anthropic/claude-haiku",
      "google/gemini-3-flash",
      "openai/claude-extended",
    ],
    disabled: [],
    liveWrite: false,
    vendorIndependenceRequired: true,
    criticVendors: ["google"],
  });
  assert.deepEqual(chain.map((item) => item.routeId), ["primary", "backup", "tagged", "extended"]);
  assert.equal(chain[1]?.effort, "medium");
  assert.equal(chain[3]?.effort, "high");
  assert.equal(chain.find((item) => item.routeId === "gemini"), undefined);

  const writeChain = buildFallbackChain({
    roster: [{ route: "primary" }, { route: "backup" }],
    models: [
      model({ routeId: "primary", model: "grok-4.7", vendor: "xai", harness: "grok", permissions: ["edit"], writerReady: true, onWriterRoster: true }),
      model({ routeId: "backup", model: "claude-sonnet-4-6", vendor: "anthropic", permissions: ["read-only"], writerReady: false, onWriterRoster: false }),
    ],
    admitted: ["xai/grok-4.7", "anthropic/claude-sonnet-4-6"],
    disabled: [],
    liveWrite: true,
  });
  assert.deepEqual(writeChain.map((item) => item.routeId), ["primary"]);
});

test("stops at the switch budget and leaves an empty onError list unwound", () => {
  const chain = buildFallbackChain({
    roster: [{ route: "a" }, { route: "b" }, { route: "c" }],
    models: [
      model({ routeId: "a", model: "claude-a", vendor: "anthropic" }),
      model({ routeId: "b", model: "claude-b", vendor: "anthropic" }),
      model({ routeId: "c", model: "claude-c", vendor: "anthropic" }),
    ],
    admitted: ["anthropic/claude-a", "anthropic/claude-b", "anthropic/claude-c"],
    disabled: [],
    liveWrite: false,
  });
  const rateLimit = classifyRouteFailure({ httpStatus: 429 });
  const first = decideRouteSwitch({ policy, chain, currentRouteId: "a", switchesUsed: 0, failure: rateLimit });
  assert.equal(first.action, "switch");
  if (first.action === "switch") assert.equal(first.to.routeId, "b");
  const exhausted = decideRouteSwitch({ policy, chain, currentRouteId: "b", switchesUsed: 1, failure: rateLimit });
  assert.deepEqual(exhausted, { action: "continue", cause: "budget" });
  const transport = decideRouteSwitch({
    policy: { ...policy, onError: ["transport"], maxSwitches: 2 },
    chain,
    currentRouteId: "a",
    switchesUsed: 0,
    failure: classifyRouteFailure({ text: "timed out" }),
  });
  assert.equal(transport.action, "switch");
  const disabled = decideRouteSwitch({ policy: undefined, chain, currentRouteId: "a", switchesUsed: 0, failure: rateLimit });
  assert.deepEqual(disabled, { action: "continue", cause: "disabled" });
  const empty = decideRouteSwitch({
    policy: { onError: [], maxSwitches: 3, revert: "next_run" },
    chain,
    currentRouteId: "a",
    switchesUsed: 0,
    failure: rateLimit,
  });
  assert.deepEqual(empty, { action: "continue", cause: "disabled" });
  const cancelled = decideRouteSwitch({
    policy,
    chain,
    currentRouteId: "a",
    switchesUsed: 0,
    failure: classifyRouteFailure({ name: "AbortError", text: "cancelled" }),
  });
  assert.deepEqual(cancelled, { action: "continue", cause: "not_walkable" });
});

test("carries a bounded tool transcript into the next prompt", () => {
  const carry = parseSessionCarry({
    transcript: [
      { role: "assistant", text: "started" },
      { role: "tool", text: "tool-state-token" },
      { role: "nope", text: "drop" },
      { role: "user", text: "x".repeat(5000) },
    ],
  });
  assert.ok(carry);
  assert.equal(carry?.transcript[1]?.text, "tool-state-token");
  assert.ok((carry?.transcript.find((item) => item.role === "user")?.text.length ?? 0) <= 2000);
  const prompt = carryForwardPrompt("original task", carry);
  assert.match(prompt ?? "", /original task/);
  assert.match(prompt ?? "", /tool-state-token/);
  assert.equal(carryForwardPrompt("original task", undefined), "original task");
});

test("loads profile, tag, and provider selectors through the route validator names", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-fallback-load-"));
  try {
    mkdirSync(join(root, ".kxmd", "agents"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "roles"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "models"), { recursive: true });
    writeFileSync(join(root, ".kxmd", "agents", "planner.yaml"), "schema: kxmd.agent.v1\nrole: planner\n");
    writeFileSync(join(root, ".kxmd", "roles", "planner.yaml"), `schema: kxmd.role.v2
id: planner
purpose: planner
permission: read-only
description: Plans.
roster:
  - route: primary-alias
    effort: low
policy:
  fallback:
    onError: [rate_limit, context_overflow]
    maxSwitches: 2
    revert: never
`);
    writeFileSync(join(root, ".kxmd", "roles", "base.yaml"), `schema: kxmd.role.v2
id: base
purpose: experiment
permission: read-only
description: Extended roster.
roster:
  - route: extended
    effort: high
`);
    writeFileSync(join(root, ".kxmd", "models", "claude-sonnet.yaml"), `schema: kxmd.model.v2
id: claude-sonnet
aliases: [primary-alias]
harness: claude
model: claude-sonnet-4-6
vendor: anthropic
status: admitted
permissions: [read-only]
tags: [planner]
fallbacks:
  - profile: claude-fable
  - tag: spare
    capabilities: [tools]
  - provider: google
    model: gemini-3-flash
`);
    writeFileSync(join(root, ".kxmd", "models", "claude-fable.yaml"), `schema: kxmd.model.v2
id: claude-fable
harness: claude
model: claude-fable-5-1
vendor: anthropic
status: admitted
permissions: [read-only]
`);
    writeFileSync(join(root, ".kxmd", "models", "tagged.yaml"), `schema: kxmd.model.v2
id: tagged
harness: claude
model: claude-haiku
vendor: anthropic
status: admitted
permissions: [read-only]
tags: [spare]
capabilities: [tools]
priority: 20
`);
    writeFileSync(join(root, ".kxmd", "models", "gemini.yaml"), `schema: kxmd.model.v2
id: gemini
harness: agy
model: gemini-3-flash
vendor: google
status: admitted
permissions: [read-only]
`);
    writeFileSync(join(root, ".kxmd", "models", "extended.yaml"), `schema: kxmd.model.v2
id: extended
harness: claude
model: claude-extended
vendor: anthropic
status: admitted
permissions: [read-only]
`);
    writeFileSync(join(root, ".kxmd", "routes.yaml"), `schema: kxmd.routes.v2
admitted:
  - anthropic/claude-sonnet-4-6
  - anthropic/claude-fable-5-1
  - anthropic/claude-haiku
  - google/gemini-3-flash
  - anthropic/claude-extended
disabled: []
`);
    writeFileSync(join(root, ".kxmd", "roles", "planner.yaml"), `schema: kxmd.role.v2
id: planner
purpose: planner
permission: read-only
description: Plans.
extends: base
roster:
  - route: primary-alias
    effort: low
policy:
  vendorIndependenceRequired: true
  fallback:
    onError: [rate_limit, context_overflow]
    maxSwitches: 2
    revert: never
`);
    writeFileSync(join(root, ".kxmd", "roles", "reviewer-arch.yaml"), `schema: kxmd.role.v2
id: reviewer-arch
purpose: reviewer-arch
permission: read-only
description: Critic.
roster:
  - route: gemini
`);
    const loaded = loadAgentFallback(root, "planner", { liveWrite: false });
    assert.ok(loaded);
    assert.equal(loaded?.policy.maxSwitches, 2);
    assert.equal(loaded?.policy.revert, "never");
    assert.deepEqual(loaded?.policy.onError, ["rate_limit", "context_overflow"]);
    assert.deepEqual(loaded?.chain.map((item) => item.routeId), ["claude-sonnet", "claude-fable", "tagged", "extended"]);
    assert.equal(loadAgentFallback(root, "missing", { liveWrite: false }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function setupProject(prefix: string): { root: string; stateRoot: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const stateRoot = mkdtempSync(join(tmpdir(), `${prefix}state-`));
  cpSync(join(repoRoot, "examples/project"), root, { recursive: true });
  makeGitRoot(root);
  makeGitRoot(join(root, "repositories", "api"));
  makeGitRoot(join(root, "repositories", "web"));
  const gateScriptPath = join(root, "gate-script.cjs");
  writeFileSync(gateScriptPath, "process.exit(0);\n");
  writeFileSync(join(root, ".kxmd", "gates.yaml"), `schema: kxmd.gate-registry.v1
gates:
  test:
    kind: command
    argv: [${JSON.stringify(NODE)}, ${JSON.stringify(gateScriptPath)}]
    timeoutMs: 3600000
  scm-delivery:
    kind: command
    argv: [${JSON.stringify(NODE)}, ${JSON.stringify(gateScriptPath)}]
    timeoutMs: 1800000
`);
  spawnSync("git", ["-C", root, "add", "-A"], { windowsHide: true });
  spawnSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "init"], { windowsHide: true });
  return {
    root,
    stateRoot,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
      rmSync(stateRoot, { recursive: true, force: true });
    },
  };
}

function optInPlanner(root: string): void {
  const implementation = join(root, ".kxmd", "models", "implementation.yaml");
  writeFileSync(implementation, `schema: kxmd.model.v2
harness: claude
model: claude-sonnet-4-6
vendor: anthropic
status: admitted
permissions:
  - read-only
thinking: high
fallbacks:
  - profile: critic-claude
`);
  writeFileSync(join(root, ".kxmd", "roles", "planner.yaml"), `schema: kxmd.role.v2
id: planner
purpose: planner
permission: read-only
description: Plans the change before implementation.
roster:
  - route: implementation
    effort: medium
policy:
  fallback:
    onError: [rate_limit, transport, provider_unavailable]
    maxSwitches: 1
    revert: next_run
`);
  writeFileSync(join(root, ".kxmd", "routes.yaml"), `schema: kxmd.routes.v2
admitted:
  - anthropic/claude-sonnet-4-6
  - anthropic/claude-fable-5-1
disabled: []
`);
}

test("a run with no fallback configured fails the attempt exactly as before", async () => {
  const env = setupProject("kxmd-fallback-none-");
  try {
    const bundle = loadKxmdProject(env.root);
    const context = openKxmdRuntimeContext(env.root, { stateRoot: env.stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "default", prompt: "no fallback" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let calls = 0;
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        if (request.stepId === "plan") {
          calls += 1;
          assert.equal(request.model, undefined);
          throw new Error("429 rate_limit");
        }
        return { outcome: "passed" };
      }), { allowLimits: true });
      assert.equal(driven.state.status, "failed");
      assert.equal(calls, 1);
      const switches = context.eventStore.events(accepted.run.runId, 0, 500).filter((event) => event.eventType === "routing.route_switched");
      assert.equal(switches.length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    env.cleanup();
  }
});

test("a mid-run rate limit continues on the fallback route and the reports show the switch", async () => {
  const env = setupProject("kxmd-fallback-walk-");
  const logs: Array<Record<string, unknown>> = [];
  try {
    optInPlanner(env.root);
    const bundle = loadKxmdProject(env.root);
    const context = openKxmdRuntimeContext(env.root, {
      stateRoot: env.stateRoot,
      homeRuntimeId: HOME,
      logger: (entry) => logs.push(entry),
    });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "default", prompt: "fallback walk" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const seen: string[] = [];
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        if (request.stepId !== "plan") return { outcome: "passed" };
        seen.push(request.model ?? "");
        if (seen.length === 1) {
          const error = new Error("429 rate_limit") as Error & { sessionCarry?: unknown };
          error.sessionCarry = { transcript: [{ role: "tool", text: "tool-state-token" }] };
          throw error;
        }
        assert.match(request.prompt ?? "", /tool-state-token/);
        return { outcome: "passed" };
      }), { allowLimits: true });
      assert.equal(driven.state.status, "completed");
      assert.deepEqual(seen, ["claude-sonnet-4-6", "claude-fable-5-1"]);
      const switches = context.eventStore.events(accepted.run.runId, 0, 800).filter((event) => event.eventType === "routing.route_switched");
      assert.equal(switches.length, 1);
      const payload = switches[0]?.payload as { routeSwitch?: { from?: string; to?: string; reason?: string; effort?: string } };
      assert.equal(payload.routeSwitch?.from, "implementation");
      assert.equal(payload.routeSwitch?.to, "critic-claude");
      assert.equal(payload.routeSwitch?.reason, "rate_limit");
      assert.equal(payload.routeSwitch?.effort, "medium");
      assert.equal(logs.some((entry) => entry.event === "route_switch" && entry.to === "critic-claude"), true);

      const read = readEngineRoutingRecords(context.eventStore.path);
      assert.equal(read.routeSwitches.length, 1);
      const implement = context.eventStore.events(accepted.run.runId, 0, 800)
        .filter((event) => event.eventType === "routing.attempt.recorded")
        .map((event) => event.payload.routing as { stepId?: string; transitionFrom?: string; transitionOutcome?: string })
        .find((record) => record.stepId === "implement");
      assert.equal(implement?.transitionFrom, "plan");
      assert.equal(implement?.transitionOutcome, "passed");
      assert.ok(read.stageTransitions.some((transition) => transition.fromStage === "plan" && transition.toStage === "implement" && transition.outcome === "passed"));
      const report = generateRoutingReport([], { routeSwitches: read.routeSwitches, now: () => "2026-09-27T00:00:00.000Z" });
      assert.equal(report.routeSwitches?.length, 1);
      assert.match(formatRoutingReport(report), /implementation -> critic-claude \(rate_limit effort medium\)/);
      const improvement = buildImprovementReport([], { routeSwitches: read.routeSwitches, dryRun: true, projectRoot: env.root });
      assert.equal(improvement.routeSwitches?.length, 1);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    env.cleanup();
  }
});

test("budget exhaustion records one switch and then fails the run", async () => {
  const env = setupProject("kxmd-fallback-budget-");
  try {
    optInPlanner(env.root);
    const bundle = loadKxmdProject(env.root);
    const context = openKxmdRuntimeContext(env.root, { stateRoot: env.stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "default", prompt: "budget" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let calls = 0;
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        if (request.stepId === "plan") {
          calls += 1;
          throw new Error("connect ECONNRESET");
        }
        return { outcome: "passed" };
      }), { allowLimits: true });
      assert.equal(driven.state.status, "failed");
      assert.equal(calls, 2);
      const switches = context.eventStore.events(accepted.run.runId, 0, 500).filter((event) => event.eventType === "routing.route_switched");
      assert.equal(switches.length, 1);
      assert.equal((switches[0]?.payload as { routeSwitch?: { reason?: string } }).routeSwitch?.reason, "transport");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    env.cleanup();
  }
});

test("quota snapshot ignores stale entries and preflightQuotaFallbackWalk switches on fresh quota_below_reserve", () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-quota-snap-"));
  try {
    const snapPath = join(dir, "quota-snapshot.json");
    const now = Date.parse("2026-12-24T12:00:00.000Z");
    writeFileSync(snapPath, JSON.stringify({
      schema: QUOTA_SNAPSHOT_SCHEMA,
      observations: [
        {
          provider: "openrouter",
          accountRef: "acct-main",
          poolRef: "allowance",
          source: "provider-usage",
          observedAt: "2026-12-24T11:55:00.000Z",
          expiresAt: "2026-12-24T12:30:00.000Z",
          state: "known",
          remainingUsd: 0.02,
          reserveUsd: 0.10,
        },
        {
          provider: "anthropic",
          accountRef: "acct-stale",
          poolRef: "allowance",
          source: "provider-usage",
          observedAt: "2026-12-24T09:00:00.000Z",
          expiresAt: "2026-12-24T10:00:00.000Z",
          state: "known",
          remainingUsd: 0.01,
          reserveUsd: 0.50,
        },
      ],
    }));

    const observations = loadQuotaSnapshot({ snapshotPath: snapPath, now });
    assert.equal(isProviderBelowReserve(observations, "openrouter"), true);
    assert.equal(observations.find((o) => o.provider === "anthropic")?.state, "stale");
    assert.equal(isProviderBelowReserve(observations, "anthropic"), false);
    assert.equal(classifyRouteFailure({ code: "quota_below_reserve" }).walkable, true);

    const walk = preflightQuotaFallbackWalk({
      policy: { onError: ["quota_below_reserve"], maxSwitches: 1, revert: "next_run" },
      chain: [
        { routeId: "opencode-qwen", harness: "opencode", provider: "openrouter", model: "qwen/qwen3.7-plus", selector: "openrouter/qwen/qwen3.7-plus", vendor: "qwen", permissions: ["edit"], priority: 1 },
        { routeId: "grok-native", harness: "grok", provider: "xai", model: "grok-4.7", selector: "xai/grok-4.7", vendor: "xai", permissions: ["edit"], priority: 2 },
      ],
      startIndex: 0,
      observations,
    });
    assert.equal(walk.index, 1);
    assert.deepEqual(walk.switches, [{ from: "opencode-qwen", to: "grok-native", reason: "quota_below_reserve" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
