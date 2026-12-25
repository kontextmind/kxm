import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { stringify } from "yaml";
import { loadKxmdProject, KxmdConfigError, KxmdSchemaRegistry, type JsonObject, type KxmdResourceKind, type KxmdConfigOptions } from "../../plugins/kxmd/src/project-config.ts";
import { compileKxmdWorkflow, KxmdEngineCompileError } from "../../plugins/kxmd/src/engine-compile.ts";
import { initializeKxmdProject } from "../../plugins/kxmd/src/init.ts";
import { planKxmdTemplateRepair } from "../../plugins/kxmd/src/repair.ts";
import { computeKxmdPermissionDiff, computeKxmdResourcePermissionDiff } from "../../plugins/kxmd/src/permission.ts";
import { kxmdToolPolicyRevision } from "../../plugins/kxmd/src/runtime-service.ts";
import { CURRENT_KXMD_TEMPLATE_VARIANT, renderKxmdTemplate, kxmdContentSha256 } from "../../plugins/kxmd/src/template.ts";

const command: JsonObject = { kind: "command", argv: ["npm", "test"], timeoutMs: 3_600_000 };
function validate(schemas: KxmdSchemaRegistry, kind: KxmdResourceKind, value: JsonObject, file: string): void {
  const issues = schemas.validate(kind, value, file);
  if (issues.length) throw new KxmdConfigError(issues);
}
function registry(gates: JsonObject = { test: command }): JsonObject { return { schema: "kxmd.gate-registry.v1", gates }; }
function workflow(step: JsonObject): JsonObject {
  return { schema: "kxmd.workflow.v1", steps: [{ id: "check", on: { passed: { target: "$terminal", terminalStatus: "completed" } }, ...step }] };
}
function write(root: string, path: string, value: JsonObject): void { writeFileSync(join(root, path), stringify(value)); }
function withProject(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "kxmd-gate-registry-"));
  try {
    const git = spawnSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", root], { encoding: "utf8" });
    assert.equal(git.status, 0, git.stderr);
    for (const [path, bytes] of renderKxmdTemplate("prj_01JGATEREGISTRY00000000000", "Gate tests").files) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), bytes);
    }
    fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
function hasCode(code: string): (error: unknown) => boolean {
  return (error) => error instanceof KxmdConfigError && error.issues.some((issue) => issue.code === code);
}

test("current template declares gates; loader never falls back to builtins or caller allowlists", () => {
  assert.equal(CURRENT_KXMD_TEMPLATE_VARIANT, "v5-opencode");
  withProject((root) => {
    assert.deepEqual(loadKxmdProject(root).gateRegistry?.value, registry());
    const obsolete = { registeredGates: undefined } as unknown as KxmdConfigOptions;
    assert.throws(() => loadKxmdProject(root, obsolete), hasCode("registered_gates_removed"));
    assert.throws(() => initializeKxmdProject(root, obsolete), hasCode("registered_gates_removed"));
    assert.throws(() => planKxmdTemplateRepair(root, obsolete), hasCode("registered_gates_removed"));
    write(root, ".kxmd/gates.yaml", registry({ reserved: { kind: "reserved" } }));
    assert.throws(() => loadKxmdProject(root), hasCode("gate_unknown"));
    write(root, ".kxmd/workflows/default.yaml", workflow({ kind: "gate", gate: "reserved" }));
    assert(loadKxmdProject(root).gateRegistry, "reserved registration is configuration, not execution support");
    rmSync(join(root, ".kxmd/gates.yaml"));
    assert.throws(() => loadKxmdProject(root), hasCode("gate_registry_missing"));
    write(root, ".kxmd/workflows/default.yaml", workflow({ kind: "agent", agent: "coordinator" }));
    assert.equal(loadKxmdProject(root).gateRegistry, undefined, "no-gate projects need no registry");
    write(root, ".kxmd/gates.yaml", { schema: "kxmd.gates.v1", gates: { test: command } });
    assert.throws(() => loadKxmdProject(root), KxmdConfigError);
  });
});

test("registry schema closes definitions and bounds argv, timeouts, and artifact paths", () => {
  const schemas = new KxmdSchemaRegistry();
  const check = (value: JsonObject) => validate(schemas, "gate-registry", value, ".kxmd/gates.yaml");
  for (const definition of [command, { ...command, argv: ["/usr/bin/npm", "test"], timeoutMs: 2_147_483_647, cwd: "control" }, { kind: "artifacts-exist", paths: ["reviews/result.json"] }, { kind: "reserved" }]) {
    assert.doesNotThrow(() => check(registry({ test: definition })));
  }
  const invalid: JsonObject[] = [
    { ...command, argv: [] }, { ...command, argv: [""] }, { ...command, argv: ["npm", "a\0b"] },
    { ...command, argv: ["x".repeat(4097)] }, { ...command, argv: Array(65).fill("x") },
    ...[0, -1, 1.5, 2_147_483_648].map((timeoutMs) => ({ ...command, timeoutMs })),
    { ...command, shell: true }, { ...command, env: {} }, { ...command, cwd: "member" }, { ...command, expect: "fail" },
    { kind: "reserved", argv: ["npm"] }, { kind: "unknown" },
    { kind: "artifacts-exist", paths: [] }, { kind: "artifacts-exist", paths: ["a"], timeoutMs: 1000 },
    ...["/tmp/x", "../x", "a/../x", "a/./x", "a\\x", "C:/x", "a\0x", "a//x", "a/"].map((path) => ({ kind: "artifacts-exist", paths: [path] })),
  ];
  for (const definition of invalid) assert.throws(() => check(registry({ test: definition })), KxmdConfigError, JSON.stringify(definition));
  assert.throws(() => check(registry({})), KxmdConfigError);
  assert.throws(() => check(registry(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`g${i}`, command])))), KxmdConfigError);
  assert.throws(() => check({ ...registry(), surprise: true }), KxmdConfigError);
  withProject((root) => {
    for (const executable of ["./npm", "bin/npm", "bin\\npm", ".", ".."]) {
      write(root, ".kxmd/gates.yaml", registry({ test: { ...command, argv: [executable] } }));
      assert.throws(() => loadKxmdProject(root), hasCode("gate_executable_invalid"));
    }
  });
});

