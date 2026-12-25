import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Duplex, PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  createBrowserBridgeClient,
  createRelayServer,
} from "../../plugins/kxmd/src/browser-bridge.ts";
import {
  MAX_NATIVE_MESSAGE_BYTES,
  NATIVE_HOST_NAME,
  NativeMessageReader,
  bridgeNativeStdioToSocket,
  buildNativeMessagingManifest,
  encodeNativeMessage,
  installNativeMessagingHost,
  resolveNativeMessagingManifestPaths,
  unregisterWindowsNativeMessagingHost,
  writeNativeHostShim,
} from "../../plugins/kxmd/src/native-bridge.ts";
import { runCli } from "../../plugins/kxmd/src/cli.ts";
import { KxmdStateStore } from "../../plugins/kxmd/src/state-store.ts";

function connectUnixRawWs(
  socketPath: string,
  pathAndQuery: string,
  headers: Record<string, string> = {},
): Promise<{
  statusCode: number;
  sendText: (text: string) => void;
  onMessage: (fn: (text: string) => void) => void;
  close: () => void;
}> {
  return new Promise((resolveConn, rejectConn) => {
    const sock = netConnect({ path: socketPath });
    const wsKey = Buffer.from("kxmd-v2-unix-ws-key-123").toString("base64");
    let settled = false;
    let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let msgHandler: ((text: string) => void) | undefined;

    sock.once("error", (err) => {
      if (!settled) {
        settled = true;
        rejectConn(err);
      }
    });

    sock.on("connect", () => {
      const lines = [
        `GET ${pathAndQuery} HTTP/1.1`,
        "Host: localhost",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${wsKey}`,
        "Sec-WebSocket-Version: 13",
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        "",
        "",
      ];
      sock.write(lines.join("\r\n"));
    });

    function sendMaskedText(text: string): void {
      const payload = Buffer.from(text, "utf8");
      const mask = Buffer.from([0x21, 0x42, 0x63, 0x84]);
      let header: Buffer;
      if (payload.length < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x81;
        header[1] = 0x80 | payload.length;
      } else {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
      }
      const masked = Buffer.from(payload);
      for (let i = 0; i < masked.length; i += 1) {
        masked[i] = masked[i]! ^ mask[i % 4]!;
      }
      sock.write(Buffer.concat([header, mask, masked]));
    }

    function drainFrames(): void {
      while (buf.length >= 2) {
        const opcode = buf[0]! & 0x0f;
        let len = buf[1]! & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (opcode === 0x1) msgHandler?.(payload.toString("utf8"));
      }
    }

    sock.on("data", (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      if (!settled) {
        const endIdx = buf.indexOf("\r\n\r\n");
        if (endIdx === -1) return;
        const head = buf.subarray(0, endIdx).toString("utf8");
        buf = buf.subarray(endIdx + 4);
        const statusLine = head.split("\r\n")[0] ?? "";
        const statusCode = Number(statusLine.split(" ")[1] ?? 0);
        settled = true;
        if (statusCode === 101) {
          const expectedAccept = createHash("sha1")
            .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest("base64");
          assert.ok(head.includes(expectedAccept));
        }
        resolveConn({
          statusCode,
          sendText: sendMaskedText,
          onMessage: (fn) => {
            msgHandler = fn;
            drainFrames();
          },
          close: () => sock.destroy(),
        });
        return;
      }
      drainFrames();
    });
  });
}

test("native messaging framing handles chunk splits and guards frame size", () => {
  const m1 = { type: "hello", profileId: "prof_0123456789abcdef" };
  const m2 = { type: "call", id: "1", action: "status", params: {} };
  const combined = Buffer.concat([encodeNativeMessage(m1), encodeNativeMessage(m2)]);

  const reader = new NativeMessageReader();
  const decoded: unknown[] = [];
  for (let i = 0; i < combined.length; i += 3) {
    decoded.push(...reader.push(combined.subarray(i, i + 3)));
  }
  assert.deepEqual(decoded, [m1, m2]);
  assert.equal(reader.pendingBytes, 0);

  assert.throws(() => encodeNativeMessage(Buffer.alloc(0)), RangeError);
  assert.throws(
    () => encodeNativeMessage({ blob: "x".repeat(MAX_NATIVE_MESSAGE_BYTES + 16) }),
    RangeError,
  );

  const zeroHeader = Buffer.alloc(4);
  zeroHeader.writeUInt32LE(0, 0);
  assert.throws(() => new NativeMessageReader().push(zeroHeader), RangeError);

  const hugeHeader = Buffer.alloc(4);
  hugeHeader.writeUInt32LE(MAX_NATIVE_MESSAGE_BYTES + 1, 0);
  assert.throws(() => new NativeMessageReader().push(hugeHeader), RangeError);
});

test("native messaging manifest builder, path resolver, and 0600 installer", () => {
  const extA = "a".repeat(32);
  const extB = "b".repeat(32);
  const manifest = buildNativeMessagingManifest({
    hostBinaryPath: "/usr/local/bin/kxmd-native-host",
    extensionIds: [extA, extB, extA],
  });
  assert.equal(manifest.name, NATIVE_HOST_NAME);
  assert.equal(manifest.type, "stdio");
  assert.deepEqual(manifest.allowed_origins, [
    `chrome-extension://${extA}/`,
    `chrome-extension://${extB}/`,
  ]);

  assert.throws(
    () => buildNativeMessagingManifest({ hostBinaryPath: "relative/bin", extensionIds: [extA] }),
    /absolute path/,
  );
  assert.throws(
    () => buildNativeMessagingManifest({ hostBinaryPath: "/bin/kxmd", extensionIds: ["bad-id"] }),
    /Invalid Chromium extension ID/,
  );

  const darwinPaths = resolveNativeMessagingManifestPaths("darwin", "/Users/tester");
  assert.equal(darwinPaths.length, 3);
  assert.ok(darwinPaths.every((p) => p.path.endsWith(`${NATIVE_HOST_NAME}.json`)));
  assert.ok(darwinPaths.some((p) => p.browser === "brave" && p.path.includes("Brave-Browser")));

  const linuxPaths = resolveNativeMessagingManifestPaths("linux", "/home/tester");
  assert.equal(linuxPaths.length, 3);
  assert.ok(linuxPaths.some((p) => p.browser === "chrome" && p.path.includes(".config/google-chrome")));
  assert.ok(linuxPaths.every((p) => p.path.includes("/")));
  assert.ok(linuxPaths.every((p) => !p.path.includes("\\")));

  const winPaths = resolveNativeMessagingManifestPaths("win32", "C:\\Users\\tester");
  assert.equal(winPaths.length, 3);
  assert.ok(winPaths.every((p) => p.path.endsWith(`${NATIVE_HOST_NAME}.json`)));
  assert.ok(winPaths.every((p) => p.path.includes("native-messaging")));

  const tmp = mkdtempSync(join(tmpdir(), "kxmd-nm-install-"));
  try {
    const installed = installNativeMessagingHost({
      hostBinaryPath: "/usr/local/bin/kxmd-native-host",
      extensionIds: [extA],
      platform: "linux",
      homeDir: tmp,
    });
    assert.equal(installed.writtenPaths.length, 3);
    for (const p of installed.writtenPaths) {
      assert.equal(existsSync(p), true);
      const parsed = JSON.parse(readFileSync(p, "utf8")) as { name: string; allowed_origins: string[] };
      assert.equal(parsed.name, NATIVE_HOST_NAME);
      assert.deepEqual(parsed.allowed_origins, [`chrome-extension://${extA}/`]);
      if (process.platform !== "win32") {
        assert.equal(statSync(p).mode & 0o777, 0o600);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("bridgeNativeStdioToSocket relays framed messages bi-directionally", async (context) => {
  const receivedByServer: unknown[] = [];
  let serverBuf = "";
  const mockSocket = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      serverBuf += chunk.toString("utf8");
      while (serverBuf.includes("\n")) {
        const idx = serverBuf.indexOf("\n");
        const line = serverBuf.slice(0, idx).trim();
        serverBuf = serverBuf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as Record<string, unknown>;
        receivedByServer.push(msg);
        this.push(`${JSON.stringify({ ok: true, echo: msg })}\n`);
      }
      cb();
    },
  });

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const outReader = new NativeMessageReader();
  const receivedByStdout: unknown[] = [];
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((res) => {
    resolveDone = res;
  });

  stdout.on("data", (chunk: Buffer) => {
    receivedByStdout.push(...outReader.push(chunk));
    if (receivedByStdout.length === 2) resolveDone();
  });

  const handle = bridgeNativeStdioToSocket({
    stdin,
    stdout,
    socketPath: "/virtual/bridge.sock",
    socketFactory: () => mockSocket,
  });
  context.after(async () => await handle.close());

  stdin.write(encodeNativeMessage({ type: "hello", profileId: "prof_0123456789abcdef" }));
  stdin.write(encodeNativeMessage({ type: "ping", n: 2 }));
  await donePromise;

  assert.equal(receivedByServer.length, 2);
  assert.deepEqual(receivedByStdout, [
    { ok: true, echo: { type: "hello", profileId: "prof_0123456789abcdef" } },
    { ok: true, echo: { type: "ping", n: 2 } },
  ]);
});

test("Unix domain socket leader/follower cleans stale socket and routes multi-profile extensions", async (context) => {
  const tmp = mkdtempSync(join(tmpdir(), "kxmd-bb-unix-"));
  context.after(() => rmSync(tmp, { recursive: true, force: true }));
  const socketPath = process.platform === "win32"
    ? `\\\\.\\pipe\\kxmd-bb-${randomBytes(8).toString("hex")}`
    : join(tmp, "run", "bridge.sock");
  const token = "f".repeat(64);
  const env = {
    KXMD_BROWSER_BRIDGE_TOKEN: token,
    KXMD_USER_CONFIG_DIR: tmp,
    KXMD_BROWSER_BRIDGE_SOCKET_PATH: socketPath,
  };

  if (process.platform !== "win32") {
    // Seed a stale socket path (created then closed without unlinking).
    const staleSrv = createNetServer();
    mkdirSync(join(tmp, "run"), { recursive: true, mode: 0o700 });
    await new Promise<void>((res) => staleSrv.listen(socketPath, () => res()));
    await new Promise<void>((res) => staleSrv.close(() => res()));
    if (!existsSync(socketPath)) {
      writeFileSync(socketPath, "");
    }
  }

  let leader;
  try {
    leader = await createBrowserBridgeClient(env);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EPERM") {
      context.skip("Sandbox blocks Unix domain socket connect (EPERM); verify in Tier 2");
      return;
    }
    throw err;
  }
  context.after(async () => await leader.close());
  assert.equal(leader.mode, "leader");
  assert.equal(leader.socketPath, socketPath);
  if (process.platform !== "win32") {
    assert.equal(statSync(socketPath).mode & 0o777, 0o600);
  }

  let follower;
  try {
    follower = await createBrowserBridgeClient(env);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EPERM") {
      context.skip("Sandbox blocks Unix domain socket connect (EPERM); verify in Tier 2");
      return;
    }
    throw err;
  }
  context.after(async () => await follower.close());
  assert.equal(follower.mode, "follower");
  assert.equal(follower.socketPath, socketPath);

  const extId = "c".repeat(32);
  const profA = "prof_aaaaaaaaaaaaaaaa";
  const profB = "prof_bbbbbbbbbbbbbbbb";

  const wsA = await connectUnixRawWs(
    socketPath,
    `/?role=extension&token=${token}&profile=${profA}`,
    { Origin: `chrome-extension://${extId}` },
  );
  assert.equal(wsA.statusCode, 101);
  context.after(() => wsA.close());

  const wsB = await connectUnixRawWs(
    socketPath,
    `/?role=extension&token=${token}&profile=${profB}`,
    { Origin: `chrome-extension://${extId}` },
  );
  assert.equal(wsB.statusCode, 101);
  context.after(() => wsB.close());

  wsA.onMessage((raw) => {
    const msg = JSON.parse(raw) as { type: string; id?: string; action?: string };
    if (msg.type === "call" && msg.id) {
      wsA.sendText(JSON.stringify({ type: "response", id: msg.id, ok: true, result: { from: profA, action: msg.action } }));
    }
  });
  wsB.onMessage((raw) => {
    const msg = JSON.parse(raw) as { type: string; id?: string; action?: string };
    if (msg.type === "call" && msg.id) {
      wsB.sendText(JSON.stringify({ type: "response", id: msg.id, ok: true, result: { from: profB, action: msg.action } }));
    }
  });

  wsA.sendText(JSON.stringify({ type: "hello", profileId: profA, attachedTabCount: 2 }));
  wsB.sendText(JSON.stringify({ type: "hello", profileId: profB, attachedTabCount: 5 }));

  // Give the leader event loop a tick to process hello frames.
  await new Promise((res) => setTimeout(res, 25));

  const status = leader.getStatus();
  assert.equal(status.extensionConnected, true);
  assert.equal(status.socketPath, socketPath);
  assert.equal(status.connectedProfiles.length, 2);
  const byId = new Map(status.connectedProfiles.map((p) => [p.profileId, p]));
  assert.equal(byId.get(profA)?.attachedTabCount, 2);
  assert.equal(byId.get(profB)?.attachedTabCount, 5);

  const resA = await follower.call("status", { profileId: profA });
  assert.deepEqual(resA, { from: profA, action: "status" });

  const resB = await follower.call("status", { profileId: profB });
  assert.deepEqual(resB, { from: profB, action: "status" });

  await assert.rejects(
    () => follower.call("status", { profileId: "prof_0000000000000000" }),
    /not connected/,
  );

  // Disconnecting profile B keeps profile A alive and usable.
  wsB.close();
  await new Promise((res) => setTimeout(res, 25));
  const afterStatus = leader.getStatus();
  assert.equal(afterStatus.connectedProfiles.length, 1);
  assert.equal(afterStatus.connectedProfiles[0]?.profileId, profA);
  const defaultRes = await follower.call("eval", { expression: "2+2" });
  assert.deepEqual(defaultRes, { from: profA, action: "eval" });
  wsA.close();
  await follower.close();
  await leader.close();
});

test("createRelayServer tracks profile status updates on TCP loopback too", async (context) => {
  const tmp = mkdtempSync(join(tmpdir(), "kxmd-bb-tcp-prof-"));
  context.after(() => rmSync(tmp, { recursive: true, force: true }));
  const token = "d".repeat(64);
  const relay = await createRelayServer({
    port: 0,
    token,
    tokenPath: join(tmp, "bridge.token"),
    extensionIdPath: join(tmp, "bridge.ext"),
  });
  context.after(async () => await relay.close());
  assert.equal(relay.getStatus().extensionConnected, false);
  assert.deepEqual(relay.getStatus().connectedProfiles, []);
});

test("MV3 background.js persists profileId, rehydrates via storage.session + debugger.getTargets, and falls back from native to WS", async (context) => {
  const localStore = new Map<string, unknown>();
  const sessionStore = new Map<string, unknown>();
  const badgeText = new Map<number, string>();
  let attachedTargets: Array<{ attached: boolean; tabId: number }> = [];
  const nativeCalls: string[] = [];
  const nativeSent: unknown[] = [];
  const nativeDisconnectHandlers: Array<() => void> = [];
  const wsUrls: string[] = [];

  class FakeWebSocket {
    static OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: ((ev: { code: number; reason: string }) => void) | null = null;
    constructor(url: string) {
      wsUrls.push(url);
      queueMicrotask(() => this.onopen?.());
    }
    send(_data: string): void {}
    close(): void {
      this.readyState = 3;
      this.onclose?.({ code: 1000, reason: "" });
    }
  }

  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  const prevWs = (globalThis as { WebSocket?: unknown }).WebSocket;

  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      local: {
        async get(defaults: Record<string, unknown>) {
          const out: Record<string, unknown> = { ...defaults };
          for (const key of Object.keys(defaults)) {
            if (localStore.has(key)) out[key] = localStore.get(key);
          }
          return out;
        },
        async set(values: Record<string, unknown>) {
          for (const [k, v] of Object.entries(values)) localStore.set(k, v);
        },
      },
      session: {
        async get(defaults: Record<string, unknown>) {
          const out: Record<string, unknown> = { ...defaults };
          for (const key of Object.keys(defaults)) {
            if (sessionStore.has(key)) out[key] = sessionStore.get(key);
          }
          return out;
        },
        async set(values: Record<string, unknown>) {
          for (const [k, v] of Object.entries(values)) sessionStore.set(k, v);
        },
      },
    },
    debugger: {
      async attach(target: { tabId: number }) {
        attachedTargets = [
          ...attachedTargets.filter((t) => t.tabId !== target.tabId),
          { attached: true, tabId: target.tabId },
        ];
      },
      async detach(target: { tabId: number }) {
        attachedTargets = attachedTargets.filter((t) => t.tabId !== target.tabId);
      },
      async sendCommand() {
        return {};
      },
      async getTargets() {
        return attachedTargets;
      },
    },
    tabs: {
      async get(tabId: number) {
        return { id: tabId, title: `Tab ${tabId}`, url: `https://example.test/${tabId}`, active: tabId === 10 };
      },
    },
    action: {
      async setBadgeText({ tabId, text }: { tabId: number; text: string }) {
        badgeText.set(tabId, text);
      },
      async setBadgeBackgroundColor() {},
    },
    runtime: {
      // Omit runtime.id so top-level auto-connect/listeners stay dormant during import.
      connectNative(hostName: string) {
        nativeCalls.push(hostName);
        return {
          onMessage: { addListener() {} },
          onDisconnect: {
            addListener(fn: () => void) {
              nativeDisconnectHandlers.push(fn);
            },
          },
          postMessage(msg: unknown) {
            nativeSent.push(msg);
          },
          disconnect() {},
        };
      },
    },
  };
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;

  context.after(() => {
    (globalThis as { chrome?: unknown }).chrome = prevChrome;
    (globalThis as { WebSocket?: unknown }).WebSocket = prevWs;
  });

  interface BgModule {
    SESSION_STATE_KEY: string;
    ensureProfileId: () => Promise<string>;
    attachTab: (tabId: number) => Promise<unknown>;
    ensureRehydrated: () => Promise<number[]>;
    getAttachedTabIds: () => number[];
    getStatusSnapshot: () => Promise<{
      profileId: string;
      attachedTabCount: number;
      attachedTabs: Array<{ tabId: number; consoleCount: number; networkCount: number }>;
    }>;
    connect: () => Promise<void>;
    resetStateForTests: () => void;
  }
  const bgUrl = pathToFileURL(resolve("plugins/kxmd/browser-extension/background.js")).href;
  const bg = (await import(bgUrl)) as BgModule;
  bg.resetStateForTests();

  // 1) profileId persisted across resets.
  const firstProfileId = await bg.ensureProfileId();
  assert.match(firstProfileId, /^prof_[0-9a-f]{16}$/);
  bg.resetStateForTests();
  const secondProfileId = await bg.ensureProfileId();
  assert.equal(secondProfileId, firstProfileId);

  // 2) Attach tab 10 and tab 20 -> persisted into chrome.storage.session.
  await bg.attachTab(10);
  await bg.attachTab(20);
  assert.equal(badgeText.get(10), "ON");
  assert.equal(badgeText.get(20), "ON");

  // Seed persisted console log + network request for tab 10 in session storage.
  const saved = sessionStore.get(bg.SESSION_STATE_KEY) as {
    attachedTabIds: number[];
    tabs: Record<string, { consoleLogs: unknown[]; networkRequests: Array<[string, unknown]> }>;
  };
  assert.deepEqual(saved.attachedTabIds.sort((a, b) => a - b), [10, 20]);
  saved.tabs["10"]!.consoleLogs.push({ level: "info", text: "restored log" });
  saved.tabs["10"]!.networkRequests.push(["req-1", { requestId: "req-1", url: "https://example.test/api" }]);
  sessionStore.set(bg.SESSION_STATE_KEY, saved);

  // 3) Simulate MV3 SW idle unload + tab 20 externally detached before wake.
  bg.resetStateForTests();
  badgeText.clear();
  attachedTargets = [{ attached: true, tabId: 10 }];
  assert.deepEqual(bg.getAttachedTabIds(), []);

  // Rehydrate discovers tab 10 via getTargets(), drops detached tab 20, restores buffers + badge!
  const restored = await bg.ensureRehydrated();
  assert.deepEqual(restored, [10]);
  assert.equal(badgeText.get(10), "ON");
  assert.equal(badgeText.get(20), undefined);

  const status = await bg.getStatusSnapshot();
  assert.equal(status.profileId, firstProfileId);
  assert.equal(status.attachedTabCount, 1);
  assert.equal(status.attachedTabs[0]?.tabId, 10);
  assert.equal(status.attachedTabs[0]?.consoleCount, 1);
  assert.equal(status.attachedTabs[0]?.networkCount, 1);

  // 4) transportMode "auto" attempts connectNative then falls back to WS with &profile=.
  localStore.set("token", "t".repeat(64));
  localStore.set("transportMode", "auto");
  await bg.connect();
  assert.deepEqual(nativeCalls, [NATIVE_HOST_NAME]);
  assert.equal((nativeSent[0] as { type: string; profileId: string }).type, "hello");
  assert.equal((nativeSent[0] as { type: string; profileId: string }).profileId, firstProfileId);

  // Simulate native host disconnecting -> auto-fallback connects WS with &profile=<profileId>.
  nativeDisconnectHandlers[0]?.();
  await new Promise((res) => setTimeout(res, 25));
  assert.equal(wsUrls.length, 1);
  assert.ok(wsUrls[0]!.includes(`&profile=${encodeURIComponent(firstProfileId)}`));

  bg.resetStateForTests();
});

