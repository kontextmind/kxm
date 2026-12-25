import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { removeTempDir } from "../helpers.ts";
import { engineProject } from "../helpers/project.ts";
import { loadKxmdProject, parseRestrictedYaml, validateRunEvent } from "../../plugins/kxmd/src/project-config.ts";
import { compileKxmdWorkflow } from "../../plugins/kxmd/src/engine-compile.ts";
import { setRouteState, updateRouteState } from "../../plugins/kxmd/src/routes.ts";
import { FOLD_PANEL_BOUND, foldKxmdRunState, kxmdJoinAll } from "../../plugins/kxmd/src/engine-fold.ts";
import {
  hashKxmdRunPlanEnvelope,
  loadKxmdRunPlanEnvelope,
  parseKxmdRunPlanEnvelope,
} from "../../plugins/kxmd/src/engine-plan.ts";
import {
  KxmdRunScheduler,
  createKxmdSimulatedProducer,
  driveKxmdRun,
  pinKxmdCompiledPlan,
  registerTrustedProducer,
  rehydrateKxmdCompiledPlan,
  startKxmdRun,
  stepKxmdRun,
  verifyKxmdAttemptCapability,
  kxmdPanelDispatchSeams,
  kxmdLiveRunPrerequisites,
  type KxmdProducer,
  type KxmdProducerRequest,
} from "../../plugins/kxmd/src/engine.ts";
import { contextRoleForAgent } from "../../plugins/kxmd/src/dispatch-context.ts";
import { MEMORY_SCHEMA, formatMemoryRecord } from "../../plugins/kxmd/src/memory.ts";
import { SkillLifecycle } from "../../plugins/kxmd/src/skills.ts";
import {
  admitKxmdRun,
  bindKxmdSchedulerPolicy,
  enqueueKxmdScheduledRun,
  registerKxmdAttemptController,
  releaseKxmdRun,
  unregisterKxmdAttemptController,
  kxmdActiveScheduledRuns,
  kxmdAttemptController,
  kxmdAttemptControllers,
  kxmDriveSession,
  kxmdQueuedScheduledRuns,
} from "../../plugins/kxmd/src/runtime-owner.ts";
import {
  DRIVE_RECEIPT_MAX_BYTES,
  KXMD_DRIVE_RECEIPT_SCHEMA,
  KXMD_EVENT_STORE_SCHEMA_VERSION,
  KXMD_REGISTRY_SCHEMA_VERSION,
  KxmdRunEventStore,
  KxmdRuntimeRegistry,
  hashKxmDriveLog,
  newKxmdEventId,
  verifyKxmDriveReceipt,
  kxmdRuntimePaths,
  type KxmDriveReceipt,
  type KxmdRunEvent,
  type KxmdRunRecord,
} from "../../plugins/kxmd/src/runtime-store.ts";
import {
  acceptKxmdRun,
  cancelKxmdRun,
  closeKxmdRuntimeContext,
  foldStoredKxmdRun,
  kxmdProjectAdmissionLimits,
  openKxmdRuntimeContext,
  readKxmdRunStatus,
  rebuildKxmdRunProjection,
} from "../../plugins/kxmd/src/runtime-service.ts";
import { kxmdCanonicalJson as canonicalJson, type JsonObject, type JsonValue } from "../../plugins/kxmd/src/project-config.ts";
import { createKxmdOneShotProducer } from "../../plugins/kxmd/src/oneshot-producer.ts";
import { oneShotEvidenceRoot, ONESHOT_EVIDENCE_SCHEMA } from "../../plugins/kxmd/src/oneshot-evidence.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtureDir = resolve(repoRoot, "test/fixtures/engine");
const HOME = "rtm_01JENGINE00000000000000000";

function scanForCapability(value: unknown, path: string, hits: string[]): void {
  if (typeof value === "string") {
    if (value.includes("kxmdcap_")) hits.push(path);
    return;
  }
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((entry, index) => scanForCapability(entry, `${path}[${index}]`, hits));
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) scanForCapability(child, `${path}.${key}`, hits);
}

function outcomes(list: string[]) {
  let index = 0;
  return createKxmdSimulatedProducer(async () => {
    const outcome = list[index];
    index += 1;
    assert.ok(outcome, "script ran out of outcomes");
    return { outcome };
  });
}

test("agent-only end to end advances, folds, and matches run_state bytes", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-e2e-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "rework" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed", "failed", "passed", "passed", "passed"]));
      assert.equal(driven.state.status, "completed");
      assert.equal(driven.state.schema, "kxmd.run-state.v2");
      assert.equal(driven.state.stepAttempts.a, 2);
      assert.equal(driven.state.stepAttempts.b, 2);
      assert.equal(driven.state.stepAttempts.c, 1);
      assert.equal(driven.state.transitionsUsed, 5);
      assert.equal(driven.state.edgeTransitions["b:failed"], 1);
      const events = context.eventStore.events(accepted.run.runId, 0, 10_000);
      for (const event of events) validateRunEvent(event, "run-event");
      const statuses = events.filter((event) => event.eventType === "run.status_changed").map((event) => event.payload.status);
      assert.deepEqual(statuses, ["preparing", "running", "completed"]);
      const stored = context.eventStore.runState(accepted.run.runId);
      assert.ok(stored);
      assert.equal(stored.state, canonicalJson(driven.state as unknown as JsonValue));
      const folded = foldKxmdRunState(context.eventStore.run(accepted.run.runId)!, rehydrateKxmdCompiledPlan(context, accepted.run.runId), events);
      assert.equal(canonicalJson(folded as unknown as JsonValue), stored.state);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("replay rebuilds, recreates missing run_state, and fails closed without a plan", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-replay-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const created = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "created-only" });
      const createdRebuild = rebuildKxmdRunProjection(context, created.run.runId);
      assert.equal(createdRebuild.status, "created");
      assert.equal(context.eventStore.runPlan(created.run.runId), undefined);

      const cancelled = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "cancel-before-pin" });
      cancelKxmdRun(context, cancelled.run.runId);
      assert.equal(rebuildKxmdRunProjection(context, cancelled.run.runId).status, "cancelled");
      assert.equal(context.eventStore.runPlan(cancelled.run.runId), undefined);

      const accepted = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "replay" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed", "failed", "passed", "passed", "passed"]));
      closeKxmdRuntimeContext(context);
      const reopened = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
      try {
        const rebuilt = rebuildKxmdRunProjection(reopened, accepted.run.runId);
        assert.equal(rebuilt.status, "completed");
        const before = reopened.eventStore.runState(accepted.run.runId)!.state;
        const db = new DatabaseSync(reopened.eventStore.path);
        db.exec(`DELETE FROM run_state WHERE run_id = '${accepted.run.runId}'`);
        db.close();
        const recreated = rebuildKxmdRunProjection(reopened, accepted.run.runId);
        assert.equal(recreated.status, "completed");
        assert.equal(reopened.eventStore.runState(accepted.run.runId)!.state, before);
        dbCloseAndDropPlan(reopened.eventStore.path, accepted.run.runId);
        assert.throws(() => rebuildKxmdRunProjection(reopened, accepted.run.runId), /run_plan_missing/);
        void driven;
      } finally {
        closeKxmdRuntimeContext(reopened);
      }
    } catch (error) {
      try { closeKxmdRuntimeContext(context); } catch { /* already closed */ }
      throw error;
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

function dbCloseAndDropPlan(path: string, runId: string): void {
  const db = new DatabaseSync(path);
  db.exec(`DELETE FROM run_plans WHERE run_id = '${runId}'`);
  db.close();
}

test("same-policy pins differ only by runId; re-pin is idempotent; revision drift fails closed", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-pin-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const first = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "one" });
      const second = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "two" });
      const pin1 = pinKxmdCompiledPlan(context, bundle, first.run.runId);
      const pin2 = pinKxmdCompiledPlan(context, bundle, second.run.runId);
      assert.equal(pin1.idempotent, false);
      assert.notEqual(pin1.runPlanHash, pin2.runPlanHash);
      const envelope1 = JSON.parse(context.eventStore.runPlan(first.run.runId)!.envelope) as { plan: unknown; runId: string };
      const envelope2 = JSON.parse(context.eventStore.runPlan(second.run.runId)!.envelope) as { plan: unknown; runId: string };
      assert.equal(canonicalJson(envelope1.plan as JsonValue), canonicalJson(envelope2.plan as JsonValue));
      const again = pinKxmdCompiledPlan(context, bundle, first.run.runId);
      assert.equal(again.idempotent, true);
      assert.equal(context.eventStore.events(first.run.runId, 0, 20).filter((event) => event.payload.runPlanHash).length, 1);
      writeFileSync(
        join(root, ".kxmd", "agents", "writer.yaml"),
        readFileSync(join(root, ".kxmd", "agents", "writer.yaml"), "utf8").replace("Implement the approved change", "Implement the drifted change"),
      );
      const drifted = loadKxmdProject(root);
      assert.notEqual(drifted.configRevision, bundle.configRevision);
      assert.throws(() => pinKxmdCompiledPlan(context, drifted, first.run.runId), /run_revision_drift/);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("tampered envelopes fail rehydrate", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-tamper-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "tamper" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const db = new DatabaseSync(context.eventStore.path);
      const row = db.prepare("SELECT envelope FROM run_plans WHERE run_id = ?").get(accepted.run.runId) as { envelope: string };
      const parsed = JSON.parse(row.envelope) as { projectLimits: { maxConcurrentRuns: number }; runId: string };
      parsed.projectLimits.maxConcurrentRuns = 99;
      db.prepare("UPDATE run_plans SET envelope = ? WHERE run_id = ?").run(JSON.stringify(parsed), accepted.run.runId);
      db.close();
      assert.throws(() => rehydrateKxmdCompiledPlan(context, accepted.run.runId), /run_plan_corrupt/);
      const other = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "other" });
      pinKxmdCompiledPlan(context, bundle, other.run.runId);
      const copy = new DatabaseSync(context.eventStore.path);
      const donor = copy.prepare("SELECT envelope FROM run_plans WHERE run_id = ?").get(other.run.runId) as { envelope: string };
      copy.prepare("UPDATE run_plans SET envelope = ? WHERE run_id = ?").run(donor.envelope, accepted.run.runId);
      copy.close();
      assert.throws(() => rehydrateKxmdCompiledPlan(context, accepted.run.runId), /run_plan_corrupt/);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("unknown outcomes and producer rejection fail without outcome_recorded", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-unknown-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "unknown" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["not-a-declared-outcome"]));
      assert.equal(driven.state.status, "failed");
      assert.equal(driven.state.terminalReason, "outcome_unknown");
      const events = context.eventStore.events(accepted.run.runId, 0, 200);
      assert.equal(events.some((event) => event.eventType === "step.outcome_recorded"), false);
      const rejected = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "reject" });
      pinKxmdCompiledPlan(context, bundle, rejected.run.runId);
      const failed = await driveKxmdRun(context, rejected.run.runId, createKxmdSimulatedProducer(async () => {
        throw new Error("producer exploded");
      }));
      assert.equal(failed.state.status, "failed");
      assert.equal(context.eventStore.events(rejected.run.runId, 0, 200).some((event) => event.eventType === "step.outcome_recorded"), false);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("transition and step budgets fail closed without rollback", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-budget-");
  try {
    writeFileSync(join(root, ".kxmd", "workflows", "edge-once.yaml"), `schema: kxmd.workflow.v1
coordinator: coordinator
limits:
  maxTransitions: 8
steps:
  - id: a
    kind: agent
    agent: implementer
    maxAttempts: 3
    on:
      passed: b
      failed:
        target: a
        maxTransitions: 1
  - id: b
    kind: agent
    agent: implementer
    on:
      passed:
        target: $terminal
        terminalStatus: completed
`);
    writeFileSync(join(root, ".kxmd", "workflows", "tiny-budget.yaml"), `schema: kxmd.workflow.v1
coordinator: coordinator
limits:
  maxTransitions: 1
steps:
  - id: a
    kind: agent
    agent: implementer
    on:
      passed: b
  - id: b
    kind: agent
    agent: implementer
    on:
      passed:
        target: $terminal
        terminalStatus: completed
`);
    writeFileSync(join(root, ".kxmd", "workflows", "one-attempt.yaml"), `schema: kxmd.workflow.v1
coordinator: coordinator
limits:
  maxTransitions: 8
steps:
  - id: a
    kind: agent
    agent: implementer
    maxAttempts: 1
    on:
      passed: b
      failed:
        target: a
        maxTransitions: 2
  - id: b
    kind: agent
    agent: implementer
    on:
      passed:
        target: $terminal
        terminalStatus: completed
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const edge = acceptKxmdRun(context, bundle, { workflowId: "edge-once", prompt: "edge" });
      pinKxmdCompiledPlan(context, bundle, edge.run.runId);
      const edgeResult = await driveKxmdRun(context, edge.run.runId, outcomes(["failed", "failed"]));
      assert.equal(edgeResult.state.status, "failed");
      assert.equal(edgeResult.state.terminalReason, "budget_edge");
      assert.ok(context.eventStore.events(edge.run.runId, 0, 200).some((event) => event.eventType === "step.outcome_recorded"));

      const tiny = acceptKxmdRun(context, bundle, { workflowId: "tiny-budget", prompt: "tiny" });
      pinKxmdCompiledPlan(context, bundle, tiny.run.runId);
      const tinyResult = await driveKxmdRun(context, tiny.run.runId, outcomes(["passed", "passed"]));
      assert.equal(tinyResult.state.status, "failed");
      assert.equal(tinyResult.state.terminalReason, "budget_transitions");

      const attempts = acceptKxmdRun(context, bundle, { workflowId: "one-attempt", prompt: "attempts" });
      pinKxmdCompiledPlan(context, bundle, attempts.run.runId);
      const attemptResult = await driveKxmdRun(context, attempts.run.runId, outcomes(["failed"]));
      assert.equal(attemptResult.state.status, "failed");
      assert.equal(attemptResult.state.terminalReason, "budget_step_attempts");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("untrusted producers are rejected and factory objects are frozen", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-trust-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "trust" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      startKxmdRun(context, accepted.run.runId);
      const fake = { id: "driver-simulated" as const, produce: async () => ({ outcome: "passed" }) };
      await assert.rejects(() => stepKxmdRun(context, accepted.run.runId, fake), /engine_producer_untrusted/);
      const producer = createKxmdSimulatedProducer(async () => ({ outcome: "passed" }));
      assert.throws(() => {
        (producer as { produce: unknown }).produce = async () => ({ outcome: "failed" });
      }, TypeError);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("trusted driver custom-done reaches compiled completed independently of step status", async () => {
  await assertCustomDoneTerminal("completed");
});

test("trusted driver custom-done reaches compiled cancelled independently of step status", async () => {
  await assertCustomDoneTerminal("cancelled");
});

async function assertCustomDoneTerminal(terminal: "completed" | "cancelled"): Promise<void> {
  const { root, stateRoot } = engineProject("kxmd-engine-custom-terminal-");
  try {
    writeFileSync(join(root, ".kxmd", "workflows", "custom-done.yaml"), `schema: kxmd.workflow.v1
coordinator: coordinator
steps:
  - id: only
    kind: agent
    agent: implementer
    on:
      passed: { target: $terminal, terminalStatus: completed }
      custom-done: { target: $terminal, terminalStatus: ${terminal} }
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "custom-done", prompt: `custom-done-${terminal}` });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(
        context,
        accepted.run.runId,
        createKxmdSimulatedProducer(() => ({ outcome: "custom-done" })),
      );
      assert.equal(driven.state.status, terminal);
      assert.equal(driven.state.edgeTransitions["only:custom-done"], 1);
      const events = context.eventStore.events(accepted.run.runId, 0, 10_000);
      for (const event of events) validateRunEvent(event, "run-event");
      const outcomeRecorded = events.find((event) => event.eventType === "step.outcome_recorded");
      assert.equal(outcomeRecorded?.payload.outcome, "custom-done");
      const terminalStep = events.find((event) =>
        event.eventType === "step.status_changed"
        && (event.payload.status === "passed" || event.payload.status === "failed" || event.payload.status === "cancelled")
      );
      assert.equal(terminalStep?.payload.status, "failed");
      const stored = context.eventStore.runState(accepted.run.runId);
      assert.ok(stored);
      const folded = foldKxmdRunState(
        context.eventStore.run(accepted.run.runId)!,
        rehydrateKxmdCompiledPlan(context, accepted.run.runId),
        events,
      );
      assert.equal(folded.status, terminal);
      assert.equal(canonicalJson(folded as unknown as JsonValue), stored.state);
      assert.equal(rebuildKxmdRunProjection(context, accepted.run.runId).status, terminal);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
}

