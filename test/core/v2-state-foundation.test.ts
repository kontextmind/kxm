import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AuthBrokerError,
  KxmdAuthBroker,
  assertNotRawSecretLiteral,
  createEnvBackend,
  createLinuxSecretToolBackend,
  createMacOsKeychainBackend,
  createMemorySecretBackend,
  createOnePasswordBackend,
  isValidSecretRef,
  looksLikeRawSecret,
  parseSecretRef,
  scrubSecretPatterns,
  type ExecFileFn,
} from "../../plugins/kxmd/src/auth-broker.ts";
import {
  KXMD_HOME_SCHEMA,
  LEGACY_MIGRATION_META_KEY,
  discoverLegacyRoots,
  ensureKxmdLayoutDirs,
  migrateLegacyStateToKxmdHome,
  resolveKxmdHome,
  resolveKxmdLayout,
} from "../../plugins/kxmd/src/state-paths.ts";
import { KxmdStateStore, STATE_STORE_SCHEMA_VERSION } from "../../plugins/kxmd/src/state-store.ts";
import {
  WORKSPACE_IDENTITY_SCHEMA,
  WORKSPACE_UID_RE,
  assertValidWorkspaceUid,
  ensureWorkspaceRuntimeDirs,
  ensureWorkspaceUid,
  readWorkspaceUid,
  resolveWorkspaceRuntimeDir,
  workspaceIdentityPath,
} from "../../plugins/kxmd/src/workspace-uid.ts";

