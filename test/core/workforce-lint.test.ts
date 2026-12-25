import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { lintWorkforce, lookupById, resetDeprecatedIdWarnings } from "../../plugins/kxmd/src/workforce-names.mjs";

test("this checkout's workforce ids match the convention and the admitted list", () => {
  const report = lintWorkforce(process.cwd());
  assert.deepEqual(report.errors, [], report.errors.map((item) => `${item.file}: ${item.message}`).join("\n"));
  assert.deepEqual(report.warnings, [], report.warnings.map((item) => `${item.file}: ${item.message}`).join("\n"));
});

test("workforce lint reports admission, roster, unused route, and id failures", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-workforce-lint-"));
  try {
    mkdirSync(join(root, ".kxmd", "models"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "roles"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "agents"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "workflows"), { recursive: true });
    writeFileSync(join(root, ".kxmd", "routes.yaml"), "schema: kxmd.routes.v2\nadmitted:\n  - xai/grok-4.7\n  - anthropic/fable\n");
    writeFileSync(join(root, ".kxmd", "models", "grok-native.yaml"), "schema: kxmd.model.v2\nid: grok-native\nharness: grok\nmodel: grok-4.7\nvendor: xai\nstatus: admitted\npermissions:\n  - edit\n");
    writeFileSync(join(root, ".kxmd", "models", "claude-opus.yaml"), "schema: kxmd.model.v2\nid: claude-opus\nharness: claude\nmodel: opus\nvendor: anthropic\nstatus: admitted\npermissions:\n  - read-only\n");
    writeFileSync(join(root, ".kxmd", "roles", "writer.yaml"), "schema: kxmd.role.v2\nid: writer\npurpose: writer\npermission: edit\nroster:\n  - route: missing-route\n");
    writeFileSync(join(root, ".kxmd", "agents", "implementer.yaml"), "schema: kxmd.agent.v1\npurpose: write\nrole: writer\n");
    writeFileSync(join(root, ".kxmd", "workflows", "custom.yaml"), "schema: kxmd.workflow.v1\ncoordinator: implementer\nsteps:\n  - id: implement\n    kind: agent\n    agent: implementer\n");
    const report = lintWorkforce(root);
    const codes = report.errors.map((item) => item.code);
    assert.ok(codes.includes("route_id_convention"), codes.join(","));
    assert.ok(codes.includes("route_not_admitted"), codes.join(","));
    assert.ok(codes.includes("route_unknown"), codes.join(","));
    assert.ok(codes.includes("route_unused"), codes.join(","));
    assert.ok(codes.includes("agent_id_convention"), codes.join(","));
    assert.ok(codes.includes("workflow_id_convention"), codes.join(","));
    assert.ok(codes.includes("step_id_convention"), codes.join(","));
    assert.ok(codes.includes("roster_effort_required"), codes.join(","));
    assert.ok(report.warnings.some((item) => item.code === "admitted_unrouted" && item.message.includes("anthropic/fable")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a retired model file may stay off the roster and off the admitted list", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-workforce-retired-"));
  try {
    mkdirSync(join(root, ".kxmd", "models"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "roles"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "agents"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "workflows"), { recursive: true });
    writeFileSync(join(root, ".kxmd", "routes.yaml"), "schema: kxmd.routes.v2\nadmitted:\n  - xai/grok-4.7\n  - openrouter/qwen/qwen3.7-plus\n");
    writeFileSync(join(root, ".kxmd", "models", "grok-grok-4-7.yaml"), "schema: kxmd.model.v2\nid: grok-grok-4-7\nharness: grok\nmodel: grok-4.7\nvendor: xai\nstatus: admitted\npermissions:\n  - edit\n");
    writeFileSync(join(root, ".kxmd", "models", "pi-qwen3-7-plus-openrouter.yaml"), "schema: kxmd.model.v2\nid: pi-qwen3-7-plus-openrouter\nharness: pi\nmodel: openrouter/qwen/qwen3.7-plus\nvendor: alibaba\nstatus: admitted\npermissions:\n  - edit\n");
    writeFileSync(join(root, ".kxmd", "models", "pi-qwen3-coder-plus-openrouter.yaml"), "schema: kxmd.model.v2\nid: pi-qwen3-coder-plus-openrouter\nharness: pi\nmodel: openrouter/qwen/qwen3-coder-plus\nvendor: alibaba\nstatus: retired\npermissions:\n  - edit\n");
    writeFileSync(join(root, ".kxmd", "roles", "writer.yaml"), "schema: kxmd.role.v2\nid: writer\npurpose: writer\npermission: edit\nroster:\n  - route: grok-grok-4-7\n    effort: medium\n  - route: pi-qwen3-7-plus-openrouter\n    effort: medium\n");
    const clean = lintWorkforce(root);
    assert.deepEqual(clean.errors, [], clean.errors.map((item) => item.message).join("\n"));
    writeFileSync(join(root, ".kxmd", "roles", "writer.yaml"), "schema: kxmd.role.v2\nid: writer\npurpose: writer\npermission: edit\nroster:\n  - route: grok-grok-4-7\n    effort: medium\n  - route: pi-qwen3-coder-plus-openrouter\n    effort: medium\n");
    const used = lintWorkforce(root);
    assert.ok(used.errors.some((item) => item.code === "route_not_admitted" && item.message.includes("pi-qwen3-coder-plus-openrouter")));
    assert.ok(used.errors.some((item) => item.code === "route_unused" && item.message.includes("pi-qwen3-7-plus-openrouter")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an old route id resolves only when the canonical file is the one present", () => {
  resetDeprecatedIdWarnings();
  const previous = process.env.KXMD_QUIET_ALIASES;
  process.env.KXMD_QUIET_ALIASES = "1";
  try {
    const canonical = [{ id: "grok-grok-4-7", aliases: ["grok-native"] }];
    const hit = lookupById(canonical, "grok-native", "route");
    assert.equal(hit?.record.id, "grok-grok-4-7");
    assert.equal(hit?.viaAlias, true);
    const oldOnly = [{ id: "grok-native", aliases: [] }];
    const kept = lookupById(oldOnly, "grok-native", "route");
    assert.equal(kept?.record.id, "grok-native");
    assert.equal(kept?.viaAlias, false);
    assert.equal(lookupById(canonical, "opus-claude", "route"), undefined);
    assert.equal(lookupById([{ id: "pi-qwen3-7-plus-openrouter", aliases: [] }], "qwen-openrouter-pi", "route"), undefined);
  } finally {
    if (previous === undefined) delete process.env.KXMD_QUIET_ALIASES;
    else process.env.KXMD_QUIET_ALIASES = previous;
  }
});
