import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULT_REMOTE_API,
  KxmdRemoteClient,
  KxmdRemoteError,
  LIVE_ARCHITECTURE_SCHEMA,
  readRemoteConfig,
  resolveRemoteClientSettings,
  validateWorkspaceSlug,
} from "../../plugins/kxmd/src/remote-client.ts";

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

function makeTempConfigDir(t: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-remote-client-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeMockFetch(
  handler: (req: RecordedRequest, index: number) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const rawHeaders = new Headers(init?.headers);
    const headers: Record<string, string> = {};
    rawHeaders.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const recorded: RecordedRequest = {
      url,
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    requests.push(recorded);
    return await handler(recorded, requests.length - 1);
  };
  return { fetchImpl, requests };
}

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}

test("readRemoteConfig parses key=value pairs and validates 0600 mode", (t) => {
  const dir = makeTempConfigDir(t);
  const configPath = join(dir, "config");
  writeFileSync(
    configPath,
    "# comment line\n\napi=https://api.example.test/\nkey=kxmd_test_file_key_001\n",
    { mode: 0o600 },
  );
  chmodSync(configPath, 0o600);

  const cfg = readRemoteConfig({ KXMD_CONFIG_DIR: dir });
  assert.equal(cfg.exists, true);
  assert.equal(cfg.modeOk, true);
  assert.equal(cfg.warnings.length, 0);
  assert.equal(cfg.values.api, "https://api.example.test/");
  assert.equal(cfg.values.key, "kxmd_test_file_key_001");

  const resolved = resolveRemoteClientSettings({ env: { KXMD_CONFIG_DIR: dir } });
  assert.equal(resolved.apiBase, "https://api.example.test");
  assert.equal(resolved.apiKey, "kxmd_test_file_key_001");
  assert.equal(resolved.keySource, "file");
});

test("resolveRemoteClientSettings rejects world-readable config unless explicitly allowed", (t) => {
  if (process.platform === "win32") return;
  const dir = makeTempConfigDir(t);
  const configPath = join(dir, "config");
  writeFileSync(configPath, "key=kxmd_test_loose_perm_002\n", { mode: 0o644 });
  chmodSync(configPath, 0o644);

  assert.throws(
    () => resolveRemoteClientSettings({ env: { KXMD_CONFIG_DIR: dir } }),
    (err: unknown) => err instanceof KxmdRemoteError && err.code === "insecure_config_permissions",
  );

  const allowed = resolveRemoteClientSettings({
    env: { KXMD_CONFIG_DIR: dir },
    allowInsecureConfigFile: true,
  });
  assert.equal(allowed.apiKey, "kxmd_test_loose_perm_002");
  assert.ok(allowed.warnings.some((w) => w.includes("0o600")));
});

test("KXMD_KEY and KXMD_API override config file values and invalid keys fail fast", (t) => {
  const dir = makeTempConfigDir(t);
  const configPath = join(dir, "config");
  writeFileSync(
    configPath,
    "api=https://file.example.test\nkey=kxmd_test_file_key\n",
    { mode: 0o644 },
  );
  chmodSync(configPath, 0o644);

  // Env key takes precedence without reading the loose file key.
  const resolved = resolveRemoteClientSettings({
    env: {
      KXMD_CONFIG_DIR: dir,
      KXMD_API: "https://env.example.test///",
      KXMD_KEY: "kxmd_test_env_key",
    },
  });
  assert.equal(resolved.apiBase, "https://env.example.test");
  assert.equal(resolved.apiKey, "kxmd_test_env_key");
  assert.equal(resolved.keySource, "env");

  assert.throws(
    () => new KxmdRemoteClient({ env: { KXMD_CONFIG_DIR: dir, KXMD_KEY: "kxmd_llm_not_platform" } }),
    (err: unknown) => err instanceof KxmdRemoteError && err.code === "invalid_api_key",
  );

  assert.throws(
    () => new KxmdRemoteClient({ env: { KXMD_CONFIG_DIR: dir, KXMD_API: "ftp://invalid.example.test" } }),
    (err: unknown) => err instanceof KxmdRemoteError && err.code === "invalid_api_url",
  );
});

