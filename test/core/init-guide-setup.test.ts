import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  GUIDE_WORKFLOWS,
  parseGuideSelection,
  planGuideSetup,
  mergeGuideRouteAdmission,
  renderGuideSetupFiles,
  type GuideSetupPlan,
  resolveCandidate,
  writeGuideSetupFiles,
} from "../../plugins/kxmd/src/init-guide-setup.ts";
import { validateHarnessModelPair, type HarnessInventory, type HarnessStatus } from "../../plugins/kxmd/src/harness.ts";
import { loadKxmdProject } from "../../plugins/kxmd/src/project-config.ts";
import { isRouteAdmitted } from "../../plugins/kxmd/src/routes.ts";
import { parse } from "yaml";

function harnessStatus(id: string, authenticated: boolean | null, detected = true): HarnessStatus {
  return {
    id,
    label: id,
    default: id === "opencode",
    mode: "either",
    detected,
    authenticated,
    canUpdate: { self: false, extensions: false, models: false },
    issues: [],
  };
}

function inventory(authenticated: readonly string[]): HarnessInventory {
  const ids = ["opencode", "claude", "codex", "grok", "agy", "kimi"];
  return {
    defaultHarness: "opencode",
    harnesses: ids.map((id) => harnessStatus(id, authenticated.includes(id) ? true : null, true)),
  };
}

test("parseGuideSelection accepts numbers, slugs, all, and none", () => {
  assert.deepEqual(parseGuideSelection("all"), GUIDE_WORKFLOWS.map((workflow) => workflow.slug));
  assert.deepEqual(parseGuideSelection("none"), []);
  assert.deepEqual(parseGuideSelection(""), []);
  assert.deepEqual(parseGuideSelection("1,3"), ["build-feature", "stabilize-flaky-tests"]);
  assert.deepEqual(parseGuideSelection("build-feature, design-software-system"), ["build-feature", "design-software-system"]);
  assert.deepEqual(parseGuideSelection("99, nope"), []);
});

test("resolveCandidate prefers an admitted harness in guide order", () => {
  const eligible = new Set(["grok"]);
  const binding = resolveCandidate(
    [{ vendor: "anthropic", model: "claude-fable-5.1" }, { vendor: "x-ai", model: "grok-4.7" }],
    eligible,
  );
  assert.deepEqual(binding, { harness: "grok", provider: "xai", model: "grok-4.7" });
});

test("resolveCandidate routes non-native vendors through opencode/openrouter", () => {
  const binding = resolveCandidate([{ vendor: "qwen", model: "qwen3.7-plus" }], new Set(["opencode"]));
  assert.deepEqual(binding, { harness: "opencode", provider: "openrouter", model: "qwen/qwen3.7-plus" });
});

test("resolveCandidate fails closed for unadmitted ids", () => {
  assert.equal(resolveCandidate([{ vendor: "deepseek", model: "deepseek-v4-pro-0813" }], new Set(["opencode"])), undefined);
  assert.equal(resolveCandidate([{ vendor: "x-ai", model: "grok-4.7" }], new Set(["opencode"])), undefined);
  assert.equal(resolveCandidate([{ vendor: "qwen", model: "qwen3.7-plus" }], new Set()), undefined);
  assert.equal(resolveCandidate([{ vendor: "anthropic", model: "claude-opus-5" }], new Set(["claude"])), undefined);
});

test("resolveCandidate skips Google: drive cannot reach antigravity and agy is not the decided route", () => {
  const all = new Set(["opencode", "claude", "codex", "grok", "agy", "kimi"]);
  for (const model of ["gemini-3.8-flash", "gemini-3.8-flash-high"]) {
    assert.equal(resolveCandidate([{ vendor: "google", model }], all), undefined, model);
  }
  // A Google candidate ahead of an admitted one falls through to it.
  assert.deepEqual(
    resolveCandidate([{ vendor: "google", model: "gemini-3.8-flash" }, { vendor: "qwen", model: "qwen3.7-plus" }], new Set(["opencode"])),
    { harness: "opencode", provider: "openrouter", model: "qwen/qwen3.7-plus" },
  );
});

