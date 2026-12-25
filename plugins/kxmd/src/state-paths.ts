/**
 * Unified `~/.kxmd/` home layout and non-destructive legacy state migration.
 *
 * Converges the three OS-divergent user-state roots and `~/.config/kxmd` into
 * one portable root (`KXMD_HOME` if set and absolute, else `~/.kxmd`).
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "./sqlite.ts";

export const KXMD_HOME_SCHEMA = "kxmd.home-layout.v2" as const;
export const LEGACY_MIGRATION_META_KEY = "legacy_migration_receipt.v2" as const;

export interface KxmdHomeOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export interface KxmdHomeLayout {
  schema: typeof KXMD_HOME_SCHEMA;
  home: string;
  configFile: string;
  stateDbFile: string;
  workspacesDir: string;
  runDir: string;
  logsDir: string;
  bridgeSocketPath: string;
  nativeMessagingDir: string;
}

export interface LegacyMigrationOptions extends KxmdHomeOptions {
  platform?: NodeJS.Platform;
  legacyRoots?: readonly string[];
  now?: () => Date;
}

export interface MigratedLegacyFile {
  sourceRoot: string;
  relativePath: string;
  destinationPath: string;
  bytes: number;
}

export interface LegacyMigrationReceipt {
  schema: typeof KXMD_HOME_SCHEMA;
  home: string;
  sourceRoots: string[];
  migratedFiles: MigratedLegacyFile[];
  skippedFiles: string[];
  alreadyRecorded: boolean;
  recordedAt: string;
}

const SKIP_FILE_PREFIXES = ["state.sqlite"];
const SECRET_FILE_NAMES = new Set(["config", "config.json", "session.token", "credentials.json"]);

export function resolveBaseHome(options: KxmdHomeOptions = {}): string {
  const envHome = options.env?.HOME?.trim();
  if (options.homeDir) return resolve(options.homeDir);
  if (envHome && isAbsolute(envHome)) return resolve(envHome);
  return resolve(homedir());
}

/**
 * Resolve the single unified KXMD home directory.
 * Honors `KXMD_HOME` when set (must be an absolute path); otherwise `~/.kxmd`.
 */
export function resolveKxmdHome(options: KxmdHomeOptions = {}): string {
  const env = options.env ?? process.env;
  const explicit = env.KXMD_HOME?.trim();
  if (explicit) {
    if (!isAbsolute(explicit)) {
      throw new Error(`KXMD_HOME must be an absolute path (got: ${explicit})`);
    }
    return resolve(explicit);
  }
  return join(resolveBaseHome(options), ".kxmd");
}

/**
 * Return `true` when the unified V2 `~/.kxmd/` home is active: either
 * `KXMD_HOME` is explicitly set (non-empty) or `<home>/state.sqlite` exists.
 */
export function isKxmdV2HomeActive(options: KxmdHomeOptions = {}): boolean {
  const env = options.env ?? process.env;
  if (env.KXMD_HOME?.trim()) return true;
  try {
    return existsSync(join(resolveKxmdHome(options), "state.sqlite"));
  } catch {
    return false;
  }
}

/** True when `path` is a Windows named-pipe listen address (`\\.\pipe\...`). */
export function isWindowsNamedPipePath(path: string): boolean {
  return /^\\\\[.?]\\pipe\\/i.test(path);
}

/**
 * Local IPC endpoint for the browser bridge.
 * POSIX uses `~/.kxmd/run/bridge.sock`; Windows uses a named pipe derived from the home path.
 */
export function resolveBridgeListenPath(
  home: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    const id = createHash("sha256")
      .update(home.replaceAll("\\", "/").toLowerCase())
      .digest("hex")
      .slice(0, 16);
    return `\\\\.\\pipe\\kxmd-bridge-${id}`;
  }
  return join(home, "run", "bridge.sock");
}

/**
 * Compute the full canonical `~/.kxmd/` directory and file layout.
 */