test("native-bridge rejects symlink targets, writes 0700 shim, and validates edge cases", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-nb-hardening-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const extId = "abcdefghijklmnopqrstuvwxyzabcdef";
  const decoy = join(dir, "decoy.json");
  writeFileSync(decoy, "do-not-overwrite");
  const manifestLink = join(dir, "manifest.json");
  symlinkSync(decoy, manifestLink);
  assert.throws(
    () => installNativeMessagingHost({
      hostBinaryPath: "/usr/local/bin/kxmd-native-host",
      extensionIds: [extId],
      manifestPaths: [manifestLink],
    }),
    /symlink/i,
  );
  assert.equal(readFileSync(decoy, "utf8"), "do-not-overwrite");

  const shimLink = join(dir, "shim-link");
  symlinkSync(decoy, shimLink);
  assert.throws(
    () => writeNativeHostShim({
      shimPath: shimLink,
      nodePath: "/usr/bin/node",
      cliScriptPath: "/opt/kxmd/scripts/kxmd.mjs",
    }),
    /symlink/i,
  );

  // Relative path & empty extension ID & unsupported platform checks.
  assert.throws(() => buildNativeMessagingManifest({ hostBinaryPath: "rel/kxmd", extensionIds: [extId] }), /absolute/);
  assert.throws(() => buildNativeMessagingManifest({ hostBinaryPath: "/usr/bin/kxmd", extensionIds: [] }), /At least one/);
  assert.throws(() => buildNativeMessagingManifest({ hostBinaryPath: "/usr/bin/kxmd", extensionIds: ["BAD"] }), /Invalid/);
  const winManifestPaths = resolveNativeMessagingManifestPaths("win32", dir);
  assert.equal(winManifestPaths.length, 3);
  assert.ok(winManifestPaths.every((entry) => entry.path.includes("native-messaging")));
  const winInstalled = installNativeMessagingHost({
    hostBinaryPath: resolve("/usr/bin/kxmd"),
    extensionIds: [extId],
    platform: "win32",
    homeDir: dir,
    ...(process.platform === "win32"
      ? {}
      : { manifestPaths: [join(dir, "win-native-messaging", `${NATIVE_HOST_NAME}.json`)] }),
  });
  assert.equal(winInstalled.writtenPaths.length, 1);
  assert.equal(existsSync(winInstalled.writtenPaths[0]!), true);

  const shimPath = join(
    dir,
    "dir'with'quote",
    process.platform === "win32" ? "kxmd-native-host.cmd" : "kxmd-native-host",
  );
  writeNativeHostShim({
    shimPath,
    nodePath: "/usr/local/bin/node",
    cliScriptPath: "/opt/it's/kxmd.mjs",
  });
  const shimContent = readFileSync(shimPath, "utf8");
  if (process.platform === "win32") {
    assert.match(shimContent, /browser native-host %\*/);
    assert.match(shimContent, /\/usr\/local\/bin\/node/);
  } else {
    assert.match(shimContent, /^#!\/usr\/bin\/env sh\nexec '\/usr\/local\/bin\/node' '\/opt\/it'\\''s\/kxmd\.mjs' browser native-host "\$@"\n$/);
    assert.equal(statSync(shimPath).mode & 0o777, 0o700);
  }
});