test("duplicate settlement is busy; capabilities bind to the current issued attempt", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-cap-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "cap" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      startKxmdRun(context, accepted.run.runId);
      let secret = "";
      let attemptId = "";
      const producer = createKxmdSimulatedProducer(async (request) => {
        secret = request.capability;
        attemptId = request.attemptId;
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { outcome: "passed" };
      });
      const first = stepKxmdRun(context, accepted.run.runId, producer);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await assert.rejects(() => stepKxmdRun(context, accepted.run.runId, producer), /run_busy/);
      await first;
      const events = context.eventStore.events(accepted.run.runId, 0, 200).filter((event) => event.eventType === "attempt.created");
      assert.equal(events.length, 1);
      assert.throws(() => verifyKxmdAttemptCapability(context, secret, { runId: accepted.run.runId, attemptId }), /capability_rejected/);

      const loop = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "stale" });
      pinKxmdCompiledPlan(context, bundle, loop.run.runId);
      startKxmdRun(context, loop.run.runId);
      const secrets: string[] = [];
      const attempts: string[] = [];
      const looping = createKxmdSimulatedProducer(async (request) => {
        secrets.push(request.capability);
        attempts.push(request.attemptId);
        return { outcome: secrets.length === 1 ? "failed" : "passed" };
      });
      await stepKxmdRun(context, loop.run.runId, looping);
      await stepKxmdRun(context, loop.run.runId, looping);
      assert.throws(
        () => verifyKxmdAttemptCapability(context, secrets[0]!, { runId: loop.run.runId, attemptId: attempts[1]! }),
        /capability_rejected/,
      );
      const other = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "cross" });
      assert.throws(
        () => verifyKxmdAttemptCapability(context, secrets[1]!, { runId: other.run.runId, attemptId: attempts[1]! }),
        /capability_rejected/,
      );
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("capability secrets never appear in durable records or drive results", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-hygiene-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "hygiene" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        const extra = { outcome: "passed", summary: request.capability };
        if (request.capability.startsWith("kxmdcap_")) return extra;
        throw new Error(request.capability);
      }));
      const hits: string[] = [];
      scanForCapability(context.eventStore.events(accepted.run.runId, 0, 200), "events", hits);
      scanForCapability(context.eventStore.run(accepted.run.runId), "run", hits);
      scanForCapability(context.eventStore.runState(accepted.run.runId), "state", hits);
      scanForCapability(driven, "drive", hits);
      assert.deepEqual(hits, []);
      const rejected = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "throw" });
      pinKxmdCompiledPlan(context, bundle, rejected.run.runId);
      const asyncRejected = await driveKxmdRun(context, rejected.run.runId, createKxmdSimulatedProducer(async (request) => {
        throw new Error(`leaked ${request.capability}`);
      }));
      assert.equal(asyncRejected.state.status, "failed");
      const asyncRecorded = context.eventStore.events(rejected.run.runId, 0, 200).find((event) => event.eventType === "assignment.result_recorded");
      assert.equal(asyncRecorded?.payload.resultClass, "producer_rejected");
      const rejectedHits: string[] = [];
      scanForCapability(context.eventStore.events(rejected.run.runId, 0, 200), "rejected-events", rejectedHits);
      scanForCapability(asyncRejected, "rejected-drive", rejectedHits);
      assert.equal(rejectedHits.length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("synchronous producer throw settles as producer_rejected without leaking the capability", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-sync-throw-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "sync-throw" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let caught: unknown;
      let driven: Awaited<ReturnType<typeof driveKxmdRun>> | undefined;
      try {
        driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer((request) => {
          throw new Error(`leaked ${request.capability}`);
        }));
      } catch (error) {
        caught = error;
      }
      assert.equal(caught, undefined, `raw producer error escaped: ${String(caught)}`);
      assert.ok(driven);
      assert.equal(driven.state.status, "failed");
      const recorded = context.eventStore.events(accepted.run.runId, 0, 200).find((event) => event.eventType === "assignment.result_recorded");
      assert.equal(recorded?.payload.resultClass, "producer_rejected");
      const hits: string[] = [];
      scanForCapability(context.eventStore.events(accepted.run.runId, 0, 200), "events", hits);
      scanForCapability(context.eventStore.run(accepted.run.runId), "run", hits);
      scanForCapability(context.eventStore.runState(accepted.run.runId), "state", hits);
      scanForCapability(driven, "drive", hits);
      scanForCapability(caught, "caught", hits);
      assert.deepEqual(hits, []);
      assert.equal(kxmdAttemptControllers(context.eventStore.path, accepted.run.runId).length, 0);
      const again = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed"]));
      assert.equal(again.state.status, "failed");
      assert.equal(again.state.terminalReason, driven.state.terminalReason);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("attempt capability is usable in the same turn it is issued", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-cap-now-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "same-turn" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let secret = "";
      let attemptId = "";
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer((request) => {
        secret = request.capability;
        attemptId = request.attemptId;
        verifyKxmdAttemptCapability(context, request.capability, { runId: request.runId, attemptId: request.attemptId });
        return { outcome: "passed" };
      }));
      assert.equal(driven.state.status, "completed");
      assert.match(secret, /^kxmdcap_/);
      assert.throws(
        () => verifyKxmdAttemptCapability(context, secret, { runId: accepted.run.runId, attemptId }),
        /capability_rejected/,
      );
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("cancellation is cooperative, waits for settlement, and is visible across handles", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-cancel-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    const other = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "coop" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const cooperative = createKxmdSimulatedProducer(async (request) => {
        await new Promise((_, reject) => {
          if (request.signal.aborted) reject(new Error("aborted"));
          request.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return { outcome: "passed" };
      });
      const drive = driveKxmdRun(context, accepted.run.runId, cooperative);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const cancel = cancelKxmdRun(other, accepted.run.runId);
      assert.equal(cancel.run.status, "cancelling");
      const done = await drive;
      assert.equal(done.state.status, "cancelled");
      assert.equal(context.eventStore.events(accepted.run.runId, 0, 200).filter((event) => event.eventType === "run.cancel_requested").length, 1);
      const again = cancelKxmdRun(context, accepted.run.runId, { commandId: "cmd_01JCANCELREPEAT00000000000" });
      assert.equal(again.idempotent, true);
      assert.equal(context.eventStore.events(accepted.run.runId, 0, 200).filter((event) => event.eventType === "run.cancel_requested").length, 1);

      let resume: (value: { outcome: string }) => void = () => undefined;
      let signal: AbortSignal | undefined;
      const deferred = new Promise<{ outcome: string }>((resolve) => {
        resume = resolve;
      });
      const ignoring = createKxmdSimulatedProducer(async (request) => {
        signal = request.signal;
        return { ...(await deferred), tokensIn: 42, tokensOut: 6, providerMetadata: { providerReportedCostUsd: 0.05 } };
      });
      const hanging = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "ignore" });
      pinKxmdCompiledPlan(context, bundle, hanging.run.runId);
      const hangingDrive = driveKxmdRun(context, hanging.run.runId, ignoring);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const pending = cancelKxmdRun(context, hanging.run.runId);
      assert.equal(pending.run.status, "cancelling");
      assert.equal(signal?.aborted, true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(context.eventStore.run(hanging.run.runId)?.status, "cancelling");
      resume({ outcome: "passed" });
      const settled = await hangingDrive;
      assert.equal(settled.state.status, "cancelled");
      const costs = context.eventStore.events(hanging.run.runId, 0, 200).filter((event) => event.eventType === "routing.attempt.recorded");
      assert.equal(costs.length, 1, "cancellation must not erase an invoked producer's usage");
      const routing = costs[0]!.payload.routing as JsonObject;
      assert.equal(routing.tokensIn, 42);
      assert.equal(routing.tokensOut, 6);
      assert.equal((routing.providerMetadata as JsonObject).providerReportedCostUsd, 0.05);
    } finally {
      closeKxmdRuntimeContext(other);
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("live preflight refuses the starter npm gate until the repository has a test script", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-test-prerequisite-");
  try {
    writeFileSync(join(root, ".kxmd", "workflows", "verify-only.yaml"), JSON.stringify({
      schema: "kxmd.workflow.v1", coordinator: "coordinator",
      steps: [{
        id: "verify", kind: "gate", gate: "test", expect: "pass", repositories: { control: "write" },
        on: { passed: { target: "$terminal", terminalStatus: "completed" }, "implementation-failure": { target: "$terminal", terminalStatus: "failed" } },
      }],
    }));
    const bundle = loadKxmdProject(root);
    const prerequisites = kxmdLiveRunPrerequisites(bundle, "verify-only", root);
    assert.equal(prerequisites[0]?.field, "gates.test.argv");
    assert.match(prerequisites[0]!.detail, /\.kxmd\/gates\.yaml/);
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    assert.deepEqual(kxmdLiveRunPrerequisites(bundle, "verify-only", root), []);
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("handoffs: duration limits, unsupported steps, unreconciled attempts, and resume between steps", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-handoff-");
  try {
    writeDurationWorkflow(root, "agent-time", "  maxTransitions: 2\n  maxAgentTimeMs: 1000");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const def = acceptKxmdRun(context, bundle, { workflowId: "agent-time", prompt: "default" });
      pinKxmdCompiledPlan(context, bundle, def.run.runId);
      const limited = startKxmdRun(context, def.run.runId);
      assert.equal(limited.handoff?.reason, "limit_unsupported");
      assert.equal(limited.handoff?.field, "limits.maxAgentTimeMs");
      assert.equal(limited.state.status, "preparing");
      assert.equal(context.eventStore.events(def.run.runId, 0, 20).some((event) => event.payload.status === "running"), false);

      writeDurationWorkflow(root, "duration-only", "  maxTransitions: 2\n  maxRunDurationMs: 1000");
      const durationBundle = loadKxmdProject(root);
      const durationRun = acceptKxmdRun(context, durationBundle, { workflowId: "duration-only", prompt: "duration" });
      pinKxmdCompiledPlan(context, durationBundle, durationRun.run.runId);
      const startedDuration = startKxmdRun(context, durationRun.run.runId);
      assert.equal(startedDuration.handoff, undefined);
      assert.equal(startedDuration.state.status, "running");
      assert.ok(startedDuration.state.runningSince);

      const gated = acceptKxmdRun(context, bundle, { workflowId: "unsupported-gate", prompt: "gate" });
      pinKxmdCompiledPlan(context, bundle, gated.run.runId);
      startKxmdRun(context, gated.run.runId);
      const blocked = await stepKxmdRun(context, gated.run.runId, outcomes(["passed"]));
      assert.equal(blocked.handoff?.reason, "step_unsupported");
      assert.equal(blocked.state.status, "running");
      assert.equal(context.eventStore.events(gated.run.runId, 0, 50).some((event) => event.eventType === "step.entered"), false);

      const mid = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "mid" });
      pinKxmdCompiledPlan(context, bundle, mid.run.runId);
      startKxmdRun(context, mid.run.runId);
      await stepKxmdRun(context, mid.run.runId, outcomes(["passed"]));
      const between = foldKxmdRunState(
        context.eventStore.run(mid.run.runId)!,
        rehydrateKxmdCompiledPlan(context, mid.run.runId),
        context.eventStore.events(mid.run.runId, 0, 200),
      );
      assert.equal(between.status, "running");
      assert.equal(between.pendingStepId, "b");
      assert.equal(between.currentStep, undefined);
      closeKxmdRuntimeContext(context);
      const reopened = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
      try {
        const continued = await driveKxmdRun(reopened, mid.run.runId, outcomes(["passed", "passed"]));
        assert.equal(continued.state.status, "completed");
      } finally {
        closeKxmdRuntimeContext(reopened);
      }
    } catch (error) {
      try { closeKxmdRuntimeContext(context); } catch { /* closed */ }
      throw error;
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("run-duration budget cancels a slow attempt without fabricating a passed outcome", { timeout: 30_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-run-duration-slow-");
  try {
    writeDurationWorkflow(root, "tiny-duration", "  maxTransitions: 2\n  maxRunDurationMs: 25");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const slow = acceptKxmdRun(context, bundle, { workflowId: "tiny-duration", prompt: "slow" });
      pinKxmdCompiledPlan(context, bundle, slow.run.runId);
      const slowDrive = await driveKxmdRun(context, slow.run.runId, delayUntilAbort(400));
      assert.equal(slowDrive.state.status, "cancelled");
      assert.equal(slowDrive.state.terminalReason, "budget_run_duration");
      const slowEvents = context.eventStore.events(slow.run.runId, 0, 400);
      const slowCancel = slowEvents.find((event) => event.eventType === "run.cancel_requested");
      assert.equal(slowCancel?.payload.reason, "budget_run_duration");
      const slowBudget = slowCancel?.payload.budget as { budgetMs: number; elapsedMs: number; source: string };
      assert.equal(slowBudget.budgetMs, 25);
      assert.equal(slowBudget.source, "workflow");
      assert.ok(slowBudget.elapsedMs >= 25);
      assert.equal(
        slowEvents.some((event) => event.eventType === "assignment.result_recorded" && event.payload.resultClass === "outcome"),
        false,
        "budget overrun must not fabricate a passed/failed terminal attempt",
      );
      const receiptRun = acceptKxmdRun(context, bundle, { workflowId: "tiny-duration", prompt: "slow-receipt" });
      const session = await KxmdRunScheduler.for(context, bundle).openDriveSession(receiptRun.run.runId, {
        mode: "simulated",
        createProducer: () => delayUntilAbort(400),
      });
      const settled = await session.settled;
      assert.equal(settled.state.status, "cancelled");
      const receipt = context.eventStore.driveReceipt(session.driveId);
      assert.ok(receipt?.budget);
      assert.equal(receipt!.budget!.overrun, true);
      assert.equal(receipt!.budget!.source, "workflow");
      assert.equal(receipt!.budget!.budgetMs, 25);
      assert.ok(receipt!.budget!.elapsedMs >= 25);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("run-duration budget cancels at a step boundary and on resume before any new step", { timeout: 30_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-run-duration-resume-");
  try {
    writeDurationWorkflow(root, "tiny-duration", "  maxTransitions: 4\n  maxRunDurationMs: 25");
    writeTwoStepDurationWorkflow(root, "two-step-duration", 25);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const boundary = acceptKxmdRun(context, bundle, { workflowId: "two-step-duration", prompt: "boundary" });
      pinKxmdCompiledPlan(context, bundle, boundary.run.runId);
      startKxmdRun(context, boundary.run.runId);
      const first = await stepKxmdRun(context, boundary.run.runId, outcomes(["passed"]));
      assert.equal(first.state.status, "running");
      assert.equal(first.state.pendingStepId, "b");
      assert.equal(first.state.currentStep, undefined);
      const enteredBefore = context.eventStore.events(boundary.run.runId, 0, 400)
        .filter((event) => event.eventType === "step.entered").length;
      await new Promise((resolve) => setTimeout(resolve, 50));
      const afterBoundary = await driveKxmdRun(context, boundary.run.runId, outcomes(["passed"]));
      assert.equal(afterBoundary.state.status, "cancelled");
      assert.equal(afterBoundary.state.terminalReason, "budget_run_duration");
      const boundaryEvents = context.eventStore.events(boundary.run.runId, 0, 400);
      assert.equal(boundaryEvents.filter((event) => event.eventType === "step.entered").length, enteredBefore);
      const cancelSeq = boundaryEvents.find((event) => event.eventType === "run.cancel_requested")?.sequence ?? 0;
      assert.equal(
        boundaryEvents.some((event) => event.eventType === "attempt.status_changed" && event.payload.status === "terminal" && event.sequence > cancelSeq),
        false,
        "step-boundary overrun must not fabricate a terminal attempt",
      );

      const resume = acceptKxmdRun(context, bundle, { workflowId: "tiny-duration", prompt: "resume" });
      pinKxmdCompiledPlan(context, bundle, resume.run.runId);
      startKxmdRun(context, resume.run.runId);
      closeKxmdRuntimeContext(context);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const reopened = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
      try {
        const resumed = await driveKxmdRun(reopened, resume.run.runId, outcomes(["passed"]));
        assert.equal(resumed.state.status, "cancelled");
        assert.equal(resumed.state.terminalReason, "budget_run_duration");
        assert.equal(reopened.eventStore.events(resume.run.runId, 0, 200).some((event) => event.eventType === "step.entered"), false);
      } finally {
        closeKxmdRuntimeContext(reopened);
      }
    } catch (error) {
      try { closeKxmdRuntimeContext(context); } catch { /* closed after resume */ }
      throw error;
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("run-duration budget chooses min of project and workflow and fills receipt overrun false", { timeout: 30_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-run-duration-source-");
  try {
    writeDurationWorkflow(root, "workflow-only", "  maxTransitions: 2\n  maxRunDurationMs: 25");
    writeDurationWorkflow(root, "project-only", "  maxTransitions: 2");
    writeDurationWorkflow(root, "both-budget", "  maxTransitions: 2\n  maxRunDurationMs: 80");
    writeDurationWorkflow(root, "completes-inside", "  maxTransitions: 2\n  maxRunDurationMs: 5000");
    writeFileSync(join(root, ".kxmd", "project.yaml"), readFileSync(join(root, ".kxmd", "project.yaml"), "utf8").replace(
      "defaultHarness: opencode\n",
      "defaultHarness: opencode\nlimits:\n  maxRunDurationMs: 40\n",
    ));
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const workflow = acceptKxmdRun(context, bundle, { workflowId: "workflow-only", prompt: "workflow" });
      pinKxmdCompiledPlan(context, bundle, workflow.run.runId);
      const workflowDrive = await driveKxmdRun(context, workflow.run.runId, delayUntilAbort(400));
      assert.equal(workflowDrive.state.status, "cancelled");
      const workflowBudget = context.eventStore.events(workflow.run.runId, 0, 200).find((event) => event.eventType === "run.cancel_requested")?.payload.budget as { budgetMs: number; source: string };
      assert.equal(workflowBudget.source, "both");
      assert.equal(workflowBudget.budgetMs, 25);

      const project = acceptKxmdRun(context, bundle, { workflowId: "project-only", prompt: "project" });
      pinKxmdCompiledPlan(context, bundle, project.run.runId);
      const projectDrive = await driveKxmdRun(context, project.run.runId, delayUntilAbort(400));
      assert.equal(projectDrive.state.status, "cancelled");
      const projectBudget = context.eventStore.events(project.run.runId, 0, 200).find((event) => event.eventType === "run.cancel_requested")?.payload.budget as { budgetMs: number; source: string };
      assert.equal(projectBudget.source, "project");
      assert.equal(projectBudget.budgetMs, 40);

      const both = acceptKxmdRun(context, bundle, { workflowId: "both-budget", prompt: "both" });
      pinKxmdCompiledPlan(context, bundle, both.run.runId);
      const bothDrive = await driveKxmdRun(context, both.run.runId, delayUntilAbort(400));
      assert.equal(bothDrive.state.status, "cancelled");
      const bothBudget = context.eventStore.events(both.run.runId, 0, 200).find((event) => event.eventType === "run.cancel_requested")?.payload.budget as { budgetMs: number; source: string };
      assert.equal(bothBudget.source, "both");
      assert.equal(bothBudget.budgetMs, 40);

      // "Completes inside budget" must not race the wall clock. The effective
      // budget here is min(project 40, workflow 5000) = 40ms, so on a loaded
      // event loop this run used to settle `cancelled` and fail the suite for no
      // product reason. The determinism seam freezes budget *accounting* only —
      // the recorded budget still comes from config and the log-derived start.
      const determinism = process.env.KXMD_DETERMINISTIC_TEST_CLOCK;
      process.env.KXMD_DETERMINISTIC_TEST_CLOCK = "1";
      const frozenElapsedMs = Date.now() + 5;
      // The producer deliberately stalls 250ms past the 40ms budget. With the
      // real clock that is a cancellation — which is exactly how this case used
      // to fail under `npm test` load. With the seam it is a completed run, so
      // the assertion measures the budget rule, not scheduling luck.
      const stalling = createKxmdSimulatedProducer(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return { outcome: "passed" };
      });
      const insideContext = openKxmdRuntimeContext(root, {
        stateRoot,
        homeRuntimeId: HOME,
        budgetClock: () => new Date(frozenElapsedMs).toISOString(),
      });
      try {
        const inside = acceptKxmdRun(insideContext, bundle, { workflowId: "completes-inside", prompt: "inside" });
        const session = await KxmdRunScheduler.for(insideContext, bundle).openDriveSession(inside.run.runId, {
          mode: "simulated",
          createProducer: () => stalling,
        });
        const insideResult = await session.settled;
        assert.equal(insideResult.state.status, "completed");
        const insideReceipt = insideContext.eventStore.driveReceipt(session.driveId);
        assert.ok(insideReceipt?.budget);
        assert.equal(insideReceipt!.budget!.overrun, false);
        assert.equal(insideReceipt!.budget!.source, "both");
        assert.equal(insideReceipt!.budget!.budgetMs, 40);
      } finally {
        closeKxmdRuntimeContext(insideContext);
        if (determinism === undefined) delete process.env.KXMD_DETERMINISTIC_TEST_CLOCK;
        else process.env.KXMD_DETERMINISTIC_TEST_CLOCK = determinism;
      }
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("run-duration budget trips on the declared clock, with no scheduling luck", { timeout: 20_000 }, async () => {
  // A counter clock advances 25ms per read. The drive loop checks the budget
  // once per iteration, so cancellation lands on the second read whatever the
  // machine is doing: the boundary is proven arithmetic, not a sleep race.
  const { root, stateRoot } = engineProject("kxmd-engine-budget-clock-");
  const determinism = process.env.KXMD_DETERMINISTIC_TEST_CLOCK;
  try {
    writeTwoStepDurationWorkflow(root, "two-step-clock", 1000);
    writeFileSync(join(root, ".kxmd", "project.yaml"), readFileSync(join(root, ".kxmd", "project.yaml"), "utf8").replace(
      "defaultHarness: opencode\n",
      "defaultHarness: opencode\nlimits:\n  maxRunDurationMs: 40\n",
    ));
    process.env.KXMD_DETERMINISTIC_TEST_CLOCK = "1";
    let clockSteps = 0;
    let anchorMs = Number.NaN;
    let runId = "";
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, {
      stateRoot,
      homeRuntimeId: HOME,
      // Anchored on the log's own `runningSince` — the same value the fold uses
      // — so the fake budget is exact instead of drifting by however long
      // accept+start took in real time. Each read advances 25ms against a 40ms
      // budget: read one passes, read two trips.
      budgetClock: () => {
        if (!Number.isFinite(anchorMs)) {
          const running = context.eventStore.events(runId, 0, 200)
            .find((event) => event.eventType === "run.status_changed" && event.payload.status === "running");
          if (!running) return new Date().toISOString();
          anchorMs = Date.parse(running.occurredAt);
        }
        clockSteps += 1;
        return new Date(anchorMs + clockSteps * 25).toISOString();
      },
    });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "two-step-clock", prompt: "clock" });
      runId = accepted.run.runId;
      const session = await KxmdRunScheduler.for(context, bundle).openDriveSession(runId, {
        mode: "simulated",
        createProducer: () => outcomes(["passed", "passed"]),
      });
      const driven = await session.settled;

      assert.ok(clockSteps >= 2, `the drive loop must consult the budget clock, saw ${String(clockSteps)} reads`);

      assert.equal(driven.state.status, "cancelled");
      assert.equal(driven.state.terminalReason, "budget_run_duration");
      // The cancellation's own accounting is clock-derived and therefore exact;
      // the receipt's elapsedMs stays a real-log measurement and is asserted as
      // present, not as a number this test may not influence.
      const cancelEvent = context.eventStore.events(accepted.run.runId, 0, 200)
        .find((event) => event.eventType === "run.cancel_requested");
      assert.ok(cancelEvent, "the budget cancellation is recorded in the log");
      const requested = cancelEvent!.payload as { reason?: string; budget?: { budgetMs?: number; elapsedMs?: number; source?: string } };
      assert.equal(requested.reason, "budget_run_duration");
      assert.equal(requested.budget?.budgetMs, 40);
      assert.equal(requested.budget?.source, "both");
      assert.ok(
        (requested.budget?.elapsedMs ?? 0) >= 40,
        `the declared clock must have passed the budget, saw ${String(requested.budget?.elapsedMs)}`,
      );
      const receipt = context.eventStore.driveReceipt(session.driveId);
      assert.ok(receipt?.budget, "a budget cancellation records its budget in the receipt");
      assert.equal(receipt!.budget!.budgetMs, 40);
      assert.equal(receipt!.budget!.source, "both");
      assert.equal(receipt!.budget!.overrun, true);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    if (determinism === undefined) delete process.env.KXMD_DETERMINISTIC_TEST_CLOCK;
    else process.env.KXMD_DETERMINISTIC_TEST_CLOCK = determinism;
    removeTempDir(root, stateRoot);
  }
});

test("an injected budget clock is ignored unless the determinism seam is armed", { timeout: 30_000 }, async () => {
  // Fail-closed pin for the seam above: with KXMD_DETERMINISTIC_TEST_CLOCK unset,
  // a frozen clock must not postpone a real budget. The 25ms budget versus a
  // 400ms producer is won by the budget on any machine.
  const { root, stateRoot } = engineProject("kxmd-engine-budget-seam-brake-");
  const determinism = process.env.KXMD_DETERMINISTIC_TEST_CLOCK;
  try {
    delete process.env.KXMD_DETERMINISTIC_TEST_CLOCK;
    writeDurationWorkflow(root, "frozen-clock", "  maxTransitions: 2\n  maxRunDurationMs: 25");
    const bundle = loadKxmdProject(root);
    const frozen = new Date().toISOString();
    const context = openKxmdRuntimeContext(root, {
      stateRoot,
      homeRuntimeId: HOME,
      budgetClock: () => frozen,
    });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "frozen-clock", prompt: "brake" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, delayUntilAbort(400));
      assert.equal(driven.state.status, "cancelled");
      assert.equal(driven.state.terminalReason, "budget_run_duration");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    if (determinism === undefined) delete process.env.KXMD_DETERMINISTIC_TEST_CLOCK;
    else process.env.KXMD_DETERMINISTIC_TEST_CLOCK = determinism;
    removeTempDir(root, stateRoot);
  }
});

test("scheduler admits concurrently, conflicts on queued policy replacement, and isolates projects", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-sched-");
  const other = engineProject("kxmd-engine-sched-b-", undefined, "prj_01JENGINE11111111111111111");
  try {
    writeFileSync(join(root, ".kxmd", "project.yaml"), readFileSync(join(root, ".kxmd", "project.yaml"), "utf8").replace(
      "defaultHarness: opencode\n",
      "defaultHarness: opencode\nlimits:\n  maxConcurrentRuns: 2\n",
    ));
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    const second = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const scheduler = KxmdRunScheduler.for(context, bundle);
      let current = 0;
      let max = 0;
      const slow = createKxmdSimulatedProducer(async () => {
        current += 1;
        max = Math.max(max, current);
        await new Promise((resolve) => setTimeout(resolve, 40));
        current -= 1;
        return { outcome: "passed" };
      });
      const runs = ["one", "two", "three", "four"].map((prompt) => acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt }));
      for (const run of runs) pinKxmdCompiledPlan(context, bundle, run.run.runId);
      const finished = await Promise.all(runs.map((run) => scheduler.enqueue(run.run.runId, slow)));
      assert.equal(finished.every((result) => result.state.status === "completed"), true);
      assert.ok(max <= 2, `concurrent producers ${max}`);

      let resume: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const blocking = createKxmdSimulatedProducer(async () => {
        await gate;
        return { outcome: "passed" };
      });
      const blockedRun = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "block" });
      pinKxmdCompiledPlan(context, bundle, blockedRun.run.runId);
      const pending = scheduler.enqueue(blockedRun.run.runId, blocking);
      const queuedRun = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "queued-old-policy" });
      pinKxmdCompiledPlan(context, bundle, queuedRun.run.runId);
      const queuedPending = scheduler.enqueue(queuedRun.run.runId, blocking);
      await new Promise((resolve) => setTimeout(resolve, 20));
      writeFileSync(
        join(root, ".kxmd", "agents", "planner.yaml"),
        readFileSync(join(root, ".kxmd", "agents", "planner.yaml"), "utf8").replace("Coordinate the pinned workflow", "Coordinate the drifted workflow"),
      );
      const drifted = loadKxmdProject(root);
      assert.notEqual(drifted.configRevision, bundle.configRevision);
      const third = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
      try {
        assert.ok(kxmdActiveScheduledRuns(context.eventStore.path) + kxmdQueuedScheduledRuns(context.eventStore.path) > 0);
        assert.throws(() => KxmdRunScheduler.for(third, drifted), /scheduler_policy_conflict/);
      } finally {
        closeKxmdRuntimeContext(third);
      }
      resume();
      await Promise.all([pending, queuedPending]);

      const idle = KxmdRunScheduler.for(context, bundle);
      writeFileSync(
        join(root, ".kxmd", "agents", "planner.yaml"),
        readFileSync(join(root, ".kxmd", "agents", "planner.yaml"), "utf8").replace("Coordinate the drifted workflow", "Coordinate the rebound workflow"),
      );
      const rebound = loadKxmdProject(root);
      assert.notEqual(rebound.configRevision, bundle.configRevision);
      const reboundSched = KxmdRunScheduler.for(context, rebound);
      const staleRun = acceptKxmdRun(context, rebound, { workflowId: "one-step", prompt: "stale-handle" });
      pinKxmdCompiledPlan(context, rebound, staleRun.run.runId);
      const stale = idle.enqueue(staleRun.run.runId, outcomes(["passed"]));
      const staleOutcome = await Promise.race([
        stale.then(
          () => "settled",
          (error: unknown) => (String(error).includes("scheduler_policy_conflict") ? "conflict" : `other:${String(error)}`),
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 50)),
      ]);
      assert.equal(staleOutcome, "conflict");
      const reboundDone = await reboundSched.enqueue(staleRun.run.runId, outcomes(["passed"]));
      assert.equal(reboundDone.state.status, "completed");

      const otherBundle = loadKxmdProject(other.root);
      const otherContext = openKxmdRuntimeContext(other.root, { stateRoot: other.stateRoot, homeRuntimeId: HOME });
      try {
        const otherSched = KxmdRunScheduler.for(otherContext, otherBundle);
        assert.throws(() => KxmdRunScheduler.for(context, otherBundle), /run_owner_mismatch/);
        const isolated = acceptKxmdRun(otherContext, otherBundle, { workflowId: "one-step", prompt: "iso" });
        pinKxmdCompiledPlan(otherContext, otherBundle, isolated.run.runId);
        const done = await otherSched.enqueue(isolated.run.runId, outcomes(["passed"]));
        assert.equal(done.state.status, "completed");
      } finally {
        closeKxmdRuntimeContext(otherContext);
      }
      void second;
    } finally {
      closeKxmdRuntimeContext(second);
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot, other.root, other.stateRoot);
  }
});

function userVersion(path: string): number {
  const db = new DatabaseSync(path);
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  db.close();
  return row.user_version;
}

function holdProducer(): { producer: ReturnType<typeof createKxmdSimulatedProducer>; release: () => void; started: Promise<void> } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const producer = createKxmdSimulatedProducer(async () => {
    markStarted();
    await gate;
    return { outcome: "passed" };
  });
  return { producer, release, started };
}

test("direct drive release wakes queued scheduler work without a third enqueue", { timeout: 30_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-mixed-wake-");
  const heldA = holdProducer();
  const heldB = holdProducer();
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const scheduler = KxmdRunScheduler.for(context, bundle);
      const runA = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "direct-a" });
      const runB = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "queued-b" });
      pinKxmdCompiledPlan(context, bundle, runA.run.runId);
      pinKxmdCompiledPlan(context, bundle, runB.run.runId);
      const driveA = driveKxmdRun(context, runA.run.runId, heldA.producer);
      await heldA.started;
      assert.equal(kxmdActiveScheduledRuns(context.eventStore.path), 1);
      const queuedB = scheduler.enqueue(runB.run.runId, heldB.producer);
      assert.equal(kxmdQueuedScheduledRuns(context.eventStore.path), 1);
      assert.equal(kxmdActiveScheduledRuns(context.eventStore.path), 1);
      let bStartedEarly = false;
      void heldB.started.then(() => {
        bStartedEarly = true;
      });
      const early = await Promise.race([
        heldB.started.then(() => "started"),
        Promise.resolve("held"),
      ]);
      assert.equal(early, "held");
      assert.equal(bStartedEarly, false);
      const stepBusy = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "step-busy" });
      pinKxmdCompiledPlan(context, bundle, stepBusy.run.runId);
      await assert.rejects(
        () => stepKxmdRun(context, stepBusy.run.runId, outcomes(["passed"])),
        /run_admission_exceeded/,
      );
      heldA.release();
      const bWake = await Promise.race([
        heldB.started.then(() => "started" as const),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 200)),
      ]);
      assert.equal(bWake, "started");
      assert.equal(bStartedEarly, true);
      heldB.release();
      const [aResult, bResult] = await Promise.all([driveA, queuedB]);
      assert.equal(aResult.state.status, "completed");
      assert.equal(bResult.state.status, "completed");
      assert.equal(kxmdActiveScheduledRuns(context.eventStore.path), 0);
      assert.equal(kxmdQueuedScheduledRuns(context.eventStore.path), 0);
      const stepped = await driveKxmdRun(context, stepBusy.run.runId, outcomes(["passed"]));
      assert.equal(stepped.state.status, "completed");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    heldA.release();
    heldB.release();
    removeTempDir(root, stateRoot);
  }
});

