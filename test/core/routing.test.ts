import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { workerResult, agentWorker } from "../../plugins/kxmd/src/envelope.ts";
import {
  BEHAVIORAL_HASH_VERSION,
  ROUTING_RECORD_SCHEMA,
  behavioralConfigHash,
  buildLoopValue,
  compareRoutingRecords,
  formatRoutingReport,
  generateRoutingReport,
  groupByBehavior,
  parseRoutingRecord,
  parseRoutingRecordV2,
  transitionLinkFromPayloads,
  type RoutingRecord,
  type RoutingRecordV2,
} from "../../plugins/kxmd/src/routing.ts";
import { appendTelemetry, readRoutingRecords, readTelemetry, telemetryPath } from "../../plugins/kxmd/src/telemetry.ts";

const SKILL_SHA = "a".repeat(64);

function config(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requestedModel: "pi/Kimi K3",
    effectiveModel: "pi/kimi-k3",
    reasoningEffort: "high",
    agentRole: "implementer",
    rolePromptSha256: "b".repeat(64),
    skills: [{ id: "flaky-gate-retry", contentSha256: SKILL_SHA }],
    contextPolicyVersion: "ctx-1",
    toolPolicyVersion: "tools-1",
    workflowDefinitionSha256: "c".repeat(64),
    verifierConfigSha256: "d".repeat(64),
    ...overrides,
  };
}

function routingRecord(overrides: Record<string, unknown> = {}): RoutingRecord {
  return parseRoutingRecord({
    schema: ROUTING_RECORD_SCHEMA,
    behavioralHashVersion: BEHAVIORAL_HASH_VERSION,
    behavioralSha256: behavioralConfigHash(config()),
    workflowRunId: "run_1",
    stageId: "implement",
    attempt: 2,
    requestedModel: "pi/kimi-k3",
    effectiveModel: "pi/kimi-k3",
    agentRole: "implementer",
    skills: [{ id: "flaky-gate-retry", contentSha256: SKILL_SHA }],
    contextItemIds: ["ctx_1", "ctx_2"],
    retries: 1,
    transitions: 0,
    tokensIn: 12_000,
    tokensOut: 3_000,
    costUsd: 0.042,
    humanInterventions: 0,
    verifierOutcome: "passed",
    finalOutcome: "accepted",
    ...overrides,
  });
}

test("behavioral hash is stable for identical configs and distinct otherwise", () => {
  const first = behavioralConfigHash(config());
  const second = behavioralConfigHash(config());
  assert.equal(first, second);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(BEHAVIORAL_HASH_VERSION, 1);

  // Any behavioral difference changes the hash: model route, skills, tool
  // policy, context policy, workflow config, verifier config, role prompt.
  const differences = [
    config({ requestedModel: "claude/sonnet-4" }),
    config({ effectiveModel: "pi/fallback" }),
    config({ reasoningEffort: "low" }),
    config({ agentRole: "critic" }),
    config({ rolePromptSha256: "e".repeat(64) }),
    config({ skills: [{ id: "other-skill", contentSha256: SKILL_SHA }] }),
    config({ skills: [{ id: "flaky-gate-retry", contentSha256: "f".repeat(64) }] }),
    config({ contextPolicyVersion: "ctx-2" }),
    config({ toolPolicyVersion: "tools-2" }),
    config({ workflowDefinitionSha256: "0".repeat(64) }),
    config({ verifierConfigSha256: "1".repeat(64) }),
  ];
  const hashes = new Set(differences.map((difference) => behavioralConfigHash(difference)));
  assert.equal(hashes.size, differences.length + 1 - 1);
  assert.equal(hashes.has(first), false);

  // Non-behavioral fields (outcome telemetry) do not exist in the input type:
  // the hash is over configuration only.
  // Skill ordering is normalized.
  const reordered = behavioralConfigHash(config({
    skills: [
      { id: "zzz-skill", contentSha256: SKILL_SHA },
      { id: "aaa-skill", contentSha256: SKILL_SHA },
    ],
  }));
  const reorderedAgain = behavioralConfigHash(config({
    skills: [
      { id: "aaa-skill", contentSha256: SKILL_SHA },
      { id: "zzz-skill", contentSha256: SKILL_SHA },
    ],
  }));
  assert.equal(reordered, reorderedAgain);
  // Model names normalize (case/spacing).
  assert.equal(
    behavioralConfigHash(config({ requestedModel: "PI/KIMI K3" })),
    behavioralConfigHash(config({ requestedModel: "pi/kimi-k3" })),
  );
});

