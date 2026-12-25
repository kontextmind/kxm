import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isHostedRemoteInvocation,
  parseWorkspaceFlag,
  runHostedRemoteCommand,
  type HostedRemoteClientLike,
} from "../../plugins/kxmd/src/cli/remote-commands.ts";
import { KxmdRemoteError, LIVE_ARCHITECTURE_SCHEMA } from "../../plugins/kxmd/src/remote-client.ts";

interface CapturedIo {
  stdout: string;
  stderr: string;
  io: {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
  };
}

function makeIo(): CapturedIo {
  const captured: CapturedIo = {
    stdout: "",
    stderr: "",
    io: {
      stdout: (text) => {
        captured.stdout += text;
      },
      stderr: (text) => {
        captured.stderr += text;
      },
    },
  };
  return captured;
}

function makeMockClient(overrides: Partial<HostedRemoteClientLike> = {}): {
  client: HostedRemoteClientLike;
  calls: string[];
} {
  const calls: string[] = [];
  const client: HostedRemoteClientLike = {
    async whoami() {
      calls.push("whoami");
      return { user: "alice", plan: "pro", hosts: 2, limits: { hosts: 5, cpu: 8, memory_mib: 8192 } };
    },
    async listWorkspaces() {
      calls.push("listWorkspaces");
      return {
        workspaces: [
          { name: "alpha", state: "running", memory: 2048, cores: 2, tags: ["api"] },
          { name: "beta", state: "stopped", memory: 1024, cores: 1, tags: [] },
        ],
      };
    },
    async createWorkspace(input) {
      calls.push(`createWorkspace:${input.name}`);
      return { ok: true, workspace: input.name };
    },
    async workspaceAction(name, action) {
      calls.push(`workspaceAction:${name}:${action}`);
      return { ok: true, workspace: name, action };
    },
    async listOrgs() {
      calls.push("listOrgs");
      return { organizations: [{ org_id: "org_demo", name: "Demo Org", role: "owner" }] };
    },
    async spawnSpecialist(workspace, input) {
      calls.push(`spawnSpecialist:${workspace}:${input.agent_role}:${input.task_prompt}`);
      return { ok: true, workspace, run_id: "run_abc123", status: "queued" };
    },
    async getLiveArchitecture() {
      calls.push("getLiveArchitecture");
      return {
        schema: LIVE_ARCHITECTURE_SCHEMA,
        summary: {
          pillars_ready: 7,
          pillars_partial: 0,
          pillars_missing: 0,
          pillars_total: 7,
          readiness_ratio: 1,
          read_only: true,
          secrets_exposed: false,
        },
        pillars: {
          single_binary_sdk: {
            id: "single_binary_sdk",
            label: "Native TypeScript remote client",
            status: "ready",
            checks: {},
            files: {},
          },
        },
      };
    },
    async getWorkspaceStatus(workspace) {
      calls.push(`getWorkspaceStatus:${workspace}`);
      return { name: workspace, state: "running", vmid: "301", cores: 2, memory: 2048, port: 8000 };
    },
    async getWorkspaceServices(workspace) {
      calls.push(`getWorkspaceServices:${workspace}`);
      return {
        ok: true,
        slug: workspace,
        org_id: "org_demo",
        profile: {
          slug: workspace,
          project: "Demo SaaS Platform",
          summary: "Isolated shared services",
          required_services: ["postgres"],
          optional_services: ["temporal"],
          is_fleet: false,
        },
        services: [
          { id: "postgres", enabled: true, requirement: "required", isolation_mode: "dedicated-db-role-hba32" },
          { id: "temporal", enabled: false, requirement: "optional", isolation_mode: "dedicated-namespace-spiffe-mtls" },
        ],
      };
    },
    async getWorkspaceSpawner(workspace) {
      calls.push(`getWorkspaceSpawner:${workspace}`);
      return {
        ok: true,
        workspace,
        spawner: { ok: true, status: "healthy" },
        allowed_roles: ["reviewer", "coder"],
        allowed_engines: ["opencode"],
        default_engine: "opencode",
        default_model: "default-model",
      };
    },
    ...overrides,
  };
  return { client, calls };
}

