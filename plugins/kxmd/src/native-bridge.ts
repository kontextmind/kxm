import { spawnSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, posix as posixPath, resolve, win32 as win32Path } from "node:path";
import type { Duplex } from "node:stream";

export const NATIVE_HOST_NAME = "com.kontextmind.kxmd.bridge";
export const MAX_NATIVE_MESSAGE_BYTES = 8 * 1024 * 1024;
const EXTENSION_ID_RE = /^[a-z]{32}$/;

export interface NativeMessagingManifest {
  name: string;
  description: string;
  path: string;
  type: "stdio";
  allowed_origins: string[];
}

export interface BuildNativeManifestOptions {
  hostBinaryPath: string;
  extensionIds: readonly string[];
  description?: string;
}

export interface NativeMessagingManifestPath {
  browser: "chrome" | "brave" | "chromium";
  path: string;
}

export interface InstallNativeHostOptions {
  hostBinaryPath: string;
  extensionIds: readonly string[];
  platform?: NodeJS.Platform;
  homeDir?: string;
  manifestPaths?: readonly string[];
  description?: string;
}

export interface InstallNativeHostResult {
  hostName: string;
  manifest: NativeMessagingManifest;
  writtenPaths: string[];
}

/** Build a Chromium Native Messaging host manifest restricted to pinned extension IDs. */
export function buildNativeMessagingManifest(
  options: BuildNativeManifestOptions,
): NativeMessagingManifest {
  const hostPath = options.hostBinaryPath.trim();
  if (!hostPath || !isAbsolute(hostPath)) {
    throw new Error(`hostBinaryPath must be an absolute path: ${options.hostBinaryPath}`);
  }
  const ids = options.extensionIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  if (ids.length === 0) {
    throw new Error("At least one Chromium extension ID is required");
  }
  const uniqueIds = Array.from(new Set(ids));
  for (const id of uniqueIds) {
    if (!EXTENSION_ID_RE.test(id)) {
      throw new Error(`Invalid Chromium extension ID: ${id}`);
    }
  }
  return {
    name: NATIVE_HOST_NAME,
    description: options.description?.trim() || "KXMD Browser Bridge Native Messaging Host",
    path: resolve(hostPath),
    type: "stdio",
    allowed_origins: uniqueIds.map((id) => `chrome-extension://${id}/`),
  };
}

const WINDOWS_NATIVE_MESSAGING_REGISTRY_ROOTS = [
  "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts",
  "HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts",
  "HKCU\\Software\\Chromium\\NativeMessagingHosts",
] as const;

function joinNativeMessagingPath(platform: NodeJS.Platform, ...parts: string[]): string {
  return platform === "win32" ? win32Path.join(...parts) : posixPath.join(...parts);
}

