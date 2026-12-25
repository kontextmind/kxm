import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cmdRouteCheck } from "../../plugins/kxmd/src/cli/project.ts";
import { runCli, type CliIo } from "../../plugins/kxmd/src/cli.ts";
import type { HarnessStatus } from "../../plugins/kxmd/src/harness.ts";
import type { KxmdOneShotSpawn } from "../../plugins/kxmd/src/oneshot-producer.ts";
import { ROUTE_CANARY_SCHEMA } from "../../plugins/kxmd/src/route-canary.ts";
import type { Runtime } from "../../plugins/kxmd/src/cli/types.ts";

const MODEL = `schema: kxmd.model.v2
id: opencode-canary-demo
aliases:
  - canary-demo
harness: opencode
model: openrouter/acme/canary-demo
vendor: acme
status: admitted
permissions:
  - edit
origin:
  source: .kxmd/models/opencode-canary-demo.yaml
  sha256: 0000000000000000000000000000000000000000000000000000000000000000
`;

function capture() {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: (line: string) => { stdout += line.endsWith("\n") ? line : `${line}\n`; },
      stderr: (line: string) => { stderr += line.endsWith("\n") ? line : `${line}\n`; },
    } as CliIo,
    read: () => ({ stdout, stderr }),
  };
}

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "kxmd-route-canary-"));
  mkdirSync(join(root, ".kxmd", "models"), { recursive: true });
  writeFileSync(join(root, ".kxmd", "models", "opencode-canary-demo.yaml"), MODEL, "utf8");
  return root;
}

function runtimeFor(root: string, json = true): { runtime: Pick<Runtime, "io" | "json" | "dirs" | "env">; read: () => { stdout: string; stderr: string } } {
  const cap = capture();
  return {
    runtime: {
      io: cap.io,
      json,
      env: { PATH: process.env.PATH ?? "" },
      dirs: {
        workdir: root,
        workspace: join(root, ".kxmd"),
        config: join(root, ".kxmd", "config"),
        logs: join(root, ".kxmd", "logs"),
        assets: join(root, ".kxmd", "assets"),
        state: join(root, ".kxmd", "state"),
      },
    },
    read: cap.read,
  };
}

function parsePayload(text: string): Record<string, unknown> {
  const line = text.split("\n").map((item) => item.trim()).find((item) => item.startsWith("{"));
  assert.ok(line, text);
  return JSON.parse(line) as Record<string, unknown>;
}

function readyProbe(): HarnessStatus {
  return {
    id: "opencode",
    label: "OpenCode",
    default: true,
    mode: "either",
    detected: true,
    authenticated: true,
    canUpdate: { self: true, extensions: true, models: false },
    issues: [],
    command: "opencode",
  };
}

function passedText(summary: string): string {
  return `${JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: JSON.stringify({ outcome: "passed", summary }) }],
      usage: { input: 3, output: 2 },
    },
  })}\n`;
}

function nonceFrom(args: readonly string[], input: string | undefined): string {
  const match = `${args.join("\n")}\n${input ?? ""}`.match(/^Nonce: ([a-f0-9]{32})$/m);
  assert.ok(match, "the canary prompt did not include a nonce");
  return match[1]!;
}

function evidenceFiles(root: string): string[] {
  const dir = join(root, "plans", "evidence");
  try {
    return readdirSync(dir).filter((name) => name.startsWith("route-canary-"));
  } catch {
    return [];
  }
}

function readEvidence(root: string): Record<string, unknown> {
  const names = evidenceFiles(root);
  assert.equal(names.length, 1);
  return JSON.parse(readFileSync(join(root, "plans", "evidence", names[0]!), "utf8")) as Record<string, unknown>;
}

