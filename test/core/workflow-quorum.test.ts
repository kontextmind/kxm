import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalWorkflowDefinitionJson,
  evaluatePeerReplyOutcome,
  parseWorkflowDefinitions,
  verifyWorkflowEvidenceReferences,
  workflowDefinitionHash,
  type WorkflowRun,
  type WorkflowStageState,
} from "../../plugins/kxmd/src/workflow.ts";
import type { MessageRecord } from "../../plugins/kxmd/src/protocol.ts";

function definitionWithPolicy(policy: Record<string, unknown>, target = "grok"): string {
  return JSON.stringify([{
    id: "quorum-test",
    source: "generic",
    project: "payk12",
    target,
    secret: "a-long-webhook-secret",
    promptTemplate: "Review {{task.summary}}",
    stages: [{
      id: "review",
      label: "Review",
      instructions: "Critics review.",
      requiredEvidence: ["independent critic reviews"],
      evidencePolicies: { "independent critic reviews": policy },
      maxAttempts: 3,
    }],
  }]);
}

test("parse rejects the workflow target inside eligibleAgents", () => {
  assert.throws(
    () => parseWorkflowDefinitions(definitionWithPolicy({
      kind: "peer-reply",
      minProducers: 3,
      eligibleAgents: ["fable", "gpt-sol", "kimi", "grok"],
    })),
    /must not include the workflow target grok/,
  );
  // Case-insensitive: a differently cased target is still the target.
  assert.throws(
    () => parseWorkflowDefinitions(definitionWithPolicy({
      kind: "peer-reply",
      minProducers: 1,
      eligibleAgents: ["GROK", "fable"],
    })),
    /must not include the workflow target/,
  );
});

test("parse rejects minProducers beyond the eligible pool", () => {
  assert.throws(
    () => parseWorkflowDefinitions(definitionWithPolicy({
      kind: "peer-reply",
      minProducers: 4,
      eligibleAgents: ["fable", "gpt-sol", "kimi"],
    })),
    /minProducers exceeds eligibleAgents/,
  );
});

test("degradation floor below 2 parses but emits a warning", () => {
  const warnings: string[] = [];
  const [definition] = parseWorkflowDefinitions(
    definitionWithPolicy({
      kind: "peer-reply",
      minProducers: 3,
      eligibleAgents: ["fable", "gpt-sol", "kimi"],
      degradation: { minProducers: 1 },
    }),
    process.env,
    (message) => warnings.push(message),
  );
  assert.equal(definition!.stages[0]!.evidencePolicies!["independent critic reviews"]!.degradation!.minProducers, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /degradation\.minProducers is 1 \(< 2\)/);
  assert.match(warnings[0]!, /quorum-test/);
});

test("degradation floor of 2 or more emits no warning; no callback still parses", () => {
  const warnings: string[] = [];
  parseWorkflowDefinitions(
    definitionWithPolicy({
      kind: "peer-reply",
      minProducers: 3,
      eligibleAgents: ["fable", "gpt-sol", "kimi"],
      degradation: { minProducers: 2 },
    }),
    process.env,
    (message) => warnings.push(message),
  );
  assert.equal(warnings.length, 0);

  // Callers that pass no callback keep working; the warning is dropped.
  const [silent] = parseWorkflowDefinitions(definitionWithPolicy({
    kind: "peer-reply",
    minProducers: 2,
    eligibleAgents: ["fable", "kimi"],
    degradation: { minProducers: 1 },
  }));
  assert.equal(silent!.stages[0]!.evidencePolicies!["independent critic reviews"]!.minProducers, 2);
});

test("workflowDefinitionHash is semantic: stable across key order, sensitive to content", () => {
  const first = parseWorkflowDefinitions(definitionWithPolicy({
    kind: "peer-reply",
    minProducers: 3,
    eligibleAgents: ["fable", "gpt-sol", "kimi"],
  }))[0]!;

  // Same definition, keys written in a different order in the source JSON.
  const reordered = JSON.stringify([{
    stages: [{
      evidencePolicies: { "independent critic reviews": {
        eligibleAgents: ["fable", "gpt-sol", "kimi"],
        minProducers: 3,
        kind: "peer-reply",
      } },
      maxAttempts: 3,
      requiredEvidence: ["independent critic reviews"],
      instructions: "Critics review.",
      label: "Review",
      id: "review",
    }],
    promptTemplate: "Review {{task.summary}}",
    secret: "a-long-webhook-secret",
    target: "grok",
    project: "payk12",
    source: "generic",
    id: "quorum-test",
  }]);
  const second = parseWorkflowDefinitions(reordered)[0]!;

  const hash = workflowDefinitionHash(first);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(workflowDefinitionHash(second), hash);

  const rotated = {
    ...first,
    secret: "rotated-webhook-secret-value",
    signalSecret: "rotated-signal-secret-value",
  };
  assert.equal(workflowDefinitionHash(rotated), hash, "credential rotation must not create definition drift");
  const canonical = canonicalWorkflowDefinitionJson(rotated);
  assert.doesNotMatch(canonical, /rotated-webhook-secret-value|rotated-signal-secret-value/);
  assert.doesNotMatch(canonical, /"secret"|"signalSecret"/);

  const changed = parseWorkflowDefinitions(definitionWithPolicy({
    kind: "peer-reply",
    minProducers: 2,
    eligibleAgents: ["fable", "gpt-sol", "kimi"],
  }))[0]!;
  assert.notEqual(workflowDefinitionHash(changed), hash);
});