export function resolveKxmdLayout(options: KxmdHomeOptions = {}): KxmdHomeLayout {
  const home = resolveKxmdHome(options);
  const runDir = join(home, "run");
  return {
    schema: KXMD_HOME_SCHEMA,
    home,
    configFile: join(home, "config.json"),
    stateDbFile: join(home, "state.sqlite"),
    workspacesDir: join(home, "workspaces"),
    runDir,
    logsDir: join(home, "logs"),
    bridgeSocketPath: resolveBridgeListenPath(home),
    nativeMessagingDir: join(runDir, "native-messaging"),
  };
}

function safeChmod(path: string, mode: number): void {
  if (process.platform === "win32") return;
  try {
    chmodSync(path, mode);
  } catch {
    // Best-effort on filesystems that do not enforce POSIX mode bits.
  }
}

/**
 * Create every directory in a resolved `KxmdHomeLayout` with private mode `0700`.
 */
export function ensureKxmdLayoutDirs(layout: KxmdHomeLayout): void {
  for (const dir of [
    layout.home,
    layout.workspacesDir,
    layout.runDir,
    layout.logsDir,
    layout.nativeMessagingDir,
  ]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    safeChmod(dir, 0o700);
  }
}

/**
 * Discover legacy KXMD config and OS-divergent state directories to import from.
 */