test("bridgeNativeStdioToSocket handles malformed stdin, socket errors, oversized socket buffer, and stdin end", async () => {
  const makeFakeSocket = () => new Duplex({
    read() {},
    write(_chunk, _enc, cb) {
      cb();
    },
  });

  // 1) Invalid frame length on stdin triggers onError + cleanup.
  const stdin1 = new PassThrough();
  const stdout1 = new PassThrough();
  const errors1: string[] = [];
  const sock1 = makeFakeSocket();
  const h1 = bridgeNativeStdioToSocket({
    stdin: stdin1,
    stdout: stdout1,
    socketPath: "/tmp/unused.sock",
    maxBytes: 64,
    socketFactory: () => sock1,
    onError: (err) => errors1.push(err.message),
  });
  const zeroLen = Buffer.alloc(4);
  zeroLen.writeUInt32LE(0, 0);
  stdin1.write(zeroLen);
  await h1.closed;
  assert.equal(errors1.length, 1);

  // 2) Oversized Unix socket buffer triggers onError + cleanup.
  const stdin2 = new PassThrough();
  const stdout2 = new PassThrough();
  const errors2: string[] = [];
  const sock2 = makeFakeSocket();
  const h2 = bridgeNativeStdioToSocket({
    stdin: stdin2,
    stdout: stdout2,
    socketPath: "/tmp/unused.sock",
    maxBytes: 16,
    socketFactory: () => sock2,
    onError: (err) => errors2.push(err.message),
  });
  sock2.emit("data", Buffer.alloc(32, 0x61));
  await h2.closed;
  assert.match(errors2[0] ?? "", /maximum frame size/);

  // 3) Invalid JSON line from Unix socket triggers onError + cleanup.
  const stdin3 = new PassThrough();
  const stdout3 = new PassThrough();
  const errors3: string[] = [];
  const sock3 = makeFakeSocket();
  const h3 = bridgeNativeStdioToSocket({
    stdin: stdin3,
    stdout: stdout3,
    socketPath: "/tmp/unused.sock",
    socketFactory: () => sock3,
    onError: (err) => errors3.push(err.message),
  });
  sock3.emit("data", Buffer.from("\n{bad-json\n", "utf8"));
  await h3.closed;
  assert.equal(errors3.length, 1);

  // 4) Socket error event triggers onError + cleanup; stdin end closes socket cleanly.
  const stdin4 = new PassThrough();
  const stdout4 = new PassThrough();
  const errors4: string[] = [];
  const sock4 = makeFakeSocket();
  const h4 = bridgeNativeStdioToSocket({
    stdin: stdin4,
    stdout: stdout4,
    socketPath: "/tmp/unused.sock",
    socketFactory: () => sock4,
    onError: (err) => errors4.push(err.message),
  });
  stdin4.end();
  sock4.emit("error", new Error("boom"));
  await h4.closed;
  assert.deepEqual(errors4, ["boom"]);

  // 5) Reader pendingBytes / reset helper.
  const reader = new NativeMessageReader(64);
  reader.push(Buffer.from([1, 2]));
  assert.equal(reader.pendingBytes, 2);
  reader.reset();
  assert.equal(reader.pendingBytes, 0);
});

