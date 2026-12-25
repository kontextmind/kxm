import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildRetrospective, exportRuntimeEpisodes, readRuntimeRunRetrospectives, renderRetrospectiveMarkdown, writeRetrospective } from "../../plugins/kxmd/src/retrospective.ts";
import { KxmdRunEventStore } from "../../plugins/kxmd/src/runtime-store.ts";
import { kxmdProjectRunEventsPath } from "../../plugins/kxmd/src/runtime-paths.ts";
import type { WorkflowJournalEntry, WorkflowRun } from "../../plugins/kxmd/src/workflow.ts";

function sample(runStatus: WorkflowRun["status"] = "failed"): { run: WorkflowRun; journal: WorkflowJournalEntry[] } {
  const run: WorkflowRun = {
    id: "run_fixture",
    definitionId: "kxmd-v04",
    source: "generic",
    deliveryId: "d1",
    payloadHash: "abc",
    project: "demo",
    targetAgentId: "agt_1",
    targetAgentName: "coordinator",
    messageId: "msg_1",
    status: runStatus,
    stages: [{
      id: "research",
      label: "Research",
      instructions: "research",
      requiredEvidence: ["a"],
      maxAttempts: 3,
      area: "workflow",
      status: "in_progress",
      attempts: 0,
      evidence: [],
    }],
    createdAt: "2026-08-26T00:00:00.000Z",
    updatedAt: "2026-08-26T00:00:00.000Z",
  };
  const journal: WorkflowJournalEntry[] = [
    {
      id: "journal_1",
      runId: run.id,
      agentId: "agt_1",
      category: "decision",
      area: "implementation",
      severity: "info",
      summary: "Use command-first CLI",
      evidence: ["class:unknown"],
      relatedEntryIds: [],
      createdAt: "2026-08-26T00:00:01.000Z",
    },
    {
      id: "journal_2",
      runId: run.id,
      agentId: "agt_1",
      category: "contradiction",
      area: "workflow",
      severity: "warning",
      summary: "Peers mapped issues differently",
      evidence: ["class:unknown"],
      relatedEntryIds: [],
      createdAt: "2026-08-26T00:00:02.000Z",
    },
    {
      id: "journal_3",
      runId: run.id,
      agentId: "agt_1",
      category: "error",
      area: "harness",
      severity: "error",
      summary: "Tool bash failed: command_not_found token=sk-abcdefghijkl",
      evidence: ["class:command_not_found", "tool:bash"],
      relatedEntryIds: [],
      createdAt: "2026-08-26T00:00:03.000Z",
    },
  ];
  return { run, journal };
}

