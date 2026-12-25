import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeGitRoot } from "../helpers/git-root.ts";
import { loadKxmdProject } from "../../plugins/kxmd/src/project-config.ts";
import {
  createKxmdSimulatedProducer,
  pinKxmdCompiledPlan,
  startKxmdRun,
  stepKxmdRun,
} from "../../plugins/kxmd/src/engine.ts";
import {
  acceptKxmdRun,
  closeKxmdRuntimeContext,
  openKxmdRuntimeContext,
} from "../../plugins/kxmd/src/runtime-service.ts";
import { parseRoleFile } from "../../plugins/kxmd/src/role.ts";
import {
  generateRoutingReport,
  ROUTING_RECORD_V2_SCHEMA,
  type RoutingRecordV2,
} from "../../plugins/kxmd/src/routing.ts";
import {
  composeOneShotPrompt,
  outputStyleGuidance,
  readAgentOutputSeat,
  resolveOutputStyle,
} from "../../plugins/kxmd/src/output-style.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOME = "rtm_01JOUTPUTSTYLE00000000000";
const NODE = process.platform === "win32" ? "node" : process.execPath;
const JSON_SUFFIX = 'Return a final JSON object with an "outcome" field chosen from ["passed","failed"] and a concise "summary".';

test("terse guidance is role-specific and default keeps the historical suffix", () => {
  const writer = outputStyleGuidance("terse", "writer");
  const arch = outputStyleGuidance("terse", "reviewer-arch");
  const cli = outputStyleGuidance("terse", "reviewer-cli");
  assert.match(writer, /Do not restate the task/);
  assert.match(writer, /Do not shorten code or diffs/);
  assert.doesNotMatch(writer, /file:line/);
  assert.match(arch, /Architecture findings are bullets with file:line/);
  assert.match(arch, /Keep every required finding field/);
  assert.match(cli, /CLI and docs findings are bullets with file:line/);
  assert.match(cli, /Keep every required finding field/);
  assert.equal(outputStyleGuidance("default", "writer"), "");
  assert.equal(outputStyleGuidance("default", "reviewer-arch"), "");

  const historical = composeOneShotPrompt("Custom prompt text", ["passed", "failed"], "default", "writer");
  assert.equal(historical, `Custom prompt text\n\n${JSON_SUFFIX} Do not wrap it in Markdown. If no allowed outcome is truthful, return {"outcome":"failed"}; never infer success from an incomplete task.`);

  const terseWriter = composeOneShotPrompt("Implement it", ["passed", "failed"], "terse", "writer");
  assert.ok(terseWriter.includes(writer));
  assert.ok(terseWriter.includes(JSON_SUFFIX));
  assert.ok(terseWriter.indexOf(writer) < terseWriter.indexOf(JSON_SUFFIX));

  const omitted = composeOneShotPrompt("Implement it", ["passed", "failed"], undefined, "reviewer-cli");
  assert.ok(omitted.includes(cli));
  assert.ok(omitted.includes('["passed","failed"]'));
});

test("workflow outputStyle overrides the role, and omission is terse", () => {
  assert.equal(resolveOutputStyle(undefined, undefined), "terse");
  assert.equal(resolveOutputStyle(undefined, "default"), "default");
  assert.equal(resolveOutputStyle("default", "terse"), "default");
  assert.equal(resolveOutputStyle("terse", "default"), "terse");
});

