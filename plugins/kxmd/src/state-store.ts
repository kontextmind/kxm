/**
 * Consolidated WAL-mode SQLite state store (`~/.kxmd/state.sqlite`).
 *
 * Replaces scattered JSON binding files (`hub-binding.json`,
 * `repository-bindings.json`, and workspace watermarks) with one transactional,
 * secret-free relational store using the portable `DatabaseSync` adapter.
 */

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertNotRawSecretLiteral, isValidSecretRef } from "./auth-broker.ts";
import { DatabaseSync } from "./sqlite.ts";
import { discoverLegacyRoots, resolveKxmdLayout, type KxmdHomeOptions } from "./state-paths.ts";
import { assertValidWorkspaceUid } from "./workspace-uid.ts";

export const STATE_STORE_SCHEMA_VERSION = 1;

export interface WorkspaceRecord {
  workspaceUid: string;
  slug: string;
  lastKnownRoot: string;
  updatedAt: string;
}

export interface RepoBindingRecord {
  workspaceUid: string;
  repoId: string;
  hostPath: string;
}

export interface HubBindingRow {
  scope: string;
  url: string;
  cloud: boolean;
  tokenRef?: string;
  boundAt: string;
}

export interface SyncWatermarkRecord {
  workspaceUid: string;
  stream: string;
  cursor: string;
  updatedAt: string;
}

export interface BridgePeerRecord {
  profileId: string;
  browser: string;
  extensionId: string;
  connectedAt: string;
  tabCount: number;
}

export interface LegacyJsonImportSummary {
  hubBindingsImported: number;
  repoBindingsImported: number;
  watermarksImported: number;
  skippedEntries: string[];
}