test("a producer that throws is recorded as itself, with its reason", async () => {
  // Found on the deployed box: a live oneshot drive failed authentication, and the event
  // log said "driver-simulated" with no reason — the harness fallback only special-cased
  // "pi", and the producer's error message was discarded at invokeProducer. An operator
  // reading the log saw a simulation that ran fine, on a run that failed.
  const { root, stateRoot } = engineProject("kxmd-engine-producer-error-visible-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      setRouteState(root, "xai/grok-4.7", "admitted");
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "producer error witness" });
      const scheduler = KxmdRunScheduler.for(context, bundle);
      let throwWith = "pi_not_authenticated: pi harness not detected (pi_native_impersonation_blocked)";
      const producer = {
        id: "oneshot" as const,
        produce: (_request: Parameters<ReturnType<typeof createKxmdSimulatedProducer>["produce"]>[0]) =>
          Promise.reject(new Error(throwWith)),
        close: async () => undefined,
      };
      registerTrustedProducer(producer);
      const session = await scheduler.openDriveSession(accepted.run.runId, { mode: "live", createProducer: () => producer });
      const result = await session.settled;
      assert.equal(result.state.status, "failed", "a producer refusal fails the run");
      const db = new DatabaseSync(context.eventStore.path);
      const rows = db.prepare(
        "SELECT payload FROM events WHERE run_id = ? AND event_type = 'routing.attempt.recorded'",
      ).all(accepted.run.runId) as Array<{ payload: string }>;
      assert.equal(rows.length, 1);
      const routing = JSON.parse(rows[0]!.payload) as { routing: { harness: string } };
      assert.equal(routing.routing.harness, "oneshot", "the routing record names the producer that ran, never a simulation");
      const resultRows = db.prepare(
        "SELECT payload FROM events WHERE run_id = ? AND event_type = 'assignment.result_recorded'",
      ).all(accepted.run.runId) as Array<{ payload: string }>;
      db.close();
      const recorded = JSON.parse(resultRows[0]!.payload) as { resultClass: string; producerError?: string };
      assert.equal(recorded.resultClass, "producer_rejected");
      assert.equal(recorded.producerError, "pi_not_authenticated",
        "the producer's own reason survives into the event an operator reads — as a machine code, not free text");

      // Prose never reaches durable records even when nothing secret is involved: the
      // recorded value is a classified code or nothing, so a chatty producer cannot put
      // arbitrary text (or a secret riding in it) into the event log.
      throwWith = "connection refused while dialing the provider";
      const proseAccepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "prose witness" });
      const proseSession = await scheduler.openDriveSession(proseAccepted.run.runId, { mode: "live", createProducer: () => producer });
      await proseSession.settled;
      const proseRows = new DatabaseSync(context.eventStore.path)
        .prepare("SELECT payload FROM events WHERE run_id = ? AND event_type = 'assignment.result_recorded'")
        .all(proseAccepted.run.runId) as Array<{ payload: string }>;
      const proseRecorded = JSON.parse(proseRows[0]!.payload) as { producerError?: string };
      assert.equal(proseRecorded.producerError, "producer_error",
        "a refusal whose message carries no machine code records the generic code, never the prose");

      // Synchronous throws and malformed thrown values must classify too — a classifier
      // that throws reroutes the settle into the execution-error path and the reason
      // disappears again. Object.create(null) defeats String(); a non-string message
      // defeats split().
      const hostile: Array<{ label: string; make: () => KxmdProducer }> = [
        { label: "sync-throw", make: () => ({ id: "oneshot" as const, produce: (() => { throw new Error("oneshot_route_refused"); }) as unknown as KxmdProducer["produce"], close: async () => undefined }) },
        { label: "null-proto", make: () => ({ id: "oneshot" as const, produce: (() => { throw Object.create(null); }) as unknown as KxmdProducer["produce"], close: async () => undefined }) },
        { label: "non-string-message", make: () => ({ id: "oneshot" as const, produce: (() => { const e = new Error("x"); (e as { message?: unknown }).message = 12345; throw e; }) as unknown as KxmdProducer["produce"], close: async () => undefined }) },
      ];
      for (const { label, make } of hostile) {
        const witness = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: `hostile ${label}` });
        const hostileProducer = make();
        registerTrustedProducer(hostileProducer);
        const hostileSession = await scheduler.openDriveSession(witness.run.runId, { mode: "live", createProducer: () => hostileProducer });
        await hostileSession.settled;
        const hostileRows = new DatabaseSync(context.eventStore.path)
          .prepare("SELECT payload FROM events WHERE run_id = ? AND event_type = 'assignment.result_recorded'")
          .all(witness.run.runId) as Array<{ payload: string }>;
        const hostileRecorded = JSON.parse(hostileRows[0]!.payload) as { resultClass?: string; producerError?: string };
        assert.equal(hostileRecorded.resultClass, "producer_rejected", `${label}: settles as a refusal, not an execution error`);
        assert.equal(hostileRecorded.producerError, label === "sync-throw" ? "oneshot_route_refused" : "producer_error",
          `${label}: classifies without throwing`);
      }
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("a live drive request carries the route harness, provider, and model", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-agent-model-route-");
  try {
    const agentFile = (name: string, role: string) => [
      "schema: kxmd.agent.v1",
      `purpose: Route witness ${name}.`,
      `role: ${role}`,
      "tools:",
      "  preset: read-only",
      "defaultRepositoryAccess: read",
      "network: provider-only",
      "resultSchema: kxmd.assignment-result.v1",
      "",
    ].join("\n");
    const modelFile = (id: string, harness: string, vendor: string, model: string) => [
      "schema: kxmd.model.v2",
      `id: ${id}`,
      `harness: ${harness}`,
      `model: ${model}`,
      `vendor: ${vendor}`,
      "status: admitted",
      "permissions:",
      "  - read-only",
      "",
    ].join("\n");
    writeFileSync(join(root, ".kxmd", "models", "route-grok.yaml"), modelFile("route-grok", "grok", "xai", "grok-4.6"));
    writeFileSync(join(root, ".kxmd", "models", "route-qwen.yaml"), modelFile("route-qwen", "grok", "alibaba", "openrouter/qwen/qwen3-coder-plus"));
    writeFileSync(join(root, ".kxmd", "roles", "witness-grok.yaml"), "schema: kxmd.role.v2\nid: witness-grok\npurpose: experiment\npermission: read-only\ndescription: witness\nroster:\n  - route: route-grok\n    effort: low\n");
    writeFileSync(join(root, ".kxmd", "roles", "witness-qwen.yaml"), "schema: kxmd.role.v2\nid: witness-qwen\npurpose: experiment\npermission: read-only\ndescription: witness\nroster:\n  - route: route-qwen\n    effort: low\n");
    const workflowFile = (name: string) => [
      "schema: kxmd.workflow.v1",
      `description: One agent step for ${name}.`,
      `coordinator: ${name}`,
      "limits:",
      "  maxTransitions: 2",
      "steps:",
      "  - id: only",
      "    kind: agent",
      `    agent: ${name}`,
      "    on:",
      "      passed:",
      "        target: $terminal",
      "        terminalStatus: completed",
      "      failed:",
      "        target: $terminal",
      "        terminalStatus: failed",
      "",
    ].join("\n");
    // One bundle, one scheduler policy: the two drivable cases differ only in the model
    // declaration, so they share a project revision instead of fighting over the
    // scheduler policy binding (a second policy cannot bind while prior runs hold one).
    writeFileSync(join(root, ".kxmd", "agents", "routewit.yaml"), agentFile("routewit", "witness-grok"));
    writeFileSync(join(root, ".kxmd", "agents", "namespaced.yaml"), agentFile("namespaced", "witness-qwen"));
    writeFileSync(join(root, ".kxmd", "workflows", "routewit.yaml"), workflowFile("routewit"));
    writeFileSync(join(root, ".kxmd", "workflows", "namespaced.yaml"), workflowFile("namespaced"));
    spawnSync("git", ["-C", root, "add", "-A"], { windowsHide: true });
    spawnSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "route witnesses"], { windowsHide: true });

    // A provider containing the separator is refused by the schema before the engine
    // ever sees it — the loader is the layer that owns that contract.
    writeFileSync(join(root, ".kxmd", "agents", "malformed.yaml"), [
      "schema: kxmd.agent.v1",
      "purpose: Malformed provider.",
      "model:",
      "  provider: xai/via-slash",
      "  model: grok-4.6",
      "tools:",
      "  preset: read-only",
      "defaultRepositoryAccess: read",
      "network: provider-only",
      "resultSchema: kxmd.assignment-result.v1",
      "",
    ].join("\n"));
    assert.throws(
      () => loadKxmdProject(root),
      /schema_pattern/,
      "a provider with a separator never loads as a project",
    );
    rmSync(join(root, ".kxmd", "agents", "malformed.yaml"), { force: true });
    setRouteState(root, "xai/grok-4.6", "admitted");
    setRouteState(root, "openrouter/qwen/qwen3-coder-plus", "admitted");

    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const scheduler = KxmdRunScheduler.for(context, bundle);
      const seen: Array<{ harness?: string | undefined; provider?: string | undefined; model?: string | undefined }> = [];
      const inner = createKxmdSimulatedProducer(async () => ({ outcome: "passed" }));
      const producer = {
        id: "pi" as const,
        produce: (request: Parameters<typeof inner.produce>[0]) => {
          seen.push({ harness: request.harness, provider: request.provider, model: request.model });
          return inner.produce(request);
        },
        close: async () => undefined,
      };
      registerTrustedProducer(producer);

      const accepted = acceptKxmdRun(context, bundle, { workflowId: "routewit", prompt: "route witness" });
      const session = await scheduler.openDriveSession(accepted.run.runId, { mode: "live", createProducer: () => producer });
      const result = await session.settled;
      assert.equal(result.state.status, "completed", "the declared route lets the drive run instead of handing off");
      assert.deepEqual(seen, [{ harness: "grok", provider: "xai", model: "grok-4.6" }], "the producer received the route harness, provider, and model");

      // Namespaced model ids stay whole: both fields must survive the selector split.
      const namespacedAccepted = acceptKxmdRun(context, bundle, { workflowId: "namespaced", prompt: "namespaced witness" });
      seen.length = 0;
      const namespacedSession = await scheduler.openDriveSession(namespacedAccepted.run.runId, { mode: "live", createProducer: () => producer });
      const namespacedResult = await namespacedSession.settled;
      assert.equal(namespacedResult.state.status, "completed", "a namespaced model id is a valid declaration, not an absence");
      assert.deepEqual(seen, [{ harness: "grok", provider: "openrouter", model: "qwen/qwen3-coder-plus" }], "harness, provider, and the namespaced model all survive");

    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("live dispatch thinking is the roster effort and is absent when the roster entry has none", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-roster-effort-");
  try {
    writeFileSync(join(root, ".kxmd", "roles", "unset.yaml"), `schema: kxmd.role.v2
id: unset
purpose: experiment
permission: read-only
description: effort omitted
roster:
  - route: grok-default
`);
    writeFileSync(join(root, ".kxmd", "agents", "unset.yaml"), `schema: kxmd.agent.v1
purpose: Effort omitted.
role: unset
tools:
  preset: read-only
defaultRepositoryAccess: none
network: provider-only
resultSchema: kxmd.assignment-result.v1
`);
    writeFileSync(join(root, ".kxmd", "workflows", "unset.yaml"), `schema: kxmd.workflow.v1
description: Effort omitted.
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: only
    kind: agent
    agent: unset
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    writeFileSync(join(root, ".kxmd", "roles", "measured.yaml"), `schema: kxmd.role.v2
id: measured
purpose: experiment
permission: read-only
description: effort witness
roster:
  - route: grok-default
    effort: high
`);
    writeFileSync(join(root, ".kxmd", "agents", "measured.yaml"), `schema: kxmd.agent.v1
purpose: Effort witness.
role: measured
tools:
  preset: read-only
defaultRepositoryAccess: none
network: provider-only
resultSchema: kxmd.assignment-result.v1
`);
    writeFileSync(join(root, ".kxmd", "workflows", "measured.yaml"), `schema: kxmd.workflow.v1
description: Effort witness.
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: only
    kind: agent
    agent: measured
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const seen: Array<{ agentId: string; thinking?: string | undefined }> = [];
      const producer = {
        id: "oneshot" as const,
        async produce(request: { agentId: string; thinking?: string | undefined }) {
          seen.push({ agentId: request.agentId, thinking: request.thinking });
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 1 };
        },
      };
      registerTrustedProducer(producer as never);
      const plain = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "no effort" });
      pinKxmdCompiledPlan(context, bundle, plain.run.runId);
      const plainDrive = await driveKxmdRun(context, plain.run.runId, producer as never);
      assert.equal(plainDrive.handoff, undefined);
      assert.equal(plainDrive.state.status, "completed");
      assert.equal(seen[0]?.agentId, "implementer");
      // `kxmd init` writes the writer roster with effort medium; one-step still
      // dispatches the implementer alias of that agent.
      assert.equal(seen[0]?.thinking, "medium");

      const measured = acceptKxmdRun(context, bundle, { workflowId: "measured", prompt: "with effort" });
      pinKxmdCompiledPlan(context, bundle, measured.run.runId);
      const measuredDrive = await driveKxmdRun(context, measured.run.runId, producer as never);
      assert.equal(measuredDrive.handoff, undefined);
      assert.equal(measuredDrive.state.status, "completed");
      assert.equal(seen[1]?.agentId, "measured");
      assert.equal(seen[1]?.thinking, "high");

      const omitted = acceptKxmdRun(context, bundle, { workflowId: "unset", prompt: "no effort" });
      pinKxmdCompiledPlan(context, bundle, omitted.run.runId);
      const omittedDrive = await driveKxmdRun(context, omitted.run.runId, producer as never);
      assert.equal(omittedDrive.handoff, undefined);
      assert.equal(omittedDrive.state.status, "completed");
      assert.equal(seen[2]?.agentId, "unset");
      assert.equal(seen[2]?.thinking, undefined);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("a later panel member whose route resolution fails takes step_unsupported instead of dispatching", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-panel-route-");
  try {
    writeFileSync(join(root, ".kxmd", "agents", "unrouted.yaml"), `schema: kxmd.agent.v1
purpose: Panel member with no role.
tools:
  preset: read-only
defaultRepositoryAccess: none
network: provider-only
resultSchema: kxmd.assignment-result.v1
`);
    writePanelWorkflow(root, "panel-route", {
      maximum: 2,
      target: 2,
      maxParallel: 2,
      allowedAgents: "allowedAgents: [implementer, unrouted]",
    });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const seen: Array<{ agentId: string; harness?: string | undefined; provider?: string | undefined; model?: string | undefined }> = [];
      const producer = {
        id: "oneshot" as const,
        async produce(request: { agentId: string; harness?: string | undefined; provider?: string | undefined; model?: string | undefined }) {
          seen.push({
            agentId: request.agentId,
            harness: request.harness,
            provider: request.provider,
            model: request.model,
          });
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 1 };
        },
      };
      registerTrustedProducer(producer as never);
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-route", prompt: "panel route" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const result = await driveKxmdRun(context, accepted.run.runId, producer as never);
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.handoff?.field, "model");
      assert.equal(result.handoff?.stepId, "only");
      assert.deepEqual(seen, [{ agentId: "implementer", harness: "grok", provider: "xai", model: "grok-4.7" }]);
      const created = context.eventStore.events(accepted.run.runId, 0, 10_000)
        .filter((event) => event.eventType === "assignment.created");
      assert.equal(created.length, 1);
      assert.equal(created[0]?.payload.agentId, "implementer");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("openDriveSession admits before pin, returns driveId, and closes the producer", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-drive-session-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "session" });
      const scheduler = KxmdRunScheduler.for(context, bundle);
      let closed = false;
      let sawAdmissionBeforePin = false;
      let release: () => void = () => undefined;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const inner = createKxmdSimulatedProducer(async () => {
        await hold;
        return { outcome: "passed" };
      });
      const producer = {
        id: inner.id,
        produce: (request: Parameters<typeof inner.produce>[0]) => inner.produce(request),
        close: async () => {
          closed = true;
        },
      };
      registerTrustedProducer(producer);
      const session = await scheduler.openDriveSession(accepted.run.runId, {
        mode: "simulated",
        createProducer: () => {
          sawAdmissionBeforePin = kxmdActiveScheduledRuns(context.eventStore.path) > 0;
          assert.equal(context.eventStore.run(accepted.run.runId)?.status, "created");
          return producer;
        },
      });
      assert.match(session.driveId, /^drv_[a-f0-9]{24}$/);
      assert.equal(sawAdmissionBeforePin, true);
      const during = kxmDriveSession(context.eventStore.path, accepted.run.runId);
      assert.equal(during?.driveId, session.driveId);
      release();
      const result = await session.settled;
      assert.equal(result.state.status, "completed");
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(closed, true);
      assert.equal(kxmDriveSession(context.eventStore.path, accepted.run.runId), undefined);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("openDriveSession records run.drive_opened and a verified terminal receipt before settled", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-drive-receipt-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "receipt" });
      const scheduler = KxmdRunScheduler.for(context, bundle);
      const session = await scheduler.openDriveSession(accepted.run.runId, {
        mode: "simulated",
        createProducer: () => createKxmdSimulatedProducer(() => ({ outcome: "passed" })),
      });
      const result = await session.settled;
      assert.equal(result.state.status, "completed");
      const receiptAtSettle = context.eventStore.driveReceipt(session.driveId);
      assert.ok(receiptAtSettle, "receipt must exist before settled resolves");
      const events = context.eventStore.events(accepted.run.runId, 0, 1_000);
      const opened = events.find((event) => event.eventType === "run.drive_opened");
      assert.ok(opened, "run.drive_opened must be present");
      assert.equal(opened!.payload.driveId, session.driveId);
      assert.equal(opened!.payload.mode, "simulated");
      const folded = foldStoredKxmdRun(context, context.eventStore.run(accepted.run.runId)!);
      assert.equal(folded.drive?.driveId, session.driveId);
      assert.equal(folded.drive?.mode, "simulated");
      assert.equal(folded.drive?.openedSequence, opened!.sequence);
      assert.equal(receiptAtSettle!.schema, KXMD_DRIVE_RECEIPT_SCHEMA);
      assert.equal(receiptAtSettle!.settlement.kind, "terminal");
      assert.equal(receiptAtSettle!.settlement.status, "completed");
      assert.equal(receiptAtSettle!.budget, null);
      assert.equal(receiptAtSettle!.lastSequence, events[events.length - 1]!.sequence);
      assert.equal(receiptAtSettle!.logHash, hashKxmDriveLog(events));
      assert.equal(receiptAtSettle!.producer.id, "driver-simulated");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("openDriveSession handoff records receipt kind handoff while running", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-drive-handoff-receipt-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "unsupported-gate", prompt: "handoff-receipt" });
      const scheduler = KxmdRunScheduler.for(context, bundle);
      const session = await scheduler.openDriveSession(accepted.run.runId, {
        mode: "simulated",
        createProducer: () => createKxmdSimulatedProducer(() => ({ outcome: "passed" })),
      });
      const result = await session.settled;
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.state.status, "running");
      const receipt = context.eventStore.driveReceipt(session.driveId);
      assert.ok(receipt);
      assert.equal(receipt!.settlement.kind, "handoff");
      assert.equal(receipt!.settlement.status, "running");
      assert.equal(receipt!.settlement.handoff?.reason, "step_unsupported");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("producer throw records the brake status in the drive receipt", { timeout: 30_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-drive-receipt-throw-");
  resetPanelSeams();
  try {
    kxmdPanelDispatchSeams.skipDispatch = () => true;
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "receipt-throw" });
      const scheduler = KxmdRunScheduler.for(context, bundle);
      const session = await scheduler.openDriveSession(accepted.run.runId, {
        mode: "simulated",
        createProducer: () => createKxmdSimulatedProducer(() => ({ outcome: "passed" })),
      });
      await assert.rejects(() => session.settled, /drive made no progress/);
      const receipt = context.eventStore.driveReceipt(session.driveId);
      assert.ok(receipt);
      const run = context.eventStore.run(accepted.run.runId)!;
      assert.equal(receipt!.settlement.status, run.status);
      assert.ok(receipt!.settlement.kind === "terminal" || receipt!.settlement.kind === "unsettled");
      assert.ok(receipt!.settlement.error, "producer throw records an error summary");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    resetPanelSeams();
    removeTempDir(root, stateRoot);
  }
});

