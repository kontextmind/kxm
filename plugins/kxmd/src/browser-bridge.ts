import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultKxmdUserConfigDir } from "./config.ts";

export const DEFAULT_BROWSER_BRIDGE_HOST = "127.0.0.1";
export const DEFAULT_BROWSER_BRIDGE_PORT = 17339;
const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export type BridgeRole = "extension" | "mcp";

export interface BrowserBridgeStatus {
  mode: "leader" | "follower";
  host: string;
  port: number;
  listening: boolean;
  extensionConnected: boolean;
  followerCount: number;
  extensionDir: string;
  tokenPath: string;
}

export interface BrowserBridgeClient {
  readonly mode: "leader" | "follower";
  readonly port: number;
  call: (action: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;
  getStatus: () => BrowserBridgeStatus;
  close: () => Promise<void>;
}

/** Resolve where the persistent browser-bridge auth token is stored. */
export function resolveBrowserBridgeTokenPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.KXMD_BROWSER_BRIDGE_TOKEN_PATH?.trim();
  if (override) return resolve(override);
  const configDir = defaultKxmdUserConfigDir(env);
  return join(configDir, "browser-bridge.token");
}

/** Resolve where the TOFU-pinned Chrome/Brave extension ID is stored. */
export function resolveBrowserBridgeExtensionIdPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(resolveBrowserBridgeTokenPath(env)), "browser-bridge.extension-id");
}

