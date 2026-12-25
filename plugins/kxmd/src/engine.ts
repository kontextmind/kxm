import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { listRoleBindings, loadRoutePolicy } from "./routes.ts";
import {
  carryForwardPrompt,
  classifyRouteFailure,
  decideRouteSwitch,
  loadAgentFallback,
  mergeSessionCarry,
  parseSessionCarry,
  preflightQuotaFallbackWalk,
  type FallbackCandidate,
  type FallbackPolicy,
  type RouteSessionCarry,
} from "./route-fallback.ts";
import { loadQuotaSnapshot } from "./quotas.ts";
import { findYamlBasename } from "./workforce-names.mjs";
import { applyAuthoringWitness, captureWorktreeWitness } from "./worktree-witness.ts";
import {
  buildFormalContextPacket,
  buildHandoffManifest,
  formatContextPacketForPrompt,
  pruneContextPacket,
  type FormalContextPacketV2,
  type HandoffManifestV1,
} from "./context-packet.ts";
import { compileKxmdWorkflow, type KxmdCompiledPlan, type KxmdCompiledStep } from "./engine-compile.ts";
import { readAgentOutputSeat, resolveOutputStyle } from "./output-style.ts";
import { BUILTIN_HARNESSES, oneShotPermissionArgs, oneShotWriterArgs, validateHarnessModelPair } from "./harness.ts";
import { readOneShotObservedChildExit } from "./oneshot-evidence.ts";
import {
  effectiveRunDurationBudget,
  isTerminalRunStatus,
  kxmdFoldPanelAttempt,
  kxmdFoldPanelAttemptIds,
  kxmdJoinAll,
  type KxmdRunDurationBudget,
  type KxmdRunState,
} from "./engine-fold.ts";
import {
  KXMD_RUN_PLAN_SCHEMA,
  freezeKxmdCompiledPlan,
  hashKxmdRunPlanEnvelope,
  kxmdAttemptFinalOutcome,
  kxmdStepAskSha256,
  loadKxmdRunPlanEnvelope,
  parseGateDefinition,
  rehydrateKxmdCompiledPlanFromStore,
  type KxmdPinnedGates,
  type KxmdRunPlanEnvelope,
} from "./engine-plan.ts";
import { intersectModeWithRole, loadModesConfig, resolveActiveMode } from "./modes.ts";
import {
  EMPTY_DISPATCH_SOURCES,
  NOT_LOADED_DISPATCH_SOURCES,
  assembleDispatchContext,
  dispatchContextPresent,
  loadDispatchContextSources,
  type DispatchContextSources,
} from "./dispatch-context.ts";
import { gateRegistryHash } from "./gate-hash.ts";
import {
  admitKxmdRun,
  armKxmdGateHold,
  attachKxmDriveSession,
  bindKxmdSchedulerPolicy,
  clearKxmDriveSession,
  dropKxmdGateStopHook,
  enqueueKxmdScheduledRun,
  finishKxmdOwnedGate,
  markKxmdGateHoldUnsettled,
  registerKxmdAttemptController,
  releaseKxmdRun,
  resolveKxmdGateHold,
  unregisterKxmdAttemptController,
  kxmdAdmittedToken,
  kxmdAttemptController,
  kxmdAttemptControllers,
  kxmdGateHold,
  kxmdSchedulerPolicy,
  type KxmDriveSession,
} from "./runtime-owner.ts";
import {
  cancelKxmdRun,
  foldStoredKxmdRun,
  isKxmdRuntimeContextClosed,
  persistKxmdRunState,
  registerKxmdRuntimeCloseHook,
  kxmdEventBase,
  kxmdIncrementMonotonicNs,
  kxmdMonotonicNs,
  kxmdPolicyRevisions,
  KXMD_DEFAULT_AGENT_STEP_TIMEOUT_MS,
  kxmdProjectAdmissionLimits,
  type KxmdMemoryRevisionOptions,
  type KxmdRuntimeContext,
} from "./runtime-service.ts";
import {
  hashKxmDriveLog,
  newKxmdAssignmentId,
  newKxmdAttemptId,
  newKxmdEventId,
  projectRuntimeKey,
  runtimeError,
  verifyKxmDriveReceipt,
  KXMD_DRIVE_RECEIPT_SCHEMA,
  type KxmdAttemptCapabilityRow,
  type KxmDriveReceipt,
  type KxmDriveReceiptBudget,
  type KxmDriveReceiptHandoff,
  type KxmdGateAttemptRow,
  type KxmdGateEvidenceRow,
  type KxmdGateObservationRow,
  type KxmdRunEvent,
  type KxmdRunRecord,
  type KxmdRunStatus,
} from "./runtime-store.ts";
import { KxmdConfigError, kxmdCanonicalJson, lookupKxmdResource, toolPresetExceedsRoleMessage, toolPresetProfile, type JsonValue, type KxmdProjectBundle } from "./project-config.ts";
import { evaluateArtifactsGate } from "./engine-artifacts.ts";
import { createCommandObserver } from "./engine-command.ts";
import {
  recordGateCancelObservedInTransaction,
  recordGateIntentInTransaction,
  recordGateNoStartInTransaction,
  recordGateSettlementInTransaction,
  recordGateSpawnedInTransaction,
  recordGateUncertainInTransaction,
  type KxmdGateObservationInput,
} from "./engine-gate-records.ts";
import {
  MAX_PROVIDER_METADATA_FIELDS,
  ROUTING_RECORD_V2_SCHEMA,
  type RoutingRecordV2,
  parseRoutingRecordV2,
  behavioralConfigHash,
  transitionLinkFromPayloads,
} from "./routing.ts";
import {
  assertCommandSeatbelt,
  DESTRUCTIVE_COMMAND_PATTERNS,
  isRtkBypassRequired,
  assertPinnedSshHostKeyPolicy,
  type RtkBypassContext,
} from "./safety-integrity.ts";

export {
  assertCommandSeatbelt,
  DESTRUCTIVE_COMMAND_PATTERNS,
  isRtkBypassRequired,
  assertPinnedSshHostKeyPolicy,
  type RtkBypassContext,
};

const trustedProducers = new WeakSet<object>();
const CAPABILITY_PREFIX = "kxmd-attempt-capability\0";

export interface KxmdProducerRequest {
  readonly runId: string;
  readonly stepId: string;
  readonly stepAttempt: number;
  readonly assignmentId: string;
  readonly attemptId: string;
  readonly agentId: string;
  readonly capability: string;
  readonly allowedOutcomes: readonly string[];
  readonly signal: AbortSignal;
  readonly instanceNo?: number | undefined;
  readonly scopeEpoch?: number | undefined;
  readonly prompt?: string | undefined;
  readonly model?: string | undefined;
  readonly provider?: string | undefined;
  readonly thinking?: string | undefined;
  readonly agentRole?: string | undefined;
  readonly harness?: string | undefined;
  /** Live producers select an audited argv profile from this ceiling. */
  readonly permission?: "read-only" | "edit" | undefined;
  /** Length guidance for the one-shot prompt. Absent is treated as terse by the one-shot producer. */
  readonly outputStyle?: "terse" | "default" | undefined;
  /** Role purpose used to pick writer or reviewer guidance. Absent uses agentRole, then agentId. */
  readonly rolePurpose?: string | undefined;
  /** Agent and moa steps only. Absent means the producer options, then the process default. */
  readonly timeoutMs?: number | undefined;
  readonly contextPacket?: FormalContextPacketV2 | undefined;
  readonly handoffManifest?: HandoffManifestV1 | undefined;
}

export interface KxmdProducerResult {
  readonly outcome: string;
  /** Host cannot attest termination; retain the issued attempt, never replay or settle it. */
  readonly effectUncertain?: true;
  readonly costBasis?: "metered" | "unmetered" | "unknown";
  readonly costUsd?: number | null;
  readonly tokensIn?: number | null;
  readonly tokensOut?: number | null;
  readonly cacheReadTokens?: number | null;
  readonly cacheWriteTokens?: number | null;
  readonly contextTokens?: number | null;
  readonly latencyMs?: number;
  readonly harness?: string;
  readonly provider?: string;
  readonly requestedModel?: string;
  readonly effectiveModel?: string;
  readonly thinking?: string;
  readonly agentRole?: string;
  readonly behavioralSha256?: string;
  readonly priceRef?: string;
  readonly providerMetadata?: Record<string, string | number | boolean>;
}

export interface KxmdProducer {
  readonly id: "driver-simulated" | "oneshot" | "pi";
  produce(request: KxmdProducerRequest): Promise<KxmdProducerResult>;
  close?(): Promise<void>;
}

export interface KxmdRunHandoff {
  readonly reason: "limit_unsupported" | "step_unsupported" | "attempt_unreconciled" | "cancel_pending_foreign" | "gate_unsupported" | "gate_outcome_undeclared" | "gate_recovery_pending" | "attempt_unsettled" | "gate_uncertain_blocked";
  readonly field?: string;
  readonly stepId?: string;
  readonly attemptId?: string;
  readonly detail: string;
}

export interface KxmdRunDriveResult {
  readonly state: KxmdRunState;
  readonly handoff?: KxmdRunHandoff;
}

export interface KxmdAttemptCapabilityRecord extends KxmdAttemptCapabilityRow {
  readonly runPlanHash: string;
  readonly toolPolicyRevision: string;
}

export function createKxmdSimulatedProducer(
  script: (request: KxmdProducerRequest) => Promise<KxmdProducerResult> | KxmdProducerResult,
): KxmdProducer {
  const producer = Object.freeze({
    id: "driver-simulated" as const,
    async produce(request: KxmdProducerRequest): Promise<KxmdProducerResult> {
      const start = Date.now();
      try {
        const raw = await script(request);
        const latencyMs = typeof raw.latencyMs === "number" ? raw.latencyMs : Math.max(0, Date.now() - start);
        return {
          costBasis: "unmetered",
          tokensIn: null,
          tokensOut: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          ...raw,
          latencyMs,
        };
      } catch (error) {
        return Promise.reject(error);
      }
    },
  });
  trustedProducers.add(producer);
  return producer;
}

export function registerTrustedProducer(producer: KxmdProducer): void {
  trustedProducers.add(producer);
}

function requireTrustedProducer(producer: KxmdProducer): void {
  if (!trustedProducers.has(producer)) {
    throw runtimeError("engine_producer_untrusted", "producer", "producer is not a trusted factory instance");
  }
}

function hashCapabilitySecret(secret: string): string {
  return `sha256:${createHash("sha256").update(`${CAPABILITY_PREFIX}${secret}`, "utf8").digest("hex")}`;
}

export function mintKxmdCapabilitySecret(): { secret: string; hash: string } {
  const secret = `kxmdcap_${randomBytes(32).toString("base64url")}`;
  return { secret, hash: hashCapabilitySecret(secret) };
}

function mintCapabilitySecret(): { secret: string; hash: string } {
  return mintKxmdCapabilitySecret();
}

export function pinKxmdCompiledPlan(
  context: KxmdRuntimeContext,
  bundle: KxmdProjectBundle,
  runId: string,
  options?: KxmdMemoryRevisionOptions,
): { plan: KxmdCompiledPlan; runPlanHash: string; idempotent: boolean; event?: KxmdRunEvent } {
  return context.eventStore.transaction(() => {
    const run = requireRun(context, runId);
    if (run.projectId !== context.projectId || run.homeRuntimeId !== context.homeRuntimeId) {
      throw runtimeError("run_owner_mismatch", runId, "run is not owned by this runtime context");
    }
    if (String(bundle.project.value.id) !== run.projectId) {
      throw runtimeError("run_owner_mismatch", runId, "bundle project does not match the run");
    }
    const workflow = lookupKxmdResource(bundle.workflows.values(), run.workflowId, "workflow");
    if (!workflow) throw runtimeError("run_workflow_unknown", run.workflowId, `workflow ${run.workflowId} does not exist in this project`);
    const revisions = kxmdPolicyRevisions(bundle, options);
    if (
      revisions.configRevision !== run.configRevision
      || revisions.executorPolicyRevision !== run.executorPolicyRevision
      || revisions.toolPolicyRevision !== run.toolPolicyRevision
      || revisions.memoryRevision !== run.memoryRevision
    ) {
      throw runtimeError("run_revision_drift", runId, "bundle revisions do not match the accepted run");
    }
    const compiled = freezeKxmdCompiledPlan(compileKxmdWorkflow({
      id: run.workflowId,
      value: workflow.value,
      ...(workflow.logicalPath !== undefined ? { logicalPath: workflow.logicalPath } : {}),
    }));
    const envelope: KxmdRunPlanEnvelope = {
      schema: KXMD_RUN_PLAN_SCHEMA,
      runId: run.runId,
      projectId: run.projectId,
      homeRuntimeId: run.homeRuntimeId,
      workflowId: run.workflowId,
      revisions: {
        config: run.configRevision,
        executorPolicy: run.executorPolicyRevision,
        toolPolicy: run.toolPolicyRevision,
        memory: run.memoryRevision,
      },
      projectLimits: kxmdProjectAdmissionLimits(bundle),
      plan: compiled,
      gates: pinnedGatesForCompiledPlan(compiled, bundle, context.projectRoot),
    };
    const runPlanHash = hashKxmdRunPlanEnvelope(envelope);
    const existing = context.eventStore.runPlan(runId);
    if (existing) {
      if (existing.runPlanHash !== runPlanHash) {
        throw runtimeError("run_plan_pinned", runId, "run already has a different pinned plan");
      }
      return { plan: compiled, runPlanHash, idempotent: true };
    }
    if (run.status !== "created") {
      throw runtimeError("run_plan_pinned", runId, "a plan can only be pinned from created");
    }
    const now = new Date().toISOString();
    const sequence = context.eventStore.nextSequence(runId);
    const event: KxmdRunEvent = {
      ...kxmdEventBase(context, run, now, kxmdMonotonicNs()),
      eventId: newKxmdEventId(),
      eventType: "run.status_changed",
      sequence,
      payload: { status: "preparing", runPlanHash },
    };
    context.eventStore.insertRunPlan({
      runId,
      runPlanHash,
      envelope: kxmdCanonicalJson(envelope as unknown as JsonValue),
      pinnedSequence: sequence,
    });
    context.eventStore.appendEvent(event);
    const state = foldStoredKxmdRun(context, run);
    persistKxmdRunState(context, runId, state, sequence);
    context.eventStore.updateRunStatus(runId, "preparing", now);
    return { plan: compiled, runPlanHash, idempotent: false, event };
  });
}

export function rehydrateKxmdCompiledPlan(context: KxmdRuntimeContext, runId: string): KxmdCompiledPlan {
  const run = requireRun(context, runId);
  return rehydrateKxmdCompiledPlanFromStore(context.eventStore, run);
}

export function startKxmdRun(context: KxmdRuntimeContext, runId: string, options: { allowLimits?: boolean } = {}): KxmdRunDriveResult {
  return context.eventStore.transaction(() => {
    const run = requireRun(context, runId);
    const envelope = loadKxmdRunPlanEnvelope(context.eventStore, run);
    const unsupported = options.allowLimits ? undefined : unsupportedLimit(envelope);
    const state = foldStoredKxmdRun(context, run);
    if (unsupported) {
      return { state, handoff: unsupported };
    }
    if (state.status !== "preparing") {
      return { state };
    }
    const now = new Date().toISOString();
    const sequence = context.eventStore.nextSequence(runId);
    const event: KxmdRunEvent = {
      ...kxmdEventBase(context, run, now, kxmdMonotonicNs()),
      eventId: newKxmdEventId(),
      eventType: "run.status_changed",
      sequence,
      payload: { status: "running" },
    };
    context.eventStore.appendEvent(event);
    const next = foldStoredKxmdRun(context, run);
    persistKxmdRunState(context, runId, next, sequence);
    context.eventStore.updateRunStatus(runId, "running", now);
    return { state: next };
  });
}

export async function stepKxmdRun(context: KxmdRuntimeContext, runId: string, producer: KxmdProducer): Promise<KxmdRunDriveResult> {
  requireTrustedProducer(producer);
  return withAdmission(context, runId, (token) => stepLocked(context, runId, producer, token));
}

export async function driveKxmdRun(
  context: KxmdRuntimeContext,
  runId: string,
  producer: KxmdProducer,
  options: { allowLimits?: boolean; liveMode?: boolean } = {},
): Promise<KxmdRunDriveResult> {
  requireTrustedProducer(producer);
  const run = requireRun(context, runId);
  if (run.status === "created") {
    throw runtimeError("run_plan_missing", runId, "drive requires a pinned plan");
  }
  return withAdmission(context, runId, (token) => driveAdmitted(context, runId, producer, token, options));
}

async function driveAdmitted(
  context: KxmdRuntimeContext,
  runId: string,
  producer: KxmdProducer,
  token: string,
  options: { allowLimits?: boolean; liveMode?: boolean } = {},
): Promise<KxmdRunDriveResult> {
  const run = requireRun(context, runId);
  if (run.status === "preparing") {
    const started = startKxmdRun(context, runId, options);
    if (started.handoff || isTerminalRunStatus(started.state.status)) return started;
  }
  let latest: KxmdRunDriveResult = { state: foldStoredKxmdRun(context, requireRun(context, runId)) };
  if (latest.state.status === "cancelling") {
    latest = await stepLocked(context, runId, producer, token);
    if (latest.handoff || isTerminalRunStatus(latest.state.status)) return latest;
  }
  while (latest.state.status === "running") {
    const overBudget = cancelRunDurationIfExceeded(context, runId);
    if (overBudget) return overBudget;
    const before = context.eventStore.runState(runId)?.lastSequence;
    latest = await stepLocked(context, runId, producer, token);
    if (latest.handoff) return latest;
    if (latest.state.status === "running") {
      const after = context.eventStore.runState(runId)?.lastSequence;
      if (after === before) {
        throw runtimeError("run_events_illegal", runId, "drive made no progress");
      }
    }
  }
  return latest;
}

async function withAdmission<T>(context: KxmdRuntimeContext, runId: string, fn: (token: string) => Promise<T>): Promise<T> {
  const token = admitPinnedRun(context, runId);
  try {
    return await fn(token);
  } finally {
    releaseKxmdRun(context.eventStore.path, runId, token);
  }
}

function admitPinnedRun(context: KxmdRuntimeContext, runId: string): string {
  const run = requireRun(context, runId);
  const envelope = loadKxmdRunPlanEnvelope(context.eventStore, run);
  return admitKxmdRun(
    context.eventStore.path,
    runId,
    envelope.revisions.config,
    envelope.projectLimits.maxConcurrentRuns,
  );
}

export interface OpenKxmDriveSessionOptions {
  mode: "simulated" | "live";
  allowLimits?: boolean;
  liveMode?: boolean;
  createProducer: () => KxmdProducer;
}

export interface KxmDriveSessionHandle {
  driveId: string;
  settled: Promise<KxmdRunDriveResult>;
}

function newDriveId(runId: string, token: string, runtimeId: string, monotonicNs: string): string {
  return `drv_${createHash("sha256").update(`${runId}\0${token}\0${runtimeId}\0${monotonicNs}`, "utf8").digest("hex").slice(0, 24)}`;
}

export interface KxmDrivePollProjection {
  driveId: string;
  mode: "simulated" | "live";
  openedAt: string;
  receipt: KxmDriveReceipt | null;
  verified: boolean;
  divergence?: string;
}

export interface KxmDriveReceiptCloseInfo {
  kind: "terminal" | "handoff" | "unsettled";
  reason?: string;
  handoff?: KxmdRunHandoff;
  error?: { class: string; component: string; retryable: boolean };
  producerId: string;
  producerClosed: boolean;
}

function driveErrorSummary(error: unknown): { class: string; component: string; retryable: boolean } {
  const raw = error instanceof KxmdConfigError ? error.issues[0]?.code : undefined;
  const className = raw && /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/.test(raw) ? raw : "drive-failure";
  return { class: className, component: "engine", retryable: false };
}

function receiptHandoff(handoff: KxmdRunHandoff): KxmDriveReceiptHandoff {
  return {
    reason: handoff.reason,
    detail: handoff.detail,
    ...(handoff.field !== undefined ? { field: handoff.field } : {}),
    ...(handoff.stepId !== undefined ? { stepId: handoff.stepId } : {}),
    ...(handoff.attemptId !== undefined ? { attemptId: handoff.attemptId } : {}),
  };
}

function appendDriveOpened(
  context: KxmdRuntimeContext,
  runId: string,
  driveId: string,
  mode: "simulated" | "live",
): { sequence: number; occurredAt: string } {
  return context.eventStore.transaction(() => {
    const run = requireRun(context, runId);
    const now = new Date().toISOString();
    const sequence = context.eventStore.nextSequence(runId);
    const event: KxmdRunEvent = {
      ...kxmdEventBase(context, run, now, kxmdMonotonicNs()),
      eventId: newKxmdEventId(),
      eventType: "run.drive_opened",
      sequence,
      payload: { driveId, mode },
    };
    context.eventStore.appendEvent(event);
    const next = foldStoredKxmdRun(context, run);
    persistKxmdRunState(context, runId, next, sequence);
    return { sequence, occurredAt: now };
  });
}

