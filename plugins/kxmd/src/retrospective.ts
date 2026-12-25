import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "./sqlite.ts";
import { kxmdRuntimePaths, projectRuntimeKey } from "./runtime-paths.ts";
import { parseRouteSwitchRecord, type RouteSwitchRecord } from "./route-switch.ts";
import { redactSecrets, redactStringList } from "./redact.ts";
import {
  canonicalWorkflowEvidenceKey,
  journalPromotionState,
  normalizeVerifiedWorkflowEvidence,
  rankImprovementSignals,
  type WorkflowJournalEntry,
  type WorkflowRun,
} from "./workflow.ts";

export interface RetrospectiveEvidenceAuditV1 {
  stageId: string;
  requirementKey: string;
  attempt: number;
  policy: {
    kind: "peer-reply";
    minProducers: number;
    effectiveMinProducers: number;
    acceptedStatuses: ["replied"];
  };
  eligibleProducers: Array<{ id: string; name: string }>;
  verifiedProducerIds: string[];
  verifiedMessages: Array<{
    schema: "pi-mesh.verified-peer-evidence.v1";
    messageId: string;
    producerId: string;
    producerName: string;
    context: {
      schema: "pi-mesh.workflow-message-context.v1";
      runId: string;
      stageId: string;
      requirementKey: string;
      attempt: number;
    };
    status: "replied";
    hashes: {
      requestSha256: string;
      replySha256: string;
    };
    timestamps: {
      createdAt: string;
      replyCreatedAt: string;
      repliedAt: string;
      verifiedAt: string;
    };
  }>;
  degraded: boolean;
  degradationApprovals: Array<{
    schema: "pi-mesh.workflow-degradation-approval.v1";
    id: string;
    requirementKey: string;
    attempt: number;
    policyMinProducers: number;
    approvedMinProducers: number;
    approvedBy: "kxmd-admin";
    reason: string;
    approvedAt: string;
  }>;
}

export interface RetrospectiveV1 {
  schema: "pi-mesh.retrospective.v1";
  runId: string;
  definitionId: string;
  status: WorkflowRun["status"];
  exportedAt: string;
  reviewDecision: "proposed";
  stages: Array<{
    id: string;
    area?: string;
    status: string;
    attempts: number;
    startedAt?: string;
    completedAt?: string;
    durationMs?: number;
    updatedAt?: string;
    summary?: string;
  }>;
  counts: {
    byCategory: Record<string, number>;
    byArea: Record<string, number>;
    byClass: Record<string, number>;
  };
  openContradictions: Array<{ id: string; summary: string; area: string }>;
  decisions: Array<{ id: string; summary: string; area: string }>;
  recurringErrorClasses: Array<{ class: string; count: number }>;
  entries: Array<{
    id: string;
    category: string;
    area: string;
    severity: string;
    summary: string;
    evidence: string[];
    relatedEntryIds: string[];
    createdAt: string;
    stageId?: string;
    attempt?: number;
    /** Governed promotion lifecycle state for promotable categories.
     * Absent on v0.4 records and non-promotable categories. */
    promotionState?: string;
  }>;
  proposedImprovements: Array<{ area: string; summary: string; successMeasure: string; status: "proposed" }>;
  /** Additive metadata-only provenance audit. Optional for v1 consumers and
   * absent from runs created before peer-evidence policies existed. */
  evidenceAudit?: RetrospectiveEvidenceAuditV1[];
  /** Stage IDs that completed through an explicit, attempt-bound admin
   * degradation approval. */
  degradedStageIds?: string[];
}

const MAX_RETROSPECTIVE_ENTRIES = 500;
const SAFE_RUN_ID = /^run_[A-Za-z0-9_-]{1,120}$/;