test("retrospective export is deterministic, redacted, and review-gated", () => {
  const directory = mkdtempSync(join(tmpdir(), "pi-mesh-retro-"));
  try {
    const { run, journal } = sample();
    const first = buildRetrospective(run, journal, "2026-08-26T00:00:00.000Z");
    const second = buildRetrospective(run, journal, "2026-08-26T00:00:00.000Z");
    assert.deepEqual(first, second);
    assert.equal(first.reviewDecision, "proposed");
    assert.equal(first.openContradictions.length, 1);
    assert.ok(first.recurringErrorClasses.some((entry) => entry.class === "command_not_found" && entry.count === 1));
    // Only error entries count toward recurring error classes.
    assert.deepEqual(first.recurringErrorClasses, [{ class: "command_not_found", count: 1 }]);
    // Proposed improvements are ranked error and lesson signals.
    assert.equal(first.proposedImprovements.length, 1);
    assert.ok(first.proposedImprovements[0]!.successMeasure.includes("error|class:command_not_found"));
    assert.doesNotMatch(JSON.stringify(first), /sk-abcdefghijkl/);
    const markdown = renderRetrospectiveMarkdown(first);
    assert.match(markdown, /Review decision: proposed/);
    assert.match(markdown, /not policy/);
    const written = writeRetrospective(directory, first);
    assert.equal(JSON.parse(readFileSync(written.jsonPath, "utf8")).runId, "run_fixture");
    assert.match(readFileSync(written.mdPath, "utf8"), /run_fixture/);
    writeRetrospective(directory, first);
    assert.equal(JSON.parse(readFileSync(written.jsonPath, "utf8")).schema, "pi-mesh.retrospective.v1");
    assert.equal(first.evidenceAudit, undefined);
    assert.equal(first.degradedStageIds, undefined);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("retrospective adds metadata-only peer provenance and explicit degradation audit", () => {
  const { run, journal } = sample("completed");
  const stage = run.stages[0]!;
  stage.status = "passed";
  stage.attempts = 1;
  stage.degraded = true;
  stage.degradedRequirements = ["Peer Review"];
  stage.resolvedEvidencePolicies = {
    "peer review": {
      kind: "peer-reply",
      minProducers: 2,
      eligibleProducers: [
        { id: "agt_peer_b", name: "reviewer-b" },
        { id: "agt_peer_a", name: "reviewer-a" },
      ],
      acceptedStatuses: ["replied"],
      degradation: { minProducers: 1 },
    },
  };
  stage.verifiedEvidence = {
    "peer review": [{
      schema: "pi-mesh.verified-peer-evidence.v1",
      messageId: "msg_peer_a",
      producerId: "agt_peer_a",
      producerName: "reviewer-a",
      context: {
        schema: "pi-mesh.workflow-message-context.v1",
        runId: run.id,
        stageId: stage.id,
        requirementKey: "peer review",
        attempt: 1,
      },
      status: "replied",
      requestSha256: "a".repeat(64),
      replySha256: "b".repeat(64),
      createdAt: "2026-08-26T00:00:01.000Z",
      replyCreatedAt: "2026-08-26T00:00:02.000Z",
      repliedAt: "2026-08-26T00:00:03.000Z",
      verifiedAt: "2026-08-26T00:00:04.000Z",
      // Deliberately simulate an unexpected persisted field. The export must
      // allowlist metadata instead of spreading source objects.
      ...({ promptBody: "never export me", replyBody: "never export me either" } as object),
    }],
  };
  stage.degradationApprovals = [{
    schema: "pi-mesh.workflow-degradation-approval.v1",
    id: "deg_1",
    requirementKey: "peer review",
    attempt: 1,
    policyMinProducers: 2,
    approvedMinProducers: 1,
    approvedBy: "kxmd-admin",
    reason: "Provider outage\n## forged heading token=sk-abcdefghijkl",
    approvedAt: "2026-08-26T00:00:00.500Z",
  }];

  const retrospective = buildRetrospective(run, journal, "2026-08-26T00:01:00.000Z");
  assert.equal(retrospective.schema, "pi-mesh.retrospective.v1");
  assert.deepEqual(retrospective.degradedStageIds, ["research"]);
  assert.equal(retrospective.evidenceAudit?.length, 1);
  const audit = retrospective.evidenceAudit![0]!;
  assert.equal(audit.requirementKey, "peer review");
  assert.equal(audit.attempt, 1);
  assert.equal(audit.policy.minProducers, 2);
  assert.equal(audit.policy.effectiveMinProducers, 1);
  assert.deepEqual(audit.eligibleProducers.map((producer) => producer.id), ["agt_peer_a", "agt_peer_b"]);
  assert.deepEqual(audit.verifiedProducerIds, ["agt_peer_a"]);
  assert.equal(audit.verifiedMessages[0]!.context.attempt, 1);
  assert.equal(audit.verifiedMessages[0]!.hashes.replySha256, "b".repeat(64));
  assert.equal(audit.degraded, true);
  assert.equal(audit.degradationApprovals[0]!.approvedBy, "kxmd-admin");
  assert.doesNotMatch(audit.degradationApprovals[0]!.reason, /\n|sk-abcdefghijkl/);

  const serialized = JSON.stringify(retrospective);
  assert.doesNotMatch(serialized, /never export me/);
  assert.doesNotMatch(serialized, /sk-abcdefghijkl/);
  assert.doesNotMatch(serialized, /promptBody|replyBody/);
  const markdown = renderRetrospectiveMarkdown(retrospective);
  assert.match(markdown, /Peer-evidence audit/);
  assert.match(markdown, /immutable provenance metadata and content hashes only/);
  assert.match(markdown, /2 -> 1 producers/);
  assert.doesNotMatch(markdown, /sk-abcdefghijkl|never export me|\n## forged heading/);
});

test("retrospective quorum summary excludes verified producers from earlier attempts", () => {
  const { run, journal } = sample("completed");
  const stage = run.stages[0]!;
  stage.status = "passed";
  stage.attempts = 2;
  stage.resolvedEvidencePolicies = {
    review: {
      kind: "peer-reply",
      minProducers: 2,
      eligibleProducers: [
        { id: "agt_a", name: "reviewer-a" },
        { id: "agt_b", name: "reviewer-b" },
        { id: "agt_c", name: "reviewer-c" },
      ],
      acceptedStatuses: ["replied"],
    },
  };
  const snapshot = (messageId: string, producerId: string, attempt: number) => ({
    schema: "pi-mesh.verified-peer-evidence.v1" as const,
    messageId,
    producerId,
    producerName: `reviewer-${producerId.slice(-1)}`,
    context: {
      schema: "pi-mesh.workflow-message-context.v1" as const,
      runId: run.id,
      stageId: stage.id,
      requirementKey: "review",
      attempt,
    },
    status: "replied" as const,
    requestSha256: "a".repeat(64),
    replySha256: "b".repeat(64),
    createdAt: "2026-08-26T00:00:01.000Z",
    replyCreatedAt: "2026-08-26T00:00:02.000Z",
    repliedAt: "2026-08-26T00:00:03.000Z",
    verifiedAt: "2026-08-26T00:00:04.000Z",
  });
  stage.verifiedEvidence = {
    review: [
      snapshot("msg_attempt_1_a", "agt_a", 1),
      snapshot("msg_attempt_2_b", "agt_b", 2),
      snapshot("msg_attempt_2_c", "agt_c", 2),
    ],
  };

  const audit = buildRetrospective(run, journal, "2026-08-26T00:01:00.000Z").evidenceAudit![0]!;
  assert.equal(audit.attempt, 2);
  assert.deepEqual(audit.verifiedProducerIds, ["agt_b", "agt_c"]);
  assert.deepEqual(audit.verifiedMessages.map((message) => message.messageId), [
    "msg_attempt_2_b",
    "msg_attempt_2_c",
  ]);
  assert.ok(!audit.verifiedProducerIds.includes("agt_a"));
  assert.ok(!audit.verifiedMessages.some((message) => message.messageId === "msg_attempt_1_a"));
});

test("readRuntimeRunRetrospectives and exportRuntimeEpisodes derive episodes read-only from run-events.db", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-rt-episode-"));
  const stateHome = mkdtempSync(join(tmpdir(), "kxmd-rt-episode-state-"));
  try {
    const env = { KXMD_STATE_HOME: stateHome };
    const eventsPath = kxmdProjectRunEventsPath(root, env);
    mkdirSync(join(eventsPath, ".."), { recursive: true });
    const store = new KxmdRunEventStore(eventsPath);
    const ts = "2026-12-24T12:00:00.000Z";
    const runId = "run_runtime_episode_1";
    const sha = `sha256:${"a".repeat(64)}`;
    store.transaction(() => {
      store.insertRun({
        runId,
        projectId: "prj_demo001",
        homeRuntimeId: "rt_demo001",
        workflowId: "default",
        promptSha256: sha,
        status: "failed",
        configRevision: sha,
        memoryRevision: "mem_demo001",
        executorPolicyRevision: sha,
        toolPolicyRevision: sha,
        createdAt: ts,
        updatedAt: ts,
      });
      const base = {
        schema: "kxmd.run-event.v1" as const,
        runId,
        projectId: "prj_demo001",
        homeRuntimeId: "rt_demo001",
        occurredAt: ts,
        recordedAt: ts,
        monotonicNs: "1",
        configRevision: sha,
        memoryRevision: "mem_demo001",
        executorPolicyRevision: sha,
        toolPolicyRevision: sha,
      };
      store.appendEvent({ ...base, eventId: "evt_demo001", sequence: 1, eventType: "step.entered", payload: { stepId: "implement", stepAttempt: 1, status: "pending" } });
      store.appendEvent({
        ...base,
        eventId: "evt_demo002",
        sequence: 2,
        monotonicNs: "2",
        eventType: "routing.attempt.recorded",
        payload: {
          routing: {
            schema: "kxmd.routing-record.v2",
            recordedAt: ts,
            project: "demo",
            runId,
            stepId: "implement",
            assignmentId: "asg_demo001",
            attemptId: "att_demo001",
            harness: "opencode",
            provider: "openrouter",
            requestedModel: "openrouter/qwen/qwen3.7-plus",
            effectiveModel: "openrouter/qwen/qwen3.7-plus",
            behavioralSha256: sha,
            tokensIn: 1200,
            tokensOut: 300,
            latencyMs: 420,
            costBasis: "unknown",
            costUsd: null,
            retries: 0,
            providerMetadata: { listCostUsd: 0.0042 },
            finalOutcome: "failed",
          },
        },
      });
      store.appendEvent({
        ...base,
        eventId: "evt_demo003",
        sequence: 3,
        monotonicNs: "3",
        eventType: "routing.route_switched",
        payload: {
          attemptId: "att_demo001",
          stepId: "implement",
          routeSwitch: {
            from: "codex-gpt",
            to: "opencode-qwen",
            reason: "quota_below_reserve",
            effort: "medium",
          },
        },
      });
      store.appendEvent({
        ...base,
        eventId: "evt_demo004",
        sequence: 4,
        monotonicNs: "4",
        eventType: "run.status_changed",
        payload: { status: "failed", reason: "budget_estimated_cost", stepId: "implement" },
      });
    });
    store.close();

    const derived = readRuntimeRunRetrospectives(eventsPath, runId, ts);
    assert.equal(derived.length, 1);
    assert.equal(derived[0]!.episode.schema, "kxmd.runtime-episode.v1");
    assert.equal(derived[0]!.episode.usage.tokensIn, 1200);
    assert.equal(derived[0]!.episode.usage.estimatedListCostUsd, 0.0042);
    assert.equal(derived[0]!.episode.failureReason, "budget_estimated_cost");
    assert.equal(derived[0]!.episode.routeSwitches.length, 1);
    assert.equal(derived[0]!.retrospective.schema, "pi-mesh.retrospective.v1");

    const written = exportRuntimeEpisodes(root, { env, writeAssets: true });
    assert.equal(written.episodesWritten.length, 1);
    assert.equal(written.retrospectivesWritten.length, 1);
    assert.equal(existsSync(join(root, ".kxmd", "episodes", `${runId}.json`)), true);
    assert.equal(existsSync(join(root, ".kxmd", "assets", "retrospectives", `${runId}.json`)), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(stateHome, { recursive: true, force: true });
  }
});
