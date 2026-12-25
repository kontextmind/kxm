import { createHash } from "node:crypto";
import { calculateModelCost, type PriceCatalog } from "./price-calc.ts";
import type { RouteSwitchRecord } from "./route-switch.ts";

/**
 * Model/harness routing telemetry (v0.5, issue #40).
 *
 * Optimization targets complete verified agent configurations, not model
 * names alone. Every run/stage can carry a metadata-only routing record:
 * the behaviorally relevant configuration tuple is content-addressed so two
 * runs are comparable without ever reading raw private context bodies.
 *
 * The behavioral hash covers: model route, role prompt/config hash, skill
 * versions/hashes, tool policy/version, retrieval/context policy, workflow
 * config hash, and verifier config. Everything else (tokens, cost, retries,
 * outcomes) is outcome telemetry, deliberately outside the hash.
 */

export const ROUTING_RECORD_SCHEMA = "kxmd.routing-record.v1" as const;
export const ROUTING_RECORD_V2_SCHEMA = "kxmd.routing-record.v2" as const;
export const BEHAVIORAL_HASH_VERSION = 1;

export type RoutingCostBasis = "metered" | "unmetered" | "unknown";
export type RoutingVerifierOutcome = "passed" | "warning" | "failed";
export type RoutingFinalOutcome = "accepted" | "blocked" | "failed" | "pending";

export interface RoutingRecordV2 {
  schema: typeof ROUTING_RECORD_V2_SCHEMA;
  recordedAt: string;
  project: string;
  runId: string;
  stepId: string;
  assignmentId: string;
  attemptId: string;
  harness: string;
  provider: string;
  requestedModel: string;
  effectiveModel: string;
  thinking?: string | undefined;
  agentRole?: string | undefined;
  /** One-shot length guidance in effect for this attempt. Absent on records written before the field existed. */
  outputStyle?: "terse" | "default" | undefined;
  behavioralSha256: string;
  contextTokens?: number | null | undefined;
  tokensIn?: number | null | undefined;
  tokensOut?: number | null | undefined;
  cacheReadTokens?: number | null | undefined;
  cacheWriteTokens?: number | null | undefined;
  latencyMs: number;
  costBasis: RoutingCostBasis;
  costUsd?: number | null | undefined;
  priceRef?: string | null | undefined;
  verifierOutcome?: RoutingVerifierOutcome | undefined;
  finalOutcome?: RoutingFinalOutcome | string | undefined;
  retries: number;
  transitions?: number | undefined;
  humanInterventions?: number | undefined;
  providerMetadata?: Record<string, string | number | boolean> | undefined;
  /** Stage whose transition entered this attempt. Absent on older records and on a run's first entry. */
  transitionFrom?: string | undefined;
  /** Outcome that selected `transitionFrom`. Absent when the writer did not record it. */
  transitionOutcome?: string | undefined;
  /** Event-log sequence. The report reader attaches it; stored records omit it. */
  eventSequence?: number | undefined;
}

export interface SkillVersionRef {
  id: string;
  contentSha256: string;
}

export interface BehavioralConfigInput {
  /** Requested model route (e.g. "pi/kimi-k3"), normalized. */
  requestedModel?: string | undefined;
  /** Effective model after fallback/rotation, normalized. */
  effectiveModel?: string | undefined;
  /** Reasoning effort identifier (e.g. "high"). */
  reasoningEffort?: string | undefined;
  /** Agent role (repro, planner, ...). */
  agentRole?: string | undefined;
  /** Role prompt/config content hash. */
  rolePromptSha256?: string | undefined;
  /** Selected skills with pinned content hashes. */
  skills?: SkillVersionRef[] | undefined;
  /** Context/retrieval policy version. */
  contextPolicyVersion?: string | undefined;
  /** Tool policy/schema version. */
  toolPolicyVersion?: string | undefined;
  /** Workflow definition hash. */
  workflowDefinitionSha256?: string | undefined;
  /** Verifier configuration hash. */
  verifierConfigSha256?: string | undefined;
}

export interface RoutingRecord {
  schema: typeof ROUTING_RECORD_SCHEMA;
  behavioralHashVersion: typeof BEHAVIORAL_HASH_VERSION;
  behavioralSha256: string;
  workflowRunId?: string;
  stageId?: string;
  attempt?: number;
  requestedModel?: string;
  effectiveModel?: string;
  reasoningEffort?: string;
  agentRole?: string;
  rolePromptSha256?: string;
  skills: SkillVersionRef[];
  contextPolicyVersion?: string;
  contextItemIds: string[];
  toolPolicyVersion?: string;
  workflowDefinitionSha256?: string;
  verifierConfigSha256?: string;
  retries: number;
  transitions: number;
  tokensIn?: number;
  tokensOut?: number;
  cacheReadTokens?: number;
  costUsd?: number;
  humanInterventions: number;
  verifierOutcome?: RoutingVerifierOutcome;
  finalOutcome?: RoutingFinalOutcome;
  /** Additive, normalized provider-specific metadata. Never raw bodies. */
  providerMetadata?: Record<string, string | number | boolean>;
  /** Stage whose transition entered this attempt. Absent on older records. */
  transitionFrom?: string;
  /** Outcome that selected `transitionFrom`. Absent when the writer did not record it. */
  transitionOutcome?: string;
  /** Event-log sequence. The report reader attaches it; stored records omit it. */
  eventSequence?: number;
}

export const MAX_CONTEXT_ITEM_IDS = 256;
export const MAX_SKILL_REFS = 32;
export const MAX_PROVIDER_METADATA_FIELDS = 32;

function normalizeModel(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase().replace(/\s+/g, "-");
  return normalized === "" ? undefined : normalized;
}

/** Content-addressed hash over the behaviorally relevant tuple. Stable for
 * identical configurations; different for any behavioral difference. */
export function behavioralConfigHash(input: BehavioralConfigInput): string {
  const canonical = {
    version: BEHAVIORAL_HASH_VERSION,
    requestedModel: normalizeModel(input.requestedModel) ?? null,
    effectiveModel: normalizeModel(input.effectiveModel) ?? null,
    reasoningEffort: input.reasoningEffort?.trim() ?? null,
    agentRole: input.agentRole ? input.agentRole.trim().toLowerCase().replace(/\s+/g, "-") : null,
    rolePromptSha256: input.rolePromptSha256?.trim() ?? null,
    skills: (input.skills ?? [])
      .map((skill) => ({ id: skill.id.trim(), sha: skill.contentSha256.trim() }))
      .sort((left, right) => left.id.localeCompare(right.id) || left.sha.localeCompare(right.sha)),
    contextPolicyVersion: input.contextPolicyVersion?.trim() ?? null,
    toolPolicyVersion: input.toolPolicyVersion?.trim() ?? null,
    workflowDefinitionSha256: input.workflowDefinitionSha256?.trim() ?? null,
    verifierConfigSha256: input.verifierConfigSha256?.trim() ?? null,
  };
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}

function boundedInt(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 1_000_000) {
    throw new Error(`${field} must be an integer between 0 and 1000000`);
  }
  return value as number;
}

function boundedString(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length > max) {
    throw new Error(`${field} must be a string of at most ${max} characters`);
  }
  return value;
}

function trimBounded(value: unknown, field: string, max: number): string | undefined {
  const bounded = boundedString(value, field, max);
  const trimmed = bounded?.trim();
  return trimmed ? trimmed : undefined;
}

/** Parse and validate a routing record from untrusted input. Metadata only:
 * fail closed on unbounded fields, invalid identifiers, or negative costs. */