test("all typed remote client methods send expected HTTP requests and parse responses", async (t) => {
  const dir = makeTempConfigDir(t);
  const { fetchImpl, requests } = makeMockFetch((req) => {
    if (req.method === "GET" && req.url.endsWith("/api/me")) {
      return jsonResponse({ user: "alice", plan: "pro", hosts: 1, limits: { hosts: 4, cpu: 8, memory_mib: 8192 } });
    }
    if (req.method === "GET" && req.url.endsWith("/api/workspaces")) {
      return jsonResponse({ workspaces: [{ name: "alpha", state: "running", memory: 2048, cores: 2 }] });
    }
    if (req.method === "POST" && req.url.endsWith("/api/workspaces")) {
      return jsonResponse({ ok: true, workspace: "beta" }, 201);
    }
    if (req.method === "DELETE" && req.url.endsWith("/api/workspaces/beta")) {
      const parsed = JSON.parse(req.body ?? "{}") as { action?: string };
      return jsonResponse({ ok: true, action: parsed.action, workspace: "beta" });
    }
    if (req.method === "GET" && req.url.endsWith("/api/orgs")) {
      return jsonResponse({ organizations: [{ org_id: "org_demo", name: "Demo Org", role: "owner" }] });
    }
    if (req.method === "POST" && req.url.endsWith("/api/workspaces/alpha/kxmd/spawn")) {
      return jsonResponse({ ok: true, workspace: "alpha", run_id: "run_123", status: "queued" });
    }
    if (req.method === "GET" && req.url.endsWith("/api/architecture/live")) {
      return jsonResponse({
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
        pillars: {},
      });
    }
    return jsonResponse({ error: "unexpected route" }, 404);
  });

  const client = new KxmdRemoteClient({
    env: { KXMD_CONFIG_DIR: dir, KXMD_KEY: "kxmd_test_token_abc" },
    apiBase: "https://api.example.test",
    fetchImpl,
  });

  const me = await client.whoami();
  assert.equal(me.user, "alice");
  assert.equal(me.plan, "pro");

  const wsList = await client.listWorkspaces();
  assert.equal(wsList.workspaces.length, 1);
  assert.equal(wsList.workspaces[0]?.name, "alpha");

  const created = await client.createWorkspace({ name: "beta", git: "https://github.com/org/repo.git", memory: 2048 });
  assert.equal(created.ok, true);

  const stopped = await client.workspaceAction("beta", "stop");
  assert.equal(stopped.ok, true);
  assert.equal(stopped.action, "stop");

  const orgs = await client.listOrgs();
  assert.equal(orgs.organizations[0]?.org_id, "org_demo");

  const spawned = await client.spawnSpecialist("alpha", {
    agent_role: "reviewer",
    task_prompt: "Audit changes",
    workflow_id: "wf-demo",
  });
  assert.equal(spawned.ok, true);
  assert.equal(spawned.run_id, "run_123");

  const liveArch = await client.getLiveArchitecture();
  assert.equal(liveArch.schema, LIVE_ARCHITECTURE_SCHEMA);
  assert.equal(liveArch.summary.pillars_ready, 7);

  assert.equal(requests.length, 7);
  for (const req of requests) {
    assert.equal(req.headers["x-platform-key"], "kxmd_test_token_abc");
  }
  assert.deepEqual(JSON.parse(requests[2]?.body ?? "{}"), {
    name: "beta",
    git: "https://github.com/org/repo.git",
    memory: "2048",
  });
  assert.deepEqual(JSON.parse(requests[3]?.body ?? "{}"), { action: "stop" });
  assert.deepEqual(JSON.parse(requests[5]?.body ?? "{}"), {
    agent_role: "reviewer",
    task_prompt: "Audit changes",
    workflow_id: "wf-demo",
  });
});