function makeTempDir(t: test.TestContext, prefix = "kxmd-v2-state-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

// ---------------------------------------------------------------------------
// state-paths.ts
// ---------------------------------------------------------------------------

test("resolveKxmdHome and resolveKxmdLayout converge roots and reject relative KXMD_HOME", (t) => {
  const fakeHome = makeTempDir(t);
  const customHome = join(fakeHome, "custom-kxmd");

  assert.equal(resolveKxmdHome({ homeDir: fakeHome, env: {} }), join(fakeHome, ".kxmd"));
  assert.equal(resolveKxmdHome({ homeDir: fakeHome, env: { KXMD_HOME: customHome } }), customHome);
  assert.throws(() => resolveKxmdHome({ homeDir: fakeHome, env: { KXMD_HOME: "relative/kxmd" } }), /absolute path/);

  const layout = resolveKxmdLayout({ homeDir: fakeHome, env: { KXMD_HOME: customHome } });
  assert.equal(layout.schema, KXMD_HOME_SCHEMA);
  assert.equal(layout.home, customHome);
  assert.equal(layout.configFile, join(customHome, "config.json"));
  assert.equal(layout.stateDbFile, join(customHome, "state.sqlite"));
  assert.equal(layout.workspacesDir, join(customHome, "workspaces"));
  assert.equal(layout.runDir, join(customHome, "run"));
  assert.equal(layout.logsDir, join(customHome, "logs"));
  if (process.platform === "win32") {
    assert.match(layout.bridgeSocketPath, /^\\\\\.\\pipe\\kxmd-bridge-[0-9a-f]{16}$/);
  } else {
    assert.equal(layout.bridgeSocketPath, join(customHome, "run", "bridge.sock"));
  }
  assert.equal(layout.nativeMessagingDir, join(customHome, "run", "native-messaging"));

  ensureKxmdLayoutDirs(layout);
  for (const dir of [layout.home, layout.workspacesDir, layout.runDir, layout.logsDir, layout.nativeMessagingDir]) {
    assert.equal(existsSync(dir), true);
    if (process.platform !== "win32") {
      assert.equal(statSync(dir).mode & 0o777, 0o700);
    }
  }
});

test("discoverLegacyRoots finds OS-specific roots and excludes target KXMD_HOME", (t) => {
  const fakeHome = makeTempDir(t);
  const darwinRoots = discoverLegacyRoots({
    homeDir: fakeHome,
    platform: "darwin",
    env: { KXMD_CONFIG_DIR: join(fakeHome, "cfg"), KXMD_STATE_HOME: join(fakeHome, "st") },
  });
  assert.ok(darwinRoots.includes(join(fakeHome, "cfg")));
  assert.ok(darwinRoots.includes(join(fakeHome, "st")));
  assert.ok(darwinRoots.includes(join(fakeHome, ".config", "kxmd")));
  assert.ok(darwinRoots.includes(join(fakeHome, "Library", "Application Support", "KXMD")));

  const linuxRoots = discoverLegacyRoots({
    homeDir: fakeHome,
    platform: "linux",
    env: { XDG_CONFIG_HOME: join(fakeHome, "xcfg"), XDG_STATE_HOME: join(fakeHome, "xstate") },
  });
  assert.ok(linuxRoots.includes(join(fakeHome, "xcfg", "kxmd")));
  assert.ok(linuxRoots.includes(join(fakeHome, "xstate", "kxmd")));

  const linuxDefaults = discoverLegacyRoots({ homeDir: fakeHome, platform: "linux", env: {} });
  assert.ok(linuxDefaults.includes(join(fakeHome, ".local", "state", "kxmd")));

  const winRoots = discoverLegacyRoots({
    homeDir: fakeHome,
    platform: "win32",
    env: { LOCALAPPDATA: join(fakeHome, "CustomLocal") },
  });
  assert.ok(winRoots.includes(join(fakeHome, "CustomLocal", "KXMD")));

  const winDefaults = discoverLegacyRoots({ homeDir: fakeHome, platform: "win32", env: {} });
  assert.ok(winDefaults.includes(join(fakeHome, "AppData", "Local", "KXMD")));
});

test("migrateLegacyStateToKxmdHome copies non-destructively, skips symlinks/sqlite, and is idempotent", (t) => {
  const tmpBase = makeTempDir(t);
  // Mirror WindowsRUNNER tmpdir containing AppData/Local/Temp to prevent label collisions.
  const fakeHome = join(tmpBase, "AppData", "Local", "Temp", "home");
  const legacyCfg = join(fakeHome, ".config", "kxmd");
  const legacyMac = join(fakeHome, "Library", "Application Support", "KXMD");
  const legacyLinux = join(fakeHome, ".local", "state", "kxmd");
  const legacyWin = join(fakeHome, "AppData", "Local", "KXMD");
  const legacyOther = join(fakeHome, "other-legacy");
  const legacyFile = join(fakeHome, "not-a-dir.txt");

  mkdirSync(join(legacyCfg, "nested"), { recursive: true });
  writeFileSync(join(legacyCfg, "config"), "api=https://api.example.test\n", "utf8");
  writeFileSync(join(legacyCfg, "session.token"), "placeholder\n", "utf8");
  writeFileSync(join(legacyCfg, "nested", "notes.txt"), "hello\n", "utf8");
  writeFileSync(join(legacyCfg, "state.sqlite"), "skip-me", "utf8");
  symlinkSync(join(legacyCfg, "nested", "notes.txt"), join(legacyCfg, "notes-link.txt"));

  mkdirSync(legacyMac, { recursive: true });
  writeFileSync(join(legacyMac, "hub-binding.json"), '{"url":"http://127.0.0.1:7331"}\n', "utf8");
  mkdirSync(legacyLinux, { recursive: true });
  writeFileSync(join(legacyLinux, "marker.txt"), "linux\n", "utf8");
  mkdirSync(legacyWin, { recursive: true });
  writeFileSync(join(legacyWin, "marker.txt"), "win\n", "utf8");
  mkdirSync(legacyOther, { recursive: true });
  writeFileSync(join(legacyOther, "extra.txt"), "other\n", "utf8");
  writeFileSync(legacyFile, "plain file", "utf8");

  const fixedNow = () => new Date("2026-12-24T12:00:00.000Z");
  const first = migrateLegacyStateToKxmdHome({
    homeDir: fakeHome,
    env: {},
    legacyRoots: [legacyCfg, legacyMac, legacyLinux, legacyWin, legacyOther, legacyFile, join(fakeHome, "absent")],
    now: fixedNow,
  });

  assert.equal(first.alreadyRecorded, false);
  assert.equal(first.recordedAt, "2026-12-24T12:00:00.000Z");
  assert.equal(first.migratedFiles.length, 7);
  assert.ok(first.skippedFiles.some((p) => p.endsWith("state.sqlite")));
  assert.ok(first.skippedFiles.some((p) => p.endsWith("notes-link.txt")));
  assert.ok(first.skippedFiles.includes(legacyFile));

  // Original files remain completely untouched.
  assert.equal(readFileSync(join(legacyCfg, "config"), "utf8"), "api=https://api.example.test\n");
  assert.equal(existsSync(join(fakeHome, ".kxmd", "legacy-imports", "config-kxmd", "config")), true);
  if (process.platform !== "win32") {
    assert.equal(statSync(join(fakeHome, ".kxmd", "legacy-imports", "config-kxmd", "config")).mode & 0o777, 0o600);
    assert.equal(statSync(join(fakeHome, ".kxmd", "legacy-imports", "config-kxmd", "session.token")).mode & 0o777, 0o600);
  }

  // Second run is idempotent and records alreadyRecorded = true.
  const second = migrateLegacyStateToKxmdHome({
    homeDir: fakeHome,
    env: {},
    legacyRoots: [legacyCfg, legacyMac, legacyLinux, legacyWin, legacyOther],
    now: () => new Date("2026-12-24T13:00:00.000Z"),
  });
  assert.equal(second.alreadyRecorded, true);
  assert.equal(second.migratedFiles.length, 0);
  assert.equal(second.recordedAt, "2026-12-24T12:00:00.000Z");

  // Receipt persisted in state.sqlite kv_meta.
  const store = new KxmdStateStore({ homeDir: fakeHome, env: {} });
  try {
    const rawReceipt = store.getMeta(LEGACY_MIGRATION_META_KEY);
    assert.ok(rawReceipt);
    assert.equal(JSON.parse(rawReceipt).schema, KXMD_HOME_SCHEMA);
  } finally {
    store.close();
  }
});

// ---------------------------------------------------------------------------
// workspace-uid.ts
// ---------------------------------------------------------------------------

test("ensureWorkspaceUid creates immutable ws_<24-hex> identity surviving repo moves", (t) => {
  const root = makeTempDir(t);
  const fakeHome = join(root, "home");
  const repoA = join(root, "repo-a");
  const repoB = join(root, "repo-moved");
  mkdirSync(repoA, { recursive: true });

  assert.equal(readWorkspaceUid(repoA), undefined);

  const created = ensureWorkspaceUid(repoA, {
    projectSlug: "alpha-app",
    now: () => new Date("2026-12-24T10:00:00.000Z"),
    randomBytesFn: (n) => Buffer.alloc(n, 0xab),
  });
  assert.equal(created.schema, WORKSPACE_IDENTITY_SCHEMA);
  assert.match(created.workspaceUid, WORKSPACE_UID_RE);
  assert.equal(created.projectSlug, "alpha-app");
  assert.equal(existsSync(workspaceIdentityPath(repoA)), true);

  // Calling again returns identical UID without overwriting.
  const again = ensureWorkspaceUid(repoA, {
    projectSlug: "changed-slug",
    randomBytesFn: (n) => Buffer.alloc(n, 0xcd),
  });
  assert.deepEqual(again, created);

  // Move repository directory — identity & external runtime dir remain intact.
  const dirs = ensureWorkspaceRuntimeDirs(created.workspaceUid, { homeDir: fakeHome, env: {} });
  writeFileSync(join(dirs.runsDir, "run.log"), "ok", "utf8");
  renameSync(repoA, repoB);

  const movedRead = readWorkspaceUid(repoB);
  assert.deepEqual(movedRead, created);
  const resolvedAfterMove = resolveWorkspaceRuntimeDir(movedRead.workspaceUid, { homeDir: fakeHome, env: {} });
  assert.equal(resolvedAfterMove.root, dirs.root);
  assert.equal(readFileSync(join(resolvedAfterMove.runsDir, "run.log"), "utf8"), "ok");

  // Validation rejects bad UIDs and corrupted files.
  assert.throws(() => assertValidWorkspaceUid("../escape"), /Invalid workspaceUid/);
  assert.throws(() => assertValidWorkspaceUid("ws_short"), /Invalid workspaceUid/);

  const badRepo = join(root, "bad-repo");
  mkdirSync(join(badRepo, ".kxmd"), { recursive: true });
  writeFileSync(workspaceIdentityPath(badRepo), "not-json", "utf8");
  assert.throws(() => readWorkspaceUid(badRepo), /Malformed workspace identity/);

  writeFileSync(workspaceIdentityPath(badRepo), JSON.stringify("string"), "utf8");
  assert.throws(() => readWorkspaceUid(badRepo), /Invalid workspace identity object/);

  writeFileSync(workspaceIdentityPath(badRepo), JSON.stringify({ schema: "bad" }), "utf8");
  assert.throws(() => readWorkspaceUid(badRepo), /Unsupported workspace identity schema/);

  writeFileSync(
    workspaceIdentityPath(badRepo),
    JSON.stringify({ schema: WORKSPACE_IDENTITY_SCHEMA, workspaceUid: "bad", createdAt: "2026-12-24" }),
    "utf8",
  );
  assert.throws(() => readWorkspaceUid(badRepo), /Invalid workspaceUid/);

  writeFileSync(
    workspaceIdentityPath(badRepo),
    JSON.stringify({ schema: WORKSPACE_IDENTITY_SCHEMA, workspaceUid: created.workspaceUid, createdAt: "" }),
    "utf8",
  );
  assert.throws(() => readWorkspaceUid(badRepo), /Missing createdAt/);
});

// ---------------------------------------------------------------------------
// state-store.ts
// ---------------------------------------------------------------------------

test("KxmdStateStore supports WAL CRUD, foreign-key cascade, and rejects raw secrets", (t) => {
  const fakeHome = makeTempDir(t);
  const store = new KxmdStateStore({ homeDir: fakeHome, env: {} });
  try {
    assert.equal(store.getSchemaVersion(), STATE_STORE_SCHEMA_VERSION);
    if (process.platform !== "win32") {
      assert.equal(statSync(store.dbPath).mode & 0o777, 0o600);
    }

    // kv_meta
    store.setMeta("theme", "dark");
    assert.equal(store.getMeta("theme"), "dark");
    assert.throws(() => store.setMeta("bad", "sk_live_TESTONLY123456"), AuthBrokerError);
    store.deleteMeta("theme");
    assert.equal(store.getMeta("theme"), undefined);

    // workspaces + cascade delete on repo_bindings & sync_watermarks
    const uid = `ws_${"a".repeat(24)}`;
    store.upsertWorkspace({ workspaceUid: uid, slug: "alpha", lastKnownRoot: "/tmp/alpha" });
    assert.equal(store.getWorkspace(uid)?.slug, "alpha");
    assert.equal(store.listWorkspaces().length, 1);

    store.upsertRepoBinding({ workspaceUid: uid, repoId: "api", hostPath: "/tmp/alpha/api" });
    assert.equal(store.listRepoBindings(uid).length, 1);
    store.deleteRepoBinding(uid, "api");
    assert.equal(store.listRepoBindings(uid).length, 0);
    store.upsertRepoBinding({ workspaceUid: uid, repoId: "web", hostPath: "/tmp/alpha/web" });

    store.setSyncWatermark({ workspaceUid: uid, stream: "events", cursor: "42" });
    assert.equal(store.getSyncWatermark(uid, "events")?.cursor, "42");
    assert.equal(store.listSyncWatermarks(uid).length, 1);

    store.deleteWorkspace(uid);
    assert.equal(store.getWorkspace(uid), undefined);
    assert.equal(store.listRepoBindings(uid).length, 0);
    assert.equal(store.listSyncWatermarks(uid).length, 0);

    // hub_bindings rejects raw secrets and invalid refs
    assert.throws(
      () => store.upsertHubBinding({ scope: "default", url: "https://hub.example.test", tokenRef: "sk_test_12345678" }),
      AuthBrokerError,
    );
    assert.throws(
      () => store.upsertHubBinding({ scope: "default", url: "https://hub.example.test", tokenRef: "plain-not-a-ref" }),
      /Invalid hub binding tokenRef/,
    );

    store.upsertHubBinding({
      scope: "cloud",
      url: "https://hub.example.test",
      cloud: true,
      tokenRef: "keychain://kxmd/cloud-hub-token",
    });
    const binding = store.getHubBinding("cloud");
    assert.equal(binding?.cloud, true);
    assert.equal(binding?.tokenRef, "keychain://kxmd/cloud-hub-token");
    assert.equal(store.listHubBindings().length, 1);
    store.deleteHubBinding("cloud");
    assert.equal(store.getHubBinding("cloud"), undefined);

    // bridge_peers
    store.upsertBridgePeer({ profileId: "prof_0123456789abcdef", browser: "chrome", extensionId: "ext_demo", tabCount: 3 });
    assert.equal(store.getBridgePeer("prof_0123456789abcdef")?.tabCount, 3);
    assert.equal(store.listBridgePeers().length, 1);
    store.deleteBridgePeer("prof_0123456789abcdef");
    assert.equal(store.getBridgePeer("prof_0123456789abcdef"), undefined);
  } finally {
    store.close();
  }
});

test("KxmdStateStore.importLegacyJsonState imports bindings and watermarks without plaintext secrets", (t) => {
  const fakeHome = makeTempDir(t);
  const legacyRoot = join(fakeHome, "legacy-state");
  const projDir = join(legacyRoot, "projects", "demo-proj");
  mkdirSync(projDir, { recursive: true });

  writeFileSync(
    join(legacyRoot, "hub-binding.json"),
    JSON.stringify({ url: "https://hub.example.test", cloud: true, boundAt: "2026-12-24T00:00:00.000Z" }),
    "utf8",
  );
  writeFileSync(
    join(legacyRoot, "hub-binding.cloud.json"),
    JSON.stringify({ cloud: true, tokenEnv: "KXMD_HUB_TOKEN" }),
    "utf8",
  );
  writeFileSync(
    join(projDir, "repository-bindings.json"),
    JSON.stringify({
      projectRoot: "/work/demo-proj",
      bindings: { core: "/work/demo-proj/core", bad: 123 },
    }),
    "utf8",
  );
  writeFileSync(
    join(projDir, "watermarks.json"),
    JSON.stringify({
      workspaceUid: `ws_${"b".repeat(24)}`,
      streams: { runs: 19, logs: "2026-12-24T01:00:00Z", invalid: {} },
    }),
    "utf8",
  );

  const store = new KxmdStateStore({ dbPath: ":memory:" });
  t.after(() => store.close());

  const summary = store.importLegacyJsonState({ legacyRoots: [legacyRoot, join(fakeHome, "missing")] });
  assert.equal(summary.hubBindingsImported, 1);
  assert.equal(summary.repoBindingsImported, 1);
  assert.equal(summary.watermarksImported, 2);
  assert.equal(summary.skippedEntries.length, 2);

  const cloud = store.getHubBinding("cloud");
  assert.equal(cloud?.tokenRef, "env://KXMD_HUB_TOKEN");

  const wm = store.getSyncWatermark(`ws_${"b".repeat(24)}`, "runs");
  assert.equal(wm?.cursor, "19");

  // Missing getters return undefined.
  assert.equal(store.getWorkspace(`ws_${"f".repeat(24)}`), undefined);
  assert.equal(store.getHubBinding("nonexistent"), undefined);
  assert.equal(store.getSyncWatermark(`ws_${"b".repeat(24)}`, "missing"), undefined);
  assert.equal(store.getBridgePeer("missing"), undefined);
  assert.equal(store.getMeta("missing"), undefined);

  // Local non-cloud hub binding without tokenRef + invalid tokenEnv + flat watermarks + malformed JSON.
  const legacyRoot2 = join(fakeHome, "legacy-state-2");
  const projDir2 = join(legacyRoot2, "projects", "local-proj");
  mkdirSync(projDir2, { recursive: true });
  writeFileSync(join(legacyRoot2, "hub-binding.json"), JSON.stringify({ url: "http://127.0.0.1:7331", tokenEnv: "BAD-ENV-NAME!" }), "utf8");
  writeFileSync(join(projDir2, "repository-bindings.json"), "{not-json", "utf8");
  writeFileSync(join(projDir2, "watermarks.json"), JSON.stringify({ events: "77" }), "utf8");
  const summary2 = store.importLegacyJsonState({ legacyRoots: [legacyRoot2] });
  assert.equal(summary2.hubBindingsImported, 1);
  assert.equal(summary2.watermarksImported, 1);
  assert.equal(store.getHubBinding("default")?.cloud, false);
  assert.equal(store.getHubBinding("default")?.tokenRef, undefined);
  assert.ok(summary2.skippedEntries.some((e) => e.endsWith(":tokenEnv")));

  // Upsert hub binding without tokenRef, explicit updatedAt/connectedAt/tabCount defaults, and bad default import call.
  store.upsertHubBinding({ scope: "plain", url: "http://127.0.0.1:7332" });
  assert.equal(store.listHubBindings().some((b) => b.scope === "plain" && b.tokenRef === undefined), true);
  store.upsertBridgePeer({ profileId: "prof_default", browser: "brave", extensionId: "ext_2" });
  assert.equal(store.getBridgePeer("prof_default")?.tabCount, 0);
  const noRoots = store.importLegacyJsonState({ homeDir: join(fakeHome, "empty-home"), env: {}, platform: "linux" });
  assert.equal(noRoots.hubBindingsImported, 0);

  // Workspace with explicit workspaceUid inside repository-bindings.json + non-object JSON edge.
  const legacyRoot3 = join(fakeHome, "legacy-state-3");
  const projDir3 = join(legacyRoot3, "projects", "uid-proj");
  mkdirSync(projDir3, { recursive: true });
  const explicitUid = `ws_${"c".repeat(24)}`;
  writeFileSync(
    join(projDir3, "repository-bindings.json"),
    JSON.stringify({ workspaceUid: explicitUid, repositories: { app: "/work/app" } }),
    "utf8",
  );
  writeFileSync(join(projDir3, "watermarks.json"), JSON.stringify({ workspaceUid: explicitUid, sync: 5 }), "utf8");
  const summary3 = store.importLegacyJsonState({ legacyRoots: [legacyRoot3] });
  assert.equal(summary3.repoBindingsImported, 1);
  assert.equal(summary3.watermarksImported, 1);
  assert.equal(store.getSyncWatermark(explicitUid, "sync")?.cursor, "5");
});

// ---------------------------------------------------------------------------
// auth-broker.ts
// ---------------------------------------------------------------------------

test("parseSecretRef, looksLikeRawSecret, and scrubSecretPatterns enforce zero raw secrets", () => {
  assert.equal(isValidSecretRef("keychain://kxmd/hub-token"), true);
  assert.equal(isValidSecretRef("op://vault-demo/item-demo/field"), true);
  assert.equal(isValidSecretRef("env://KXMD_TOKEN"), true);
  assert.equal(isValidSecretRef("http://not-a-secret-ref"), false);
  assert.equal(isValidSecretRef(""), false);
  assert.equal(isValidSecretRef("op://only-two/parts"), false);
  assert.equal(isValidSecretRef("env://123BAD"), false);
  assert.equal(isValidSecretRef("keychain://kxmd/bad;cmd"), false);
  assert.equal(isValidSecretRef("keychain://missing-account"), false);

  const samples = [
    "sk_test_1234567890",
    "rk_live_1234567890",
    "pk_test_1234567890",
    "whsec_1234567890",
    "ops_1234567890",
    "re_1234567890",
    "ghp_1234567890",
    "ghs_1234567890",
    "kxmd_admin_1234",
    "sk-or-v1-1234567890",
    "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
  ];
  for (const sample of samples) {
    assert.equal(looksLikeRawSecret(sample), true, `expected secret detection for ${sample.slice(0, 12)}`);
    assert.throws(() => assertNotRawSecretLiteral(sample, "testField"), AuthBrokerError);
    assert.equal(scrubSecretPatterns(`tok=${sample}`), "tok=[REDACTED]");
  }
});

test("KxmdAuthBroker supports macOS/Linux/op/env/memory backends without --reveal", (t) => {
  const calls: Array<{ file: string; args: readonly string[]; input: string | undefined }> = [];
  const fakeExec: ExecFileFn = (file, args, options) => {
    calls.push({ file, args, input: options?.input });
    if (file === "security" && args[0] === "find-generic-password") return "from-mac\n";
    if (file === "secret-tool" && args[0] === "lookup") return "from-linux\n";
    if (file === "kxmd-op" && args[0] === "read") return "from-op\n";
    return "";
  };

  const mac = createMacOsKeychainBackend({ execFn: fakeExec });
  const refMac = parseSecretRef("keychain://kxmd/demo-mac");
  assert.equal(mac.get(refMac), "from-mac");
  mac.set?.(refMac, "new-val");
  assert.equal(mac.delete?.(refMac), true);

  const linux = createLinuxSecretToolBackend({ execFn: fakeExec });
  const refLinux = parseSecretRef("keychain://kxmd/demo-linux");
  assert.equal(linux.get(refLinux), "from-linux");
  linux.set?.(refLinux, "new-linux-val");
  assert.equal(linux.delete?.(refLinux), true);
  assert.equal(calls.find((c) => c.file === "secret-tool" && c.args[0] === "store")?.input, "new-linux-val");

  const op = createOnePasswordBackend({ execFn: fakeExec });
  const refOp = parseSecretRef("op://vault-a/item-b/token");
  assert.equal(op.get(refOp), "from-op");
  for (const call of calls) {
    assert.equal(call.args.includes("--reveal"), false, "must never pass --reveal");
  }

  const failingExec: ExecFileFn = () => {
    throw new Error("boom");
  };
  assert.equal(createMacOsKeychainBackend({ execFn: failingExec }).get(refMac), undefined);
  assert.equal(createMacOsKeychainBackend({ execFn: failingExec }).delete?.(refMac), false);
  assert.equal(createLinuxSecretToolBackend({ execFn: failingExec }).get(refLinux), undefined);
  assert.equal(createLinuxSecretToolBackend({ execFn: failingExec }).delete?.(refLinux), false);
  assert.equal(createOnePasswordBackend({ execFn: failingExec }).get(refOp), undefined);

  const envBackend = createEnvBackend({ KXMD_DEMO_SECRET: "from-env" });
  assert.equal(envBackend.get(parseSecretRef("env://KXMD_DEMO_SECRET")), "from-env");
  assert.equal(envBackend.get(parseSecretRef("env://KXMD_MISSING")), undefined);

  const mem = createMemorySecretBackend("keychain", { "keychain://kxmd/seeded": "seed-val" });
  const broker = new KxmdAuthBroker({ backends: [mem, op, envBackend] });
  assert.equal(broker.resolve("keychain://kxmd/seeded"), "seed-val");
  broker.storeSecret("keychain://kxmd/added", "added-val");
  assert.equal(broker.resolve("keychain://kxmd/added"), "added-val");
  assert.equal(broker.deleteSecret("keychain://kxmd/added"), true);
  assert.throws(() => broker.resolve("keychain://kxmd/added"), AuthBrokerError);
  assert.throws(() => broker.storeSecret("env://FOO", "x"), AuthBrokerError);
  assert.throws(() => broker.deleteSecret("env://FOO"), AuthBrokerError);

  const store = new KxmdStateStore({ dbPath: ":memory:" });
  t.after(() => store.close());
  broker.bindHubTokenRef(store, {
    scope: "default",
    url: "https://hub.example.test",
    cloud: true,
    tokenRef: "op://vault-a/item-b/token",
  });
  assert.equal(store.getHubBinding("default")?.tokenRef, "op://vault-a/item-b/token");
  assert.equal(broker.redact("err sk_test_1234567890"), "err [REDACTED]");

  const emptyBroker = new KxmdAuthBroker({ backends: [] });
  assert.throws(() => emptyBroker.resolve("op://v/i/f"), AuthBrokerError);

  // Default constructor selects platform backend without throwing.
  const defaultBroker = new KxmdAuthBroker({ platform: "darwin", env: {} });
  assert.ok(defaultBroker);
  const defaultLinuxBroker = new KxmdAuthBroker({ platform: "linux", env: {} });
  assert.ok(defaultLinuxBroker);
});