export function parseRoutingRecord(value: { schema: typeof ROUTING_RECORD_V2_SCHEMA } & Record<string, unknown>): RoutingRecordV2;
export function parseRoutingRecord(value: { schema: typeof ROUTING_RECORD_SCHEMA } & Record<string, unknown>): RoutingRecord;
export function parseRoutingRecord(value: unknown): RoutingRecord | RoutingRecordV2;
export function parseRoutingRecord(value: unknown): RoutingRecord | RoutingRecordV2 {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("routing record must be an object");
  }
  const input = value as Record<string, unknown>;
  if (input.schema === ROUTING_RECORD_V2_SCHEMA) {
    return parseRoutingRecordV2(value);
  }
  if (input.schema !== ROUTING_RECORD_SCHEMA) {
    throw new Error(`routing record schema must be ${ROUTING_RECORD_SCHEMA} or ${ROUTING_RECORD_V2_SCHEMA}`);
  }
  const skills = input.skills === undefined || input.skills === null
    ? []
    : (() => {
      if (!Array.isArray(input.skills) || input.skills.length > MAX_SKILL_REFS) {
        throw new Error(`routing skills must be an array of at most ${MAX_SKILL_REFS} refs`);
      }
      return input.skills.map((skill) => {
        const ref = skill as Partial<SkillVersionRef>;
        if (typeof ref?.id !== "string" || !ref.id.trim() || ref.id.length > 200
          || typeof ref?.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(ref.contentSha256)) {
          throw new Error("routing skill refs must carry an id and a sha256 content hash");
        }
        return { id: ref.id.trim(), contentSha256: ref.contentSha256 };
      });
    })();
  const contextItemIds = input.contextItemIds === undefined || input.contextItemIds === null
    ? []
    : (() => {
      if (!Array.isArray(input.contextItemIds) || input.contextItemIds.length > MAX_CONTEXT_ITEM_IDS) {
        throw new Error(`routing contextItemIds must be an array of at most ${MAX_CONTEXT_ITEM_IDS} ids`);
      }
      return input.contextItemIds.map((id) => {
        if (typeof id !== "string" || !id.trim() || id.length > 200) {
          throw new Error("routing contextItemIds must be bounded non-empty strings");
        }
        return id.trim();
      });
    })();
  const providerMetadata = input.providerMetadata === undefined || input.providerMetadata === null
    ? undefined
    : (() => {
      if (!input.providerMetadata || typeof input.providerMetadata !== "object" || Array.isArray(input.providerMetadata)) {
        throw new Error("routing providerMetadata must be an object");
      }
      const entries = Object.entries(input.providerMetadata as Record<string, unknown>);
      if (entries.length > MAX_PROVIDER_METADATA_FIELDS) {
        throw new Error(`routing providerMetadata may carry at most ${MAX_PROVIDER_METADATA_FIELDS} fields`);
      }
      const normalized: Record<string, string | number | boolean> = {};
      for (const [key, field] of entries) {
        if (typeof key !== "string" || key.length > 64 || /prompt|body|content|message/i.test(key)
          || (typeof field !== "string" && typeof field !== "number" && typeof field !== "boolean")) {
          throw new Error("routing providerMetadata values must be bounded strings, numbers, or booleans; raw bodies are rejected");
        }
        normalized[key] = typeof field === "string" ? field.slice(0, 200) : field;
      }
      return normalized;
    })();
  const verifierOutcome = input.verifierOutcome === undefined || input.verifierOutcome === null
    ? undefined
    : (() => {
      if (input.verifierOutcome !== "passed" && input.verifierOutcome !== "warning" && input.verifierOutcome !== "failed") {
        throw new Error("routing verifierOutcome must be passed, warning, or failed");
      }
      return input.verifierOutcome;
    })();
  const finalOutcome = input.finalOutcome === undefined || input.finalOutcome === null
    ? undefined
    : (() => {
      if (input.finalOutcome !== "accepted" && input.finalOutcome !== "blocked" && input.finalOutcome !== "failed" && input.finalOutcome !== "pending") {
        throw new Error("routing finalOutcome must be accepted, blocked, failed, or pending");
      }
      return input.finalOutcome;
    })();
  const costUsd = input.costUsd === undefined || input.costUsd === null
    ? undefined
    : (() => {
      if (typeof input.costUsd !== "number" || !Number.isFinite(input.costUsd) || input.costUsd < 0 || input.costUsd > 1_000_000) {
        throw new Error("routing costUsd must be a non-negative finite number");
      }
      return input.costUsd;
    })();

  const behavioralSha256 = boundedString(input.behavioralSha256, "behavioralSha256", 64) ?? "";
  if (!/^[a-f0-9]{64}$/.test(behavioralSha256)) {
    throw new Error("routing behavioralSha256 must be a sha256 hex digest");
  }
  const record: RoutingRecord = {
    schema: ROUTING_RECORD_SCHEMA,
    behavioralHashVersion: BEHAVIORAL_HASH_VERSION,
    behavioralSha256,
    skills,
    contextItemIds,
    retries: boundedInt(input.retries, "retries") ?? 0,
    transitions: boundedInt(input.transitions, "transitions") ?? 0,
    humanInterventions: boundedInt(input.humanInterventions, "humanInterventions") ?? 0,
  };
  const strings: Array<[keyof RoutingRecord, string | undefined]> = [
    ["workflowRunId", boundedString(input.workflowRunId, "workflowRunId", 128)],
    ["stageId", boundedString(input.stageId, "stageId", 128)],
    ["requestedModel", normalizeModel(boundedString(input.requestedModel, "requestedModel", 200))],
    ["effectiveModel", normalizeModel(boundedString(input.effectiveModel, "effectiveModel", 200))],
    ["reasoningEffort", boundedString(input.reasoningEffort, "reasoningEffort", 64)],
    ["agentRole", boundedString(input.agentRole, "agentRole", 64)],
    ["rolePromptSha256", boundedString(input.rolePromptSha256, "rolePromptSha256", 64)],
    ["contextPolicyVersion", boundedString(input.contextPolicyVersion, "contextPolicyVersion", 64)],
    ["toolPolicyVersion", boundedString(input.toolPolicyVersion, "toolPolicyVersion", 64)],
    ["workflowDefinitionSha256", boundedString(input.workflowDefinitionSha256, "workflowDefinitionSha256", 64)],
    ["verifierConfigSha256", boundedString(input.verifierConfigSha256, "verifierConfigSha256", 64)],
    ["transitionFrom", trimBounded(input.transitionFrom, "transitionFrom", 128)],
    ["transitionOutcome", trimBounded(input.transitionOutcome, "transitionOutcome", 64)],
  ];
  for (const [key, value] of strings) {
    if (value !== undefined) (record as unknown as Record<string, unknown>)[key] = value;
  }
  for (const [key, value] of [["attempt", boundedInt(input.attempt, "attempt")], ["tokensIn", boundedInt(input.tokensIn, "tokensIn")], ["tokensOut", boundedInt(input.tokensOut, "tokensOut")], ["cacheReadTokens", boundedInt(input.cacheReadTokens, "cacheReadTokens")], ["eventSequence", boundedInt(input.eventSequence, "eventSequence")]] as const) {
    if (value !== undefined) (record as unknown as Record<string, unknown>)[key] = value;
  }
  if (costUsd !== undefined) record.costUsd = costUsd;
  if (verifierOutcome !== undefined) record.verifierOutcome = verifierOutcome;
  if (finalOutcome !== undefined) record.finalOutcome = finalOutcome;
  if (providerMetadata !== undefined) record.providerMetadata = providerMetadata;
  return record;
}