test("parseWorkspaceFlag and isHostedRemoteInvocation distinguish hosted vs local invocations", () => {
  assert.deepEqual(parseWorkspaceFlag(["-w", "alpha", "status", "--json"]), {
    workspace: "alpha",
    rest: ["status", "--json"],
  });
  assert.deepEqual(parseWorkspaceFlag(["--workspace=beta", "services"]), {
    workspace: "beta",
    rest: ["services"],
  });
  assert.deepEqual(parseWorkspaceFlag(["remote", "whoami"]), { rest: ["remote", "whoami"] });

  assert.equal(isHostedRemoteInvocation(["remote", "whoami"]), true);
  assert.equal(isHostedRemoteInvocation(["--json", "remote", "ls"]), true);
  assert.equal(isHostedRemoteInvocation(["ls", "--remote"]), true);
  assert.equal(isHostedRemoteInvocation(["--remote", "ls"]), true);
  assert.equal(isHostedRemoteInvocation(["-w", "alpha", "services"]), true);
  assert.equal(isHostedRemoteInvocation(["-w", "alpha", "spawn", "--role", "reviewer"]), true);

  assert.equal(isHostedRemoteInvocation(["ls"]), false);
  assert.equal(isHostedRemoteInvocation(["status"]), false);
  assert.equal(isHostedRemoteInvocation(["-w", ".kxmd-local", "status"]), false);
  assert.equal(isHostedRemoteInvocation(["--workspace", "./dir", "status"]), false);
});

test("remote whoami, ls, orgs, and arch-live support human and --json output", async () => {
  const { client, calls } = makeMockClient();

  const whoamiHuman = makeIo();
  assert.equal(await runHostedRemoteCommand(["remote", "whoami"], whoamiHuman.io, { client }), 0);
  assert.match(whoamiHuman.stdout, /user: alice\s+plan: pro/);

  const whoamiJson = makeIo();
  assert.equal(await runHostedRemoteCommand(["remote", "whoami", "--json"], whoamiJson.io, { client }), 0);
  assert.equal(JSON.parse(whoamiJson.stdout).user, "alice");

  const lsRemote = makeIo();
  assert.equal(await runHostedRemoteCommand(["ls", "--remote"], lsRemote.io, { client }), 0);
  assert.match(lsRemote.stdout, /alpha/);
  assert.match(lsRemote.stdout, /beta/);

  const orgsJson = makeIo();
  assert.equal(await runHostedRemoteCommand(["remote", "orgs", "--json"], orgsJson.io, { client }), 0);
  assert.equal(JSON.parse(orgsJson.stdout).organizations[0].org_id, "org_demo");

  const archHuman = makeIo();
  assert.equal(await runHostedRemoteCommand(["remote", "arch-live"], archHuman.io, { client }), 0);
  assert.match(archHuman.stdout, /kxmd\.live-architecture\.v2/);
  assert.match(archHuman.stdout, /7\/7 ready/);

  const archJson = makeIo();
  assert.equal(await runHostedRemoteCommand(["remote", "arch-live", "--json"], archJson.io, { client }), 0);
  assert.equal(JSON.parse(archJson.stdout).schema, LIVE_ARCHITECTURE_SCHEMA);

  assert.deepEqual(calls, ["whoami", "whoami", "listWorkspaces", "listOrgs", "getLiveArchitecture", "getLiveArchitecture"]);
});