test("routing records parse fail-closed and stay metadata-only", () => {
  const record = routingRecord();
  assert.equal(record.schema, "kxmd.routing-record.v1");
  assert.equal(record.effectiveModel, "pi/kimi-k3");
  assert.deepEqual(record.skills, [{ id: "flaky-gate-retry", contentSha256: SKILL_SHA }]);

  assert.throws(() => parseRoutingRecord({ ...routingRecord(), schema: "kxmd.routing-record.v0" }), /schema/);
  assert.throws(() => parseRoutingRecord({ ...routingRecord(), behavioralSha256: "nope" }), /sha256/);
  assert.throws(() => parseRoutingRecord({ ...routingRecord(), retries: -1 }), /retries/);
  assert.throws(() => parseRoutingRecord({ ...routingRecord(), costUsd: -0.5 }), /costUsd/);
  assert.throws(() => parseRoutingRecord({ ...routingRecord(), skills: [{ id: "x", contentSha256: "nothex" }] }), /sha256/);
  assert.throws(() => parseRoutingRecord({ ...routingRecord(), verifierOutcome: "maybe" }), /verifierOutcome/);
  assert.throws(() => parseRoutingRecord({ ...routingRecord(), finalOutcome: "sorta" }), /finalOutcome/);
  assert.throws(
    () => parseRoutingRecord({ ...routingRecord(), contextItemIds: Array.from({ length: 257 }, (_, index) => `ctx_${index}`) }),
    /at most 256/,
  );
  // Model names normalize on parse.
  assert.equal(parseRoutingRecord({ ...routingRecord(), requestedModel: "PI/Kimi K3" }).requestedModel, "pi/kimi-k3");
  // Provider-specific metadata is additive and bounded.
  const provider = parseRoutingRecord({ ...routingRecord(), providerMetadata: { provider: "kimi", cacheHitRate: 0.5 } });
  assert.deepEqual(provider.providerMetadata, { provider: "kimi", cacheHitRate: 0.5 });
  assert.throws(() => parseRoutingRecord({ ...routingRecord(), providerMetadata: { body: "raw private prompt text" } }), /providerMetadata/);
  assert.throws(() => parseRoutingRecord({ ...routingRecord(), providerMetadata: { prompt: "raw" } }), /providerMetadata/);
});

test("worker envelopes validate additive routing payloads", () => {
  const worker = agentWorker({ name: "coordinator", project: "kxmd" });
  const record = routingRecord();
  const result = workerResult(worker, { command: "fix", ok: true, summary: "done", routing: record }) as { routing?: RoutingRecord };
  assert.equal(result.routing?.behavioralSha256, record.behavioralSha256);
  // Malformed routing payloads fail closed.
  assert.throws(
    () => workerResult(worker, { command: "fix", ok: true, summary: "done", routing: { ...record, schema: "bogus" } }),
    /schema/,
  );
});

