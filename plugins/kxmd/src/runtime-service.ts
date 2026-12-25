import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ContextItem } from "./context.ts";
import {
  KxmdConfigError,
  loadKxmdProject,
  lookupKxmdResource,
  kxmdCanonicalJson,
  type JsonObject,
  type JsonValue,
  type KxmdConfigOptions,
  type KxmdProjectBundle,
} from "./project-config.ts";
import { foldKxmdRunState, isTerminalRunStatus, KXMD_RUN_STATE_SCHEMA, kxmdFoldPanelAttemptIds, type KxmdRunState } from "./engine-fold.ts";
import { verifyKxmdGateEvidence } from "./engine-evidence.ts";
import { loadKxmdRunPlanEnvelope } from "./engine-plan.ts";
import {
  registerKxmdRuntimeHandle,
  resolveKxmdGateHold,
  unregisterKxmdRuntimeHandle,
  kxmdAttemptControllers,
} from "./runtime-owner.ts";
import {
  KXMD_ABSENT_MEMORY_REVISION,
  KXMD_RUN_EVENT_SCHEMA,
  KxmdRunEventStore,
  KxmdRuntimeRegistry,
  newKxmdCommandId,
  newKxmdEventId,
  newKxmdRunId,
  runtimeError,
  kxmdRuntimePaths,
  type KxmdRunEvent,
  type KxmdRunRecord,
  type KxmdRunStatus,
} from "./runtime-store.ts";

/* ------------------------------------------------------------------ *
 * Policy revisions derived deterministically from the bundle
 * ------------------------------------------------------------------ */

export interface KxmdPolicyRevisions {
  configRevision: string;
  memoryRevision: string;
  executorPolicyRevision: string;
  toolPolicyRevision: string;
}

export interface KxmdMemoryRevisionOptions {
  promotedState?: readonly ContextItem[];
  memoryDir?: string;
  skillsDir?: string;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256Of(input: string): string {
  return `sha256:${createHash("sha256").update(input, "utf8").digest("hex")}`;
}

function objectValue(value: JsonValue | undefined): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

/** Executor policy: the union of executor identities referenced anywhere in the bundle. */
export function kxmdExecutorPolicyRevision(bundle: KxmdProjectBundle): string {
  const executors = new Set<string>();
  const defaultExecutor = bundle.project.value.defaultExecutor;
  if (typeof defaultExecutor === "string") executors.add(defaultExecutor);
  for (const agent of bundle.agents.values()) {
    const executor = agent.value.executor;
    if (typeof executor === "string") executors.add(executor);
  }
  return sha256Of(kxmdCanonicalJson([...executors].sort() as JsonValue));
}

/** Tool policy: canonical agent/step tool ceilings across the bundle. */
export function kxmdToolPolicyRevision(bundle: KxmdProjectBundle): string {
  const policies: JsonObject[] = [];
  for (const agent of [...bundle.agents.values()].sort((left, right) => String(left.id).localeCompare(String(right.id)))) {
    policies.push({ agent: agent.id ?? "unknown", tools: (objectValue(agent.value.tools) ?? null) as JsonValue });
  }
  for (const workflow of [...bundle.workflows.values()].sort((left, right) => String(left.id).localeCompare(String(right.id)))) {
    const steps = Array.isArray(workflow.value.steps) ? workflow.value.steps : [];
    for (const step of steps) {
      const record = objectValue(step);
      if (record?.tools !== undefined) {
        policies.push({ workflow: workflow.id ?? "unknown", step: record.id ?? null, tools: (objectValue(record.tools) ?? null) as JsonValue });
      }
    }
  }
  return sha256Of(kxmdCanonicalJson({ policies, gateRegistry: bundle.gateRegistry?.value ?? null }));
}

function collectMemoryFiles(dir: string, baseDir: string, ignoreSubdirs: Set<string> = new Set()): { relPath: string; fullPath: string }[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true });
  const results: { relPath: string; fullPath: string }[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (ignoreSubdirs.has(entry.name)) continue;
      results.push(...collectMemoryFiles(fullPath, baseDir, ignoreSubdirs));
    } else if (entry.isFile()) {
      const relPath = fullPath.slice(baseDir.length + 1).replace(/\\/g, "/");
      results.push({ relPath, fullPath });
    }
  }
  return results;
}