/** Return the shared bridge token, generating a 0600 32-byte hex secret on first use. */
export function getOrCreateBrowserBridgeToken(env: NodeJS.ProcessEnv = process.env): string {
  const envToken = env.KXMD_BROWSER_BRIDGE_TOKEN?.trim();
  if (envToken) return envToken;
  const tokenPath = resolveBrowserBridgeTokenPath(env);
  if (existsSync(tokenPath)) {
    const existing = readFileSync(tokenPath, "utf8").trim();
    if (existing) return existing;
  }
  mkdirSync(dirname(tokenPath), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  writeFileSync(tokenPath, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tokenPath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX permissions.
  }
  return token;
}

/** Resolve the loopback WebSocket relay port. */
export function resolveBrowserBridgePort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.KXMD_BROWSER_BRIDGE_PORT?.trim();
  if (!raw) return DEFAULT_BROWSER_BRIDGE_PORT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid KXMD_BROWSER_BRIDGE_PORT: ${raw}`);
  }
  return parsed;
}

/** Locate the bundled Brave/Chromium MV3 extension directory from src or dist. */
export function resolveBrowserExtensionDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "..", "browser-extension"),
    resolve(here, "browser-extension"),
    resolve(here, "..", "..", "plugins", "kxmd", "browser-extension"),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "manifest.json"))) return candidate;
  }
  return candidates[0]!;
}

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Minimal RFC 6455 server-side WebSocket connection over Node's upgraded socket. */
class WsConnection {
  private readonly socket: Socket;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private fragments: Buffer<ArrayBufferLike>[] = [];
  private fragmentOpcode = 0;
  private closed = false;
  onMessage?: (text: string) => void;
  onClose?: () => void;

  constructor(socket: Socket) {
    this.socket = socket;
    this.socket.setNoDelay(true);
    this.socket.on("data", (chunk: Buffer) => this.handleData(chunk));
    this.socket.on("error", () => this.finish());
    this.socket.on("close", () => this.finish());
    this.socket.on("end", () => this.finish());
  }

  get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed;
  }

  sendText(text: string): void {
    if (!this.isOpen) return;
    this.socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
  }

  sendJson(value: unknown): void {
    this.sendText(JSON.stringify(value));
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    try {
      const reasonBuf = Buffer.from(reason, "utf8");
      const payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      this.socket.end(encodeWsFrame(0x8, payload));
    } catch {
      this.socket.destroy();
    }
    this.onClose?.();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.();
  }

  private handleData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(64 * 1024 * 1024)) {
          this.close(1009, "Message too large");
          return;
        }
        length = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + length) return;

      const maskKey = masked ? this.buffer.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length));
      this.buffer = this.buffer.subarray(offset + length);

      if (maskKey) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] = payload[i]! ^ maskKey[i % 4]!;
        }
      }

      if (opcode === 0x8) {
        this.close(1000, "Client closed");
        return;
      }
      if (opcode === 0x9) {
        if (this.isOpen) this.socket.write(encodeWsFrame(0xA, payload));
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (opcode === 0x1) this.onMessage?.(payload.toString("utf8"));
        } else {
          this.fragmentOpcode = opcode;
          this.fragments = [payload];
        }
      } else if (opcode === 0x0) {
        this.fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragments);
          const op = this.fragmentOpcode;
          this.fragments = [];
          this.fragmentOpcode = 0;
          if (op === 0x1) this.onMessage?.(full.toString("utf8"));
        }
      }
    }
  }
}

export interface RelayServerOptions {
  host?: string;
  port?: number;
  token: string;
  extensionDir?: string;
  tokenPath?: string;
  extensionIdPath?: string;
}

export interface RelayServerHandle extends BrowserBridgeClient {
  readonly server: Server;
}

function rejectUpgrade(socket: Socket, status = 403, message = "Forbidden"): void {
  try {
    socket.write(
      `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${message}`,
    );
  } finally {
    socket.destroy();
  }
}

/**
 * Start the loopback WebSocket relay server.
 * Only authenticates `role=extension` (requiring `chrome-extension://` Origin + valid token)
 * and `role=mcp` (requiring valid token and no browser Origin).
 */
export async function createRelayServer(options: RelayServerOptions): Promise<RelayServerHandle> {
  const host = options.host ?? DEFAULT_BROWSER_BRIDGE_HOST;
  const requestedPort = options.port ?? DEFAULT_BROWSER_BRIDGE_PORT;
  const token = options.token;
  const extensionDir = options.extensionDir ?? resolveBrowserExtensionDir();
  const tokenPath = options.tokenPath ?? resolveBrowserBridgeTokenPath();
  const extensionIdPath = options.extensionIdPath ?? join(dirname(tokenPath), "browser-bridge.extension-id");

  let extensionConn: WsConnection | undefined;
  const followers = new Set<WsConnection>();
  const pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function failAllPending(reason: string): void {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  }

  function callExtension(
    action: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30000,
  ): Promise<unknown> {
    if (!extensionConn?.isOpen) {
      return Promise.reject(
        new Error(
          `Brave browser extension is not connected on ws://${host}:${actualPort}. `
          + `Load unpacked extension at "${extensionDir}", run "kxmd browser-bridge token", `
          + "and paste the token into the extension popup.",
        ),
      );
    }
    const id = randomUUID();
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectCall(new Error(`Browser extension timed out after ${timeoutMs}ms on action "${action}"`));
      }, timeoutMs);
      pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
      extensionConn!.sendJson({ type: "call", id, action, params });
    });
  }

  function parseExtensionOrigin(origin: string | undefined): string | undefined {
    if (!origin) return undefined;
    const match = /^chrome-extension:\/\/([a-z]{32})$/.exec(origin);
    return match ? match[1] : undefined;
  }

  function readPinnedExtensionId(): string | undefined {
    if (!existsSync(extensionIdPath)) return undefined;
    const id = readFileSync(extensionIdPath, "utf8").trim();
    return /^[a-z]{32}$/.test(id) ? id : undefined;
  }

  function pinExtensionId(extensionId: string): void {
    mkdirSync(dirname(extensionIdPath), { recursive: true, mode: 0o700 });
    writeFileSync(extensionIdPath, `${extensionId}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(extensionIdPath, 0o600);
    } catch {
      // Ignore on filesystems without POSIX permissions.
    }
  }

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${host}:${requestedPort}`);
    if (reqUrl.pathname === "/pair") {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
      const originId = parseExtensionOrigin(origin);
      if (!originId || !origin) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Chrome/Brave extension origin required" }));
        return;
      }
      const corsHeaders: Record<string, string> = {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "content-type, x-kxmd-extension-id",
        Vary: "Origin",
      };
      if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
        return;
      }
      const headerId = typeof req.headers["x-kxmd-extension-id"] === "string"
        ? req.headers["x-kxmd-extension-id"].trim()
        : "";
      if (headerId !== originId) {
        res.writeHead(403, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Mismatched extension ID header" }));
        return;
      }
      const pinnedId = readPinnedExtensionId();
      if (pinnedId && pinnedId !== originId) {
        res.writeHead(403, { ...corsHeaders, "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: false,
            error: "Another extension ID is already paired; delete browser-bridge.extension-id to reset",
          }),
        );
        return;
      }
      if (!pinnedId) {
        pinExtensionId(originId);
      }
      res.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, token, port: actualPort, extensionId: originId }));
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("kxmd-browser-bridge WebSocket endpoint only");
  });

  server.on("upgrade", (req: IncomingMessage, socket: Socket) => {
    const reqUrl = new URL(req.url ?? "/", `http://${host}:${requestedPort}`);
    const role = reqUrl.searchParams.get("role");
    const providedToken = reqUrl.searchParams.get("token") ?? "";
    const origin = req.headers.origin;

    if (!safeTokenEqual(providedToken, token)) {
      rejectUpgrade(socket, 403, "Invalid token");
      return;
    }
    if (role === "extension") {
      if (!origin || !origin.startsWith("chrome-extension://")) {
        rejectUpgrade(socket, 403, "Extension origin required");
        return;
      }
      const pinnedId = readPinnedExtensionId();
      if (pinnedId && origin !== `chrome-extension://${pinnedId}`) {
        rejectUpgrade(socket, 403, "Extension ID mismatch with pinned pairing");
        return;
      }
    } else if (role === "mcp") {
      if (origin) {
        rejectUpgrade(socket, 403, "Browser origin rejected for mcp role");
        return;
      }
    } else {
      rejectUpgrade(socket, 403, "Invalid role");
      return;
    }

    const wsKey = req.headers["sec-websocket-key"];
    if (typeof wsKey !== "string" || !wsKey) {
      rejectUpgrade(socket, 400, "Missing Sec-WebSocket-Key");
      return;
    }
    const accept = createHash("sha1").update(`${wsKey}${WS_MAGIC_GUID}`).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n"
      + "Upgrade: websocket\r\n"
      + "Connection: Upgrade\r\n"
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const conn = new WsConnection(socket);

    if (role === "extension") {
      if (extensionConn && extensionConn !== conn) {
        const previous = extensionConn;
        extensionConn = undefined;
        failAllPending("Browser extension reconnected");
        previous.close(1000, "Replaced by newer extension connection");
      }
      extensionConn = conn;
      conn.onMessage = (raw) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.type === "ping") {
          conn.sendJson({ type: "pong", ts: Date.now() });
          return;
        }
        if (msg.type === "response" && typeof msg.id === "string") {
          const waiter = pending.get(msg.id);
          if (!waiter) return;
          pending.delete(msg.id);
          clearTimeout(waiter.timer);
          if (msg.ok) {
            waiter.resolve(msg.result);
          } else {
            waiter.reject(new Error(typeof msg.error === "string" ? msg.error : "Browser extension error"));
          }
        }
      };
      conn.onClose = () => {
        if (extensionConn === conn) {
          extensionConn = undefined;
          failAllPending("Browser extension disconnected");
        }
      };
      conn.sendJson({ type: "welcome", role: "extension", version: "0.1.0" });
      return;
    }

    followers.add(conn);
    conn.onMessage = (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === "ping") {
        conn.sendJson({ type: "pong", ts: Date.now() });
        return;
      }
      if (msg.type === "status" && typeof msg.id === "string") {
        conn.sendJson({ type: "response", id: msg.id, ok: true, result: getStatus() });
        return;
      }
      if (msg.type === "call" && typeof msg.id === "string" && typeof msg.action === "string") {
        const timeoutMs = typeof msg.timeoutMs === "number" ? msg.timeoutMs : 30000;
        const params = msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {};
        callExtension(msg.action, params, timeoutMs)
          .then((result) => {
            conn.sendJson({ type: "response", id: msg.id, ok: true, result });
          })
          .catch((error) => {
            conn.sendJson({
              type: "response",
              id: msg.id,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            });
          });
      }
    };
    conn.onClose = () => {
      followers.delete(conn);
    };
    conn.sendJson({ type: "welcome", role: "mcp", version: "0.1.0" });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      rejectListen(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;

  function getStatus(): BrowserBridgeStatus {
    return {
      mode: "leader",
      host,
      port: actualPort,
      listening: server.listening,
      extensionConnected: Boolean(extensionConn?.isOpen),
      followerCount: followers.size,
      extensionDir,
      tokenPath,
    };
  }

  return {
    mode: "leader",
    port: actualPort,
    server,
    call: callExtension,
    getStatus,
    async close() {
      failAllPending("Relay server closed");
      extensionConn?.close(1000, "Server shutting down");
      for (const follower of followers) follower.close(1000, "Server shutting down");
      followers.clear();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

/**
 * Connect as leader if the relay port is free, or as a follower MCP client if another
 * KXMD session already owns the loopback relay.
 */
export async function createBrowserBridgeClient(
  env: NodeJS.ProcessEnv = process.env,
): Promise<BrowserBridgeClient> {
  const host = DEFAULT_BROWSER_BRIDGE_HOST;
  const port = resolveBrowserBridgePort(env);
  const token = getOrCreateBrowserBridgeToken(env);
  const extensionDir = resolveBrowserExtensionDir();
  const tokenPath = resolveBrowserBridgeTokenPath(env);

  try {
    return await createRelayServer({ host, port, token, extensionDir, tokenPath });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") {
      throw error;
    }
  }

  // Another KXMD process owns the relay; attach as an authenticated follower.
  const wsUrl = `ws://${host}:${port}/?role=mcp&token=${encodeURIComponent(token)}`;
  let ws: WebSocket | undefined;
  let connecting: Promise<WebSocket> | undefined;
  let closed = false;
  const pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function failAll(reason: string): void {
    for (const [id, waiter] of pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
      pending.delete(id);
    }
  }

  async function ensureSocket(): Promise<WebSocket> {
    if (closed) throw new Error("Browser bridge follower is closed");
    if (ws && ws.readyState === WebSocket.OPEN) return ws;
    if (connecting) return connecting;

    connecting = new Promise<WebSocket>((resolveWs, rejectWs) => {
      const socket = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        socket.close();
        rejectWs(new Error(`Timed out connecting to KXMD browser bridge follower at ws://${host}:${port}`));
      }, 5000);

      socket.addEventListener("open", () => {
        clearTimeout(timer);
        ws = socket;
        resolveWs(socket);
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        rejectWs(new Error(`Failed to connect to KXMD browser bridge relay at ws://${host}:${port}`));
      });
      socket.addEventListener("close", () => {
        if (ws === socket) ws = undefined;
        failAll("Disconnected from browser bridge relay");
      });
      socket.addEventListener("message", (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.type === "response" && typeof msg.id === "string") {
          const waiter = pending.get(msg.id);
          if (!waiter) return;
          pending.delete(msg.id);
          clearTimeout(waiter.timer);
          if (msg.ok) waiter.resolve(msg.result);
          else waiter.reject(new Error(typeof msg.error === "string" ? msg.error : "Browser bridge error"));
        }
      });
    });

    try {
      return await connecting;
    } finally {
      connecting = undefined;
    }
  }

  await ensureSocket();

  async function callFollower(
    action: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30000,
  ): Promise<unknown> {
    const socket = await ensureSocket();
    const id = randomUUID();
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectCall(new Error(`Browser bridge call "${action}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
      socket.send(JSON.stringify({ type: "call", id, action, params, timeoutMs }));
    });
  }

  return {
    mode: "follower",
    port,
    call: callFollower,
    getStatus(): BrowserBridgeStatus {
      return {
        mode: "follower",
        host,
        port,
        listening: false,
        extensionConnected: false,
        followerCount: 1,
        extensionDir,
        tokenPath,
      };
    },
    async close() {
      closed = true;
      failAll("Follower closed");
      ws?.close();
      ws = undefined;
    },
  };
}

let sharedBridge: BrowserBridgeClient | undefined;
let sharedBridgeStarting: Promise<BrowserBridgeClient> | undefined;

export async function getSharedBrowserBridge(
  env: NodeJS.ProcessEnv = process.env,
): Promise<BrowserBridgeClient> {
  if (sharedBridge) return sharedBridge;
  if (sharedBridgeStarting) return sharedBridgeStarting;
  sharedBridgeStarting = createBrowserBridgeClient(env).then((client) => {
    sharedBridge = client;
    return client;
  });
  try {
    return await sharedBridgeStarting;
  } finally {
    sharedBridgeStarting = undefined;
  }
}

export async function shutdownSharedBrowserBridge(): Promise<void> {
  const client = sharedBridge ?? (await sharedBridgeStarting?.catch(() => undefined));
  sharedBridge = undefined;
  sharedBridgeStarting = undefined;
  await client?.close();
}

function asOptionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Dispatch one of the 10 `kxmd_browser_*` tools through the shared relay bridge. */
export async function executeBrowserTool(
  toolName: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<unknown> {
  const bridge = await getSharedBrowserBridge(env);

  if (toolName === "kxmd_browser_status") {
    const relayStatus = bridge.getStatus();
    if (bridge.mode === "leader" && !relayStatus.extensionConnected) {
      return {
        ...relayStatus,
        attachedTabs: [],
        hint:
          "Load the Brave extension from extensionDir, run `kxmd browser-bridge token`, "
          + "and paste the token into the extension popup to connect.",
      };
    }
    try {
      const extStatus = asOptionalRecord(await bridge.call("status", {}, 5000)) ?? {};
      return {
        ...relayStatus,
        extensionConnected: true,
        ...extStatus,
      };
    } catch (error) {
      return {
        ...relayStatus,
        extensionConnected: false,
        attachedTabs: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  switch (toolName) {
    case "kxmd_browser_tabs": {
      const action = typeof args.action === "string" ? args.action : "list";
      if (action === "list") return await bridge.call("list_tabs", {});
      if (action === "open") return await bridge.call("open_tab", args);
      if (action === "close") return await bridge.call("close_tab", args);
      if (action === "attach") return await bridge.call("attach_tab", args);
      if (action === "detach") return await bridge.call("detach_tab", args);
      throw new Error(`Unsupported kxmd_browser_tabs action: ${action}`);
    }
    case "kxmd_browser_navigate":
      return await bridge.call("navigate", args, 45000);
    case "kxmd_browser_snapshot":
      return await bridge.call("snapshot", args);
    case "kxmd_browser_interact": {
      const action = typeof args.action === "string" ? args.action : "";
      const timeoutMs = typeof args.timeoutMs === "number" ? args.timeoutMs + 5000 : 30000;
      if (action === "click") return await bridge.call("click", args);
      if (action === "type") return await bridge.call("type", args);
      if (action === "press_key") return await bridge.call("press_key", args);
      if (action === "wait_for") return await bridge.call("wait_for", args, timeoutMs);
      throw new Error(`Unsupported kxmd_browser_interact action: ${action}`);
    }
    case "kxmd_browser_eval":
      return await bridge.call("eval", args);
    case "kxmd_browser_screenshot": {
      const res = asOptionalRecord(await bridge.call("screenshot", args, 45000));
      if (!res || typeof res.data !== "string") {
        throw new Error("Browser extension returned an invalid screenshot payload");
      }
      const format = res.format === "jpeg" ? "jpeg" : "png";
      const mimeType = typeof res.mimeType === "string" ? res.mimeType : `image/${format}`;
      const buf = Buffer.from(res.data, "base64");
      let savedPath: string | undefined;
      if (typeof args.savePath === "string" && args.savePath.trim()) {
        savedPath = resolve(args.savePath.trim());
        mkdirSync(dirname(savedPath), { recursive: true });
        writeFileSync(savedPath, buf);
      }
      return {
        _mcpImage: { data: res.data, mimeType },
        tabId: res.tabId,
        format,
        bytes: buf.length,
        ...(savedPath ? { savedPath } : {}),
      };
    }
    case "kxmd_browser_console":
      return await bridge.call("console_logs", args);
    case "kxmd_browser_network":
      if (typeof args.requestId === "string" && args.requestId.trim()) {
        return await bridge.call("network_body", args);
      }
      return await bridge.call("network_requests", args);
    case "kxmd_browser_cdp":
      return await bridge.call("cdp", args);
    default:
      throw new Error(`Unknown browser tool: ${toolName}`);
  }
}