export interface KxmdStateStoreOptions extends KxmdHomeOptions {
  dbPath?: string;
  now?: () => Date;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  workspace_uid TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  last_known_root TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repo_bindings (
  workspace_uid TEXT NOT NULL,
  repo_id TEXT NOT NULL,
  host_path TEXT NOT NULL,
  PRIMARY KEY (workspace_uid, repo_id),
  FOREIGN KEY (workspace_uid) REFERENCES workspaces(workspace_uid) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS hub_bindings (
  scope TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  cloud INTEGER NOT NULL DEFAULT 0,
  token_ref TEXT,
  bound_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_watermarks (
  workspace_uid TEXT NOT NULL,
  stream TEXT NOT NULL,
  cursor TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_uid, stream),
  FOREIGN KEY (workspace_uid) REFERENCES workspaces(workspace_uid) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bridge_peers (
  profile_id TEXT PRIMARY KEY,
  browser TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  connected_at TEXT NOT NULL,
  tab_count INTEGER NOT NULL DEFAULT 0
);
`;

function deterministicWorkspaceUid(seed: string): string {
  const hex = createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 24);
  return `ws_${hex}`;
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export class KxmdStateStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  constructor(options: KxmdStateStoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.dbPath = options.dbPath === ":memory:"
      ? ":memory:"
      : (options.dbPath ? resolve(options.dbPath) : resolveKxmdLayout(options).stateDbFile);
    if (this.dbPath !== ":memory:") {
      const parent = dirname(this.dbPath);
      mkdirSync(parent, { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA_SQL);
    this.db.prepare(`
      INSERT OR IGNORE INTO schema_migrations (version, applied_at)
      VALUES (?, ?)
    `).run(STATE_STORE_SCHEMA_VERSION, this.now().toISOString());
    if (this.dbPath !== ":memory:" && process.platform !== "win32") {
      try {
        chmodSync(this.dbPath, 0o600);
      } catch {
        // Ignore on filesystems without POSIX permissions.
      }
    }
  }

  getSchemaVersion(): number {
    const row = this.db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get();
    return Number(row?.version ?? 0);
  }

  setMeta(key: string, value: string): void {
    assertNotRawSecretLiteral(value, `kv_meta.${key}`);
    this.db.prepare(`
      INSERT INTO kv_meta (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, value, this.now().toISOString());
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(key);
    return typeof row?.value === "string" ? row.value : undefined;
  }

  deleteMeta(key: string): void {
    this.db.prepare("DELETE FROM kv_meta WHERE key = ?").run(key);
  }

  upsertWorkspace(input: {
    workspaceUid: string;
    slug: string;
    lastKnownRoot: string;
    updatedAt?: string;
  }): WorkspaceRecord {
    const workspaceUid = assertValidWorkspaceUid(input.workspaceUid);
    const updatedAt = input.updatedAt ?? this.now().toISOString();
    this.db.prepare(`
      INSERT INTO workspaces (workspace_uid, slug, last_known_root, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(workspace_uid) DO UPDATE SET
        slug = excluded.slug,
        last_known_root = excluded.last_known_root,
        updated_at = excluded.updated_at
    `).run(workspaceUid, input.slug, input.lastKnownRoot, updatedAt);
    return { workspaceUid, slug: input.slug, lastKnownRoot: input.lastKnownRoot, updatedAt };
  }

  getWorkspace(workspaceUid: string): WorkspaceRecord | undefined {
    const row = this.db.prepare(
      "SELECT workspace_uid, slug, last_known_root, updated_at FROM workspaces WHERE workspace_uid = ?",
    ).get(workspaceUid);
    if (!row) return undefined;
    return {
      workspaceUid: String(row.workspace_uid),
      slug: String(row.slug),
      lastKnownRoot: String(row.last_known_root),
      updatedAt: String(row.updated_at),
    };
  }

  listWorkspaces(): WorkspaceRecord[] {
    return this.db.prepare(
      "SELECT workspace_uid, slug, last_known_root, updated_at FROM workspaces ORDER BY workspace_uid",
    ).all().map((row) => ({
      workspaceUid: String(row.workspace_uid),
      slug: String(row.slug),
      lastKnownRoot: String(row.last_known_root),
      updatedAt: String(row.updated_at),
    }));
  }

  deleteWorkspace(workspaceUid: string): void {
    this.db.prepare("DELETE FROM workspaces WHERE workspace_uid = ?").run(workspaceUid);
  }

  upsertRepoBinding(input: RepoBindingRecord): RepoBindingRecord {
    const workspaceUid = assertValidWorkspaceUid(input.workspaceUid);
    this.db.prepare(`
      INSERT INTO repo_bindings (workspace_uid, repo_id, host_path)
      VALUES (?, ?, ?)
      ON CONFLICT(workspace_uid, repo_id) DO UPDATE SET host_path = excluded.host_path
    `).run(workspaceUid, input.repoId, input.hostPath);
    return { workspaceUid, repoId: input.repoId, hostPath: input.hostPath };
  }

  listRepoBindings(workspaceUid: string): RepoBindingRecord[] {
    return this.db.prepare(
      "SELECT workspace_uid, repo_id, host_path FROM repo_bindings WHERE workspace_uid = ? ORDER BY repo_id",
    ).all(workspaceUid).map((row) => ({
      workspaceUid: String(row.workspace_uid),
      repoId: String(row.repo_id),
      hostPath: String(row.host_path),
    }));
  }

  deleteRepoBinding(workspaceUid: string, repoId: string): void {
    this.db.prepare(
      "DELETE FROM repo_bindings WHERE workspace_uid = ? AND repo_id = ?",
    ).run(workspaceUid, repoId);
  }

  upsertHubBinding(input: {
    scope: string;
    url: string;
    cloud?: boolean;
    tokenRef?: string;
    boundAt?: string;
  }): HubBindingRow {
    const cloud = Boolean(input.cloud);
    const boundAt = input.boundAt ?? this.now().toISOString();
    let tokenRef: string | undefined;
    if (input.tokenRef !== undefined) {
      assertNotRawSecretLiteral(input.tokenRef, "hub_bindings.token_ref");
      if (!isValidSecretRef(input.tokenRef)) {
        throw new Error(`Invalid hub binding tokenRef: expected keychain://, op://, or env://`);
      }
      tokenRef = input.tokenRef;
    }
    this.db.prepare(`
      INSERT INTO hub_bindings (scope, url, cloud, token_ref, bound_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(scope) DO UPDATE SET
        url = excluded.url,
        cloud = excluded.cloud,
        token_ref = excluded.token_ref,
        bound_at = excluded.bound_at
    `).run(input.scope, input.url, cloud ? 1 : 0, tokenRef ?? null, boundAt);
    return {
      scope: input.scope,
      url: input.url,
      cloud,
      ...(tokenRef !== undefined ? { tokenRef } : {}),
      boundAt,
    };
  }

  getHubBinding(scope: string): HubBindingRow | undefined {
    const row = this.db.prepare(
      "SELECT scope, url, cloud, token_ref, bound_at FROM hub_bindings WHERE scope = ?",
    ).get(scope);
    if (!row) return undefined;
    const tokenRef = typeof row.token_ref === "string" ? row.token_ref : undefined;
    return {
      scope: String(row.scope),
      url: String(row.url),
      cloud: Number(row.cloud) === 1,
      ...(tokenRef !== undefined ? { tokenRef } : {}),
      boundAt: String(row.bound_at),
    };
  }

  listHubBindings(): HubBindingRow[] {
    return this.db.prepare(
      "SELECT scope, url, cloud, token_ref, bound_at FROM hub_bindings ORDER BY scope",
    ).all().map((row) => {
      const tokenRef = typeof row.token_ref === "string" ? row.token_ref : undefined;
      return {
        scope: String(row.scope),
        url: String(row.url),
        cloud: Number(row.cloud) === 1,
        ...(tokenRef !== undefined ? { tokenRef } : {}),
        boundAt: String(row.bound_at),
      };
    });
  }

  deleteHubBinding(scope: string): void {
    this.db.prepare("DELETE FROM hub_bindings WHERE scope = ?").run(scope);
  }

  setSyncWatermark(input: {
    workspaceUid: string;
    stream: string;
    cursor: string;
    updatedAt?: string;
  }): SyncWatermarkRecord {
    const workspaceUid = assertValidWorkspaceUid(input.workspaceUid);
    const updatedAt = input.updatedAt ?? this.now().toISOString();
    this.db.prepare(`
      INSERT INTO sync_watermarks (workspace_uid, stream, cursor, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(workspace_uid, stream) DO UPDATE SET
        cursor = excluded.cursor,
        updated_at = excluded.updated_at
    `).run(workspaceUid, input.stream, input.cursor, updatedAt);
    return { workspaceUid, stream: input.stream, cursor: input.cursor, updatedAt };
  }

  getSyncWatermark(workspaceUid: string, stream: string): SyncWatermarkRecord | undefined {
    const row = this.db.prepare(
      "SELECT workspace_uid, stream, cursor, updated_at FROM sync_watermarks WHERE workspace_uid = ? AND stream = ?",
    ).get(workspaceUid, stream);
    if (!row) return undefined;
    return {
      workspaceUid: String(row.workspace_uid),
      stream: String(row.stream),
      cursor: String(row.cursor),
      updatedAt: String(row.updated_at),
    };
  }

  listSyncWatermarks(workspaceUid: string): SyncWatermarkRecord[] {
    return this.db.prepare(
      "SELECT workspace_uid, stream, cursor, updated_at FROM sync_watermarks WHERE workspace_uid = ? ORDER BY stream",
    ).all(workspaceUid).map((row) => ({
      workspaceUid: String(row.workspace_uid),
      stream: String(row.stream),
      cursor: String(row.cursor),
      updatedAt: String(row.updated_at),
    }));
  }

  upsertBridgePeer(input: {
    profileId: string;
    browser: string;
    extensionId: string;
    connectedAt?: string;
    tabCount?: number;
  }): BridgePeerRecord {
    const connectedAt = input.connectedAt ?? this.now().toISOString();
    const tabCount = input.tabCount ?? 0;
    this.db.prepare(`
      INSERT INTO bridge_peers (profile_id, browser, extension_id, connected_at, tab_count)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(profile_id) DO UPDATE SET
        browser = excluded.browser,
        extension_id = excluded.extension_id,
        connected_at = excluded.connected_at,
        tab_count = excluded.tab_count
    `).run(input.profileId, input.browser, input.extensionId, connectedAt, tabCount);
    return {
      profileId: input.profileId,
      browser: input.browser,
      extensionId: input.extensionId,
      connectedAt,
      tabCount,
    };
  }

  getBridgePeer(profileId: string): BridgePeerRecord | undefined {
    const row = this.db.prepare(
      "SELECT profile_id, browser, extension_id, connected_at, tab_count FROM bridge_peers WHERE profile_id = ?",
    ).get(profileId);
    if (!row) return undefined;
    return {
      profileId: String(row.profile_id),
      browser: String(row.browser),
      extensionId: String(row.extension_id),
      connectedAt: String(row.connected_at),
      tabCount: Number(row.tab_count),
    };
  }

  listBridgePeers(): BridgePeerRecord[] {
    return this.db.prepare(
      "SELECT profile_id, browser, extension_id, connected_at, tab_count FROM bridge_peers ORDER BY profile_id",
    ).all().map((row) => ({
      profileId: String(row.profile_id),
      browser: String(row.browser),
      extensionId: String(row.extension_id),
      connectedAt: String(row.connected_at),
      tabCount: Number(row.tab_count),
    }));
  }

  deleteBridgePeer(profileId: string): void {
    this.db.prepare("DELETE FROM bridge_peers WHERE profile_id = ?").run(profileId);
  }

  /**
   * Import legacy JSON binding files (`hub-binding.json`,
   * `projects/<id>/repository-bindings.json`, and `watermarks.json`) without
   * storing any plaintext secrets.
   */
  importLegacyJsonState(options: {
    legacyRoots?: readonly string[];
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    platform?: NodeJS.Platform;
  } = {}): LegacyJsonImportSummary {
    const roots = options.legacyRoots !== undefined
      ? options.legacyRoots.map((r) => resolve(r))
      : discoverLegacyRoots(options);

    let hubBindingsImported = 0;
    let repoBindingsImported = 0;
    let watermarksImported = 0;
    const skippedEntries: string[] = [];

    for (const root of roots) {
      if (!existsSync(root)) continue;

      const hubFile = join(root, "hub-binding.json");
      const hubJson = readJsonObject(hubFile);
      if (hubJson && typeof hubJson.url === "string") {
        const cloudJson = readJsonObject(join(root, "hub-binding.cloud.json"));
        let tokenRef: string | undefined;
        const rawEnvName = typeof cloudJson?.tokenEnv === "string"
          ? cloudJson.tokenEnv.trim()
          : (typeof hubJson.tokenEnv === "string" ? hubJson.tokenEnv.trim() : "");
        if (rawEnvName) {
          const candidateRef = `env://${rawEnvName}`;
          if (isValidSecretRef(candidateRef)) tokenRef = candidateRef;
          else skippedEntries.push(`${hubFile}:tokenEnv`);
        }
        const boundAt = typeof hubJson.boundAt === "string" ? hubJson.boundAt : this.now().toISOString();
        const isCloud = hubJson.cloud === true || cloudJson?.cloud === true;
        this.upsertHubBinding({
          scope: isCloud ? "cloud" : "default",
          url: hubJson.url,
          cloud: isCloud,
          ...(tokenRef !== undefined ? { tokenRef } : {}),
          boundAt,
        });
        hubBindingsImported += 1;
      }

      const projectsDir = join(root, "projects");
      if (existsSync(projectsDir)) {
        for (const projectEntry of readdirSync(projectsDir).sort()) {
          const projectDir = join(projectsDir, projectEntry);
          const bindingFile = join(projectDir, "repository-bindings.json");
          const bindingJson = readJsonObject(bindingFile);
          if (bindingJson) {
            const rawUid = typeof bindingJson.workspaceUid === "string" ? bindingJson.workspaceUid : "";
            const workspaceUid = /^ws_[a-f0-9]{24}$/.test(rawUid)
              ? rawUid
              : deterministicWorkspaceUid(`${root}:${projectEntry}`);
            const lastKnownRoot = typeof bindingJson.projectRoot === "string"
              ? bindingJson.projectRoot
              : projectDir;
            this.upsertWorkspace({
              workspaceUid,
              slug: projectEntry,
              lastKnownRoot,
            });
            const repos = bindingJson.bindings ?? bindingJson.repositories;
            if (repos && typeof repos === "object" && !Array.isArray(repos)) {
              for (const [repoId, value] of Object.entries(repos as Record<string, unknown>)) {
                if (typeof value === "string" && value.trim()) {
                  this.upsertRepoBinding({ workspaceUid, repoId, hostPath: value.trim() });
                  repoBindingsImported += 1;
                } else {
                  skippedEntries.push(`${bindingFile}:${repoId}`);
                }
              }
            }
          }

          const wmFile = join(projectDir, "watermarks.json");
          const wmJson = readJsonObject(wmFile);
          if (wmJson) {
            const workspaceUid = /^ws_[a-f0-9]{24}$/.test(String(wmJson.workspaceUid ?? ""))
              ? String(wmJson.workspaceUid)
              : deterministicWorkspaceUid(`${root}:${projectEntry}`);
            if (!this.getWorkspace(workspaceUid)) {
              this.upsertWorkspace({ workspaceUid, slug: projectEntry, lastKnownRoot: projectDir });
            }
            const streams = wmJson.streams && typeof wmJson.streams === "object" && !Array.isArray(wmJson.streams)
              ? (wmJson.streams as Record<string, unknown>)
              : wmJson;
            for (const [stream, cursor] of Object.entries(streams)) {
              if (stream === "workspaceUid") continue;
              if (typeof cursor === "string" || typeof cursor === "number") {
                this.setSyncWatermark({ workspaceUid, stream, cursor: String(cursor) });
                watermarksImported += 1;
              } else {
                skippedEntries.push(`${wmFile}:${stream}`);
              }
            }
          }
        }
      }
    }

    return {
      hubBindingsImported,
      repoBindingsImported,
      watermarksImported,
      skippedEntries,
    };
  }

  close(): void {
    this.db.close();
  }
}