test("comparisons compute verified completion, cost, and rework without raw bodies", () => {
  const shared = { behavioralSha256: behavioralConfigHash(config()) };
  const records = [
    routingRecord({ ...shared, workflowRunId: "run_1", finalOutcome: "accepted", costUsd: 0.1, retries: 0 }),
    routingRecord({ ...shared, workflowRunId: "run_2", finalOutcome: "accepted", costUsd: 0.2, retries: 1 }),
    routingRecord({ ...shared, workflowRunId: "run_3", finalOutcome: "failed", costUsd: 0.05, transitions: 2 }),
    routingRecord({ ...shared, workflowRunId: "run_4", finalOutcome: "pending", costUsd: 0.01 }),
  ];
  const comparison = compareRoutingRecords(records);
  assert.equal(comparison.runs, 4);
  assert.equal(comparison.verifiedCompletions, 2);
  assert.equal(comparison.failed, 1);
  assert.equal(comparison.reworkRate, 0.75);
  assert.equal(comparison.totalCostUsd, 0.36);
  assert.equal(comparison.missingCostRuns, 0);
  const missing = routingRecord({ ...shared, workflowRunId: "run_missing", finalOutcome: "accepted" });
  delete (missing as { costUsd?: number }).costUsd;
  const unknown = compareRoutingRecords([...records, missing]);
  assert.equal(unknown.totalCostUsd, null);
  assert.equal(unknown.missingCostRuns, 1);
  assert.equal(comparison.totalTokensIn, 48_000);
  // Mixed behavioral hashes are rejected: comparisons are per configuration.
  const challenger = routingRecord({ behavioralSha256: behavioralConfigHash(config({ requestedModel: "claude/sonnet-4" })) });
  assert.throws(() => compareRoutingRecords([...records, challenger]), /identical behavioral hashes/);
  // Champion/challenger grouping.
  const groups = groupByBehavior([...records, challenger, challenger]);
  assert.equal(groups.size, 2);
  assert.equal(groups.get(challenger.behavioralSha256)?.length, 2);
});