/** Resolve Native Messaging host manifest paths for Chrome, Brave, and Chromium. */
export function resolveNativeMessagingManifestPaths(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = homedir(),
): NativeMessagingManifestPath[] {
  const fileName = `${NATIVE_HOST_NAME}.json`;
  if (platform === "darwin") {
    const base = joinNativeMessagingPath(platform, homeDir, "Library", "Application Support");
    return [
      { browser: "chrome", path: joinNativeMessagingPath(platform, base, "Google", "Chrome", "NativeMessagingHosts", fileName) },
      { browser: "brave", path: joinNativeMessagingPath(platform, base, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts", fileName) },
      { browser: "chromium", path: joinNativeMessagingPath(platform, base, "Chromium", "NativeMessagingHosts", fileName) },
    ];
  }
  if (platform === "linux") {
    const base = joinNativeMessagingPath(platform, homeDir, ".config");
    return [
      { browser: "chrome", path: joinNativeMessagingPath(platform, base, "google-chrome", "NativeMessagingHosts", fileName) },
      { browser: "brave", path: joinNativeMessagingPath(platform, base, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts", fileName) },
      { browser: "chromium", path: joinNativeMessagingPath(platform, base, "chromium", "NativeMessagingHosts", fileName) },
    ];
  }
  if (platform === "win32") {
    // Windows looks up the host in HKCU; the manifest file itself may live anywhere.
    const manifestPath = joinNativeMessagingPath(
      platform,
      homeDir,
      ".kxmd",
      "run",
      "native-messaging",
      fileName,
    );
    return [
      { browser: "chrome", path: manifestPath },
      { browser: "brave", path: manifestPath },
      { browser: "chromium", path: manifestPath },
    ];
  }
  return [];
}

export function windowsNativeMessagingRegistryKeys(): string[] {
  return WINDOWS_NATIVE_MESSAGING_REGISTRY_ROOTS.map((root) => `${root}\\${NATIVE_HOST_NAME}`);
}

function registerWindowsNativeMessagingHost(manifestPath: string): void {
  for (const key of windowsNativeMessagingRegistryKeys()) {
    const result = spawnSync(
      "reg",
      ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"],
      { encoding: "utf8", windowsHide: true },
    );
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout || `exit ${result.status}`).trim();
      throw new Error(`Failed to register Native Messaging host ${key}: ${detail}`);
    }
  }
}

export function unregisterWindowsNativeMessagingHost(): void {
  if (process.platform !== "win32") return;
  for (const key of windowsNativeMessagingRegistryKeys()) {
    spawnSync("reg", ["delete", key, "/f"], { encoding: "utf8", windowsHide: true });
  }
}

export interface WriteNativeHostShimOptions {
  shimPath: string;
  nodePath: string;
  cliScriptPath: string;
}

function assertNotSymlinkTarget(targetPath: string): void {
  let info;
  try {
    info = lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  if (info.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlink target: ${targetPath}`);
  }
}

function quoteShSingle(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function quoteCmdArg(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/**
 * Write an executable native-host wrapper invoking
 * `<nodePath> <cliScriptPath> browser native-host` for Chromium.
 * POSIX uses a mode-0700 `sh` script; Windows writes a `.cmd` launcher.
 */
export function writeNativeHostShim(options: WriteNativeHostShimOptions): string {
  const shimPath = resolve(options.shimPath);
  const nodePath = options.nodePath.trim();
  const cliScriptPath = options.cliScriptPath.trim();
  if (!isAbsolute(shimPath)) {
    throw new Error(`shimPath must be an absolute path: ${options.shimPath}`);
  }
  if (!nodePath || !isAbsolute(nodePath)) {
    throw new Error(`nodePath must be an absolute path: ${options.nodePath}`);
  }
  if (!cliScriptPath || !isAbsolute(cliScriptPath)) {
    throw new Error(`cliScriptPath must be an absolute path: ${options.cliScriptPath}`);
  }
  assertNotSymlinkTarget(shimPath);
  mkdirSync(dirname(shimPath), { recursive: true, mode: 0o700 });
  const content = process.platform === "win32"
    ? [
      "@echo off",
      `${quoteCmdArg(nodePath)} ${quoteCmdArg(cliScriptPath)} browser native-host %*`,
      "",
    ].join("\r\n")
    : [
      "#!/usr/bin/env sh",
      `exec ${quoteShSingle(nodePath)} ${quoteShSingle(cliScriptPath)} browser native-host "$@"`,
      "",
    ].join("\n");
  writeFileSync(shimPath, content, { encoding: "utf8", mode: 0o700 });
  try {
    chmodSync(shimPath, 0o700);
  } catch {
    // Ignore on filesystems without POSIX permissions.
  }
  return shimPath;
}

/** Write the Native Messaging host manifest for all resolved browser directories. */
export function installNativeMessagingHost(
  options: InstallNativeHostOptions,
): InstallNativeHostResult {
  const manifestOptions: BuildNativeManifestOptions = {
    hostBinaryPath: options.hostBinaryPath,
    extensionIds: options.extensionIds,
    ...(options.description !== undefined ? { description: options.description } : {}),
  };
  const manifest = buildNativeMessagingManifest(manifestOptions);
  const platform = options.platform ?? process.platform;
  const targets = options.manifestPaths
    ? options.manifestPaths.map((p) => resolve(p))
    : resolveNativeMessagingManifestPaths(
      platform,
      options.homeDir ?? homedir(),
    ).map((entry) => entry.path);

  if (targets.length === 0) {
    throw new Error(`No Native Messaging manifest paths available for platform: ${platform}`);
  }

  const body = `${JSON.stringify(manifest, null, 2)}\n`;
  const writtenPaths: string[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    if (seen.has(target)) continue;
    seen.add(target);
    assertNotSymlinkTarget(target);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, body, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(target, 0o600);
    } catch {
      // Ignore on filesystems without POSIX permissions.
    }
    writtenPaths.push(target);
  }
  if (platform === "win32" && process.platform === "win32" && writtenPaths[0]) {
    registerWindowsNativeMessagingHost(writtenPaths[0]);
  }
  return {
    hostName: NATIVE_HOST_NAME,
    manifest,
    writtenPaths,
  };
}

/** Encode a JSON message with Chromium's 4-byte UInt32LE length prefix. */
export function encodeNativeMessage(
  message: unknown,
  maxBytes: number = MAX_NATIVE_MESSAGE_BYTES,
): Buffer {
  const payload = Buffer.isBuffer(message)
    ? message
    : Buffer.from(JSON.stringify(message), "utf8");
  if (payload.length === 0) {
    throw new RangeError("Native message payload cannot be empty");
  }
  if (payload.length > maxBytes) {
    throw new RangeError(`Native message exceeds maximum frame size (${payload.length} > ${maxBytes})`);
  }
  const frame = Buffer.allocUnsafe(4 + payload.length);
  frame.writeUInt32LE(payload.length, 0);
  payload.copy(frame, 4);
  return frame;
}

/** Incremental decoder for Chromium's 4-byte UInt32LE length-prefixed JSON stream. */
export class NativeMessageReader {
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private readonly maxBytes: number;

  constructor(maxBytes: number = MAX_NATIVE_MESSAGE_BYTES) {
    this.maxBytes = maxBytes;
  }

  get pendingBytes(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
  }

  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];

    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (length === 0) {
        this.buffer = Buffer.alloc(0);
        throw new RangeError("Native message frame length must be greater than zero");
      }
      if (length > this.maxBytes) {
        this.buffer = Buffer.alloc(0);
        throw new RangeError(`Native message exceeds maximum frame size (${length} > ${this.maxBytes})`);
      }
      if (this.buffer.length < 4 + length) {
        break;
      }
      const payload = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      messages.push(JSON.parse(payload.toString("utf8")));
    }

    return messages;
  }
}

export interface BridgeNativeStdioOptions {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  socketPath: string;
  maxBytes?: number;
  socketFactory?: (socketPath: string) => Duplex;
  onError?: (err: Error) => void;
}

export interface BridgeNativeStdioHandle {
  readonly socket: Duplex;
  readonly closed: Promise<void>;
  close: () => Promise<void>;
}

/**
 * Bridge Chromium Native Messaging stdio (4-byte UInt32LE length-prefixed JSON)
 * bi-directionally to a local Unix domain socket using newline-delimited JSON.
 */
export function bridgeNativeStdioToSocket(
  options: BridgeNativeStdioOptions,
): BridgeNativeStdioHandle {
  const maxBytes = options.maxBytes ?? MAX_NATIVE_MESSAGE_BYTES;
  const reader = new NativeMessageReader(maxBytes);
  const socket: Duplex = options.socketFactory
    ? options.socketFactory(options.socketPath)
    : createConnection({ path: options.socketPath });
  let socketBuf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let finished = false;

  const reportError = (err: unknown): void => {
    const normalized = err instanceof Error ? err : new Error(String(err));
    options.onError?.(normalized);
  };

  let resolveClosed!: () => void;
  const closed = new Promise<void>((res) => {
    resolveClosed = res;
  });

  const cleanup = (): void => {
    if (finished) return;
    finished = true;
    options.stdin.off("data", onStdinData);
    options.stdin.off("end", onStdinEnd);
    socket.off("data", onSocketData);
    socket.off("error", onSocketError);
    socket.off("close", cleanup);
    if (!socket.destroyed) socket.destroy();
    resolveClosed();
  };

  const onStdinData = (chunk: Buffer | string): void => {
    if (finished) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    let decoded: unknown[];
    try {
      decoded = reader.push(buf);
    } catch (err) {
      reportError(err);
      cleanup();
      return;
    }
    for (const msg of decoded) {
      if (!socket.destroyed) {
        socket.write(`${JSON.stringify(msg)}\n`);
      }
    }
  };

  const onStdinEnd = (): void => {
    if (!socket.destroyed) socket.end();
  };

  const onSocketData = (chunk: Buffer): void => {
    if (finished) return;
    socketBuf = socketBuf.length === 0 ? chunk : Buffer.concat([socketBuf, chunk]);
    if (socketBuf.length > maxBytes) {
      reportError(new RangeError(`Unix socket buffer exceeds maximum frame size (${socketBuf.length} > ${maxBytes})`));
      cleanup();
      return;
    }
    while (true) {
      const nl = socketBuf.indexOf(0x0a);
      if (nl === -1) break;
      const line = socketBuf.subarray(0, nl).toString("utf8").trim();
      socketBuf = socketBuf.subarray(nl + 1);
      if (!line) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        const frame = encodeNativeMessage(parsed, maxBytes);
        options.stdout.write(frame);
      } catch (err) {
        reportError(err);
        cleanup();
        return;
      }
    }
  };

  const onSocketError = (err: Error): void => {
    reportError(err);
    cleanup();
  };

  options.stdin.on("data", onStdinData);
  options.stdin.on("end", onStdinEnd);
  socket.on("data", onSocketData);
  socket.on("error", onSocketError);
  socket.on("close", cleanup);

  return {
    socket,
    closed,
    async close() {
      cleanup();
      await closed;
    },
  };
}