export function parseRoutingRecordV2(value: unknown): RoutingRecordV2 {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("routing record v2 must be an object");
  }
  const input = value as Record<string, unknown>;
  if (input.schema !== ROUTING_RECORD_V2_SCHEMA) {
    throw new Error(`routing record v2 schema must be ${ROUTING_RECORD_V2_SCHEMA}`);
  }
  const costBasis = input.costBasis;
  if (costBasis !== "metered" && costBasis !== "unmetered" && costBasis !== "unknown") {
    throw new Error("routing record v2 costBasis must be metered, unmetered, or unknown");
  }
  let costUsd: number | null | undefined = undefined;
  if (costBasis === "metered") {
    if (typeof input.costUsd !== "number" || !Number.isFinite(input.costUsd) || input.costUsd < 0 || input.costUsd > 1_000_000) {
      throw new Error("routing record v2 costUsd must be a non-negative finite number when costBasis is metered");
    }
    costUsd = input.costUsd;
  } else if (input.costUsd !== undefined && input.costUsd !== null) {
    if (typeof input.costUsd !== "number" || !Number.isFinite(input.costUsd) || input.costUsd < 0) {
      throw new Error("routing record v2 costUsd must be a non-negative finite number when present");
    }
    costUsd = input.costUsd;
  } else {
    costUsd = null;
  }

  const rawHash = boundedString(input.behavioralSha256, "behavioralSha256", 72) ?? "";
  if (!/^(?:sha256:)?[a-f0-9]{64}$/.test(rawHash)) {
    throw new Error("routing record v2 behavioralSha256 must be a sha256 hex digest");
  }
  const behavioralSha256 = rawHash.startsWith("sha256:") ? rawHash : `sha256:${rawHash}`;

  const latencyMs = input.latencyMs;
  if (typeof latencyMs !== "number" || !Number.isFinite(latencyMs) || latencyMs < 0) {
    throw new Error("routing record v2 latencyMs must be a non-negative number");
  }

  const providerMetadata = input.providerMetadata === undefined || input.providerMetadata === null
    ? undefined
    : (() => {
      if (!input.providerMetadata || typeof input.providerMetadata !== "object" || Array.isArray(input.providerMetadata)) {
        throw new Error("routing providerMetadata must be an object");
      }
      const entries = Object.entries(input.providerMetadata as Record<string, unknown>);
      if (entries.length > MAX_PROVIDER_METADATA_FIELDS) {
        throw new Error(`routing providerMetadata may carry at most ${MAX_PROVIDER_METADATA_FIELDS} fields`);
      }
      const normalized: Record<string, string | number | boolean> = {};
      for (const [key, field] of entries) {
        if (typeof key !== "string" || key.length > 64 || /prompt|body|content|message/i.test(key)
          || (typeof field !== "string" && typeof field !== "number" && typeof field !== "boolean")) {
          throw new Error("routing providerMetadata values must be bounded strings, numbers, or booleans; raw bodies are rejected");
        }
        normalized[key] = typeof field === "string" ? field.slice(0, 200) : field;
      }
      return normalized;
    })();

  const record: RoutingRecordV2 = {
    schema: ROUTING_RECORD_V2_SCHEMA,
    recordedAt: boundedString(input.recordedAt, "recordedAt", 64) ?? new Date().toISOString(),
    project: boundedString(input.project, "project", 128) ?? "",
    runId: boundedString(input.runId, "runId", 128) ?? "",
    stepId: boundedString(input.stepId, "stepId", 128) ?? "",
    assignmentId: boundedString(input.assignmentId, "assignmentId", 128) ?? "",
    attemptId: boundedString(input.attemptId, "attemptId", 128) ?? "",
    harness: boundedString(input.harness, "harness", 64) ?? "",
    provider: boundedString(input.provider, "provider", 64) ?? "",
    requestedModel: normalizeModel(boundedString(input.requestedModel, "requestedModel", 200)) ?? "",
    effectiveModel: normalizeModel(boundedString(input.effectiveModel, "effectiveModel", 200)) ?? "",
    behavioralSha256,
    latencyMs,
    costBasis,
    costUsd,
    retries: boundedInt(input.retries, "retries") ?? 0,
  };

  if (input.thinking !== undefined && input.thinking !== null) {
    record.thinking = boundedString(input.thinking, "thinking", 64);
  }
  const rawRole = input.agentRole ?? (input as Record<string, unknown>).role;
  if (rawRole !== undefined && rawRole !== null) {
    record.agentRole = boundedString(rawRole, "agentRole", 64);
  }
  if (input.outputStyle !== undefined && input.outputStyle !== null) {
    if (input.outputStyle !== "terse" && input.outputStyle !== "default") {
      throw new Error("routing record v2 outputStyle must be terse or default");
    }
    record.outputStyle = input.outputStyle;
  }
  if (input.contextTokens !== undefined) {
    record.contextTokens = boundedInt(input.contextTokens, "contextTokens") ?? null;
  }
  if (input.tokensIn !== undefined) {
    record.tokensIn = boundedInt(input.tokensIn, "tokensIn") ?? null;
  }
  if (input.tokensOut !== undefined) {
    record.tokensOut = boundedInt(input.tokensOut, "tokensOut") ?? null;
  }
  if (input.cacheReadTokens !== undefined) {
    record.cacheReadTokens = boundedInt(input.cacheReadTokens, "cacheReadTokens") ?? null;
  }
  if (input.cacheWriteTokens !== undefined) {
    record.cacheWriteTokens = boundedInt(input.cacheWriteTokens, "cacheWriteTokens") ?? null;
  }
  if (input.priceRef !== undefined && input.priceRef !== null) {
    record.priceRef = boundedString(input.priceRef, "priceRef", 128);
  }
  if (input.verifierOutcome !== undefined && input.verifierOutcome !== null) {
    if (input.verifierOutcome !== "passed" && input.verifierOutcome !== "warning" && input.verifierOutcome !== "failed") {
      throw new Error("routing verifierOutcome must be passed, warning, or failed");
    }
    record.verifierOutcome = input.verifierOutcome;
  }
  if (input.finalOutcome !== undefined && input.finalOutcome !== null) {
    record.finalOutcome = typeof input.finalOutcome === "string" ? input.finalOutcome.slice(0, 64) : undefined;
  }
  if (input.transitions !== undefined) {
    record.transitions = boundedInt(input.transitions, "transitions");
  }
  if (input.humanInterventions !== undefined) {
    record.humanInterventions = boundedInt(input.humanInterventions, "humanInterventions");
  }
  const transitionFrom = trimBounded(input.transitionFrom, "transitionFrom", 128);
  if (transitionFrom !== undefined) record.transitionFrom = transitionFrom;
  const transitionOutcome = trimBounded(input.transitionOutcome, "transitionOutcome", 64);
  if (transitionOutcome !== undefined) record.transitionOutcome = transitionOutcome;
  if (input.eventSequence !== undefined && input.eventSequence !== null) {
    record.eventSequence = boundedInt(input.eventSequence, "eventSequence");
  }
  if (providerMetadata !== undefined) {
    record.providerMetadata = providerMetadata;
  }

  return record;
}

export interface RoutingComparison {
  behavioralSha256: string;
  runs: number;
  verifiedCompletions: number;
  blocked: number;
  failed: number;
  reworkRate: number;
  totalCostUsd: number | null;
  missingCostRuns: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalHumanInterventions: number;
}

/** Aggregate comparable outcome metrics for one behavioral configuration.
 * Purely metadata-driven: no raw prompt or reply bodies are read. */
export function compareRoutingRecords(records: RoutingRecord[]): RoutingComparison {
  if (records.length === 0) {
    throw new Error("compareRoutingRecords requires at least one record");
  }
  const behavioralSha256 = records[0]!.behavioralSha256;
  for (const record of records) {
    if (record.behavioralSha256 !== behavioralSha256) {
      throw new Error("compareRoutingRecords requires records with identical behavioral hashes");
    }
  }
  const settled = records.filter((record) => record.finalOutcome !== undefined && record.finalOutcome !== "pending");
  const accepted = settled.filter((record) => record.finalOutcome === "accepted").length;
  const blocked = settled.filter((record) => record.finalOutcome === "blocked").length;
  const failed = settled.filter((record) => record.finalOutcome === "failed").length;
  const reworked = records.filter((record) => record.retries > 0 || record.transitions > 0).length;
  const missingCostRuns = records.filter((record) => typeof record.costUsd !== "number" || !Number.isFinite(record.costUsd)).length;
  const summedCost = records.reduce((sum, record) => sum + (typeof record.costUsd === "number" && Number.isFinite(record.costUsd) ? record.costUsd : 0), 0);
  return {
    behavioralSha256,
    runs: records.length,
    verifiedCompletions: accepted,
    blocked,
    failed,
    reworkRate: records.length === 0 ? 0 : Math.round((reworked / records.length) * 100) / 100,
    totalCostUsd: missingCostRuns > 0 ? null : Math.round(summedCost * 10_000) / 10_000,
    missingCostRuns,
    totalTokensIn: records.reduce((sum, record) => sum + (record.tokensIn ?? 0), 0),
    totalTokensOut: records.reduce((sum, record) => sum + (record.tokensOut ?? 0), 0),
    totalHumanInterventions: records.reduce((sum, record) => sum + record.humanInterventions, 0),
  };
}

/** Group routing records by behavioral configuration for champion/challenger
 * comparisons. */