test("routes check help names the selector and dry-run is refused", async () => {
  const help = capture();
  const helpCode = await runCli(["routes", "check", "--help"], {}, help.io);
  assert.equal(helpCode, 0, help.read().stderr);
  assert.match(help.read().stdout, /Usage: kxmd routes check/);
  assert.match(help.read().stdout, /<selector>/);

  const root = project();
  try {
    const dry = capture();
    const code = await runCli(
      ["routes", "check", "openrouter/acme/canary-demo", "--dry-run", "--json"],
      { PATH: process.env.PATH ?? "", KXMD_WORKDIR: root },
      dry.io,
      root,
    );
    assert.equal(code, 2);
    const payload = parsePayload(dry.read().stderr);
    assert.equal(payload.ok, false);
    assert.equal(payload.error, "dry_run_unsupported");
    assert.equal(payload.command, "routes check");
    assert.deepEqual(evidenceFiles(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unknown selector exits 2 and writes no evidence", async () => {
  const root = project();
  try {
    const { runtime, read } = runtimeFor(root);
    const code = await cmdRouteCheck(runtime, "missing/model");
    assert.equal(code, 2);
    const payload = parsePayload(read().stderr);
    assert.equal(payload.schema, "kxmd.cli-result.v1");
    assert.equal(payload.ok, false);
    assert.equal(payload.command, "routes check");
    assert.equal(payload.error, "route_unresolved");
    assert.deepEqual(evidenceFiles(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("text-only output fails the canary even when the model says passed", async () => {
  const root = project();
  try {
    let sawEditProfile = false;
    let nonce = "";
    const spawnProcess: KxmdOneShotSpawn = async (_command, args, options) => {
      nonce = nonceFrom(args, options.input);
      sawEditProfile = args.includes("--auto") && args.includes("--standalone");
      return { stdout: passedText(`created canary.txt with ${nonce}`), stderr: "", code: 0, started: true, observedChildExit: true };
    };
    const { runtime, read } = runtimeFor(root);
    const code = await cmdRouteCheck(runtime, "openrouter/acme/canary-demo", { spawnProcess, probeHarness: () => readyProbe() });
    assert.equal(sawEditProfile, true);
    assert.equal(code, 1);
    const payload = parsePayload(read().stderr);
    assert.equal(payload.ok, false);
    assert.equal(payload.result, "fail");
    assert.equal(payload.authoringWitness, "unchanged");
    assert.match(String(payload.reason), /canary_unchanged/);
    const evidence = readEvidence(root);
    assert.equal(evidence.schema, ROUTE_CANARY_SCHEMA);
    assert.equal(evidence.route, "opencode-canary-demo");
    assert.equal(evidence.model, "openrouter/acme/canary-demo");
    assert.equal(evidence.harness, "opencode");
    assert.equal(evidence.result, "fail");
    assert.equal(typeof evidence.timestamp, "string");
    assert.match(String(evidence.reason), /canary_unchanged/);
    assert.equal(JSON.stringify(evidence).includes(nonce), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a real file write with the nonce passes", async () => {
  const root = project();
  let scratch = "";
  try {
    const spawnProcess: KxmdOneShotSpawn = async (_command, args, options) => {
      const nonce = nonceFrom(args, options.input);
      scratch = options.cwd ?? "";
      assert.notEqual(scratch, root);
      assert.equal(args.includes("--model"), true);
      assert.equal(args[args.indexOf("--model") + 1], "openrouter/acme/canary-demo");
      assert.equal(args.includes("--auto"), true);
      writeFileSync(join(scratch, "canary.txt"), `${nonce}\n`, "utf8");
      return { stdout: passedText("wrote canary.txt"), stderr: "", code: 0, started: true, observedChildExit: true };
    };
    const { runtime, read } = runtimeFor(root);
    const code = await cmdRouteCheck(runtime, "opencode-canary-demo", { spawnProcess, probeHarness: () => readyProbe() });
    assert.equal(code, 0, read().stderr);
    const payload = parsePayload(read().stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.command, "routes check");
    assert.equal(payload.result, "pass");
    assert.equal(payload.authoringWitness, "changed");
    assert.equal(payload.route, "opencode-canary-demo");
    assert.equal(payload.harness, "opencode");
    const evidence = readEvidence(root);
    assert.equal(evidence.schema, ROUTE_CANARY_SCHEMA);
    assert.equal(evidence.result, "pass");
    assert.match(String(evidence.reason), /canary_passed/);
    assert.equal(typeof evidence.timestamp, "string");
    const nonce = String(evidence.reason).match(/[a-f0-9]{32}/);
    assert.equal(nonce, null);
    assert.equal(scratch.length > 0 && existsAfter(scratch), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a changed file with the wrong nonce fails", async () => {
  const root = project();
  try {
    let nonce = "";
    const spawnProcess: KxmdOneShotSpawn = async (_command, args, options) => {
      nonce = nonceFrom(args, options.input);
      writeFileSync(join(options.cwd ?? "", "canary.txt"), "not-the-nonce\n", "utf8");
      return { stdout: passedText(`wrote ${nonce}`), stderr: "", code: 0, started: true, observedChildExit: true };
    };
    const { runtime, read } = runtimeFor(root);
    const code = await cmdRouteCheck(runtime, "canary-demo", { spawnProcess, probeHarness: () => readyProbe() });
    assert.equal(code, 1);
    const payload = parsePayload(read().stderr);
    assert.equal(payload.ok, false);
    assert.equal(payload.result, "fail");
    assert.equal(payload.authoringWitness, "changed");
    assert.match(String(payload.reason), /canary_nonce_mismatch/);
    const evidence = readEvidence(root);
    assert.equal(evidence.result, "fail");
    assert.equal(evidence.route, "opencode-canary-demo");
    assert.equal(evidence.model, "openrouter/acme/canary-demo");
    assert.equal(evidence.harness, "opencode");
    assert.match(String(evidence.reason), /canary_nonce_mismatch/);
    assert.equal(JSON.stringify(evidence).includes(nonce), false);
    assert.equal(JSON.stringify(payload).includes(nonce), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function existsAfter(path: string): boolean {
  try {
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
}