/**
 * Compute the memory revision pinned at run creation as the SHA-256 hash of the
 * Git-authored set (.kxmd/memory, excluding candidates; .kxmd/skills/promoted) plus
 * the promoted-state snapshot.
 */
export function computeKxmdMemoryRevision(
  bundle: Pick<KxmdProjectBundle, "projectRoot">,
  options: KxmdMemoryRevisionOptions = {},
): string {
  const hash = createHash("sha256");

  // 1. Git-authored memory files (.kxmd/memory), excluding candidates
  const memoryDir = options.memoryDir ?? join(bundle.projectRoot, ".kxmd", "memory");
  const memoryFiles = collectMemoryFiles(memoryDir, memoryDir, new Set(["candidates"]))
    .sort((left, right) => compareCodeUnits(left.relPath, right.relPath));
  for (const file of memoryFiles) {
    hash.update(`memory:${file.relPath}\0`, "utf8");
    hash.update(readFileSync(file.fullPath));
    hash.update("\0", "utf8");
  }

  // 2. Promoted skills (.kxmd/skills/promoted)
  const skillsDir = options.skillsDir ?? join(bundle.projectRoot, ".kxmd", "skills");
  const promotedSkillsDir = join(skillsDir, "promoted");
  const skillFiles = collectMemoryFiles(promotedSkillsDir, promotedSkillsDir)
    .sort((left, right) => compareCodeUnits(left.relPath, right.relPath));
  for (const file of skillFiles) {
    hash.update(`skill:${file.relPath}\0`, "utf8");
    hash.update(readFileSync(file.fullPath));
    hash.update("\0", "utf8");
  }

  // 3. Promoted-state snapshot
  if (options.promotedState && options.promotedState.length > 0) {
    const currentItems = options.promotedState
      .filter((item) => !item.status || item.status === "current")
      .slice()
      .sort((left, right) => compareCodeUnits(left.id, right.id));
    for (const item of currentItems) {
      hash.update(`state:${item.id}\0`, "utf8");
      hash.update(kxmdCanonicalJson(item as unknown as JsonValue), "utf8");
      hash.update("\0", "utf8");
    }
  }

  return `ctxrev_${hash.digest("hex")}`;
}

export function checkMemoryRevisionDrift(
  pinnedRevision: string,
  bundle: KxmdProjectBundle,
  options?: KxmdMemoryRevisionOptions,
): { drifted: boolean; currentRevision: string; pinnedRevision: string } {
  const currentRevision = computeKxmdMemoryRevision(bundle, options);
  return {
    drifted: currentRevision !== pinnedRevision,
    currentRevision,
    pinnedRevision,
  };
}

export function kxmdPolicyRevisions(
  bundle: KxmdProjectBundle,
  options?: KxmdMemoryRevisionOptions,
): KxmdPolicyRevisions {
  return {
    configRevision: bundle.configRevision,
    memoryRevision: computeKxmdMemoryRevision(bundle, options),
    executorPolicyRevision: kxmdExecutorPolicyRevision(bundle),
    toolPolicyRevision: kxmdToolPolicyRevision(bundle),
  };
}

export function kxmDeclaredRepositoryIds(bundle: KxmdProjectBundle): string[] {
  return [...bundle.repositories.keys()].sort();
}

export function kxmDeclaredExecutorIds(bundle: KxmdProjectBundle): string[] {
  return [...new Set([
    typeof bundle.project.value.defaultExecutor === "string" ? bundle.project.value.defaultExecutor : undefined,
    ...[...bundle.agents.values()].map((agent) => agent.value.executor).filter((value): value is string => typeof value === "string"),
  ].filter((value): value is string => value !== undefined))].sort();
}

/** Wall-clock bound for one live agent or moa step when the step omits `timeoutMs`. */
export const KXMD_DEFAULT_AGENT_STEP_TIMEOUT_MS = 3_600_000;
export const KXMD_MIN_AGENT_STEP_TIMEOUT_MS = 60_000;

