/** Runtime-portable SQLite constructor.
 *
 * Prefers Node's built-in `node:sqlite` (the supported runtime for the kxmd
 * CLI). Pi loads extensions inside its embedded Bun runtime, which does not
 * provide `node:sqlite`, so fall back to Bun's `bun:sqlite` there.
 *
 * The two runtimes differ in one option this codebase uses: Node spells the
 * flag `readOnly`, Bun spells it `readonly`. Options are normalized here so
 * callers keep using the Node spelling everywhere.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Node 22 still marks `node:sqlite` experimental and prints ExperimentalWarning
 * on first load. Node 24 does not. MCP clients and the Claude plugin spawn
 * `dist/mcp-server.js` with plain `node`, so that warning would land on the
 * stdio server's stderr. Drop only the SQLite warning; leave every other
 * process warning intact. `--disable-warning` cannot be set from a shebang,
 * and parent-process flags do not propagate to these children. */
function isSqliteExperimentalWarning(warning: string | Error, typeOrOptions: unknown): boolean {
  const message = typeof warning === "string" ? warning : warning.message;
  if (!message.startsWith("SQLite is an experimental feature")) return false;
  if (typeOrOptions === "ExperimentalWarning") return true;
  if (warning instanceof Error && warning.name === "ExperimentalWarning" && typeOrOptions === undefined) {
    return true;
  }
  return Boolean(
    typeOrOptions
    && typeof typeOrOptions === "object"
    && "type" in typeOrOptions
    && (typeOrOptions as { type?: unknown }).type === "ExperimentalWarning",
  );
}

function suppressSqliteExperimentalWarning(): void {
  const emitWarning = process.emitWarning.bind(process);
  process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
    if (isSqliteExperimentalWarning(warning, args[0])) return;
    (emitWarning as (next: string | Error, ...rest: unknown[]) => void)(warning, ...args);
  }) as typeof process.emitWarning;
}

suppressSqliteExperimentalWarning();

export interface DatabaseSyncOptions {
  readOnly?: boolean;
  [key: string]: unknown;
}

export interface StatementSync {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

type NativeDatabase = {
  prepare(sql: string): StatementSync;
  exec(sql: string): unknown;
  close(): void;
};

const requireFromHere = createRequire(import.meta.url);

function loadNative(): { Ctor: new (path: string, options?: object) => NativeDatabase; bun: boolean } {
  try {
    const mod = requireFromHere("node:sqlite") as { DatabaseSync?: new (path: string, options?: object) => NativeDatabase };
    if (mod.DatabaseSync) return { Ctor: mod.DatabaseSync, bun: false };
  } catch {
    // Not a Node runtime exposing node:sqlite (e.g. pi's embedded Bun).
  }
  try {
    const mod = requireFromHere("bun:sqlite") as
      | { DatabaseSync?: new (path: string, options?: object) => NativeDatabase; Database?: new (path: string, options?: object) => NativeDatabase }
      | undefined;
    const Ctor = mod?.DatabaseSync ?? mod?.Database;
    if (Ctor) return { Ctor, bun: true };
  } catch {
    // No bun:sqlite either.
  }
  throw new Error("kxmd: no supported sqlite module found (need node:sqlite or bun:sqlite)");
}

const native = loadNative();

export class DatabaseSync {
  private readonly inner: NativeDatabase;

  constructor(path: string, options?: DatabaseSyncOptions) {
    let normalized: object | undefined = options;
    if (native.bun && options) {
      const { readOnly, ...rest } = options;
      normalized = readOnly === undefined ? rest : { ...rest, readonly: readOnly };
    }
    this.inner = normalized === undefined ? new native.Ctor(path) : new native.Ctor(path, normalized);
  }

  prepare(sql: string): StatementSync {
    return this.inner.prepare(sql);
  }

  exec(sql: string): unknown {
    return this.inner.exec(sql);
  }

  close(): void {
    this.inner.close();
  }
}

/**
 * Open a database for reading without touching its directory. A plain
 * read-only open of a WAL database creates the `-wal` and `-shm` sidecars when
 * they are missing and leaves them behind. With no `-wal` present, the main
 * file already holds every committed page, so it is opened `immutable` (no
 * locks, no sidecars); a present `-wal` means a writer or un-checkpointed
 * frames, and the ordinary read-only open reads through them.
 */
export function openReadOnlyDatabase(path: string): DatabaseSync {
  if (existsSync(`${path}-wal`)) return new DatabaseSync(path, { readOnly: true });
  const uri = pathToFileURL(resolve(path));
  uri.searchParams.set("immutable", "1");
  return new DatabaseSync(uri.href, { readOnly: true });
}
