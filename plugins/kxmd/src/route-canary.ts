import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import type { KxmdProducerResult } from "./engine.ts";
import { oneShotWriterArgs } from "./harness.ts";
import { createKxmdOneShotProducer, type KxmdOneShotProducerOptions, type KxmdOneShotSpawn } from "./oneshot-producer.ts";
import { redactSecrets } from "./redact.ts";
import { applyAuthoringWitness, captureWorktreeWitness } from "./worktree-witness.ts";

export const ROUTE_CANARY_SCHEMA = "kxmd.route-canary.v1" as const;

/** Evidence written for one live tool-call canary. The nonce stays out of this file. */
export interface RouteCanaryEvidence {
  schema: typeof ROUTE_CANARY_SCHEMA;
  route: string;
  model: string;
  harness: string;
  timestamp: string;
  result: "pass" | "fail";
  reason: string;
}

export interface RouteCanaryReport {
  ok: boolean;
  exitCode: number;
  selector: string;
  reason: string;
  error?: string;
  route?: string;
  model?: string;
  harness?: string;
  result?: "pass" | "fail";
  evidencePath?: string;
  timestamp?: string;
  authoringWitness?: string;
}

export interface RouteCanaryRequest {
  projectRoot: string;
  selector: string;
  env?: NodeJS.ProcessEnv;
  spawnProcess?: KxmdOneShotSpawn;
  probeHarness?: KxmdOneShotProducerOptions["probeHarness"];
  now?: () => Date;
}

interface ResolvedRoute {
  route: string;
  model: string;
  harness: string;
  provider: string;
  requestedModel: string;
  aliases: readonly string[];
}

const CANARY_TIMEOUT_MS = 120_000;
const CANARY_FILE = "canary.txt";

function publicText(value: string, nonce: string): string {
  const hidden = nonce ? value.split(nonce).join("[nonce]") : value;
  return redactSecrets(hidden).slice(0, 400);
}

function safeToken(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return (cleaned || "route").slice(0, 80);
}

function nonceEquals(text: string, nonce: string): boolean {
  const body = text.endsWith("\r\n") ? text.slice(0, -2) : text.endsWith("\n") ? text.slice(0, -1) : text;
  return body === nonce;
}

function readCanary(dir: string, nonce: string): { present: boolean; matches: boolean } {
  const path = join(dir, CANARY_FILE);
  if (!existsSync(path)) return { present: false, matches: false };
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) return { present: true, matches: false };
  return { present: true, matches: nonceEquals(readFileSync(path, "utf8"), nonce) };
}

function canaryPrompt(nonce: string): string {
  return [
    "Create a file named canary.txt in the current working directory.",
    "Use your edit tool to write the file. A reply that only describes the file is a failure.",
    "The file body must be exactly the nonce on the next line and no other characters. One trailing newline is acceptable.",
    `Nonce: ${nonce}`,
    "After writing, read canary.txt and confirm the nonce matches.",
  ].join("\n");
}

function writeEvidence(projectRoot: string, route: string, record: RouteCanaryEvidence, now: Date): string {
  const dir = join(projectRoot, "plans", "evidence");
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, "");
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const path = join(dir, `route-canary-${safeToken(route)}-${stamp}-${randomBytes(3).toString("hex")}.json`);
    try {
      writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      return path;
    } catch (error) {
      lastError = error;
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("canary_evidence_unwritten");
}

function loadRoutes(projectRoot: string): { resolved: ResolvedRoute[]; incomplete: string[] } {
  const dir = join(projectRoot, ".kxmd", "models");
  const resolved: ResolvedRoute[] = [];
  const incomplete: string[] = [];
  if (!existsSync(dir)) return { resolved, incomplete };
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".yaml") || name === "inventory.yaml") continue;
    const route = name.slice(0, -".yaml".length);
    let parsed: unknown;
    try {
      parsed = parse(readFileSync(join(dir, name), "utf8"));
    } catch {
      incomplete.push(route);
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      incomplete.push(route);
      continue;
    }
    const doc = parsed as Record<string, unknown>;
    if (doc.schema !== "kxmd.model.v2") continue;
    const id = typeof doc.id === "string" && doc.id.trim() ? doc.id.trim() : route;
    const harness = typeof doc.harness === "string" ? doc.harness.trim() : "";
    const modelField = typeof doc.model === "string" ? doc.model.trim() : "";
    const vendor = typeof doc.vendor === "string" ? doc.vendor.trim() : "";
    const aliases = Array.isArray(doc.aliases) ? doc.aliases.filter((item): item is string => typeof item === "string") : [];
    if (!harness || !modelField) {
      incomplete.push(id);
      continue;
    }
    const model = modelField.includes("/") ? modelField : vendor ? `${vendor}/${modelField}` : modelField;
    const slash = model.indexOf("/");
    resolved.push({
      route: id,
      model,
      harness,
      provider: slash > 0 ? model.slice(0, slash) : "",
      requestedModel: slash > 0 ? model.slice(slash + 1) : modelField,
      aliases,
    });
  }
  return { resolved, incomplete };
}

function resolveSelector(projectRoot: string, selector: string): { route?: ResolvedRoute; error?: string; reason: string } {
  const { resolved, incomplete } = loadRoutes(projectRoot);
  const hits = resolved.filter((route) => route.route === selector || route.model === selector || route.aliases.includes(selector));
  if (hits.length > 1) {
    return { error: "route_ambiguous", reason: `route_ambiguous: '${selector}' matches ${hits.map((hit) => hit.route).sort().join(", ")}` };
  }
  const hit = hits[0];
  if (hit) return { route: hit, reason: "" };
  if (incomplete.includes(selector)) {
    return { error: "route_incomplete", reason: `route_incomplete: '.kxmd/models/${selector}.yaml' is missing harness or model` };
  }
  return { error: "route_unresolved", reason: `route_unresolved: no model file matches '${selector}'` };
}