export function recordDriveReceipt(
  context: KxmdRuntimeContext,
  session: KxmDriveSession,
  closeInfo: KxmDriveReceiptCloseInfo,
): void {
  if (isKxmdRuntimeContextClosed(context)) return;
  try {
    const run = context.eventStore.run(session.runId);
    if (!run) return;
    const state = foldStoredKxmdRun(context, run);
    const events = context.eventStore.events(session.runId, 0, 1_000_000);
    if (events.length === 0) return;
    const opened = state.drive;
    const openedEvent = opened
      ? events.find((event) => event.sequence === opened.openedSequence && event.eventType === "run.drive_opened")
      : events.find((event) => event.eventType === "run.drive_opened" && event.payload.driveId === session.driveId);
    const last = events[events.length - 1]!;
    const openedSequence = opened?.openedSequence ?? openedEvent?.sequence;
    if (openedSequence === undefined) return;
    const closedAt = new Date().toISOString();
    const receipt: KxmDriveReceipt = {
      schema: KXMD_DRIVE_RECEIPT_SCHEMA,
      driveId: session.driveId,
      runId: session.runId,
      projectId: run.projectId,
      homeRuntimeId: session.homeRuntimeId,
      mode: session.mode,
      openedAt: openedEvent?.occurredAt ?? session.openedAt,
      openedSequence,
      closedAt,
      lastSequence: last.sequence,
      logHash: hashKxmDriveLog(events.filter((event) => event.sequence >= 1 && event.sequence <= last.sequence)),
      settlement: {
        kind: closeInfo.kind,
        status: state.status,
        reason: closeInfo.reason ?? state.terminalReason ?? "",
        ...(closeInfo.kind === "handoff" && closeInfo.handoff ? { handoff: receiptHandoff(closeInfo.handoff) } : {}),
        ...(closeInfo.error !== undefined ? { error: closeInfo.error } : {}),
      },
      budget: driveReceiptBudget(context, run.runId, state, events, closedAt),
      producer: { id: closeInfo.producerId, closed: closeInfo.producerClosed },
    };
    context.eventStore.insertDriveReceipt(receipt);
    if (closeInfo.kind === "handoff") {
      releaseKxmdRun(context.eventStore.path, session.runId, session.token);
    }
  } catch {
    // The drive result governs; a missing receipt is visible on poll.
  }
}

export function kxmDrivePollProjection(
  context: KxmdRuntimeContext,
  runId: string,
  state: KxmdRunState,
): KxmDrivePollProjection | undefined {
  if (!state.drive) return undefined;
  const events = context.eventStore.events(runId, 0, 1_000_000);
  const openedEvent = events.find((event) => event.sequence === state.drive!.openedSequence);
  let receipt: KxmDriveReceipt | null = null;
  let unreadable = false;
  try {
    receipt = context.eventStore.driveReceipt(state.drive.driveId) ?? null;
  } catch {
    unreadable = true;
  }
  const projection: KxmDrivePollProjection = {
    driveId: state.drive.driveId,
    mode: state.drive.mode,
    openedAt: openedEvent?.occurredAt ?? "",
    receipt: unreadable ? null : receipt,
    verified: false,
  };
  if (unreadable) {
    projection.divergence = "receipt unreadable";
    return projection;
  }
  if (!receipt) {
    projection.divergence = "no receipt";
    return projection;
  }
  const checked = verifyKxmDriveReceipt(receipt, events, state.status, {
    runId,
    driveId: state.drive.driveId,
  });
  projection.verified = checked.verified;
  if (checked.divergence !== undefined) projection.divergence = checked.divergence;
  return projection;
}

function inflightAttemptId(state: KxmdRunState): string | undefined {
  const leftover = unreconciledPanelAttemptId(state);
  if (leftover) return leftover;
  if (state.currentStep?.attemptId) {
    const located = kxmdFoldPanelAttempt(state.currentStep, state.currentStep.attemptId);
    const status = located?.attempt.status;
    if (status === "starting" || status === "executing" || status === "settling") return state.currentStep.attemptId;
  }
  return undefined;
}

function recordExecutingUnrecordedFailure(context: KxmdRuntimeContext, runId: string, attemptId: string, stepId: string): void {
  context.eventStore.transaction(() => {
    const run = requireRun(context, runId);
    const now = new Date().toISOString();
    const sequence = context.eventStore.nextSequence(runId);
    const event: KxmdRunEvent = {
      ...kxmdEventBase(context, run, now, kxmdMonotonicNs()),
      eventId: newKxmdEventId(),
      eventType: "run.status_changed",
      sequence,
      payload: { status: "failed", reason: "executing_unrecorded", stepId },
    };
    context.eventStore.appendEvent(event);
    context.eventStore.settleCapability(attemptId, "revoked");
    const next = foldStoredKxmdRun(context, run);
    persistKxmdRunState(context, runId, next, sequence);
    context.eventStore.updateRunStatus(runId, "failed", now);
  });
}

function recordBareDriveFailure(context: KxmdRuntimeContext, runId: string): void {
  if (isKxmdRuntimeContextClosed(context)) return;
  try {
    const run = context.eventStore.run(runId);
    if (!run) return;
    const state = foldStoredKxmdRun(context, run);
    if (isTerminalRunStatus(state.status) || state.status === "cancelling") return;
    const inflight = inflightAttemptId(state);
    if (inflight) {
      const currentStep = state.currentStep;
      const located = kxmdFoldPanelAttempt(currentStep, inflight);
      if (currentStep && currentStep.panel.order.length === 1 && located?.attempt.status === "starting") {
        const plan = rehydrateKxmdCompiledPlanFromStore(context.eventStore, run);
        const step = plan.steps[currentStep.stepId];
        if (step?.kind === "gate") return;
        if (step && (step.kind === "agent" || step.kind === "moa") && step.assignments.maximum > 1) return;
        recordExecutingUnrecordedFailure(context, runId, inflight, currentStep.stepId);
      }
      return;
    }
    cancelKxmdRun(context, runId, { reason: "drive_error" });
  } catch {
    // The original drive error governs; this is a best-effort bare-running brake.
  }
}

async function closeDriveProducer(producer: KxmdProducer): Promise<void> {
  if (typeof producer.close !== "function") return;
  try {
    await producer.close();
  } catch {
    // Session ownership ends even if producer cleanup fails.
  }
}

export class KxmdRunScheduler {
  private readonly context: KxmdRuntimeContext;
  private readonly bundle: KxmdProjectBundle;
  private readonly configRevision: string;

  private constructor(context: KxmdRuntimeContext, bundle: KxmdProjectBundle) {
    this.context = context;
    this.bundle = bundle;
    this.configRevision = bundle.configRevision;
  }

  static for(context: KxmdRuntimeContext, bundle: KxmdProjectBundle): KxmdRunScheduler {
    if (String(bundle.project.value.id) !== context.projectId) {
      throw runtimeError("run_owner_mismatch", context.projectId, "scheduler bundle project does not match the runtime context");
    }
    const limits = kxmdProjectAdmissionLimits(bundle);
    bindKxmdSchedulerPolicy(context.eventStore.path, limits.maxConcurrentRuns, bundle.configRevision);
    return new KxmdRunScheduler(context, bundle);
  }