export function kxmdProjectAdmissionLimits(bundle: KxmdProjectBundle): {
  maxConcurrentRuns: number;
  maxRunDurationMs?: number;
  maxAgentTimeMs?: number;
  agentStepTimeoutMs: number;
} {
  const limits = objectValue(bundle.project.value.limits);
  const maxConcurrentRuns = typeof limits?.maxConcurrentRuns === "number" && Number.isInteger(limits.maxConcurrentRuns) && limits.maxConcurrentRuns >= 1
    ? limits.maxConcurrentRuns
    : 1;
  const declared = limits?.agentStepTimeoutMs;
  const agentStepTimeoutMs = typeof declared === "number" && Number.isInteger(declared) && declared >= KXMD_MIN_AGENT_STEP_TIMEOUT_MS
    ? declared
    : KXMD_DEFAULT_AGENT_STEP_TIMEOUT_MS;
  return {
    maxConcurrentRuns,
    ...(typeof limits?.maxRunDurationMs === "number" ? { maxRunDurationMs: limits.maxRunDurationMs } : {}),
    ...(typeof limits?.maxAgentTimeMs === "number" ? { maxAgentTimeMs: limits.maxAgentTimeMs } : {}),
    agentStepTimeoutMs,
  };
}

/* ------------------------------------------------------------------ *
 * Run acceptance and lifecycle
 * ------------------------------------------------------------------ */

export interface KxmdRunAcceptanceRequest {
  commandId?: string;
  workflowId: string;
  prompt: string;
}

export interface KxmdRunAcceptance {
  accepted: boolean;
  idempotent: boolean;
  run: KxmdRunRecord;
  event: KxmdRunEvent;
}

export interface KxmdRuntimeContext {
  registry: KxmdRuntimeRegistry;
  projectRoot: string;
  projectId: string;
  homeRuntimeId: string;
  eventStore: KxmdRunEventStore;
  /** Deterministic revision of the loaded project configuration (`sha256:...`). */
  readonly configRevision: string;
  /**
   * Optional clock for **run-duration budget accounting only**. Budgets are
   * measured from the log's `runningSince`; this answers "what time is it now"
   * at the far end of that subtraction so engine tests can exercise a budget
   * boundary without racing a loaded event loop.
   *
   * It is honoured only when `KXMD_DETERMINISTIC_TEST_CLOCK=1` is set (see
   * `budgetNowIso` in `engine.ts`), it is never consulted for event timestamps,
   * and the Runtime supervisor does not pass one — so no production path can
   * freeze a budget by supplying a stale clock.
   */
  readonly budgetClock?: () => string;
  /**
   * Optional structured logger (the Runtime supervisor's). The engine writes
   * metadata-only lines here, ids and counts, never task or memory text.
   */
  readonly logger?: (entry: Record<string, unknown>) => void;
}

const closedRuntimeContexts = new WeakSet<KxmdRuntimeContext>();
const runtimeCloseHooks = new WeakMap<KxmdRuntimeContext, Set<() => void>>();

export function isKxmdRuntimeContextClosed(context: KxmdRuntimeContext): boolean {
  return closedRuntimeContexts.has(context);
}

export function registerKxmdRuntimeCloseHook(context: KxmdRuntimeContext, hook: () => void): () => void {
  if (closedRuntimeContexts.has(context)) {
    hook();
    return () => undefined;
  }
  let hooks = runtimeCloseHooks.get(context);
  if (!hooks) {
    hooks = new Set();
    runtimeCloseHooks.set(context, hooks);
  }
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
}

/**
 * Open (and register if needed) the runtime context for a project root.
 * homeRuntimeId is the accepting Runtime's identity: the supervisor passes its
 * active runtime id; direct callers must supply one explicitly. An existing
 * registration always wins and is revalidated immutably.
 */