export function groupByBehavior(records: RoutingRecord[]): Map<string, RoutingRecord[]> {
  const groups = new Map<string, RoutingRecord[]>();
  for (const record of records) {
    const bucket = groups.get(record.behavioralSha256) ?? [];
    bucket.push(record);
    groups.set(record.behavioralSha256, bucket);
  }
  return groups;
}

export const ROUTING_REPORT_SCHEMA = "kxmd.routing-report.v1" as const;

export function isQuotaExhausted(record: RoutingRecord | RoutingRecordV2): boolean {
  if ("providerMetadata" in record && record.providerMetadata) {
    const meta = record.providerMetadata;
    if (meta.failureClass === "quota" || meta.errorCode === "provider_quota" || meta.stopReason === "quota_exhausted" || meta.quotaExhausted === true || meta.quota_exhausted === true) {
      return true;
    }
    for (const [key, val] of Object.entries(meta)) {
      if (/quota/i.test(key) && val === true) return true;
      if (typeof val === "string" && /\b(quota reached|quota exceeded|rate limit(?:ed)?|too many requests|resource exhausted|http 429|quota_exhausted)\b/i.test(val)) {
        return true;
      }
    }
  }
  if (record.finalOutcome === "quota" || record.finalOutcome === "quota_exhausted") return true;
  return false;
}

function computePercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = p * (sorted.length - 1);
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return Math.round(sorted[base]! + rest * (sorted[base + 1]! - sorted[base]!));
  }
  return sorted[base]!;
}

export interface RoutingReportRow {
  harness: string;
  model: string;
  thinking: string;
  role: string;
  /** `terse`, `default`, or `unset` for records written before the field existed. */
  outputStyle: string;
  attempts: number;
  medianTokensOut: number | null;
  verifyPassRate: number;
  reworkRate: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  medianContextTokens: number | null;
  meteredCostUsd: number;
  costPerAcceptedUsd: number | null;
  unmeteredAttempts: number;
  unknownCostAttempts: number;
  quotaExhaustedAttempts: number;
  flagged: boolean;
  equivalentListCostUsd?: number | null | undefined;
}

export interface RoutingReport {
  schema: typeof ROUTING_REPORT_SCHEMA;
  generatedAt: string;
  totalAttempts: number;
  rows: RoutingReportRow[];
  /** Present when the caller supplied at least one route switch. */
  routeSwitches?: RouteSwitchRecord[] | undefined;
  /** Present when the caller asked for `--by-stage`. */
  loopValue?: RoutingLoopValue | undefined;
}

/** One `step.transitioned` edge, or the same shape read from a JSONL event log. */
export interface RoutingStageTransition {
  runId: string;
  fromStage: string;
  /** Absent when the transition ends the run. */
  toStage?: string | undefined;
  outcome: string;
  sequence: number;
  /** Terminal status when the transition ends the run. */
  terminalStatus?: string | undefined;
}

/** Last observed run status, used to tell a finished run from one still open. */
export interface RoutingRunTerminal {
  runId: string;
  status: string;
  sequence: number;
}

export interface RoutingLoopValueRow {
  kind: "stage" | "edge";
  /** Stage id, `from->to`, or `unknown` when the edge was not recorded. */
  id: string;
  fromStage: string;
  /** Set on an edge, and on a stage row whose rework transitions share one target. */
  toStage?: string | undefined;
  transitions: number;
  /** Passes / transitions when every transition has a known verify outcome. Otherwise null. */
  verifyPassFraction: number | null;
  verifyPassCount: number;
  verifyUnknownCount: number;
  /** Median added latency of the next attempt, in milliseconds. Null when none was recorded. */
  medianAddedLatencyMs: number | null;
  /** Sum of metered next-attempt cost. Null when any next attempt lacks a metered cost. */
  addedCostUsd: number | null;
  missingCostCount: number;
}

export interface RoutingLoopValue {
  stages: RoutingLoopValueRow[];
  edges: RoutingLoopValueRow[];
}

export interface GenerateRoutingReportOptions {
  catalog?: PriceCatalog | undefined;
  includeEquivalentListCost?: boolean | undefined;
  halfLifeDays?: number | undefined;
  now?: () => string;
  routeSwitches?: readonly RouteSwitchRecord[] | undefined;
  /** Add per-stage and rework-edge loop value. Off leaves `loopValue` unset. */
  byStage?: boolean | undefined;
  stageTransitions?: readonly RoutingStageTransition[] | undefined;
  runTerminals?: readonly RoutingRunTerminal[] | undefined;
}

/**
 * Calculates exponential decay weight for historical telemetry (Decision Q14).
 * Weight w = 2^(-delta_t / halfLifeDays).
 */
export function computeDecayedWeight(
  recordedAt: string | number,
  halfLifeDays: number = 14,
  now: number = Date.now(),
): number {
  const ts = typeof recordedAt === "number" ? recordedAt : Date.parse(recordedAt);
  if (!Number.isFinite(ts)) return 1.0;
  const deltaMs = Math.max(0, now - ts);
  const halfLifeMs = halfLifeDays * 24 * 60 * 60 * 1000;
  return Math.pow(2, -deltaMs / halfLifeMs);
}

export interface RouteCircuitStatus {
  status: "healthy" | "demoted" | "quarantined";
  consecutiveFailures: number;
  penaltyMultiplier: number;
  reason?: string | undefined;
}

/**
 * Evaluates route health against the circuit breaker policy (Decision Q13).
 * Detects failure streaks in the observation window and applies soft demotion or quarantine.
 */
export function evaluateCircuitBreaker(
  records: Array<RoutingRecord | RoutingRecordV2>,
  route: { harness: string; model: string },
  config?: {
    mode?: "soft_demotion" | "quarantine" | undefined;
    failureThreshold?: number | undefined;
    windowSeconds?: number | undefined;
    penaltyMultiplier?: number | undefined;
  },
  now: number = Date.now(),
): RouteCircuitStatus {
  const mode = config?.mode ?? "soft_demotion";
  const failureThreshold = config?.failureThreshold ?? 3;
  const windowSeconds = config?.windowSeconds ?? 3600;
  const penaltyMultiplier = config?.penaltyMultiplier ?? 5.0;
  const windowMs = windowSeconds * 1000;

  const matching = records.filter((r) => {
    const isV2 = r.schema === ROUTING_RECORD_V2_SCHEMA;
    const harness = isV2 ? (r as RoutingRecordV2).harness : (r.providerMetadata?.harness as string | undefined);
    const model = isV2
      ? ((r as RoutingRecordV2).effectiveModel || (r as RoutingRecordV2).requestedModel)
      : (r.effectiveModel || r.requestedModel);
    if (harness !== route.harness || model !== route.model) return false;

    const recAt = (r as any).recordedAt;
    const ts = typeof recAt === "string" ? Date.parse(recAt) : 0;
    return ts >= (now - windowMs);
  });

  matching.sort((a, b) => {
    const ta = typeof (a as any).recordedAt === "string" ? Date.parse((a as any).recordedAt) : 0;
    const tb = typeof (b as any).recordedAt === "string" ? Date.parse((b as any).recordedAt) : 0;
    return tb - ta;
  });

  let consecutiveFailures = 0;
  for (const r of matching) {
    const passed = r.verifierOutcome === "passed" || r.finalOutcome === "accepted" || r.finalOutcome === "completed";
    if (passed && (r.retries ?? 0) === 0) {
      break;
    }
    consecutiveFailures++;
  }

  if (consecutiveFailures >= failureThreshold) {
    if (mode === "quarantine") {
      return {
        status: "quarantined",
        consecutiveFailures,
        penaltyMultiplier,
        reason: `Route quarantined after ${consecutiveFailures} consecutive failures within ${windowSeconds}s`,
      };
    }
    return {
      status: "demoted",
      consecutiveFailures,
      penaltyMultiplier,
      reason: `Route demoted with ${penaltyMultiplier}x penalty after ${consecutiveFailures} consecutive failures`,
    };
  }

  return {
    status: "healthy",
    consecutiveFailures,
    penaltyMultiplier: 1.0,
  };
}

const VERIFY_STAGE_ID = "verify";

/**
 * Latest `step.transitioned` into `stepId`. The engine stamps that edge onto
 * the routing record it is about to write. The scan does not choose a
 * transition or change a budget.
 */