test("guided setup writes and admits no Google route, and every binding passes the harness/model check", () => {
  const plan = planGuideSetup({
    inventory: inventory(["opencode", "claude", "codex", "grok", "agy", "kimi"]),
    selected: GUIDE_WORKFLOWS.map((workflow) => workflow.slug),
  });
  assert.ok(plan.agents.size > 0);
  for (const [role, binding] of plan.agents) {
    assert.notEqual(binding.provider, "antigravity", role);
    assert.notEqual(binding.harness, "agy", role);
    assert.deepEqual(validateHarnessModelPair(binding.harness, { provider: binding.provider, model: binding.model }), { valid: true }, role);
  }
  const root = mkdtempSync(join(tmpdir(), "kxmd-guide-routes-"));
  try {
    const added = mergeGuideRouteAdmission(root, plan);
    assert.ok(added.length > 0);
    assert.deepEqual(added.filter((selector) => /^(antigravity|google)\//.test(selector)), []);
    assert.equal(isRouteAdmitted(root, "antigravity/gemini-3.8-flash-high"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planGuideSetup skips workflows with uncovered stages and reports reasons", () => {
  // claude only: build-feature stages without an admitted anthropic candidate
  // stay uncovered. stabilize's detective candidates are research ids that are
  // not admitted, so that workflow is skipped too.
  const plan = planGuideSetup({ inventory: inventory(["claude"]), selected: ["build-feature", "stabilize-flaky-tests"] });
  assert.ok(!plan.workflows.some((workflow) => workflow.slug === "build-feature"));
  assert.ok(!plan.workflows.some((workflow) => workflow.slug === "stabilize-flaky-tests"));
  assert.ok(plan.skipped.some((skip) => skip.workflow === "build-feature" && skip.role === "scaffold-build-specialist"));
  assert.equal(plan.agents.has("concurrency-flakiness-detective"), false);
});

test("rendered files load as a valid KXMD project bundle", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-guide-setup-"));
  try {
    const kxmd = join(root, ".kxmd");
    mkdirSync(join(kxmd, "repo"), { recursive: true });
    writeFileSync(join(kxmd, "project.yaml"), [
      "schema: kxmd.project.v1",
      "id: kxmdtest_prj-guide01",
      "name: guide-setup-test",
      "defaultWorkflow: default",
      "defaultExecutor: local",
      "defaultHarness: opencode",
      "repositories:",
      "  - id: control",
      "    role: control",
      "    required: true",
      "    pathHint: .",
      "",
    ].join("\n"));
    writeFileSync(join(kxmd, "repo", "repo.yaml"), [
      "schema: kxmd.repository.v1",
      "projectId: kxmdtest_prj-guide01",
      "repositoryId: control",
      "description: test",
      "defaultAccess: write",
      "",
    ].join("\n"));
    mkdirSync(join(kxmd, "agents"), { recursive: true });
    writeFileSync(join(kxmd, "agents", "coordinator.yaml"), [
      "schema: kxmd.agent.v1",
      "purpose: coordinate the pinned workflow",
      "tools:",
      "  preset: coordinator",
      "defaultRepositoryAccess: read",
      "repositories:",
      "  control: read",
      "network: provider-only",
      "resultSchema: kxmd.assignment-result.v1",
      "",
    ].join("\n"));
    mkdirSync(join(kxmd, "workflows"), { recursive: true });
    writeFileSync(join(kxmd, "workflows", "default.yaml"), [
      "schema: kxmd.workflow.v1",
      "description: default",
      "coordinator: coordinator",
      "limits:",
      "  maxTransitions: 4",
      "steps:",
      "  - id: implement",
      "    kind: agent",
      "    agent: coordinator",
      "    maxAttempts: 1",
      "    on:",
      "      passed:",
      "        target: $terminal",
      "        terminalStatus: completed",
      "      failed:",
      "        target: $terminal",
      "        terminalStatus: failed",
      "",
    ].join("\n"));

    const plan = planGuideSetup({ inventory: inventory(["claude", "grok", "opencode"]), selected: ["build-feature"] });
    const files = renderGuideSetupFiles(root, plan);
    assert.ok(files.some((file) => file.path.endsWith(join("agents", "lead-systems-planner.yaml"))));
    assert.ok(files.some((file) => file.path.endsWith(join("workflows", "build-feature.yaml"))));
    const report = writeGuideSetupFiles(files);
    assert.equal(report.existed.length, 0);
    assert.equal(report.written.length, files.length);
    assert.equal(existsSync(join(root, "plans", "evidence", "route-guide-qwen-pi.md")), true);

    const bundle = loadKxmdProject(root);
    assert.equal(bundle.agents.has("lead-systems-planner"), true);
    const lead = bundle.agents.get("lead-systems-planner")?.value as { role?: string; harness?: unknown; model?: unknown };
    assert.equal(lead.role, "lead-systems-planner");
    assert.equal(lead.harness, undefined);
    assert.equal(lead.model, undefined);

    const workflow = bundle.workflows.get("build-feature");
    const workflowValue = workflow?.value as { steps?: unknown[] } | undefined;
    assert.equal(workflowValue?.steps?.length, 6);
    const doc = parse(readFileSync(join(kxmd, "workflows", "build-feature.yaml"), "utf8")) as { steps: Array<{ agent: string }> };
    assert.deepEqual(doc.steps.map((step) => step.agent), [
      "lead-systems-planner",
      "spec-contract-generator",
      "scaffold-build-specialist",
      "backend-data-implementer",
      "frontend-fullstack-implementer",
      "sdk-integration-specialist",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeGuideSetupFiles never overwrites existing files", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-guide-setup-"));
  try {
    const plan = planGuideSetup({ inventory: inventory(["claude", "grok"]), selected: ["maintain-documentation"] });
    const files = renderGuideSetupFiles(root, plan);
    assert.ok(files.length > 0);
    const first = writeGuideSetupFiles(files);
    assert.equal(first.written.length, files.length);
    const marker = join(root, ".kxmd", "agents", "documentation-writer.yaml");
    writeFileSync(marker, "marker: keep-me\n");
    const second = writeGuideSetupFiles(files);
    assert.ok(second.existed.includes(marker));
    assert.equal(readFileSync(marker, "utf8"), "marker: keep-me\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("guided init omits a Pi model file when the binding disagrees with the evidence note", () => {
  const workflow = GUIDE_WORKFLOWS.find((entry) => entry.slug === "build-feature");
  assert.ok(workflow);
  const plan: GuideSetupPlan = {
    agents: new Map([
      ["scaffold-build-specialist", { harness: "opencode", provider: "openrouter", model: "not-the-noted-model" }],
    ]),
    workflows: [workflow],
    skipped: [],
  };
  const files = renderGuideSetupFiles(join("/tmp", "guide-mismatch"), plan);
  assert.equal(files.some((file) => file.path.endsWith(join("models", "scaffold-build-specialist.yaml"))), false);
  assert.equal(files.some((file) => file.path.endsWith("route-guide-qwen-pi.md")), false);
  assert.equal(files.some((file) => file.content.includes("sha256:")), false);
});

test("OpenCode guide models pin origin to the immutable evidence note", () => {
  const plan = planGuideSetup({ inventory: inventory(["claude", "grok", "opencode"]), selected: ["build-feature"] });
  const evidence = "plans/evidence/route-guide-qwen-pi.md";
  const digest = createHash("sha256").update(readFileSync(evidence)).digest("hex");
  const opencodeModels = (root: string) => renderGuideSetupFiles(root, plan).filter((file) => file.path.includes(`${join("models", "")}`) && file.content.includes("harness: opencode"));
  const assertPinned = (root: string) => {
    const files = opencodeModels(root);
    assert.ok(files.length > 0);
    for (const file of files) {
      assert.match(file.content, /source: plans\/evidence\/route-guide-qwen-pi\.md/);
      assert.match(file.content, new RegExp(digest));
      assert.equal(file.content.includes(".kxmd/project.yaml"), false);
    }
  };
  const bare = mkdtempSync(join(tmpdir(), "kxmd-guide-origin-bare-"));
  try {
    assertPinned(bare);
  } finally {
    rmSync(bare, { recursive: true, force: true });
  }
  const root = mkdtempSync(join(tmpdir(), "kxmd-guide-origin-"));
  try {
    mkdirSync(join(root, ".kxmd"), { recursive: true });
    writeFileSync(join(root, ".kxmd", "project.yaml"), "schema: kxmd.project.v1\nid: guide-origin\n");
    assertPinned(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("generated init-guide agents carry role and no harness or model", () => {
  const plan = planGuideSetup({ inventory: inventory(["claude", "grok", "opencode"]), selected: ["build-feature"] });
  const files = renderGuideSetupFiles(join("/tmp", "unused"), plan).filter((file) => file.path.includes(`${join("agents", "")}`));
  assert.ok(files.length > 0);
  for (const file of files) {
    const doc = parse(file.content) as { role?: string; harness?: unknown; model?: unknown };
    assert.equal(typeof doc.role, "string");
    assert.ok(doc.role && doc.role.length > 0);
    assert.equal(doc.harness, undefined);
    assert.equal(doc.model, undefined);
  }
});

test("guide agents are not written when no harness is authenticated", () => {
  const plan = planGuideSetup({ inventory: inventory([]), selected: ["stabilize-flaky-tests"] });
  assert.equal(plan.agents.size, 0);
  assert.equal(plan.workflows.length, 0);
  assert.ok(plan.skipped.length > 0);
  const files = renderGuideSetupFiles(join("/tmp", "unused"), plan);
  assert.equal(files.length, 0);
});

test("mergeGuideRouteAdmission appends admitted selectors without writing role files", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-guide-routes-"));
  try {
    const plan = planGuideSetup({ inventory: inventory(["grok"]), selected: ["maintain-documentation"] });
    assert.equal(plan.workflows.length, 0, "documentation-write is covered by grok, but the other stages are not");
    const writer = planGuideSetup({ inventory: inventory(["claude", "grok"]), selected: ["maintain-documentation"] });
    const added = mergeGuideRouteAdmission(root, writer);
    assert.ok(added.includes("anthropic/fable"));
    assert.ok(added.includes("xai/grok-4.7"));
    assert.equal(isRouteAdmitted(root, "anthropic/fable"), true);
    assert.equal(isRouteAdmitted(root, "xai/grok-4.7"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