export function openKxmdRuntimeContext(
  projectRoot: string,
  options: KxmdConfigOptions & {
    stateRoot?: string;
    now?: string;
    homeRuntimeId: string;
    budgetClock?: () => string;
    logger?: (entry: Record<string, unknown>) => void;
  },
): KxmdRuntimeContext {
  const paths = kxmdRuntimePaths(options.stateRoot !== undefined ? { stateRoot: options.stateRoot } : {});
  const registry = new KxmdRuntimeRegistry(paths.registryDb);
  try {
    const bundle = loadKxmdProject(projectRoot, options);
    const projectId = String(bundle.project.value.id);
    const registration = registry.registerProject({
      projectId,
      projectRoot: bundle.projectRoot,
      homeRuntimeId: options.homeRuntimeId,
      configRevision: bundle.configRevision,
      now: options.now ?? new Date().toISOString(),
      ...(options.logger ? { logger: options.logger } : {}),
    });
    const eventStore = new KxmdRunEventStore(join(paths.projectsDir, registration.projectKey, "run-events.db"));
    registerKxmdRuntimeHandle(eventStore.path);
    return {
      registry,
      projectRoot: bundle.projectRoot,
      projectId: registration.projectId,
      homeRuntimeId: registration.homeRuntimeId,
      eventStore,
      configRevision: bundle.configRevision,
      ...(options.budgetClock ? { budgetClock: options.budgetClock } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    };
  } catch (error) {
    registry.close();
    throw error;
  }
}

export function closeKxmdRuntimeContext(context: KxmdRuntimeContext): void {
  if (closedRuntimeContexts.has(context)) return;
  closedRuntimeContexts.add(context);
  const hooks = runtimeCloseHooks.get(context);
  runtimeCloseHooks.delete(context);
  if (hooks) {
    for (const hook of hooks) {
      try {
        hook();
      } catch {
        // Close must still close stores; observer cleanup is best-effort.
      }
    }
  }
  unregisterKxmdRuntimeHandle(context.eventStore.path);
  context.eventStore.close();
  context.registry.close();
}

const RUNTIME_EPOCH_NS = process.hrtime.bigint();

/** Intra-process monotonic nanoseconds as a decimal string, ordered only by sequence. */
export function kxmdMonotonicNs(): string {
  return (process.hrtime.bigint() - RUNTIME_EPOCH_NS).toString();
}

export function kxmdIncrementMonotonicNs(value: string): string {
  return (BigInt(value) + 1n).toString();
}

export function kxmdEventBase(context: KxmdRuntimeContext, run: KxmdRunRecord, now: string, monotonicNs: string, commandId?: string): Omit<KxmdRunEvent, "eventId" | "eventType" | "sequence" | "payload"> {
  return {
    schema: KXMD_RUN_EVENT_SCHEMA,
    projectId: context.projectId,
    runId: run.runId,
    homeRuntimeId: run.homeRuntimeId,
    occurredAt: now,
    recordedAt: now,
    monotonicNs,
    configRevision: run.configRevision,
    memoryRevision: run.memoryRevision,
    executorPolicyRevision: run.executorPolicyRevision,
    toolPolicyRevision: run.toolPolicyRevision,
    ...(commandId !== undefined ? { commandId } : {}),
  };
}

export interface KxmdRunAcceptanceOptions {
  now?: string;
  monotonicNs?: string;
  memoryRevision?: string;
  promotedState?: readonly ContextItem[];
  memoryDir?: string;
  skillsDir?: string;
}

/** Accept a run idempotently: a repeated commandId returns the prior acceptance. */
export function acceptKxmdRun(
  context: KxmdRuntimeContext,
  bundle: KxmdProjectBundle,
  request: KxmdRunAcceptanceRequest,
  options: KxmdRunAcceptanceOptions = {},
): KxmdRunAcceptance {
  const commandId = request.commandId ?? newKxmdCommandId();
  const now = options.now ?? new Date().toISOString();
  const monotonicNs = options.monotonicNs ?? kxmdMonotonicNs();

  const workflow = lookupKxmdResource(bundle.workflows.values(), request.workflowId, "workflow");
  if (!workflow) {
    throw runtimeError("run_workflow_unknown", ".kxmd/workflows", `workflow ${request.workflowId} does not exist in this project`);
  }
  const revisions = kxmdPolicyRevisions(bundle, options);
  const memoryRevision = options.memoryRevision ?? revisions.memoryRevision;
  const promptSha256 = `sha256:${createHash("sha256").update(request.prompt, "utf8").digest("hex")}`;

  return context.eventStore.transaction(() => {
    const prior = context.eventStore.command(commandId);
    if (prior) {
      if (prior.kind !== "run.accept") {
        throw runtimeError("run_command_conflict", commandId, `command ${commandId} was already used for ${prior.kind}`);
      }
      const run = context.eventStore.run(prior.runId);
      if (!run) throw runtimeError("run_command_corrupt", commandId, "idempotent command references a missing run");
      if (run.workflowId !== request.workflowId || run.promptSha256 !== promptSha256) {
        throw runtimeError("run_command_conflict", commandId, "idempotent retry must repeat the same workflow and prompt");
      }
      const events = context.eventStore.events(run.runId, 0, 1);
      if (events.length === 0) throw runtimeError("run_command_corrupt", commandId, "idempotent command references a run with no creation event");
      return { accepted: true, idempotent: true, run, event: events[0]! };
    }

    const runId = newKxmdRunId();
    const payload: Record<string, unknown> = {
      workflowId: request.workflowId,
      status: "created",
      promptHash: promptSha256,
      repositoryIds: kxmDeclaredRepositoryIds(bundle),
      executorIds: kxmDeclaredExecutorIds(bundle),
    };
    const event: KxmdRunEvent = {
      schema: KXMD_RUN_EVENT_SCHEMA,
      eventId: newKxmdEventId(),
      eventType: "run.created",
      projectId: context.projectId,
      runId,
      homeRuntimeId: context.homeRuntimeId,
      sequence: 1,
      commandId,
      occurredAt: now,
      recordedAt: now,
      monotonicNs,
      configRevision: revisions.configRevision,
      memoryRevision,
      executorPolicyRevision: revisions.executorPolicyRevision,
      toolPolicyRevision: revisions.toolPolicyRevision,
      payload,
    };
    const run: KxmdRunRecord = {
      runId,
      projectId: context.projectId,
      homeRuntimeId: context.homeRuntimeId,
      workflowId: request.workflowId,
      promptSha256,
      status: "created",
      configRevision: revisions.configRevision,
      memoryRevision,
      executorPolicyRevision: revisions.executorPolicyRevision,
      toolPolicyRevision: revisions.toolPolicyRevision,
      createdAt: now,
      updatedAt: now,
    };
    context.eventStore.insertRun(run);
    context.eventStore.appendEvent(event);
    context.eventStore.insertCommand({
      commandId,
      runId,
      kind: "run.accept",
      result: { runId, homeRuntimeId: context.homeRuntimeId, status: "created" },
      recordedAt: now,
    });
    context.eventStore.putRunPrompt(runId, request.prompt);
    return { accepted: true, idempotent: false, run, event };
  });
}

/* ------------------------------------------------------------------ *
 * Projection
 * ------------------------------------------------------------------ */

export function foldStoredKxmdRun(context: KxmdRuntimeContext, run: KxmdRunRecord): KxmdRunState {
  const events = context.eventStore.events(run.runId, 0, 1_000_000);
  const planRow = context.eventStore.runPlan(run.runId);
  if (!planRow && events.some((event) => event.eventType.startsWith("step.") || event.eventType.startsWith("effect.") || event.payload.status === "preparing" || event.payload.status === "running" || event.payload.status === "cancelling")) {
    throw runtimeError("run_plan_missing", run.runId, "run reached preparing or later without a pinned plan");
  }
  const envelope = planRow ? loadKxmdRunPlanEnvelope(context.eventStore, run) : undefined;
  const state = foldKxmdRunState(run, envelope?.plan, events, envelope
    ? {
      observationLookup: (attemptId, observationId) => {
        const row = context.eventStore.gateObservationForAttempt(attemptId);
        if (!row || row.observationId !== observationId) return undefined;
        return { completeness: row.completeness };
      },
      gateKind: (stepId) => {
        const step = envelope.plan.steps[stepId];
        if (!step || step.kind !== "gate") return undefined;
        return envelope.gates.definitions[step.gate]?.kind;
      },
      projectLimits: envelope.projectLimits,
    }
    : {});
  if (envelope) verifyKxmdGateEvidence(context.eventStore, run, envelope, events, state);
  assertStoredProjection(context, run);
  return state;
}

function storedProjectionSchema(stateJson: string): string | undefined {
  try {
    const parsed = JSON.parse(stateJson) as { schema?: unknown };
    return typeof parsed.schema === "string" ? parsed.schema : undefined;
  } catch {
    return undefined;
  }
}

function assertStoredProjection(context: KxmdRuntimeContext, run: KxmdRunRecord): void {
  const stored = context.eventStore.runState(run.runId);
  if (!stored) return;
  const schema = storedProjectionSchema(stored.state);
  if (schema !== KXMD_RUN_STATE_SCHEMA) {
    throw runtimeError("run_projection_divergent", run.runId, "stored run_state does not match the folded projection");
  }
}

/** Fold a stored run into its current status with evidence verification. */
export function readKxmdRunStatus(context: KxmdRuntimeContext, run: KxmdRunRecord): KxmdRunStatus {
  return foldStoredKxmdRun(context, run).status;
}

function persistProjection(context: KxmdRuntimeContext, run: KxmdRunRecord, state: KxmdRunState, now: string): KxmdRunRecord {
  const canonical = kxmdCanonicalJson(state as unknown as JsonValue);
  const stored = context.eventStore.runState(run.runId);
  if (stored && stored.state !== canonical) {
    throw runtimeError("run_projection_divergent", run.runId, "stored run_state does not match the folded projection");
  }
  if (!stored) {
    context.eventStore.upsertRunState({
      runId: run.runId,
      lastSequence: context.eventStore.nextSequence(run.runId) - 1,
      state: canonical,
    });
  }
  const updated = { ...run, status: state.status, updatedAt: now };
  if (run.status !== state.status) context.eventStore.updateRunStatus(run.runId, state.status, now);
  return updated;
}

/** Rebuild the stored run row from the event log; returns the projected record. */
export function rebuildKxmdRunProjection(context: KxmdRuntimeContext, runId: string): KxmdRunRecord {
  const stored = context.eventStore.run(runId);
  if (!stored) throw runtimeError("run_unknown", runId, "run does not exist in this event store");
  const state = foldStoredKxmdRun(context, stored);
  const events = context.eventStore.events(runId, 0, 1_000_000);
  if (events.length === 0) throw runtimeError("run_events_corrupt", runId, "run has no events");
  const last = events[events.length - 1]!;
  return persistProjection(context, stored, state, last.occurredAt);
}

/** Read-only projection: folds the event log over the stored record without
 * persisting. GET paths must not write (no run_state upsert, no status
 * update, no run_projection_divergent throw) — the event log stays the sole
 * source of truth and the folded status is returned as-is. */
export function projectKxmdRunReadOnly(context: KxmdRuntimeContext, runId: string): KxmdRunRecord {
  const stored = context.eventStore.run(runId);
  if (!stored) throw runtimeError("run_unknown", runId, "run does not exist in this event store");
  const state = foldStoredKxmdRun(context, stored);
  const events = context.eventStore.events(runId, 0, 1_000_000);
  if (events.length === 0) throw runtimeError("run_events_corrupt", runId, "run has no events");
  const last = events[events.length - 1]!;
  return { ...stored, status: state.status, updatedAt: last.occurredAt };
}

export function persistKxmdRunState(context: KxmdRuntimeContext, runId: string, state: KxmdRunState, lastSequence: number): void {
  const stored = context.eventStore.runState(runId);
  if (stored) {
    const schema = storedProjectionSchema(stored.state);
    if (schema !== KXMD_RUN_STATE_SCHEMA) {
      throw runtimeError("run_projection_divergent", runId, "stored run_state does not match the folded projection");
    }
  }
  context.eventStore.upsertRunState({
    runId,
    lastSequence,
    state: kxmdCanonicalJson(state as unknown as JsonValue),
  });
}

/* ------------------------------------------------------------------ *
 * Cancel
 * ------------------------------------------------------------------ */

export interface KxmdRunCancelResult {
  run: KxmdRunRecord;
  idempotent: boolean;
  events: KxmdRunEvent[];
}

export function cancelKxmdRun(
  context: KxmdRuntimeContext,
  runId: string,
  options: {
    commandId?: string;
    now?: string;
    monotonicNs?: string;
    reason?: string;
    budget?: { budgetMs: number; elapsedMs: number; source: "workflow" | "project" | "both" };
  } = {},
): KxmdRunCancelResult {
  const commandId = options.commandId ?? newKxmdCommandId();
  const now = options.now ?? new Date().toISOString();
  const monotonicNs = options.monotonicNs ?? kxmdMonotonicNs();
  const abortControllers: AbortController[] = [];

  const result = context.eventStore.transaction(() => {
    const prior = context.eventStore.command(commandId);
    if (prior) {
      if (prior.kind !== "run.cancel" || prior.runId !== runId) {
        throw runtimeError("run_command_conflict", commandId, `command ${commandId} was already used for ${prior.kind}${prior.runId === runId ? "" : " on a different run"}`);
      }
      const run = context.eventStore.run(prior.runId);
      if (!run) throw runtimeError("run_command_corrupt", commandId, "idempotent command references a missing run");
      return { run, idempotent: true, events: [] as KxmdRunEvent[] };
    }
    const run = context.eventStore.run(runId);
    if (!run) throw runtimeError("run_unknown", runId, "run does not exist in this event store");
    const folded = foldStoredKxmdRun(context, run);
    if (isTerminalRunStatus(folded.status) || folded.status === "cancelling") {
      context.eventStore.insertCommand({
        commandId,
        runId,
        kind: "run.cancel",
        result: { runId, status: folded.status },
        recordedAt: now,
      });
      return { run: { ...run, status: folded.status }, idempotent: true, events: [] as KxmdRunEvent[] };
    }

    const events: KxmdRunEvent[] = [];
    let sequence = context.eventStore.nextSequence(runId);
    let nextMono = monotonicNs;
    const push = (eventType: string, payload: Record<string, unknown>): KxmdRunEvent => {
      const event: KxmdRunEvent = {
        ...kxmdEventBase(context, run, now, nextMono, commandId),
        eventId: newKxmdEventId(),
        eventType,
        sequence: sequence++,
        payload,
      };
      nextMono = kxmdIncrementMonotonicNs(nextMono);
      events.push(event);
      return event;
    };

    const cancelReason = options.reason ?? "operator_cancel";
    const activeAttempt = Boolean(folded.currentStep?.attemptId) || kxmdFoldPanelAttemptIds(folded.currentStep).length > 0;
    const cancelPayload: Record<string, unknown> = {
      actor: { kind: "runtime", id: context.homeRuntimeId },
      reason: cancelReason,
    };
    if (cancelReason === "budget_run_duration") {
      if (!options.budget) {
        throw runtimeError("run_events_illegal", runId, "budget_run_duration requires a budget payload");
      }
      cancelPayload.budget = options.budget;
    }
    push("run.cancel_requested", cancelPayload);

    let status: KxmdRunStatus = "cancelled";
    if (folded.status === "running" && activeAttempt) {
      status = "cancelling";
      push("run.status_changed", { status: "cancelling", reason: cancelReason });
      const attemptIds = new Set(kxmdFoldPanelAttemptIds(folded.currentStep));
      if (folded.currentStep?.attemptId) attemptIds.add(folded.currentStep.attemptId);
      for (const attemptId of attemptIds) {
        const capability = context.eventStore.capabilityByAttempt(attemptId);
        if (capability && capability.state === "issued") {
          context.eventStore.settleCapability(attemptId, "revoked");
        }
      }
      for (const owned of kxmdAttemptControllers(context.eventStore.path, runId)) {
        abortControllers.push(owned.controller);
      }
    } else if (folded.status === "blocked_uncertain") {
      push("run.status_changed", { status: "cancelling", reason: cancelReason });
      const attemptId = folded.currentStep?.attemptId;
      if (attemptId) {
        const capability = context.eventStore.capabilityByAttempt(attemptId);
        if (capability && (capability.state === "issued" || capability.state === "revoked")) {
          context.eventStore.settleCapability(attemptId, "revoked");
        }
        resolveKxmdGateHold(context.eventStore.path, runId, attemptId);
      }
      for (const owned of kxmdAttemptControllers(context.eventStore.path, runId)) {
        abortControllers.push(owned.controller);
      }
      push("run.status_changed", { status: "cancelled", reason: cancelReason });
      status = "cancelled";
    } else if (folded.status === "running" && !activeAttempt) {
      push("run.status_changed", { status: "cancelling", reason: cancelReason });
      push("run.status_changed", { status: "cancelled", reason: cancelReason });
    } else {
      push("run.status_changed", { status: "cancelled", reason: cancelReason });
    }

    for (const event of events) context.eventStore.appendEvent(event);
    const nextState = foldStoredKxmdRun(context, run);
    persistKxmdRunState(context, runId, nextState, events[events.length - 1]!.sequence);
    context.eventStore.updateRunStatus(runId, status, now);
    context.eventStore.insertCommand({
      commandId,
      runId,
      kind: "run.cancel",
      result: { runId, status },
      recordedAt: now,
    });
    return { run: { ...run, status, updatedAt: now }, idempotent: false, events };
  });

  for (const controller of abortControllers) controller.abort();
  return result;
}

/* ------------------------------------------------------------------ *
 * Revision drift check
 * ------------------------------------------------------------------ */

/** Runs pin revisions at acceptance; drift is reported, never silently adopted. */
export function kxmdRunRevisionDrift(run: KxmdRunRecord, bundle: KxmdProjectBundle): { configDrift: boolean; currentRevision: string; pinnedRevision: string } {
  return {
    configDrift: run.configRevision !== bundle.configRevision,
    currentRevision: bundle.configRevision,
    pinnedRevision: run.configRevision,
  };
}

export function assertKxmdConfigError(error: unknown): asserts error is KxmdConfigError {
  if (!(error instanceof KxmdConfigError)) throw error;
}