export function discoverLegacyRoots(options: LegacyMigrationOptions = {}): string[] {
  const env = options.env ?? process.env;
  const baseHome = resolveBaseHome(options);
  const platform = options.platform ?? process.platform;
  const targetHome = resolveKxmdHome(options);

  const candidates: string[] = [];

  const explicitConfig = (env.KXMD_CONFIG_DIR ?? env.KXMD_USER_CONFIG_DIR ?? "").trim();
  if (explicitConfig && isAbsolute(explicitConfig)) {
    candidates.push(resolve(explicitConfig));
  }
  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  candidates.push(
    xdgConfig && isAbsolute(xdgConfig)
      ? join(resolve(xdgConfig), "kxmd")
      : join(baseHome, ".config", "kxmd"),
  );

  const explicitState = env.KXMD_STATE_HOME?.trim();
  if (explicitState && isAbsolute(explicitState)) {
    candidates.push(resolve(explicitState));
  }
  if (platform === "darwin") {
    candidates.push(join(baseHome, "Library", "Application Support", "KXMD"));
  } else if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    const base = localAppData && isAbsolute(localAppData)
      ? resolve(localAppData)
      : join(baseHome, "AppData", "Local");
    candidates.push(join(base, "KXMD"));
  } else {
    const xdgState = env.XDG_STATE_HOME?.trim();
    candidates.push(
      xdgState && isAbsolute(xdgState)
        ? join(resolve(xdgState), "kxmd")
        : join(baseHome, ".local", "state", "kxmd"),
    );
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    const normalized = resolve(candidate);
    if (normalized === targetHome || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function legacyLabel(rootPath: string, index: number): string {
  const normalized = rootPath.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  if (normalized.endsWith("/.config/kxmd")) return "config-kxmd";
  if (normalized.endsWith("/library/application support/kxmd")) return "macos-app-support";
  if (normalized.endsWith("/appdata/local/kxmd")) return "windows-local-appdata";
  if (normalized.endsWith("/.local/state/kxmd")) return "linux-xdg-state";
  return `legacy-${index}`;
}

function walkRegularFiles(rootDir: string): { files: string[]; skipped: string[] } {
  const files: string[] = [];
  const skipped: string[] = [];

  const visit = (currentDir: string): void => {
    for (const entry of readdirSync(currentDir).sort()) {
      const fullPath = join(currentDir, entry);
      const lst = lstatSync(fullPath);
      if (lst.isSymbolicLink()) {
        skipped.push(fullPath);
        continue;
      }
      if (lst.isDirectory()) {
        visit(fullPath);
        continue;
      }
      if (!lst.isFile()) {
        skipped.push(fullPath);
        continue;
      }
      if (SKIP_FILE_PREFIXES.some((prefix) => entry.startsWith(prefix))) {
        skipped.push(fullPath);
        continue;
      }
      files.push(fullPath);
    }
  };

  visit(rootDir);
  return { files, skipped };
}

function isSensitiveFilename(filePath: string): boolean {
  const lower = filePath.replaceAll("\\", "/").split("/").pop()?.toLowerCase() ?? "";
  return SECRET_FILE_NAMES.has(lower) || lower.endsWith(".token");
}

function recordMigrationReceipt(stateDbFile: string, receipt: LegacyMigrationReceipt): void {
  const db = new DatabaseSync(stateDbFile);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS kv_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    db.prepare(`
      INSERT INTO kv_meta (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(LEGACY_MIGRATION_META_KEY, JSON.stringify(receipt), receipt.recordedAt);
  } finally {
    db.close();
  }
}

function readExistingReceipt(stateDbFile: string): LegacyMigrationReceipt | undefined {
  if (!existsSync(stateDbFile)) return undefined;
  const db = new DatabaseSync(stateDbFile, { readOnly: true });
  try {
    const row = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv_meta'",
    ).get();
    if (!row) return undefined;
    const saved = db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(LEGACY_MIGRATION_META_KEY);
    if (!saved || typeof saved.value !== "string") return undefined;
    return JSON.parse(saved.value) as LegacyMigrationReceipt;
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

/**
 * Idempotently and non-destructively copy legacy config/state files into
 * `<KXMD_HOME>/legacy-imports/<label>/`, recording a receipt in `state.sqlite`
 * while preserving every original file untouched.
 */
export function migrateLegacyStateToKxmdHome(options: LegacyMigrationOptions = {}): LegacyMigrationReceipt {
  const layout = resolveKxmdLayout(options);
  ensureKxmdLayoutDirs(layout);

  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const rawRoots = options.legacyRoots !== undefined
    ? options.legacyRoots.map((p) => resolve(p)).filter((p) => p !== layout.home)
    : discoverLegacyRoots(options);

  const existingRoots: string[] = [];
  const migratedFiles: MigratedLegacyFile[] = [];
  const skippedFiles: string[] = [];

  for (let i = 0; i < rawRoots.length; i += 1) {
    const root = rawRoots[i]!;
    if (!existsSync(root)) continue;
    const rootStat = lstatSync(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      skippedFiles.push(root);
      continue;
    }
    existingRoots.push(root);
    const label = legacyLabel(root, i);
    const walked = walkRegularFiles(root);
    skippedFiles.push(...walked.skipped);

    for (const sourceFile of walked.files) {
      const relPath = relative(root, sourceFile);
      const destinationPath = join(layout.home, "legacy-imports", label, relPath);
      if (existsSync(destinationPath)) {
        skippedFiles.push(sourceFile);
        continue;
      }
      mkdirSync(dirname(destinationPath), { recursive: true, mode: 0o700 });
      copyFileSync(sourceFile, destinationPath);
      if (isSensitiveFilename(sourceFile)) {
        safeChmod(destinationPath, 0o600);
      }
      migratedFiles.push({
        sourceRoot: root,
        relativePath: relPath.replaceAll("\\", "/"),
        destinationPath,
        bytes: statSync(destinationPath).size,
      });
    }
  }

  const prior = readExistingReceipt(layout.stateDbFile);
  const alreadyRecorded = Boolean(prior && migratedFiles.length === 0);

  const receipt: LegacyMigrationReceipt = {
    schema: KXMD_HOME_SCHEMA,
    home: layout.home,
    sourceRoots: existingRoots,
    migratedFiles,
    skippedFiles,
    alreadyRecorded,
    recordedAt: alreadyRecorded && prior ? prior.recordedAt : nowIso,
  };

  if (!alreadyRecorded) {
    recordMigrationReceipt(layout.stateDbFile, receipt);
  }
  return receipt;
}