test("expect is gate-only and explicit, with brakes on old gate outcome spellings", () => {
  const compile = (value: JsonObject) => compileKxmdWorkflow({ id: "case", value });
  const schemas = new KxmdSchemaRegistry();
  const step: JsonObject = { kind: "gate", gate: "test" };
  for (const expect of [undefined, "pass", "fail"]) {
    const value = workflow({ ...step, ...(expect === undefined ? {} : { expect }) });
    validate(schemas, "workflow", value, "workflow.yaml");
    const compiled = compile(value).steps.check;
    assert(compiled?.kind === "gate");
    assert.equal(compiled.expect, expect ?? "pass");
  }
  for (const invalid of [{ ...step, expect: "typo" }, { ...step, expect: null }, { kind: "agent", agent: "coordinator", expect: "pass" }, { kind: "approval", expect: "fail" }]) {
    assert.throws(() => validate(schemas, "workflow", workflow(invalid), "workflow.yaml"), KxmdConfigError);
    assert.throws(() => compile(workflow(invalid)), KxmdEngineCompileError);
  }
  withProject((root) => {
    for (const outcome of ["implementation_failure", "repro_missing"]) {
      const value = workflow({ ...step, on: { passed: { target: "$terminal", terminalStatus: "completed" }, [outcome]: { target: "$terminal", terminalStatus: "failed" } } });
      write(root, ".kxmd/workflows/default.yaml", value);
      assert.throws(() => loadKxmdProject(root), hasCode("gate_outcome_renamed"));
      assert.throws(() => compile(value), KxmdEngineCompileError);
      const agent = workflow({ ...(value.steps as JsonObject[])[0], kind: "agent", agent: "coordinator" });
      write(root, ".kxmd/workflows/default.yaml", agent);
      assert.doesNotThrow(() => loadKxmdProject(root));
      assert.doesNotThrow(() => compile(agent));
    }
  });
});

test("timeout narrowing remains fully hashed; gate changes and registry removal require review", () => {
  withProject((root) => {
    const base = loadKxmdProject(root);
    write(root, ".kxmd/gates.yaml", registry({ test: { ...command, timeoutMs: 1000 } }));
    const narrowed = loadKxmdProject(root);
    const diff = computeKxmdPermissionDiff(base, narrowed);
    assert.equal(diff.expansions.length, 0);
    assert.equal(diff.narrowings.length, 1);
    assert.notEqual(base.configRevision, narrowed.configRevision);
    assert.notEqual(kxmdToolPolicyRevision(base), kxmdToolPolicyRevision(narrowed));
    assert.notEqual(base.gateRegistry && kxmdContentSha256(JSON.stringify(base.gateRegistry.value)), narrowed.gateRegistry && kxmdContentSha256(JSON.stringify(narrowed.gateRegistry.value)));
    for (const gates of [{ test: { ...command, timeoutMs: 3_600_001 } }, { test: { ...command, argv: ["npm", "run", "check"] } }, { test: { ...command, cwd: "control" } }, { test: command, extra: { kind: "reserved" } }]) {
      write(root, ".kxmd/gates.yaml", registry(gates));
      assert(computeKxmdPermissionDiff(base, loadKxmdProject(root)).requiresReview);
    }
    const removedGate = computeKxmdResourcePermissionDiff("gate-registry", ".kxmd/gates.yaml", registry({ test: command, extra: { kind: "reserved" } }), registry());
    assert(removedGate.some((change) => change.direction === "expansion"));
    write(root, ".kxmd/workflows/default.yaml", workflow({ kind: "agent", agent: "coordinator" }));
    const withRegistry = loadKxmdProject(root);
    rmSync(join(root, ".kxmd/gates.yaml"));
    const removed = computeKxmdPermissionDiff(withRegistry, loadKxmdProject(root));
    assert(removed.expansions.some((change) => change.resource === ".kxmd/gates.yaml"));
  });
  const base = workflow({ kind: "gate", gate: "test" });
  assert.equal(computeKxmdResourcePermissionDiff("workflow", "w", base, workflow({ kind: "gate", gate: "test", expect: "pass" })).length, 0);
  assert(computeKxmdResourcePermissionDiff("workflow", "w", base, workflow({ kind: "gate", gate: "test", expect: "fail" })).some((change) => change.direction === "expansion"));
});

test("historical template byte hashes and provenance remain unchanged", () => {
  const expected = JSON.parse(readFileSync(new URL("../fixtures/template-history.json", import.meta.url), "utf8")) as Record<string, { revision: string; files: Record<string, string> }>;
  for (const variant of ["v1", "v2", "v3-policy"] as const) {
    const rendered = renderKxmdTemplate("prj_01JPROJECT00000000000000000", "Historical baseline", variant);
    assert.equal(rendered.templateRevision, expected[variant]?.revision);
    assert.deepEqual(Object.fromEntries([...rendered.files].map(([path, bytes]) => [path, kxmdContentSha256(bytes)])), expected[variant]?.files);
  }
});