export function transitionLinkFromPayloads(
  events: ReadonlyArray<{ eventType: string; payload?: { fromStepId?: unknown; toStepId?: unknown; outcome?: unknown } | undefined }>,
  stepId: string,
): { transitionFrom: string; transitionOutcome: string } | undefined {
  let found: { transitionFrom: string; transitionOutcome: string } | undefined;
  for (const event of events) {
    if (event.eventType !== "step.transitioned" || !event.payload) continue;
    const { fromStepId, toStepId, outcome } = event.payload;
    if (toStepId !== stepId || typeof fromStepId !== "string" || typeof outcome !== "string") continue;
    const from = fromStepId.trim();
    const selected = outcome.trim();
    if (!from || !selected) continue;
    found = { transitionFrom: from, transitionOutcome: selected };
  }
  return found;
}

interface LoopAttempt {
  runId: string;
  stage: string;
  order: number;
  index: number;
  retries: number;
  latencyMs: number | null;
  costUsd: number | null;
  costMissing: boolean;
  transitionFrom?: string;
  transitionOutcome?: string;
  verifierOutcome?: string;
  finalOutcome?: string;
  /** True when `eventSequence` places the attempt on the event-log timeline. */
  joinable: boolean;
}

interface MeasuredLoop {
  fromStage: string;
  toStage: string;
  latencyMs: number | null;
  costUsd: number | null;
  costMissing: boolean;
  verify: "pass" | "fail" | "unknown";
}

function recordStageId(record: RoutingRecord | RoutingRecordV2): string {
  const stage = record.schema === ROUTING_RECORD_V2_SCHEMA
    ? (record as RoutingRecordV2).stepId
    : record.stageId;
  const trimmed = stage?.trim();
  return trimmed ? trimmed : "unknown";
}

function recordRunId(record: RoutingRecord | RoutingRecordV2): string {
  const runId = record.schema === ROUTING_RECORD_V2_SCHEMA
    ? (record as RoutingRecordV2).runId
    : record.workflowRunId;
  return runId?.trim() ?? "";
}

function attemptLatency(record: RoutingRecord | RoutingRecordV2): number | null {
  if (record.schema === ROUTING_RECORD_V2_SCHEMA) {
    const latency = (record as RoutingRecordV2).latencyMs;
    return typeof latency === "number" && Number.isFinite(latency) && latency >= 0 ? latency : null;
  }
  const latency = record.providerMetadata?.latencyMs;
  return typeof latency === "number" && Number.isFinite(latency) && latency >= 0 ? latency : null;
}

function attemptCost(record: RoutingRecord | RoutingRecordV2): { costUsd: number | null; costMissing: boolean } {
  if (record.schema === ROUTING_RECORD_V2_SCHEMA) {
    const v2 = record as RoutingRecordV2;
    if (v2.costBasis === "metered" && typeof v2.costUsd === "number" && Number.isFinite(v2.costUsd)) {
      return { costUsd: v2.costUsd, costMissing: false };
    }
    return { costUsd: null, costMissing: true };
  }
  if (typeof record.costUsd === "number" && Number.isFinite(record.costUsd)) {
    return { costUsd: record.costUsd, costMissing: false };
  }
  return { costUsd: null, costMissing: true };
}

function isReworkOutcome(outcome: string | undefined): boolean {
  return outcome !== undefined && outcome.length > 0 && outcome !== "passed";
}

function toLoopAttempt(record: RoutingRecord | RoutingRecordV2, index: number): LoopAttempt {
  const cost = attemptCost(record);
  const recordedAt = record.schema === ROUTING_RECORD_V2_SCHEMA ? Date.parse((record as RoutingRecordV2).recordedAt) : NaN;
  const attemptNumber = record.schema === ROUTING_RECORD_SCHEMA ? record.attempt : undefined;
  const order = typeof record.eventSequence === "number"
    ? record.eventSequence
    : Number.isFinite(recordedAt)
      ? recordedAt * 1000 + index
      : typeof attemptNumber === "number"
        ? attemptNumber * 1000 + index
        : index;
  const attempt: LoopAttempt = {
    runId: recordRunId(record),
    stage: recordStageId(record),
    order,
    index,
    retries: record.retries ?? 0,
    latencyMs: attemptLatency(record),
    costUsd: cost.costUsd,
    costMissing: cost.costMissing,
    joinable: typeof record.eventSequence === "number",
  };
  if (record.transitionFrom) attempt.transitionFrom = record.transitionFrom;
  if (record.transitionOutcome) attempt.transitionOutcome = record.transitionOutcome;
  if (record.verifierOutcome) attempt.verifierOutcome = record.verifierOutcome;
  if (typeof record.finalOutcome === "string") attempt.finalOutcome = record.finalOutcome;
  return attempt;
}

function summarizeAttemptCost(attempts: LoopAttempt[]): { latencyMs: number | null; costUsd: number | null; costMissing: boolean } {
  if (attempts.length === 0) return { latencyMs: null, costUsd: null, costMissing: true };
  let latency = 0;
  let latencyKnown = true;
  let cost = 0;
  let costMissing = false;
  for (const attempt of attempts) {
    if (attempt.latencyMs === null) latencyKnown = false;
    else latency += attempt.latencyMs;
    if (attempt.costMissing || attempt.costUsd === null) costMissing = true;
    else cost += attempt.costUsd;
  }
  return {
    latencyMs: latencyKnown ? latency : null,
    costUsd: costMissing ? null : Math.round(cost * 10_000) / 10_000,
    costMissing,
  };
}

function verifyMarkFromAttempt(attempt: LoopAttempt): { order: number; passed: boolean } | undefined {
  if (attempt.stage !== VERIFY_STAGE_ID) return undefined;
  if (attempt.verifierOutcome === "passed" || attempt.finalOutcome === "accepted" || attempt.finalOutcome === "completed") {
    return { order: attempt.order, passed: true };
  }
  if (attempt.verifierOutcome === "failed" || attempt.verifierOutcome === "warning"
    || attempt.finalOutcome === "failed" || attempt.finalOutcome === "blocked" || attempt.finalOutcome === "reworked") {
    return { order: attempt.order, passed: false };
  }
  return undefined;
}

function verifyMarkFromTransition(transition: RoutingStageTransition): { sequence: number; passed: boolean } | undefined {
  if (transition.fromStage !== VERIFY_STAGE_ID) return undefined;
  const passed = transition.outcome === "passed" || transition.terminalStatus === "completed";
  return { sequence: transition.sequence, passed };
}

