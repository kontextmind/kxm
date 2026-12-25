import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import {
  createBrowserBridgeClient,
  createRelayServer,
  getOrCreateBrowserBridgeToken,
  resolveBrowserExtensionDir,
} from "../../plugins/kxmd/src/browser-bridge.ts";
import { isToolAllowed } from "../../plugins/kxmd/src/commands.ts";
import { runCli, type CliIo } from "../../plugins/kxmd/src/cli.ts";
import { isolatedMcpEnv } from "../helpers/mcp-spawn.ts";

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.once("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

function connectRawWs(
  port: number,
  pathAndQuery: string,
  headers: Record<string, string> = {},
): Promise<{
  statusCode: number;
  socket?: import("node:net").Socket;
  sendText?: (text: string) => void;
  onMessage?: (fn: (text: string) => void) => void;
  close?: () => void;
}> {
  return new Promise((resolveConn, rejectConn) => {
    import("node:net").then(({ connect }) => {
      const sock = connect(port, "127.0.0.1");
      const wsKey = Buffer.from("kxmd-test-websocket-key").toString("base64");
      let settled = false;
      let buf = Buffer.alloc(0);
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
          `Host: 127.0.0.1:${port}`,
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

      function sendMaskedText(text: string) {
        const payload = Buffer.from(text, "utf8");
        const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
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
        for (let i = 0; i < masked.length; i += 1) masked[i] = masked[i]! ^ mask[i % 4]!;
        sock.write(Buffer.concat([header, mask, masked]));
      }

      function drainFrames() {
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
        buf = Buffer.concat([buf, chunk]);
        if (!settled) {
          const endIdx = buf.indexOf("\r\n\r\n");
          if (endIdx === -1) return;
          const head = buf.subarray(0, endIdx).toString("utf8");
          buf = buf.subarray(endIdx + 4);
          const statusLine = head.split("\r\n")[0] ?? "";
          const statusCode = Number(statusLine.split(" ")[1] ?? 0);
          settled = true;
          if (statusCode !== 101) {
            sock.destroy();
            resolveConn({ statusCode });
            return;
          }
          const expectedAccept = createHash("sha1")
            .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest("base64");
          assert.ok(head.includes(expectedAccept));
          resolveConn({
            statusCode,
            socket: sock,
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
    }, rejectConn);
  });
}

test("getOrCreateBrowserBridgeToken writes 0600 secret and reuses it", () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-bb-token-"));
  try {
    const tokenPath = join(dir, "sub", "bridge.token");
    const env = { KXMD_BROWSER_BRIDGE_TOKEN_PATH: tokenPath };
    const first = getOrCreateBrowserBridgeToken(env);
    const second = getOrCreateBrowserBridgeToken(env);
    assert.equal(first, second);
    assert.match(first, /^[0-9a-f]{64}$/);
    if (process.platform !== "win32") {
      const mode = statSync(tokenPath).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveBrowserExtensionDir points to the MV3 manifest", () => {
  const dir = resolveBrowserExtensionDir();
  assert.equal(existsSync(join(dir, "manifest.json")), true);
  assert.equal(existsSync(join(dir, "background.js")), true);
  assert.equal(existsSync(join(dir, "popup.html")), true);
});

test("relay rejects bad tokens, webpage origins, and browser origins on mcp role", async (context) => {
  const port = await getFreePort();
  const dir = mkdtempSync(join(tmpdir(), "kxmd-bb-security-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const token = "a".repeat(64);
  const relay = await createRelayServer({
    port,
    token,
    tokenPath: join(dir, "browser-bridge.token"),
    extensionIdPath: join(dir, "browser-bridge.extension-id"),
  });
  context.after(async () => await relay.close());

  const badToken = await connectRawWs(port, `/?role=extension&token=${"b".repeat(64)}`, {
    Origin: "chrome-extension://abcdefghijklmnop",
  });
  assert.equal(badToken.statusCode, 403);

  const webOrigin = await connectRawWs(port, `/?role=extension&token=${token}`, {
    Origin: "https://evil.example",
  });
  assert.equal(webOrigin.statusCode, 403);

  const mcpWithOrigin = await connectRawWs(port, `/?role=mcp&token=${token}`, {
    Origin: "chrome-extension://abcdefghijklmnop",
  });
  assert.equal(mcpWithOrigin.statusCode, 403);

  const goodExt = await connectRawWs(port, `/?role=extension&token=${token}`, {
    Origin: "chrome-extension://abcdefghijklmnop",
  });
  assert.equal(goodExt.statusCode, 101);
  goodExt.close?.();
});

test("leader/follower sharing routes calls across multiple MCP clients", async (context) => {
  const port = await getFreePort();
  const dir = mkdtempSync(join(tmpdir(), "kxmd-bb-leader-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const token = "c".repeat(64);
  const env = {
    KXMD_BROWSER_BRIDGE_PORT: String(port),
    KXMD_BROWSER_BRIDGE_TOKEN: token,
    KXMD_USER_CONFIG_DIR: dir,
  };

  const leader = await createBrowserBridgeClient(env);
  context.after(async () => await leader.close());
  assert.equal(leader.mode, "leader");

  const follower = await createBrowserBridgeClient(env);
  context.after(async () => await follower.close());
  assert.equal(follower.mode, "follower");

  const ext = await connectRawWs(port, `/?role=extension&token=${token}`, {
    Origin: "chrome-extension://test-extension-id",
  });
  assert.equal(ext.statusCode, 101);
  context.after(() => ext.close?.());

  ext.onMessage?.((raw) => {
    const msg = JSON.parse(raw) as { type: string; id: string; action: string; params: Record<string, unknown> };
    if (msg.type === "call") {
      ext.sendText?.(
        JSON.stringify({
          type: "response",
          id: msg.id,
          ok: true,
          result: { via: msg.action, echo: msg.params },
        }),
      );
    }
  });

  const res = await follower.call("eval", { expression: "1+1" });
  assert.deepEqual(res, { via: "eval", echo: { expression: "1+1" } });
});

test("dist/mcp-server.js executes all 10 kxmd_browser_* tools without a hub and returns native MCP image for screenshot", async (context) => {
  const port = await getFreePort();
  const token = "d".repeat(64);
  const isolated = isolatedMcpEnv({
    extra: {
      KXMD_BROWSER_BRIDGE_PORT: String(port),
      KXMD_BROWSER_BRIDGE_TOKEN: token,
    },
  });
  context.after(isolated.cleanup);

  const child = spawn(process.execPath, [resolve("plugins/kxmd/dist/mcp-server.js")], {
    cwd: isolated.cwd,
    env: isolated.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  isolated.track(child);

  const lines = createInterface({ input: child.stdout });
  context.after(() => lines.close());
  const pending = new Map<number, (val: Record<string, unknown>) => void>();
  lines.on("line", (line) => {
    const msg = JSON.parse(line) as Record<string, unknown>;
    if (typeof msg.id === "number") pending.get(msg.id)?.(msg);
  });

  let nextId = 1;
  const rpc = (method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolveRpc) => {
      const id = nextId++;
      pending.set(id, resolveRpc);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "browser-bridge-test", version: "1.0.0" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  // Calling kxmd_browser_status starts the relay lazily, even with no hub and no extension yet.
  const initialStatus = await rpc("tools/call", { name: "kxmd_browser_status", arguments: {} });
  const statusParsed = JSON.parse(((initialStatus.result as any).content[0].text) as string);
  assert.equal(statusParsed.mode, "leader");
  assert.equal(statusParsed.port, port);
  assert.equal(statusParsed.extensionConnected, false);

  // Connect mock Brave extension to the relay started by mcp-server.js.
  const ext = await connectRawWs(port, `/?role=extension&token=${token}`, {
    Origin: "chrome-extension://brave-mock-id",
  });
  assert.equal(ext.statusCode, 101);
  context.after(() => ext.close?.());

  const pngBase64 = Buffer.from("\x89PNG\r\n\x1a\nmock-png-bytes").toString("base64");
  const seenActions: string[] = [];
  ext.onMessage?.((raw) => {
    const msg = JSON.parse(raw) as { type: string; id: string; action: string; params: Record<string, unknown> };
    if (msg.type !== "call") return;
    seenActions.push(msg.action);
    let result: unknown = { ok: true, action: msg.action };
    if (msg.action === "status") {
      result = { attachedTabs: [{ tabId: 7, title: "Example", url: "https://example.com" }] };
    } else if (msg.action === "screenshot") {
      result = { tabId: 7, format: "png", mimeType: "image/png", data: pngBase64 };
    } else if (msg.action === "eval") {
      result = { tabId: 7, value: 42 };
    }
    ext.sendText?.(JSON.stringify({ type: "response", id: msg.id, ok: true, result }));
  });

  const liveStatus = await rpc("tools/call", { name: "kxmd_browser_status", arguments: {} });
  const liveStatusJson = JSON.parse(((liveStatus.result as any).content[0].text) as string);
  assert.equal(liveStatusJson.extensionConnected, true);
  assert.equal(liveStatusJson.attachedTabs[0].tabId, 7);

  const shotPath = join(isolated.cwd, "shots", "page.png");
  const shotRes = await rpc("tools/call", {
    name: "kxmd_browser_screenshot",
    arguments: { tabId: 7, savePath: shotPath },
  });
  const content = (shotRes.result as any).content as Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
  assert.equal(content[0]?.type, "image");
  assert.equal(content[0]?.mimeType, "image/png");
  assert.equal(content[0]?.data, pngBase64);
  const shotMeta = JSON.parse(content[1]!.text!);
  assert.equal(shotMeta.savedPath, shotPath);
  assert.equal(readFileSync(shotPath).toString("base64"), pngBase64);

  await rpc("tools/call", { name: "kxmd_browser_tabs", arguments: { action: "list" } });
  await rpc("tools/call", { name: "kxmd_browser_navigate", arguments: { url: "https://example.com" } });
  await rpc("tools/call", { name: "kxmd_browser_snapshot", arguments: {} });
  await rpc("tools/call", { name: "kxmd_browser_interact", arguments: { action: "click", selector: "#go" } });
  await rpc("tools/call", { name: "kxmd_browser_eval", arguments: { expression: "40 + 2" } });
  await rpc("tools/call", { name: "kxmd_browser_console", arguments: { level: "error" } });
  await rpc("tools/call", { name: "kxmd_browser_network", arguments: { onlyFailed: true } });
  await rpc("tools/call", { name: "kxmd_browser_network", arguments: { requestId: "req-1" } });
  await rpc("tools/call", { name: "kxmd_browser_cdp", arguments: { method: "DOM.getDocument" } });

  assert.deepEqual(seenActions, [
    "status",
    "screenshot",
    "list_tabs",
    "navigate",
    "snapshot",
    "click",
    "eval",
    "console_logs",
    "network_requests",
    "network_body",
    "cdp",
  ]);
});

test("read-only tool policy allows browser inspection tools and blocks mutating browser tools", () => {
  assert.equal(isToolAllowed("kxmd_browser_status", { preset: "read-only" }), true);
  assert.equal(isToolAllowed("kxmd_browser_snapshot", { preset: "read-only" }), true);
  assert.equal(isToolAllowed("kxmd_browser_screenshot", { preset: "read-only" }), true);
  assert.equal(isToolAllowed("kxmd_browser_console", { preset: "read-only" }), true);
  assert.equal(isToolAllowed("kxmd_browser_network", { preset: "read-only" }), true);

  assert.equal(isToolAllowed("kxmd_browser_tabs", { preset: "read-only" }), false);
  assert.equal(isToolAllowed("kxmd_browser_navigate", { preset: "read-only" }), false);
  assert.equal(isToolAllowed("kxmd_browser_interact", { preset: "read-only" }), false);
  assert.equal(isToolAllowed("kxmd_browser_eval", { preset: "read-only" }), false);
  assert.equal(isToolAllowed("kxmd_browser_cdp", { preset: "read-only" }), false);
});

test("/pair auto-pairs first extension ID (TOFU), rejects web origins, and rejects mismatched extension IDs", async (context) => {
  const port = await getFreePort();
  const dir = mkdtempSync(join(tmpdir(), "kxmd-bb-pair-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const token = "e".repeat(64);
  const extIdPath = join(dir, "browser-bridge.extension-id");
  const relay = await createRelayServer({
    port,
    token,
    tokenPath: join(dir, "browser-bridge.token"),
    extensionIdPath: extIdPath,
  });
  context.after(async () => await relay.close());

  const firstId = "a".repeat(32);
  const secondId = "b".repeat(32);

  // Non-extension origin must fail closed with 403 and no CORS allow header.
  const evilRes = await fetch(`http://127.0.0.1:${port}/pair`, {
    method: "POST",
    headers: {
      Origin: "https://evil.example",
      "X-Kxmd-Extension-Id": firstId,
    },
  });
  assert.equal(evilRes.status, 403);
  assert.equal(evilRes.headers.get("access-control-allow-origin"), null);

  // First extension origin succeeds and pins its ID at mode 0600.
  const okRes = await fetch(`http://127.0.0.1:${port}/pair`, {
    method: "POST",
    headers: {
      Origin: `chrome-extension://${firstId}`,
      "X-Kxmd-Extension-Id": firstId,
    },
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("access-control-allow-origin"), `chrome-extension://${firstId}`);
  const okBody = (await okRes.json()) as { ok: boolean; token: string; port: number; extensionId: string };
  assert.equal(okBody.ok, true);
  assert.equal(okBody.token, token);
  assert.equal(okBody.extensionId, firstId);
  assert.equal(readFileSync(extIdPath, "utf8").trim(), firstId);
  if (process.platform !== "win32") assert.equal(statSync(extIdPath).mode & 0o777, 0o600);

  // Same pinned extension ID can re-pair cleanly.
  const rePairRes = await fetch(`http://127.0.0.1:${port}/pair`, {
    method: "POST",
    headers: {
      Origin: `chrome-extension://${firstId}`,
      "X-Kxmd-Extension-Id": firstId,
    },
  });
  assert.equal(rePairRes.status, 200);

  // A different extension ID is rejected on both /pair and WS upgrade.
  const otherPairRes = await fetch(`http://127.0.0.1:${port}/pair`, {
    method: "POST",
    headers: {
      Origin: `chrome-extension://${secondId}`,
      "X-Kxmd-Extension-Id": secondId,
    },
  });
  assert.equal(otherPairRes.status, 403);

  const otherWs = await connectRawWs(port, `/?role=extension&token=${token}`, {
    Origin: `chrome-extension://${secondId}`,
  });
  assert.equal(otherWs.statusCode, 403);
});

function captureCli(): CliIo & { read: () => { stdout: string; stderr: string } } {
  let stdout = "";
  let stderr = "";
  return {
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    read: () => ({ stdout, stderr }),
  };
}

test("kxmd browser-bridge token prints the 64-hex secret and does not redact it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-bb-cli-"));
  try {
    const secret = "ab".repeat(32);
    const env = {
      KXMD_USER_CONFIG_DIR: dir,
      KXMD_STATE_HOME: dir,
      KXMD_LOGS_DIR: dir,
      KXMD_BROWSER_BRIDGE_TOKEN: secret,
    };
    const io = captureCli();
    const exit = await runCli(["browser-bridge", "token"], env, io);
    assert.equal(exit, 0);
    assert.equal(io.read().stdout, `${secret}\n`);
    assert.equal(existsSync(join(dir, "browser-bridge.token")), false);

    const jsonIo = captureCli();
    const jsonExit = await runCli(["browser-bridge", "token", "--json"], env, jsonIo);
    assert.equal(jsonExit, 0);
    const parsed = JSON.parse(jsonIo.read().stdout) as { schema: string; ok: boolean; command: string; token: string; tokenPath: string };
    assert.equal(parsed.schema, "kxmd.cli-result.v1");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.command, "browser-bridge.token");
    assert.equal(parsed.token, secret);
    assert.match(parsed.tokenPath, /browser-bridge\.token$/);

    const pathDir = mkdtempSync(join(tmpdir(), "kxmd-bb-cli-path-"));
    try {
      const pathIo = captureCli();
      const pathExit = await runCli(["browser-bridge", "token", "--path"], {
        KXMD_USER_CONFIG_DIR: pathDir,
        KXMD_STATE_HOME: pathDir,
        KXMD_LOGS_DIR: pathDir,
      }, pathIo);
      assert.equal(pathExit, 0);
      assert.equal(existsSync(join(pathDir, "browser-bridge.token")), false);
      assert.match(pathIo.read().stdout, /browser-bridge\.token/);
    } finally {
      rmSync(pathDir, { recursive: true, force: true });
    }

    const dryDir = mkdtempSync(join(tmpdir(), "kxmd-bb-cli-dry-"));
    try {
      const dryIo = captureCli();
      const dryExit = await runCli(["browser-bridge", "token", "--dry-run", "--json"], {
        KXMD_USER_CONFIG_DIR: dryDir,
        KXMD_STATE_HOME: dryDir,
        KXMD_LOGS_DIR: dryDir,
      }, dryIo);
      assert.equal(dryExit, 2);
      const dry = JSON.parse(dryIo.read().stderr) as { ok: boolean; error: string };
      assert.equal(dry.ok, false);
      assert.equal(dry.error, "dry_run_unsupported");
      assert.equal(existsSync(join(dryDir, "browser-bridge.token")), false);
    } finally {
      rmSync(dryDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