function buildQuorumFixture(replyContent: string): { run: WorkflowRun; stage: WorkflowStageState; msg: MessageRecord } {
  const stage: WorkflowStageState = {
    id: "review",
    label: "Review",
    instructions: "Critics review.",
    requiredEvidence: ["independent critic reviews"],
    resolvedEvidencePolicies: {
      "independent critic reviews": {
        kind: "peer-reply",
        minProducers: 1,
        eligibleProducers: [{ id: "agent_critic", name: "critic-arch" }],
        acceptedStatuses: ["replied"],
      },
    },
    status: "in_progress",
    attempts: 0,
    maxAttempts: 3,
    evidence: {},
    verifiedEvidence: {},
  };
  const run: WorkflowRun = {
    id: "run_quorum_1",
    definitionId: "quorum-test",
    project: "demo",
    source: "generic",
    deliveryId: "deliv_1",
    payloadHash: "0".repeat(64),
    messageId: "msg_start_1",
    targetAgentId: "agent_coord",
    targetAgentName: "coordinator",
    status: "running",
    currentStage: "review",
    stages: [stage],
    createdAt: "2026-12-24T12:00:00.000Z",
    updatedAt: "2026-12-24T12:00:00.000Z",
  };
  const msg: MessageRecord = {
    id: "msg_critic_1",
    project: "demo",
    from: "agent_coord",
    fromName: "coordinator",
    to: "agent_critic",
    toName: "critic-arch",
    content: "Please review changes.",
    delivery: "followUp",
    hops: 0,
    maxHops: 3,
    correlationId: "run_quorum_1",
    workflowRunId: "run_quorum_1",
    workflowContext: {
      schema: "pi-mesh.workflow-message-context.v1",
      runId: "run_quorum_1",
      stageId: "review",
      requirementKey: "independent critic reviews",
      attempt: 1,
    },
    createdAt: "2026-12-24T12:00:01.000Z",
    expiresAt: "2026-12-24T13:00:01.000Z",
    deliveredAt: "2026-12-24T12:00:02.000Z",
    repliedAt: "2026-12-24T12:00:05.000Z",
    status: "replied",
    reply: {
      content: replyContent,
      createdAt: "2026-12-24T12:00:04.000Z",
    },
  };
  return { run, stage, msg };
}

test("verifyWorkflowEvidenceReferences rejects non-passing structured peer receipts", () => {
  const failingReplies = [
    JSON.stringify({ schema: "kxmd.terminal-receipt.v1", status: "rejected", seat: "critic-arch", runId: "run_quorum_1", stageId: "review" }),
    JSON.stringify({ schema: "kxmd.terminal-receipt.v1", status: "error", seat: "critic-arch", runId: "run_quorum_1", stageId: "review" }),
    JSON.stringify({ ok: false, summary: "gate failed" }),
    "Review complete:\n```json\n{\"verdict\": \"FAIL\"}\n```",
  ];
  for (const content of failingReplies) {
    assert.equal(evaluatePeerReplyOutcome(content).passed, false, `expected failure for ${content}`);
    const { run, stage, msg } = buildQuorumFixture(content);
    assert.throws(
      () => verifyWorkflowEvidenceReferences(
        run,
        stage,
        { "independent critic reviews": { messageIds: [msg.id] } },
        { getMessage: (id) => (id === msg.id ? msg : undefined) },
        "2026-12-24T12:00:06.000Z",
      ),
      /workflow_peer_evidence_failed|non-passing structured status/,
    );
  }
});

test("verifyWorkflowEvidenceReferences accepts passing structured receipts and plain-text replies", () => {
  const passingReplies = [
    JSON.stringify({ schema: "kxmd.terminal-receipt.v1", status: "accepted", seat: "critic-arch", runId: "run_quorum_1", stageId: "review" }),
    JSON.stringify({ ok: true, status: "passed" }),
    "LGTM — tests and architecture invariants look good.",
  ];
  for (const content of passingReplies) {
    assert.equal(evaluatePeerReplyOutcome(content).passed, true);
    const { run, stage, msg } = buildQuorumFixture(content);
    const verified = verifyWorkflowEvidenceReferences(
      run,
      stage,
      { "independent critic reviews": { messageIds: [msg.id] } },
      { getMessage: (id) => (id === msg.id ? msg : undefined) },
      "2026-12-24T12:00:06.000Z",
    );
    assert.equal(verified["independent critic reviews"]?.length, 1);
    assert.equal(verified["independent critic reviews"]?.[0]?.producerId, "agent_critic");
  }
});