test("validateWorkspaceSlug rejects traversal and malformed slugs", () => {
  assert.equal(validateWorkspaceSlug("alpha1"), "alpha1");
  for (const bad of ["", "../admin", "Alpha", "1abc", "a".repeat(17), "foo/bar", "foo;id"]) {
    assert.throws(
      () => validateWorkspaceSlug(bad),
      (err: unknown) => err instanceof KxmdRemoteError && err.code === "invalid_workspace_slug",
    );
  }
});

test("redirects enforce HTTPS downgrade protection and strip X-Platform-Key cross-origin", async (t) => {
  const dir = makeTempConfigDir(t);

  const downgradeMock = makeMockFetch(() =>
    new Response(null, { status: 302, headers: { location: "http://insecure.example.test/api/me" } }),
  );
  const downgradeClient = new KxmdRemoteClient({
    env: { KXMD_CONFIG_DIR: dir, KXMD_KEY: "kxmd_test_token_downgrade" },
    apiBase: "https://api.example.test",
    fetchImpl: downgradeMock.fetchImpl,
  });
  await assert.rejects(
    () => downgradeClient.whoami(),
    (err: unknown) => err instanceof KxmdRemoteError && err.code === "insecure_redirect",
  );

  const crossOriginMock = makeMockFetch((_, idx) => {
    if (idx === 0) {
      return new Response(null, { status: 302, headers: { location: "https://cdn.example.test/me.json" } });
    }
    return jsonResponse({ user: "alice", plan: "free" });
  });
  const crossClient = new KxmdRemoteClient({
    env: { KXMD_CONFIG_DIR: dir, KXMD_KEY: "kxmd_test_token_secret" },
    apiBase: "https://api.example.test",
    fetchImpl: crossOriginMock.fetchImpl,
  });
  const me = await crossClient.whoami();
  assert.equal(me.user, "alice");
  assert.equal(crossOriginMock.requests[0]?.headers["x-platform-key"], "kxmd_test_token_secret");
  assert.equal(crossOriginMock.requests[1]?.headers["x-platform-key"], undefined);

  const sameOriginMock = makeMockFetch((_, idx) => {
    if (idx === 0) {
      return new Response(null, { status: 302, headers: { location: "/api/me/v2" } });
    }
    return jsonResponse({ user: "alice", plan: "team" });
  });
  const sameClient = new KxmdRemoteClient({
    env: { KXMD_CONFIG_DIR: dir, KXMD_KEY: "kxmd_test_token_same" },
    apiBase: "https://api.example.test",
    fetchImpl: sameOriginMock.fetchImpl,
  });
  const sameMe = await sameClient.whoami();
  assert.equal(sameMe.plan, "team");
  assert.equal(sameOriginMock.requests[1]?.headers["x-platform-key"], "kxmd_test_token_same");
});

test("missing key and HTTP errors return typed KxmdRemoteError with secret redaction", async (t) => {
  const dir = makeTempConfigDir(t);
  const { fetchImpl } = makeMockFetch(() =>
    jsonResponse({ error: "rejected token kxmd_test_redacted_999" }, 401),
  );

  const keyless = new KxmdRemoteClient({ env: { KXMD_CONFIG_DIR: dir }, fetchImpl });
  assert.equal(keyless.apiBase, DEFAULT_REMOTE_API);
  await assert.rejects(
    () => keyless.whoami(),
    (err: unknown) => err instanceof KxmdRemoteError && err.code === "missing_api_key",
  );

  const authed = new KxmdRemoteClient({
    env: { KXMD_CONFIG_DIR: dir, KXMD_KEY: "kxmd_test_redacted_999" },
    fetchImpl,
  });
  await assert.rejects(
    () => authed.whoami(),
    (err: unknown) => {
      assert.ok(err instanceof KxmdRemoteError);
      assert.equal(err.statusCode, 401);
      assert.equal(err.code, "http_error");
      assert.ok(!err.message.includes("kxmd_test_redacted_999"));
      assert.ok(err.message.includes("[REDACTED]"));
      return true;
    },
  );
});