test("a role file records outputStyle without changing its roster", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-output-style-role-"));
  try {
    const roles = join(root, ".kxmd", "roles");
    const agents = join(root, ".kxmd", "agents");
    mkdirSync(roles, { recursive: true });
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(roles, "writer.yaml"), [
      "schema: kxmd.role.v2",
      "id: writer",
      "purpose: writer",
      "permission: edit",
      "description: Primary implementation agent.",
      "outputStyle: terse",
      "roster:",
      "  - route: grok-grok-4-7",
      "    effort: medium",
      "",
    ].join("\n"));
    writeFileSync(join(agents, "implementer.yaml"), [
      "schema: kxmd.agent.v1",
      "purpose: Write.",
      "role: writer",
      "aliases:",
      "  - implementer",
      "",
    ].join("\n"));
    const role = parseRoleFile(join(roles, "writer.yaml"));
    assert.equal(role?.outputStyle, "terse");
    assert.equal(role?.roster[0]?.route, "grok-grok-4-7");
    const seat = readAgentOutputSeat(root, "implementer");
    assert.equal(seat.roleId, "writer");
    assert.equal(seat.purpose, "writer");
    assert.equal(seat.outputStyle, "terse");
    assert.equal(readAgentOutputSeat(root, "missing").outputStyle, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routing report splits tokensOut by outputStyle", () => {
  const base = {
    schema: ROUTING_RECORD_V2_SCHEMA,
    recordedAt: "2026-12-10T00:00:00.000Z",
    project: "kxmd",
    runId: "run-1",
    stepId: "write",
    assignmentId: "asg-1",
    attemptId: "att-1",
    harness: "grok",
    provider: "xai",
    requestedModel: "grok-4.7",
    effectiveModel: "grok-4.7",
    thinking: "medium",
    agentRole: "writer",
    behavioralSha256: "a".repeat(64),
    latencyMs: 100,
    costBasis: "metered" as const,
    costUsd: 0.02,
    verifierOutcome: "passed" as const,
    finalOutcome: "accepted",
    retries: 0,
  };
  const terse: RoutingRecordV2 = { ...base, outputStyle: "terse", tokensOut: 200, attemptId: "att-terse" };
  const verbose: RoutingRecordV2 = { ...base, outputStyle: "default", tokensOut: 2000, attemptId: "att-default", runId: "run-2" };
  const legacy: RoutingRecordV2 = { ...base, tokensOut: 900, attemptId: "att-old", runId: "run-0" };
  const report = generateRoutingReport([terse, verbose, legacy]);
  assert.equal(report.rows.length, 3);
  const byStyle = new Map(report.rows.map((row) => [row.outputStyle, row.medianTokensOut]));
  assert.equal(byStyle.get("terse"), 200);
  assert.equal(byStyle.get("default"), 2000);
  assert.equal(byStyle.get("unset"), 900);
  const text = report.rows.map((row) => `${row.outputStyle}:${row.medianTokensOut}`).join(" ");
  assert.match(text, /terse:200/);
  assert.match(text, /default:2000/);
});

function exampleProject(prefix: string): { root: string; stateRoot: string; cleanup: () => void } {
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

test("a new run records terse outputStyle unless the workflow sets default", async () => {
  const env = exampleProject("kxmd-output-style-");
  try {
    const bundle = loadKxmdProject(env.root);
    const context = openKxmdRuntimeContext(env.root, { stateRoot: env.stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "default", prompt: "style default" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);
      startKxmdRun(context, accepted.run.runId, { allowLimits: true });
      let seen: string | undefined;
      let purpose: string | undefined;
      const producer = createKxmdSimulatedProducer(async (request) => {
        seen = request.outputStyle;
        purpose = request.rolePurpose;
        return { outcome: "passed", costBasis: "unmetered", costUsd: null, tokensOut: 40 };
      });
      await stepKxmdRun(context, accepted.run.runId, producer);
      assert.equal(seen, "terse");
      assert.equal(purpose, "planner");
      const routing = context.eventStore.events(accepted.run.runId, 0, 200)
        .find((event) => event.eventType === "routing.attempt.recorded");
      const record = (routing?.payload as { routing?: RoutingRecordV2 }).routing;
      assert.equal(record?.outputStyle, "terse");
      assert.equal(record?.tokensOut, 40);
    } finally {
      closeKxmdRuntimeContext(context);
    }

    const workflowPath = join(env.root, ".kxmd", "workflows", "default.yaml");
    const workflow = readFileSync(workflowPath, "utf8");
    writeFileSync(workflowPath, workflow.replace("description:", "outputStyle: default\ndescription:"));
    spawnSync("git", ["-C", env.root, "add", "-A"], { windowsHide: true });
    spawnSync("git", ["-C", env.root, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "style"], { windowsHide: true });
    const offBundle = loadKxmdProject(env.root);
    const offContext = openKxmdRuntimeContext(env.root, { stateRoot: env.stateRoot, homeRuntimeId: HOME });
    try {
      const accepted = acceptKxmdRun(offContext, offBundle, { workflowId: "default", prompt: "style off" });
      pinKxmdCompiledPlan(offContext, offBundle, accepted.run.runId);
      startKxmdRun(offContext, accepted.run.runId, { allowLimits: true });
      let seen: string | undefined;
      const producer = createKxmdSimulatedProducer(async (request) => {
        seen = request.outputStyle;
        return { outcome: "passed", costBasis: "unmetered", costUsd: null, tokensOut: 400 };
      });
      await stepKxmdRun(offContext, accepted.run.runId, producer);
      assert.equal(seen, "default");
      const routing = offContext.eventStore.events(accepted.run.runId, 0, 200)
        .find((event) => event.eventType === "routing.attempt.recorded");
      const record = (routing?.payload as { routing?: RoutingRecordV2 }).routing;
      assert.equal(record?.outputStyle, "default");
    } finally {
      closeKxmdRuntimeContext(offContext);
    }
  } finally {
    env.cleanup();
  }
});
