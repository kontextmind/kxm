import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import test from "node:test";
import { kxmdUserStateRoot } from "../../plugins/kxmd/src/bindings.ts";
import {
  getOrCreateBrowserBridgeToken,
  resolveBrowserBridgeTokenPath,
  resolveDefaultBrowserBridgeSocketPath,
} from "../../plugins/kxmd/src/browser-bridge.ts";
import { runCli } from "../../plugins/kxmd/src/cli.ts";
import { defaultKxmdUserConfigDir } from "../../plugins/kxmd/src/config.ts";
import { hubBindingFile, loadHubBinding, writeHubBinding } from "../../plugins/kxmd/src/hub-binding.ts";
import { hubEnvFile } from "../../plugins/kxmd/src/hub-env.ts";
import {
  isKxmdV2HomeActive,
  isWindowsNamedPipePath,
  migrateLegacyStateToKxmdHome,
  resolveKxmdLayout,
} from "../../plugins/kxmd/src/state-paths.ts";
import { KxmdStateStore } from "../../plugins/kxmd/src/state-store.ts";
import { ensureWorkspaceUid } from "../../plugins/kxmd/src/workspace-uid.ts";

function makeTempDir(t: test.TestContext, prefix = "kxmd-v2-cutover-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

test("isKxmdV2HomeActive detects KXMD_HOME and ~/.kxmd/state.sqlite cleanly", (t) => {
  const fakeHome = makeTempDir(t);
  assert.equal(isKxmdV2HomeActive({ homeDir: fakeHome, env: {} }), false);
  assert.equal(isKxmdV2HomeActive({ homeDir: fakeHome, env: { KXMD_HOME: join(fakeHome, "custom") } }), true);

  const store = new KxmdStateStore({ homeDir: fakeHome, env: {} });
  try {
    assert.equal(isKxmdV2HomeActive({ homeDir: fakeHome, env: {} }), true);
  } finally {
    store.close();
  }
});

test("all TS consumers converge to ~/.kxmd/ when V2 home is active while honoring explicit overrides", (t) => {
  const fakeHome = makeTempDir(t);
  const v2Home = join(fakeHome, ".kxmd");
  const customCfg = join(fakeHome, "custom-cfg");
  const customXdgCfg = join(fakeHome, "xdg-cfg");
  const customState = join(fakeHome, "custom-state");
  const customXdgState = join(fakeHome, "xdg-state");
  const customLocal = join(fakeHome, "custom-local");

  const store = new KxmdStateStore({ homeDir: fakeHome, env: {} });
  store.close();

  const baseEnv: NodeJS.ProcessEnv = { HOME: fakeHome };
  assert.equal(defaultKxmdUserConfigDir(baseEnv), v2Home);
  assert.equal(hubEnvFile(baseEnv), join(v2Home, "hub-env.json"));
  assert.equal(hubBindingFile(baseEnv), join(v2Home, "hub-binding.json"));
  assert.equal(kxmdUserStateRoot({ env: baseEnv }), v2Home);
  assert.equal(resolveBrowserBridgeTokenPath(baseEnv), join(v2Home, "browser-bridge.token"));

  // Explicit overrides remain highest precedence.
  assert.equal(defaultKxmdUserConfigDir({ ...baseEnv, KXMD_USER_CONFIG_DIR: customCfg }), customCfg);
  assert.equal(defaultKxmdUserConfigDir({ ...baseEnv, XDG_CONFIG_HOME: customXdgCfg }), join(customXdgCfg, "kxmd"));
  assert.equal(hubEnvFile({ ...baseEnv, KXMD_STATE_HOME: customState }), join(customState, "hub-env.json"));
  assert.equal(hubBindingFile({ ...baseEnv, KXMD_STATE_HOME: customState }), join(customState, "hub-binding.json"));
  assert.equal(kxmdUserStateRoot({ env: baseEnv, stateRoot: customState }), customState);
  assert.equal(kxmdUserStateRoot({ env: { ...baseEnv, XDG_STATE_HOME: customXdgState }, platform: "linux" }), join(customXdgState, "kxmd"));
  assert.equal(kxmdUserStateRoot({ env: { ...baseEnv, LOCALAPPDATA: customLocal }, platform: "win32" }), join(customLocal, "KXMD"));
  assert.equal(
    resolveBrowserBridgeTokenPath({ ...baseEnv, KXMD_BROWSER_BRIDGE_TOKEN_PATH: join(customCfg, "tok") }),
    join(customCfg, "tok"),
  );
});

test("loadHubBinding dual-reads state.sqlite when JSON binding is absent and preserves JSON precedence", (t) => {
  const fakeHome = makeTempDir(t);
  const env: NodeJS.ProcessEnv = { HOME: fakeHome };
  const store = new KxmdStateStore({ env });
  try {
    store.upsertHubBinding({
      scope: "default",
      url: "http://127.0.0.1:7331",
      cloud: false,
      boundAt: "2026-12-24T00:00:00.000Z",
    });
    store.upsertHubBinding({
      scope: "cloud",
      url: "https://hub.example.test",
      cloud: true,
      tokenRef: "env://KXMD_HUB_TOKEN",
      boundAt: "2026-12-24T01:00:00.000Z",
    });
  } finally {
    store.close();
  }

  // Cloud row wins over default row.
  const loaded = loadHubBinding(env);
  assert.equal(loaded.record?.url, "https://hub.example.test");
  assert.equal(loaded.record?.cloud, true);
  assert.equal(loaded.record?.tokenEnv, "KXMD_HUB_TOKEN");

  // Explicit KXMD_STATE_HOME override skips state.sqlite fallback.
  const overrideState = join(fakeHome, "override-state");
  assert.equal(loadHubBinding({ ...env, KXMD_STATE_HOME: overrideState }).record, undefined);

  // Explicit JSON binding takes precedence over state.sqlite fallback.
  writeHubBinding(
    {
      schema: "kxmd.hub-binding.v1",
      url: "https://json.example.test",
      boundAt: "2026-12-24T02:00:00.000Z",
      cloud: true,
      tokenEnv: "KXMD_HUB_TOKEN",
    },
    env,
  );
  assert.equal(loadHubBinding(env).record?.url, "https://json.example.test");
});

test("browser bridge token falls back read-only to legacy path and socket resolves only when present", async (t) => {
  const fakeHome = makeTempDir(t);
  const legacyDir = join(fakeHome, ".config", "kxmd");
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, "browser-bridge.token"), "legacy-token-abc123\n", "utf8");

  const env: NodeJS.ProcessEnv = { HOME: fakeHome };
  const store = new KxmdStateStore({ env });
  store.close();

  assert.equal(getOrCreateBrowserBridgeToken(env), "legacy-token-abc123");
  assert.equal(existsSync(join(fakeHome, ".kxmd", "browser-bridge.token")), false);

  const layout = resolveKxmdLayout({ env });
  assert.equal(resolveDefaultBrowserBridgeSocketPath(env), undefined);
  if (isWindowsNamedPipePath(layout.bridgeSocketPath)) {
    const server = createServer();
    try {
      await new Promise<void>((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(layout.bridgeSocketPath, () => resolveListen());
      });
      assert.equal(resolveDefaultBrowserBridgeSocketPath(env), layout.bridgeSocketPath);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  } else {
    mkdirSync(layout.runDir, { recursive: true });
    writeFileSync(layout.bridgeSocketPath, "", "utf8");
    assert.equal(resolveDefaultBrowserBridgeSocketPath(env), layout.bridgeSocketPath);
  }

  // Explicit port suppresses default socket; explicit socket always wins.
  assert.equal(resolveDefaultBrowserBridgeSocketPath({ ...env, KXMD_BROWSER_BRIDGE_PORT: "17444" }), undefined);
  const customSocket = join(fakeHome, "custom.sock");
  assert.equal(resolveDefaultBrowserBridgeSocketPath({ ...env, KXMD_BROWSER_BRIDGE_SOCKET_PATH: customSocket }), customSocket);
});