test("telemetry readers stay backward compatible and expose routing records", () => {
  const directory = mkdtempSync(join(tmpdir(), "kxmd-routing-"));
  const path = telemetryPath(directory);
  try {
    const worker = agentWorker({ name: "coordinator", project: "kxmd" });
    const legacy = { worker: { schema: "kxmd.worker.v1", kind: "agent", driver: "code", name: "coordinator" }, command: "legacy", ok: true, summary: "old event without routing" };
    // A legacy event (pre-routing) reads exactly as before.
    const legacyResult = workerResult(worker, legacy);
    appendTelemetry(path, {
      schema: "kxmd.telemetry.v1",
      recordedAt: "2026-01-01T00:00:00.000Z",
      host: "local",
      target: "project",
      envelope: legacyResult,
    });
    assert.equal(readTelemetry(path).length, 1);
    assert.equal(readRoutingRecords(path).length, 0);

    // A routing-bearing event flows through additively.
    const record = routingRecord();
    const routingResult = workerResult(worker, { command: "fix", ok: true, summary: "done", routing: record });
    appendTelemetry(path, {
      schema: "kxmd.telemetry.v1",
      recordedAt: "2026-01-01T00:01:00.000Z",
      host: "local",
      target: "project",
      envelope: routingResult,
    });
    assert.equal(readTelemetry(path).length, 2);
    const routing = readRoutingRecords(path);
    assert.equal(routing.length, 1);
    assert.equal(routing[0]?.routing.behavioralSha256, record.behavioralSha256);
    assert.equal(JSON.stringify(routing).includes("raw prompt"), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("kxmd routing report aggregates telemetry by behavioral configuration", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kxmd-routing-cli-"));
  try {
    const logs = join(cwd, "logs");
    const path = telemetryPath(logs);
    const worker = agentWorker({ name: "coordinator", project: "kxmd" });
    const champion = behavioralConfigHash(config());
    const challenger = behavioralConfigHash(config({ requestedModel: "claude/sonnet-4" }));
    for (const [hash, outcome, cost] of [
      [champion, "accepted", 0.1],
      [champion, "accepted", 0.15],
      [challenger, "failed", 0.4],
    ] as const) {
      appendTelemetry(path, {
        schema: "kxmd.telemetry.v1",
        recordedAt: "2026-01-01T00:00:00.000Z",
        host: "local",
        target: "project",
        envelope: workerResult(worker, {
          command: "fix",
          ok: outcome === "accepted",
          summary: "done",
          outcome: outcome === "accepted" ? ("passed" as const) : ("failed" as const),
          routing: parseRoutingRecord({
            schema: ROUTING_RECORD_SCHEMA,
            behavioralHashVersion: 1,
            behavioralSha256: hash,
            finalOutcome: outcome,
            costUsd: cost,
          }),
        }),
      });
    }
    assert.match(readFileSync(path, "utf8"), /behavioralSha256/);

    const { runCli } = await import("../../plugins/kxmd/src/cli.ts");
    let stdout = "";
    const io = {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: () => undefined,
    };
    const exit = await runCli(["--json", "routing", "report", "--file", path], {}, io, cwd);
    assert.equal(exit, 0);
    const report = JSON.parse(stdout) as { configurations: Array<{ behavioralSha256: string; runs: number; verifiedCompletions: number }> };
    assert.equal(report.configurations.length, 2);
    const championRow = report.configurations.find((row) => row.behavioralSha256 === champion)!;
    assert.equal(championRow.runs, 2);
    assert.equal(championRow.verifiedCompletions, 2);

    // Also verify report object is present in JSON output
    const jsonOutput = JSON.parse(stdout) as { report: { schema: string; totalAttempts: number; rows: any[] } };
    assert.equal(jsonOutput.report.schema, "kxmd.routing-report.v1");
    assert.equal(jsonOutput.report.totalAttempts, 3);
    assert.ok(jsonOutput.report.rows.length > 0);

    // Run in text mode to verify table formatting
    let textStdout = "";
    const textIo = {
      stdout: (text: string) => {
        textStdout += text;
      },
      stderr: () => undefined,
    };
    const textExit = await runCli(["routing", "report", "--file", path], {}, textIo, cwd);
    assert.equal(textExit, 0);
    assert.ok(textStdout.includes("Routing Telemetry Report"));
    assert.ok(textStdout.includes("Harness"));
    assert.ok(textStdout.includes("Model"));
    assert.ok(textStdout.includes("Pass%"));
    assert.equal(textStdout.includes("Loop value by stage"), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

const LOOP_HASH = "ab".repeat(32);

function loopRecord(overrides: Record<string, unknown> = {}): RoutingRecordV2 {
  return parseRoutingRecordV2({
    schema: "kxmd.routing-record.v2",
    recordedAt: "2026-09-01T00:00:00.000Z",
    project: "kxmd",
    runId: "run_loop",
    stepId: "writer",
    assignmentId: "asg_loop",
    attemptId: "att_loop",
    harness: "grok",
    provider: "xai",
    requestedModel: "grok-4.7",
    effectiveModel: "grok-4.7",
    behavioralSha256: LOOP_HASH,
    latencyMs: 1000,
    costBasis: "metered",
    costUsd: 0.1,
    retries: 0,
    ...overrides,
  });
}

test("loop value reads rework edges from record linkage and leaves older records unknown", () => {
  const records = [
    loopRecord({ attemptId: "att_writer_1", recordedAt: "2026-09-01T00:00:00.000Z", latencyMs: 500, costUsd: 0.05, finalOutcome: "accepted" }),
    loopRecord({
      attemptId: "att_writer_2",
      recordedAt: "2026-09-01T00:01:00.000Z",
      retries: 1,
      latencyMs: 1000,
      costUsd: 0.1,
      transitionFrom: "reviewer-arch",
      transitionOutcome: "failed",
    }),
    loopRecord({
      attemptId: "att_review",
      stepId: "reviewer-arch",
      recordedAt: "2026-09-01T00:01:30.000Z",
      retries: 0,
      latencyMs: 200,
      costUsd: 0.02,
      transitionFrom: "writer",
      transitionOutcome: "passed",
    }),
    loopRecord({
      attemptId: "att_writer_3",
      recordedAt: "2026-09-01T00:02:00.000Z",
      retries: 2,
      latencyMs: 3000,
      costUsd: 0.2,
      transitionFrom: "reviewer-arch",
      transitionOutcome: "failed",
    }),
    loopRecord({
      attemptId: "att_verify",
      stepId: "verify",
      recordedAt: "2026-09-01T00:03:00.000Z",
      retries: 0,
      latencyMs: 100,
      costUsd: 0.01,
      verifierOutcome: "passed",
    }),
    loopRecord({
      attemptId: "att_old",
      runId: "run_old",
      recordedAt: "2026-08-01T00:00:00.000Z",
      finalOutcome: "reworked",
      latencyMs: 800,
      costUsd: 0.5,
    }),
  ];

  const omitted = generateRoutingReport(records, { now: () => "2026-09-02T00:00:00.000Z" });
  assert.equal(omitted.loopValue, undefined);
  assert.equal(omitted.totalAttempts, records.length);

  const report = generateRoutingReport(records, { byStage: true, now: () => "2026-09-02T00:00:00.000Z" });
  const edge = report.loopValue?.edges.find((row) => row.id === "reviewer-arch->writer");
  assert.ok(edge);
  assert.equal(edge.transitions, 2);
  assert.equal(edge.verifyPassCount, 1);
  assert.equal(edge.verifyUnknownCount, 0);
  assert.equal(edge.verifyPassFraction, 0.5);
  assert.equal(edge.medianAddedLatencyMs, 2000);
  assert.equal(edge.addedCostUsd, 0.3);
  assert.equal(edge.missingCostCount, 0);
  assert.equal(report.loopValue?.edges.some((row) => row.id === "writer->reviewer-arch"), false);

  const stage = report.loopValue?.stages.find((row) => row.id === "reviewer-arch");
  assert.equal(stage?.transitions, 2);
  assert.equal(stage?.toStage, "writer");
  assert.equal(stage?.verifyPassFraction, 0.5);

  const unknown = report.loopValue?.edges.find((row) => row.id === "unknown");
  assert.equal(unknown?.fromStage, "unknown");
  assert.equal(unknown?.transitions, 1);
  assert.equal(unknown?.verifyPassFraction, null);
  assert.equal(unknown?.medianAddedLatencyMs, null);
  assert.equal(unknown?.addedCostUsd, null);
  assert.equal(unknown?.missingCostCount, 1);

  const text = formatRoutingReport(report);
  assert.match(text, /Loop value by stage/);
  assert.match(text, /reviewer-arch->writer/);
  assert.match(text, /50\.0%/);
  assert.match(text, /\$0\.3000/);
});

test("loop value nulls added cost when a next attempt has no metered cost", () => {
  const records = [
    loopRecord({
      runId: "run_cost",
      attemptId: "att_cost",
      stepId: "writer",
      recordedAt: "2026-09-01T00:04:00.000Z",
      latencyMs: 4000,
      costBasis: "unknown",
      costUsd: null,
      finalOutcome: "failed",
      transitionFrom: "verify",
      transitionOutcome: "implementation-failure",
    }),
  ];
  const loop = buildLoopValue(records);
  const edge = loop.edges.find((row) => row.id === "verify->writer");
  assert.equal(edge?.transitions, 1);
  assert.equal(edge?.verifyPassFraction, 0);
  assert.equal(edge?.medianAddedLatencyMs, 4000);
  assert.equal(edge?.addedCostUsd, null);
  assert.equal(edge?.missingCostCount, 1);
});

test("loop value joins step.transitioned events to the next attempt", () => {
  const records = [
    loopRecord({ runId: "run_events", attemptId: "att_w1", eventSequence: 20, latencyMs: 1000, costUsd: 0.2, retries: 1 }),
    loopRecord({ runId: "run_events", attemptId: "att_arch", stepId: "reviewer-arch", eventSequence: 40, latencyMs: 100, costUsd: 0.05, retries: 1 }),
    loopRecord({ runId: "run_events", attemptId: "att_w2", eventSequence: 60, latencyMs: 2000, costUsd: 0.4, retries: 2 }),
    loopRecord({
      runId: "run_events",
      attemptId: "att_verify_evt",
      stepId: "verify",
      eventSequence: 70,
      latencyMs: 50,
      costUsd: 0.01,
      retries: 0,
      verifierOutcome: "passed",
    }),
  ];
  const report = generateRoutingReport(records, {
    byStage: true,
    now: () => "2026-09-02T00:00:00.000Z",
    runTerminals: [{ runId: "run_events", status: "completed", sequence: 90 }],
    stageTransitions: [
      { runId: "run_events", fromStage: "reviewer-arch", toStage: "writer", outcome: "failed", sequence: 10 },
      { runId: "run_events", fromStage: "writer", toStage: "reviewer-arch", outcome: "passed", sequence: 30 },
      { runId: "run_events", fromStage: "reviewer-cli", toStage: "writer", outcome: "failed", sequence: 50 },
      { runId: "run_events", fromStage: "verify", outcome: "passed", terminalStatus: "completed", sequence: 80 },
    ],
  });
  const edges = report.loopValue?.edges ?? [];
  assert.deepEqual(edges.map((row) => row.id), ["reviewer-arch->writer", "reviewer-cli->writer"]);
  const first = edges[0]!;
  assert.equal(first.verifyPassFraction, 0);
  assert.equal(first.medianAddedLatencyMs, 1000);
  assert.equal(first.addedCostUsd, 0.2);
  const second = edges[1]!;
  assert.equal(second.verifyPassFraction, 1);
  assert.equal(second.medianAddedLatencyMs, 2000);
  assert.equal(second.addedCostUsd, 0.4);
  assert.equal(report.rows.length > 0, true);
});

test("transition link keeps the latest step.transitioned into the attempt", () => {
  const link = transitionLinkFromPayloads([
    { eventType: "step.entered", payload: { toStepId: "writer" } },
    { eventType: "step.transitioned", payload: { fromStepId: "reviewer-cli", toStepId: "writer", outcome: "failed" } },
    { eventType: "step.transitioned", payload: { fromStepId: "writer", toStepId: "reviewer-arch", outcome: "passed" } },
    { eventType: "step.transitioned", payload: { fromStepId: "reviewer-arch", toStepId: "writer", outcome: "failed" } },
  ], "writer");
  assert.deepEqual(link, { transitionFrom: "reviewer-arch", transitionOutcome: "failed" });
  assert.equal(transitionLinkFromPayloads([], "writer"), undefined);
  const parsed = loopRecord({ transitionFrom: " reviewer-arch ", transitionOutcome: "failed" });
  assert.equal(parsed.transitionFrom, "reviewer-arch");
  assert.equal(parsed.transitionOutcome, "failed");
  assert.equal(loopRecord({}).transitionFrom, undefined);
});

test("kxmd routing report --by-stage prints loop value and includes it in JSON", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kxmd-routing-stage-"));
  try {
    const logs = join(cwd, "logs");
    mkdirSync(logs, { recursive: true });
    const path = telemetryPath(logs);
    const lines = [
      loopRecord({
        attemptId: "att_back",
        recordedAt: "2026-09-01T00:01:00.000Z",
        retries: 1,
        latencyMs: 1500,
        costUsd: 0.25,
        transitionFrom: "reviewer-cli",
        transitionOutcome: "failed",
      }),
      loopRecord({
        attemptId: "att_pass",
        stepId: "verify",
        recordedAt: "2026-09-01T00:02:00.000Z",
        retries: 0,
        latencyMs: 80,
        costUsd: 0.01,
        verifierOutcome: "passed",
      }),
    ];
    writeFileSync(path, `${lines.map((record) => JSON.stringify(record)).join("\n")}\n`);
    const { runCli } = await import("../../plugins/kxmd/src/cli.ts");
    let stdout = "";
    const exit = await runCli(["--json", "routing", "report", "--by-stage", "--file", path], {}, {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: () => undefined,
    }, cwd);
    assert.equal(exit, 0);
    const body = JSON.parse(stdout) as { report: { loopValue?: { edges: Array<{ id: string; verifyPassFraction: number | null; addedCostUsd: number | null }> } } };
    const edge = body.report.loopValue?.edges.find((row) => row.id === "reviewer-cli->writer");
    assert.equal(edge?.verifyPassFraction, 1);
    assert.equal(edge?.addedCostUsd, 0.25);

    let text = "";
    const textExit = await runCli(["routing", "report", "--by-stage", "--file", path], {}, {
      stdout: (chunk: string) => {
        text += chunk;
      },
      stderr: () => undefined,
    }, cwd);
    assert.equal(textExit, 0);
    assert.match(text, /Loop value by rework edge/);
    assert.match(text, /reviewer-cli->writer/);
    assert.match(text, /100\.0%/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