test("insertDriveReceipt is insert-once and rejects oversized receipts without touching the log", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-drive-receipt-store-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "receipt-store" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      startKxmdRun(context, accepted.run.runId);
      const run = context.eventStore.run(accepted.run.runId)!;
      const events = context.eventStore.events(accepted.run.runId, 0, 100);
      const before = events.length;
      const base: KxmDriveReceipt = {
        schema: KXMD_DRIVE_RECEIPT_SCHEMA,
        driveId: "drv_0123456789abcdef01234567",
        runId: run.runId,
        projectId: run.projectId,
        homeRuntimeId: run.homeRuntimeId,
        mode: "simulated",
        openedAt: run.createdAt,
        openedSequence: 1,
        closedAt: run.updatedAt,
        lastSequence: events[events.length - 1]!.sequence,
        logHash: hashKxmDriveLog(events),
        settlement: { kind: "terminal", status: "running", reason: "first" },
        budget: null,
        producer: { id: "driver-simulated", closed: false },
      };
      assert.equal(context.eventStore.insertDriveReceipt(base).inserted, true);
      assert.equal(context.eventStore.insertDriveReceipt({ ...base, settlement: { ...base.settlement, reason: "second" } }).inserted, false);
      assert.equal(context.eventStore.driveReceipt(base.driveId)?.settlement.reason, "first");
      const matched = verifyKxmDriveReceipt(base, events, "running", { runId: run.runId, driveId: base.driveId });
      assert.equal(matched.verified, true);
      const swapped = verifyKxmDriveReceipt(base, events, "running", { runId: "run_swapped", driveId: "drv_swapped0000000000000000" });
      assert.equal(swapped.verified, false);
      assert.match(String(swapped.divergence), /runId/);
      assert.match(String(swapped.divergence), /driveId/);
      const oversized: KxmDriveReceipt = {
        ...base,
        driveId: "drv_89abcdef0123456789abcdef",
        settlement: {
          kind: "handoff",
          status: "running",
          reason: "r".repeat(4000),
          handoff: { reason: "step_unsupported", detail: "d".repeat(4000) },
        },
      };
      assert.ok(Buffer.byteLength(canonicalJson(oversized as unknown as JsonValue), "utf8") > DRIVE_RECEIPT_MAX_BYTES);
      assert.throws(() => context.eventStore.insertDriveReceipt(oversized), /drive_receipt_invalid/);
      assert.equal(context.eventStore.events(accepted.run.runId, 0, 100).length, before);
      assert.equal(context.eventStore.driveReceipt(oversized.driveId), undefined);
      assert.throws(
        () => context.eventStore.insertDriveReceipt({ ...base, driveId: "drv_fedcba9876543210fedcba98", schema: "kxmd.drive-receipt.v0" as typeof KXMD_DRIVE_RECEIPT_SCHEMA }),
        /drive_receipt_invalid/,
      );
      assert.equal(context.eventStore.events(accepted.run.runId, 0, 100).length, before);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("an event store left behind the current schema is refused, not upgraded in place", async () => {
  // Single-operator tool: no migration lanes, so a store stamped behind the build fails
  // closed and stays exactly as it was. The old version of this test asserted the
  // additive v3→v4 lane; the property worth keeping is the refusal and the untouched file.
  const { root, stateRoot } = engineProject("kxmd-engine-store-outdated-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    let storePath: string;
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "stale stamp" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed"]));
      assert.equal(driven.state.status, "completed");
      storePath = context.eventStore.path;
      closeKxmdRuntimeContext(context);
    } catch (error) {
      try { closeKxmdRuntimeContext(context); } catch { /* closed */ }
      throw error;
    }
    const before = userVersion(storePath);
    const db = new DatabaseSync(storePath);
    db.exec("PRAGMA user_version = 3");
    db.close();

    assert.throws(() => openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME }), /runtime_schema_outdated/);
    assert.equal(userVersion(storePath), 3, "a refusal must not relabel the file it refused to open");
    void before;
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("openDriveSession pre-open failures do not reject settled without a consumer", { timeout: 30_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-drive-preopen-");
  const unhandled: string[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(String(reason));
  };
  process.on("unhandledRejection", onUnhandled);
  const flush = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  try {
    writeFileSync(join(root, ".kxmd", "workflows", "limited.yaml"), `schema: kxmd.workflow.v1
coordinator: coordinator
limits:
  maxTransitions: 2
  maxAgentTimeMs: 1000
steps:
  - id: only
    kind: agent
    agent: implementer
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const scheduler = KxmdRunScheduler.for(context, bundle);
      const held = holdProducer();
      const busyRun = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "busy" });
      const first = await scheduler.openDriveSession(busyRun.run.runId, {
        mode: "simulated",
        createProducer: () => held.producer,
      });
      await assert.rejects(
        () => scheduler.openDriveSession(busyRun.run.runId, {
          mode: "simulated",
          createProducer: () => createKxmdSimulatedProducer(() => ({ outcome: "passed" })),
        }),
        /run_busy/,
      );
      await flush();
      assert.equal(unhandled.length, 0, `run_busy unhandledRejection: ${unhandled.join("; ")}`);
      held.release();
      await first.settled;

      const pinRun = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "pin-fail" });
      await assert.rejects(
        () => scheduler.openDriveSession(pinRun.run.runId, {
          mode: "simulated",
          createProducer: () => {
            throw new Error("createProducer failed before pin");
          },
        }),
        /createProducer failed before pin/,
      );
      await flush();
      assert.equal(unhandled.length, 0, `pin-failure unhandledRejection: ${unhandled.join("; ")}`);

      const handoffRun = acceptKxmdRun(context, bundle, { workflowId: "limited", prompt: "handoff" });
      await assert.rejects(
        () => scheduler.openDriveSession(handoffRun.run.runId, {
          mode: "simulated",
          createProducer: () => createKxmdSimulatedProducer(() => ({ outcome: "passed" })),
        }),
        /run_handoff_required/,
      );
      await flush();
      assert.equal(unhandled.length, 0, `handoff-throw unhandledRejection: ${unhandled.join("; ")}`);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
    removeTempDir(root, stateRoot);
  }
});

test("post-open no-progress throw records failed or cancelled, never bare running", { timeout: 30_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-drive-noprogress-");
  resetPanelSeams();
  const unhandled: string[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(String(reason));
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    kxmdPanelDispatchSeams.skipDispatch = () => true;
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "no-progress" });
      const scheduler = KxmdRunScheduler.for(context, bundle);
      const session = await scheduler.openDriveSession(accepted.run.runId, {
        mode: "simulated",
        createProducer: () => createKxmdSimulatedProducer(() => ({ outcome: "passed" })),
      });
      await assert.rejects(() => session.settled, /drive made no progress/);
      const run = context.eventStore.run(accepted.run.runId);
      assert.notEqual(run?.status, "running", "no-progress must not leave a bare running run");
      assert.ok(run?.status === "failed" || run?.status === "cancelled" || run?.status === "cancelling", `status=${run?.status}`);
      const events = context.eventStore.events(accepted.run.runId, 0, 200);
      assert.equal(
        events.some((event) =>
          event.eventType === "run.cancel_requested"
          || (event.eventType === "run.status_changed" && (event.payload.status === "failed" || event.payload.status === "cancelled"))
        ),
        true,
        "failure must be recorded through a fold-accepted path",
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(unhandled.length, 0, `unhandledRejection: ${unhandled.join("; ")}`);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
    resetPanelSeams();
    removeTempDir(root, stateRoot);
  }
});

test("same-revision bound mutation is rejected while work is admitted or queued", async () => {
  const storePath = join(tmpdir(), `kxmd-owner-bind-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const revision = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  bindKxmdSchedulerPolicy(storePath, 1, revision);
  bindKxmdSchedulerPolicy(storePath, 1, revision);
  const token = admitKxmdRun(storePath, "run_admitted", revision, 1);
  assert.throws(() => bindKxmdSchedulerPolicy(storePath, 3, revision), /scheduler_policy_conflict/);
  bindKxmdSchedulerPolicy(storePath, 1, revision);
  releaseKxmdRun(storePath, "run_admitted", "not-the-token");
  assert.equal(kxmdActiveScheduledRuns(storePath), 1);
  assert.throws(() => bindKxmdSchedulerPolicy(storePath, 3, revision), /scheduler_policy_conflict/);
  releaseKxmdRun(storePath, "run_admitted", token);
  assert.equal(kxmdActiveScheduledRuns(storePath), 0);
  let startQueued: () => void = () => undefined;
  const queuedHold = new Promise<void>((resolve) => {
    startQueued = resolve;
  });
  let queuedStarted = false;
  const queued = enqueueKxmdScheduledRun(storePath, "run_queued", revision, 1, async () => {
    queuedStarted = true;
    await queuedHold;
  });
  await Promise.resolve();
  assert.equal(kxmdActiveScheduledRuns(storePath), 1);
  assert.throws(() => bindKxmdSchedulerPolicy(storePath, 3, revision), /scheduler_policy_conflict/);
  bindKxmdSchedulerPolicy(storePath, 1, revision);
  startQueued();
  await queued;
  assert.equal(queuedStarted, true);
  await Promise.resolve();
  assert.equal(kxmdActiveScheduledRuns(storePath), 0);
  bindKxmdSchedulerPolicy(storePath, 3, revision);
});

test("admission bound 2 rejects duplicates, direct bypass, and a fourth run until a slot opens", { timeout: 30_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-admit-");
  try {
    writeFileSync(join(root, ".kxmd", "project.yaml"), readFileSync(join(root, ".kxmd", "project.yaml"), "utf8").replace(
      "defaultHarness: opencode\n",
      "defaultHarness: opencode\nlimits:\n  maxConcurrentRuns: 2\n",
    ));
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const scheduler = KxmdRunScheduler.for(context, bundle);
      const held = [holdProducer(), holdProducer(), holdProducer(), holdProducer()];
      const runs = ["a", "b", "c", "d"].map((prompt) => acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt }));
      for (const run of runs) pinKxmdCompiledPlan(context, bundle, run.run.runId);
      const first = scheduler.enqueue(runs[0]!.run.runId, held[0]!.producer);
      const second = scheduler.enqueue(runs[1]!.run.runId, held[1]!.producer);
      await Promise.all([held[0]!.started, held[1]!.started]);
      assert.equal(kxmdActiveScheduledRuns(context.eventStore.path), 2);
      const duplicate = scheduler.enqueue(runs[0]!.run.runId, held[0]!.producer);
      await assert.rejects(duplicate, /run_busy/);
      const third = scheduler.enqueue(runs[2]!.run.runId, held[2]!.producer);
      const waitUntil = async (predicate: () => boolean, label: string) => {
        const deadline = Date.now() + 5_000;
        while (!predicate()) {
          if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      };
      await waitUntil(() => kxmdQueuedScheduledRuns(context.eventStore.path) === 1, "third run queued");
      const bypass = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "bypass" });
      pinKxmdCompiledPlan(context, bundle, bypass.run.runId);
      await assert.rejects(() => driveKxmdRun(context, bypass.run.runId, outcomes(["passed"])), /run_admission_exceeded/);
      const fourth = scheduler.enqueue(runs[3]!.run.runId, held[3]!.producer);
      await waitUntil(() => kxmdQueuedScheduledRuns(context.eventStore.path) === 2, "fourth run queued");
      let thirdStarted = false;
      void held[2]!.started.then(() => {
        thirdStarted = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(thirdStarted, false);
      held[0]!.release();
      await first;
      await held[2]!.started;
      assert.equal(thirdStarted, true);
      assert.equal(kxmdActiveScheduledRuns(context.eventStore.path), 2);
      held[1]!.release();
      held[2]!.release();
      held[3]!.release();
      await Promise.all([second, third, fourth]);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("restart after a real child-process executing commit is unreconciled", { timeout: 20_000 }, async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-restart-");
  const fixture = resolve(repoRoot, "test/fixtures/engine/commit-executing-then-exit.ts");
  let childPid: number | undefined;
  try {
    const bundle = loadKxmdProject(root);
    const setup = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    let runId: string;
    try {
      const accepted = acceptKxmdRun(setup, bundle, { workflowId: "one-step", prompt: "restart" });
      pinKxmdCompiledPlan(setup, bundle, accepted.run.runId);
      runId = accepted.run.runId;
    } finally {
      closeKxmdRuntimeContext(setup);
    }
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--experimental-strip-types",
        fixture,
        JSON.stringify({ projectRoot: root, stateRoot, homeRuntimeId: HOME, runId }),
      ],
      { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    childPid = child.pid;
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 12_000);
    const closed = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveClose) => {
      child.once("close", (code, signal) => resolveClose({ code, signal }));
    });
    clearTimeout(timer);
    assert.equal(timedOut, false, `child still running\n${stdout}\n${stderr}`);
    assert.equal(closed.signal, null, `child signaled ${closed.signal}\n${stdout}\n${stderr}`);
    assert.equal(closed.code, 0, `child exit ${closed.code}\n${stdout}\n${stderr}`);
    assert.match(stdout, /executing/);
    assert.equal(processAlive(childPid), false, `residual process ${childPid}`);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const before = context.eventStore.events(runId, 0, 1_000);
      assert.equal(before.some((event) => event.eventType === "attempt.status_changed" && event.payload.status === "executing"), true);
      const orphan = await stepKxmdRun(context, runId, outcomes(["passed"]));
      assert.equal(orphan.handoff?.reason, "attempt_unreconciled");
      const again = await stepKxmdRun(context, runId, outcomes(["passed"]));
      assert.equal(again.handoff?.reason, "attempt_unreconciled");
      assert.equal(context.eventStore.events(runId, 0, 1_000).length, before.length);
      const pending = cancelKxmdRun(context, runId);
      assert.equal(pending.run.status, "cancelling");
      const foreign = await stepKxmdRun(context, runId, outcomes(["passed"]));
      assert.equal(foreign.handoff?.reason, "attempt_unreconciled");
      const stored = context.eventStore.runState(runId)!;
      const rebuilt = rebuildKxmdRunProjection(context, runId);
      assert.equal(context.eventStore.runState(runId)!.state, stored.state);
      assert.equal(rebuilt.status, "cancelling");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    if (childPid !== undefined && processAlive(childPid)) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    removeTempDir(root, stateRoot);
  }
});

function processAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test(`store brakes: registry v1 stays valid; event store v${KXMD_EVENT_STORE_SCHEMA_VERSION}; v1/v2/v99/shape fail closed`, () => {
  const { root, stateRoot } = engineProject("kxmd-engine-store-");
  try {
    const paths = kxmdRuntimePaths({ stateRoot });
    const registry = new KxmdRuntimeRegistry(paths.registryDb);
    assert.equal(userVersion(paths.registryDb), KXMD_REGISTRY_SCHEMA_VERSION);
    registry.close();
    const registryAgain = new KxmdRuntimeRegistry(paths.registryDb);
    registryAgain.close();

    const storePath = join(stateRoot, "fresh-events.db");
    const store = new KxmdRunEventStore(storePath);
    assert.equal(userVersion(storePath), KXMD_EVENT_STORE_SCHEMA_VERSION);
    store.close();

    const v1 = join(stateRoot, "v1-events.db");
    const old = new DatabaseSync(v1);
    old.exec(`
      CREATE TABLE runs (run_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, home_runtime_id TEXT NOT NULL, workflow_id TEXT NOT NULL, prompt_sha256 TEXT NOT NULL, status TEXT NOT NULL, config_revision TEXT NOT NULL, memory_revision TEXT, executor_policy_revision TEXT NOT NULL, tool_policy_revision TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
      CREATE TABLE events (project_id TEXT NOT NULL, run_id TEXT NOT NULL, sequence INTEGER NOT NULL, event_id TEXT NOT NULL UNIQUE, event_type TEXT NOT NULL, command_id TEXT, occurred_at TEXT NOT NULL, recorded_at TEXT NOT NULL, monotonic_ns INTEGER NOT NULL, config_revision TEXT NOT NULL, memory_revision TEXT, executor_policy_revision TEXT NOT NULL, tool_policy_revision TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (project_id, run_id, sequence)) STRICT;
      CREATE TABLE commands (command_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, result TEXT NOT NULL, recorded_at TEXT NOT NULL) STRICT;
      PRAGMA user_version = 1;
    `);
    old.close();
    // Spelled from the constant, not a literal: the brake must still say
    // "fail closed" after a reviewed version bump instead of going red on
    // wording.
    assert.throws(
      () => new KxmdRunEventStore(v1),
      new RegExp(`runtime_schema_outdated[\\s\\S]*is schema version 1; this build requires ${KXMD_EVENT_STORE_SCHEMA_VERSION}`),
    );

    const v2 = join(stateRoot, "v2-events.db");
    const prior = new DatabaseSync(v2);
    prior.exec("PRAGMA user_version = 2");
    prior.close();
    assert.throws(
      () => new KxmdRunEventStore(v2),
      (error: unknown) => {
        // Pin the whole recovery story, not just the code: an operator reading this message
        // must be sent to the process that owns the store, and told plainly that init will not
        // rebuild it. Wording drift here used to be free.
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /runtime_schema_outdated/);
        assert.match(message, new RegExp(`this build requires ${KXMD_EVENT_STORE_SCHEMA_VERSION}`));
        assert.match(message, /start fresh/);
        assert.match(message, /kxmd hub start/);
        assert.match(message, /Runtime for event stores/);
        assert.match(message, /registry copy from schema 1 to 2 is the one exception/);
        assert.match(message, /`kxmd init` is project-only and rebuilds no database/);
        assert.doesNotMatch(message, /or re-run `kxmd init`/, "init must not be offered as a database recovery path");
        return true;
      },
    );

    const newer = join(stateRoot, "v99-events.db");
    const bump = new DatabaseSync(newer);
    bump.exec("PRAGMA user_version = 99");
    bump.close();
    assert.throws(() => new KxmdRunEventStore(newer), /runtime_schema_newer/);

    const stray = join(stateRoot, "v0-stray.db");
    const strayDb = new DatabaseSync(stray);
    strayDb.exec("CREATE TABLE leftover (id TEXT PRIMARY KEY) STRICT");
    strayDb.close();
    assert.throws(() => new KxmdRunEventStore(stray), /runtime_schema_shape_invalid/);

    const dropped = join(stateRoot, "v2-dropped.db");
    const good = new KxmdRunEventStore(dropped);
    good.close();
    const drop = new DatabaseSync(dropped);
    drop.exec("DROP TABLE run_plans");
    drop.close();
    assert.throws(() => new KxmdRunEventStore(dropped), /runtime_schema_shape_invalid/);
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("illegal folds fail closed", () => {
  const run: KxmdRunRecord = {
    runId: "run_01JILLEGAL00000000000000000",
    projectId: "prj_01JENGINE00000000000000000",
    homeRuntimeId: HOME,
    workflowId: "agent-only",
    promptSha256: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    status: "created",
    configRevision: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    memoryRevision: "ctxrev_absent",
    executorPolicyRevision: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    toolPolicyRevision: "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
  };
  const created = event(run, 1, "run.created", { workflowId: "agent-only", status: "created", promptHash: run.promptSha256, repositoryIds: [], executorIds: [] });
  assert.equal(foldKxmdRunState(run, undefined, [created]).status, "created");
  assert.throws(() => foldKxmdRunState(run, undefined, [created, event(run, 2, "run.created", created.payload)]), /run_events_illegal/);
  const completed = [
    created,
    event(run, 2, "run.status_changed", { status: "cancelled", reason: "operator_cancel" }),
    event(run, 3, "run.status_changed", { status: "running" }),
  ];
  assert.throws(() => foldKxmdRunState(run, undefined, completed), /run_events_illegal/);
  assert.throws(() => foldKxmdRunState(run, undefined, [created, event(run, 2, "step.entered", { stepId: "a", stepAttempt: 1, status: "pending" })]), /run_plan_missing|run_events_illegal/);
  const skip = [
    created,
    event(run, 2, "run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" }),
    event(run, 4, "run.status_changed", { status: "cancelled", reason: "operator_cancel" }),
  ];
  assert.throws(() => foldKxmdRunState(run, undefined, skip), /run_events_illegal/);
  const foreign = event({ ...run, homeRuntimeId: "rtm_01JOTHER00000000000000000" }, 1, "run.created", created.payload);
  assert.throws(() => foldKxmdRunState(run, undefined, [foreign]), /run_event_owner_mismatch/);
  const plan = compileKxmdWorkflow({
    id: "agent-only",
    value: parseRestrictedYaml(readFileSync(join(fixtureDir, "agent-only.yaml"), "utf8"), "agent-only.yaml"),
  });
  const oneStep = compileKxmdWorkflow({
    id: "one-step",
    value: parseRestrictedYaml(readFileSync(join(fixtureDir, "one-step.yaml"), "utf8"), "one-step.yaml"),
  });
  const durationPlan = compileKxmdWorkflow({
    id: "duration",
    value: parseRestrictedYaml(`schema: kxmd.workflow.v1
coordinator: coordinator
limits:
  maxTransitions: 2
  maxRunDurationMs: 100
steps:
  - id: only
    kind: agent
    agent: implementer
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`, "duration.yaml"),
  });
  const durationRun = { ...run, workflowId: "duration" };
  const durationRunning = [
    event(durationRun, 1, "run.created", { workflowId: "duration", status: "created", promptHash: durationRun.promptSha256, repositoryIds: [], executorIds: [] }),
    event(durationRun, 2, "run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH }),
    event(durationRun, 3, "run.status_changed", { status: "running" }),
  ];
  assert.throws(
    () => foldKxmdRunState(durationRun, durationPlan, [
      ...durationRunning,
      event(durationRun, 4, "run.cancel_requested", {
        actor: { kind: "runtime", id: HOME },
        reason: "budget_run_duration",
        budget: { budgetMs: 100, elapsedMs: 50, source: "workflow" },
      }),
    ]),
    /run_events_illegal/,
  );
  assert.throws(
    () => foldKxmdRunState(durationRun, durationPlan, [
      ...durationRunning,
      event(durationRun, 4, "run.cancel_requested", {
        actor: { kind: "runtime", id: HOME },
        reason: "budget_run_duration",
        budget: { budgetMs: 50, elapsedMs: 100, source: "workflow" },
      }),
    ]),
    /run_events_illegal/,
  );
  assert.throws(
    () => foldKxmdRunState(durationRun, durationPlan, [
      ...durationRunning,
      event(durationRun, 4, "run.cancel_requested", {
        actor: { kind: "runtime", id: HOME },
        reason: "budget_run_duration",
        budget: { budgetMs: 100, elapsedMs: 100, source: "project" },
      }),
    ]),
    /run_events_illegal/,
  );
  const legalBudgetCancel = foldKxmdRunState(durationRun, durationPlan, [
    ...durationRunning,
    event(durationRun, 4, "run.cancel_requested", {
      actor: { kind: "runtime", id: HOME },
      reason: "budget_run_duration",
      budget: { budgetMs: 100, elapsedMs: 100, source: "workflow" },
    }),
    event(durationRun, 5, "run.status_changed", { status: "cancelling", reason: "budget_run_duration" }),
    event(durationRun, 6, "run.status_changed", { status: "cancelled", reason: "budget_run_duration" }),
  ]);
  assert.equal(legalBudgetCancel.status, "cancelled");
  assert.equal(legalBudgetCancel.terminalReason, "budget_run_duration");
  assert.ok(legalBudgetCancel.runningSince);
  const oneStepRun = { ...run, workflowId: "one-step" };
  const running = [
    created,
    event(run, 2, "run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH }),
    event(run, 3, "run.status_changed", { status: "running" }),
    event(run, 4, "step.entered", { stepId: "a", stepAttempt: 1, status: "pending" }),
    event(run, 5, "step.status_changed", { stepId: "a", status: "preparing", previousStatus: "pending" }),
    event(run, 6, "assignment.created", { assignmentId: ASG, stepId: "a", stepAttempt: 1, status: "created" }),
    event(run, 7, "assignment.executing", { assignmentId: ASG, status: "executing" }),
  ];
  assert.throws(() => foldKxmdRunState(run, plan, running), /run_events_illegal/);

  assert.equal(foldKxmdRunState(run, plan, foldPrefix(run, plan, "running")).status, "running");
  const runningEvents = foldPrefix(run, plan, "running");
  const driveOpened = foldKxmdRunState(run, plan, [
    ...runningEvents,
    event(run, runningEvents.length + 1, "run.drive_opened", { driveId: "drv_0123456789abcdef01234567", mode: "simulated" }),
  ]);
  assert.equal(driveOpened.drive?.driveId, "drv_0123456789abcdef01234567");
  const completedEvents = foldPrefix(oneStepRun, oneStep, "completed");
  assert.throws(
    () => foldKxmdRunState(oneStepRun, oneStep, [
      ...completedEvents,
      event(oneStepRun, completedEvents.length + 1, "run.drive_opened", { driveId: "drv_0123456789abcdef01234567", mode: "simulated" }),
    ]),
    /run_events_illegal/,
  );
  const executingState = foldKxmdRunState(run, plan, foldPrefix(run, plan, "executing"));
  assert.equal(executingState.schema, "kxmd.run-state.v2");
  assert.equal(FOLD_PANEL_BOUND, 1);
  assert.deepEqual(executingState.currentStep?.panel.order, [ASG]);
  assert.equal(executingState.currentStep?.assignmentId, ASG);
  assert.equal(executingState.currentStep?.attemptId, ATM);
  assert.equal(executingState.currentStep?.assignmentStatus, "executing");
  assert.equal(executingState.currentStep?.attemptStatus, "executing");
  assert.equal(executingState.currentStep?.panel.assignments[ASG]?.currentAttemptId, ATM);
  assert.equal(executingState.currentStep?.panel.assignments[ASG]?.attempts[ATM]?.status, "executing");
  const starting = foldPrefix(run, plan, "executing").slice(0, 10);
  assert.equal(foldKxmdRunState(run, plan, starting).currentStep?.attemptStatus, "starting");
  assert.equal(
    foldKxmdRunState(run, plan, [
      ...starting,
      event(run, starting.length + 1, "run.status_changed", { status: "failed", reason: "executing_unrecorded" }),
    ]).status,
    "failed",
  );
  const executingUnrecorded = foldPrefix(run, plan, "executing");
  assert.throws(
    () => foldKxmdRunState(run, plan, [
      ...executingUnrecorded,
      event(run, executingUnrecorded.length + 1, "run.status_changed", { status: "failed", reason: "executing_unrecorded" }),
    ]),
    /run_events_illegal/,
  );
  const cancelledSelected = compileKxmdWorkflow({
    id: "cancel-terminal",
    value: {
      schema: "kxmd.workflow.v1",
      coordinator: "coordinator",
      steps: [{
        id: "only",
        kind: "agent",
        agent: "implementer",
        on: {
          aborted: { target: "$terminal", terminalStatus: "cancelled" },
          passed: { target: "$terminal", terminalStatus: "completed" },
        },
      }],
    },
  });
  const cancelRun = { ...run, workflowId: "cancel-terminal" };
  const selectedCancel = foldPrefix(cancelRun, cancelledSelected, "completed").map((item) => {
    if (item.eventType === "assignment.result_recorded") {
      return event(cancelRun, item.sequence, item.eventType, { assignmentId: ASG, resultClass: "outcome", outcome: "aborted", status: "result_recorded" });
    }
    if (item.eventType === "assignment.terminal") {
      return event(cancelRun, item.sequence, item.eventType, { assignmentId: ASG, outcome: "aborted", status: "terminal" });
    }
    if (item.eventType === "step.outcome_recorded") {
      return event(cancelRun, item.sequence, item.eventType, { stepId: "only", stepAttempt: 1, outcome: "aborted" });
    }
    if (item.eventType === "step.status_changed" && item.payload.status === "passed") {
      return event(cancelRun, item.sequence, item.eventType, { stepId: "only", status: "cancelled", previousStatus: "running" });
    }
    if (item.eventType === "step.transitioned") {
      return event(cancelRun, item.sequence, item.eventType, { fromStepId: "only", status: "cancelled", outcome: "aborted" });
    }
    if (item.eventType === "run.status_changed" && item.payload.status === "completed") {
      return event(cancelRun, item.sequence, item.eventType, { status: "cancelled" });
    }
    return item.eventType === "run.created"
      ? event(cancelRun, 1, "run.created", { workflowId: "cancel-terminal", status: "created", promptHash: cancelRun.promptSha256, repositoryIds: [], executorIds: [] })
      : item;
  });
  assert.equal(foldKxmdRunState(cancelRun, cancelledSelected, selectedCancel).status, "cancelled");

  const illegal = (history: KxmdRunEvent[], compiled = plan, record = run) => {
    assert.throws(() => foldKxmdRunState(record, compiled, history), /run_events_illegal/);
  };
  illegal([event(run, 1, "run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH })]);
  illegal([
    created,
    event(run, 2, "run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH }),
    event(run, 3, "run.status_changed", { status: "running" }),
    event(run, 4, "run.status_changed", { status: "completed" }),
  ]);
  const executing = foldPrefix(run, plan, "executing");
  illegal([
    ...executing,
    event(run, executing.length + 1, "run.status_changed", { status: "completed" }),
  ]);
  const accepted = foldPrefix(run, plan, "running").concat([
    event(run, 7, "assignment.accepted", { assignmentId: "asg_01JFOREIGN000000000000000", status: "accepted" }),
  ]);
  // running prefix already created the assignment at seq 6; replace with a foreign accepted id
  illegal([
    ...foldPrefix(run, plan, "running").slice(0, 6),
    event(run, 7, "assignment.accepted", { assignmentId: "asg_01JFOREIGN000000000000000", status: "accepted" }),
  ]);
  void accepted;
  const outcomeOnce = foldPrefix(run, plan, "outcome");
  illegal([
    ...outcomeOnce,
    event(run, outcomeOnce.length + 1, "step.outcome_recorded", { stepId: "a", stepAttempt: 1, outcome: "passed" }),
  ]);
  const runningStep = foldPrefix(run, plan, "executing");
  illegal([
    ...runningStep,
    event(run, runningStep.length + 1, "attempt.status_changed", { attemptId: ATM, status: "settling" }),
    event(run, runningStep.length + 2, "assignment.result_recorded", { assignmentId: ASG, resultClass: "outcome", outcome: "passed", status: "result_recorded" }),
    event(run, runningStep.length + 3, "attempt.status_changed", { attemptId: ATM, status: "terminal" }),
    event(run, runningStep.length + 4, "assignment.terminal", { assignmentId: ASG, outcome: "passed", status: "terminal" }),
    event(run, runningStep.length + 5, "step.outcome_recorded", { stepId: "a", stepAttempt: 1, outcome: "passed" }),
    event(run, runningStep.length + 6, "step.transitioned", { fromStepId: "a", toStepId: "b", outcome: "passed" }),
  ]);
  const result = foldPrefix(run, plan, "result");
  illegal([
    ...result,
    event(run, result.length + 1, "attempt.status_changed", { attemptId: ATM, status: "terminal" }),
    event(run, result.length + 2, "assignment.terminal", { assignmentId: ASG, outcome: "failed", status: "terminal" }),
  ]);
  illegal([
    created,
    event(run, 2, "run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH }),
    event(run, 3, "run.status_changed", { status: "running" }),
    event(run, 4, "run.status_changed", { status: "cancelled" }),
  ]);
  illegal([
    ...executing,
    event(run, executing.length + 1, "run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" }),
    event(run, executing.length + 2, "run.status_changed", { status: "cancelling", reason: "operator_cancel" }),
    event(run, executing.length + 3, "run.status_changed", { status: "cancelled", reason: "operator_cancel" }),
  ]);
  illegal([
    created,
    event(run, 2, "run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH }),
    event(run, 3, "run.status_changed", { status: "running" }),
    event(run, 4, "run.status_changed", { status: "waiting" }),
  ]);
  illegal([
    created,
    event(run, 2, "run.status_changed", { status: "cancelled", reason: "operator_cancel" }),
  ]);
  illegal([
    created,
    event(run, 2, "run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH }),
    event(run, 3, "run.status_changed", { status: "cancelled", reason: "operator_cancel" }),
  ]);
  const operatorCreated = [
    created,
    event(run, 2, "run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" }),
    event(run, 3, "run.status_changed", { status: "cancelled", reason: "operator_cancel" }),
  ];
  const cancelledCreated = foldKxmdRunState(run, undefined, operatorCreated);
  assert.equal(cancelledCreated.status, "cancelled");
  assert.equal(cancelledCreated.cancelRequested, true);
  assert.equal(foldKxmdRunState(oneStepRun, oneStep, foldPrefix(oneStepRun, oneStep, "completed")).status, "completed");
  const afterAssignment = foldPrefix(run, plan, "executing").slice(0, 6);
  illegal([
    ...afterAssignment,
    event(run, afterAssignment.length + 1, "assignment.created", { assignmentId: "asg_01JSECOND0000000000000000", stepId: "a", stepAttempt: 1, status: "created" }),
  ]);
  const afterAttempt = foldPrefix(run, plan, "executing").slice(0, 8);
  illegal([
    ...afterAttempt,
    event(run, afterAttempt.length + 1, "attempt.created", { attemptId: "atm_01JSECOND00000000000000", assignmentId: ASG, status: "created" }),
  ]);
  illegal([
    ...foldPrefix(run, plan, "executing"),
    event(run, foldPrefix(run, plan, "executing").length + 1, "attempt.status_changed", { attemptId: "atm_01JUNKNOWN0000000000000", status: "settling" }),
  ]);
});

test("U2a-1 join-all panel fold owns per-assignment results", () => {
  const run: KxmdRunRecord = {
    runId: "run_01JPANEL000000000000000000",
    projectId: "prj_01JENGINE00000000000000000",
    homeRuntimeId: HOME,
    workflowId: "panel",
    promptSha256: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    status: "created",
    configRevision: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    memoryRevision: "ctxrev_absent",
    executorPolicyRevision: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    toolPolicyRevision: "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
  };
  const illegal = (history: KxmdRunEvent[], compiled: ReturnType<typeof compileKxmdWorkflow>, record = run) => {
    assert.throws(() => foldKxmdRunState(record, compiled, history), /run_events_illegal/);
  };

  const panel = compilePanelPlan({ maximum: 2, maxParallel: 2 });
  const afterFirst = panelPrefix(run, panel, [{ id: ASG, attempt: ATM }], "created");
  const twoCreated = [
    ...afterFirst,
    event(run, afterFirst.length + 1, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ];
  assert.deepEqual(foldKxmdRunState(run, panel, twoCreated).currentStep?.panel.order, [ASG, ASG2]);

  const boundOne = compilePanelPlan({ maximum: 1, maxParallel: 1 });
  illegal([
    ...panelPrefix(run, boundOne, [{ id: ASG, attempt: ATM }], "created"),
    event(run, 7, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ], boundOne);

  const gate = compilePanelPlan({ kind: "gate", maximum: 2, maxParallel: 2 });
  illegal([
    ...panelPrefix(run, gate, [{ id: ASG, attempt: ATM }], "created"),
    event(run, 7, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ], gate);

  const quorum = compilePanelPlan({ maximum: 2, maxParallel: 2, joinStrategy: "quorum" });
  illegal([
    ...panelPrefix(run, quorum, [{ id: ASG, attempt: ATM }], "created"),
    event(run, 7, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ], quorum);

  const approval = compilePanelPlan({ kind: "approval", maximum: 2, maxParallel: 2 });
  illegal([
    ...panelPrefix(run, approval, [{ id: ASG, attempt: ATM }], "created"),
    event(run, 7, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ], approval);

  const twoStarting = panelPrefix(run, panel, [
    { id: ASG, attempt: ATM },
    { id: ASG2, attempt: ATM2 },
  ], "starting");
  illegal([
    ...twoStarting,
    event(run, twoStarting.length + 1, "attempt.status_changed", { attemptId: ATM, status: "settling" }),
  ], panel);

  const mixedAThenB = panelMembers(run, panel, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
    { id: ASG2, attempt: ATM2, resultClass: "outcome", outcome: "failed", terminalOutcome: "failed" },
  ]);
  assert.equal(foldKxmdRunState(run, panel, mixedAThenB.terminal).currentStep?.panel.assignments[ASG]?.attempts[ATM]?.outcome, "passed");
  assert.equal(foldKxmdRunState(run, panel, mixedAThenB.terminal).currentStep?.panel.assignments[ASG2]?.attempts[ATM2]?.outcome, "failed");
  illegal([...mixedAThenB.beforeFirstTerminal, event(run, mixedAThenB.beforeFirstTerminal.length + 1, "assignment.terminal", { assignmentId: ASG, outcome: "failed", status: "terminal" })], panel);

  const mixedBThenA = panelMembers(run, panel, [
    { id: ASG2, attempt: ATM2, resultClass: "outcome", outcome: "failed", terminalOutcome: "failed" },
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
  ]);
  illegal([...mixedBThenA.beforeFirstTerminal, event(run, mixedBThenA.beforeFirstTerminal.length + 1, "assignment.terminal", { assignmentId: ASG2, outcome: "passed", status: "terminal" })], panel);

  const bothPassed = panelMembers(run, panel, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
    { id: ASG2, attempt: ATM2, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
  ]);
  const passedOutcome = [
    ...bothPassed.terminal,
    event(run, bothPassed.terminal.length + 1, "step.outcome_recorded", { stepId: "only", stepAttempt: 1, outcome: "passed" }),
  ];
  assert.equal(foldKxmdRunState(run, panel, passedOutcome).currentStep?.outcome, "passed");
  const passedStep = [
    ...passedOutcome,
    event(run, passedOutcome.length + 1, "step.status_changed", { stepId: "only", status: "passed", previousStatus: "running" }),
  ];
  assert.equal(foldKxmdRunState(run, panel, passedStep).currentStep?.status, "passed");
  illegal([...passedOutcome, event(run, passedOutcome.length + 1, "step.outcome_recorded", { stepId: "only", stepAttempt: 1, outcome: "passed" })], panel);

  illegal([...mixedAThenB.terminal, event(run, mixedAThenB.terminal.length + 1, "step.outcome_recorded", { stepId: "only", stepAttempt: 1, outcome: "passed" })], panel);
  const conflictFailed = [
    ...mixedAThenB.terminal,
    event(run, mixedAThenB.terminal.length + 1, "step.status_changed", { stepId: "only", status: "failed", previousStatus: "running" }),
  ];
  assert.equal(foldKxmdRunState(run, panel, conflictFailed).currentStep?.status, "failed");
  illegal([
    ...conflictFailed,
    event(run, conflictFailed.length + 1, "step.transitioned", { fromStepId: "only", status: "failed", outcome: "failed" }),
  ], panel);
  assert.equal(foldKxmdRunState(run, panel, [
    ...conflictFailed,
    event(run, conflictFailed.length + 1, "run.status_changed", { status: "failed", reason: "join_conflict" }),
  ]).status, "failed");

  const custom = compilePanelPlan({
    maximum: 2,
    maxParallel: 2,
    outcomes: {
      passed: { target: "$terminal", terminalStatus: "completed" },
      failed: { target: "$terminal", terminalStatus: "failed" },
      "needs-work": { target: "$terminal", terminalStatus: "failed" },
    },
  });
  const customMembers = panelMembers(run, custom, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "needs-work", terminalOutcome: "needs-work" },
    { id: ASG2, attempt: ATM2, resultClass: "outcome", outcome: "needs-work", terminalOutcome: "needs-work" },
  ]);
  const customOutcome = [
    ...customMembers.terminal,
    event(run, customMembers.terminal.length + 1, "step.outcome_recorded", { stepId: "only", stepAttempt: 1, outcome: "needs-work" }),
  ];
  assert.equal(foldKxmdRunState(run, custom, customOutcome).currentStep?.outcome, "needs-work");
  illegal([...customOutcome, event(run, customOutcome.length + 1, "step.status_changed", { stepId: "only", status: "passed", previousStatus: "running" })], custom);

  const unknownMix = panelMembers(run, panel, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
    { id: ASG2, attempt: ATM2, resultClass: "outcome_unknown", terminalOutcome: "failed" },
  ]);
  illegal([...unknownMix.terminal, event(run, unknownMix.terminal.length + 1, "step.outcome_recorded", { stepId: "only", stepAttempt: 1, outcome: "passed" })], panel);
  illegal([...unknownMix.terminal, event(run, unknownMix.terminal.length + 1, "step.outcome_recorded", { stepId: "only", stepAttempt: 1, outcome: "failed" })], panel);
  const unknownFailed = [
    ...unknownMix.terminal,
    event(run, unknownMix.terminal.length + 1, "step.status_changed", { stepId: "only", status: "failed", previousStatus: "running" }),
  ];
  assert.equal(foldKxmdRunState(run, panel, unknownFailed).currentStep?.status, "failed");
  illegal([
    ...unknownFailed,
    event(run, unknownFailed.length + 1, "step.transitioned", { fromStepId: "only", status: "failed", outcome: "failed" }),
  ], panel);
  assert.equal(foldKxmdRunState(run, panel, [
    ...unknownFailed,
    event(run, unknownFailed.length + 1, "run.status_changed", { status: "failed", reason: "outcome_unknown" }),
  ]).status, "failed");

  const rejectedCancel = panelMembers(run, panel, [
    { id: ASG, attempt: ATM, resultClass: "producer_rejected", terminalOutcome: "failed" },
    { id: ASG2, attempt: ATM2, resultClass: "cancelled", terminalOutcome: "cancelled" },
  ]);
  illegal([...rejectedCancel.terminal, event(run, rejectedCancel.terminal.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" })], panel);
  const rejectedFailed = [
    ...rejectedCancel.terminal,
    event(run, rejectedCancel.terminal.length + 1, "step.status_changed", { stepId: "only", status: "failed", previousStatus: "running" }),
  ];
  assert.equal(foldKxmdRunState(run, panel, rejectedFailed).currentStep?.status, "failed");
  illegal([
    ...rejectedFailed,
    event(run, rejectedFailed.length + 1, "step.transitioned", { fromStepId: "only", status: "failed", outcome: "failed" }),
  ], panel);

  const allCancelled = panelMembers(run, panel, [
    { id: ASG, attempt: ATM, resultClass: "cancelled", terminalOutcome: "cancelled" },
    { id: ASG2, attempt: ATM2, resultClass: "cancelled", terminalOutcome: "cancelled" },
  ], { cancelRequested: true });
  illegal([...allCancelled.terminal, event(run, allCancelled.terminal.length + 1, "step.status_changed", { stepId: "only", status: "passed", previousStatus: "running" })], panel);
  const cancelledStep = [
    ...allCancelled.terminal,
    event(run, allCancelled.terminal.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" }),
  ];
  assert.equal(foldKxmdRunState(run, panel, cancelledStep).currentStep?.status, "cancelled");

  const minTwo = compilePanelPlan({ minimum: 2, maximum: 2, maxParallel: 2 });
  const oneOfTwo = panelMembers(run, minTwo, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
  ]);
  illegal([...oneOfTwo.terminal, event(run, oneOfTwo.terminal.length + 1, "step.status_changed", { stepId: "only", status: "passed", previousStatus: "running" })], minTwo);
  illegal([...oneOfTwo.terminal, event(run, oneOfTwo.terminal.length + 1, "step.status_changed", { stepId: "only", status: "failed", previousStatus: "running" })], minTwo);
  illegal([...oneOfTwo.terminal, event(run, oneOfTwo.terminal.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" })], minTwo);

  const { events: drainEvents, push: drainPush } = panelPush(run);
  panelBootstrap(drainPush, run, true);
  drainPush("assignment.created", { assignmentId: ASG, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created" });
  drainPush("assignment.created", { assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created" });
  drainPush("run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" });
  illegal([...drainEvents, event(run, drainEvents.length + 1, "step.outcome_recorded", { stepId: "only", stepAttempt: 1, outcome: "passed" })], panel);
  illegal([
    ...drainEvents,
    event(run, drainEvents.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" }),
  ], panel);

  const statusMatrix = compilePanelPlan({
    maximum: 2,
    maxParallel: 2,
    outcomes: {
      passed: { target: "$terminal", terminalStatus: "completed" },
      failed: { target: "$terminal", terminalStatus: "failed" },
      "needs-work": { target: "$terminal", terminalStatus: "failed" },
      cancelled: { target: "$terminal", terminalStatus: "cancelled" },
    },
  });
  const expectedJoinStatus = (outcome: string) => outcome === "passed" ? "passed" : outcome === "cancelled" ? "cancelled" : "failed";
  for (const outcome of ["passed", "needs-work", "cancelled"] as const) {
    const replay = panelMembers(run, statusMatrix, [
      { id: ASG, attempt: ATM, resultClass: "outcome", outcome, terminalOutcome: outcome },
      { id: ASG2, attempt: ATM2, resultClass: "outcome", outcome, terminalOutcome: outcome },
    ]);
    for (const status of ["passed", "failed", "cancelled"] as const) {
      const history = [
        ...replay.terminal,
        event(run, replay.terminal.length + 1, "step.status_changed", { stepId: "only", status, previousStatus: "running" }),
      ];
      if (status === expectedJoinStatus(outcome)) {
        assert.equal(foldKxmdRunState(run, statusMatrix, history).currentStep?.status, status);
      } else {
        illegal(history, statusMatrix);
      }
    }
  }

  const terminalThenCreated = panelMembers(run, panel, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
  ]);
  const mixedOwners = [
    ...terminalThenCreated.terminal,
    event(run, terminalThenCreated.terminal.length + 1, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ];
  illegal([...mixedOwners, event(run, mixedOwners.length + 1, "step.status_changed", { stepId: "only", status: "passed", previousStatus: "running" })], panel);
  illegal([...mixedOwners, event(run, mixedOwners.length + 1, "step.status_changed", { stepId: "only", status: "failed", previousStatus: "running" })], panel);
  illegal([...mixedOwners, event(run, mixedOwners.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" })], panel);

  const { events: undersizedCreatedEvents, push: undersizedCreatedPush } = panelPush(run);
  panelBootstrap(undersizedCreatedPush, run, true);
  undersizedCreatedPush("assignment.created", { assignmentId: ASG, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created" });
  undersizedCreatedPush("run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" });
  illegal([...undersizedCreatedEvents, event(run, undersizedCreatedEvents.length + 1, "step.status_changed", { stepId: "only", status: "passed", previousStatus: "running" })], minTwo);
  illegal([...undersizedCreatedEvents, event(run, undersizedCreatedEvents.length + 1, "step.status_changed", { stepId: "only", status: "failed", previousStatus: "running" })], minTwo);
  illegal([...undersizedCreatedEvents, event(run, undersizedCreatedEvents.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" })], minTwo);

  const serial = compilePanelPlan({ maximum: 3, maxParallel: 1 });
  const firstStarting = panelPrefix(run, serial, [{ id: ASG, attempt: ATM }], "starting");
  const secondCreated = [
    ...firstStarting,
    event(run, firstStarting.length + 1, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
    event(run, firstStarting.length + 2, "assignment.accepted", { assignmentId: ASG2, status: "accepted" }),
    event(run, firstStarting.length + 3, "attempt.created", { attemptId: ATM2, assignmentId: ASG2, status: "created" }),
    event(run, firstStarting.length + 4, "assignment.dispatched", { assignmentId: ASG2, capabilityHash: PLAN_HASH, status: "dispatched" }),
  ];
  illegal([...secondCreated, event(run, secondCreated.length + 1, "attempt.status_changed", { attemptId: ATM2, status: "starting" })], serial);
  const firstSettled = panelMembers(run, serial, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
  ]);
  const admitAfter = [
    ...firstSettled.terminal,
    event(run, firstSettled.terminal.length + 1, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
    event(run, firstSettled.terminal.length + 2, "assignment.accepted", { assignmentId: ASG2, status: "accepted" }),
    event(run, firstSettled.terminal.length + 3, "attempt.created", { attemptId: ATM2, assignmentId: ASG2, status: "created" }),
    event(run, firstSettled.terminal.length + 4, "assignment.dispatched", { assignmentId: ASG2, capabilityHash: PLAN_HASH, status: "dispatched" }),
    event(run, firstSettled.terminal.length + 5, "attempt.status_changed", { attemptId: ATM2, status: "starting" }),
  ];
  assert.equal(foldKxmdRunState(run, serial, admitAfter).currentStep?.panel.assignments[ASG2]?.attempts[ATM2]?.status, "starting");

  const third = compilePanelPlan({ maximum: 2, maxParallel: 2 });
  const twoAssignments = panelPrefix(run, third, [
    { id: ASG, attempt: ATM },
    { id: ASG2, attempt: ATM2 },
  ], "created-both");
  illegal([
    ...twoAssignments,
    event(run, twoAssignments.length + 1, "assignment.created", {
      assignmentId: "asg_01JASSIGN30000000000000000", stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ], third);

  const secondAttempt = panelPrefix(run, panel, [{ id: ASG, attempt: ATM }], "created");
  const afterAttempt = [
    ...secondAttempt,
    event(run, secondAttempt.length + 1, "assignment.accepted", { assignmentId: ASG, status: "accepted" }),
    event(run, secondAttempt.length + 2, "attempt.created", { attemptId: ATM, assignmentId: ASG, status: "created" }),
  ];
  illegal([...afterAttempt, event(run, afterAttempt.length + 1, "attempt.created", { attemptId: ATM2, assignmentId: ASG, status: "created" })], panel);

  const startThenCancel = panelPrefix(run, panel, [{ id: ASG, attempt: ATM }], "starting");
  const withCancel = [
    ...startThenCancel,
    event(run, startThenCancel.length + 1, "run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" }),
  ];
  illegal([...withCancel, event(run, withCancel.length + 1, "attempt.status_changed", { attemptId: ATM, status: "settling" })], panel);
  const gateStarting = panelPrefix(run, gate, [{ id: ASG, attempt: ATM }], "starting");
  illegal([...gateStarting, event(run, gateStarting.length + 1, "attempt.status_changed", { attemptId: ATM, status: "settling" })], gate);

  const singletonPlan = compileKxmdWorkflow({
    id: "agent-only",
    value: parseRestrictedYaml(readFileSync(join(fixtureDir, "agent-only.yaml"), "utf8"), "agent-only.yaml"),
  });
  const singletonRun = { ...run, workflowId: "agent-only" };
  const executing = foldPrefix(singletonRun, singletonPlan, "executing");
  const executingState = foldKxmdRunState(singletonRun, singletonPlan, executing);
  assert.equal(executingState.schema, "kxmd.run-state.v2");
  assert.equal(executingState.currentStep?.assignmentId, ASG);
  assert.equal(executingState.currentStep?.attemptId, ATM);
  assert.equal(FOLD_PANEL_BOUND, 1);

  illegal([
    ...passedStep,
    event(run, passedStep.length + 1, "assignment.created", {
      assignmentId: ASG3, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ], panel);
  illegal([
    ...passedOutcome,
    event(run, passedOutcome.length + 1, "attempt.created", { attemptId: ATM3, assignmentId: ASG, status: "created" }),
  ], panel);
  illegal([
    ...passedOutcome,
    event(run, passedOutcome.length + 1, "attempt.status_changed", { attemptId: ATM, status: "starting" }),
  ], panel);
  for (const lateState of ["created", "executing"] as const) {
    const lateEvents = [...passedStep];
    const latePush = (type: string, payload: Record<string, unknown>) => {
      lateEvents.push(event(run, lateEvents.length + 1, type, payload));
    };
    latePush("assignment.created", { assignmentId: ASG3, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created" });
    if (lateState === "executing") {
      latePush("assignment.accepted", { assignmentId: ASG3, status: "accepted" });
      latePush("attempt.created", { attemptId: ATM3, assignmentId: ASG3, status: "created" });
      latePush("assignment.dispatched", { assignmentId: ASG3, capabilityHash: PLAN_HASH, status: "dispatched" });
      latePush("attempt.status_changed", { attemptId: ATM3, status: "starting" });
      latePush("assignment.executing", { assignmentId: ASG3, status: "executing" });
      latePush("attempt.status_changed", { attemptId: ATM3, status: "executing" });
    }
    illegal(lateEvents, panel);
    illegal([
      ...lateEvents,
      event(run, lateEvents.length + 1, "step.transitioned", { fromStepId: "only", status: "completed", outcome: "passed" }),
    ], panel);
  }
  illegal([
    ...bothPassed.beforeFirstTerminal,
    event(run, bothPassed.beforeFirstTerminal.length + 1, "step.transitioned", { fromStepId: "only", status: "completed", outcome: "passed" }),
  ], panel);

  const cancellingBirth = panelPrefix(run, panel, [{ id: ASG, attempt: ATM }], "starting");
  const cancelThenBirth = [
    ...cancellingBirth,
    event(run, cancellingBirth.length + 1, "run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" }),
    event(run, cancellingBirth.length + 2, "run.status_changed", { status: "cancelling", reason: "operator_cancel" }),
    event(run, cancellingBirth.length + 3, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ];
  illegal(cancelThenBirth, panel);
  const cancelIntentThenBirth = [
    ...cancellingBirth,
    event(run, cancellingBirth.length + 1, "run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" }),
    event(run, cancellingBirth.length + 2, "assignment.created", {
      assignmentId: ASG2, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created",
    }),
  ];
  illegal(cancelIntentThenBirth, panel);
  const cancelIntentThenStart = [
    ...panelPrefix(run, panel, [{ id: ASG, attempt: ATM }], "created"),
    event(run, 7, "run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" }),
    event(run, 8, "assignment.accepted", { assignmentId: ASG, status: "accepted" }),
    event(run, 9, "attempt.created", { attemptId: ATM, assignmentId: ASG, status: "created" }),
    event(run, 10, "assignment.dispatched", { assignmentId: ASG, capabilityHash: PLAN_HASH, status: "dispatched" }),
    event(run, 11, "attempt.status_changed", { attemptId: ATM, status: "starting" }),
  ];
  illegal(cancelIntentThenStart, panel);

  const maxTwo = compilePanelPlan({ maximum: 2, maxParallel: 2 });
  const twoStartingPanel = panelPrefix(run, maxTwo, [
    { id: ASG, attempt: ATM },
    { id: ASG2, attempt: ATM2 },
  ], "starting");
  illegal([
    ...twoStartingPanel,
    event(run, twoStartingPanel.length + 1, "run.status_changed", { status: "failed", reason: "executing_unrecorded" }),
  ], maxTwo);
  const panelOneStarting = panelPrefix(run, maxTwo, [{ id: ASG, attempt: ATM }], "starting");
  illegal([
    ...panelOneStarting,
    event(run, panelOneStarting.length + 1, "run.status_changed", { status: "failed", reason: "executing_unrecorded" }),
  ], maxTwo);

  const passedCancelled = panelMembers(run, panel, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
    { id: ASG2, attempt: ATM2, resultClass: "cancelled", terminalOutcome: "cancelled" },
  ], { cancelRequested: true });
  const mixedCancelStep = [
    ...passedCancelled.terminal,
    event(run, passedCancelled.terminal.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" }),
  ];
  assert.equal(foldKxmdRunState(run, panel, mixedCancelStep).currentStep?.status, "cancelled");
  illegal([
    ...passedCancelled.terminal,
    event(run, passedCancelled.terminal.length + 1, "step.status_changed", { stepId: "only", status: "passed", previousStatus: "running" }),
  ], panel);

  const conflictCancel = panelMembers(run, panel, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
    { id: ASG2, attempt: ATM2, resultClass: "outcome", outcome: "failed", terminalOutcome: "failed" },
  ], { cancelRequested: true });
  illegal([
    ...conflictCancel.terminal,
    event(run, conflictCancel.terminal.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" }),
  ], panel);
  assert.equal(foldKxmdRunState(run, panel, [
    ...conflictCancel.terminal,
    event(run, conflictCancel.terminal.length + 1, "step.status_changed", { stepId: "only", status: "failed", previousStatus: "running" }),
  ]).currentStep?.status, "failed");

  const refillPlan = compilePanelPlan({ minimum: 1, target: 3, maximum: 3, maxParallel: 2 });
  const twoPassed = panelMembers(run, refillPlan, [
    { id: ASG, attempt: ATM, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
    { id: ASG2, attempt: ATM2, resultClass: "outcome", outcome: "passed", terminalOutcome: "passed" },
  ], { cancelRequested: true });
  illegal([
    ...twoPassed.terminal,
    event(run, twoPassed.terminal.length + 1, "step.status_changed", { stepId: "only", status: "passed", previousStatus: "running" }),
  ], refillPlan);
  assert.equal(foldKxmdRunState(run, refillPlan, [
    ...twoPassed.terminal,
    event(run, twoPassed.terminal.length + 1, "step.status_changed", { stepId: "only", status: "cancelled", previousStatus: "running" }),
  ]).currentStep?.status, "cancelled");

  const joinOnce = kxmdJoinAll(panel.steps.only!, foldKxmdRunState(run, panel, bothPassed.terminal).currentStep!.panel);
  const joinTwice = kxmdJoinAll(panel.steps.only!, foldKxmdRunState(run, panel, bothPassed.terminal).currentStep!.panel);
  assert.deepEqual(joinOnce, joinTwice);
  assert.deepEqual(joinOnce, { tag: "outcome", outcome: "passed" });
  const frozenPanel = foldKxmdRunState(run, panel, bothPassed.terminal).currentStep!.panel;
  const before = JSON.stringify(frozenPanel);
  kxmdJoinAll(panel.steps.only!, frozenPanel);
  assert.equal(JSON.stringify(frozenPanel), before);
});

test("owner map is exact per attempt, refuses duplicates, and cancel aborts one run", async () => {
  const storePath = join(tmpdir(), `kxmd-owner-${process.pid}-${Date.now()}`);
  const runA = "run_01JOWNERA00000000000000000";
  const runB = "run_01JOWNERB00000000000000000";
  const first = { attemptId: "atm_01JOWNER1A0000000000000", controller: new AbortController() };
  const sibling = { attemptId: "atm_01JOWNER1B0000000000000", controller: new AbortController() };
  const other = { attemptId: "atm_01JOWNER2A0000000000000", controller: new AbortController() };
  registerKxmdAttemptController(storePath, runA, first);
  registerKxmdAttemptController(storePath, runA, sibling);
  registerKxmdAttemptController(storePath, runB, other);
  assert.equal(kxmdAttemptController(storePath, runA, first.attemptId)?.attemptId, first.attemptId);
  assert.equal(kxmdAttemptControllers(storePath, runA).length, 2);
  assert.throws(
    () => registerKxmdAttemptController(storePath, runA, { attemptId: first.attemptId, controller: new AbortController() }),
    /attempt_controller_duplicate/,
  );
  unregisterKxmdAttemptController(storePath, runA, first.attemptId);
  assert.equal(kxmdAttemptController(storePath, runA, first.attemptId), undefined);
  assert.equal(kxmdAttemptController(storePath, runA, sibling.attemptId)?.attemptId, sibling.attemptId);
  assert.equal(kxmdAttemptController(storePath, runB, other.attemptId)?.attemptId, other.attemptId);
  unregisterKxmdAttemptController(storePath, runA, sibling.attemptId);
  unregisterKxmdAttemptController(storePath, runB, other.attemptId);
  assert.equal(kxmdAttemptControllers(storePath, runA).length, 0);

  const { root, stateRoot } = engineProject("kxmd-engine-owner-cancel-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const hanging = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "owner-cancel" });
      pinKxmdCompiledPlan(context, bundle, hanging.run.runId);
      let resume: (value: { outcome: string }) => void = () => undefined;
      const deferred = new Promise<{ outcome: string }>((resolve) => {
        resume = resolve;
      });
      const extra = new AbortController();
      const survivor = new AbortController();
      const drive = driveKxmdRun(context, hanging.run.runId, createKxmdSimulatedProducer(async () => deferred));
      const started = Date.now();
      while (kxmdAttemptControllers(context.eventStore.path, hanging.run.runId).length === 0) {
        if (Date.now() - started > 2000) throw new Error("attempt controller was not registered");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      registerKxmdAttemptController(context.eventStore.path, hanging.run.runId, {
        attemptId: "atm_01JEXTRA0000000000000000",
        controller: extra,
      });
      registerKxmdAttemptController(context.eventStore.path, "run_01JSURVIVE000000000000000", {
        attemptId: "atm_01JSURVIVE0000000000000",
        controller: survivor,
      });
      const pending = cancelKxmdRun(context, hanging.run.runId);
      assert.equal(pending.run.status, "cancelling");
      assert.equal(extra.signal.aborted, true);
      assert.equal(survivor.signal.aborted, false);
      resume({ outcome: "passed" });
      const settled = await drive;
      assert.equal(settled.state.status, "cancelled");
      unregisterKxmdAttemptController(context.eventStore.path, hanging.run.runId, "atm_01JEXTRA0000000000000000");
      unregisterKxmdAttemptController(context.eventStore.path, "run_01JSURVIVE000000000000000", "atm_01JSURVIVE0000000000000");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

function writeDurationWorkflow(root: string, name: string, limitsBlock: string): void {
  writeFileSync(join(root, ".kxmd", "workflows", `${name}.yaml`), `schema: kxmd.workflow.v1
coordinator: coordinator
limits:
${limitsBlock}
steps:
  - id: only
    kind: agent
    agent: implementer
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
}

function writeTwoStepDurationWorkflow(root: string, name: string, maxRunDurationMs: number): void {
  writeFileSync(join(root, ".kxmd", "workflows", `${name}.yaml`), `schema: kxmd.workflow.v1
coordinator: coordinator
limits:
  maxTransitions: 4
  maxRunDurationMs: ${maxRunDurationMs}
steps:
  - id: a
    kind: agent
    agent: implementer
    on:
      passed: b
      failed:
        target: $terminal
        terminalStatus: failed
  - id: b
    kind: agent
    agent: implementer
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
}

function delayUntilAbort(ms: number) {
  return createKxmdSimulatedProducer(async (request) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => resolve(), ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      };
      if (request.signal.aborted) {
        onAbort();
        return;
      }
      request.signal.addEventListener("abort", onAbort, { once: true });
    });
    return { outcome: "passed" };
  });
}

function writePanelWorkflow(
  root: string,
  name: string,
  spec: {
    kind?: "agent" | "moa";
    minimum?: number;
    target?: number;
    maximum?: number;
    maxParallel?: number;
    extraJoin?: string;
    extraAssignments?: string;
    outcomes?: string;
    allowedAgents?: string;
  } = {},
): void {
  const kind = spec.kind ?? "agent";
  const maximum = spec.maximum ?? 2;
  const target = spec.target ?? maximum;
  const maxParallel = spec.maxParallel ?? maximum;
  const minimum = spec.minimum ?? 1;
  const outcomes = spec.outcomes ?? `      passed: { target: $terminal, terminalStatus: completed }
      failed: { target: $terminal, terminalStatus: failed }`;
  writeFileSync(join(root, ".kxmd", "workflows", `${name}.yaml`), `schema: kxmd.workflow.v1
coordinator: coordinator
steps:
  - id: only
    kind: ${kind}
    agent: implementer
    assignments:
      ${spec.allowedAgents ?? "allowedAgents: [implementer, coordinator]"}
      minimum: ${minimum}
      target: ${target}
      maximum: ${maximum}
      maxParallel: ${maxParallel}
      ${spec.extraAssignments ?? ""}
    join:
      strategy: all
      ${spec.extraJoin ?? ""}
    on:
${outcomes}
`);
}

function resetPanelSeams(): void {
  kxmdPanelDispatchSeams.afterBirth = undefined;
  kxmdPanelDispatchSeams.beforeAppendExecuting = undefined;
  kxmdPanelDispatchSeams.failAppendExecuting = undefined;
  kxmdPanelDispatchSeams.beforeInvoke = undefined;
  kxmdPanelDispatchSeams.failSettleMember = undefined;
  kxmdPanelDispatchSeams.skipDispatch = undefined;
}

test("U2a-2 panel target 2 maxParallel 2 settles both members then joins once", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p1-");
  try {
    writePanelWorkflow(root, "panel-two");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-two", prompt: "p1" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const seen: string[] = [];
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer((request) => {
        seen.push(request.attemptId);
        verifyKxmdAttemptCapability(context, request.capability, { runId: request.runId, attemptId: request.attemptId });
        return { outcome: "passed" };
      }));
      assert.equal(driven.state.status, "completed");
      assert.equal(seen.length, 2);
      const events = context.eventStore.events(accepted.run.runId, 0, 10_000);
      assert.equal(events.filter((event) => event.eventType === "assignment.created").length, 2);
      assert.equal(events.filter((event) => event.eventType === "step.outcome_recorded").length, 1);
      assert.equal(events.filter((event) => event.eventType === "step.transitioned").length, 1);
      assert.equal(kxmdAttemptControllers(context.eventStore.path, accepted.run.runId).length, 0);
      const caps = events.filter((event) => event.eventType === "attempt.created").map((event) => String(event.payload.attemptId));
      for (const attemptId of caps) {
        assert.equal(context.eventStore.capabilityByAttempt(attemptId)?.state, "settled");
      }
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 maxParallel 1 births second member only after first settlement commit", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p2-");
  try {
    writePanelWorkflow(root, "panel-serial", { maximum: 2, maxParallel: 1 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-serial", prompt: "p2" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed", "passed"]));
      assert.equal(driven.state.status, "completed");
      const events = context.eventStore.events(accepted.run.runId, 0, 10_000);
      const created = events.filter((event) => event.eventType === "assignment.created");
      const terminals = events.filter((event) => event.eventType === "assignment.terminal");
      assert.equal(created.length, 2);
      assert.equal(terminals.length, 2);
      assert.ok(terminals[0]!.sequence < created[1]!.sequence);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 target 2 within maximum 3 births exactly target members", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p3-");
  try {
    writePanelWorkflow(root, "panel-target", { target: 2, maximum: 3, maxParallel: 2 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-target", prompt: "p3" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed", "passed"]));
      assert.equal(driven.state.status, "completed");
      assert.equal(context.eventStore.events(accepted.run.runId, 0, 10_000).filter((event) => event.eventType === "assignment.created").length, 2);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 custom-done panel reaches compiled cancelled terminal with step failed", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p4-");
  try {
    writePanelWorkflow(root, "panel-custom", {
      outcomes: `      passed: { target: $terminal, terminalStatus: completed }
      custom-done: { target: $terminal, terminalStatus: cancelled }`,
    });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-custom", prompt: "p4" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(() => ({ outcome: "custom-done" })));
      assert.equal(driven.state.status, "cancelled");
      const events = context.eventStore.events(accepted.run.runId, 0, 10_000);
      assert.equal(events.find((event) => event.eventType === "step.outcome_recorded")?.payload.outcome, "custom-done");
      const terminalStep = events.find((event) =>
        event.eventType === "step.status_changed"
        && (event.payload.status === "passed" || event.payload.status === "failed" || event.payload.status === "cancelled")
      );
      assert.equal(terminalStep?.payload.status, "failed");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 member outcome conflict joins failed after both members settle", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p5-");
  try {
    writePanelWorkflow(root, "panel-conflict");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-conflict", prompt: "p5" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed", "failed"]));
      assert.equal(driven.state.status, "failed");
      assert.equal(driven.state.terminalReason, "join_conflict");
      const events = context.eventStore.events(accepted.run.runId, 0, 10_000);
      assert.equal(events.filter((event) => event.eventType === "assignment.terminal").length, 2);
      assert.equal(events.filter((event) => event.eventType === "step.outcome_recorded").length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 producer_rejected member joins rejected only after sibling drains", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p6-");
  try {
    writePanelWorkflow(root, "panel-reject");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-reject", prompt: "p6" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let releaseSibling: (value: { outcome: string }) => void = () => undefined;
      const sibling = new Promise<{ outcome: string }>((resolve) => {
        releaseSibling = resolve;
      });
      let first = true;
      let rejectedFirst = false;
      const drivenP = driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async () => {
        if (first) {
          first = false;
          rejectedFirst = true;
          throw new Error("producer boom");
        }
        return sibling;
      }));
      while (!rejectedFirst) await Promise.resolve();
      assert.equal(context.eventStore.run(accepted.run.runId)?.status, "running");
      releaseSibling({ outcome: "passed" });
      const driven = await drivenP;
      assert.equal(driven.state.status, "failed");
      assert.equal(driven.state.terminalReason, "outcome_unknown");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 cancel from another handle drains issued members and never births the unissued third", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p7-");
  const otherRoot = { root, stateRoot };
  try {
    writePanelWorkflow(root, "panel-cancel", { target: 3, maximum: 3, maxParallel: 2 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    const other = openKxmdRuntimeContext(otherRoot.root, { stateRoot: otherRoot.stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-cancel", prompt: "p7" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let started = 0;
      let bothStarted: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => {
        bothStarted = resolve;
      });
      const drive = driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        started += 1;
        if (started === 2) bothStarted();
        await new Promise((_, reject) => {
          if (request.signal.aborted) reject(new Error("aborted"));
          request.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return { outcome: "passed" };
      }));
      await ready;
      const cancel = cancelKxmdRun(other, accepted.run.runId);
      assert.equal(cancel.run.status, "cancelling");
      const done = await drive;
      assert.equal(done.state.status, "cancelled");
      const events = context.eventStore.events(accepted.run.runId, 0, 10_000);
      const created = events.filter((event) => event.eventType === "assignment.created");
      assert.equal(created.length, 2);
      const cancellingAt = events.find((event) => event.eventType === "run.status_changed" && event.payload.status === "cancelling")?.sequence;
      assert.ok(cancellingAt);
      assert.equal(created.every((event) => event.sequence < cancellingAt), true);
    } finally {
      closeKxmdRuntimeContext(other);
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 cancel with one passed member and one executing ends cancelled not failed", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p8-");
  try {
    writePanelWorkflow(root, "panel-mixed-cancel", { maxParallel: 1, maximum: 2 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-mixed-cancel", prompt: "p8" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let second = false;
      let secondStarted: (request: { signal: AbortSignal }) => void = () => undefined;
      const ready = new Promise<{ signal: AbortSignal }>((resolve) => {
        secondStarted = resolve;
      });
      const drive = driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        if (!second) {
          second = true;
          return { outcome: "passed" };
        }
        secondStarted(request);
        await new Promise((_, reject) => {
          if (request.signal.aborted) reject(new Error("aborted"));
          request.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return { outcome: "failed" };
      }));
      const hanging = await ready;
      assert.equal(hanging.signal.aborted, false);
      const cancel = cancelKxmdRun(context, accepted.run.runId);
      assert.equal(cancel.run.status, "cancelling");
      const done = await drive;
      assert.equal(done.state.status, "cancelled");
      assert.notEqual(done.state.status, "failed");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 capability verify accepts each executing member and rejects a settled sibling", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p9-");
  try {
    writePanelWorkflow(root, "panel-cap", { maxParallel: 1, maximum: 2 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-cap", prompt: "p9" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const secrets: Array<{ secret: string; attemptId: string; assignmentId: string }> = [];
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer((request) => {
        secrets.push({ secret: request.capability, attemptId: request.attemptId, assignmentId: request.assignmentId });
        verifyKxmdAttemptCapability(context, request.capability, { runId: request.runId, attemptId: request.attemptId });
        if (secrets.length === 2) {
          assert.throws(
            () => verifyKxmdAttemptCapability(context, secrets[0]!.secret, { runId: request.runId, attemptId: secrets[0]!.attemptId }),
            /capability_rejected/,
          );
          assert.throws(
            () => verifyKxmdAttemptCapability(context, request.capability, { runId: request.runId, attemptId: secrets[0]!.attemptId }),
            /capability_rejected/,
          );
          assert.throws(
            () => verifyKxmdAttemptCapability(context, request.capability, { runId: "run_01JWRONG00000000000000000", attemptId: request.attemptId }),
            /capability_rejected/,
          );
        }
        return { outcome: "passed" };
      }));
      assert.equal(driven.state.status, "completed");
      assert.equal(secrets.length, 2);
      assert.throws(
        () => verifyKxmdAttemptCapability(context, secrets[1]!.secret, { runId: accepted.run.runId, attemptId: secrets[1]!.attemptId }),
        /capability_rejected/,
      );
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 moa join-all step dispatches like agent", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-p10-");
  try {
    writePanelWorkflow(root, "panel-moa", { kind: "moa" });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-moa", prompt: "p10" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed", "passed"]));
      assert.equal(driven.state.status, "completed");
      assert.equal(context.eventStore.events(accepted.run.runId, 0, 10_000).filter((event) => event.eventType === "assignment.created").length, 2);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 engine hands off cancelRemaining, minimumPassed, maxAttemptsPerAssignment 3 as step_unsupported", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-n8-");
  try {
    const cases = [
      { name: "panel-minpass", extraJoin: "minimumPassed: 1", field: "join.minimumPassed" },
      { name: "panel-cancel-rem", extraJoin: "cancelRemaining: true", field: "join.cancelRemaining" },
      { name: "panel-retry", extraAssignments: "maxAttemptsPerAssignment: 3", field: "assignments.maxAttemptsPerAssignment" },
    ];
    const bundleBase = loadKxmdProject(root);
    void bundleBase;
    for (const item of cases) {
      writePanelWorkflow(root, item.name, {
        ...(item.extraJoin !== undefined ? { extraJoin: item.extraJoin } : {}),
        ...(item.extraAssignments !== undefined ? { extraAssignments: item.extraAssignments } : {}),
        maximum: 1,
        maxParallel: 1,
        allowedAgents: "allowedAgents: [implementer]",
      });
      const bundle = loadKxmdProject(root);
      const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
      try {
        const accepted = acceptKxmdRun(context, bundle, { workflowId: item.name, prompt: item.name });
        pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
        startKxmdRun(context, accepted.run.runId);
        const blocked = await stepKxmdRun(context, accepted.run.runId, outcomes(["passed"]));
        assert.equal(blocked.handoff?.reason, "step_unsupported");
        assert.equal(blocked.handoff?.field, item.field);
        assert.equal(blocked.state.status, "running");
      } finally {
        closeKxmdRuntimeContext(context);
      }
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 appendExecuting failure with active sibling drains and does not mint executing_unrecorded", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-n9-");
  try {
    writePanelWorkflow(root, "panel-append-fail");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    resetPanelSeams();
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-append-fail", prompt: "n9" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let born = 0;
      kxmdPanelDispatchSeams.afterBirth = () => {
        born += 1;
      };
      kxmdPanelDispatchSeams.failAppendExecuting = () => born >= 2;
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        await new Promise((_, reject) => {
          if (request.signal.aborted) reject(new Error("aborted"));
          request.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return { outcome: "passed" };
      }));
      assert.equal(driven.handoff?.reason, "attempt_unreconciled");
      assert.notEqual(driven.state.status, "failed");
      assert.notEqual(driven.state.status, "completed");
      const events = context.eventStore.events(accepted.run.runId, 0, 10_000);
      assert.equal(events.some((event) => event.payload.reason === "executing_unrecorded"), false);
      assert.equal(kxmdAttemptControllers(context.eventStore.path, accepted.run.runId).length, 0);
      const starting = driven.state.currentStep?.panel.order
        .map((id) => driven.state.currentStep?.panel.assignments[id])
        .some((assignment) => Object.values(assignment?.attempts ?? {}).some((attempt) => attempt.status === "starting"));
      assert.equal(starting, true);
    } finally {
      resetPanelSeams();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

for (const cancelling of [false, true]) {
test(`unobserved producer termination retains its capability and drains siblings (cancel=${cancelling})`, async () => {
  const { root, stateRoot } = engineProject("kxmd-unobserved-exit-");
  try {
    writePanelWorkflow(root, "unobserved-exit");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "unobserved-exit", prompt: "termination witness" });
      const runId = accepted.run.runId;
      pinKxmdCompiledPlan(context, bundle, runId);
      const seen: string[] = [];
      let bothReady!: () => void;
      const ready = new Promise<void>((resolve) => { bothReady = resolve; });
      const producer = createKxmdSimulatedProducer(async (request) => {
        const index = seen.length;
        seen.push(request.attemptId);
        if (seen.length === 2) bothReady();
        await ready;
        if (index === 0) {
          if (cancelling) cancelKxmdRun(context, runId);
          return { outcome: "failed", effectUncertain: true };
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { outcome: "passed" };
      });
      const driven = await driveKxmdRun(context, runId, producer);
      assert.equal(driven.handoff?.reason, "attempt_unreconciled");
      assert.equal(driven.state.status, cancelling ? "cancelling" : "running");
      assert.equal(context.eventStore.capabilityByAttempt(seen[0]!)?.state, cancelling ? "revoked" : "issued");
      assert.equal(context.eventStore.capabilityByAttempt(seen[1]!)?.state, "settled");
      const events = context.eventStore.events(runId, 0, 1000);
      const terminals = events.filter((event) => event.eventType === "assignment.terminal");
      assert.equal(terminals.length, 1);
      assert.equal(terminals[0]!.payload.outcome, cancelling ? "cancelled" : "passed");
      assert.equal(events.filter((event) => event.eventType === "step.outcome_recorded").length, 0);
      await driveKxmdRun(context, runId, producer);
      assert.equal(seen.length, 2, "uncertain work must not be replayed");
      assert.equal(kxmdAttemptControllers(context.eventStore.path, runId).length, 0);
    } finally { closeKxmdRuntimeContext(context); }
  } finally { removeTempDir(root, stateRoot); }
});
}

test("U2a-2 settlement write failure with active sibling retains uncertainty", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-settle-fail-");
  try {
    writePanelWorkflow(root, "panel-settle-fail");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    resetPanelSeams();
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-settle-fail", prompt: "settle-fail" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let settles = 0;
      kxmdPanelDispatchSeams.failSettleMember = () => {
        settles += 1;
        return settles === 1;
      };
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed", "passed"]));
      assert.equal(driven.handoff?.reason, "attempt_unreconciled");
      assert.notEqual(driven.state.status, "completed");
      assert.notEqual(driven.state.status, "failed");
      assert.equal(kxmdAttemptControllers(context.eventStore.path, accepted.run.runId).length, 0);
    } finally {
      resetPanelSeams();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 prepareDispatch reports attempt_unreconciled for any executing panel member", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-n10-");
  try {
    writePanelWorkflow(root, "panel-unrec");
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    resetPanelSeams();
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-unrec", prompt: "n10" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let born = 0;
      kxmdPanelDispatchSeams.afterBirth = () => {
        born += 1;
      };
      kxmdPanelDispatchSeams.failAppendExecuting = () => born >= 2;
      const first = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        await new Promise((_, reject) => {
          if (request.signal.aborted) reject(new Error("aborted"));
          request.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return { outcome: "passed" };
      }));
      assert.equal(first.handoff?.reason, "attempt_unreconciled");
      const again = await stepKxmdRun(context, accepted.run.runId, outcomes(["passed"]));
      assert.equal(again.handoff?.reason, "attempt_unreconciled");
      assert.ok(again.handoff?.attemptId);
      assert.equal(again.state.status === "completed" || again.state.status === "failed", false);
    } finally {
      resetPanelSeams();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 cancelled between executing record and invoke must not call producer", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-cancel-invoke-");
  try {
    writePanelWorkflow(root, "panel-cancel-invoke", { maximum: 2, target: 2, maxParallel: 1 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    resetPanelSeams();
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-cancel-invoke", prompt: "cancel-invoke" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let calls = 0;
      kxmdPanelDispatchSeams.beforeInvoke = () => {
        cancelKxmdRun(context, accepted.run.runId);
      };
      const driven = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(() => {
        calls += 1;
        return { outcome: "passed" };
      }));
      assert.equal(calls, 0, "revoked work must never be invoked");
      assert.equal(driven.handoff?.reason, "attempt_unreconciled");
    } finally {
      resetPanelSeams();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 birth exception must drain active sibling before releasing owner", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-birth-exception-");
  let release = (): void => undefined;
  try {
    writePanelWorkflow(root, "panel-birth-error", { maximum: 2, target: 2, maxParallel: 2 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    resetPanelSeams();
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-birth-error", prompt: "birth-error" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let born = 0;
      kxmdPanelDispatchSeams.afterBirth = () => {
        born += 1;
        if (born === 2) throw new Error("root second birth failure");
      };
      let finished = false;
      let callbackFinished = false;
      const deferred = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async () => {
        await deferred;
        callbackFinished = true;
        return { outcome: "passed" };
      })).then((value) => {
        finished = true;
        return { value };
      }, (error) => {
        finished = true;
        return { error: String(error) };
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      const early = {
        finished,
        callbackFinished,
        owners: kxmdAttemptControllers(context.eventStore.path, accepted.run.runId).length,
      };
      release();
      await pending;
      assert.equal(early.finished, false, "drive must not finish while its callback remains active");
      assert.equal(early.owners, 1, "active callback must retain its controller");
    } finally {
      release();
      resetPanelSeams();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 cleanup must match pending result by attempt after earlier settlement", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-pending-identity-");
  try {
    writePanelWorkflow(root, "panel-pending-identity", { maximum: 3, target: 3, maxParallel: 2 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    resetPanelSeams();
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-pending-identity", prompt: "pending-identity" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let born = 0;
      kxmdPanelDispatchSeams.afterBirth = () => {
        born += 1;
        if (born === 3) throw new Error("root third birth failure");
      };
      let calls = 0;
      const done = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(async (request) => {
        calls += 1;
        if (calls === 1) return { outcome: "passed" };
        await new Promise<void>((_, reject) => {
          if (request.signal.aborted) reject(new Error("aborted"));
          else request.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
        return { outcome: "passed" };
      }));
      const attempts = done.state.currentStep?.panel.order.flatMap((assignmentId) =>
        Object.entries(done.state.currentStep!.panel.assignments[assignmentId]!.attempts).map(([id, attempt]) => ({
          id,
          status: attempt.status,
        }))
      ) ?? [];
      assert.equal(calls, 2);
      assert.equal(attempts.every((attempt) => attempt.status === "terminal"), true, "every drained invoked sibling must be truthfully settled by its own identity");
    } finally {
      resetPanelSeams();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("U2a-2 capability hash replacement before invoke must reject dispatch", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-u2a2-capability-hash-");
  try {
    writePanelWorkflow(root, "panel-capability-hash", { maximum: 2, target: 2, maxParallel: 1 });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    resetPanelSeams();
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-capability-hash", prompt: "capability-hash" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      kxmdPanelDispatchSeams.beforeInvoke = (member) => {
        const db = new DatabaseSync(context.eventStore.path);
        try {
          db.prepare("UPDATE attempt_capabilities SET capability_hash = ? WHERE attempt_id = ?").run("a".repeat(64), member.attemptId);
        } finally {
          db.close();
        }
      };
      let calls = 0;
      const done = await driveKxmdRun(context, accepted.run.runId, createKxmdSimulatedProducer(() => {
        calls += 1;
        return { outcome: "passed" };
      }));
      assert.equal(calls, 0, "dispatch must reject a capability hash different from the minted owner capability");
      assert.equal(done.handoff?.reason, "attempt_unreconciled");
    } finally {
      resetPanelSeams();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("stale v1 run_state fails closed on read, drive, and cancel without rewrite", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-v1-proj-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "v1-proj" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const driven = await driveKxmdRun(context, accepted.run.runId, outcomes(["passed"]));
      assert.equal(driven.state.status, "completed");
      assert.equal(driven.state.schema, "kxmd.run-state.v2");
      const stored = context.eventStore.runState(accepted.run.runId)!;
      const v1 = stored.state.replaceAll("kxmd.run-state.v2", "kxmd.run-state.v1");
      assert.notEqual(v1, stored.state);
      const db = new DatabaseSync(context.eventStore.path);
      db.prepare("UPDATE run_state SET state = ? WHERE run_id = ?").run(v1, accepted.run.runId);
      db.close();
      assert.equal(context.eventStore.runState(accepted.run.runId)!.state, v1);
      const run = context.eventStore.run(accepted.run.runId)!;
      assert.throws(() => readKxmdRunStatus(context, run), /run_projection_divergent/);
      assert.equal(context.eventStore.runState(accepted.run.runId)!.state, v1);
      await assert.rejects(() => driveKxmdRun(context, accepted.run.runId, outcomes(["passed"])), /run_projection_divergent/);
      assert.equal(context.eventStore.runState(accepted.run.runId)!.state, v1);
      assert.throws(() => cancelKxmdRun(context, accepted.run.runId), /run_projection_divergent/);
      assert.equal(context.eventStore.runState(accepted.run.runId)!.state, v1);
      assert.throws(() => rebuildKxmdRunProjection(context, accepted.run.runId), /run_projection_divergent/);
      assert.equal(context.eventStore.runState(accepted.run.runId)!.state, v1);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("objective propagation: producer context packet receives accepted run prompt with sha256 integrity check", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-prompt-prop-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const prompt = "Implement cryptographic hash integrity for objective propagation";
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let capturedObjective: string | undefined;
      const producer = createKxmdSimulatedProducer(async (request) => {
        capturedObjective = request.contextPacket?.task.objective;
        return { outcome: "passed" };
      });
      const driven = await driveKxmdRun(context, accepted.run.runId, producer);
      assert.equal(driven.state.status, "completed");
      assert.equal(capturedObjective, prompt);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("objective propagation: birth fails closed if stored prompt is tampered or missing", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-prompt-tamper-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const prompt = "Original prompt";
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);

      context.eventStore.putRunPrompt(accepted.run.runId, "Tampered prompt");

      const producer = createKxmdSimulatedProducer(async () => ({ outcome: "passed" }));
      await assert.rejects(
        () => driveKxmdRun(context, accepted.run.runId, producer),
        /run_prompt_mismatch/,
      );
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("dispatch context: agents receive only committed, pinned memory and verified skills; anything else is withheld with a gap and the step still completes", async () => {
  const commitAll = (root: string, message: string): void => {
    spawnSync("git", ["-C", root, "add", "-A"], { windowsHide: true });
    const commit = spawnSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", message], { encoding: "utf8", windowsHide: true });
    assert.equal(commit.status, 0, commit.stderr);
  };
  const writeMemory = (root: string, id: string, scope: "project" | "operator", summary: string): void => {
    const dir = join(root, ".kxmd", "memory");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.md`), formatMemoryRecord({
      schema: MEMORY_SCHEMA,
      id,
      scope,
      kind: "convention",
      summary,
      provenance: { sourceType: "human" },
      authority: "instruction",
      confidence: "verified",
      lifecycle: "active",
      evidenceRefs: [],
    }));
  };
  const promoteSkill = (root: string): string => {
    const lifecycle = new SkillLifecycle(join(root, ".kxmd", "skills"));
    const candidate = lifecycle.create({
      name: "witness-runner",
      content: "Run the witness script and attach its exit code.",
      description: "Runs the witness before review",
      createdBy: "agent-1",
      compatibility: { harness: "pi", models: ["grok-4.6"] },
      sources: { runIds: ["run-1"], journalEntryIds: [], evidenceReceipts: [] },
    });
    for (const kind of ["static-review", "sandbox", "functional", "safety"] as const) {
      lifecycle.evaluate(candidate.id, { kind, passed: true, evaluatorVersion: "1.0", evaluatedBy: "critic" });
    }
    lifecycle.promote(candidate.id, { decidedBy: "admin", reason: "passed evaluations", evidenceRefs: ["eval:all-pass"] });
    return candidate.id;
  };
  const drive = async (
    prefix: string,
    prompt: string,
    setup?: (root: string) => void,
    afterPin?: (root: string) => void,
  ): Promise<{ request: KxmdProducerRequest; logs: Array<Record<string, unknown>> }> => {
    const { root, stateRoot } = engineProject(prefix, ["one-step.yaml"]);
    try {
      setup?.(root);
      const bundle = loadKxmdProject(root);
      const logs: Array<Record<string, unknown>> = [];
      const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME, logger: (entry) => { logs.push(entry); } });
      try {
        const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt });
        pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
        afterPin?.(root);
        const requests: KxmdProducerRequest[] = [];
        const producer = createKxmdSimulatedProducer(async (request) => {
          requests.push(request);
          return { outcome: "passed" };
        });
        const driven = await driveKxmdRun(context, accepted.run.runId, producer);
        assert.equal(driven.state.status, "completed", `${prefix}: the step still completes`);
        assert.equal(requests.length, 1);
        return { request: requests[0]!, logs };
      } finally {
        closeKxmdRuntimeContext(context);
      }
    } finally {
      removeTempDir(root, stateRoot);
    }
  };
  const assembled = (logs: Array<Record<string, unknown>>) => logs.filter((entry) => entry.event === "dispatch_context_assembled");
  const assertWithheld = (label: string, request: KxmdProducerRequest, gap: string): void => {
    const packet = request.contextPacket!;
    assert.ok(packet.budget.unresolvedGaps.includes(gap), `${label}: ${JSON.stringify(packet.budget.unresolvedGaps)}`);
    for (const [section, items] of Object.entries(packet.environment)) {
      assert.equal(items.length, 0, `${label}: environment.${section} is empty`);
    }
    assert.equal(request.prompt?.includes("## 5."), false, `${label}: no environment section`);
    assert.equal(request.prompt?.includes("dispatch_context_"), false, `${label}: gaps are never rendered`);
  };

  // Case 0: no memory and no promoted skill: no git, no hashing, today's packet.
  const none = await drive("kxmd-engine-dctx-none-", "Apply the fixed witness policy");
  assert.equal(none.request.contextPacket!.budget.unresolvedGaps.some((gap) => gap.startsWith("dispatch_context_")), false);
  assert.equal(none.request.prompt?.includes("## 5."), false);
  assert.equal(assembled(none.logs).length, 0, "the presence probe short-circuits before any git or hashing work");

  // Case P: committed, pinned memory and a verified promoted skill are delivered.
  const summary = "Always run the fixed witness before review";
  const unrelated = [
    "Database migrations run inside one transaction",
    "Release notes are drafted by the maintainer",
    "Frontend builds target evergreen browsers",
    "Logs rotate after two megabytes",
    "Branch names carry the ticket number",
  ];
  let skillId = "";
  const positive = await drive("kxmd-engine-dctx-positive-", "Apply the fixed witness policy", (root) => {
    writeMemory(root, "testing-policy", "project", summary);
    unrelated.forEach((text, index) => writeMemory(root, `extra-${index + 1}`, "project", text));
    writeMemory(root, "shared-style", "operator", "Prefer small focused commits");
    skillId = promoteSkill(root);
    commitAll(root, "memory and skill");
  });
  const environment = positive.request.contextPacket!.environment;
  assert.equal(environment.projectKnowledge.length, 5);
  assert.ok(environment.projectKnowledge.some((item) => item.id === "mem_testing-policy"));
  assert.ok(environment.sharedDefaults.some((item) => item.id === "mem_shared-style"));
  assert.deepEqual(environment.activeSkills.map((item) => item.id), [`skill_${skillId}`]);
  assert.ok(positive.request.prompt?.includes(summary));
  assert.ok(positive.request.prompt?.includes("### Active Skills"));
  assert.deepEqual(positive.request.contextPacket!.budget.unresolvedGaps, ["dispatch_context_render_deferred:1"]);
  const [line] = assembled(positive.logs);
  assert.ok(line, "the dispatch is logged");
  assert.equal(line.renderDeferred, 1);
  assert.ok((line.deliveredIds as string[]).includes("mem_testing-policy"));
  const serialized = JSON.stringify(line);
  for (const text of ["Apply the fixed witness policy", summary, ...unrelated, "Prefer small focused commits"]) {
    assert.equal(serialized.includes(text), false, "the log carries ids and counts, never task or summary text");
  }
  assert.equal(contextRoleForAgent("critic-arch"), "critic");
  assert.equal(contextRoleForAgent("critic-cli"), "critic");
  assert.equal(contextRoleForAgent("implementer"), "implementer");
  assert.equal(contextRoleForAgent("coordinator"), "coordinator");

  // Case A: committed memory that does not parse.
  const malformed = await drive("kxmd-engine-dctx-malformed-", "Apply the fixed witness policy", (root) => {
    mkdirSync(join(root, ".kxmd", "memory"), { recursive: true });
    writeFileSync(join(root, ".kxmd", "memory", "guidelines.md"), "# Guidelines\nAlways verify before commit.\n");
    commitAll(root, "malformed memory");
  });
  assertWithheld("malformed", malformed.request, "dispatch_context_memory_unreadable");

  // Case B: memory edited and committed after the pin.
  const edited = "Edited after the pin: skip the witness";
  const drift = await drive("kxmd-engine-dctx-drift-", "Apply the fixed witness policy", (root) => {
    writeMemory(root, "testing-policy", "project", summary);
    commitAll(root, "memory");
  }, (root) => {
    writeMemory(root, "testing-policy", "project", edited);
    commitAll(root, "edit memory after pin");
  });
  assertWithheld("drift", drift.request, "dispatch_context_withheld:memory_revision_drift");
  assert.equal(drift.request.prompt?.includes(edited), false);

  // Case C: a promoted skill that is not committed.
  const uncommitted = await drive("kxmd-engine-dctx-uncommitted-", "Apply the fixed witness policy", (root) => {
    promoteSkill(root);
  });
  assertWithheld("uncommitted", uncommitted.request, "dispatch_context_withheld:uncommitted");
  assert.equal(uncommitted.request.contextPacket!.environment.activeSkills.length, 0);
});

test("permission ceiling: steps without write repository receive read-only ceiling", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-perm-ro-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "Test read-only ceiling" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let capturedCeiling: string | undefined;
      const producer = createKxmdSimulatedProducer(async (request) => {
        capturedCeiling = request.contextPacket?.task.permissionCeiling;
        return { outcome: "passed" };
      });
      const driven = await driveKxmdRun(context, accepted.run.runId, producer);
      assert.equal(driven.state.status, "completed");
      assert.equal(capturedCeiling, "read-only");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("permission ceiling: write step with simulated producer receives edit ceiling", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-perm-wr-sim-");
  try {
    writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), `schema: kxmd.workflow.v1
description: Write step workflow
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: write-step
    kind: agent
    agent: implementer
    repositories:
      control: write
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "write-step", prompt: "Test write step" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let capturedCeiling: string | undefined;
      const producer = createKxmdSimulatedProducer(async (request) => {
        capturedCeiling = request.contextPacket?.task.permissionCeiling;
        return { outcome: "passed" };
      });
      const driven = await driveKxmdRun(context, accepted.run.runId, producer);
      assert.equal(driven.state.status, "completed");
      assert.equal(capturedCeiling, "edit");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("permission ceiling: live write step fails closed with step_unsupported handoff before birth", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-perm-wr-live-");
  try {
    writeFileSync(join(root, ".kxmd", "agents", "implementer.yaml"), `schema: kxmd.agent.v1
purpose: Claude has no audited writer profile.
role: writer
tools:
  preset: workspace-writer
defaultRepositoryAccess: none
repositories:
  control: write
network: provider-only
resultSchema: kxmd.assignment-result.v1
`);
    writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), `schema: kxmd.workflow.v1
description: Write step workflow
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: write-step
    kind: agent
    agent: implementer
    repositories:
      control: write
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    writeFileSync(join(root, ".kxmd", "roles", "writer.yaml"), `schema: kxmd.role.v2
id: writer
purpose: writer
permission: edit
description: Writer aligned to the retargeted implementer.
roster:
  - route: fable-default
`);
    const bundle = loadKxmdProject(root);
    assert(kxmdLiveRunPrerequisites(bundle, "write-step", root).some((entry) => entry.field === "harness" && entry.detail.includes("claude")));
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "write-step", prompt: "Test live write" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);

      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          return {
            outcome: "passed" as const,
            costBasis: "unmetered" as const,
            tokensIn: null,
            tokensOut: null,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            latencyMs: 10,
          };
        },
      };
      registerTrustedProducer(liveProducer as never);

      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.handoff?.field, "repositories");
      assert.equal(result.handoff?.stepId, "write-step");

      // Verify zero assignment.created events
      const events = context.eventStore.events(accepted.run.runId, 0, 100);
      const assignmentCreated = events.filter((e) => e.eventType === "assignment.created");
      assert.equal(assignmentCreated.length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("a stale agent preset wider than its role is step_unsupported before birth", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-preset-stale-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    const writer = join(root, ".kxmd", "roles", "writer.yaml");
    writeFileSync(writer, readFileSync(writer, "utf8").replace("permission: edit\n", "permission: read-only\n"));
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "stale preset" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let invoked = 0;
      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          invoked += 1;
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 1 };
        },
      };
      registerTrustedProducer(liveProducer as never);
      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.handoff?.field, "tools.preset");
      assert.equal(result.handoff?.detail, "tools.preset workspace-writer exceeds role writer permission read-only");
      assert.equal(invoked, 0);
      const events = context.eventStore.events(accepted.run.runId, 0, 100);
      assert.equal(events.filter((event) => event.eventType === "assignment.created").length, 0);
      assert.equal(events.filter((event) => event.eventType === "step.entered").length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("a write step on a read-only role is step_unsupported before birth", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-preset-ro-write-");
  try {
    const planner = join(root, ".kxmd", "agents", "planner.yaml");
    writeFileSync(planner, readFileSync(planner, "utf8").replace("control: read", "control: write"));
    writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), `schema: kxmd.workflow.v1
description: Write step on a read-only role
coordinator: planner
limits:
  maxTransitions: 2
steps:
  - id: write-step
    kind: agent
    agent: planner
    repositories:
      control: write
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const detail = "role permission read-only resolves to read-only; step access control write";
    assert.ok(kxmdLiveRunPrerequisites(bundle, "write-step", root).some((entry) => entry.field === "permission" && entry.detail === detail));
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "write-step", prompt: "read-only write" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let invoked = 0;
      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          invoked += 1;
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 1 };
        },
      };
      registerTrustedProducer(liveProducer as never);
      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.handoff?.field, "permission");
      assert.equal(result.handoff?.detail, detail);
      assert.equal(invoked, 0);
      const events = context.eventStore.events(accepted.run.runId, 0, 100);
      assert.equal(events.filter((event) => event.eventType === "assignment.created").length, 0);
      assert.equal(events.filter((event) => event.eventType === "step.entered").length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("a write step narrowed by an agent preset is step_unsupported before birth", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-preset-narrow-write-");
  try {
    const writer = join(root, ".kxmd", "agents", "writer.yaml");
    writeFileSync(writer, readFileSync(writer, "utf8").replace("preset: workspace-writer", "preset: read-only"));
    writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), `schema: kxmd.workflow.v1
description: Write step narrowed to read-only
coordinator: planner
limits:
  maxTransitions: 2
steps:
  - id: write-step
    kind: agent
    agent: writer
    repositories:
      control: write
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "write-step", prompt: "narrowed write" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      let invoked = 0;
      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          invoked += 1;
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 1 };
        },
      };
      registerTrustedProducer(liveProducer as never);
      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.handoff?.field, "permission");
      assert.equal(result.handoff?.detail, "role permission edit resolves to read-only; step access control write");
      assert.equal(invoked, 0);
      const events = context.eventStore.events(accepted.run.runId, 0, 100);
      assert.equal(events.filter((event) => event.eventType === "assignment.created").length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("a later panel member whose preset exceeds its role is step_unsupported before that member starts", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-preset-panel-");
  try {
    writePanelWorkflow(root, "panel-preset", {
      maximum: 2,
      target: 2,
      maxParallel: 2,
      allowedAgents: "allowedAgents: [implementer, coordinator]",
    });
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    const planner = join(root, ".kxmd", "agents", "planner.yaml");
    writeFileSync(planner, readFileSync(planner, "utf8").replace("preset: coordinator", "preset: workspace-writer"));
    try {
      const seen: string[] = [];
      const producer = {
        id: "oneshot" as const,
        async produce(request: { agentId: string }) {
          seen.push(request.agentId);
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 1 };
        },
      };
      registerTrustedProducer(producer as never);
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "panel-preset", prompt: "panel preset" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const result = await driveKxmdRun(context, accepted.run.runId, producer as never);
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.handoff?.field, "tools.preset");
      assert.equal(result.handoff?.detail, "tools.preset workspace-writer exceeds role planner permission read-only");
      assert.deepEqual(seen, ["implementer"]);
      const created = context.eventStore.events(accepted.run.runId, 0, 10_000)
        .filter((event) => event.eventType === "assignment.created");
      assert.equal(created.length, 1);
      assert.equal(created[0]?.payload.agentId, "implementer");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("dispatch permission is the narrowest of role permission, preset, and step access", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-preset-narrowest-");
  try {
    writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), `schema: kxmd.workflow.v1
description: Write step for the narrowest permission
coordinator: planner
limits:
  maxTransitions: 2
steps:
  - id: write-step
    kind: agent
    agent: writer
    repositories:
      control: write
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const seen: Array<{ permission: string | undefined; ceiling: string | undefined }> = [];
      const producer = createKxmdSimulatedProducer(async (request) => {
        seen.push({
          permission: request.permission,
          ceiling: request.contextPacket?.task.permissionCeiling,
        });
        return { outcome: "passed" };
      });
      const readRun = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "read narrows" });
      pinKxmdCompiledPlan(context, bundle, readRun.run.runId);
      const readDriven = await driveKxmdRun(context, readRun.run.runId, producer);
      assert.equal(readDriven.handoff, undefined);
      assert.equal(seen[0]?.permission, "read-only");
      assert.equal(seen[0]?.ceiling, "read-only");
      const writeRun = acceptKxmdRun(context, bundle, { workflowId: "write-step", prompt: "edit when all three allow it" });
      pinKxmdCompiledPlan(context, bundle, writeRun.run.runId);
      const writeDriven = await driveKxmdRun(context, writeRun.run.runId, producer);
      assert.equal(writeDriven.handoff, undefined);
      assert.equal(seen[1]?.permission, "edit");
      assert.equal(seen[1]?.ceiling, "edit");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("live route refuses an agent step that sets model", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-step-model-");
  try {
    const bundle = loadKxmdProject(root);
    const steps = bundle.workflows.get("one-step")?.value.steps;
    assert.ok(Array.isArray(steps) && steps[0] && typeof steps[0] === "object" && !Array.isArray(steps[0]));
    (steps[0] as JsonObject).model = { provider: "xai", model: "grok-4.6" };
    const found = kxmdLiveRunPrerequisites(bundle, "one-step", root);
    const refusal = found.find((entry) => entry.field === "model" && entry.reason === "step_unsupported");
    assert.ok(refusal, "an agent step model is refused");
    assert.match(refusal.detail ?? "", /agent step model is not honored; remove model from the step/);
    assert.doesNotMatch(refusal.detail ?? "", /kxmd routes admit/);
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("resolveProducerRoute refuses a missing roster model file instead of continuing", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-model-file-");
  try {
    writeFileSync(join(root, ".kxmd", "models", "gone.yaml"), "schema: kxmd.model.v2\nid: gone\nharness: grok\nmodel: grok-4.6\nvendor: xai\nstatus: admitted\npermissions:\n  - edit\n");
    writeFileSync(join(root, ".kxmd", "roles", "writer.yaml"), `schema: kxmd.role.v2
id: writer
purpose: writer
permission: edit
description: First route is removed after load.
roster:
  - route: gone
  - route: grok-default
`);
    const bundle = loadKxmdProject(root);
    rmSync(join(root, ".kxmd", "models", "gone.yaml"));
    const found = kxmdLiveRunPrerequisites(bundle, "one-step", root);
    assert.ok(found.some((entry) => entry.detail?.includes("model file '.kxmd/models/gone.yaml' is missing or unreadable")));
    writeFileSync(join(root, ".kxmd", "models", "gone.yaml"), "a: [\n");
    const unreadable = kxmdLiveRunPrerequisites(bundle, "one-step", root);
    assert.ok(unreadable.some((entry) => entry.detail?.includes("model file '.kxmd/models/gone.yaml' is missing or unreadable")));
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("live route refuses an agent without a role", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-no-role-");
  try {
    writeFileSync(join(root, ".kxmd", "agents", "implementer.yaml"), "schema: kxmd.agent.v1\npurpose: No role.\ntools:\n  preset: workspace-writer\ndefaultRepositoryAccess: none\nrepositories:\n  control: write\nnetwork: provider-only\nresultSchema: kxmd.assignment-result.v1\n");
    const bundle = loadKxmdProject(root);
    const found = kxmdLiveRunPrerequisites(bundle, "one-step", root);
    assert.ok(found.some((entry) => entry.detail.includes("agent has no role")));
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("live route refuses a role whose first admitted route is disabled", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-route-disabled-");
  try {
    writeFileSync(join(root, ".kxmd", "models", "blocked.yaml"), "schema: kxmd.model.v2\nid: blocked\nharness: grok\nmodel: grok-4.6\nvendor: xai\nstatus: admitted\npermissions:\n  - read-only\n");
    writeFileSync(join(root, ".kxmd", "roles", "witness.yaml"), "schema: kxmd.role.v2\nid: witness\npurpose: experiment\npermission: read-only\ndescription: witness\nroster:\n  - route: blocked\n");
    writeFileSync(join(root, ".kxmd", "agents", "implementer.yaml"), "schema: kxmd.agent.v1\npurpose: Witness.\nrole: witness\ntools:\n  preset: read-only\ndefaultRepositoryAccess: none\nrepositories:\n  control: write\nnetwork: provider-only\nresultSchema: kxmd.assignment-result.v1\n");
    setRouteState(root, "xai/grok-4.6", "disabled");
    const bundle = loadKxmdProject(root);
    const found = kxmdLiveRunPrerequisites(bundle, "one-step", root);
    assert.ok(found.some((entry) => entry.detail.includes("is disabled")));
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("live write refuses a writer route without edit", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-writer-no-edit-");
  try {
    writeFileSync(join(root, ".kxmd", "models", "grok-grok-4-7.yaml"), "schema: kxmd.model.v2\nid: grok-grok-4-7\naliases:\n  - grok-default\nharness: grok\nmodel: grok-4.7\nvendor: xai\nstatus: admitted\npermissions:\n  - read-only\n");
    writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), "schema: kxmd.workflow.v1\ndescription: Write\ncoordinator: coordinator\nlimits:\n  maxTransitions: 2\nsteps:\n  - id: write-step\n    kind: agent\n    agent: implementer\n    repositories:\n      control: write\n    on:\n      passed:\n        target: $terminal\n        terminalStatus: completed\n");
    setRouteState(root, "xai/grok-4.7", "admitted");
    const bundle = loadKxmdProject(root);
    const found = kxmdLiveRunPrerequisites(bundle, "write-step", root);
    assert.ok(found.some((entry) => entry.detail.includes("not an admitted edit route")));
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("authoring witness: a live write that does not change the checkout cannot pass", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-author-unchanged-");
  try {
    writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), `schema: kxmd.workflow.v1
description: Write step workflow
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: write-step
    kind: agent
    agent: implementer
    repositories:
      control: write
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "write-step", prompt: "claim a write" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 10, providerMetadata: { authored: true } };
        },
      };
      registerTrustedProducer(liveProducer as never);
      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.state.status, "failed");
      const routing = context.eventStore.events(accepted.run.runId, 0, 100).find((event) => event.eventType === "routing.attempt.recorded");
      const metadata = (routing?.payload.routing as JsonObject | undefined)?.providerMetadata as JsonObject | undefined;
      assert.equal(metadata?.authored, false);
      assert.equal(metadata?.authoringWitness, "unchanged");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("authoring witness: a live write that creates a file settles passed", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-author-changed-");
  try {
    writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), `schema: kxmd.workflow.v1
description: Write step workflow
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: write-step
    kind: agent
    agent: implementer
    repositories:
      control: write
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    assert.deepEqual(kxmdLiveRunPrerequisites(bundle, "write-step", root), []);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "write-step", prompt: "write a file" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          writeFileSync(join(root, "authored.txt"), "authored\n");
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 10 };
        },
      };
      registerTrustedProducer(liveProducer as never);
      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.state.status, "completed");
      const routing = context.eventStore.events(accepted.run.runId, 0, 100).find((event) => event.eventType === "routing.attempt.recorded");
      const metadata = (routing?.payload.routing as JsonObject | undefined)?.providerMetadata as JsonObject | undefined;
      assert.equal(metadata?.authored, true);
      assert.equal(metadata?.authoringWitness, "changed");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("authoring witness: a read-only step that changes the checkout cannot pass", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-author-readonly-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "read only" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          writeFileSync(join(root, "should-not-land.txt"), "mutated\n");
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 10 };
        },
      };
      registerTrustedProducer(liveProducer as never);
      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.state.status, "failed");
      const routing = context.eventStore.events(accepted.run.runId, 0, 100).find((event) => event.eventType === "routing.attempt.recorded");
      const metadata = (routing?.payload.routing as JsonObject | undefined)?.providerMetadata as JsonObject | undefined;
      assert.equal(metadata?.authored, false);
      assert.equal(metadata?.authoringWitness, "readonly_mutated");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

for (const scenario of [
  {
    name: "a write step with more than one assignment",
    field: "assignments.maximum",
    assignments: `    assignments:
      allowedAgents: [implementer]
      minimum: 1
      target: 2
      maximum: 2
      maxParallel: 2
`,
    projectLimits: undefined,
  },
  {
    name: "a write step in a project that admits concurrent runs",
    field: "limits.maxConcurrentRuns",
    assignments: "",
    projectLimits: "limits:\n  maxConcurrentRuns: 2\n",
  },
]) {
  test(`authoring witness: ${scenario.name} hands off before birth`, async () => {
    const { root, stateRoot } = engineProject("kxmd-engine-author-shared-");
    try {
      if (scenario.projectLimits) {
        writeFileSync(join(root, ".kxmd", "project.yaml"), readFileSync(join(root, ".kxmd", "project.yaml"), "utf8").replace(
          "defaultHarness: opencode\n",
          `defaultHarness: opencode\n${scenario.projectLimits}`,
        ));
      }
      writeFileSync(join(root, ".kxmd", "workflows", "write-step.yaml"), `schema: kxmd.workflow.v1
description: Write step workflow
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: write-step
    kind: agent
    agent: implementer
    repositories:
      control: write
${scenario.assignments}    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
      const bundle = loadKxmdProject(root);
      const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
      try {
        const accepted = acceptKxmdRun(context, bundle, { workflowId: "write-step", prompt: "write together" });
        pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
        let invoked = 0;
        const liveProducer = {
          id: "oneshot" as const,
          async produce() {
            invoked += 1;
            writeFileSync(join(root, `authored-${invoked}.txt`), "authored\n");
            return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 10 };
          },
        };
        registerTrustedProducer(liveProducer as never);
        const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
        assert.equal(result.handoff?.reason, "step_unsupported");
        assert.equal(result.handoff?.field, scenario.field);
        assert.equal(result.handoff?.stepId, "write-step");
        assert.equal(invoked, 0);
        const events = context.eventStore.events(accepted.run.runId, 0, 100);
        assert.equal(events.filter((e) => e.eventType === "assignment.created").length, 0);
      } finally {
        closeKxmdRuntimeContext(context);
      }
    } finally {
      removeTempDir(root, stateRoot);
    }
  });
}

test("admission: agent without model returns handoff before birth", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-adm-no-model-");
  try {
    writeFileSync(join(root, ".kxmd", "agents", "no-model-agent.yaml"), `schema: kxmd.agent.v1
purpose: Test agent without model
tools:
  preset: read-only
defaultRepositoryAccess: none
network: provider-only
resultSchema: kxmd.assignment-result.v1
`);
    writeFileSync(join(root, ".kxmd", "workflows", "no-model-flow.yaml"), `schema: kxmd.workflow.v1
description: Test flow
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: step1
    kind: agent
    agent: no-model-agent
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "no-model-flow", prompt: "Test no model" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);

      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 10 };
        },
      };
      registerTrustedProducer(liveProducer as never);

      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.handoff?.field, "model");

      const events = context.eventStore.events(accepted.run.runId, 0, 100);
      assert.equal(events.filter((e) => e.eventType === "assignment.created").length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("admission: demoted selector returns handoff before birth", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-adm-demoted-");
  try {
    // implementer has model xai/grok-4.7 in engineProject; explicitly demote it
    updateRouteState(root, "xai/grok-4.7", "disabled");

    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "Test demoted" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);

      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 10 };
        },
      };
      registerTrustedProducer(liveProducer as never);

      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.handoff?.reason, "step_unsupported");
      assert.equal(result.handoff?.field, "model");

      const events = context.eventStore.events(accepted.run.runId, 0, 100);
      assert.equal(events.filter((e) => e.eventType === "assignment.created").length, 0);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("admission: a writer roster route that is not admitted is refused before birth", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-adm-roster-");
  try {
    mkdirSync(join(root, ".kxmd", "roles"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "models"), { recursive: true });
    writeFileSync(join(root, ".kxmd", "models", "other-route.yaml"), `schema: kxmd.model.v2
id: other-route
harness: grok
model: other-model
vendor: other-provider
status: admitted
permissions:
  - edit
`);
    writeFileSync(join(root, ".kxmd", "roles", "writer.yaml"), `schema: kxmd.role.v2
id: writer
purpose: writer
permission: edit
description: Writer roster names a route that routes.yaml does not admit.
roster:
  - route: other-route
`);
    const bundle = loadKxmdProject(root);
    const found = kxmdLiveRunPrerequisites(bundle, "one-step", root);
    assert.ok(found.some((entry) => entry.detail.includes("is not admitted")));
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("admission: admitted route records producerId oneshot in capability row", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-adm-cap-oneshot-");
  try {
    // Ensure xai/grok-4.7 is enabled, promoted, and in writer roster
    setRouteState(root, "xai/grok-4.7", "admitted", "writer");
    updateRouteState(root, "xai/grok-4.7", "admitted");

    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "Test capability oneshot" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);

      const liveProducer = {
        id: "oneshot" as const,
        async produce() {
          return { outcome: "passed" as const, costBasis: "unmetered" as const, latencyMs: 10 };
        },
      };
      registerTrustedProducer(liveProducer as never);

      const result = await driveKxmdRun(context, accepted.run.runId, liveProducer as never);
      assert.equal(result.state.status, "completed");

      const db = new DatabaseSync(context.eventStore.path);
      const row = db.prepare("SELECT producer_id FROM attempt_capabilities WHERE run_id = ?").get(accepted.run.runId) as { producer_id: string } | undefined;
      db.close();

      assert.equal(row?.producer_id, "oneshot");
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("full-shape rehydration rejects malformed envelopes with matching hashes", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-shape-");
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "agent-only", prompt: "shape" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      const run = context.eventStore.run(accepted.run.runId)!;
      const row = context.eventStore.runPlan(accepted.run.runId)!;
      const base = JSON.parse(row.envelope) as Record<string, unknown>;
      const rejectShape = (mutate: (value: Record<string, unknown>) => void, label: string) => {
        const candidate = structuredClone(base);
        mutate(candidate);
        const hash = hashKxmdRunPlanEnvelope(candidate as never);
        try {
          parseKxmdRunPlanEnvelope(JSON.stringify(candidate), run, hash);
          assert.fail(`${label} was accepted`);
        } catch (error) {
          assert.equal(error instanceof TypeError, false, `${label} threw TypeError`);
          assert.match(String(error), /run_plan_corrupt/);
        }
      };
      rejectShape((value) => {
        delete value.revisions;
      }, "revisions removed");
      rejectShape((value) => {
        const plan = value.plan as Record<string, unknown>;
        delete plan.steps;
      }, "steps removed");
      rejectShape((value) => {
        const plan = value.plan as { steps: Record<string, Record<string, unknown>> };
        delete plan.steps.a!.assignments;
      }, "assignments missing");
      rejectShape((value) => {
        const plan = value.plan as { steps: Record<string, { transitions: Record<string, unknown> }> };
        plan.steps.a!.transitions.extra = { to: "terminal", terminalStatus: "failed" };
      }, "extra transition key");
      const plan = rehydrateKxmdCompiledPlan(context, accepted.run.runId);
      assert.equal(Object.getPrototypeOf(plan.steps.a!.transitions), null);
      assert.equal(Object.getPrototypeOf(plan.steps.a!.repositories), null);
      const db = new DatabaseSync(context.eventStore.path);
      const pin = db.prepare("SELECT payload FROM events WHERE run_id = ? AND sequence = ?").get(accepted.run.runId, row.pinnedSequence) as { payload: string };
      const payload = JSON.parse(pin.payload) as { runPlanHash: string };
      payload.runPlanHash = "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
      db.prepare("UPDATE events SET payload = ? WHERE run_id = ? AND sequence = ?").run(JSON.stringify(payload), accepted.run.runId, row.pinnedSequence);
      db.close();
      assert.throws(() => loadKxmdRunPlanEnvelope(context.eventStore, run), /run_plan_corrupt/);
      assert.throws(() => rehydrateKxmdCompiledPlan(context, accepted.run.runId), /run_plan_corrupt/);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

const PLAN_HASH = "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const ASG = "asg_01JASSIGN00000000000000000";
const ATM = "atm_01JATTEMPT00000000000000";
const ASG2 = "asg_01JASSIGN20000000000000000";
const ATM2 = "atm_01JATTEMPT2000000000000";
const ASG3 = "asg_01JASSIGN30000000000000000";
const ATM3 = "atm_01JATTEMPT3000000000000";

function event(run: KxmdRunRecord, sequence: number, eventType: string, payload: Record<string, unknown>): KxmdRunEvent {
  return {
    schema: "kxmd.run-event.v1",
    eventId: newKxmdEventId(),
    eventType,
    projectId: run.projectId,
    runId: run.runId,
    homeRuntimeId: run.homeRuntimeId,
    sequence,
    occurredAt: run.createdAt,
    recordedAt: run.createdAt,
    monotonicNs: String(sequence),
    configRevision: run.configRevision,
    memoryRevision: run.memoryRevision,
    executorPolicyRevision: run.executorPolicyRevision,
    toolPolicyRevision: run.toolPolicyRevision,
    payload,
  };
}

function foldPrefix(
  run: KxmdRunRecord,
  plan: ReturnType<typeof compileKxmdWorkflow>,
  stage:
    | "created"
    | "preparing"
    | "running"
    | "executing"
    | "result"
    | "terminal"
    | "outcome"
    | "passed"
    | "transitioned"
    | "completed",
): KxmdRunEvent[] {
  const stepId = plan.entryStepId;
  const created = event(run, 1, "run.created", {
    workflowId: run.workflowId,
    status: "created",
    promptHash: run.promptSha256,
    repositoryIds: [],
    executorIds: [],
  });
  if (stage === "created") return [created];
  const events: KxmdRunEvent[] = [
    created,
    event(run, 2, "run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH }),
  ];
  if (stage === "preparing") return events;
  events.push(event(run, 3, "run.status_changed", { status: "running" }));
  if (stage === "running") return events;
  events.push(event(run, 4, "step.entered", { stepId, stepAttempt: 1, status: "pending" }));
  events.push(event(run, 5, "step.status_changed", { stepId, status: "preparing", previousStatus: "pending" }));
  events.push(event(run, 6, "assignment.created", { assignmentId: ASG, stepId, stepAttempt: 1, agentId: "implementer", status: "created" }));
  events.push(event(run, 7, "assignment.accepted", { assignmentId: ASG, status: "accepted" }));
  events.push(event(run, 8, "attempt.created", { attemptId: ATM, assignmentId: ASG, status: "created" }));
  events.push(event(run, 9, "assignment.dispatched", { assignmentId: ASG, capabilityHash: PLAN_HASH, status: "dispatched" }));
  events.push(event(run, 10, "attempt.status_changed", { attemptId: ATM, status: "starting" }));
  events.push(event(run, 11, "step.status_changed", { stepId, status: "running", previousStatus: "preparing" }));
  events.push(event(run, 12, "assignment.executing", { assignmentId: ASG, status: "executing" }));
  events.push(event(run, 13, "attempt.status_changed", { attemptId: ATM, status: "executing" }));
  if (stage === "executing") return events;
  events.push(event(run, 14, "attempt.status_changed", { attemptId: ATM, status: "settling" }));
  events.push(event(run, 15, "assignment.result_recorded", {
    assignmentId: ASG,
    resultClass: "outcome",
    outcome: "passed",
    status: "result_recorded",
  }));
  if (stage === "result") return events;
  events.push(event(run, 16, "attempt.status_changed", { attemptId: ATM, status: "terminal" }));
  events.push(event(run, 17, "assignment.terminal", { assignmentId: ASG, outcome: "passed", status: "terminal" }));
  if (stage === "terminal") return events;
  events.push(event(run, 18, "step.outcome_recorded", { stepId, stepAttempt: 1, outcome: "passed" }));
  if (stage === "outcome") return events;
  events.push(event(run, 19, "step.status_changed", { stepId, status: "passed", previousStatus: "running" }));
  if (stage === "passed") return events;
  const selected = plan.steps[stepId]?.transitions.passed;
  if (!selected) return events;
  if (selected.to === "step") {
    events.push(event(run, 20, "step.transitioned", { fromStepId: stepId, toStepId: selected.target, outcome: "passed" }));
    return events;
  }
  events.push(event(run, 20, "step.transitioned", { fromStepId: stepId, status: selected.terminalStatus, outcome: "passed" }));
  if (stage === "transitioned") return events;
  events.push(event(run, 21, "run.status_changed", { status: selected.terminalStatus }));
  return events;
}

function compilePanelPlan(spec: {
  kind?: "agent" | "moa" | "gate" | "approval" | "wait";
  minimum?: number;
  target?: number;
  maximum?: number;
  maxParallel?: number;
  joinStrategy?: "all" | "all-settled" | "quorum" | "first-success";
  outcomes?: Record<string, { target: "$terminal"; terminalStatus: "completed" | "failed" | "cancelled" }>;
}): ReturnType<typeof compileKxmdWorkflow> {
  const kind = spec.kind ?? "agent";
  const maximum = spec.maximum ?? 2;
  const target = spec.target ?? maximum;
  const step: JsonObject = {
    id: "only",
    kind,
    assignments: {
      minimum: spec.minimum ?? 1,
      target,
      maximum,
      maxParallel: spec.maxParallel ?? maximum,
    },
    join: { strategy: spec.joinStrategy ?? "all" },
    on: spec.outcomes ?? {
      passed: { target: "$terminal", terminalStatus: "completed" },
      failed: { target: "$terminal", terminalStatus: "failed" },
    },
  };
  if (kind === "agent" || kind === "moa") step.agent = "implementer";
  if (kind === "gate") step.gate = "local-verify";
  if (kind === "wait") step.signal = "continue";
  return compileKxmdWorkflow({
    id: "panel",
    value: { schema: "kxmd.workflow.v1", coordinator: "coordinator", steps: [step] },
  });
}

interface PanelMemberSpec {
  id: string;
  attempt: string;
  resultClass?: string;
  outcome?: string;
  terminalOutcome?: string;
}

function panelPush(run: KxmdRunRecord): { events: KxmdRunEvent[]; push: (type: string, payload: Record<string, unknown>) => void } {
  const events: KxmdRunEvent[] = [];
  const push = (type: string, payload: Record<string, unknown>) => {
    events.push(event(run, events.length + 1, type, payload));
  };
  return { events, push };
}

function panelBootstrap(push: (type: string, payload: Record<string, unknown>) => void, run: KxmdRunRecord, running = false): void {
  push("run.created", {
    workflowId: run.workflowId,
    status: "created",
    promptHash: run.promptSha256,
    repositoryIds: [],
    executorIds: [],
  });
  push("run.status_changed", { status: "preparing", runPlanHash: PLAN_HASH });
  push("run.status_changed", { status: "running" });
  push("step.entered", { stepId: "only", stepAttempt: 1, status: "pending" });
  push("step.status_changed", { stepId: "only", status: "preparing", previousStatus: "pending" });
  if (running) push("step.status_changed", { stepId: "only", status: "running", previousStatus: "preparing" });
}

function panelAdvanceMember(
  push: (type: string, payload: Record<string, unknown>) => void,
  member: PanelMemberSpec,
  through: "created" | "starting" | "executing" | "result" | "attempt-terminal" | "terminal",
): void {
  push("assignment.created", { assignmentId: member.id, stepId: "only", stepAttempt: 1, agentId: "implementer", status: "created" });
  if (through === "created") return;
  push("assignment.accepted", { assignmentId: member.id, status: "accepted" });
  push("attempt.created", { attemptId: member.attempt, assignmentId: member.id, status: "created" });
  push("assignment.dispatched", { assignmentId: member.id, capabilityHash: PLAN_HASH, status: "dispatched" });
  push("attempt.status_changed", { attemptId: member.attempt, status: "starting" });
  if (through === "starting") return;
  push("assignment.executing", { assignmentId: member.id, status: "executing" });
  push("attempt.status_changed", { attemptId: member.attempt, status: "executing" });
  if (through === "executing") return;
  push("attempt.status_changed", { attemptId: member.attempt, status: "settling" });
  const recorded: Record<string, unknown> = { assignmentId: member.id, resultClass: member.resultClass ?? "outcome", status: "result_recorded" };
  if (member.outcome !== undefined) recorded.outcome = member.outcome;
  push("assignment.result_recorded", recorded);
  if (through === "result") return;
  push("attempt.status_changed", { attemptId: member.attempt, status: "terminal" });
  if (through === "attempt-terminal") return;
  push("assignment.terminal", { assignmentId: member.id, outcome: member.terminalOutcome ?? member.outcome ?? "failed", status: "terminal" });
}

function panelPrefix(
  run: KxmdRunRecord,
  _plan: ReturnType<typeof compileKxmdWorkflow>,
  members: PanelMemberSpec[],
  stage: "created" | "created-both" | "starting",
): KxmdRunEvent[] {
  const { events, push } = panelPush(run);
  panelBootstrap(push, run, false);
  if (stage === "created") {
    panelAdvanceMember(push, members[0]!, "created");
    return events;
  }
  if (stage === "created-both") {
    for (const member of members) panelAdvanceMember(push, member, "created");
    return events;
  }
  let stepRunning = false;
  for (const member of members) {
    panelAdvanceMember(push, member, "starting");
    if (!stepRunning) {
      push("step.status_changed", { stepId: "only", status: "running", previousStatus: "preparing" });
      stepRunning = true;
    }
  }
  return events;
}

function panelMembers(
  run: KxmdRunRecord,
  _plan: ReturnType<typeof compileKxmdWorkflow>,
  members: PanelMemberSpec[],
  options: { cancelRequested?: boolean } = {},
): { terminal: KxmdRunEvent[]; beforeFirstTerminal: KxmdRunEvent[] } {
  const { events, push } = panelPush(run);
  panelBootstrap(push, run, false);
  let stepRunning = false;
  for (const member of members) {
    panelAdvanceMember(push, member, "starting");
    if (!stepRunning) {
      push("step.status_changed", { stepId: "only", status: "running", previousStatus: "preparing" });
      stepRunning = true;
    }
  }
  for (const member of members) {
    push("assignment.executing", { assignmentId: member.id, status: "executing" });
    push("attempt.status_changed", { attemptId: member.attempt, status: "executing" });
  }
  if (options.cancelRequested) {
    push("run.cancel_requested", { actor: { kind: "runtime", id: HOME }, reason: "operator_cancel" });
  }
  for (const member of members) {
    push("attempt.status_changed", { attemptId: member.attempt, status: "settling" });
    const recorded: Record<string, unknown> = { assignmentId: member.id, resultClass: member.resultClass ?? "outcome", status: "result_recorded" };
    if (member.outcome !== undefined) recorded.outcome = member.outcome;
    push("assignment.result_recorded", recorded);
    push("attempt.status_changed", { attemptId: member.attempt, status: "terminal" });
  }
  const beforeFirstTerminal = [...events];
  for (const member of members) {
    push("assignment.terminal", { assignmentId: member.id, outcome: member.terminalOutcome ?? member.outcome ?? "failed", status: "terminal" });
  }
  return { terminal: events, beforeFirstTerminal };
}

test("agent step timeoutMs is the spawn timeout, and the project limit is the fallback", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-agent-timeout-");
  const evidenceRoot = join(stateRoot, "oneshot-evidence");
  mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
  chmodSync(evidenceRoot, 0o700);
  try {
    writeFileSync(join(root, ".kxmd", "project.yaml"), readFileSync(join(root, ".kxmd", "project.yaml"), "utf8").replace(
      "defaultHarness: opencode\n",
      "defaultHarness: opencode\nlimits:\n  agentStepTimeoutMs: 90000\n",
    ));
    const step = (id: string, timeout: string): string => `schema: kxmd.workflow.v1
description: ${id}
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: only
    kind: agent
    agent: implementer
${timeout}    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`;
    writeFileSync(join(root, ".kxmd", "workflows", "timed.yaml"), step("timed", "    timeoutMs: 5000\n"));
    writeFileSync(join(root, ".kxmd", "workflows", "untimed.yaml"), step("untimed", ""));
    const bundle = loadKxmdProject(root);
    assert.equal(kxmdProjectAdmissionLimits(bundle).agentStepTimeoutMs, 90000);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    const seen: number[] = [];
    const authenticated = () => ({
      id: "grok", label: "Grok", default: false, mode: "either" as const,
      detected: true, authenticated: true, canUpdate: { self: false, extensions: false, models: false }, issues: [],
    });
    const producer = createKxmdOneShotProducer({
      projectRoot: root,
      evidenceRoot,
      timeoutMs: kxmdProjectAdmissionLimits(bundle).agentStepTimeoutMs,
      probeHarness: authenticated,
      spawnProcess: async (_command, _args, options) => {
        seen.push(options.timeoutMs ?? -1);
        return {
          stdout: JSON.stringify({ result: JSON.stringify({ outcome: "passed" }), usage: { input_tokens: 1, output_tokens: 1 } }),
          stderr: "",
          code: 0,
          started: true,
          observedChildExit: true,
        };
      },
    });
    try {
      const timed = acceptKxmdRun(context, bundle, { workflowId: "timed", prompt: "timed" });
      pinKxmdCompiledPlan(context, bundle, timed.run.runId);
      const timedDrive = await driveKxmdRun(context, timed.run.runId, producer);
      assert.equal(timedDrive.handoff, undefined);
      assert.equal(seen[0], 5000);
      const intentPath = join(evidenceRoot, readdirEvidence(evidenceRoot)[0]!, "intent.json");
      const intent = JSON.parse(readFileSync(intentPath, "utf8")) as { timeoutMs?: number };
      assert.equal(intent.timeoutMs, 5000);

      const untimed = acceptKxmdRun(context, bundle, { workflowId: "untimed", prompt: "untimed" });
      pinKxmdCompiledPlan(context, bundle, untimed.run.runId);
      const untimedDrive = await driveKxmdRun(context, untimed.run.runId, producer);
      assert.equal(untimedDrive.handoff, undefined);
      assert.equal(seen[1], 90000);
    } finally {
      await producer.close();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});

function readdirEvidence(root: string): string[] {
  return readdirSync(root).filter((name) => name.startsWith("evd_"));
}

test("a step timeoutMs wider than the project limit is refused", () => {
  const { root, stateRoot } = engineProject("kxmd-engine-timeout-wide-");
  try {
    writeFileSync(join(root, ".kxmd", "project.yaml"), readFileSync(join(root, ".kxmd", "project.yaml"), "utf8").replace(
      "defaultHarness: opencode\n",
      "defaultHarness: opencode\nlimits:\n  agentStepTimeoutMs: 60000\n",
    ));
    writeFileSync(join(root, ".kxmd", "workflows", "wide.yaml"), `schema: kxmd.workflow.v1
description: wider than the project limit
coordinator: coordinator
limits:
  maxTransitions: 2
steps:
  - id: only
    kind: agent
    agent: implementer
    timeoutMs: 120000
    on:
      passed:
        target: $terminal
        terminalStatus: completed
      failed:
        target: $terminal
        terminalStatus: failed
`);
    const bundle = loadKxmdProject(root);
    const prerequisites = kxmdLiveRunPrerequisites(bundle, "wide", root);
    assert.equal(prerequisites[0]?.reason, "step_unsupported");
    assert.equal(prerequisites[0]?.field, "timeoutMs");
    assert.equal(prerequisites.length, 1);
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("cancelling executing attempt with exited-child evidence settles cancelled; missing evidence hands off", async () => {
  const { root, stateRoot } = engineProject("kxmd-engine-exit-recover-");
  const evidenceRoot = oneShotEvidenceRoot();
  mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
  try {
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
    try {
      const missing = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "no evidence" });
      pinKxmdCompiledPlan(context, bundle, missing.run.runId);
      const uncertain = createKxmdSimulatedProducer(async () => ({ outcome: "failed", effectUncertain: true as const }));
      const first = await driveKxmdRun(context, missing.run.runId, uncertain);
      assert.equal(first.handoff?.reason, "attempt_unreconciled");
      const attemptId = first.handoff?.attemptId;
      assert.ok(attemptId);
      cancelKxmdRun(context, missing.run.runId);
      const handed = await driveKxmdRun(context, missing.run.runId, uncertain);
      assert.equal(handed.handoff?.reason, "attempt_unreconciled");
      assert.equal(handed.state.status, "cancelling");

      const exited = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "child exited" });
      pinKxmdCompiledPlan(context, bundle, exited.run.runId);
      const opened = await driveKxmdRun(context, exited.run.runId, uncertain);
      assert.equal(opened.handoff?.reason, "attempt_unreconciled");
      const exitedAttempt = opened.handoff?.attemptId;
      assert.ok(exitedAttempt);
      const dir = join(evidenceRoot, "evd_recoverexitedchild");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const record = {
        schema: ONESHOT_EVIDENCE_SCHEMA,
        id: "evd_recoverexitedchild",
        runId: exited.run.runId,
        attemptId: exitedAttempt,
        observedChildExit: true,
      };
      writeFileSync(join(dir, "intent.json"), JSON.stringify(record));
      writeFileSync(join(dir, "result.json"), JSON.stringify(record));
      cancelKxmdRun(context, exited.run.runId);
      const settled = await driveKxmdRun(context, exited.run.runId, uncertain);
      assert.equal(settled.handoff, undefined);
      assert.equal(settled.state.status, "cancelled");
      const reason = context.eventStore.events(exited.run.runId, 0, 1_000)
        .find((event) => event.payload.producerError === "executing_unrecorded");
      assert.ok(reason);
    } finally {
      closeKxmdRuntimeContext(context);
    }
  } finally {
    rmSync(join(evidenceRoot, "evd_recoverexitedchild"), { recursive: true, force: true });
    removeTempDir(root, stateRoot);
  }
});