  enqueue(
    runId: string,
    producer: KxmdProducer,
    options: { allowLimits?: boolean; liveMode?: boolean } = {},
  ): Promise<KxmdRunDriveResult> {
    requireTrustedProducer(producer);
    const policy = kxmdSchedulerPolicy(this.context.eventStore.path);
    if (!policy || policy.configRevision !== this.configRevision) {
      return Promise.reject(runtimeError("scheduler_policy_conflict", runId, "scheduler handle does not match the active policy"));
    }
    try {
      const run = requireRun(this.context, runId);
      const envelope = loadKxmdRunPlanEnvelope(this.context.eventStore, run);
      return enqueueKxmdScheduledRun(
        this.context.eventStore.path,
        runId,
        envelope.revisions.config,
        envelope.projectLimits.maxConcurrentRuns,
        (token) => driveAdmitted(this.context, runId, producer, token, options),
      ) as Promise<KxmdRunDriveResult>;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  openDriveSession(runId: string, options: OpenKxmDriveSessionOptions): Promise<KxmDriveSessionHandle> {
    const policy = kxmdSchedulerPolicy(this.context.eventStore.path);
    if (!policy || policy.configRevision !== this.configRevision) {
      return Promise.reject(runtimeError("scheduler_policy_conflict", runId, "scheduler handle does not match the active policy"));
    }
    try {
      const run = requireRun(this.context, runId);
      if (isTerminalRunStatus(run.status)) {
        return Promise.reject(runtimeError("run_busy", runId, `run ${runId} is already ${run.status}`));
      }
    } catch (error) {
      return Promise.reject(error);
    }

    const limits = kxmdProjectAdmissionLimits(this.bundle);
    const driveOptions: { allowLimits?: boolean; liveMode?: boolean } = {
      liveMode: options.liveMode ?? options.mode === "live",
    };
    if (options.allowLimits !== undefined) driveOptions.allowLimits = options.allowLimits;
    let opened = false;
    const pending = {
      resolve: (_value: KxmdRunDriveResult) => undefined as void,
      reject: (_error: unknown) => undefined as void,
    };
    const settled = new Promise<KxmdRunDriveResult>((resolve, reject) => {
      pending.resolve = resolve;
      pending.reject = reject;
    });
    void settled.then(undefined, () => undefined);

    return new Promise<KxmDriveSessionHandle>((resolveOpen, rejectOpen) => {
      const queued = enqueueKxmdScheduledRun(
        this.context.eventStore.path,
        runId,
        this.configRevision,
        limits.maxConcurrentRuns,
        async (token) => {
          let producer: KxmdProducer | undefined;
          try {
            producer = options.createProducer();
            requireTrustedProducer(producer);
            const current = requireRun(this.context, runId);
            if (current.status === "created") {
              pinKxmdCompiledPlan(this.context, this.bundle, runId);
            }
            const started = startKxmdRun(this.context, runId, driveOptions);
            if (started.handoff) {
              const error = runtimeError("run_handoff_required", runId, started.handoff.detail);
              Object.assign(error, { handoff: started.handoff });
              throw error;
            }
            const driveId = newDriveId(runId, token, this.context.homeRuntimeId, kxmdMonotonicNs());
            const openedMeta = appendDriveOpened(this.context, runId, driveId, options.mode);
            const startedState = foldStoredKxmdRun(this.context, requireRun(this.context, runId));
            const deadlineAt = driveDeadlineAt(this.context, runId, startedState);
            const session: KxmDriveSession = {
              driveId,
              runId,
              token,
              homeRuntimeId: this.context.homeRuntimeId,
              mode: options.mode,
              openedAt: openedMeta.occurredAt,
              producerId: producer.id,
              controller: new AbortController(),
              settled,
              ...(deadlineAt !== undefined ? { deadlineAt } : {}),
            };
            attachKxmDriveSession(this.context.eventStore.path, runId, token, session);
            opened = true;
            resolveOpen({ driveId, settled });
            try {
              const result = await driveAdmitted(this.context, runId, producer, token, driveOptions);
              const kind = result.handoff ? "handoff" : isTerminalRunStatus(result.state.status) ? "terminal" : "unsettled";
              recordDriveReceipt(this.context, session, {
                kind,
                ...(result.state.terminalReason !== undefined ? { reason: result.state.terminalReason } : result.handoff ? { reason: result.handoff.reason } : {}),
                ...(result.handoff ? { handoff: result.handoff } : {}),
                producerId: producer.id,
                producerClosed: false,
              });
              pending.resolve(result);
              return result;
            } catch (error) {
              recordBareDriveFailure(this.context, runId);
              let foldedStatus: string | undefined;
              try {
                foldedStatus = foldStoredKxmdRun(this.context, requireRun(this.context, runId)).status;
              } catch {
                foldedStatus = undefined;
              }
              recordDriveReceipt(this.context, session, {
                kind: foldedStatus !== undefined && isTerminalRunStatus(foldedStatus as KxmdRunStatus) ? "terminal" : "unsettled",
                error: driveErrorSummary(error),
                producerId: producer.id,
                producerClosed: false,
              });
              pending.reject(error);
              throw error;
            }
          } finally {
            if (producer) await closeDriveProducer(producer);
            clearKxmDriveSession(this.context.eventStore.path, runId, token);
          }
        },
      ) as Promise<KxmdRunDriveResult>;
      void queued.then(undefined, (error) => {
        if (!opened) {
          rejectOpen(error);
        }
      });
    });
  }
}

export function verifyKxmdAttemptCapability(
  context: KxmdRuntimeContext,
  presented: string,
  expected: { runId: string; attemptId: string },
): KxmdAttemptCapabilityRecord {
  const presentedHash = hashCapabilitySecret(presented);
  const row = context.eventStore.capabilityByHash(presentedHash);
  const run = context.eventStore.run(expected.runId);
  const folded = run ? foldStoredKxmdRun(context, run) : undefined;
  const hashBuf = Buffer.from(presentedHash);
  const storedBuf = Buffer.from(row?.capabilityHash ?? presentedHash);
  const hashMatch = hashBuf.length === storedBuf.length && timingSafeEqual(hashBuf, storedBuf);
  const located = kxmdFoldPanelAttempt(folded?.currentStep, expected.attemptId);
  const ok = Boolean(
    hashMatch
    && row
    && row.state === "issued"
    && row.runId === expected.runId
    && row.attemptId === expected.attemptId
    && (row.producerId === "driver-simulated" || row.producerId === "pi" || row.producerId === "oneshot")
    && folded
    && folded.status === "running"
    && folded.currentStep
    && folded.currentStep.stepId === row.stepId
    && folded.currentStep.stepAttempt === row.stepAttempt
    && located
    && located.assignmentId === row.assignmentId
    && located.attempt.status === "executing",
  );
  if (!ok) {
    throw runtimeError("capability_rejected", expected.attemptId, "attempt capability was rejected");
  }
  return {
    ...row!,
    runPlanHash: folded!.runPlanHash ?? "",
    toolPolicyRevision: run!.toolPolicyRevision,
  };
}

interface ProducerFailureObservation {
  classified: ReturnType<typeof classifyRouteFailure>;
  sessionCarry?: RouteSessionCarry;
}

interface AttemptFallbackState {
  policy: FallbackPolicy;
  chain: FallbackCandidate[];
  index: number;
  switches: number;
  basePrompt: string;
  stickyRouteId?: string;
}

const attemptFallback = new Map<string, AttemptFallbackState>();
const runStickyRoute = new Map<string, string>();

function observeProducerFailure(error: unknown, capability: string | undefined): { code: string; failure: ProducerFailureObservation } {
  // Never throw while classifying a throw: a producer can reject with anything
  // (Object.create(null) defeats String(), an Error whose message is not a string
  // defeats split()), and a throwing classifier would reroute a producer_rejected
  // settle into the execution-error path.
  try {
    const raw = error instanceof Error ? error.message : error;
    const message = typeof raw === "string" ? raw : "";
    let text = message;
    if (capability) text = text.split(capability).join("[redacted]");
    text = text.replace(/kxmdcap_[A-Za-z0-9_-]+/g, "[redacted]");
    const match = /^[a-z][a-z0-9]*(?:_[a-z0-9]+){1,3}/.exec(text);
    const extracted = match?.[0] ?? "";
    const code = extracted.length > 0 && extracted.length <= 64 ? extracted : "producer_error";
    const record = error && typeof error === "object" ? error as Record<string, unknown> : undefined;
    const statusValue = record?.statusCode ?? record?.status ?? record?.httpStatus;
    const httpStatus = typeof statusValue === "number" && Number.isInteger(statusValue) ? statusValue : undefined;
    const name = error instanceof Error ? error.name : undefined;
    const sessionCarry = parseSessionCarry(record?.sessionCarry);
    return {
      code,
      failure: {
        classified: classifyRouteFailure({ code, text: text.slice(0, 500), httpStatus, name }),
        ...(sessionCarry ? { sessionCarry } : {}),
      },
    };
  } catch {
    return { code: "producer_error", failure: { classified: classifyRouteFailure({ code: "producer_error" }) } };
  }
}

function invokeProducer(
  producer: KxmdProducer,
  request: KxmdProducerRequest,
): Promise<{ result?: KxmdProducerResult; error: boolean; errorCode?: string; failure?: ProducerFailureObservation }> {
  // The reason a producer refused is the single most useful fact about a failed attempt,
  // and it used to be discarded here: a live drive that could not authenticate read in the
  // event log exactly like a simulation that ran fine. But the message is producer-
  // controlled text and must never reach durable records as-is — a producer that throws
  // its capability (the hygiene contract tests exactly that) would persist the secret.
  // So: redact the attempt capability and anything capability-shaped, then keep only a
  // leading machine-code identifier (lowercase segments joined by underscores). Anything
  // else — prose, free text, a redacted-to-empty message — records as producer_error.
  let pending: Promise<KxmdProducerResult>;
  try {
    pending = Promise.resolve(producer.produce(request));
  } catch (error) {
    const observed = observeProducerFailure(error, request.capability);
    return Promise.resolve({ error: true, errorCode: observed.code, failure: observed.failure });
  }
  return pending.then(
    (result) => ({ result, error: false }),
    (error) => {
      const observed = observeProducerFailure(error, request.capability);
      return { error: true, errorCode: observed.code, failure: observed.failure };
    },
  );
}

function stickyRouteFromEvents(context: KxmdRuntimeContext, runId: string): string | undefined {
  const remembered = runStickyRoute.get(runId);
  if (remembered) return remembered;
  let found: string | undefined;
  for (const event of context.eventStore.events(runId, 0, 100000)) {
    if (event.eventType !== "routing.attempt.recorded") continue;
    const routing = (event.payload as { routing?: { providerMetadata?: { fallbackRoute?: unknown } } }).routing;
    const route = routing?.providerMetadata?.fallbackRoute;
    if (typeof route === "string" && route.length > 0) found = route;
  }
  return found;
}

function stickyWalkRoute(
  context: KxmdRuntimeContext,
  step: KxmdCompiledStep,
  agentId: string,
  runId: string,
  liveWrite: boolean,
): ResolvedProducerRoute | undefined {
  const loaded = loadAgentFallback(context.projectRoot, agentId, { liveWrite });
  if (!loaded || loaded.policy.revert !== "never") return undefined;
  const sticky = stickyRouteFromEvents(context, runId);
  if (!sticky) return undefined;
  const candidate = loaded.chain.find((item) => item.routeId === sticky);
  if (!candidate) return undefined;
  return candidateToRoute(candidate, loaded.roleId);
}

function candidateToRoute(candidate: FallbackCandidate, role: string): ResolvedProducerRoute {
  return {
    provider: candidate.provider,
    model: candidate.model,
    selector: candidate.selector,
    harness: candidate.harness,
    routeId: candidate.routeId,
    role,
    permissions: [...candidate.permissions],
    ...(candidate.effort ? { effort: candidate.effort } : {}),
  };
}

function rememberAttemptFallback(
  attemptId: string,
  loaded: { policy: FallbackPolicy; chain: FallbackCandidate[] },
  index: number,
  basePrompt: string,
): void {
  if (loaded.chain.length < 2 || loaded.policy.onError.length === 0 || loaded.policy.maxSwitches <= 0) return;
  if (index < 0 || index >= loaded.chain.length) return;
  attemptFallback.set(attemptId, {
    policy: loaded.policy,
    chain: loaded.chain,
    index,
    switches: 0,
    basePrompt,
  });
}

function appendRouteSwitch(
  context: KxmdRuntimeContext,
  member: PreparedDispatch,
  routeSwitch: { from: string; to: string; reason: string; effort?: string },
): void {
  const run = requireRun(context, member.run.runId);
  const now = new Date().toISOString();
  const sequence = context.eventStore.nextSequence(run.runId);
  const event: KxmdRunEvent = {
    ...kxmdEventBase(context, run, now, kxmdMonotonicNs()),
    eventId: newKxmdEventId(),
    eventType: "routing.route_switched",
    sequence,
    payload: {
      attemptId: member.attemptId,
      stepId: member.stepId,
      routeSwitch: {
        from: routeSwitch.from,
        to: routeSwitch.to,
        reason: routeSwitch.reason,
        ...(routeSwitch.effort ? { effort: routeSwitch.effort } : {}),
      },
    },
  };
  context.eventStore.appendEvent(event);
  const next = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, run.runId, next, sequence);
  try {
    context.logger?.({
      event: "route_switch",
      runId: run.runId,
      attemptId: member.attemptId,
      stepId: member.stepId,
      from: routeSwitch.from,
      to: routeSwitch.to,
      reason: routeSwitch.reason,
      ...(routeSwitch.effort ? { effort: routeSwitch.effort } : {}),
    });
  } catch {
    // Logging is best effort and never fails a switch.
  }
}

async function produceWithRouteFallback(
  context: KxmdRuntimeContext,
  member: PreparedDispatch,
  producer: KxmdProducer,
): Promise<{ result?: KxmdProducerResult; error: boolean; errorCode?: string }> {
  const session = attemptFallback.get(member.attemptId);
  let request = member.request;
  let produced = await invokeProducer(producer, request);
  if (!session) return producerOutcome(produced);
  let carry: RouteSessionCarry | undefined;
  while (produced.error) {
    const current = session.chain[session.index];
    if (!current) break;
    const failure = produced.failure?.classified ?? classifyRouteFailure({ code: produced.errorCode, text: produced.errorCode });
    const decision = decideRouteSwitch({
      policy: session.policy,
      chain: session.chain,
      currentRouteId: current.routeId,
      switchesUsed: session.switches,
      failure,
      ...(current.effort || member.request.thinking ? { currentEffort: current.effort ?? member.request.thinking } : {}),
    });
    if (decision.action !== "switch") break;
    appendRouteSwitch(context, member, {
      from: current.routeId,
      to: decision.to.routeId,
      reason: decision.reason,
      ...(decision.effort ? { effort: decision.effort } : {}),
    });
    session.switches += 1;
    session.index = session.chain.findIndex((candidate) => candidate.routeId === decision.to.routeId);
    carry = mergeSessionCarry(carry, produced.failure?.sessionCarry);
    request = {
      ...member.request,
      prompt: carryForwardPrompt(session.basePrompt, carry),
      model: decision.to.model,
      provider: decision.to.provider,
      harness: decision.to.harness,
      ...(decision.effort ? { thinking: decision.effort } : {}),
    };
    produced = await invokeProducer(producer, request);
  }
  if (!produced.error && session.switches > 0 && session.policy.revert === "never") {
    const route = session.chain[session.index];
    if (route) {
      session.stickyRouteId = route.routeId;
      runStickyRoute.set(member.run.runId, route.routeId);
    }
  }
  return producerOutcome(produced);
}

function producerOutcome(produced: { result?: KxmdProducerResult; error: boolean; errorCode?: string }): { result?: KxmdProducerResult; error: boolean; errorCode?: string } {
  return {
    error: produced.error,
    ...(produced.result !== undefined ? { result: produced.result } : {}),
    ...(produced.errorCode !== undefined ? { errorCode: produced.errorCode } : {}),
  };
}

export interface KxmdPreparedGateDispatch {
  readonly run: KxmdRunRecord;
  readonly envelope: KxmdRunPlanEnvelope;
  readonly stepId: string;
  readonly stepAttempt: number;
  readonly assignmentId: string;
  readonly attemptId: string;
  readonly effectId: string;
  readonly controller: AbortController;
  readonly state: KxmdRunState;
}

export interface KxmdGateDispatchSeams {
  afterEvaluate?: ((prepared: KxmdPreparedGateDispatch) => void) | undefined;
  afterObservationWrite?: ((prepared: KxmdPreparedGateDispatch) => void) | undefined;
  afterUncertaintyWrite?: ((prepared: KxmdPreparedGateDispatch) => void) | undefined;
  afterSettlementCommit?: ((prepared: KxmdPreparedGateDispatch) => void) | undefined;
  afterSpawnRecord?: ((prepared: KxmdPreparedGateDispatch) => void) | undefined;
  beforeCommandSpawn?: ((prepared: KxmdPreparedGateDispatch) => void) | undefined;
  beforeCommandSettle?: ((prepared: KxmdPreparedGateDispatch) => void) | undefined;
}

export const kxmdGateDispatchSeams: KxmdGateDispatchSeams = {};

/**
 * Load the dispatch context for the step this drive is about to enter. Every
 * git check, hash and file read happens here, before the IMMEDIATE transaction.
 * A project with no authored memory and no promoted skill is detected by a
 * directory probe alone and loads nothing. When the peek cannot see an agent
 * step about to be entered, the sources are marked not loaded, so a birth that
 * races the peek records a gap instead of dispatching unchecked context.
 */
function peekDispatchContextSources(context: KxmdRuntimeContext, runId: string): DispatchContextSources {
  if (!dispatchContextPresent(context.projectRoot)) return EMPTY_DISPATCH_SOURCES;
  let run: KxmdRunRecord;
  try {
    run = requireRun(context, runId);
    const state = foldStoredKxmdRun(context, run);
    const plan = rehydrateKxmdCompiledPlanFromStore(context.eventStore, run);
    if (state.status !== "running" || state.currentStep) return NOT_LOADED_DISPATCH_SOURCES;
    const next = plan.steps[state.pendingStepId ?? plan.entryStepId];
    if (next?.kind !== "agent" && next?.kind !== "moa") return NOT_LOADED_DISPATCH_SOURCES;
  } catch {
    // prepareDispatch reads the same run and raises the authoritative error.
    return NOT_LOADED_DISPATCH_SOURCES;
  }
  return loadDispatchContextSources({
    projectRoot: context.projectRoot,
    projectId: run.projectId,
    pinnedMemoryRevision: run.memoryRevision,
  });
}

async function stepLocked(context: KxmdRuntimeContext, runId: string, producer: KxmdProducer, token: string): Promise<KxmdRunDriveResult> {
  const dispatchSources = peekDispatchContextSources(context, runId);
  const prepared = context.eventStore.transaction(() => prepareDispatch(context, runId, producer.id, dispatchSources));
  if (prepared.kind === "return") {
    return prepared.handoff ? { state: prepared.state, handoff: prepared.handoff } : { state: prepared.state };
  }

  if (prepared.kind === "gate") {
    const step = prepared.envelope.plan.steps[prepared.stepId];
    if (!step || step.kind !== "gate") {
      throw runtimeError("run_events_illegal", prepared.run.runId, "prepared gate step is not a gate");
    }
    const definition = prepared.envelope.gates.definitions[step.gate];
    if (definition?.kind === "command") {
      return runPreparedCommandGate(context, prepared, definition, token);
    }
    if (!definition || definition.kind !== "artifacts-exist") {
      throw runtimeError("run_events_illegal", prepared.run.runId, "prepared gate is not artifacts-exist");
    }
    registerKxmdAttemptController(context.eventStore.path, runId, { attemptId: prepared.attemptId, controller: prepared.controller });
    const clearBudget = armRunDurationBudgetTimer(context, runId);
    try {
      const observation = evaluateArtifactsGate(context, definition);
      kxmdGateDispatchSeams.afterEvaluate?.(prepared);
      return context.eventStore.transaction(() => settlePreparedGate(context, prepared, observation));
    } finally {
      clearBudget();
      unregisterKxmdAttemptController(context.eventStore.path, runId, prepared.attemptId);
    }
  }

  return drivePanel(context, prepared.panel, producer);
}

async function runPreparedCommandGate(
  context: KxmdRuntimeContext,
  prepared: KxmdPreparedGateDispatch,
  definition: { readonly kind: "command"; readonly argv: readonly string[]; readonly timeoutMs: number; readonly cwd?: "control" },
  token: string,
): Promise<KxmdRunDriveResult> {
  assertCommandSeatbelt(definition.argv.join(" "));
  const storePath = context.eventStore.path;
  const observer = createCommandObserver({
    definition,
    cwd: context.projectRoot,
    signal: prepared.controller.signal,
    onSpawned: () => {
      if (isKxmdRuntimeContextClosed(context)) return;
      try {
        context.eventStore.transaction(() => {
          recordGateSpawnedInTransaction(context, prepared.run, prepared.envelope, prepared.stepId);
          kxmdGateDispatchSeams.afterSpawnRecord?.(prepared);
        });
      } catch (error) {
        // Mark the hold unsettled synchronously BEFORE the observer stop path
        // can take any fallible action (group signalling) on this attempt.
        try {
          markKxmdGateHoldUnsettled(storePath, prepared.run.runId, token, prepared.attemptId);
        } catch {
          // The hold is already unsettled or released; the original failure governs.
        }
        throw error;
      }
    },
  });
  armKxmdGateHold(storePath, prepared.run.runId, token, prepared.attemptId, () => observer.requestStop("cancel"));
  registerKxmdAttemptController(storePath, prepared.run.runId, { attemptId: prepared.attemptId, controller: prepared.controller });
  const clearBudget = armRunDurationBudgetTimer(context, prepared.run.runId);
  const unhookClose = registerKxmdRuntimeCloseHook(context, () => {
    try {
      markKxmdGateHoldUnsettled(storePath, prepared.run.runId, token, prepared.attemptId);
    } catch {
      // Hold may already be unsettled.
    }
    dropKxmdGateStopHook(storePath, prepared.run.runId, prepared.attemptId);
    observer.beginBoundedCleanup();
  });
  try {
    kxmdGateDispatchSeams.beforeCommandSpawn?.(prepared);
    const outcome = await observer.run();
    dropKxmdGateStopHook(storePath, prepared.run.runId, prepared.attemptId);
    if (isKxmdRuntimeContextClosed(context)) {
      try {
        markKxmdGateHoldUnsettled(storePath, prepared.run.runId, token, prepared.attemptId);
      } catch {
        // already unsettled
      }
      return closedCommandHandoff(context, prepared, outcome.kind === "uncertain" ? outcome.reason : "lost-close");
    }
    if (outcome.kind === "no-start") {
      return commitOwnedCommandSettlement(context, prepared, token, () => (
        recordGateNoStartInTransaction(context, prepared.run, prepared.envelope, prepared.stepId, outcome.observation)
      ), outcome.observation);
    }
    if (outcome.kind === "complete") {
      try {
        kxmdGateDispatchSeams.beforeCommandSettle?.(prepared);
      } catch (error) {
        // Retain the unsettled hold and attempt a truthful recording-error
        // uncertainty only if no observation was committed.
        return recoverCommandRecordingFailure(context, prepared, token, outcome.observation, error);
      }
      if (isKxmdRuntimeContextClosed(context)) {
        try {
          markKxmdGateHoldUnsettled(storePath, prepared.run.runId, token, prepared.attemptId);
        } catch {
          // already unsettled
        }
        return closedCommandHandoff(context, prepared, "lost-close");
      }
      return commitOwnedCommandSettlement(context, prepared, token, () => settlePreparedGate(context, prepared, outcome.observation), outcome.observation);
    }
    return commitCommandUncertainty(context, prepared, token, outcome.reason, outcome.observation);
  } finally {
    unhookClose();
    clearBudget();
    unregisterKxmdAttemptController(storePath, prepared.run.runId, prepared.attemptId);
  }
}

function closedCommandHandoff(
  context: KxmdRuntimeContext,
  prepared: KxmdPreparedGateDispatch,
  reason: string,
): KxmdRunDriveResult {
  let state: KxmdRunDriveResult["state"];
  try {
    state = foldStoredKxmdRun(context, requireRun(context, prepared.run.runId));
  } catch {
    state = prepared.state;
  }
  return {
    state,
    handoff: {
      reason: "attempt_unsettled",
      stepId: prepared.stepId,
      attemptId: prepared.attemptId,
      detail: reason,
    },
  };
}

function commitOwnedCommandSettlement(
  context: KxmdRuntimeContext,
  prepared: KxmdPreparedGateDispatch,
  token: string,
  write: () => { state: KxmdRunDriveResult["state"] },
  observation: KxmdGateObservationInput,
): KxmdRunDriveResult {
  let committed: { state: KxmdRunDriveResult["state"] };
  try {
    committed = context.eventStore.transaction(() => write());
  } catch (error) {
    return recoverCommandRecordingFailure(context, prepared, token, observation, error);
  }
  try {
    kxmdGateDispatchSeams.afterSettlementCommit?.(prepared);
  } catch (error) {
    return retainCommittedCommandProof(context, prepared, token, error);
  }
  try {
    finishKxmdOwnedGate(context.eventStore.path, prepared.run.runId, token, prepared.attemptId);
  } catch (error) {
    return retainCommittedCommandProof(context, prepared, token, error);
  }
  return committed;
}

function retainCommittedCommandProof(
  context: KxmdRuntimeContext,
  prepared: KxmdPreparedGateDispatch,
  token: string,
  error: unknown,
): never {
  try {
    finishOwnedGateAfterCommittedTerminalProof(context, prepared, token);
  } catch {
    // Invalid identity or hold state inside finish stays fail-closed; do not force or retry a release.
  }
  throw error;
}

function finishOwnedGateAfterCommittedTerminalProof(
  context: KxmdRuntimeContext,
  prepared: KxmdPreparedGateDispatch,
  token: string,
): void {
  if (isKxmdRuntimeContextClosed(context)) return;
  const run = context.eventStore.run(prepared.run.runId);
  if (!run || run.projectId !== context.projectId || run.homeRuntimeId !== context.homeRuntimeId) return;
  const row = context.eventStore.gateAttempt(prepared.attemptId);
  const preparedIdentity = {
    runId: prepared.run.runId,
    attemptId: prepared.attemptId,
    assignmentId: prepared.assignmentId,
    effectId: prepared.effectId,
    stepId: prepared.stepId,
  };
  if (!row || !gateRowIdentityMatches(row, preparedIdentity) || row.projectId !== context.projectId || row.homeRuntimeId !== context.homeRuntimeId) {
    return;
  }
  const observation = context.eventStore.gateObservationForAttempt(prepared.attemptId);
  const evidence = context.eventStore.gateEvidenceForAttempt(prepared.attemptId);
  const events = context.eventStore.events(prepared.run.runId, 0, 1_000_000);
  let state;
  try {
    state = foldStoredKxmdRun(context, run);
  } catch {
    return;
  }
  const capability = context.eventStore.capabilityByAttempt(prepared.attemptId);
  if (
    !capability
    || capability.state !== "settled"
    || capability.runId !== prepared.run.runId
    || capability.attemptId !== prepared.attemptId
    || capability.assignmentId !== prepared.assignmentId
    || capability.stepId !== prepared.stepId
    || capability.stepAttempt !== prepared.stepAttempt
  ) {
    return;
  }
  const terminalProof = isEvaluatedSettledProof(row, observation, evidence)
    || isExcludedTerminalProof(state, row, observation, evidence, events);
  if (!terminalProof) return;
  const hold = kxmdGateHold(context.eventStore.path, prepared.run.runId);
  const admittedToken = kxmdAdmittedToken(context.eventStore.path, prepared.run.runId);
  if (
    !hold
    || hold.state !== "active"
    || hold.attemptId !== prepared.attemptId
    || hold.token !== token
    || admittedToken !== token
  ) {
    return;
  }
  finishKxmdOwnedGate(context.eventStore.path, prepared.run.runId, token, prepared.attemptId);
}

function recoverCommandRecordingFailure(
  context: KxmdRuntimeContext,
  prepared: KxmdPreparedGateDispatch,
  token: string,
  observation: KxmdGateObservationInput,
  error: unknown,
): KxmdRunDriveResult {
  markKxmdGateHoldUnsettled(context.eventStore.path, prepared.run.runId, token, prepared.attemptId);
  if (isKxmdRuntimeContextClosed(context)) {
    throw error;
  }
  const existing = context.eventStore.gateObservationForAttempt(prepared.attemptId);
  if (existing) {
    throw runtimeError(
      "run_events_illegal",
      prepared.run.runId,
      `command observation recording failed after committed proof: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const folded = foldStoredKxmdRun(context, requireRun(context, prepared.run.runId));
  if (folded.currentStep?.attemptId === prepared.attemptId && folded.currentStep.observationId) {
    throw runtimeError(
      "run_events_illegal",
      prepared.run.runId,
      "command observation recording failed after committed proof",
    );
  }
  const incomplete: KxmdGateObservationInput = {
    ...observation,
    completeness: "incomplete",
    errorClass: observation.errorClass ?? "recording-error",
    stopCause: observation.stopCause === "none" ? "error" : observation.stopCause,
  };
  return commitCommandUncertainty(context, prepared, token, "recording-error", incomplete, error);
}

function commitCommandUncertainty(
  context: KxmdRuntimeContext,
  prepared: KxmdPreparedGateDispatch,
  token: string,
  reason: string,
  observation: KxmdGateObservationInput,
  priorError?: unknown,
): KxmdRunDriveResult {
  try {
    markKxmdGateHoldUnsettled(context.eventStore.path, prepared.run.runId, token, prepared.attemptId);
  } catch {
    // already unsettled
  }
  if (isKxmdRuntimeContextClosed(context)) {
    if (priorError) throw priorError;
    return closedCommandHandoff(context, prepared, reason);
  }
  const existing = context.eventStore.gateObservationForAttempt(prepared.attemptId);
  if (existing) {
    throw runtimeError(
      "run_events_illegal",
      prepared.run.runId,
      "command observation already committed; uncertainty cannot replace it",
    );
  }
  const incomplete: KxmdGateObservationInput = { ...observation, completeness: "incomplete" };
  try {
    const written = context.eventStore.transaction(() => {
      const result = recordGateUncertainInTransaction(context, prepared.run, prepared.envelope, prepared.stepId, reason, incomplete);
      kxmdGateDispatchSeams.afterUncertaintyWrite?.(prepared);
      return result;
    });
    return {
      state: written.state,
      handoff: {
        reason: "attempt_unsettled",
        stepId: prepared.stepId,
        attemptId: prepared.attemptId,
        detail: reason,
      },
    };
  } catch (error) {
    if (priorError) throw priorError;
    throw error;
  }
}

interface PreparedDispatch {
  run: KxmdRunRecord;
  plan: KxmdCompiledPlan;
  step: KxmdCompiledStep;
  stepId: string;
  stepAttempt: number;
  assignmentId: string;
  attemptId: string;
  agentId: string;
  capabilityHash: string;
  producerId: string;
  request: KxmdProducerRequest;
  controller: AbortController;
  state: KxmdRunState;
}

interface PreparedPanel {
  run: KxmdRunRecord;
  plan: KxmdCompiledPlan;
  step: KxmdCompiledStep;
  stepId: string;
  stepAttempt: number;
  target: number;
  maxParallel: number;
  first: PreparedDispatch;
  state: KxmdRunState;
  /** One snapshot shared by every member born for this step attempt. */
  dispatchSources: DispatchContextSources;
}

export interface KxmdPanelMemberHook {
  readonly attemptId: string;
  readonly assignmentId: string;
  readonly stepId: string;
  readonly stepAttempt: number;
}

export interface KxmdPanelDispatchSeams {
  afterBirth?: ((member: KxmdPanelMemberHook) => void) | undefined;
  beforeAppendExecuting?: ((member: KxmdPanelMemberHook) => void) | undefined;
  failAppendExecuting?: ((member: KxmdPanelMemberHook) => boolean) | undefined;
  beforeInvoke?: ((member: KxmdPanelMemberHook) => void) | undefined;
  failSettleMember?: ((member: KxmdPanelMemberHook) => boolean) | undefined;
  skipDispatch?: (() => boolean) | undefined;
}

export const kxmdPanelDispatchSeams: KxmdPanelDispatchSeams = {};

interface ResolvedProducerRoute {
  provider: string;
  model: string;
  selector: string;
  harness: string;
  routeId: string;
  role: string;
  permissions: string[];
  effort?: string | undefined;
}

function readYamlFile(file: string): Record<string, unknown> | undefined {
  return readModelDocument(file);
}

function readModelDocument(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const parsed = parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function unreconciledPanelAttemptId(state: KxmdRunState): string | undefined {
  const current = state.currentStep;
  if (!current) return undefined;
  for (const assignmentId of current.panel.order) {
    const assignment = current.panel.assignments[assignmentId];
    if (!assignment) continue;
    for (const [attemptId, attempt] of Object.entries(assignment.attempts)) {
      if (attempt.status === "starting" || attempt.status === "executing" || attempt.status === "settling") {
        return attemptId;
      }
    }
  }
  return undefined;
}

function resolveProducerRoute(
  projectRoot: string,
  step: KxmdCompiledStep,
  agentId: string,
): ResolvedProducerRoute | { error: Omit<KxmdRunHandoff, "stepId"> } {
  if ((step.kind === "agent" || step.kind === "moa") && step.model !== undefined) {
    return {
      error: {
        reason: "step_unsupported",
        field: "model",
        detail: "producer_route_unsupported: agent step model is not honored",
      },
    };
  }
  const agentFile = findYamlBasename(join(projectRoot, ".kxmd", "agents"), agentId, "agent") ?? agentId;
  const agent = readYamlFile(join(projectRoot, ".kxmd", "agents", `${agentFile}.yaml`));
  const role = typeof agent?.role === "string" ? agent.role : "";
  if (!role) {
    return {
      error: {
        reason: "step_unsupported",
        field: "model",
        detail: "producer_route_unsupported: agent has no role",
      },
    };
  }
  const roleDoc = readYamlFile(join(projectRoot, ".kxmd", "roles", `${role}.yaml`));
  const roster = Array.isArray(roleDoc?.roster) ? roleDoc.roster : undefined;
  if (!roster) {
    return {
      error: {
        reason: "step_unsupported",
        field: "model",
        detail: `producer_route_unsupported: role '${role}' has no roster`,
      },
    };
  }
  const policy = loadRoutePolicy(projectRoot);
  for (const entry of roster) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as { route?: unknown; effort?: unknown };
    if (typeof record.route !== "string" || record.route.length === 0) continue;
    const routeFile = findYamlBasename(join(projectRoot, ".kxmd", "models"), record.route, "route") ?? record.route;
    const modelPath = join(projectRoot, ".kxmd", "models", `${routeFile}.yaml`);
    const doc = readModelDocument(modelPath);
    if (!doc) {
      return {
        error: {
          reason: "step_unsupported",
          field: "model",
          detail: `producer_route_unsupported: model file '.kxmd/models/${record.route}.yaml' is missing or unreadable`,
        },
      };
    }
    if (doc.status !== "admitted") continue;
    const modelName = typeof doc.model === "string" ? doc.model : "";
    const vendor = typeof doc.vendor === "string" ? doc.vendor : "";
    const harness = typeof doc.harness === "string" ? doc.harness : "";
    if (!modelName || !vendor || !harness) continue;
    const candidates = [modelName, `${vendor}/${modelName}`, `${harness}/${modelName}`];
    const admittedSelector = candidates.find((candidate) => policy.admitted.includes(candidate));
    const disabledSelector = candidates.find((candidate) => policy.disabled.includes(candidate));
    if (!admittedSelector && disabledSelector) {
      return {
        error: {
          reason: "step_unsupported",
          field: "model",
          detail: `producer_route_unsupported: first admitted route '${record.route}' for role '${role}' is disabled`,
        },
      };
    }
    const selector = admittedSelector ?? (modelName.includes("/") ? modelName : `${vendor}/${modelName}`);
    if (policy.disabled.includes(selector)) {
      return {
        error: {
          reason: "step_unsupported",
          field: "model",
          detail: `producer_route_unsupported: first admitted route '${record.route}' for role '${role}' is disabled`,
        },
      };
    }
    if (!policy.admitted.includes(selector)) {
      return {
        error: {
          reason: "step_unsupported",
          field: "model",
          detail: `producer_route_unsupported: model '${selector}' is not admitted`,
        },
      };
    }
    const slash = selector.indexOf("/");
    if (slash <= 0 || slash === selector.length - 1) {
      return {
        error: {
          reason: "step_unsupported",
          field: "model",
          detail: `producer_route_unsupported: invalid selector '${selector}'`,
        },
      };
    }
    const permissions = Array.isArray(doc.permissions) ? doc.permissions.filter((item): item is string => typeof item === "string") : [];
    return {
      provider: selector.slice(0, slash),
      model: selector.slice(slash + 1),
      selector,
      harness,
      routeId: routeFile,
      role,
      permissions,
      ...(typeof record.effort === "string" ? { effort: record.effort } : {}),
    };
  }
  return {
    error: {
      reason: "step_unsupported",
      field: "model",
      detail: `producer_route_unsupported: role '${role}' has no admitted route`,
    },
  };
}

function projectAgentStepTimeoutMs(context: KxmdRuntimeContext, run: KxmdRunRecord): number {
  return loadKxmdRunPlanEnvelope(context.eventStore, run).projectLimits.agentStepTimeoutMs ?? KXMD_DEFAULT_AGENT_STEP_TIMEOUT_MS;
}

function unsupportedAgentStepTimeout(step: KxmdCompiledStep, limitMs: number): Omit<KxmdRunHandoff, "stepId"> | undefined {
  if (step.kind !== "agent" && step.kind !== "moa") return undefined;
  if (step.timeoutMs === undefined || step.timeoutMs <= limitMs) return undefined;
  return {
    reason: "step_unsupported",
    field: "timeoutMs",
    detail: "step timeoutMs is wider than project limits.agentStepTimeoutMs",
  };
}

function narrowerPermission(left: "read-only" | "edit", right: "read-only" | "edit"): "read-only" | "edit" {
  return left === "read-only" || right === "read-only" ? "read-only" : "edit";
}

function stepRepositoryPermission(step: KxmdCompiledStep): "read-only" | "edit" {
  return Object.values(step.repositories).some((access) => access === "write") ? "edit" : "read-only";
}

function stepAccessDetail(step: KxmdCompiledStep): string {
  const entries = Object.entries(step.repositories);
  if (entries.length === 0) return "none";
  return entries
    .map(([id, access]) => `${id} ${access}`)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .join(", ");
}

function yamlToolsPreset(doc: Record<string, unknown> | undefined): string | undefined {
  const tools = doc?.tools;
  if (!tools || typeof tools !== "object" || Array.isArray(tools)) return undefined;
  const preset = (tools as { preset?: unknown }).preset;
  return typeof preset === "string" && preset.length > 0 ? preset : undefined;
}

/**
 * Dispatch permission is the narrowest of the role permission, the preset
 * profile, and the step repository access. A wider agent preset, or a write
 * step on a read-only chain, is step_unsupported.
 */
function resolveToolDispatch(
  projectRoot: string,
  step: KxmdCompiledStep,
  agentId: string,
): { permission: "read-only" | "edit" } | { error: Omit<KxmdRunHandoff, "stepId"> } {
  const stepPermission = stepRepositoryPermission(step);
  if (step.kind !== "agent" && step.kind !== "moa") return { permission: stepPermission };
  const agentFile = findYamlBasename(join(projectRoot, ".kxmd", "agents"), agentId, "agent") ?? agentId;
  const agent = readYamlFile(join(projectRoot, ".kxmd", "agents", `${agentFile}.yaml`));
  const roleId = typeof agent?.role === "string" ? agent.role : "";
  if (!roleId) return { permission: stepPermission };
  const roleDoc = readYamlFile(join(projectRoot, ".kxmd", "roles", `${roleId}.yaml`));
  const rawPermission = roleDoc?.permission;
  const rolePermission: "edit" | "read-only" | undefined = rawPermission === "edit" || rawPermission === "read-only" ? rawPermission : undefined;
  if (!rolePermission) return { permission: stepPermission };
  const rolePreset = yamlToolsPreset(roleDoc);
  const agentPreset = yamlToolsPreset(agent);
  const rolePresetProfile = rolePreset ? toolPresetProfile(rolePreset) : undefined;
  if (rolePreset && rolePresetProfile === "edit" && rolePermission === "read-only") {
    return {
      error: {
        reason: "step_unsupported",
        field: "tools.preset",
        detail: `tools.preset ${rolePreset} exceeds role ${roleId} permission read-only`,
      },
    };
  }
  if (agentPreset) {
    const exceeds = toolPresetExceedsRoleMessage(agentPreset, roleId, rolePermission, rolePreset);
    if (exceeds) {
      return { error: { reason: "step_unsupported", field: "tools.preset", detail: exceeds } };
    }
  }
  let chain: "read-only" | "edit" = rolePermission;
  if (rolePresetProfile) chain = narrowerPermission(chain, rolePresetProfile);
  const agentProfile = agentPreset ? toolPresetProfile(agentPreset) : undefined;
  if (agentProfile) chain = narrowerPermission(chain, agentProfile);
  const permission = narrowerPermission(chain, stepPermission);
  if (stepPermission === "edit" && permission === "read-only") {
    return {
      error: {
        reason: "step_unsupported",
        field: "permission",
        detail: `role permission ${rolePermission} resolves to ${chain}; step access ${stepAccessDetail(step)}`,
      },
    };
  }
  return { permission };
}

function executingSingletonAttempt(
  plan: KxmdCompiledPlan,
  state: KxmdRunState,
): { stepId: string; assignmentId: string; attemptId: string } | undefined {
  const current = state.currentStep;
  if (!current || current.panel.order.length !== 1) return undefined;
  const step = plan.steps[current.stepId];
  if (!step || (step.kind !== "agent" && step.kind !== "moa") || step.assignments.maximum > 1) return undefined;
  const attemptId = unreconciledPanelAttemptId(state);
  if (!attemptId) return undefined;
  const located = kxmdFoldPanelAttempt(current, attemptId);
  if (located?.attempt.status !== "executing") return undefined;
  return { stepId: current.stepId, assignmentId: located.assignmentId, attemptId };
}

function settleExitedExecutingAttempt(
  context: KxmdRuntimeContext,
  run: KxmdRunRecord,
  executing: { stepId: string; assignmentId: string; attemptId: string },
): KxmdRunState {
  const now = new Date().toISOString();
  let sequence = context.eventStore.nextSequence(run.runId);
  let mono = kxmdMonotonicNs();
  const events: KxmdRunEvent[] = [];
  const push = (eventType: string, payload: Record<string, unknown>): void => {
    events.push({
      ...kxmdEventBase(context, run, now, mono),
      eventId: newKxmdEventId(),
      eventType,
      sequence: sequence++,
      payload,
    });
    mono = kxmdIncrementMonotonicNs(mono);
  };
  push("attempt.status_changed", { attemptId: executing.attemptId, status: "settling" });
  push("assignment.result_recorded", {
    assignmentId: executing.assignmentId,
    resultClass: "producer_rejected",
    status: "result_recorded",
    producerError: "executing_unrecorded",
    reason: "executing_unrecorded",
  });
  push("attempt.status_changed", { attemptId: executing.attemptId, status: "terminal" });
  push("assignment.terminal", { assignmentId: executing.assignmentId, outcome: "failed", status: "terminal" });
  push("step.status_changed", { stepId: executing.stepId, status: "cancelled", previousStatus: "running" });
  push("run.status_changed", { status: "cancelled", reason: cancelReasonFromLog(context, run.runId) });
  for (const event of events) context.eventStore.appendEvent(event);
  context.eventStore.settleCapability(executing.attemptId, "settled");
  const next = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, run.runId, next, events[events.length - 1]!.sequence);
  context.eventStore.updateRunStatus(run.runId, "cancelled", now);
  return next;
}

function prepareDispatch(
  context: KxmdRuntimeContext,
  runId: string,
  producerId: "driver-simulated" | "pi" | string | undefined,
  dispatchSources: DispatchContextSources,
): { kind: "panel"; panel: PreparedPanel } | { kind: "return"; state: KxmdRunState; handoff?: KxmdRunHandoff } | ({ kind: "gate" } & KxmdPreparedGateDispatch) {
  const run = requireRun(context, runId);
  const plan = rehydrateKxmdCompiledPlanFromStore(context.eventStore, run);
  const state = foldStoredKxmdRun(context, run);
  if (kxmdPanelDispatchSeams.skipDispatch?.()) {
    return { kind: "return", state };
  }
  if (state.status === "cancelling" && kxmdAttemptControllers(context.eventStore.path, runId).length === 0) {
    const executing = executingSingletonAttempt(plan, state);
    if (executing) {
      const exited = readOneShotObservedChildExit(runId, executing.attemptId);
      if (exited === true) {
        return { kind: "return", state: settleExitedExecutingAttempt(context, run, executing) };
      }
      return {
        kind: "return",
        state,
        handoff: {
          reason: "attempt_unreconciled",
          stepId: executing.stepId,
          attemptId: executing.attemptId,
          detail: "issued attempt is not held by this process",
        },
      };
    }
    return {
      kind: "return",
      state,
      handoff: {
        reason: "cancel_pending_foreign",
        detail: "cancellation is pending in another process",
        ...(state.currentStep?.attemptId ? { attemptId: state.currentStep.attemptId } : {}),
      },
    };
  }
  const unreconciledAttemptId = unreconciledPanelAttemptId(state);
  if (unreconciledAttemptId) {
    const currentStepId = state.currentStep?.stepId;
    if (currentStepId === undefined) {
      throw runtimeError("run_events_illegal", runId, "unreconciled attempt is missing step identity");
    }
    return {
      kind: "return",
      state,
      handoff: {
        reason: "attempt_unreconciled",
        attemptId: unreconciledAttemptId,
        stepId: currentStepId,
        detail: "issued attempt is not held by this process",
      },
    };
  }
  if (state.status === "blocked_uncertain") {
    return {
      kind: "return",
      state,
      handoff: {
        reason: "gate_uncertain_blocked",
        ...(state.currentStep?.stepId ? { stepId: state.currentStep.stepId } : {}),
        ...(state.currentStep?.attemptId ? { attemptId: state.currentStep.attemptId } : {}),
        detail: "run is blocked_uncertain awaiting external signal or operator intervention",
      },
    };
  }
  if (state.status !== "running" || state.currentStep) {
    if (state.currentStep?.effectState === "blocked_uncertain") {
      return {
        kind: "return",
        state,
        handoff: {
          reason: "attempt_unsettled",
          stepId: state.currentStep.stepId,
          ...(state.currentStep.attemptId ? { attemptId: state.currentStep.attemptId } : {}),
          detail: "step effect is blocked_uncertain",
        },
      };
    }
    return { kind: "return", state };
  }
  const stepId = state.pendingStepId ?? plan.entryStepId;
  const step = plan.steps[stepId];
  if (!step) throw runtimeError("run_events_illegal", runId, `unknown pending step ${stepId}`);

  const allEvents = context.eventStore.events(runId, 0, 100000);
  let accumulatedMeteredCost = 0;
  let accumulatedEstimatedCost = 0;
  let unmeteredOrUnknownAttempts = 0;
  for (const ev of allEvents) {
    if (ev.eventType === "routing.attempt.recorded") {
      const routing = (ev.payload as { routing?: RoutingRecordV2 })?.routing;
      if (routing?.costBasis === "metered" && typeof routing.costUsd === "number") {
        accumulatedMeteredCost += routing.costUsd;
        accumulatedEstimatedCost += routing.costUsd;
      } else {
        if (routing?.costBasis === "unmetered" || routing?.costBasis === "unknown") {
          unmeteredOrUnknownAttempts += 1;
        }
        const meta = routing?.providerMetadata;
        const listCost = typeof meta?.listCostUsd === "number" && Number.isFinite(meta.listCostUsd) && meta.listCostUsd >= 0
          ? meta.listCostUsd
          : (typeof meta?.providerReportedCostUsd === "number" && Number.isFinite(meta.providerReportedCostUsd) && meta.providerReportedCostUsd >= 0
            ? meta.providerReportedCostUsd
            : 0);
        accumulatedEstimatedCost += listCost;
      }
    }
  }

  if (plan.limits.maxModelCost !== undefined && accumulatedMeteredCost >= plan.limits.maxModelCost) {
    return { kind: "return", ...failBudget(context, run, plan, state, "budget_model_cost", stepId) };
  }
  if (plan.limits.maxEstimatedCostUsd !== undefined && accumulatedEstimatedCost >= plan.limits.maxEstimatedCostUsd) {
    return { kind: "return", ...failBudget(context, run, plan, state, "budget_estimated_cost", stepId) };
  }

  const maxUnmeteredAttempts = 100;
  if (unmeteredOrUnknownAttempts >= maxUnmeteredAttempts) {
    return { kind: "return", ...failBudget(context, run, plan, state, "budget_unmetered_attempts", stepId) };
  }

  if (step.kind === "gate") {
    const envelope = loadKxmdRunPlanEnvelope(context.eventStore, run);
    const unsupported = unsupportedGateStep(plan, step, envelope, context);
    if (unsupported) return { kind: "return", state, handoff: { ...unsupported, stepId } };
    const definition = envelope.gates.definitions[step.gate];
    if (definition?.kind === "command") {
      const preflightResult = gateRecoveryPreflight(context);
      const firstBlocking = preflightResult.blocking[0];
      if (firstBlocking) {
        return {
          kind: "return",
          state,
          handoff: {
            reason: "gate_recovery_pending",
            attemptId: firstBlocking.attemptId,
            detail: `${preflightResult.blocking.length} unfinished gate attempt(s) in project`,
          },
        };
      }
    }
    const result = recordGateIntentInTransaction(context, run, envelope, stepId);
    const current = result.state.currentStep;
    const attemptId = current?.attemptId;
    const assignmentId = current?.assignmentId;
    const effectId = current?.effectId;
    if (
      !current
      || current.stepId !== stepId
      || attemptId === undefined
      || assignmentId === undefined
      || effectId === undefined
    ) {
      throw runtimeError("run_events_illegal", runId, "gate intent did not bind exact attempt identity");
    }
    return {
      kind: "gate",
      run,
      envelope,
      stepId,
      stepAttempt: current.stepAttempt,
      assignmentId,
      attemptId,
      effectId,
      controller: new AbortController(),
      state: result.state,
    };
  }

  const unsupported = unsupportedStep(plan, step, producerId);
  if (unsupported) return { kind: "return", state, handoff: { ...unsupported, stepId } };
  const wideTimeout = unsupportedAgentStepTimeout(step, projectAgentStepTimeoutMs(context, run));
  if (wideTimeout) return { kind: "return", state, handoff: { ...wideTimeout, stepId } };

  const firstListed = step.assignments.allowedAgents[0];
  const firstAgentId = (step.kind === "agent" || step.kind === "moa")
    ? (firstListed ? firstListed : step.agent)
    : undefined;
  if (firstAgentId) {
    const toolDispatch = resolveToolDispatch(context.projectRoot, step, firstAgentId);
    if ("error" in toolDispatch) {
      return { kind: "return", state, handoff: { ...toolDispatch.error, stepId } };
    }
  }

  let resolvedRoute: ResolvedProducerRoute | undefined;
  if (producerId !== "driver-simulated") {
    const agentId = firstAgentId
      ?? ((step.kind === "agent" || step.kind === "moa") ? step.agent : "coordinator");
    const routeResult = resolveProducerRoute(context.projectRoot, step, agentId);
    if ("error" in routeResult) {
      return { kind: "return", state, handoff: { ...routeResult.error, stepId } };
    }
    resolvedRoute = routeResult;
    const stickyRoute = stickyWalkRoute(
      context,
      step,
      agentId,
      run.runId,
      Object.values(step.repositories).some((access) => access === "write"),
    );
    if (stickyRoute && stickyRoute.routeId !== resolvedRoute.routeId) resolvedRoute = stickyRoute;
    const writeRefusal = unsupportedLiveWrite(
      context.projectRoot,
      step,
      resolvedRoute,
      loadKxmdRunPlanEnvelope(context.eventStore, run).projectLimits.maxConcurrentRuns,
    );
    if (writeRefusal) return { kind: "return", state, handoff: { ...writeRefusal, stepId } };
  }

  const used = state.stepAttempts[stepId] ?? 0;
  if (used >= step.maxAttempts) {
    return { kind: "return", ...failBudget(context, run, plan, state, "budget_step_attempts", stepId) };
  }
  const stepAttempt = used + 1;
  const now = new Date().toISOString();
  let sequence = context.eventStore.nextSequence(runId);
  let mono = kxmdMonotonicNs();
  const events: KxmdRunEvent[] = [];
  const push = (eventType: string, payload: Record<string, unknown>): void => {
    events.push({
      ...kxmdEventBase(context, run, now, mono),
      eventId: newKxmdEventId(),
      eventType,
      sequence: sequence++,
      payload,
    });
    mono = kxmdIncrementMonotonicNs(mono);
  };
  push("step.entered", { stepId, stepAttempt, status: "pending" });
  push("step.status_changed", { stepId, status: "preparing", previousStatus: "pending" });
  for (const event of events) context.eventStore.appendEvent(event);
  const entered = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, runId, entered, events[events.length - 1]!.sequence);
  const firstBirth = birthMember(context, {
    run,
    plan,
    step,
    stepId,
    stepAttempt,
    enterRunning: true,
    producerId,
    resolvedRoute,
    dispatchSources,
  });
  if ("handoff" in firstBirth) {
    return { kind: "return", state: entered, handoff: firstBirth.handoff };
  }
  const first = firstBirth;
  return {
    kind: "panel",
    panel: {
      run,
      plan,
      step,
      stepId,
      stepAttempt,
      target: step.assignments.target,
      maxParallel: step.assignments.maxParallel,
      first,
      state: first.state,
      dispatchSources,
    },
  };
}

function panelInFlight(state: KxmdRunState): number {
  const current = state.currentStep;
  if (!current) return 0;
  let count = 0;
  for (const assignmentId of current.panel.order) {
    const assignment = current.panel.assignments[assignmentId];
    if (!assignment) continue;
    for (const attempt of Object.values(assignment.attempts)) {
      if (attempt.status === "starting" || attempt.status === "executing" || attempt.status === "settling") count += 1;
    }
  }
  return count;
}

function panelFrozenState(state: KxmdRunState): boolean {
  const current = state.currentStep;
  if (!current) return true;
  return current.outcome !== undefined
    || current.status === "passed"
    || current.status === "failed"
    || current.status === "cancelled";
}

function birthAllowed(state: KxmdRunState, step: KxmdCompiledStep): boolean {
  if (state.status !== "running" || state.cancelRequested || panelFrozenState(state)) return false;
  const born = state.currentStep?.panel.order.length ?? 0;
  if (born >= step.assignments.target) return false;
  if (panelInFlight(state) >= step.assignments.maxParallel) return false;
  return true;
}

function birthMember(
  context: KxmdRuntimeContext,
  input: {
    run: KxmdRunRecord;
    plan: KxmdCompiledPlan;
    step: KxmdCompiledStep;
    stepId: string;
    stepAttempt: number;
    enterRunning?: boolean | undefined;
    producerId?: ("driver-simulated" | "pi" | string) | undefined;
    resolvedRoute?: ResolvedProducerRoute | undefined;
    dispatchSources: DispatchContextSources;
  },
): PreparedDispatch | { handoff: KxmdRunHandoff } {
  const run = requireRun(context, input.run.runId);
  const folded = foldStoredKxmdRun(context, run);
  if (!birthAllowed(folded, input.step)) {
    throw runtimeError("run_events_illegal", run.runId, "member birth is not legal");
  }
  const promptText = context.eventStore.getRunPrompt(run.runId);
  if (promptText === undefined) {
    throw runtimeError("run_prompt_mismatch", run.runId, "prompt text missing from accepted run prompt store");
  }
  const promptHash = createHash("sha256").update(promptText, "utf8").digest("hex");
  const expectedHash = run.promptSha256.replace(/^sha256:/, "");
  if (promptHash !== expectedHash) {
    throw runtimeError("run_prompt_mismatch", run.runId, "prompt text does not match accepted promptSha256");
  }
  const born = folded.currentStep?.panel.order.length ?? 0;
  const allowed = input.step.assignments.allowedAgents;
  const agentId = (allowed && allowed.length > born && allowed[born])
    ? allowed[born]!
    : (input.step.kind === "agent" || input.step.kind === "moa" ? input.step.agent : "coordinator");
  const seat = readAgentOutputSeat(context.projectRoot, agentId);
  const outputStyle = resolveOutputStyle(input.plan.outputStyle, seat.outputStyle);
  const toolDispatch = resolveToolDispatch(context.projectRoot, input.step, agentId);
  if ("error" in toolDispatch) {
    return { handoff: { ...toolDispatch.error, stepId: input.stepId } };
  }
  let resolvedRoute = input.resolvedRoute;
  if (!resolvedRoute && input.producerId && input.producerId !== "driver-simulated") {
    const routeResult = resolveProducerRoute(context.projectRoot, input.step, agentId);
    if ("error" in routeResult) {
      return { handoff: { ...routeResult.error, stepId: input.stepId } };
    }
    resolvedRoute = routeResult;
  }
  const liveProducer = Boolean(input.producerId && input.producerId !== "driver-simulated");
  const liveWrite = liveProducer && Object.values(input.step.repositories).some((access) => access === "write");
  const loadedFallback = loadAgentFallback(context.projectRoot, agentId, { liveWrite });
  let fallbackIndex = -1;
  if (loadedFallback && loadedFallback.chain.length > 1 && loadedFallback.policy.maxSwitches > 0) {
    const sticky = loadedFallback.policy.revert === "never" ? stickyRouteFromEvents(context, run.runId) : undefined;
    const stickyIndex = sticky ? loadedFallback.chain.findIndex((candidate) => candidate.routeId === sticky) : -1;
    if (!resolvedRoute) {
      fallbackIndex = stickyIndex > 0 ? stickyIndex : 0;
      const start = loadedFallback.chain[fallbackIndex];
      if (start) resolvedRoute = candidateToRoute(start, loadedFallback.roleId);
    } else if (stickyIndex > 0 && resolvedRoute.routeId !== loadedFallback.chain[stickyIndex]?.routeId) {
      const start = loadedFallback.chain[stickyIndex];
      if (start) {
        resolvedRoute = candidateToRoute(start, loadedFallback.roleId);
        fallbackIndex = stickyIndex;
      }
    } else {
      fallbackIndex = loadedFallback.chain.findIndex((candidate) => candidate.routeId === resolvedRoute?.routeId);
      if (fallbackIndex >= 0 && loadedFallback.policy.onError.includes("quota_below_reserve")) {
        const observations = loadQuotaSnapshot({ projectRoot: context.projectRoot });
        const preflight = preflightQuotaFallbackWalk({
          policy: loadedFallback.policy,
          chain: loadedFallback.chain,
          startIndex: fallbackIndex,
          observations,
        });
        if (preflight.switches.length > 0) {
          fallbackIndex = preflight.index;
          resolvedRoute = candidateToRoute(loadedFallback.chain[fallbackIndex]!, loadedFallback.roleId);
        }
      }
    }
  }
  let activeMode: { majorMode: string; domains: string[]; allowedSkills: string[] } | undefined;
  if (existsSync(join(context.projectRoot, ".kxmd", "modes.yaml"))) {
    const majorMode = seat.purpose === "planner"
      ? "planner"
      : seat.purpose === "reviewer-arch" || seat.purpose === "reviewer-cli"
        ? "auditor"
        : "coder";
    const modesConfig = loadModesConfig(context.projectRoot);
    const resolvedMode = resolveActiveMode(modesConfig, majorMode, []);
    const modeIntersection = intersectModeWithRole(resolvedMode, {
      repoRoot: context.projectRoot,
    });
    activeMode = {
      majorMode,
      domains: resolvedMode.enabledDomains,
      allowedSkills: modeIntersection.loadedSkills.map((skill) => skill.id),
    };
  }
  const dispatchContext = assembleDispatchContext(input.dispatchSources, {
    projectId: run.projectId,
    runId: run.runId,
    stepId: input.stepId,
    agentId,
    task: [input.step.instructions, promptText]
      .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
      .join("\n\n"),
    ...(activeMode ? { activeMode } : {}),
  });
  const assignmentId = newKxmdAssignmentId();
  const attemptId = newKxmdAttemptId();
  const minted = mintCapabilitySecret();
  const controller = new AbortController();
  const now = new Date().toISOString();
  let sequence = context.eventStore.nextSequence(run.runId);
  let mono = kxmdMonotonicNs();
  const events: KxmdRunEvent[] = [];
  const push = (eventType: string, payload: Record<string, unknown>): void => {
    events.push({
      ...kxmdEventBase(context, run, now, mono),
      eventId: newKxmdEventId(),
      eventType,
      sequence: sequence++,
      payload,
    });
    mono = kxmdIncrementMonotonicNs(mono);
  };
  push("assignment.created", { assignmentId, stepId: input.stepId, stepAttempt: input.stepAttempt, agentId, status: "created" });
  push("assignment.accepted", { assignmentId, status: "accepted" });
  push("attempt.created", { attemptId, assignmentId, status: "created" });
  push("assignment.dispatched", {
    assignmentId,
    capabilityHash: minted.hash,
    status: "dispatched",
    ...(resolvedRoute ? { model: { provider: resolvedRoute.provider, model: resolvedRoute.model } } : {}),
  });
  push("attempt.status_changed", { attemptId, status: "starting" });
  if (input.enterRunning) {
    push("step.status_changed", { stepId: input.stepId, status: "running", previousStatus: "preparing" });
  }
  for (const event of events) context.eventStore.appendEvent(event);
  context.eventStore.insertCapability({
    attemptId,
    runId: run.runId,
    assignmentId,
    stepId: input.stepId,
    stepAttempt: input.stepAttempt,
    producerId: input.producerId ?? "driver-simulated",
    capabilityHash: minted.hash,
    state: "issued",
  });
  const next = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, run.runId, next, events[events.length - 1]!.sequence);
  const rawContextPacket = buildFormalContextPacket({
    project: run.projectId,
    targetRole: agentId,
    task: {
      taskId: run.runId,
      stepId: input.stepId,
      stepAttempt: input.stepAttempt,
      objective: promptText,
      allowedOutcomes: [...input.step.outcomes],
      permissionCeiling: toolDispatch.permission,
    },
    acceptanceCriteria: input.step.requiredEvidence.map((ev) => ({
      id: ev.key,
      description: `Provide ${ev.kind} evidence for ${ev.key}`,
      verificationKind: "witness",
      required: true,
    })),
    plan: {
      planHash: input.plan.planHash?.stageId ?? "default",
      activeStepIndex: input.step.index,
      totalSteps: input.plan.order.length,
      settledDecisions: [],
    },
    ...(dispatchContext.items.length > 0 ? { arbitratedItems: dispatchContext.items } : {}),
    ...(dispatchContext.unresolvedGaps.length > 0 ? { unresolvedGaps: dispatchContext.unresolvedGaps } : {}),
  });
  const { packet: contextPacket } = pruneContextPacket(rawContextPacket);
  const generatedPrompt = formatContextPacketForPrompt(contextPacket);

  const member: PreparedDispatch = {
    run,
    plan: input.plan,
    step: input.step,
    stepId: input.stepId,
    stepAttempt: input.stepAttempt,
    assignmentId,
    attemptId,
    agentId,
    capabilityHash: minted.hash,
    producerId: input.producerId ?? "driver-simulated",
    request: {
      runId: run.runId,
      stepId: input.stepId,
      stepAttempt: input.stepAttempt,
      assignmentId,
      attemptId,
      agentId,
      instanceNo: born + 1,
      scopeEpoch: 1,
      capability: minted.secret,
      allowedOutcomes: input.step.outcomes,
      signal: controller.signal,
      prompt: input.step.instructions ? `${input.step.instructions}\n\n${generatedPrompt}` : generatedPrompt,
      permission: toolDispatch.permission,
      outputStyle,
      ...(seat.purpose ? { rolePurpose: seat.purpose } : {}),
      ...((input.step.kind === "agent" || input.step.kind === "moa") && input.step.timeoutMs !== undefined
        ? { timeoutMs: input.step.timeoutMs }
        : {}),
      contextPacket,
      ...(resolvedRoute?.effort !== undefined ? { thinking: resolvedRoute.effort } : {}),
      ...(resolvedRoute ? { harness: resolvedRoute.harness, provider: resolvedRoute.provider, model: resolvedRoute.model } : {}),
    },
    controller,
    state: next,
  };
  if (input.dispatchSources.present && context.logger) {
    // Ids and counts only: never the task, the request, or any summary.
    try {
      context.logger({
        event: "dispatch_context_assembled",
        runId: run.runId,
        stepId: input.stepId,
        stepAttempt: input.stepAttempt,
        agentId,
        role: dispatchContext.role,
        deliveredIds: dispatchContext.deliveredIds,
        renderDeferred: dispatchContext.renderDeferred,
        provenanceSummary: dispatchContext.audit?.provenanceSummary ?? {},
        estimatedTokens: dispatchContext.audit?.estimatedTokens ?? 0,
        budgetTokens: dispatchContext.audit?.budgetTokens ?? null,
        skippedUnboundScopes: input.dispatchSources.skippedUnboundScopes,
        unresolvedGaps: dispatchContext.unresolvedGaps,
      });
    } catch {
      // Logging is best effort and never fails a birth.
    }
  }
  if (loadedFallback && fallbackIndex >= 0) {
    rememberAttemptFallback(attemptId, loadedFallback, fallbackIndex, member.request.prompt ?? "");
  }
  kxmdPanelDispatchSeams.afterBirth?.(member);
  return member;
}

function appendExecuting(context: KxmdRuntimeContext, dispatch: PreparedDispatch): void {
  const run = requireRun(context, dispatch.run.runId);
  const now = new Date().toISOString();
  let sequence = context.eventStore.nextSequence(dispatch.run.runId);
  let mono = kxmdMonotonicNs();
  const events: KxmdRunEvent[] = [
    {
      ...kxmdEventBase(context, run, now, mono),
      eventId: newKxmdEventId(),
      eventType: "assignment.executing",
      sequence: sequence++,
      payload: { assignmentId: dispatch.assignmentId, status: "executing" },
    },
    {
      ...kxmdEventBase(context, run, now, kxmdIncrementMonotonicNs(mono)),
      eventId: newKxmdEventId(),
      eventType: "attempt.status_changed",
      sequence: sequence++,
      payload: { attemptId: dispatch.attemptId, status: "executing" },
    },
  ];
  for (const event of events) context.eventStore.appendEvent(event);
  const next = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, run.runId, next, events[events.length - 1]!.sequence);
}

type MemberWork =
  | { attemptId: string; invoked: true; produced: { result?: KxmdProducerResult; error: boolean; errorCode?: string } }
  | { attemptId: string; invoked: false; skipped: true }
  | { attemptId: string; invoked: false; appendFailed: true; error: unknown };

function singletonPanel(step: KxmdCompiledStep): boolean {
  return step.assignments.maximum === 1 && step.assignments.target === 1;
}

function unreconciledHandoff(state: KxmdRunState, stepId: string, attemptId?: string): KxmdRunDriveResult {
  return {
    state,
    handoff: {
      reason: "attempt_unreconciled",
      stepId,
      ...(attemptId !== undefined ? { attemptId } : {}),
      detail: "issued attempt is not held by this process",
    },
  };
}

function capabilityHashBound(stored: string, minted: string): boolean {
  const left = Buffer.from(stored);
  const right = Buffer.from(minted);
  return left.length === right.length && timingSafeEqual(left, right);
}

function capabilityMatchesDispatch(
  capability: KxmdAttemptCapabilityRow | undefined,
  member: PreparedDispatch,
  allowedStates: ReadonlyArray<KxmdAttemptCapabilityRow["state"]>,
  expectedProducerId?: string,
): boolean {
  return Boolean(
    capability
    && capabilityHashBound(capability.capabilityHash, member.capabilityHash)
    && capability.runId === member.run.runId
    && capability.stepId === member.stepId
    && capability.stepAttempt === member.stepAttempt
    && capability.assignmentId === member.assignmentId
    && capability.attemptId === member.attemptId
    && capability.producerId === (expectedProducerId ?? member.producerId ?? "driver-simulated")
    && allowedStates.includes(capability.state),
  );
}

async function drivePanel(
  context: KxmdRuntimeContext,
  panel: PreparedPanel,
  producer: KxmdProducer,
): Promise<KxmdRunDriveResult> {
  const runId = panel.run.runId;
  const owned = new Map<string, PreparedDispatch>();
  const pending = new Map<string, Promise<MemberWork>>();
  let stopBirths = false;
  let settlementFailed = false;

  const budgetClears = new Map<string, () => void>();
  const register = (member: PreparedDispatch): void => {
    registerKxmdAttemptController(context.eventStore.path, runId, { attemptId: member.attemptId, controller: member.controller });
    budgetClears.set(member.attemptId, armRunDurationBudgetTimer(context, runId));
    owned.set(member.attemptId, member);
  };

  const abortOwned = (): void => {
    for (const member of owned.values()) member.controller.abort();
  };

  const launch = (member: PreparedDispatch): void => {
    register(member);
    const work = (async (): Promise<MemberWork> => {
      try {
        kxmdPanelDispatchSeams.beforeAppendExecuting?.(member);
        const started = context.eventStore.transaction(() => {
          if (kxmdPanelDispatchSeams.failAppendExecuting?.(member)) {
            throw runtimeError("run_events_illegal", runId, "appendExecuting failed");
          }
          const run = requireRun(context, runId);
          const state = foldStoredKxmdRun(context, run);
          const capability = context.eventStore.capabilityByAttempt(member.attemptId);
          const located = kxmdFoldPanelAttempt(state.currentStep, member.attemptId);
          if (
            state.cancelRequested
            || state.status === "cancelling"
            || !capabilityMatchesDispatch(capability, member, ["issued"], producer.id)
            || !located
            || located.assignmentId !== member.assignmentId
            || located.attempt.status !== "starting"
          ) {
            return false;
          }
          appendExecuting(context, member);
          return true;
        });
        if (!started) return { attemptId: member.attemptId, invoked: false, skipped: true };
        const executingBound = (): boolean => {
          const run = requireRun(context, runId);
          const state = foldStoredKxmdRun(context, run);
          const capability = context.eventStore.capabilityByAttempt(member.attemptId);
          const located = kxmdFoldPanelAttempt(state.currentStep, member.attemptId);
          if (
            state.cancelRequested
            || state.status === "cancelling"
            || !capabilityMatchesDispatch(capability, member, ["issued"], producer.id)
            || !located
            || located.assignmentId !== member.assignmentId
            || located.attempt.status !== "executing"
          ) {
            return false;
          }
          return true;
        };
        if (!executingBound()) return { attemptId: member.attemptId, invoked: false, skipped: true };
        kxmdPanelDispatchSeams.beforeInvoke?.(member);
        if (!executingBound()) return { attemptId: member.attemptId, invoked: false, skipped: true };
        const live = member.producerId !== "driver-simulated";
        const writes = Object.values(member.step.repositories).some((access) => access === "write");
        const before = live ? captureWorktreeWitness(context.projectRoot) : undefined;
        const produced = await produceWithRouteFallback(context, member, producer);
        if (live && produced.result && before) {
          const after = captureWorktreeWitness(context.projectRoot);
          return {
            attemptId: member.attemptId,
            invoked: true,
            produced: { ...produced, result: applyAuthoringWitness(produced.result, { writes, before, after }) },
          };
        }
        return { attemptId: member.attemptId, invoked: true, produced };
      } catch (error) {
        member.controller.abort();
        return { attemptId: member.attemptId, invoked: false, appendFailed: true, error };
      }
    })();
    pending.set(member.attemptId, work);
  };

  let routeHandoff: KxmdRunHandoff | undefined;
  const tryBirth = (): PreparedDispatch | undefined => {
    if (stopBirths || routeHandoff) return undefined;
    return context.eventStore.transaction(() => {
      const run = requireRun(context, runId);
      const state = foldStoredKxmdRun(context, run);
      if (!birthAllowed(state, panel.step)) return undefined;
      const born = birthMember(context, {
        run,
        plan: panel.plan,
        step: panel.step,
        stepId: panel.stepId,
        stepAttempt: panel.stepAttempt,
        producerId: producer.id,
        dispatchSources: panel.dispatchSources,
      });
      if ("handoff" in born) {
        routeHandoff = born.handoff;
        return undefined;
      }
      return born;
    });
  };

  const settleInvoked = (member: PreparedDispatch, produced: { result?: KxmdProducerResult; error: boolean; errorCode?: string }): boolean => {
    if (produced.result?.effectUncertain) {
      settlementFailed = true;
      stopBirths = true;
      return false;
    }
    try {
      context.eventStore.transaction(() => {
        if (kxmdPanelDispatchSeams.failSettleMember?.(member)) {
          throw runtimeError("run_events_illegal", runId, "member settlement write failed");
        }
        settleMember(context, member, produced.result, produced.error, produced.errorCode);
      });
      return true;
    } catch (err) {
      if (err instanceof Error && /costBasis/.test(err.message)) {
        throw err;
      }
      settlementFailed = true;
      stopBirths = true;
      return false;
    }
  };

  const drainPendingInvoked = async (): Promise<void> => {
    const rest = await Promise.allSettled([...pending.values()]);
    pending.clear();
    for (const result of rest) {
      if (result.status !== "fulfilled") continue;
      const item = result.value;
      const sibling = owned.get(item.attemptId);
      if (sibling && item.invoked) {
        settleInvoked(sibling, item.produced);
      }
    }
  };

  try {
    launch(panel.first);
    while (true) {
      while (!stopBirths && !settlementFailed) {
        try {
          const next = tryBirth();
          if (routeHandoff) {
            stopBirths = true;
            break;
          }
          if (!next) break;
          launch(next);
        } catch {
          stopBirths = true;
          abortOwned();
          await drainPendingInvoked();
          const state = foldStoredKxmdRun(context, requireRun(context, runId));
          return unreconciledHandoff(state, panel.stepId);
        }
      }
      if (routeHandoff) {
        const handoff = routeHandoff;
        abortOwned();
        await drainPendingInvoked();
        const state = foldStoredKxmdRun(context, requireRun(context, runId));
        return { state, handoff };
      }
      if (pending.size === 0) break;
      const finished = await Promise.race(pending.values());
      pending.delete(finished.attemptId);
      const member = owned.get(finished.attemptId);
      if (!member) continue;
      if ("appendFailed" in finished && finished.appendFailed) {
        stopBirths = true;
        abortOwned();
        const rest = await Promise.all([...pending.values()]);
        pending.clear();
        if (singletonPanel(panel.step)) {
          context.eventStore.transaction(() => hardStopUnrecorded(context, member, "executing_unrecorded"));
          throw finished.error;
        }
        for (const item of rest) {
          const sibling = owned.get(item.attemptId);
          if (sibling && item.invoked) {
            settleInvoked(sibling, item.produced);
          }
        }
        const state = foldStoredKxmdRun(context, requireRun(context, runId));
        return unreconciledHandoff(state, panel.stepId, member.attemptId);
      }
      if (!finished.invoked) {
        stopBirths = true;
        continue;
      }
      if (!settleInvoked(member, finished.produced)) {
        abortOwned();
        const rest = await Promise.all([...pending.values()]);
        pending.clear();
        for (const item of rest) {
          const sibling = owned.get(item.attemptId);
          if (sibling && item.invoked) {
            settleInvoked(sibling, item.produced);
          }
        }
        const state = foldStoredKxmdRun(context, requireRun(context, runId));
        return unreconciledHandoff(state, panel.stepId, member.attemptId);
      }
    }

    const folded = foldStoredKxmdRun(context, requireRun(context, runId));
    const leftover = unreconciledPanelAttemptId(folded);
    if (leftover || settlementFailed) {
      return unreconciledHandoff(folded, panel.stepId, leftover);
    }
    const born = folded.currentStep?.panel.order.length ?? 0;
    const allTerminal = Boolean(
      folded.currentStep
      && born > 0
      && folded.currentStep.panel.order.every((assignmentId) => folded.currentStep?.panel.assignments[assignmentId]?.status === "terminal")
      && kxmdFoldPanelAttemptIds(folded.currentStep).every((attemptId) => kxmdFoldPanelAttempt(folded.currentStep, attemptId)?.attempt.status === "terminal"),
    );
    if (!allTerminal) {
      return unreconciledHandoff(folded, panel.stepId, leftover);
    }
    if (born < panel.target && folded.status !== "cancelling" && !folded.cancelRequested) {
      return unreconciledHandoff(folded, panel.stepId);
    }
    try {
      return context.eventStore.transaction(() => joinPanel(context, panel));
    } catch {
      const state = foldStoredKxmdRun(context, requireRun(context, runId));
      return unreconciledHandoff(state, panel.stepId);
    }
  } catch (error) {
    abortOwned();
    await drainPendingInvoked();
    throw error;
  } finally {
    for (const attemptId of owned.keys()) {
      budgetClears.get(attemptId)?.();
      unregisterKxmdAttemptController(context.eventStore.path, runId, attemptId);
    }
  }
}

/** Engine-reserved providerMetadata keys. The engine writes them last, so a
 * producer can never spoof the ask identity of the attempt it reports on. */
const ENGINE_ROUTING_METADATA_KEYS: ReadonlySet<string> = new Set(["workflowId", "askSha256", "objectiveSha256", "stepWrites"]);
const MAX_PRODUCER_ROUTING_METADATA_FIELDS = MAX_PROVIDER_METADATA_FIELDS - ENGINE_ROUTING_METADATA_KEYS.size;

function engineRoutingMetadata(
  dispatch: PreparedDispatch,
  producer?: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  const metadata: Record<string, string | number | boolean> = {};
  // A null producer map reads as absent, as the routing parser always treated it.
  if (producer !== undefined && producer !== null) {
    if (typeof producer !== "object" || Array.isArray(producer)) {
      throw new Error("routing providerMetadata must be an object");
    }
    let kept = 0;
    for (const [key, value] of Object.entries(producer)) {
      if (kept >= MAX_PRODUCER_ROUTING_METADATA_FIELDS) break;
      if (ENGINE_ROUTING_METADATA_KEYS.has(key)) continue;
      metadata[key] = value;
      kept += 1;
    }
  }
  metadata.workflowId = dispatch.plan.workflowId;
  metadata.askSha256 = kxmdStepAskSha256(dispatch.plan, dispatch.stepId, dispatch.agentId);
  // Already `sha256:<hex>` from acceptance; the prompt text is never read here.
  metadata.objectiveSha256 = dispatch.run.promptSha256;
  metadata.stepWrites = Object.values(dispatch.step.repositories).some((access) => access === "write");
  const stickyRouteId = attemptFallback.get(dispatch.attemptId)?.stickyRouteId;
  if (stickyRouteId && Object.keys(metadata).length < MAX_PROVIDER_METADATA_FIELDS) metadata.fallbackRoute = stickyRouteId;
  return metadata;
}

function producerRoutingRecord(
  context: KxmdRuntimeContext,
  dispatch: PreparedDispatch,
  result: KxmdProducerResult,
  now: string,
  finalOutcome?: "blocked" | "failed",
): RoutingRecordV2 {
  const run = requireRun(context, dispatch.run.runId);
  if (result.costBasis === undefined || result.costBasis === null) {
    throw runtimeError("settle_missing_cost_basis", run.runId, `attempt settlement rejected: missing required costBasis for attempt ${dispatch.attemptId}`);
  }
  if (result.costBasis !== "metered" && result.costBasis !== "unmetered" && result.costBasis !== "unknown") {
    throw runtimeError("settle_invalid_cost_basis", run.runId, `attempt settlement rejected: invalid costBasis ${String(result.costBasis)}`);
  }
  if (result.costBasis === "metered" && (typeof result.costUsd !== "number" || !Number.isFinite(result.costUsd) || result.costUsd < 0)) {
    throw runtimeError("settle_invalid_cost", run.runId, "attempt settlement rejected: metered costBasis requires non-negative finite costUsd");
  }
  const envelope = loadKxmdRunPlanEnvelope(context.eventStore, run);
  const rawHash = result.behavioralSha256 ?? behavioralConfigHash({
    requestedModel: result.requestedModel ?? "simulated",
    effectiveModel: result.effectiveModel ?? result.requestedModel ?? "simulated",
    agentRole: dispatch.step.kind === "agent" || dispatch.step.kind === "moa" ? dispatch.step.agent : undefined,
    toolPolicyVersion: envelope.revisions.toolPolicy,
  });
  const record: Record<string, unknown> = {
    schema: ROUTING_RECORD_V2_SCHEMA, recordedAt: now,
    project: run.projectId, runId: run.runId, stepId: dispatch.stepId,
    assignmentId: dispatch.assignmentId, attemptId: dispatch.attemptId,
    harness: result.harness ?? (dispatch.producerId === "oneshot" ? "opencode" : dispatch.producerId === "pi" ? "pi" : "driver-simulated"),
    provider: result.provider ?? "simulated", requestedModel: result.requestedModel ?? "simulated",
    effectiveModel: result.effectiveModel ?? result.requestedModel ?? "simulated",
    behavioralSha256: rawHash.startsWith("sha256:") ? rawHash : `sha256:${rawHash}`,
    latencyMs: typeof result.latencyMs === "number" ? result.latencyMs : 0,
    costBasis: result.costBasis, costUsd: result.costUsd ?? null,
    retries: Math.max(0, dispatch.stepAttempt - 1),
    thinking: result.thinking ?? dispatch.request.thinking,
    outputStyle: dispatch.request.outputStyle === "default" ? "default" : "terse",
  };
  for (const field of ["contextTokens", "tokensIn", "tokensOut", "cacheReadTokens", "cacheWriteTokens", "priceRef"] as const) {
    if (result[field] !== undefined) record[field] = result[field];
  }
  record.agentRole = result.agentRole ?? dispatch.agentId;
  record.providerMetadata = engineRoutingMetadata(dispatch, result.providerMetadata);
  if (finalOutcome !== undefined) record.finalOutcome = finalOutcome;
  stampTransitionLink(context, dispatch, record);
  return parseRoutingRecordV2(record);
}

/** Copy the edge that entered this step onto the routing record. Telemetry only. */
function stampTransitionLink(
  context: KxmdRuntimeContext,
  dispatch: PreparedDispatch,
  record: Record<string, unknown>,
): void {
  let after = 0;
  let link: { transitionFrom: string; transitionOutcome: string } | undefined;
  for (;;) {
    const batch = context.eventStore.events(dispatch.run.runId, after, 1000);
    if (batch.length === 0) break;
    const matched = transitionLinkFromPayloads(batch, dispatch.stepId);
    if (matched) link = matched;
    after = batch[batch.length - 1]!.sequence;
    if (batch.length < 1000) break;
  }
  if (!link) return;
  record.transitionFrom = link.transitionFrom;
  record.transitionOutcome = link.transitionOutcome;
}

function settleMember(
  context: KxmdRuntimeContext,
  dispatch: PreparedDispatch,
  result: KxmdProducerResult | undefined,
  produceError: boolean,
  produceErrorCode?: string,
): void {
  const run = requireRun(context, dispatch.run.runId);
  const state = foldStoredKxmdRun(context, run);
  const capability = context.eventStore.capabilityByAttempt(dispatch.attemptId);
  const located = kxmdFoldPanelAttempt(state.currentStep, dispatch.attemptId);
  if (
    !located
    || located.assignmentId !== dispatch.assignmentId
    || located.attempt.status !== "executing"
    || !capability
    || !capabilityMatchesDispatch(capability, dispatch, ["issued", "revoked"])
  ) {
    throw runtimeError("run_events_illegal", run.runId, "settle attempted for a non-current capability");
  }
  const cancelling = state.status === "cancelling" || capability.state === "revoked";
  const now = new Date().toISOString();
  let sequence = context.eventStore.nextSequence(run.runId);
  let mono = kxmdMonotonicNs();
  const events: KxmdRunEvent[] = [];
  const push = (eventType: string, payload: Record<string, unknown>): void => {
    events.push({
      ...kxmdEventBase(context, run, now, mono),
      eventId: newKxmdEventId(),
      eventType,
      sequence: sequence++,
      payload,
    });
    mono = kxmdIncrementMonotonicNs(mono);
  };
  push("attempt.status_changed", { attemptId: dispatch.attemptId, status: "settling" });
  if (cancelling) {
    push("routing.attempt.recorded", { routing: producerRoutingRecord(context, dispatch,
      result ?? { outcome: "cancelled", costBasis: "unknown", costUsd: null }, now) });
    push("assignment.result_recorded", { assignmentId: dispatch.assignmentId, resultClass: "cancelled", status: "result_recorded" });
    push("attempt.status_changed", { attemptId: dispatch.attemptId, status: "terminal" });
    push("assignment.terminal", { assignmentId: dispatch.assignmentId, outcome: "cancelled", status: "terminal" });
  } else if (produceError) {
    const envelope = loadKxmdRunPlanEnvelope(context.eventStore, run);
    const rawHash = result?.behavioralSha256 ?? behavioralConfigHash({
      requestedModel: result?.requestedModel ?? "simulated",
      effectiveModel: result?.effectiveModel ?? result?.requestedModel ?? "simulated",
      agentRole: dispatch.step.kind === "agent" || dispatch.step.kind === "moa" ? dispatch.step.agent : undefined,
      toolPolicyVersion: envelope.revisions.toolPolicy,
    });
    const behavioralSha256 = rawHash.startsWith("sha256:") ? rawHash : `sha256:${rawHash}`;

    const routingRecord: RoutingRecordV2 = {
      schema: ROUTING_RECORD_V2_SCHEMA,
      recordedAt: now,
      project: run.projectId,
      runId: run.runId,
      stepId: dispatch.stepId,
      assignmentId: dispatch.assignmentId,
      attemptId: dispatch.attemptId,
      // Label the producer that actually ran: the old fallback printed "driver-simulated"
      // for every producer that was not literally "pi", so a live oneshot drive that
      // failed authentication read in the log as a simulation.
      harness: result?.harness ?? dispatch.producerId,
      provider: result?.provider ?? "simulated",
      requestedModel: result?.requestedModel ?? "simulated",
      effectiveModel: result?.effectiveModel ?? result?.requestedModel ?? "simulated",
      behavioralSha256,
      latencyMs: typeof result?.latencyMs === "number" ? result.latencyMs : 0,
      costBasis: "unknown",
      costUsd: null,
      retries: Math.max(0, dispatch.stepAttempt - 1),
      agentRole: dispatch.agentId,
      outputStyle: dispatch.request.outputStyle === "default" ? "default" : "terse",
      finalOutcome: "failed",
      providerMetadata: engineRoutingMetadata(dispatch),
    };
    stampTransitionLink(context, dispatch, routingRecord as unknown as Record<string, unknown>);
    push("routing.attempt.recorded", { routing: parseRoutingRecordV2(routingRecord) });

    push("assignment.result_recorded", {
      assignmentId: dispatch.assignmentId,
      resultClass: "producer_rejected",
      status: "result_recorded",
      ...(produceErrorCode !== undefined ? { producerError: produceErrorCode } : {}),
    });
    push("attempt.status_changed", { attemptId: dispatch.attemptId, status: "terminal" });
    push("assignment.terminal", { assignmentId: dispatch.assignmentId, outcome: "failed", status: "terminal" });
  } else {
    if (!result) {
      throw runtimeError("settle_missing_cost_basis", run.runId, `attempt settlement rejected: missing required costBasis for attempt ${dispatch.attemptId}`);
    }
    const outcome = typeof result.outcome === "string" ? result.outcome : undefined;
    const known = outcome !== undefined && dispatch.step.outcomes.includes(outcome);
    push("routing.attempt.recorded", {
      routing: producerRoutingRecord(
        context,
        dispatch,
        result,
        now,
        known ? kxmdAttemptFinalOutcome(dispatch.step, { resultClass: "outcome", outcome }) : "failed",
      ),
    });

    if (!known) {
      push("assignment.result_recorded", {
        assignmentId: dispatch.assignmentId,
        resultClass: "outcome_unknown",
        status: "result_recorded",
      });
      push("attempt.status_changed", { attemptId: dispatch.attemptId, status: "terminal" });
      push("assignment.terminal", { assignmentId: dispatch.assignmentId, outcome: "failed", status: "terminal" });
    } else {
      push("assignment.result_recorded", {
        assignmentId: dispatch.assignmentId,
        outcome,
        resultClass: "outcome",
        status: "result_recorded",
      });
      push("attempt.status_changed", { attemptId: dispatch.attemptId, status: "terminal" });
      push("assignment.terminal", { assignmentId: dispatch.assignmentId, outcome, status: "terminal" });
    }
  }
  context.eventStore.settleCapability(dispatch.attemptId, "settled");
  attemptFallback.delete(dispatch.attemptId);
  for (const event of events) context.eventStore.appendEvent(event);
  const next = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, run.runId, next, events[events.length - 1]!.sequence);
}

function joinPanel(context: KxmdRuntimeContext, panel: PreparedPanel): KxmdRunDriveResult {
  const run = requireRun(context, panel.run.runId);
  const state = foldStoredKxmdRun(context, run);
  const current = state.currentStep;
  if (!current || current.stepId !== panel.stepId) {
    throw runtimeError("run_events_illegal", run.runId, "join attempted without the prepared step");
  }
  const joined = kxmdJoinAll(panel.step, current.panel);
  const now = new Date().toISOString();
  let sequence = context.eventStore.nextSequence(run.runId);
  let mono = kxmdMonotonicNs();
  const events: KxmdRunEvent[] = [];
  const push = (eventType: string, payload: Record<string, unknown>): void => {
    events.push({
      ...kxmdEventBase(context, run, now, mono),
      eventId: newKxmdEventId(),
      eventType,
      sequence: sequence++,
      payload,
    });
    mono = kxmdIncrementMonotonicNs(mono);
  };

  const failRun = (reason: string): KxmdRunDriveResult => {
    push("step.status_changed", { stepId: panel.stepId, status: "failed", previousStatus: "running" });
    push("run.status_changed", { status: "failed", reason, stepId: panel.stepId });
    for (const event of events) context.eventStore.appendEvent(event);
    const next = foldStoredKxmdRun(context, run);
    persistKxmdRunState(context, run.runId, next, events[events.length - 1]!.sequence);
    context.eventStore.updateRunStatus(run.runId, "failed", now);
    return { state: next };
  };

  const cancelRun = (): KxmdRunDriveResult => {
    push("step.status_changed", { stepId: panel.stepId, status: "cancelled", previousStatus: "running" });
    push("run.status_changed", { status: "cancelled", reason: cancelReasonFromLog(context, run.runId) });
    for (const event of events) context.eventStore.appendEvent(event);
    const next = foldStoredKxmdRun(context, run);
    persistKxmdRunState(context, run.runId, next, events[events.length - 1]!.sequence);
    context.eventStore.updateRunStatus(run.runId, "cancelled", now);
    return { state: next };
  };

  const members: Array<{ resultClass: string | undefined; outcome: string | undefined }> = [];
  for (const assignmentId of current.panel.order) {
    const assignment = current.panel.assignments[assignmentId];
    const attemptId = assignment?.currentAttemptId;
    const attempt = attemptId ? assignment?.attempts[attemptId] : undefined;
    members.push({ resultClass: attempt?.resultClass, outcome: attempt?.outcome });
  }
  const rejected = members.some((member) => member.resultClass === "outcome_unknown" || member.resultClass === "producer_rejected");
  const declared = members.filter((member) => member.resultClass === "outcome");
  const declaredConflict = declared.length > 0 && declared.some((member) => member.outcome !== declared[0]?.outcome);

  if (state.cancelRequested || state.status === "cancelling") {
    if (rejected || declaredConflict) return failRun(rejected ? "outcome_unknown" : "join_conflict");
    return cancelRun();
  }
  if (joined.tag === "rejected") return failRun("outcome_unknown");
  if (joined.tag === "conflict") return failRun("join_conflict");
  if (joined.tag === "cancelled") {
    throw runtimeError("run_events_illegal", run.runId, "cancelled join requires cancellation authority");
  }
  if (joined.tag !== "outcome") {
    throw runtimeError("run_events_illegal", run.runId, "join attempted before the panel is joinable");
  }

  const outcome = joined.outcome;
  const selected = panel.step.transitions[outcome];
  if (!selected) return failRun("outcome_unknown");
  push("step.outcome_recorded", { stepId: panel.stepId, stepAttempt: panel.stepAttempt, outcome });
  const stepStatus = outcome === "passed" ? "passed" : outcome === "cancelled" ? "cancelled" : "failed";
  push("step.status_changed", { stepId: panel.stepId, status: stepStatus, previousStatus: "running" });
  const budget = transitionBudgetFailure(panel.plan, state, panel.stepId, outcome);
  if (budget) {
    push("run.status_changed", { status: "failed", reason: budget, stepId: panel.stepId, outcome });
    for (const event of events) context.eventStore.appendEvent(event);
    const next = foldStoredKxmdRun(context, run);
    persistKxmdRunState(context, run.runId, next, events[events.length - 1]!.sequence);
    context.eventStore.updateRunStatus(run.runId, "failed", now);
    return { state: next };
  }
  if (selected.to === "step") {
    push("step.transitioned", { fromStepId: panel.stepId, toStepId: selected.target, outcome });
  } else {
    push("step.transitioned", { fromStepId: panel.stepId, status: selected.terminalStatus, outcome });
    push("run.status_changed", { status: selected.terminalStatus });
  }
  for (const event of events) context.eventStore.appendEvent(event);
  const next = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, run.runId, next, events[events.length - 1]!.sequence);
  context.eventStore.updateRunStatus(run.runId, next.status as KxmdRunStatus, now);
  return { state: next };
}

function failBudget(
  context: KxmdRuntimeContext,
  run: KxmdRunRecord,
  plan: KxmdCompiledPlan,
  state: KxmdRunState,
  reason: string,
  stepId: string,
): { state: KxmdRunState } {
  const now = new Date().toISOString();
  const sequence = context.eventStore.nextSequence(run.runId);
  const event: KxmdRunEvent = {
    ...kxmdEventBase(context, run, now, kxmdMonotonicNs()),
    eventId: newKxmdEventId(),
    eventType: "run.status_changed",
    sequence,
    payload: { status: "failed", reason, stepId },
  };
  context.eventStore.appendEvent(event);
  const next = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, run.runId, next, sequence);
  context.eventStore.updateRunStatus(run.runId, "failed", now);
  void state;
  return { state: next };
}

function hardStopUnrecorded(context: KxmdRuntimeContext, dispatch: PreparedDispatch, reason: string): void {
  const run = requireRun(context, dispatch.run.runId);
  const now = new Date().toISOString();
  const sequence = context.eventStore.nextSequence(run.runId);
  const event: KxmdRunEvent = {
    ...kxmdEventBase(context, run, now, kxmdMonotonicNs()),
    eventId: newKxmdEventId(),
    eventType: "run.status_changed",
    sequence,
    payload: { status: "failed", reason, stepId: dispatch.stepId },
  };
  context.eventStore.appendEvent(event);
  context.eventStore.settleCapability(dispatch.attemptId, "revoked");
  const next = foldStoredKxmdRun(context, run);
  persistKxmdRunState(context, run.runId, next, sequence);
  context.eventStore.updateRunStatus(run.runId, "failed", now);
}

export function kxmdTransitionBudgetFailure(plan: KxmdCompiledPlan, state: KxmdRunState, fromStepId: string, outcome: string): string | undefined {
  return transitionBudgetFailure(plan, state, fromStepId, outcome);
}

function transitionBudgetFailure(plan: KxmdCompiledPlan, state: KxmdRunState, fromStepId: string, outcome: string): string | undefined {
  const selected = plan.steps[fromStepId]?.transitions[outcome];
  if (!selected) return "outcome_unknown";
  const edgeKey = `${fromStepId}:${outcome}`;
  const edgeUsed = (state.edgeTransitions[edgeKey] ?? 0) + 1;
  if (selected.maxTransitions !== undefined && edgeUsed > selected.maxTransitions) return "budget_edge";
  if (state.transitionsUsed + 1 > plan.transitionBudget) return "budget_transitions";
  if (selected.to === "step") {
    const target = plan.steps[selected.target];
    const used = state.stepAttempts[selected.target] ?? 0;
    if (target && used >= target.maxAttempts) return "budget_step_attempts";
  }
  return undefined;
}

const MAX_TIMER_DELAY_MS = 2_147_483_647;

function elapsedMsBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.max(0, Math.trunc(to - from));
}

function declaredRunDurationBudget(context: KxmdRuntimeContext, runId: string): KxmdRunDurationBudget | undefined {
  const run = context.eventStore.run(runId);
  if (!run) return undefined;
  try {
    const envelope = loadKxmdRunPlanEnvelope(context.eventStore, run);
    return effectiveRunDurationBudget(envelope.plan.limits, envelope.projectLimits);
  } catch {
    return undefined;
  }
}

/**
 * "Now" for run-duration budget accounting.
 *
 * Budgets are always measured from the log-derived `runningSince`; this only
 * supplies the other side of that subtraction. An injected `budgetClock` is
 * honoured only under `KXMD_DETERMINISTIC_TEST_CLOCK=1`, so deterministic engine
 * tests can pin a budget boundary while no production path — including the
 * supervisor, which never passes a clock — can postpone a cancellation by
 * feeding the engine a stale time.
 */
function budgetNowIso(context: KxmdRuntimeContext): string {
  if (process.env.KXMD_DETERMINISTIC_TEST_CLOCK === "1" && context.budgetClock) return context.budgetClock();
  return new Date().toISOString();
}

function runDurationOverrunPayload(
  context: KxmdRuntimeContext,
  runId: string,
  nowIso = budgetNowIso(context),
): { budgetMs: number; elapsedMs: number; source: KxmdRunDurationBudget["source"] } | undefined {
  const declared = declaredRunDurationBudget(context, runId);
  if (!declared) return undefined;
  const run = context.eventStore.run(runId);
  if (!run) return undefined;
  const state = foldStoredKxmdRun(context, run);
  if (!state.runningSince) return undefined;
  if (isTerminalRunStatus(state.status) || state.status === "cancelling") return undefined;
  const elapsedMs = elapsedMsBetween(state.runningSince, nowIso);
  if (elapsedMs < declared.budgetMs) return undefined;
  return { budgetMs: declared.budgetMs, elapsedMs, source: declared.source };
}

function cancelRunDurationIfExceeded(context: KxmdRuntimeContext, runId: string): KxmdRunDriveResult | undefined {
  if (isKxmdRuntimeContextClosed(context)) return undefined;
  const payload = runDurationOverrunPayload(context, runId);
  if (!payload) return undefined;
  cancelKxmdRun(context, runId, { reason: "budget_run_duration", budget: payload });
  return { state: foldStoredKxmdRun(context, requireRun(context, runId)) };
}

function driveDeadlineAt(context: KxmdRuntimeContext, runId: string, state: KxmdRunState): string | undefined {
  const declared = declaredRunDurationBudget(context, runId);
  if (!declared || !state.runningSince) return undefined;
  const start = Date.parse(state.runningSince);
  if (!Number.isFinite(start)) return undefined;
  return new Date(start + declared.budgetMs).toISOString();
}

function driveReceiptBudget(
  context: KxmdRuntimeContext,
  runId: string,
  state: KxmdRunState,
  events: readonly KxmdRunEvent[],
  closedAt: string,
): KxmDriveReceiptBudget | null {
  const declared = declaredRunDurationBudget(context, runId);
  if (!declared) return null;
  const elapsedMs = state.runningSince ? elapsedMsBetween(state.runningSince, closedAt) : 0;
  const overrun = events.some((event) => (
    event.eventType === "run.cancel_requested" && event.payload.reason === "budget_run_duration"
  ));
  return {
    budgetMs: declared.budgetMs,
    source: declared.source,
    elapsedMs,
    overrun,
  };
}

function cancelReasonFromLog(context: KxmdRuntimeContext, runId: string): string {
  const events = context.eventStore.events(runId, 0, 1_000_000);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.eventType === "run.cancel_requested" && typeof event.payload.reason === "string") {
      return event.payload.reason;
    }
  }
  return "operator_cancel";
}

function armRunDurationBudgetTimer(context: KxmdRuntimeContext, runId: string): () => void {
  const declared = declaredRunDurationBudget(context, runId);
  if (!declared) return () => undefined;
  const run = context.eventStore.run(runId);
  if (!run) return () => undefined;
  const state = foldStoredKxmdRun(context, run);
  if (!state.runningSince) return () => undefined;
  const startMs = Date.parse(state.runningSince);
  if (!Number.isFinite(startMs)) return () => undefined;
  const deadlineMs = startMs + declared.budgetMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleared = false;
  const fire = (): void => {
    timer = undefined;
    if (cleared || isKxmdRuntimeContextClosed(context)) return;
    const nowIso = budgetNowIso(context);
    const elapsedMs = elapsedMsBetween(state.runningSince!, nowIso);
    if (elapsedMs < declared.budgetMs) {
      arm(declared.budgetMs - elapsedMs);
      return;
    }
    try {
      cancelKxmdRun(context, runId, {
        reason: "budget_run_duration",
        budget: { budgetMs: declared.budgetMs, elapsedMs, source: declared.source },
      });
    } catch {
      // Already cancelling, terminal, or the store closed under us.
    }
  };
  const arm = (remaining: number): void => {
    if (cleared) return;
    const delay = Math.min(Math.max(0, remaining), MAX_TIMER_DELAY_MS);
    timer = setTimeout(fire, delay);
    timer.unref();
  };
  const unhook = registerKxmdRuntimeCloseHook(context, () => {
    cleared = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  });
  arm(deadlineMs - Date.now());
  return () => {
    if (cleared) return;
    cleared = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    unhook();
  };
}

/** Read-only admission guidance for a live run, using the same policies as dispatch. */
export function kxmdLiveRunPrerequisites(
  bundle: KxmdProjectBundle,
  workflowId: string,
  projectRoot: string,
): KxmdRunHandoff[] {
  const workflow = lookupKxmdResource(bundle.workflows.values(), workflowId, "workflow");
  if (!workflow) throw runtimeError("run_workflow_unknown", workflowId, `workflow ${workflowId} does not exist in this project`);
  const plan = compileKxmdWorkflow({ id: workflowId, value: workflow.value, logicalPath: workflow.logicalPath });
  const envelope = { plan, projectLimits: kxmdProjectAdmissionLimits(bundle), gates: pinnedGatesForCompiledPlan(plan, bundle, projectRoot) };
  const prerequisites: KxmdRunHandoff[] = [];
  const limit = unsupportedLimit(envelope);
  if (limit) prerequisites.push(limit);
  const visited = new Set<string>();
  const pending = [plan.entryStepId];
  while (pending.length > 0) {
    const stepId = pending.pop()!;
    if (visited.has(stepId)) continue;
    visited.add(stepId);
    const step = plan.steps[stepId]!;
    for (const transition of Object.values(step.transitions)) {
      if (transition.to === "step") pending.push(transition.target);
    }
    const limitMs = envelope.projectLimits.agentStepTimeoutMs ?? KXMD_DEFAULT_AGENT_STEP_TIMEOUT_MS;
    const unsupported = step.kind === "gate"
      ? unsupportedGateStep(plan, step, envelope, { projectRoot }) ?? starterGatePrerequisite(step, envelope.gates, projectRoot)
      : unsupportedAgentStepTimeout(step, limitMs) ?? unsupportedStep(plan, step, "oneshot");
    if (unsupported) {
      prerequisites.push({ ...unsupported, stepId });
      continue;
    }
    if (step.kind !== "agent" && step.kind !== "moa") continue;
    const agentIds = step.assignments.allowedAgents.length > 0 ? step.assignments.allowedAgents : [step.agent];
    for (const agentId of agentIds) {
      const toolDispatch = resolveToolDispatch(projectRoot, step, agentId);
      if ("error" in toolDispatch) {
        prerequisites.push({ ...toolDispatch.error, stepId });
        continue;
      }
      const route = resolveProducerRoute(projectRoot, step, agentId);
      if ("error" in route) {
        const detail = route.error.detail === "producer_route_unsupported: agent step model is not honored"
          ? `${agentId}: agent step model is not honored; remove model from the step`
          : `${agentId}: ${route.error.detail}; set role in .kxmd/agents/${agentId}.yaml and admit the route model with kxmd routes admit --model <provider/model>`;
        prerequisites.push({ ...route.error, stepId, detail });
        continue;
      }
      const harness = route.harness;
      const permission = toolDispatch.permission;
      if (!BUILTIN_HARNESSES.some((entry) => entry.id === harness && entry.oneShot) || !oneShotPermissionArgs(harness, permission)) {
        prerequisites.push({ reason: "step_unsupported", stepId, field: "harness", detail: `${agentId}: ${harness} has no audited ${permission} one-shot profile; use a supported workflow or execute this work directly in ${harness}, without substituting another harness` });
        continue;
      }
      const writeRefusal = unsupportedLiveWrite(projectRoot, step, route, envelope.projectLimits.maxConcurrentRuns);
      if (writeRefusal) {
        prerequisites.push({ ...writeRefusal, stepId });
        continue;
      }
      const compatible = validateHarnessModelPair(harness, route);
      if (!compatible.valid) {
        prerequisites.push({ reason: "step_unsupported", stepId, field: "model", detail: `${agentId}: ${compatible.message ?? `${harness} cannot run ${route.selector}`}; configure a model supported by ${harness} on the role roster` });
      }
    }
  }
  return prerequisites;
}

function starterGatePrerequisite(step: KxmdCompiledStep & { kind: "gate" }, gates: KxmdPinnedGates, projectRoot: string): Omit<KxmdRunHandoff, "stepId"> | undefined {
  const definition = gates.definitions[step.gate];
  if (!definition || definition.kind !== "command" || definition.argv.length !== 2 || definition.argv[0] !== "npm" || definition.argv[1] !== "test") return undefined;
  let testScript: unknown;
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
    if (manifest && typeof manifest === "object" && "scripts" in manifest) {
      const scripts = manifest.scripts;
      if (scripts && typeof scripts === "object" && "test" in scripts) testScript = scripts.test;
    }
  } catch { /* A missing or unreadable manifest cannot satisfy the starter gate. */ }
  if (typeof testScript !== "string" || testScript.trim().length === 0) {
    return { reason: "gate_unsupported", field: `gates.${step.gate}.argv`, detail: `gate ${step.gate} runs npm test but this repository has no readable package.json with scripts.test; configure .kxmd/gates.yaml gates.${step.gate}.argv for the repository's actual test runner before driving this workflow` };
  }
  return undefined;
}

function unsupportedLimit(envelope: Pick<KxmdRunPlanEnvelope, "plan" | "projectLimits">): KxmdRunHandoff | undefined {
  if (envelope.plan.limits.maxAgentTimeMs !== undefined) {
    return { reason: "limit_unsupported", field: "limits.maxAgentTimeMs", detail: "agent-time budget enforcement is not available in this slice" };
  }
  if (envelope.projectLimits.maxAgentTimeMs !== undefined) {
    return { reason: "limit_unsupported", field: "project.limits.maxAgentTimeMs", detail: "agent-time budget enforcement is not available in this slice" };
  }
  return undefined;
}

function unsupportedStep(
  plan: KxmdCompiledPlan,
  step: KxmdCompiledStep,
  producerId?: "driver-simulated" | "pi" | string,
): Omit<KxmdRunHandoff, "stepId"> | undefined {
  if (step.kind === "gate") throw runtimeError("run_plan_corrupt", plan.workflowId, `unsupportedStep called on gate without envelope; use unsupportedGateStep instead`);
  if (step.kind !== "agent" && step.kind !== "moa" && step.kind !== "approval" && step.kind !== "wait") {
    return { reason: "step_unsupported", field: "kind", detail: `step kind ${step.kind} is not executed in this slice` };
  }
  if (step.assignments.maxAttemptsPerAssignment > 2) {
    return { reason: "step_unsupported", field: "assignments.maxAttemptsPerAssignment", detail: "only up to two physical attempts are supported in this slice" };
  }
  if (step.join.strategy !== "all" && step.join.strategy !== "all-settled") {
    return { reason: "step_unsupported", field: "join.strategy", detail: "only join all or all-settled is supported" };
  }
  if (step.join.strategy === "all" && step.join.minimumPassed !== undefined) {
    return { reason: "step_unsupported", field: "join.minimumPassed", detail: "minimumPassed requires join strategy all-settled" };
  }
  if (step.join.cancelRemaining) {
    return { reason: "step_unsupported", field: "join.cancelRemaining", detail: "cancelRemaining is not executed in this slice" };
  }
  if (step.assignments.distinctBy.some((d) => d !== "provider")) {
    return { reason: "step_unsupported", field: "assignments.distinctBy", detail: "only distinctBy provider is supported in this slice" };
  }
  if (step.assignments.maxWriteRepositories !== undefined && step.assignments.maxWriteRepositories > 1) {
    return { reason: "step_unsupported", field: "assignments.maxWriteRepositories", detail: "at most one write repository is supported in this slice" };
  }
  for (const evidence of step.requiredEvidence) {
    if (!evidence || !["artifact", "assignment-result", "gate", "approval", "receipt"].includes(evidence.kind)) {
      return { reason: "step_unsupported", field: "requiredEvidence", detail: `evidence kind '${evidence?.kind}' is not supported in this slice` };
    }
  }
  if (step.timeoutMs !== undefined && step.timeoutMs <= 0) {
    return { reason: "step_unsupported", field: "timeoutMs", detail: "timeoutMs must be positive" };
  }
  if (step.safeSpeculation) return { reason: "step_unsupported", field: "safeSpeculation", detail: "speculation is not executed in this slice" };
  if (step.tools) return { reason: "step_unsupported", field: "tools", detail: "tools are not executed in this slice" };
  if (step.secrets.length > 0) return { reason: "step_unsupported", field: "secrets", detail: "secrets are not executed in this slice" };
  for (const [repoId, access] of Object.entries(step.repositories)) {
    if (access !== "read" && access !== "write" && access !== "none") {
      return { reason: "step_unsupported", field: "repositories", detail: `invalid repository access '${access}' on ${repoId}` };
    }
  }
  return undefined;
}

/**
 * Live write steps run only on an audited writer profile, and only when the
 * writer roster names that route as admitted with edit.
 *
 * The authoring witness fingerprints the one project checkout around each
 * spawn, so it can only attribute a change to a lone writer. A write step with
 * more than one assignment would run several writers there (and member n runs
 * as allowedAgents[n], which the writer check below never sees), and a
 * project that admits concurrent runs lets another run's writer edit the tree
 * mid-attempt. Both hand off.
 */
function unsupportedLiveWrite(
  projectRoot: string,
  step: KxmdCompiledStep,
  route: ResolvedProducerRoute,
  maxConcurrentRuns: number,
): Omit<KxmdRunHandoff, "stepId"> | undefined {
  if (!Object.values(step.repositories).some((access) => access === "write")) return undefined;
  if (step.assignments.maximum !== 1) {
    return {
      reason: "step_unsupported",
      field: "assignments.maximum",
      detail: "live write steps run a single assignment; the checkout witness cannot attribute edits between writers",
    };
  }
  if (maxConcurrentRuns !== 1) {
    return {
      reason: "step_unsupported",
      field: "limits.maxConcurrentRuns",
      detail: "live write steps require limits.maxConcurrentRuns of 1; concurrent runs share one checkout",
    };
  }
  if (!oneShotWriterArgs(route.harness)) {
    return {
      reason: "step_unsupported",
      field: "repositories",
      detail: `live write steps require an audited writer profile; ${route.harness} has none`,
    };
  }
  const writerIds = listRoleBindings(projectRoot).writer;
  if (!Array.isArray(writerIds) || writerIds.length === 0) {
    return { reason: "step_unsupported", field: "model", detail: "writer roster has no admitted edit route" };
  }
  const named = writerIds.includes(route.routeId);
  if (!named || !route.permissions.includes("edit")) {
    return {
      reason: "step_unsupported",
      field: "model",
      detail: `live write route ${route.selector} on ${route.harness} is not an admitted edit route on the writer roster`,
    };
  }
  return undefined;
}

function unsupportedGateStep(plan: KxmdCompiledPlan, step: KxmdCompiledStep & { kind: "gate" }, envelope: Pick<KxmdRunPlanEnvelope, "gates">, context?: { projectRoot: string }): Omit<KxmdRunHandoff, "stepId"> | undefined {
  if (!step.gate) return { reason: "step_unsupported", field: "gate", detail: "gate step is missing gate id" };
  if (envelope.gates.registry === null) {
    return { reason: "step_unsupported", field: "gate", detail: `step ${step.id} refers to a gate but registry is null` };
  }
  const definition = envelope.gates.definitions[step.gate];
  if (!definition) {
    return { reason: "step_unsupported", field: "gate", detail: `gate definition ${step.gate} not found in registry` };
  }
  if (definition.kind === "reserved") {
    return { reason: "gate_unsupported", field: "gate", detail: `gate ${step.gate} is reserved and cannot be executed` };
  }

  // Check assignments constraints
  if (step.assignments.allowedAgents && step.assignments.allowedAgents.length > 0) {
    return { reason: "step_unsupported", field: "assignments.allowedAgents", detail: "gate steps do not support allowedAgents" };
  }
  if (step.assignments.minimum !== 1 || step.assignments.target !== 1 || step.assignments.maximum !== 1) {
    return { reason: "step_unsupported", field: "assignments", detail: "gate steps require exactly 1 agent assignment" };
  }
  if (step.assignments.maxParallel !== 1) {
    return { reason: "step_unsupported", field: "assignments.maxParallel", detail: "gate steps require maxParallel of 1" };
  }
  if (step.assignments.maxAttemptsPerAssignment !== 1) {
    return { reason: "step_unsupported", field: "assignments.maxAttemptsPerAssignment", detail: "gate steps require maxAttemptsPerAssignment of 1" };
  }
  if (step.assignments.distinctBy && step.assignments.distinctBy.length > 0) {
    return { reason: "step_unsupported", field: "assignments.distinctBy", detail: "gate steps do not support distinctBy" };
  }
  if (step.assignments.maxWriteRepositories) {
    return { reason: "step_unsupported", field: "assignments.maxWriteRepositories", detail: "gate steps do not support maxWriteRepositories" };
  }

  // Check join constraints
  if (step.join.strategy !== "all") {
    return { reason: "step_unsupported", field: "join", detail: `gate steps require join strategy 'all', not '${step.join.strategy}'` };
  }
  if (step.join.minimumPassed !== undefined) {
    return { reason: "step_unsupported", field: "join", detail: "gate steps do not support minimumPassed" };
  }
  if (step.join.cancelRemaining) {
    return { reason: "step_unsupported", field: "join", detail: "gate steps do not support cancelRemaining" };
  }

  // Check required evidence constraints
  for (const evidence of step.requiredEvidence) {
    if (!evidence || !["gate", "artifact", "receipt", "assignment-result", "approval"].includes(evidence.kind)) {
      return { reason: "step_unsupported", field: "requiredEvidence", detail: `gate steps do not support evidence kind '${evidence?.kind}'` };
    }
  }

  // Check other constraints
  if (step.safeSpeculation) {
    return { reason: "step_unsupported", field: "safeSpeculation", detail: "gate steps do not support safeSpeculation" };
  }
  if (step.tools) {
    return { reason: "step_unsupported", field: "tools", detail: "gate steps do not support tools" };
  }
  if (step.secrets && step.secrets.length > 0) {
    return { reason: "step_unsupported", field: "secrets", detail: "gate steps do not support secrets" };
  }
  if (step.model) {
    return { reason: "step_unsupported", field: "model", detail: "gate steps do not support model" };
  }
  if (plan.reproOracle?.stageId === step.id) {
    return { reason: "step_unsupported", field: "reproOracle", detail: "gate steps cannot be repro oracle" };
  }
  if (plan.planHash?.stageId === step.id) {
    return { reason: "step_unsupported", field: "planHash", detail: "gate steps cannot be plan hash oracle" };
  }

  // Check timeout constraints
  if (step.timeoutMs !== undefined) {
    if (definition.kind === "artifacts-exist") {
      return { reason: "step_unsupported", field: "timeoutMs", detail: "artifacts-exist gates do not support timeoutMs" };
    }
    if (definition.kind === "command" && definition.timeoutMs !== undefined && step.timeoutMs < definition.timeoutMs) {
      return { reason: "step_unsupported", field: "timeoutMs", detail: "command step timeoutMs narrower than the registry timeout is refused" };
    }
  }

  // Check repositories constraints
  const repositories = step.repositories;
  if (!repositories || Object.keys(repositories).length === 0) {
    return { reason: "step_unsupported", field: "repositories", detail: "gate steps require repository declarations" };
  }

  if (definition.kind === "artifacts-exist") {
    const controlAccess = repositories.control;
    if (controlAccess !== "read" && controlAccess !== "write") {
      return { reason: "step_unsupported", field: "repositories", detail: "artifacts-exist gates require control repository access as read or write" };
    }
    for (const [repoId, access] of Object.entries(repositories)) {
      if (repoId !== "control" && access !== "none") {
        return { reason: "step_unsupported", field: "repositories", detail: "artifacts-exist gates require other repositories to have access 'none'" };
      }
    }
  } else if (definition.kind === "command") {
    for (const [repoId, access] of Object.entries(repositories)) {
      if (access !== "read" && access !== "write" && access !== "none") {
        return { reason: "step_unsupported", field: "repositories", detail: `invalid repository access '${access}' on ${repoId}` };
      }
    }
    const hasWrite = Object.values(repositories).some((access) => access === "write");
    if (!hasWrite) {
      return { reason: "step_unsupported", field: "repositories", detail: "command gates require at least one repository with write access" };
    }
  }

  // Check outcomes constraints
  const expectPass = step.expect === "pass";
  if (expectPass) {
    if (!step.outcomes.includes("passed")) {
      return { reason: "gate_outcome_undeclared", field: "outcomes", detail: "step expects pass but missing required outcome passed; spell it as 'passed'" };
    }
    if (!step.outcomes.includes("implementation-failure") && !step.outcomes.includes("failed")) {
      return { reason: "gate_outcome_undeclared", field: "outcomes", detail: "step expects pass but missing required failure outcome; declare implementation-failure or failed" };
    }
  } else {
    if (!step.outcomes.includes("repro-missing")) {
      return { reason: "gate_outcome_undeclared", field: "outcomes", detail: "step expects fail but missing required outcome repro-missing; spell it as 'repro-missing'" };
    }
    if (!step.outcomes.includes("implementation-failure") && !step.outcomes.includes("failed")) {
      return { reason: "gate_outcome_undeclared", field: "outcomes", detail: "step expects fail but missing required failure outcome; declare implementation-failure or failed" };
    }
  }

  // Check control root match
  if (context && projectRuntimeKey(context.projectRoot) !== envelope.gates.controlRoot.projectKey) {
    throw runtimeError("run_owner_mismatch", plan.workflowId, `gate control root does not match project`);
  }

  // Check expect constraint for artifacts-exist
  if (definition.kind === "artifacts-exist" && step.expect === "fail") {
    return { reason: "step_unsupported", field: "expect", detail: "artifacts-exist gates cannot expect fail" };
  }

  return undefined;
}

function pinnedGatesForCompiledPlan(
  plan: KxmdCompiledPlan,
  bundle: KxmdProjectBundle,
  projectRoot: string,
): KxmdPinnedGates {
  const referenced = new Set<string>();
  for (const step of Object.values(plan.steps)) {
    if (step.kind === "gate") referenced.add(step.gate);
  }
  const definitions = Object.create(null) as KxmdPinnedGates["definitions"] extends Readonly<infer T> ? T : Record<string, never>;
  const registryValue = bundle.gateRegistry?.value;
  const gatesObject = registryValue && typeof registryValue.gates === "object" && registryValue.gates && !Array.isArray(registryValue.gates)
    ? registryValue.gates as Record<string, unknown>
    : {};
  for (const gateId of referenced) {
    (definitions as Record<string, unknown>)[gateId] = parseGateDefinition(gatesObject[gateId], gateId, plan.workflowId);
  }
  return {
    registry: referenced.size > 0 && bundle.gateRegistry
      ? { schema: "kxmd.gate-registry.v1", hash: gateRegistryHash(bundle.gateRegistry.value) }
      : bundle.gateRegistry && referenced.size === 0
      ? { schema: "kxmd.gate-registry.v1", hash: gateRegistryHash(bundle.gateRegistry.value) }
      : null,
    definitions: definitions as KxmdPinnedGates["definitions"],
    controlRoot: { repositoryId: "control", projectKey: projectRuntimeKey(projectRoot) },
  };
}

export interface GateRecoveryPreflightResult {
  owned: number;
  blocking: Array<{ runId: string; attemptId: string }>;
}

export function gateRecoveryPreflight(context: KxmdRuntimeContext): GateRecoveryPreflightResult {
  const attempts = context.eventStore.gateAttemptsForProject(context.projectId);
  const capabilities = context.eventStore.issuedOrRevokedCapabilities();
  const seenAttempts = new Set<string>();
  const blocking: Array<{ runId: string; attemptId: string }> = [];
  let owned = 0;

  for (const row of attempts) {
    seenAttempts.add(row.attemptId);
    const classified = classifyRecoverableGateAttempt(context, row, context.eventStore.capabilityByAttempt(row.attemptId));
    if (classified === "owned") owned += 1;
    else if (classified === "blocking") blocking.push({ runId: row.runId, attemptId: row.attemptId });
  }

  for (const capability of capabilities) {
    if (seenAttempts.has(capability.attemptId)) continue;
    const row = context.eventStore.gateAttempt(capability.attemptId);
    if (capability.producerId === "driver-simulated" || capability.producerId === "pi" || capability.producerId === "oneshot") {
      if (row) {
        throw runtimeError(
          "gate_recovery_corrupt",
          capability.attemptId,
          "gate recovery preflight: capability producer contradicts gate attempt",
        );
      }
      continue;
    }
    if (capability.producerId !== "kxmd-gate") {
      throw runtimeError(
        "gate_recovery_corrupt",
        capability.attemptId,
        `gate recovery preflight: unknown capability producer ${capability.producerId}`,
      );
    }
    if (!row) {
      throw runtimeError("gate_recovery_corrupt", capability.attemptId, "gate recovery preflight: missing gate_attempts row");
    }
    const classified = classifyRecoverableGateAttempt(context, row, capability);
    if (classified === "owned") owned += 1;
    else if (classified === "blocking") blocking.push({ runId: row.runId, attemptId: row.attemptId });
  }

  return { owned, blocking };
}

function classifyRecoverableGateAttempt(
  context: KxmdRuntimeContext,
  row: KxmdGateAttemptRow,
  capability: KxmdAttemptCapabilityRow | undefined,
): "excluded" | "owned" | "blocking" {
  if (row.producerId !== "kxmd-gate") {
    throw runtimeError(
      "gate_recovery_corrupt",
      row.attemptId,
      "gate recovery preflight: capability producer contradicts gate attempt",
    );
  }
  if (capability && capability.producerId !== "kxmd-gate") {
    throw runtimeError(
      "gate_recovery_corrupt",
      row.attemptId,
      "gate recovery preflight: capability producer contradicts gate attempt",
    );
  }
  if (
    capability
    && (
      row.runId !== capability.runId
      || row.assignmentId !== capability.assignmentId
      || row.stepId !== capability.stepId
      || row.stepAttempt !== capability.stepAttempt
      || row.attemptId !== capability.attemptId
    )
  ) {
    throw runtimeError("gate_recovery_corrupt", capability.attemptId, "gate recovery preflight: capability identity does not match gate attempt");
  }
  const run = context.eventStore.run(row.runId);
  if (!run) {
    throw runtimeError("gate_recovery_corrupt", row.runId, "gate recovery preflight: run does not exist");
  }
  if (run.projectId !== context.projectId || row.projectId !== context.projectId) {
    throw runtimeError("gate_recovery_corrupt", row.runId, "gate recovery preflight: run project mismatch");
  }
  let state;
  try {
    state = foldStoredKxmdRun(context, run);
  } catch (error) {
    throw runtimeError(
      "gate_recovery_corrupt",
      row.runId,
      `gate recovery preflight: fold error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const observation = context.eventStore.gateObservationForAttempt(row.attemptId);
  const evidence = context.eventStore.gateEvidenceForAttempt(row.attemptId);
  const events = context.eventStore.events(row.runId, 0, 1_000_000);
  if (isExcludedTerminalProof(state, row, observation, evidence, events)) return "excluded";
  if (isEvaluatedSettledProof(row, observation, evidence)) {
    if (
      capability
      && (capability.state === "issued" || capability.state === "revoked")
      && state.currentStep?.attemptId === row.attemptId
      && state.currentStep.effectState === "settled"
    ) {
      throw runtimeError(
        "gate_recovery_corrupt",
        row.runId,
        "gate recovery preflight: capability remains issued or revoked after evaluated settlement",
      );
    }
    return "excluded";
  }
  if (
    !capability
    || capability.producerId !== "kxmd-gate"
    || (capability.state !== "issued" && capability.state !== "revoked")
  ) {
    throw runtimeError(
      "gate_recovery_corrupt",
      row.attemptId,
      "gate recovery preflight: unfinished gate attempt is missing issued or revoked kxmd-gate capability",
    );
  }
  const current = state.currentStep;
  const sameAttempt = current?.attemptId === row.attemptId
    && current.assignmentId === row.assignmentId
    && current.effectId === row.effectId
    && current.stepId === row.stepId;
  const controller = kxmdAttemptController(context.eventStore.path, row.runId, row.attemptId);
  if (row.gateKind === "command") {
    const hold = kxmdGateHold(context.eventStore.path, row.runId);
    const admittedToken = kxmdAdmittedToken(context.eventStore.path, row.runId);
    if (hold && hold.attemptId !== row.attemptId) {
      throw runtimeError("gate_recovery_corrupt", row.attemptId, "gate recovery preflight: gate hold does not match the attempt");
    }
    if (hold && admittedToken !== undefined && hold.token !== admittedToken) {
      throw runtimeError("gate_recovery_corrupt", row.attemptId, "gate recovery preflight: gate hold token does not match admission");
    }
    if (hold?.state === "unsettled") return "blocking";
    const ownedCommand = run.homeRuntimeId === context.homeRuntimeId
      && sameAttempt
      && hold?.state === "active"
      && hold.attemptId === row.attemptId
      && hold.token === admittedToken
      && controller?.attemptId === row.attemptId
      && current?.effectState !== "blocked_uncertain";
    if (ownedCommand) return "owned";
    return "blocking";
  }
  const ownedHere = run.homeRuntimeId === context.homeRuntimeId
    && sameAttempt
    && controller?.attemptId === row.attemptId
    && current?.effectState !== "blocked_uncertain";
  if (ownedHere) return "owned";
  return "blocking";
}

function gateRowIdentityMatches(
  row: { attemptId: string; assignmentId: string; effectId: string; stepId: string; runId: string },
  other: { attemptId: string; assignmentId: string; effectId: string; stepId: string; runId: string },
): boolean {
  return other.attemptId === row.attemptId
    && other.assignmentId === row.assignmentId
    && other.effectId === row.effectId
    && other.stepId === row.stepId
    && other.runId === row.runId;
}

function isEvaluatedSettledProof(
  row: { attemptId: string; assignmentId: string; effectId: string; stepId: string; runId: string },
  observation: KxmdGateObservationRow | undefined,
  evidence: KxmdGateEvidenceRow | undefined,
): boolean {
  if (!evidence || !observation) return false;
  if (!gateRowIdentityMatches(row, observation) || !gateRowIdentityMatches(row, evidence)) return false;
  if (evidence.observationId !== observation.observationId) return false;
  return observation.completeness === "complete";
}

function proofOnlySettledEvent(
  events: readonly KxmdRunEvent[],
  row: { attemptId: string; assignmentId: string; effectId: string; stepId: string; runId: string },
): KxmdRunEvent | undefined {
  return events.find((event) => {
    if (event.eventType !== "effect.settled" || event.runId !== row.runId) return false;
    if (
      event.payload.attemptId !== row.attemptId
      || event.payload.assignmentId !== row.assignmentId
      || event.payload.effectId !== row.effectId
      || event.payload.stepId !== row.stepId
    ) {
      return false;
    }
    const refs = event.payload.evidenceRefs;
    return !Array.isArray(refs) || refs.length === 0;
  });
}

function isExcludedTerminalProof(
  state: KxmdRunState,
  row: { attemptId: string; assignmentId: string; effectId: string; stepId: string; runId: string; stepAttempt?: number },
  observation: KxmdGateObservationRow | undefined,
  evidence: KxmdGateEvidenceRow | undefined,
  events: readonly KxmdRunEvent[],
): boolean {
  if (evidence) return false;
  if (!observation) return false;
  if (!gateRowIdentityMatches(row, observation)) return false;
  if (observation.completeness === "incomplete") {
    if (state.status === "failed" || state.status === "cancelled") return true;
    const currentAttemptNumber = state.stepAttempts[row.stepId] ?? 0;
    if (row.stepAttempt !== undefined && currentAttemptNumber > row.stepAttempt) return true;
    if (state.pendingStepId !== undefined && (state.pendingStepId !== row.stepId || state.currentStep === undefined)) return true;
    return false;
  }
  if (observation.completeness !== "no-start" && observation.completeness !== "complete") return false;
  if (proofOnlySettledEvent(events, row)) {
    return observation.completeness === "no-start" || observation.completeness === "complete";
  }
  const current = state.currentStep;
  if (current) {
    if (
      current.attemptId !== row.attemptId
      || current.assignmentId !== row.assignmentId
      || current.effectId !== row.effectId
      || current.stepId !== row.stepId
      || current.effectState !== "settled-proof"
    ) {
      return false;
    }
    if (observation.completeness === "no-start" && current.observationCompleteness === "no-start") return true;
    return observation.completeness === "complete"
      && current.observationCompleteness === "complete"
      && current.status === "cancelled";
  }
  if (observation.completeness === "no-start" && (state.status === "failed" || state.status === "cancelled")) return true;
  return observation.completeness === "complete" && (state.status === "cancelled" || state.status === "failed");
}

function settlePreparedGate(
  context: KxmdRuntimeContext,
  prepared: KxmdPreparedGateDispatch,
  observation: KxmdGateObservationInput,
) {
  const run = requireRun(context, prepared.run.runId);
  const folded = foldStoredKxmdRun(context, run);
  const current = folded.currentStep;
  if (
    !current
    || current.stepId !== prepared.stepId
    || current.stepAttempt !== prepared.stepAttempt
    || current.assignmentId !== prepared.assignmentId
    || current.attemptId !== prepared.attemptId
    || current.effectId !== prepared.effectId
  ) {
    throw runtimeError("run_events_illegal", run.runId, "settlement identity does not match the prepared gate attempt");
  }
  const capability = context.eventStore.capabilityByAttempt(prepared.attemptId);
  if (
    !capability
    || capability.runId !== run.runId
    || capability.attemptId !== prepared.attemptId
    || capability.assignmentId !== prepared.assignmentId
    || capability.stepId !== prepared.stepId
    || capability.stepAttempt !== prepared.stepAttempt
    || capability.producerId !== "kxmd-gate"
    || (capability.state !== "issued" && capability.state !== "revoked")
  ) {
    throw runtimeError("run_events_illegal", run.runId, "prepared gate capability is not the issued or revoked attempt");
  }
  const cancelled = folded.status === "cancelling" || capability.state === "revoked";
  if (observation.completeness !== "complete") {
    throw runtimeError("gate_row_invalid", run.runId, "gate settlement requires a complete observation");
  }
  const settled = cancelled
    ? recordGateCancelObservedInTransaction(context, run, prepared.envelope, prepared.stepId, observation)
    : recordGateSettlementInTransaction(context, run, prepared.envelope, prepared.stepId, observation);
  kxmdGateDispatchSeams.afterObservationWrite?.(prepared);
  return settled;
}

function requireRun(context: KxmdRuntimeContext, runId: string): KxmdRunRecord {
  const run = context.eventStore.run(runId);
  if (!run) throw runtimeError("run_unknown", runId, "run does not exist in this event store");
  if (run.projectId !== context.projectId || run.homeRuntimeId !== context.homeRuntimeId) {
    throw runtimeError("run_owner_mismatch", runId, "run is not owned by this runtime context");
  }
  return run;
}

export interface KxmdGateRecoveryRequest {
  action: "retry" | "fail" | "cancel" | "unblock";
  reason?: string;
  commandId?: string;
}

export function recoverKxmdRun(
  context: KxmdRuntimeContext,
  runId: string,
  request: KxmdGateRecoveryRequest,
): { state: KxmdRunState; unblocked: boolean } {
  return context.eventStore.transaction(() => {
    const run = requireRun(context, runId);
    let state = foldStoredKxmdRun(context, run);

    if (state.status !== "blocked_uncertain" && state.status !== "cancelling" && state.currentStep?.effectState !== "blocked_uncertain") {
      throw runtimeError("run_events_illegal", runId, `run ${runId} is not in blocked_uncertain status`);
    }
    if (state.status === "cancelling" && state.currentStep?.effectState === "blocked_uncertain") {
      state = { ...state, status: "blocked_uncertain" };
    }

    const now = new Date().toISOString();
    let sequence = context.eventStore.nextSequence(runId);
    let mono = kxmdMonotonicNs();
    const events: KxmdRunEvent[] = [];
    const push = (eventType: string, payload: Record<string, unknown>): void => {
      events.push({
        ...kxmdEventBase(context, run, now, mono, request.commandId),
        eventId: newKxmdEventId(),
        eventType,
        sequence: sequence++,
        payload,
      });
      mono = kxmdIncrementMonotonicNs(mono);
    };

    if (state.status === "running" && state.currentStep?.effectState === "blocked_uncertain") {
      push("run.status_changed", {
        status: "blocked_uncertain",
        previousStatus: "running",
        reason: request.reason ?? "uncertain gate effect",
      });
      for (const ev of events) context.eventStore.appendEvent(ev);
      events.length = 0;
      state = foldStoredKxmdRun(context, run);
      context.eventStore.updateRunStatus(runId, "blocked_uncertain", now);
    }

    const attemptId = state.currentStep?.attemptId;
    if (attemptId) {
      resolveKxmdGateHold(context.eventStore.path, runId, attemptId);
      unregisterKxmdAttemptController(context.eventStore.path, runId, attemptId);
      const cap = context.eventStore.capabilityByAttempt(attemptId);
      if (cap && cap.state !== "settled") {
        context.eventStore.settleCapability(attemptId, "settled");
      }
    }

    if (request.action === "retry" || request.action === "unblock") {
      push("run.status_changed", {
        status: "running",
        previousStatus: "blocked_uncertain",
        reason: request.reason ?? "operator_retry",
      });
      for (const ev of events) context.eventStore.appendEvent(ev);
      const nextState = foldStoredKxmdRun(context, run);
      persistKxmdRunState(context, runId, nextState, events[events.length - 1]!.sequence);
      context.eventStore.updateRunStatus(runId, "running", now);
      return { state: nextState, unblocked: true };
    }

    if (request.action === "fail") {
      push("run.status_changed", {
        status: "failed",
        previousStatus: "blocked_uncertain",
        reason: request.reason ?? "operator_fail",
      });
      for (const ev of events) context.eventStore.appendEvent(ev);
      const nextState = foldStoredKxmdRun(context, run);
      persistKxmdRunState(context, runId, nextState, events[events.length - 1]!.sequence);
      context.eventStore.updateRunStatus(runId, "failed", now);
      return { state: nextState, unblocked: true };
    }

    if (request.action === "cancel") {
      push("run.cancel_requested", {
        actor: { kind: "runtime", id: context.homeRuntimeId },
        reason: request.reason ?? "operator_cancel",
      });
      push("run.status_changed", {
        status: "cancelling",
        previousStatus: "blocked_uncertain",
        reason: request.reason ?? "operator_cancel",
      });
      push("run.status_changed", {
        status: "cancelled",
        previousStatus: "cancelling",
        reason: request.reason ?? "operator_cancel",
      });
      for (const ev of events) context.eventStore.appendEvent(ev);
      const nextState = foldStoredKxmdRun(context, run);
      persistKxmdRunState(context, runId, nextState, events[events.length - 1]!.sequence);
      context.eventStore.updateRunStatus(runId, "cancelled", now);
      return { state: nextState, unblocked: true };
    }

    throw runtimeError("run_events_illegal", runId, `unsupported recovery action ${(request as { action: string }).action}`);
  });
}