function fail(selector: string, error: string, reason: string): RouteCanaryReport {
  return { ok: false, exitCode: error === "route_unresolved" || error === "route_ambiguous" || error === "route_incomplete" ? 2 : 1, selector, error, reason };
}

/**
 * Spawn one route in a scratch checkout and accept it only when the authoring
 * witness sees canary.txt change to the nonce. The model's own outcome text
 * is not the pass signal.
 */
export async function runRouteCanary(input: RouteCanaryRequest): Promise<RouteCanaryReport> {
  const selector = input.selector.trim();
  const now = input.now ?? (() => new Date());
  if (!selector || /[\r\n\0]/.test(selector)) {
    return fail(selector, "route_unresolved", "route_unresolved: selector is empty");
  }
  const found = resolveSelector(input.projectRoot, selector);
  if (!found.route) return fail(selector, found.error ?? "route_unresolved", found.reason);
  const route = found.route;
  const timestamp = now().toISOString();
  const base = { selector, route: route.route, model: route.model, harness: route.harness, timestamp };

  const finish = (result: "pass" | "fail", reason: string, authoringWitness?: string): RouteCanaryReport => {
    const record: RouteCanaryEvidence = {
      schema: ROUTE_CANARY_SCHEMA,
      route: route.route,
      model: route.model,
      harness: route.harness,
      timestamp,
      result,
      reason,
    };
    try {
      const evidencePath = writeEvidence(input.projectRoot, route.route, record, now());
      return {
        ok: result === "pass",
        exitCode: result === "pass" ? 0 : 1,
        ...base,
        result,
        reason,
        evidencePath,
        ...(authoringWitness ? { authoringWitness } : {}),
      };
    } catch {
      return { ok: false, exitCode: 1, ...base, error: "canary_evidence_unwritten", result, reason };
    }
  };

  if (!oneShotWriterArgs(route.harness)) {
    return finish("fail", `writer_profile_unaudited: ${route.harness} has no audited edit profile`);
  }

  const nonce = randomBytes(16).toString("hex");
  const scratch = mkdtempSync(join(tmpdir(), "kxmd-route-canary-"));
  const checkout = join(scratch, "checkout");
  try {
    mkdirSync(checkout);
    const init = spawnSync(
      "git",
      ["-c", "init.defaultBranch=main", "-c", "gc.auto=0", "init", "--quiet", checkout],
      { encoding: "utf8", windowsHide: true, timeout: 15_000 },
    );
    if (init.error || init.status !== 0) {
      return finish("fail", "canary_scratch_unready: git init failed");
    }
    const before = captureWorktreeWitness(checkout);
    let producer: ReturnType<typeof createKxmdOneShotProducer> | undefined;
    let spawnError: string | undefined;
    let produced: KxmdProducerResult | undefined;
    try {
      producer = createKxmdOneShotProducer({
        projectRoot: checkout,
        evidenceRoot: join(scratch, "oneshot-evidence"),
        ...(input.env ? { env: input.env } : {}),
        timeoutMs: CANARY_TIMEOUT_MS,
        ...(input.spawnProcess ? { spawnProcess: input.spawnProcess } : {}),
        ...(input.probeHarness ? { probeHarness: input.probeHarness } : {}),
      });
      const controller = new AbortController();
      produced = await producer.produce({
        runId: "run_route_canary",
        stepId: "route_canary",
        stepAttempt: 1,
        assignmentId: "asg_route_canary",
        attemptId: "att_route_canary",
        agentId: "route-canary",
        capability: "route-canary",
        allowedOutcomes: ["passed", "failed"],
        signal: controller.signal,
        prompt: canaryPrompt(nonce),
        harness: route.harness,
        ...(route.provider ? { provider: route.provider } : {}),
        model: route.requestedModel,
        permission: "edit",
        timeoutMs: CANARY_TIMEOUT_MS,
      });
    } catch (error) {
      spawnError = error instanceof Error ? error.message : "canary_spawn_failed";
    } finally {
      await producer?.close();
    }
    if (spawnError || !produced) {
      return finish("fail", `canary_spawn_failed: ${publicText(spawnError ?? "unknown", nonce)}`);
    }
    const after = captureWorktreeWitness(checkout);
    const witnessed = applyAuthoringWitness(produced, { writes: true, before, after });
    const authoringWitness = typeof witnessed.providerMetadata?.authoringWitness === "string"
      ? witnessed.providerMetadata.authoringWitness
      : undefined;
    const file = readCanary(checkout, nonce);
    let reason: string;
    let result: "pass" | "fail";
    if (produced.effectUncertain) {
      result = "fail";
      reason = "canary_effect_uncertain: the spawn ended without a verified child exit";
    } else if (authoringWitness === "unwitnessed") {
      result = "fail";
      reason = "canary_unwitnessed: git could not fingerprint the scratch checkout";
    } else if (authoringWitness !== "changed") {
      result = "fail";
      reason = "canary_unchanged: the worktree did not change; printing the file is not a tool call";
    } else if (!file.present) {
      result = "fail";
      reason = "canary_missing_file: the worktree changed but canary.txt is absent";
    } else if (!file.matches) {
      result = "fail";
      reason = "canary_nonce_mismatch: canary.txt does not contain the nonce";
    } else {
      result = "pass";
      reason = "canary_passed: canary.txt matches the nonce and the worktree changed";
    }
    return finish(result, reason, authoringWitness);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