test("browser bridge legacy token fallback refuses symlinks", (t) => {
  const fakeHome = makeTempDir(t);
  const targetTokenFile = join(fakeHome, "secret-target.token");
  writeFileSync(targetTokenFile, "should-never-be-read\n", "utf8");

  const legacyDir = join(fakeHome, ".config", "kxmd");
  mkdirSync(legacyDir, { recursive: true });
  const legacyTokenPath = join(legacyDir, "browser-bridge.token");
  try {
    symlinkSync(targetTokenFile, legacyTokenPath, "file");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) {
      t.skip("Windows symlink privilege unavailable");
      return;
    }
    throw err;
  }

  const env: NodeJS.ProcessEnv = { HOME: fakeHome };
  const store = new KxmdStateStore({ env });
  store.close();

  const minted = getOrCreateBrowserBridgeToken(env);
  assert.notEqual(minted, "should-never-be-read");
  assert.match(minted, /^[0-9a-f]{64}$/);
  assert.equal(existsSync(join(fakeHome, ".kxmd", "browser-bridge.token")), true);
});

test("kxmd doctor --offline exposes additive v2State and browserBridge strictly read-only", async (t) => {
  const fakeHome = makeTempDir(t);
  const projectRoot = join(fakeHome, "demo-project");
  mkdirSync(projectRoot, { recursive: true });
  const identity = ensureWorkspaceUid(projectRoot, { projectSlug: "demo-project" });

  const legacyCfg = join(fakeHome, ".config", "kxmd");
  mkdirSync(legacyCfg, { recursive: true });
  writeFileSync(join(legacyCfg, "notes.txt"), "legacy", "utf8");

  const env: NodeJS.ProcessEnv = { HOME: fakeHome };
  migrateLegacyStateToKxmdHome({ env, legacyRoots: [legacyCfg] });

  const layout = resolveKxmdLayout({ env });
  rmSync(`${layout.stateDbFile}-wal`, { force: true });
  rmSync(`${layout.stateDbFile}-shm`, { force: true });

  let out = "";
  let err = "";
  const code = await runCli(["doctor", "--offline", "--json"], env, {
    stdout: (text) => { out += text; },
    stderr: (text) => { err += text; },
    isTty: false,
  }, projectRoot);
  assert.equal(code, 0, err);
  assert.equal(existsSync(`${layout.stateDbFile}-wal`), false, "doctor must not create -wal sidecar");
  assert.equal(existsSync(`${layout.stateDbFile}-shm`), false, "doctor must not create -shm sidecar");

  const parsed = JSON.parse(out) as {
    ok: boolean;
    command: string;
    version: string;
    harnesses: unknown[];
    v2State: {
      active: boolean;
      home: string;
      stateDbExists: boolean;
      migratedReceiptPresent: boolean;
      workspaceUid: string | null;
      legacyRootsDiscovered: string[];
    };
    browserBridge: {
      socketPath: string;
      socketExists: boolean;
      nativeHostManifestsPresent: number;
    };
  };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.command, "doctor");
  assert.ok(Array.isArray(parsed.harnesses));
  assert.equal(parsed.v2State.active, true);
  assert.equal(parsed.v2State.home, layout.home);
  assert.equal(parsed.v2State.stateDbExists, true);
  assert.equal(parsed.v2State.migratedReceiptPresent, true);
  assert.equal(parsed.v2State.workspaceUid, identity.workspaceUid);
  assert.ok(parsed.v2State.legacyRootsDiscovered.includes(legacyCfg));
  assert.equal(parsed.browserBridge.socketPath, layout.bridgeSocketPath);
  assert.equal(parsed.browserBridge.socketExists, false);
  assert.equal(typeof parsed.browserBridge.nativeHostManifestsPresent, "number");

  // Human output includes both summary lines without error.
  let humanOut = "";
  let humanErr = "";
  const humanCode = await runCli(["doctor", "--offline"], env, {
    stdout: (text) => { humanOut += text; },
    stderr: (text) => { humanErr += text; },
    isTty: false,
  }, projectRoot);
  assert.equal(humanCode, 0, humanErr);
  assert.match(humanOut, /v2 state: active=true/);
  assert.match(humanOut, /browser bridge: socket=/);
});