test("workspace verbs (-w <slug>) invoke status, lifecycle, services, spawner, and spawn", async () => {
  const { client, calls } = makeMockClient();

  const statusOut = makeIo();
  assert.equal(await runHostedRemoteCommand(["-w", "alpha", "status"], statusOut.io, { client }), 0);
  assert.match(statusOut.stdout, /alpha\s+state=running/);

  for (const verb of ["start", "stop", "restart"] as const) {
    const out = makeIo();
    assert.equal(await runHostedRemoteCommand(["-w", "alpha", verb, "--json"], out.io, { client }), 0);
    assert.equal(JSON.parse(out.stdout).action, verb);
  }

  const svcOut = makeIo();
  assert.equal(await runHostedRemoteCommand(["-w", "alpha", "services"], svcOut.io, { client }), 0);
  assert.match(svcOut.stdout, /workspace: alpha\s+org: org_demo\s+profile: Demo SaaS Platform/);
  assert.doesNotMatch(svcOut.stdout, /\[object Object\]/);
  assert.match(svcOut.stdout, /postgres\s+enabled\s+required\s+dedicated-db-role-hba32/);
  assert.match(svcOut.stdout, /temporal\s+disabled\s+optional\s+dedicated-namespace-spiffe-mtls/);

  const spawnerOut = makeIo();
  assert.equal(await runHostedRemoteCommand(["-w", "alpha", "spawner", "--json"], spawnerOut.io, { client }), 0);
  assert.equal(JSON.parse(spawnerOut.stdout).default_engine, "opencode");

  const spawnOut = makeIo();
  assert.equal(
    await runHostedRemoteCommand(
      ["-w", "alpha", "spawn", "--role", "reviewer", "--prompt", "Audit PR", "--workflow", "wf-1", "--json"],
      spawnOut.io,
      { client },
    ),
    0,
  );
  assert.equal(JSON.parse(spawnOut.stdout).run_id, "run_abc123");

  assert.deepEqual(calls, [
    "getWorkspaceStatus:alpha",
    "workspaceAction:alpha:start",
    "workspaceAction:alpha:stop",
    "workspaceAction:alpha:restart",
    "getWorkspaceServices:alpha",
    "getWorkspaceSpawner:alpha",
    "spawnSpecialist:alpha:reviewer:Audit PR",
  ]);
});

test("hosted services/status/spawner fall back to injectable fetchImpl when client lacks helpers", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-remote-cmds-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seenUrls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    seenUrls.push(url);
    if (url.endsWith("/api/workspaces/alpha/services")) {
      return new Response(JSON.stringify({ ok: true, workspace: "alpha", org_id: "org_demo", services: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  };

  const out = makeIo();
  const code = await runHostedRemoteCommand(["-w", "alpha", "services", "--json"], out.io, {
    env: { KXMD_CONFIG_DIR: dir, KXMD_API: "https://api.example.test", KXMD_KEY: "kxmd_test_fetch_key" },
    fetchImpl,
  });
  assert.equal(code, 0);
  assert.equal(JSON.parse(out.stdout).workspace, "alpha");
  assert.deepEqual(seenUrls, ["https://api.example.test/api/workspaces/alpha/services"]);
});

test("usage errors return exit 2 and auth/remote errors return exit 1 with secret redaction", async () => {
  const { client } = makeMockClient({
    async whoami() {
      throw new KxmdRemoteError(401, "unauthorized token kxmd_test_secret_leak", "http_error", "/api/me");
    },
  });

  const unknownSub = makeIo();
  assert.equal(await runHostedRemoteCommand(["remote", "bogus"], unknownSub.io, { client }), 2);

  const badSlug = makeIo();
  assert.equal(await runHostedRemoteCommand(["-w", "../admin", "status"], badSlug.io, { client }), 2);

  const missingSpawn = makeIo();
  assert.equal(await runHostedRemoteCommand(["-w", "alpha", "spawn", "--role", "reviewer"], missingSpawn.io, { client }), 2);

  const authFail = makeIo();
  const code = await runHostedRemoteCommand(["remote", "whoami", "--json"], authFail.io, {
    client,
    env: { KXMD_KEY: "kxmd_test_secret_leak" },
  });
  assert.equal(code, 1);
  assert.ok(!authFail.stderr.includes("kxmd_test_secret_leak"));
  assert.ok(authFail.stderr.includes("[REDACTED]"));
  assert.equal(JSON.parse(authFail.stderr).status_code, 401);
});
