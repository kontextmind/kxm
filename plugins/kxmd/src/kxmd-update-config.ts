import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  KXMD_UPDATE_SCHEMA,
  KxmdUpdateConfigError,
  type KxmdUpdateConfig,
} from "./kxmd-update.ts";
import { kxmdUserStateRoot } from "./bindings.ts";

export function loadKxmdUpdateConfig(env: NodeJS.ProcessEnv = process.env): KxmdUpdateConfig {
  const path = join(kxmdUserStateRoot({ env }), "update.yaml");
  if (!existsSync(path)) return { schema: KXMD_UPDATE_SCHEMA, auto: false, source: "npm" };
  let parsed: unknown;
  try {
    parsed = parseYaml(readFileSync(path, "utf8"));
  } catch {
    throw new KxmdUpdateConfigError("update.yaml is not valid YAML");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new KxmdUpdateConfigError("update.yaml must be a mapping");
  }
  const row = parsed as Record<string, unknown>;
  const allowed = new Set(["schema", "auto", "source"]);
  for (const key of Object.keys(row)) {
    if (!allowed.has(key)) throw new KxmdUpdateConfigError(`update.yaml unknown field ${key}`);
  }
  if (row.schema !== KXMD_UPDATE_SCHEMA) {
    throw new KxmdUpdateConfigError("update.yaml schema must be kxmd.update.v1");
  }
  if (typeof row.auto !== "boolean") {
    throw new KxmdUpdateConfigError("update.yaml auto must be a boolean");
  }
  const source = row.source === undefined ? "npm" : row.source;
  if (source !== "npm" && source !== "github") {
    throw new KxmdUpdateConfigError("update.yaml source must be npm or github");
  }
  return { schema: KXMD_UPDATE_SCHEMA, auto: row.auto, source };
}