function dedupeTransitions(transitions: readonly RoutingStageTransition[]): RoutingStageTransition[] {
  const seen = new Set<string>();
  const unique: RoutingStageTransition[] = [];
  for (const transition of transitions) {
    const key = `${transition.runId}\0${transition.sequence}\0${transition.fromStage}\0${transition.toStage ?? ""}\0${transition.outcome}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(transition);
  }
  return unique;
}

function measureEventLoops(
  transitions: RoutingStageTransition[],
  attempts: LoopAttempt[],
  terminal: RoutingRunTerminal | undefined,
): MeasuredLoop[] {
  const ordered = [...transitions].sort((left, right) => left.sequence - right.sequence || left.fromStage.localeCompare(right.fromStage));
  const rework = ordered.filter((transition) => transition.toStage && isReworkOutcome(transition.outcome));
  const measured: MeasuredLoop[] = [];
  for (const transition of rework) {
    const toStage = transition.toStage!;
    const nextRework = rework.find((candidate) => candidate.sequence > transition.sequence);
    const nextAny = ordered.find((candidate) => candidate.sequence > transition.sequence);
    const attemptEnd = nextAny ? nextAny.sequence : Number.POSITIVE_INFINITY;
    const verifyEnd = nextRework ? nextRework.sequence : Number.POSITIVE_INFINITY;
    const nextAttempts = attempts.filter((attempt) => attempt.joinable
      && attempt.stage === toStage
      && attempt.order > transition.sequence
      && attempt.order < attemptEnd);
    const summary = summarizeAttemptCost(nextAttempts);
    const start = nextAttempts[0]?.order ?? transition.sequence;
    if (nextAttempts.length === 0) {
      measured.push({
        fromStage: transition.fromStage,
        toStage,
        latencyMs: null,
        costUsd: null,
        costMissing: true,
        verify: "unknown",
      });
      continue;
    }
    const marks = [
      ...attempts.filter((attempt) => attempt.joinable).flatMap((attempt) => {
        const mark = verifyMarkFromAttempt(attempt);
        return mark && mark.order >= start && mark.order < verifyEnd ? [mark] : [];
      }),
      ...ordered.flatMap((candidate) => {
        const mark = verifyMarkFromTransition(candidate);
        return mark && mark.sequence > start && mark.sequence < verifyEnd ? [{ order: mark.sequence, passed: mark.passed }] : [];
      }),
    ].sort((left, right) => left.order - right.order || Number(right.passed) - Number(left.passed));
    let verify: MeasuredLoop["verify"] = "unknown";
    const earliest = marks[0];
    if (earliest) verify = earliest.passed ? "pass" : "fail";
    else if (nextRework) verify = "fail";
    else if (terminal?.status === "failed") verify = "fail";
    measured.push({
      fromStage: transition.fromStage,
      toStage,
      latencyMs: summary.latencyMs,
      costUsd: summary.costUsd,
      costMissing: summary.costMissing,
      verify,
    });
  }
  return measured;
}

function measureRecordLoops(attempts: LoopAttempt[], terminal: RoutingRunTerminal | undefined): MeasuredLoop[] {
  const linked = attempts.filter((attempt) => attempt.transitionFrom && isReworkOutcome(attempt.transitionOutcome) && attempt.stage !== "unknown");
  const clusters: LoopAttempt[][] = [];
  let current: LoopAttempt[] | undefined;
  for (const attempt of attempts) {
    const linkedAttempt = linked.find((candidate) => candidate.index === attempt.index);
    if (!linkedAttempt) {
      current = undefined;
      continue;
    }
    const previous = current?.[0];
    if (current && previous
      && previous.transitionFrom === linkedAttempt.transitionFrom
      && previous.transitionOutcome === linkedAttempt.transitionOutcome
      && previous.stage === linkedAttempt.stage
      && previous.retries === linkedAttempt.retries) {
      current.push(linkedAttempt);
    } else {
      current = [linkedAttempt];
      clusters.push(current);
    }
  }
  return clusters.map((cluster, index) => {
    const first = cluster[0]!;
    const next = clusters[index + 1];
    const verifyEnd = next ? next[0]!.order : Number.POSITIVE_INFINITY;
    const summary = summarizeAttemptCost(cluster);
    const marks = attempts
      .map((attempt) => verifyMarkFromAttempt(attempt))
      .filter((mark): mark is { order: number; passed: boolean } => mark !== undefined && mark.order >= first.order && mark.order < verifyEnd)
      .sort((left, right) => left.order - right.order);
    let verify: MeasuredLoop["verify"] = "unknown";
    const earliest = marks[0];
    if (earliest) verify = earliest.passed ? "pass" : "fail";
    else if (next) verify = "fail";
    else if (cluster.some((attempt) => attempt.finalOutcome === "failed" || attempt.finalOutcome === "blocked" || attempt.finalOutcome === "reworked")) verify = "fail";
    else if (terminal?.status === "failed") verify = "fail";
    return {
      fromStage: first.transitionFrom!,
      toStage: first.stage,
      latencyMs: summary.latencyMs,
      costUsd: summary.costUsd,
      costMissing: summary.costMissing,
      verify,
    };
  });
}

function aggregateLoops(measured: MeasuredLoop[], kind: "stage" | "edge"): RoutingLoopValueRow[] {
  const groups = new Map<string, MeasuredLoop[]>();
  for (const item of measured) {
    const id = item.fromStage === "unknown" ? "unknown" : kind === "stage" ? item.fromStage : `${item.fromStage}->${item.toStage}`;
    const bucket = groups.get(id) ?? [];
    bucket.push(item);
    groups.set(id, bucket);
  }
  const rows: RoutingLoopValueRow[] = [];
  for (const [id, items] of groups) {
    const passes = items.filter((item) => item.verify === "pass").length;
    const unknown = items.filter((item) => item.verify === "unknown").length;
    const missingCost = items.filter((item) => item.costMissing).length;
    const latencies = items.map((item) => item.latencyMs).filter((latency): latency is number => latency !== null).sort((left, right) => left - right);
    const targets = new Set(items.map((item) => item.toStage));
    const summed = items.reduce((sum, item) => sum + (item.costUsd ?? 0), 0);
    const row: RoutingLoopValueRow = {
      kind,
      id,
      fromStage: items[0]!.fromStage,
      transitions: items.length,
      verifyPassFraction: unknown === 0 ? Math.round((passes / items.length) * 1000) / 1000 : null,
      verifyPassCount: passes,
      verifyUnknownCount: unknown,
      medianAddedLatencyMs: latencies.length > 0 ? computePercentile(latencies, 0.5) : null,
      addedCostUsd: missingCost === 0 ? Math.round(summed * 10_000) / 10_000 : null,
      missingCostCount: missingCost,
    };
    if (targets.size === 1) row.toStage = items[0]!.toStage;
    rows.push(row);
  }
  rows.sort((left, right) => {
    if (left.id === "unknown") return 1;
    if (right.id === "unknown") return -1;
    return left.id.localeCompare(right.id);
  });
  return rows;
}

/**
 * Per-stage and rework-edge value of looping back to an earlier stage.
 * A rework edge is a transition onto a stage whose outcome is not `passed`.
 * The next attempt reached verify-pass when a later `verify` outcome is
 * `passed` before the next rework. Older records with no edge stay `unknown`.
 */
export function buildLoopValue(
  records: Array<RoutingRecord | RoutingRecordV2>,
  stageTransitions: readonly RoutingStageTransition[] = [],
  runTerminals: readonly RoutingRunTerminal[] = [],
): RoutingLoopValue {
  const attempts = records.map((record, index) => toLoopAttempt(record, index));
  const transitions = dedupeTransitions(stageTransitions);
  const terminals = new Map<string, RoutingRunTerminal>();
  for (const terminal of runTerminals) {
    const previous = terminals.get(terminal.runId);
    if (!previous || terminal.sequence >= previous.sequence) terminals.set(terminal.runId, terminal);
  }
  const byRun = new Map<string, LoopAttempt[]>();
  for (const attempt of attempts) {
    const key = attempt.runId || `unscoped:${attempt.index}`;
    const bucket = byRun.get(key) ?? [];
    bucket.push(attempt);
    byRun.set(key, bucket);
  }
  for (const bucket of byRun.values()) bucket.sort((left, right) => left.order - right.order || left.index - right.index);
  const transitionsByRun = new Map<string, RoutingStageTransition[]>();
  for (const transition of transitions) {
    const bucket = transitionsByRun.get(transition.runId) ?? [];
    bucket.push(transition);
    transitionsByRun.set(transition.runId, bucket);
  }

  const measured: MeasuredLoop[] = [];
  const runs = new Set<string>([...byRun.keys(), ...transitionsByRun.keys()]);
  for (const runId of runs) {
    const runAttempts = byRun.get(runId) ?? [];
    const runTransitions = transitionsByRun.get(runId) ?? [];
    if (runTransitions.length > 0) {
      measured.push(...measureEventLoops(runTransitions, runAttempts, terminals.get(runId)));
      continue;
    }
    const linked = measureRecordLoops(runAttempts, terminals.get(runId));
    measured.push(...linked);
    if (linked.length > 0) continue;
    for (const attempt of runAttempts) {
      const record = records[attempt.index]!;
      const unlinked = !record.transitionFrom
        && (record.finalOutcome === "reworked" || (record.transitions ?? 0) > 0);
      if (!unlinked) continue;
      measured.push({
        fromStage: "unknown",
        toStage: "unknown",
        latencyMs: null,
        costUsd: null,
        costMissing: true,
        verify: "unknown",
      });
    }
  }
  return { stages: aggregateLoops(measured, "stage"), edges: aggregateLoops(measured, "edge") };
}

export function generateRoutingReport(
  records: Array<RoutingRecord | RoutingRecordV2>,
  options: GenerateRoutingReportOptions = {},
): RoutingReport {
  const generatedAt = options.now ? options.now() : new Date().toISOString();
  const routeSwitches = options.routeSwitches?.filter((item) => item.from && item.to) ?? [];
  const loopValue = options.byStage
    ? buildLoopValue(records, options.stageTransitions ?? [], options.runTerminals ?? [])
    : undefined;
  if (records.length === 0) {
    return {
      schema: ROUTING_REPORT_SCHEMA,
      generatedAt,
      totalAttempts: 0,
      rows: [],
      ...(routeSwitches.length > 0 ? { routeSwitches: [...routeSwitches] } : {}),
      ...(loopValue ? { loopValue } : {}),
    };
  }

  // Group by (harness, model, thinking, role, outputStyle) so terse and default
  // tokensOut stay in separate rows. Records from before the field are "unset".
  const groups = new Map<string, Array<RoutingRecord | RoutingRecordV2>>();
  for (const record of records) {
    const isV2 = record.schema === ROUTING_RECORD_V2_SCHEMA;
    const harness = (isV2 ? (record as RoutingRecordV2).harness : (record.providerMetadata?.harness as string | undefined)) || "unknown";
    const model = (isV2 ? ((record as RoutingRecordV2).effectiveModel || (record as RoutingRecordV2).requestedModel) : (record.effectiveModel || record.requestedModel)) || "unknown";
    const thinking = (isV2 ? (record as RoutingRecordV2).thinking : record.reasoningEffort) || "none";
    const role = (record as any).role || record.agentRole || "unknown";
    const outputStyle = isV2 && ((record as RoutingRecordV2).outputStyle === "terse" || (record as RoutingRecordV2).outputStyle === "default")
      ? (record as RoutingRecordV2).outputStyle!
      : "unset";

    const key = `${harness}\0${model}\0${thinking}\0${role}\0${outputStyle}`;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = [];
      groups.set(key, bucket);
    }
    bucket.push(record);
  }

  const rows: RoutingReportRow[] = [];

  for (const [key, groupRecords] of groups.entries()) {
    const [harness, model, thinking, role, outputStyle] = key.split("\0") as [string, string, string, string, string];
    const attempts = groupRecords.length;

    let verifyPassedCount = 0;
    let reworkCount = 0;
    let acceptedCount = 0;
    let meteredCostTotal = 0;
    let unmeteredAttempts = 0;
    let unknownCostAttempts = 0;
    let quotaExhaustedAttempts = 0;

    const latencies: number[] = [];
    const contextVals: number[] = [];
    const tokensOutVals: number[] = [];

    for (const r of groupRecords) {
      const isV2 = r.schema === ROUTING_RECORD_V2_SCHEMA;
      const v2 = isV2 ? (r as RoutingRecordV2) : undefined;

      // Verification pass
      if (r.verifierOutcome === "passed" || (!r.verifierOutcome && r.finalOutcome === "accepted")) {
        verifyPassedCount++;
      }

      // Rework: back-edge re-entries only
      if ((r.transitions ?? 0) > 0) {
        reworkCount++;
      }

      // Accepted attempts
      if (r.finalOutcome === "accepted" || r.verifierOutcome === "passed") {
        acceptedCount++;
      }

      // Cost basis
      const costBasis = v2 ? v2.costBasis : (typeof r.costUsd === "number" ? "metered" : "unknown");
      if (costBasis === "metered") {
        if (typeof r.costUsd === "number" && Number.isFinite(r.costUsd)) {
          meteredCostTotal += r.costUsd;
        }
      } else if (costBasis === "unmetered") {
        unmeteredAttempts++;
      } else {
        unknownCostAttempts++;
      }

      // Quota exhausted
      if (isQuotaExhausted(r)) {
        quotaExhaustedAttempts++;
      }

      // Latencies
      const lat = v2 ? v2.latencyMs : (typeof r.providerMetadata?.latencyMs === "number" ? (r.providerMetadata.latencyMs as number) : undefined);
      if (typeof lat === "number" && Number.isFinite(lat) && lat >= 0) {
        latencies.push(lat);
      }

      // Context tokens
      const ctx = v2 ? (v2.contextTokens ?? v2.tokensIn) : (r.tokensIn);
      if (typeof ctx === "number" && Number.isFinite(ctx) && ctx >= 0) {
        contextVals.push(ctx);
      }
      if (typeof r.tokensOut === "number" && Number.isFinite(r.tokensOut) && r.tokensOut >= 0) {
        tokensOutVals.push(r.tokensOut);
      }
    }

    const verifyPassRate = attempts > 0 ? Math.round((verifyPassedCount / attempts) * 1000) / 1000 : 0;
    const reworkRate = attempts > 0 ? Math.round((reworkCount / attempts) * 1000) / 1000 : 0;

    latencies.sort((a, b) => a - b);
    const latencyP50Ms = computePercentile(latencies, 0.50);
    const latencyP95Ms = computePercentile(latencies, 0.95);

    contextVals.sort((a, b) => a - b);
    let medianContextTokens: number | null = null;
    if (contextVals.length > 0) {
      const mid = Math.floor(contextVals.length / 2);
      medianContextTokens = contextVals.length % 2 !== 0
        ? contextVals[mid]!
        : Math.round((contextVals[mid - 1]! + contextVals[mid]!) / 2);
    }
    tokensOutVals.sort((a, b) => a - b);
    let medianTokensOut: number | null = null;
    if (tokensOutVals.length > 0) {
      const mid = Math.floor(tokensOutVals.length / 2);
      medianTokensOut = tokensOutVals.length % 2 !== 0
        ? tokensOutVals[mid]!
        : Math.round((tokensOutVals[mid - 1]! + tokensOutVals[mid]!) / 2);
    }

    const meteredCostUsd = Math.round(meteredCostTotal * 10_000) / 10_000;
    const costPerAcceptedUsd = acceptedCount > 0
      ? (unknownCostAttempts > 0
          ? null
          : (meteredCostUsd > 0 || unmeteredAttempts > 0
              ? Math.round((meteredCostUsd / acceptedCount) * 10_000) / 10_000
              : 0))
      : null;

    const flagged = unknownCostAttempts > 0;

    let equivalentListCostUsd: number | null | undefined = undefined;
    if (options.includeEquivalentListCost) {
      let equivTotal = 0;
      let calculatedAll = true;
      for (const r of groupRecords) {
        const isV2 = r.schema === ROUTING_RECORD_V2_SCHEMA;
        const v2 = isV2 ? (r as RoutingRecordV2) : undefined;
        const costBasis = v2 ? v2.costBasis : (typeof r.costUsd === "number" ? "metered" : "unknown");
        if (costBasis === "metered" && typeof r.costUsd === "number") {
          equivTotal += r.costUsd;
        } else if (typeof r.providerMetadata?.listCostUsd === "number" && Number.isFinite(r.providerMetadata.listCostUsd)) {
          equivTotal += r.providerMetadata.listCostUsd;
        } else if (options.catalog) {
          const calc = calculateModelCost(options.catalog, {
            model,
            ...(v2?.provider ? { provider: v2.provider } : {}),
            tokensIn: r.tokensIn ?? null,
            tokensOut: r.tokensOut ?? null,
            cacheReadTokens: r.cacheReadTokens ?? null,
            cacheWriteTokens: v2?.cacheWriteTokens ?? null,
            contextTokens: v2?.contextTokens ?? null,
          });
          if (calc) {
            equivTotal += calc.costUsd;
          } else {
            calculatedAll = false;
          }
        } else {
          calculatedAll = false;
        }
      }
      equivalentListCostUsd = calculatedAll ? Math.round(equivTotal * 10_000) / 10_000 : null;
    }

    rows.push({
      harness,
      model,
      thinking,
      role,
      outputStyle,
      attempts,
      medianTokensOut,
      verifyPassRate,
      reworkRate,
      latencyP50Ms,
      latencyP95Ms,
      medianContextTokens,
      meteredCostUsd,
      costPerAcceptedUsd,
      unmeteredAttempts,
      unknownCostAttempts,
      quotaExhaustedAttempts,
      flagged,
      ...(options.includeEquivalentListCost ? { equivalentListCostUsd } : {}),
    });
  }

  // Sort quality then cost; unknown is never ranked cheapest
  rows.sort((a, b) => {
    // 1. Quality: higher verifyPassRate is better
    if (a.verifyPassRate !== b.verifyPassRate) {
      return b.verifyPassRate - a.verifyPassRate;
    }
    // Lower reworkRate is better
    if (a.reworkRate !== b.reworkRate) {
      return a.reworkRate - b.reworkRate;
    }

    // 2. Cost: unknown is never ranked cheapest. Any unknown-cost attempt leaves the
    // route's cost unknown (unmetered or metered attempts beside it do not price it).
    const aCostUnknown = a.unknownCostAttempts > 0;
    const bCostUnknown = b.unknownCostAttempts > 0;
    if (aCostUnknown && !bCostUnknown) return 1;
    if (!aCostUnknown && bCostUnknown) return -1;

    if (a.costPerAcceptedUsd !== null && b.costPerAcceptedUsd !== null) {
      if (a.costPerAcceptedUsd !== b.costPerAcceptedUsd) {
        return a.costPerAcceptedUsd - b.costPerAcceptedUsd;
      }
    } else if (a.costPerAcceptedUsd !== null) {
      return -1;
    } else if (b.costPerAcceptedUsd !== null) {
      return 1;
    }

    if (a.meteredCostUsd !== b.meteredCostUsd) {
      return a.meteredCostUsd - b.meteredCostUsd;
    }

    // 3. Tiebreakers
    if (a.attempts !== b.attempts) {
      return b.attempts - a.attempts;
    }
    const cmpH = a.harness.localeCompare(b.harness);
    if (cmpH !== 0) return cmpH;
    const cmpM = a.model.localeCompare(b.model);
    if (cmpM !== 0) return cmpM;
    const cmpR = a.role.localeCompare(b.role);
    if (cmpR !== 0) return cmpR;
    return a.outputStyle.localeCompare(b.outputStyle);
  });

  return {
    schema: ROUTING_REPORT_SCHEMA,
    generatedAt,
    totalAttempts: records.length,
    rows,
    ...(routeSwitches.length > 0 ? { routeSwitches: [...routeSwitches] } : {}),
    ...(loopValue ? { loopValue } : {}),
  };
}

function formatLoopFraction(value: number | null): string {
  if (value === null) return "-";
  return `${(value * 100).toFixed(1)}%`;
}

function formatAddedCost(value: number | null): string {
  if (value === null) return "-";
  return `$${value.toFixed(4)}`;
}

function formatLoopTable(rows: RoutingLoopValueRow[], label: string): string {
  const idWidth = Math.max(label.length, 12, ...rows.map((row) => row.id.length));
  const header = [
    label.padEnd(idWidth),
    "Trans".padStart(6),
    "NextPass".padStart(9),
    "Med(ms)".padStart(8),
    "Added($)".padStart(11),
  ].join(" ");
  const lines = [header];
  for (const row of rows) {
    lines.push([
      row.id.padEnd(idWidth),
      String(row.transitions).padStart(6),
      formatLoopFraction(row.verifyPassFraction).padStart(9),
      (row.medianAddedLatencyMs === null ? "-" : String(row.medianAddedLatencyMs)).padStart(8),
      formatAddedCost(row.addedCostUsd).padStart(11),
    ].join(" "));
  }
  return lines.join("\n");
}

function formatLoopValue(loop: RoutingLoopValue): string[] {
  if (loop.stages.length === 0 && loop.edges.length === 0) {
    return ["", "Loop value by stage", "no rework transitions recorded"];
  }
  return [
    "",
    "Loop value by stage",
    formatLoopTable(loop.stages, "Stage"),
    "",
    "Loop value by rework edge",
    formatLoopTable(loop.edges, "Edge"),
    "NextPass is the share of transitions whose next attempt reached a verify pass before the next rework. It is - when any transition in the row has no verify outcome. Added($) is - when any next attempt lacks a metered cost. unknown means the record showed rework and carried no edge.",
  ];
}

export function formatRoutingReport(
  report: RoutingReport,
  options: { equivalentListCost?: boolean } = {},
): string {
  if (report.rows.length === 0 && (!report.routeSwitches || report.routeSwitches.length === 0)) {
    const lines = ["no routing records to report"];
    if (report.loopValue) lines.push(...formatLoopValue(report.loopValue));
    return lines.join("\n");
  }
  if (report.rows.length === 0) {
    const lines = ["no routing records to report"];
    if (report.loopValue) lines.push(...formatLoopValue(report.loopValue));
    lines.push("", `Route switches (${report.routeSwitches!.length})`);
    for (const item of report.routeSwitches!) {
      const effort = item.effort ? ` effort ${item.effort}` : "";
      lines.push(`  ${item.from} -> ${item.to} (${item.reason}${effort}) step ${item.stepId}`);
    }
    return lines.join("\n");
  }

  const showListCost = Boolean(options.equivalentListCost);
  const headers = [
    "Harness".padEnd(10),
    "Model".padEnd(24),
    "Effort".padEnd(8),
    "Role".padEnd(14),
    "Style".padEnd(7),
    "Att".padStart(4),
    "Pass%".padStart(7),
    "Rwk%".padStart(6),
    "p50(ms)".padStart(8),
    "p95(ms)".padStart(8),
    "CtxTok".padStart(8),
    "OutTok".padStart(8),
    "Metered($)".padStart(11),
    "$/Acc".padStart(9),
    "Unm".padStart(4),
    "Unk".padStart(5),
    "Quota".padStart(6),
    ...(showListCost ? ["ListEquiv($)".padStart(13)] : []),
  ].join(" ");

  const lines: string[] = [
    `Routing Telemetry Report (${report.totalAttempts} attempt(s) across ${report.rows.length} route(s), quality-first ranking)`,
    headers,
  ];

  for (const row of report.rows) {
    const passPct = `${(row.verifyPassRate * 100).toFixed(1)}%`;
    const rwkPct = `${(row.reworkRate * 100).toFixed(1)}%`;
    const p50 = `${row.latencyP50Ms}`;
    const p95 = `${row.latencyP95Ms}`;
    const ctx = row.medianContextTokens !== null ? `${row.medianContextTokens}` : "-";
    const outTok = row.medianTokensOut !== null ? `${row.medianTokensOut}` : "-";
    const metered = `$${row.meteredCostUsd.toFixed(4)}`;
    const perAcc = row.costPerAcceptedUsd !== null ? `$${row.costPerAcceptedUsd.toFixed(4)}` : "-";
    const unkText = `${row.unknownCostAttempts}${row.flagged ? "*" : ""}`;

    const cells = [
      row.harness.padEnd(10),
      (row.model.length > 24 ? `${row.model.slice(0, 21)}...` : row.model).padEnd(24),
      row.thinking.padEnd(8),
      (row.role.length > 14 ? `${row.role.slice(0, 11)}...` : row.role).padEnd(14),
      (row.outputStyle.length > 7 ? `${row.outputStyle.slice(0, 6)}.` : row.outputStyle).padEnd(7),
      String(row.attempts).padStart(4),
      passPct.padStart(7),
      rwkPct.padStart(6),
      p50.padStart(8),
      p95.padStart(8),
      ctx.padStart(8),
      outTok.padStart(8),
      metered.padStart(11),
      perAcc.padStart(9),
      String(row.unmeteredAttempts).padStart(4),
      unkText.padStart(5),
      String(row.quotaExhaustedAttempts).padStart(6),
      ...(showListCost ? [(row.equivalentListCostUsd !== undefined && row.equivalentListCostUsd !== null ? `$${row.equivalentListCostUsd.toFixed(4)}` : "-").padStart(13)] : []),
    ];
    lines.push(cells.join(" "));
  }

  if (report.rows.some((r) => r.flagged)) {
    lines.push("* = unknown-cost attempts present (never ranked cheapest)");
  }
  if (report.loopValue) lines.push(...formatLoopValue(report.loopValue));
  if (report.routeSwitches && report.routeSwitches.length > 0) {
    lines.push("");
    lines.push(`Route switches (${report.routeSwitches.length})`);
    for (const item of report.routeSwitches) {
      const effort = item.effort ? ` effort ${item.effort}` : "";
      lines.push(`  ${item.from} -> ${item.to} (${item.reason}${effort}) step ${item.stepId}`);
    }
  }

  return lines.join("\n");
}
