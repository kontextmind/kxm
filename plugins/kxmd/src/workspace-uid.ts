/**
 * Immutable per-workspace UID identity (`ws_<24-hex>`) and runtime directory mapping.
 *
 * Only the tiny immutable identity file `<projectRoot>/.kxmd/workspace.json` lives
 * inside the repository; all mutable runtime data (`runs/`, `cache/`, `snapshots/`)
 * lives under `~/.kxmd/workspaces/<workspaceUid>/`, surviving directory moves,
 * git worktrees, and multiple clones.
 */

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveKxmdLayout, type KxmdHomeOptions } from "./state-paths.ts";

export const WORKSPACE_IDENTITY_SCHEMA = "kxmd.workspace-identity.v2" as const;
export const WORKSPACE_UID_RE = /^ws_[a-f0-9]{24}$/;

export interface WorkspaceIdentityRecord {
  schema: typeof WORKSPACE_IDENTITY_SCHEMA;
  workspaceUid: string;
  createdAt: string;
  projectSlug?: string;
}

export interface EnsureWorkspaceUidOptions {
  projectSlug?: string;
  now?: () => Date;
  randomBytesFn?: (size: number) => Buffer;
}

export interface WorkspaceRuntimeDirs {
  workspaceUid: string;
  root: string;
  runsDir: string;
  cacheDir: string;
  snapshotsDir: string;
}

export function workspaceIdentityPath(projectRoot: string): string {
  return join(resolve(projectRoot), ".kxmd", "workspace.json");
}

export function assertValidWorkspaceUid(workspaceUid: string): string {
  if (!WORKSPACE_UID_RE.test(workspaceUid)) {
    throw new Error(`Invalid workspaceUid '${workspaceUid}': expected ws_<24 lowercase hex chars>`);
  }
  return workspaceUid;
}

function parseIdentityRecord(raw: string, filePath: string): WorkspaceIdentityRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Malformed workspace identity JSON at ${filePath}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid workspace identity object at ${filePath}`);
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.schema !== WORKSPACE_IDENTITY_SCHEMA) {
    throw new Error(`Unsupported workspace identity schema at ${filePath}`);
  }
  if (typeof rec.workspaceUid !== "string" || !WORKSPACE_UID_RE.test(rec.workspaceUid)) {
    throw new Error(`Invalid workspaceUid in ${filePath}`);
  }
  if (typeof rec.createdAt !== "string" || rec.createdAt.trim() === "") {
    throw new Error(`Missing createdAt in ${filePath}`);
  }
  const slug = typeof rec.projectSlug === "string" && rec.projectSlug.trim() !== ""
    ? rec.projectSlug.trim()
    : undefined;
  return {
    schema: WORKSPACE_IDENTITY_SCHEMA,
    workspaceUid: rec.workspaceUid,
    createdAt: rec.createdAt,
    ...(slug !== undefined ? { projectSlug: slug } : {}),
  };
}

/**
 * Read the immutable workspace identity from `<projectRoot>/.kxmd/workspace.json`.
 * Returns `undefined` when the file does not exist yet.
 */
export function readWorkspaceUid(projectRoot: string): WorkspaceIdentityRecord | undefined {
  const filePath = workspaceIdentityPath(projectRoot);
  if (!existsSync(filePath)) return undefined;
  return parseIdentityRecord(readFileSync(filePath, "utf8"), filePath);
}

/**
 * Return the existing immutable workspace identity, or atomically create a new
 * `ws_<24-hex>` record in `<projectRoot>/.kxmd/workspace.json`.
 */
export function ensureWorkspaceUid(
  projectRoot: string,
  options: EnsureWorkspaceUidOptions = {},
): WorkspaceIdentityRecord {
  const existing = readWorkspaceUid(projectRoot);
  if (existing) return existing;

  const dir = join(resolve(projectRoot), ".kxmd");
  mkdirSync(dir, { recursive: true });

  const genBytes = options.randomBytesFn ?? randomBytes;
  const workspaceUid = `ws_${genBytes(12).toString("hex")}`;
  assertValidWorkspaceUid(workspaceUid);

  const createdAt = (options.now?.() ?? new Date()).toISOString();
  const slug = options.projectSlug?.trim();
  const record: WorkspaceIdentityRecord = {
    schema: WORKSPACE_IDENTITY_SCHEMA,
    workspaceUid,
    createdAt,
    ...(slug ? { projectSlug: slug } : {}),
  };

  const target = workspaceIdentityPath(projectRoot);
  const tmpPath = join(dir, `.workspace-${process.pid}-${genBytes(4).toString("hex")}.tmp`);
  writeFileSync(tmpPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  renameSync(tmpPath, target);
  return record;
}

/**
 * Resolve mutable runtime directories under `~/.kxmd/workspaces/<workspaceUid>/`.
 */
export function resolveWorkspaceRuntimeDir(
  workspaceUid: string,
  options: KxmdHomeOptions = {},
): WorkspaceRuntimeDirs {
  const validUid = assertValidWorkspaceUid(workspaceUid);
  const layout = resolveKxmdLayout(options);
  const root = join(layout.workspacesDir, validUid);
  return {
    workspaceUid: validUid,
    root,
    runsDir: join(root, "runs"),
    cacheDir: join(root, "cache"),
    snapshotsDir: join(root, "snapshots"),
  };
}

/**
 * Create the per-workspace runtime directories with mode `0700`.
 */
export function ensureWorkspaceRuntimeDirs(
  workspaceUid: string,
  options: KxmdHomeOptions = {},
): WorkspaceRuntimeDirs {
  const dirs = resolveWorkspaceRuntimeDir(workspaceUid, options);
  for (const dir of [dirs.root, dirs.runsDir, dirs.cacheDir, dirs.snapshotsDir]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      try {
        chmodSync(dir, 0o700);
      } catch {
        // Ignore on filesystems without POSIX permissions.
      }
    }
  }
  return dirs;
}