function durationMs(startedAt: string | undefined, completedAt: string | undefined): number | undefined {
  if (!startedAt || !completedAt) return undefined;
  const value = Date.parse(completedAt) - Date.parse(startedAt);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function increment(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

function classFromEvidence(evidence: string[]): string {
  const match = evidence.find((item) => item.startsWith("class:"));
  return match?.slice("class:".length) || "unknown";
}

function buildEvidenceAudit(run: WorkflowRun): RetrospectiveEvidenceAuditV1[] {
  const audit: RetrospectiveEvidenceAuditV1[] = [];
  for (const stage of run.stages) {
    const verifiedEvidence = normalizeVerifiedWorkflowEvidence(stage.verifiedEvidence);
    const degradedRequirements = new Set(
      (stage.degradedRequirements ?? []).map(canonicalWorkflowEvidenceKey),
    );
    const policies = Object.entries(stage.resolvedEvidencePolicies ?? {})
      .sort(([left], [right]) => left.localeCompare(right));
    for (const [rawRequirement, policy] of policies) {
      const requirementKey = canonicalWorkflowEvidenceKey(rawRequirement);
      const attempt = stage.status === "passed" || stage.status === "failed"
        ? Math.max(1, stage.attempts)
        : stage.attempts + 1;
      const verifiedMessages = [...(verifiedEvidence[requirementKey] ?? [])]
        .filter((snapshot) => (
          snapshot.context.runId === run.id
          && snapshot.context.stageId === stage.id
          && snapshot.context.requirementKey === requirementKey
          && snapshot.context.attempt === attempt
        ))
        .sort((left, right) => left.messageId.localeCompare(right.messageId))
        .map((snapshot) => ({
          schema: snapshot.schema,
          messageId: snapshot.messageId,
          producerId: snapshot.producerId,
          producerName: snapshot.producerName,
          context: {
            schema: snapshot.context.schema,
            runId: snapshot.context.runId,
            stageId: snapshot.context.stageId,
            requirementKey: snapshot.context.requirementKey,
            attempt: snapshot.context.attempt,
          },
          status: snapshot.status,
          hashes: {
            requestSha256: snapshot.requestSha256,
            replySha256: snapshot.replySha256,
          },
          timestamps: {
            createdAt: snapshot.createdAt,
            replyCreatedAt: snapshot.replyCreatedAt,
            repliedAt: snapshot.repliedAt,
            verifiedAt: snapshot.verifiedAt,
          },
        }));
      const degradationApprovals = (stage.degradationApprovals ?? [])
        .filter((approval) => (
          approval.schema === "pi-mesh.workflow-degradation-approval.v1"
          && approval.requirementKey === requirementKey
          && approval.attempt === attempt
        ))
        .sort((left, right) => left.attempt - right.attempt
          || left.approvedAt.localeCompare(right.approvedAt)
          || left.id.localeCompare(right.id))
        .map((approval) => ({
          schema: approval.schema,
          id: approval.id,
          requirementKey: approval.requirementKey,
          attempt: approval.attempt,
          policyMinProducers: approval.policyMinProducers,
          approvedMinProducers: approval.approvedMinProducers,
          approvedBy: approval.approvedBy,
          reason: redactSecrets(approval.reason).replace(/\s+/gu, " ").trim(),
          approvedAt: approval.approvedAt,
        }));
      const degraded = Boolean(stage.degraded && degradedRequirements.has(requirementKey));
      const appliedApproval = degradationApprovals.at(-1);
      audit.push({
        stageId: stage.id,
        requirementKey,
        attempt,
        policy: {
          kind: policy.kind,
          minProducers: policy.minProducers,
          effectiveMinProducers: appliedApproval?.approvedMinProducers ?? policy.minProducers,
          acceptedStatuses: ["replied"],
        },
        eligibleProducers: [...policy.eligibleProducers]
          .sort((left, right) => left.id.localeCompare(right.id) || left.name.localeCompare(right.name))
          .map((producer) => ({ id: producer.id, name: producer.name })),
        verifiedProducerIds: [...new Set(verifiedMessages.map((snapshot) => snapshot.producerId))].sort(),
        verifiedMessages,
        degraded,
        degradationApprovals,
      });
    }
  }
  return audit;
}

export function buildRetrospective(
  run: WorkflowRun,
  journal: WorkflowJournalEntry[],
  exportedAt = new Date().toISOString(),
): RetrospectiveV1 {
  if (!SAFE_RUN_ID.test(run.id)) throw new Error("invalid retrospective run id");
  const entries = journal
    .filter((entry) => entry.runId === run.id)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
    .slice(-MAX_RETROSPECTIVE_ENTRIES)
    .map((entry) => {
      const promotionState = journalPromotionState(entry);
      const exported: RetrospectiveV1["entries"][number] = {
        id: entry.id,
        category: entry.category,
        area: entry.area,
        severity: entry.severity,
        summary: redactSecrets(entry.summary),
        evidence: redactStringList(entry.evidence),
        relatedEntryIds: entry.relatedEntryIds.slice(0, 16),
        createdAt: entry.createdAt,
      };
      if (entry.stageId !== undefined) exported.stageId = entry.stageId;
      if (entry.attempt !== undefined) exported.attempt = entry.attempt;
      if (promotionState !== undefined) exported.promotionState = promotionState;
      return exported;
    });
  const byCategory: Record<string, number> = {};
  const byArea: Record<string, number> = {};
  const byClass: Record<string, number> = {};
  const byErrorClass: Record<string, number> = {};
  for (const entry of entries) {
    increment(byCategory, entry.category);
    increment(byArea, entry.area);
    increment(byClass, classFromEvidence(entry.evidence));
    if (entry.category === "error") increment(byErrorClass, classFromEvidence(entry.evidence));
  }
  const recurringErrorClasses = Object.entries(byErrorClass)
    .map(([errorClass, count]) => ({ class: errorClass, count }))
    .sort((left, right) => right.count - left.count || left.class.localeCompare(right.class));
  const resolvedContradictions = new Set(entries.filter((entry) => entry.category === "decision" || entry.category === "lesson").flatMap((entry) => entry.relatedEntryIds));
  const openContradictions = entries
    .filter((entry) => entry.category === "contradiction" && !resolvedContradictions.has(entry.id))
    .map((entry) => ({ id: entry.id, summary: entry.summary, area: entry.area }));
  const decisions = entries
    .filter((entry) => entry.category === "decision")
    .map((entry) => ({ id: entry.id, summary: entry.summary, area: entry.area }));
  // Ranked, merged error and lesson signals over this run's raw entries. The
  // category filter runs before the limit so up to 12 of them survive.
  const proposedImprovements = rankImprovementSignals(
    journal.filter((entry) => entry.runId === run.id && (entry.category === "error" || entry.category === "lesson")),
    new Map([[run.id, run]]),
    12,
  ).map((signal) => ({
    area: signal.area,
    summary: signal.summary,
    successMeasure: redactSecrets(`no recurrence of ${signal.key} in the next ${run.definitionId} run`),
    status: "proposed" as const,
  }));
  const evidenceAudit = buildEvidenceAudit(run);
  const degradedStageIds = run.stages
    .filter((stage) => stage.degraded)
    .map((stage) => stage.id);
  return {
    schema: "pi-mesh.retrospective.v1",
    runId: run.id,
    definitionId: run.definitionId,
    status: run.status,
    exportedAt,
    reviewDecision: "proposed",
    stages: run.stages.map((stage) => {
      const elapsed = durationMs(stage.startedAt, stage.completedAt);
      return { id: stage.id, ...(stage.area ? { area: stage.area } : {}), status: stage.status, attempts: stage.attempts, ...(stage.startedAt ? { startedAt: stage.startedAt } : {}), ...(stage.completedAt ? { completedAt: stage.completedAt } : {}), ...(elapsed !== undefined ? { durationMs: elapsed } : {}), ...(stage.updatedAt ? { updatedAt: stage.updatedAt } : {}), ...(stage.summary ? { summary: redactSecrets(stage.summary) } : {}) };
    }),
    counts: { byCategory, byArea, byClass },
    openContradictions,
    decisions,
    recurringErrorClasses,
    entries,
    proposedImprovements,
    ...(evidenceAudit.length ? { evidenceAudit } : {}),
    ...(degradedStageIds.length ? { degradedStageIds } : {}),
  };
}

export function renderRetrospectiveMarkdown(doc: RetrospectiveV1): string {
  const stageRows = doc.stages
    .map((stage) => `| ${stage.id} | ${stage.area ?? ""} | ${stage.status} | ${stage.attempts} | ${stage.durationMs ?? ""} |`)
    .join("\n");
  const contradictionRows = doc.openContradictions
    .map((entry) => `- ${entry.id} (${entry.area}): ${entry.summary}`)
    .join("\n") || "- none";
  const decisionRows = doc.decisions
    .map((entry) => `- ${entry.id} (${entry.area}): ${entry.summary}`)
    .join("\n") || "- none";
  const classRows = doc.recurringErrorClasses
    .map((entry) => `- ${entry.class}: ${entry.count}`)
    .join("\n") || "- none";
  const entryRows = doc.entries.map((entry) => {
    const related = entry.relatedEntryIds.length > 0 ? `; related: ${entry.relatedEntryIds.join(", ")}` : "";
    const evidence = entry.evidence.length > 0 ? `; evidence: ${entry.evidence.join(", ")}` : "";
    return `- ${entry.id} [${entry.category}/${entry.area}/${entry.severity}]: ${entry.summary}${related}${evidence}`;
  }).join("\n") || "- none";
  const evidenceAuditRows = (doc.evidenceAudit ?? []).flatMap((audit) => {
    const producerNames = audit.eligibleProducers
      .map((producer) => `${producer.name} (${producer.id})`)
      .join(", ") || "none";
    const verified = audit.verifiedMessages.length
      ? audit.verifiedMessages.map((snapshot) => (
        `  - ${snapshot.messageId}: producer ${snapshot.producerName} (${snapshot.producerId}), attempt ${snapshot.context.attempt}, request ${snapshot.hashes.requestSha256}, reply ${snapshot.hashes.replySha256}, replied ${snapshot.timestamps.repliedAt}, verified ${snapshot.timestamps.verifiedAt}`
      ))
      : ["  - no verified messages"];
    const approvals = audit.degradationApprovals.map((approval) => (
      `  - approval ${approval.id}: attempt ${approval.attempt}, ${approval.policyMinProducers} -> ${approval.approvedMinProducers} producers, ${approval.approvedBy}, ${approval.approvedAt}; reason: ${approval.reason}`
    ));
    return [
      `- ${audit.stageId} / ${audit.requirementKey} / attempt ${audit.attempt}: ${audit.verifiedProducerIds.length}/${audit.policy.effectiveMinProducers} verified producers; policy minimum ${audit.policy.minProducers}; degraded: ${audit.degraded}`,
      `  - eligible: ${producerNames}`,
      ...verified,
      ...(approvals.length ? ["  - degradation approvals:", ...approvals] : []),
    ];
  });
  return [
    `# Workflow retrospective ${doc.runId}`,
    "",
    `- Definition: ${doc.definitionId}`,
    `- Status: ${doc.status}`,
    `- Exported: ${doc.exportedAt}`,
    `- Review decision: ${doc.reviewDecision}`,
    "",
    "## Stages",
    "",
    "| id | area | status | attempts | duration ms |",
    "|---|---|---|---|---|",
    stageRows,
    "",
    "## Decisions",
    "",
    decisionRows,
    "",
    "## Open contradictions",
    "",
    contradictionRows,
    "",
    "## Recurring error classes",
    "",
    classRows,
    "",
    "## Bounded journal evidence",
    "",
    entryRows,
    "",
    ...(doc.evidenceAudit?.length ? [
      "## Peer-evidence audit",
      "",
      "This section contains immutable provenance metadata and content hashes only; prompt and reply bodies are excluded.",
      "",
      ...evidenceAuditRows,
      "",
    ] : []),
    "## Proposed improvements",
    "",
    ...doc.proposedImprovements.map((item) => `- [${item.status}] (${item.area}) ${item.summary}`),
    "",
    "Proposed improvements are evidence, not policy. Do not apply them until an explicit review decision.",
    "",
  ].join("\n");
}

export function writeRetrospective(outDir: string, doc: RetrospectiveV1): { jsonPath: string; mdPath: string } {
  if (!SAFE_RUN_ID.test(doc.runId)) throw new Error("invalid retrospective run id");
  mkdirSync(outDir, { recursive: true });
  const root = resolve(outDir);
  const jsonPath = resolve(root, `${doc.runId}.json`);
  const mdPath = resolve(root, `${doc.runId}.md`);
  const prefix = `${root}${process.platform === "win32" ? "\\" : "/"}`;
  if (!jsonPath.startsWith(prefix) || !mdPath.startsWith(prefix)) throw new Error("retrospective path escaped output directory");
  const jsonTmp = `${jsonPath}.tmp`;
  const mdTmp = `${mdPath}.tmp`;
  writeFileSync(jsonTmp, `${JSON.stringify(doc, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  writeFileSync(mdTmp, renderRetrospectiveMarkdown(doc), { encoding: "utf8", mode: 0o600 });
  renameSync(jsonTmp, jsonPath);
  renameSync(mdTmp, mdPath);
  return { jsonPath, mdPath };
}

export interface RuntimeEpisodeStepV1 {
  stepId: string;
  attempts: number;
  status: string;
  lastOutcome?: string;
  harness?: string;
  model?: string;
  latencyMs: number;
}

export interface RuntimeEpisodeV1 {
  schema: "kxmd.runtime-episode.v1";
  runId: string;
  projectId: string;
  workflowId: string;
  status: "completed" | "failed";
  createdAt: string;
  completedAt: string;
  failureReason?: string;
  steps: RuntimeEpisodeStepV1[];
  routeSwitches: RouteSwitchRecord[];
  usage: {
    tokensIn: number;
    tokensOut: number;
    meteredCostUsd: number;
    estimatedListCostUsd: number;
  };
  proposedImprovements: Array<{ area: string; summary: string; successMeasure: string; status: "proposed" }>;
}

const RUNTIME_EPISODE_EVENTS_SQL = "SELECT run_id, sequence, event_type, occurred_at, payload FROM events"
  + " WHERE event_type IN ('step.entered','step.transitioned','routing.attempt.recorded','routing.route_switched','gate.evaluated','run.status_changed')"
  + " ORDER BY run_id, sequence";

function safeParseJson(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Derive redacted episodes and retrospective documents read-only from a
 * Runtime `run-events.db` SQLite store without creating a fourth store.
 */
export function readRuntimeRunRetrospectives(
  eventStorePath: string,
  filterRunId?: string,
  exportedAt = new Date().toISOString(),
): Array<{ episode: RuntimeEpisodeV1; retrospective: RetrospectiveV1 }> {
  if (!existsSync(eventStorePath)) return [];
  if (filterRunId !== undefined && !SAFE_RUN_ID.test(filterRunId)) return [];

  let database: DatabaseSync | undefined;
  let runRows: Array<Record<string, unknown>>;
  let eventRows: Array<Record<string, unknown>>;
  try {
    database = new DatabaseSync(eventStorePath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 5000");
    runRows = (filterRunId
      ? database.prepare("SELECT run_id, project_id, workflow_id, status, created_at, updated_at FROM runs WHERE run_id = ? AND status IN ('completed', 'failed')").all(filterRunId)
      : database.prepare("SELECT run_id, project_id, workflow_id, status, created_at, updated_at FROM runs WHERE status IN ('completed', 'failed') ORDER BY updated_at, run_id").all()) as Array<Record<string, unknown>>;
    if (runRows.length === 0) return [];
    eventRows = (filterRunId
      ? database.prepare(`${RUNTIME_EPISODE_EVENTS_SQL.replace(" WHERE ", " WHERE run_id = ? AND ")}`).all(filterRunId)
      : database.prepare(RUNTIME_EPISODE_EVENTS_SQL).all()) as Array<Record<string, unknown>>;
  } finally {
    try {
      database?.close();
    } catch {
      // ignore close error on read-only handle
    }
  }

  const eventsByRun = new Map<string, Array<Record<string, unknown>>>();
  for (const row of eventRows) {
    const rid = String(row.run_id);
    let list = eventsByRun.get(rid);
    if (!list) {
      list = [];
      eventsByRun.set(rid, list);
    }
    list.push(row);
  }

  const out: Array<{ episode: RuntimeEpisodeV1; retrospective: RetrospectiveV1 }> = [];
  for (const runRow of runRows) {
    const runId = String(runRow.run_id);
    if (!SAFE_RUN_ID.test(runId)) continue;
    const projectId = String(runRow.project_id ?? "unknown");
    const workflowId = String(runRow.workflow_id ?? "unknown");
    const status = runRow.status === "completed" ? "completed" : "failed";
    const createdAt = String(runRow.created_at ?? exportedAt);
    const completedAt = String(runRow.updated_at ?? exportedAt);

    const stepMap = new Map<string, RuntimeEpisodeStepV1>();
    const routeSwitches: RouteSwitchRecord[] = [];
    const journalEntries: WorkflowJournalEntry[] = [];
    let tokensIn = 0;
    let tokensOut = 0;
    let meteredCostUsd = 0;
    let estimatedListCostUsd = 0;
    let failureReason: string | undefined;

    for (const ev of eventsByRun.get(runId) ?? []) {
      const eventType = String(ev.event_type);
      const evAt = String(ev.occurred_at ?? completedAt);
      const payload = typeof ev.payload === "string" ? safeParseJson(ev.payload) : undefined;
      if (!payload) continue;

      if (eventType === "step.entered") {
        const sid = typeof payload.stepId === "string" ? payload.stepId : "";
        if (!sid) continue;
        const step = stepMap.get(sid) ?? { stepId: sid, attempts: 0, status: "running", latencyMs: 0 };
        step.attempts += 1;
        stepMap.set(sid, step);
      } else if (eventType === "step.transitioned") {
        const sid = typeof payload.fromStepId === "string" ? payload.fromStepId : "";
        const outcome = typeof payload.outcome === "string" ? payload.outcome : "";
        if (sid) {
          const step = stepMap.get(sid) ?? { stepId: sid, attempts: 1, status: "passed", latencyMs: 0 };
          if (outcome) step.lastOutcome = outcome;
          step.status = outcome === "failed" || payload.status === "failed" ? "failed" : "passed";
          stepMap.set(sid, step);
        }
      } else if (eventType === "routing.attempt.recorded") {
        const routing = payload.routing && typeof payload.routing === "object" ? payload.routing as Record<string, unknown> : undefined;
        if (!routing) continue;
        if (typeof routing.tokensIn === "number" && Number.isFinite(routing.tokensIn)) tokensIn += routing.tokensIn;
        if (typeof routing.tokensOut === "number" && Number.isFinite(routing.tokensOut)) tokensOut += routing.tokensOut;
        if (typeof routing.latencyMs === "number" && Number.isFinite(routing.latencyMs)) {
          const sid = typeof routing.stepId === "string" ? routing.stepId : "";
          if (sid) {
            const step = stepMap.get(sid) ?? { stepId: sid, attempts: 1, status: status === "completed" ? "passed" : "failed", latencyMs: 0 };
            step.latencyMs += routing.latencyMs;
            if (typeof routing.harness === "string") step.harness = routing.harness;
            if (typeof routing.effectiveModel === "string") step.model = routing.effectiveModel;
            stepMap.set(sid, step);
          }
        }
        if (routing.costBasis === "metered" && typeof routing.costUsd === "number" && Number.isFinite(routing.costUsd)) {
          meteredCostUsd += routing.costUsd;
        }
        const meta = routing.providerMetadata && typeof routing.providerMetadata === "object"
          ? routing.providerMetadata as Record<string, unknown>
          : undefined;
        if (typeof meta?.listCostUsd === "number" && Number.isFinite(meta.listCostUsd)) {
          estimatedListCostUsd += meta.listCostUsd;
        }
        if (routing.finalOutcome === "failed" || routing.finalOutcome === "blocked") {
          const sid = typeof routing.stepId === "string" ? routing.stepId : "unknown";
          const model = typeof routing.effectiveModel === "string" ? routing.effectiveModel : "unknown";
          journalEntries.push({
            id: `rt_${runId}_${String(ev.sequence)}`,
            runId,
            agentId: typeof routing.agentRole === "string" ? routing.agentRole : "runtime",
            category: "error",
            area: "implementation",
            severity: "error",
            summary: redactSecrets(`Runtime step ${sid} attempt ended ${String(routing.finalOutcome)} on ${model}`),
            evidence: [`class:${String(routing.finalOutcome)}`, `step:${sid}`],
            relatedEntryIds: [],
            createdAt: evAt,
            stageId: sid,
          });
        }
      } else if (eventType === "routing.route_switched") {
        const rec = parseRouteSwitchRecord(payload, {
          attemptId: typeof payload.attemptId === "string" ? payload.attemptId : undefined,
          stepId: typeof payload.stepId === "string" ? payload.stepId : undefined,
          runId,
        });
        if (rec) routeSwitches.push(rec);
      } else if (eventType === "gate.evaluated") {
        const sid = typeof payload.stepId === "string" ? payload.stepId : "";
        const outcome = typeof payload.outcome === "string" ? payload.outcome : "";
        if (outcome && outcome !== "passed") {
          journalEntries.push({
            id: `gate_${runId}_${String(ev.sequence)}`,
            runId,
            agentId: "gate",
            category: "error",
            area: "workflow",
            severity: "error",
            summary: redactSecrets(`Gate at step ${sid || "unknown"} returned ${outcome}`),
            evidence: [`class:gate_${outcome}`, ...(sid ? [`step:${sid}`] : [])],
            relatedEntryIds: [],
            createdAt: evAt,
            ...(sid ? { stageId: sid } : {}),
          });
        }
      } else if (eventType === "run.status_changed" && typeof payload.reason === "string" && payload.reason.trim()) {
        failureReason = redactSecrets(payload.reason.trim());
      }
    }

    const steps = [...stepMap.values()];
    if (status === "failed" && failureReason) {
      journalEntries.push({
        id: `status_${runId}`,
        runId,
        agentId: "runtime",
        category: "error",
        area: "workflow",
        severity: "error",
        summary: redactSecrets(`Run ${runId} failed: ${failureReason}`),
        evidence: [`class:${failureReason}`],
        relatedEntryIds: [],
        createdAt: completedAt,
      });
    }

    const syntheticRun: WorkflowRun = {
      id: runId,
      definitionId: workflowId,
      source: "generic",
      deliveryId: runId,
      payloadHash: "",
      project: projectId,
      targetAgentId: "runtime",
      targetAgentName: "runtime",
      messageId: runId,
      status,
      stages: steps.map((step) => ({
        id: step.stepId,
        label: step.stepId,
        instructions: "",
        requiredEvidence: [],
        maxAttempts: Math.max(1, step.attempts),
        area: "implementation",
        status: step.status === "failed" ? "failed" : "passed",
        attempts: Math.max(1, step.attempts),
        evidence: [],
        ...(step.lastOutcome ? { summary: step.lastOutcome } : {}),
      })),
      createdAt,
      updatedAt: completedAt,
    };
    const retrospective = buildRetrospective(syntheticRun, journalEntries, exportedAt);
    const episode: RuntimeEpisodeV1 = {
      schema: "kxmd.runtime-episode.v1",
      runId,
      projectId,
      workflowId,
      status,
      createdAt,
      completedAt,
      ...(failureReason ? { failureReason } : {}),
      steps,
      routeSwitches,
      usage: {
        tokensIn,
        tokensOut,
        meteredCostUsd: Math.round(meteredCostUsd * 1_000_000) / 1_000_000,
        estimatedListCostUsd: Math.round(estimatedListCostUsd * 1_000_000) / 1_000_000,
      },
      proposedImprovements: retrospective.proposedImprovements,
    };
    out.push({ episode, retrospective });
  }
  return out;
}

export function exportRuntimeEpisodes(
  projectRoot: string,
  options: { env?: NodeJS.ProcessEnv; runId?: string; writeAssets?: boolean; outDir?: string; dryRun?: boolean } = {},
): { episodesWritten: string[]; retrospectivesWritten: string[] } {
  const root = resolve(projectRoot);
  const paths = kxmdRuntimePaths(options.env ? { env: options.env } : {});
  const eventsPath = join(paths.projectsDir, projectRuntimeKey(root), "run-events.db");
  const derived = readRuntimeRunRetrospectives(eventsPath, options.runId);
  if (derived.length === 0 || options.dryRun) {
    return { episodesWritten: [], retrospectivesWritten: [] };
  }
  const episodesDir = join(root, ".kxmd", "episodes");
  mkdirSync(episodesDir, { recursive: true });
  const episodesWritten: string[] = [];
  const retrospectivesWritten: string[] = [];
  for (const item of derived) {
    const episodePath = resolve(episodesDir, `${item.episode.runId}.json`);
    const tmpPath = `${episodePath}.tmp`;
    writeFileSync(tmpPath, `${JSON.stringify(item.episode, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, episodePath);
    episodesWritten.push(episodePath);
    if (options.writeAssets) {
      const assetsDir = options.outDir ? resolve(options.outDir) : join(root, ".kxmd", "assets", "retrospectives");
      const written = writeRetrospective(assetsDir, item.retrospective);
      retrospectivesWritten.push(written.jsonPath);
    }
  }
  return { episodesWritten, retrospectivesWritten };
}