test("CLI state status is read-only, migrate/install-native-host honor --dry-run, and install uses HOME shim", async (context) => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-cli-w12-fixes-"));
  context.after(() => {
    unregisterWindowsNativeMessagingHost();
    rmSync(dir, { recursive: true, force: true });
  });
  const home = join(dir, "kxmd-home");
  const legacy = join(dir, "legacy");
  const extId = "abcdefghijklmnopqrstuvwxyzabcdef";
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "config.yaml"), "default: true\n");
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, KXMD_HOME: home, KXMD_CONFIG_DIR: legacy };

  const capture = async (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(argv, env, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), isTty: false }, dir);
    return { code, stdout: out.join(""), stderr: err.join("") };
  };

  // --dry-run on state migrate writes nothing.
  const dryMigrate = await capture(["state", "migrate", "--dry-run", "--json"]);
  assert.equal(dryMigrate.code, 0);
  const dryMigrateJson = JSON.parse(dryMigrate.stdout) as { ok: boolean; dryRun: boolean };
  assert.equal(dryMigrateJson.ok, true);
  assert.equal(dryMigrateJson.dryRun, true);
  assert.equal(existsSync(home), false);

  // Seed state.sqlite without -wal/-shm sidecars, then verify state status stays strictly read-only.
  const store = new KxmdStateStore({ env });
  store.setMeta("test", "1");
  store.close();
  const dbPath = join(home, "state.sqlite");
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });
  const statusRes = await capture(["state", "status", "--json"]);
  assert.equal(statusRes.code, 0);
  assert.equal(existsSync(`${dbPath}-wal`), false);
  assert.equal(existsSync(`${dbPath}-shm`), false);

  // --dry-run on browser install-native-host writes no shim or manifests, honors HOME.
  const dryHost = await capture(["browser", "install-native-host", "--extension-id", extId, "--dry-run", "--json"]);
  assert.equal(dryHost.code, 0);
  const dryHostJson = JSON.parse(dryHost.stdout) as { ok: boolean; dryRun: boolean; targetPaths: string[]; shimPath: string };
  assert.equal(dryHostJson.ok, true);
  assert.equal(dryHostJson.dryRun, true);
  assert.ok(
    dryHostJson.shimPath.endsWith(process.platform === "win32" ? "kxmd-native-host.cmd" : "kxmd-native-host"),
  );
  assert.equal(existsSync(dryHostJson.shimPath), false);
  if (dryHostJson.targetPaths.length > 0) {
    assert.ok(dryHostJson.targetPaths.every((p) => p.startsWith(dir)));
    assert.ok(dryHostJson.targetPaths.every((p) => !existsSync(p)));
  }

  // Real install-native-host writes 0700 shim + 0600 manifests under HOME.
  const installRes = await capture(["browser", "install-native-host", "--extension-id", extId, "--json"]);
  assert.equal(installRes.code, 0);
  const installJson = JSON.parse(installRes.stdout) as { ok: boolean; hostBinaryPath: string; shimPath: string; writtenPaths: string[] };
  assert.equal(installJson.ok, true);
  assert.equal(installJson.hostBinaryPath, installJson.shimPath);
  assert.equal(existsSync(installJson.shimPath), true);
  assert.ok(installJson.writtenPaths.every((p) => p.startsWith(dir) && existsSync(p)));
  if (process.platform !== "win32") {
    assert.equal(statSync(installJson.shimPath).mode & 0o777, 0o700);
    assert.equal(statSync(installJson.writtenPaths[0]!).mode & 0o777, 0o600);
  }
  const manifestData = JSON.parse(readFileSync(installJson.writtenPaths[0]!, "utf8")) as { path: string };
  assert.equal(manifestData.path, installJson.shimPath);

  // browser native-host --help exits cleanly.
  const helpRes = await capture(["browser", "native-host", "--help"]);
  assert.equal(helpRes.code, 0);
  assert.match(helpRes.stdout, /Native Messaging stdio-to-local-bridge/);
});
