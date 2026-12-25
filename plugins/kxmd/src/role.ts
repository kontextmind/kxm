/**
 * KXMD role files (kxmd.role.v2).
 * Global (~/.config/kxmd/roles/) and local (.kxmd/roles/) files. A local id overrides a global one.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { repoConfigDirectory, userConfigDirectory } from "./config.ts";

export const KXMD_ROLE_SCHEMA = "kxmd.role.v2" as const;

export type KxmdRolePurpose = "writer" | "planner" | "reviewer-arch" | "reviewer-cli" | "experiment";
export type KxmdRolePermission = "edit" | "read-only";
export type KxmdRoleOutputStyle = "terse" | "default";
export type KxmdRoleEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface KxmdRosterEntry {
  route: string;
  effort?: KxmdRoleEffort | undefined;
  mode?: "headless" | "interactive" | "either" | undefined;
}

export interface KxmdRoleToolPolicy {
  preset?: string | undefined;
  allow?: string[] | undefined;
  deny?: string[] | undefined;
}

export interface KxmdTemplateContract {
  template: string;
  schema?: string | undefined;
}

export interface KxmdRoleFallback {
  onError?: Array<"rate_limit" | "transport" | "provider_unavailable" | "context_overflow" | "quota_below_reserve"> | undefined;
  maxSwitches?: number | undefined;
  revert?: "next_run" | "never" | undefined;
}

export interface KxmdRolePolicy {
  vendorIndependenceRequired?: boolean | undefined;
  maxTransitions?: number | undefined;
  requiresGateVerification?: boolean | undefined;
  fallback?: KxmdRoleFallback | undefined;
}

export interface KxmdRoleDefinition {
  schema: typeof KXMD_ROLE_SCHEMA;
  id: string;
  purpose: KxmdRolePurpose;
  permission: KxmdRolePermission;
  description: string;
  outputStyle?: KxmdRoleOutputStyle | undefined;
  extends?: string | undefined;
  skills?: string[] | undefined;
  tools?: KxmdRoleToolPolicy | undefined;
  produces?: KxmdTemplateContract[] | undefined;
  consumes?: KxmdTemplateContract[] | undefined;
  roster: KxmdRosterEntry[];
  policy?: KxmdRolePolicy | undefined;
}

export interface KxmdRoleSummary {
  id: string;
  purpose?: KxmdRolePurpose | undefined;
  permission?: KxmdRolePermission | undefined;
  description: string;
  scope: "global" | "local" | "overridden";
  filePath: string;
  skills: string[];
  toolsCount: number;
  roster: KxmdRosterEntry[];
  primaryRoute?: string | undefined;
}

const ROLE_PURPOSES: readonly KxmdRolePurpose[] = ["writer", "planner", "reviewer-arch", "reviewer-cli", "experiment"];

export function rolePurposeForId(id: string): KxmdRolePurpose {
  return (ROLE_PURPOSES as readonly string[]).includes(id) ? id as KxmdRolePurpose : "experiment";
}

export function rolesDirectory(
  scope: "global" | "local",
  repoRoot = process.cwd(),
  userConfigDir?: string,
): string {
  if (scope === "global") {
    return join(userConfigDirectory(userConfigDir), "roles");
  }
  return join(repoConfigDirectory(repoRoot), "roles");
}

export function ensureRolesDirectory(
  scope: "global" | "local",
  repoRoot = process.cwd(),
  userConfigDir?: string,
): string {
  const dir = rolesDirectory(scope, repoRoot, userConfigDir);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function parseRoleFile(filePath: string): KxmdRoleDefinition | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = parse(raw) as Partial<KxmdRoleDefinition>;
    if (!parsed || typeof parsed !== "object" || parsed.schema !== KXMD_ROLE_SCHEMA) {
      return undefined;
    }
    const id = parsed.id || filePath.replace(/^.*[\\/]/, "").replace(/\.ya?ml$/i, "");
    const purpose = parsed.purpose ?? rolePurposeForId(id);
    const permission = parsed.permission ?? (purpose === "writer" ? "edit" : "read-only");
    const outputStyle = parsed.outputStyle === "terse" || parsed.outputStyle === "default"
      ? parsed.outputStyle
      : undefined;
    return {
      schema: KXMD_ROLE_SCHEMA,
      id,
      purpose,
      permission,
      description: parsed.description || "",
      ...(outputStyle ? { outputStyle } : {}),
      ...(parsed.extends ? { extends: parsed.extends } : {}),
      skills: Array.isArray(parsed.skills) ? parsed.skills : [],
      tools: parsed.tools,
      produces: parsed.produces,
      consumes: parsed.consumes,
      roster: Array.isArray(parsed.roster) ? parsed.roster : [],
      policy: parsed.policy,
    };
  } catch {
    return undefined;
  }
}

export function listRoles(options: {
  scope?: "all" | "global" | "local" | undefined;
  repoRoot?: string | undefined;
  userConfigDir?: string | undefined;
} = {}): KxmdRoleSummary[] {
  const scopeFilter = options.scope ?? "all";
  const repoRoot = options.repoRoot ?? process.cwd();
  const globalDir = rolesDirectory("global", repoRoot, options.userConfigDir);
  const localDir = rolesDirectory("local", repoRoot, options.userConfigDir);

  const localRoles = new Map<string, { role: KxmdRoleDefinition; filePath: string }>();
  if (scopeFilter !== "global" && existsSync(localDir)) {
    for (const entry of readdirSync(localDir)) {
      if (entry.endsWith(".yaml") || entry.endsWith(".yml")) {
        const filePath = join(localDir, entry);
        const parsed = parseRoleFile(filePath);
        if (parsed) {
          localRoles.set(parsed.id, { role: parsed, filePath });
        }
      }
    }
  }

  const globalRoles = new Map<string, { role: KxmdRoleDefinition; filePath: string }>();
  if (scopeFilter !== "local" && existsSync(globalDir)) {
    for (const entry of readdirSync(globalDir)) {
      if (entry.endsWith(".yaml") || entry.endsWith(".yml")) {
        const filePath = join(globalDir, entry);
        const parsed = parseRoleFile(filePath);
        if (parsed) {
          globalRoles.set(parsed.id, { role: parsed, filePath });
        }
      }
    }
  }

  const result: KxmdRoleSummary[] = [];

  // 1. Process local roles
  for (const [id, { role, filePath }] of localRoles) {
    const isOverridden = globalRoles.has(id);
    const primary = role.roster[0];
    result.push({
      id,
      purpose: role.purpose,
      permission: role.permission,
      description: role.description,
      scope: isOverridden ? "overridden" : "local",
      filePath,
      skills: role.skills ?? [],
      toolsCount: (role.tools?.allow?.length ?? 0),
      roster: role.roster,
      primaryRoute: primary?.route,
    });
  }

  // 2. Process global roles not in local (or if scope is global only)
  for (const [id, { role, filePath }] of globalRoles) {
    if (scopeFilter === "global" || !localRoles.has(id)) {
      const primary = role.roster[0];
      result.push({
        id,
        purpose: role.purpose,
        permission: role.permission,
        description: role.description,
        scope: "global",
        filePath,
        skills: role.skills ?? [],
        toolsCount: (role.tools?.allow?.length ?? 0),
        roster: role.roster,
        primaryRoute: primary?.route,
      });
    }
  }

  result.sort((a, b) => a.id.localeCompare(b.id));
  return result;
}

export function getRole(
  roleId: string,
  options: {
    scope?: "all" | "global" | "local" | undefined;
    repoRoot?: string | undefined;
    userConfigDir?: string | undefined;
  } = {},
): { role: KxmdRoleDefinition; scope: "global" | "local"; filePath: string } | undefined {
  const scope = options.scope ?? "all";
  const repoRoot = options.repoRoot ?? process.cwd();

  // Check local first if allowed
  if (scope !== "global") {
    const localDir = rolesDirectory("local", repoRoot, options.userConfigDir);
    const localFile = join(localDir, `${roleId}.yaml`);
    const parsed = parseRoleFile(localFile);
    if (parsed) return { role: parsed, scope: "local", filePath: localFile };
  }

  // Check global
  if (scope !== "local") {
    const globalDir = rolesDirectory("global", repoRoot, options.userConfigDir);
    const globalFile = join(globalDir, `${roleId}.yaml`);
    const parsed = parseRoleFile(globalFile);
    if (parsed) return { role: parsed, scope: "global", filePath: globalFile };
  }

  return undefined;
}

export function addRole(
  role: KxmdRoleDefinition,
  options: {
    scope?: "global" | "local" | undefined;
    repoRoot?: string | undefined;
    userConfigDir?: string | undefined;
    overwrite?: boolean | undefined;
    dryRun?: boolean | undefined;
  } = {},
): { id: string; filePath: string; scope: "global" | "local" } {
  const scope = options.scope ?? "local";
  const repoRoot = options.repoRoot ?? process.cwd();
  const dir = options.dryRun
    ? rolesDirectory(scope, repoRoot, options.userConfigDir)
    : ensureRolesDirectory(scope, repoRoot, options.userConfigDir);
  const filePath = join(dir, `${role.id}.yaml`);

  if (existsSync(filePath) && !options.overwrite) {
    throw new Error(`role_already_exists: role '${role.id}' already exists at ${filePath}`);
  }

  if (!options.dryRun) writeFileSync(filePath, stringify(role), "utf8");
  return { id: role.id, filePath, scope };
}

export function removeRole(
  roleId: string,
  options: {
    scope?: "global" | "local" | undefined;
    repoRoot?: string | undefined;
    userConfigDir?: string | undefined;
    dryRun?: boolean | undefined;
  } = {},
): { id: string; removed: boolean; filePath: string; scope: "global" | "local" } {
  const scope = options.scope ?? "local";
  const repoRoot = options.repoRoot ?? process.cwd();
  const dir = rolesDirectory(scope, repoRoot, options.userConfigDir);
  const filePath = join(dir, `${roleId}.yaml`);

  if (!existsSync(filePath)) {
    throw new Error(`role_not_found: role '${roleId}' not found in ${scope} directory (${filePath})`);
  }

  if (options.dryRun) return { id: roleId, removed: false, filePath, scope };
  rmSync(filePath);
  return { id: roleId, removed: true, filePath, scope };
}

export function modifyRole(
  roleId: string,
  updates: Partial<KxmdRoleDefinition>,
  options: {
    scope?: "global" | "local" | undefined;
    repoRoot?: string | undefined;
    userConfigDir?: string | undefined;
    dryRun?: boolean | undefined;
  } = {},
): { id: string; role: KxmdRoleDefinition; filePath: string; scope: "global" | "local" } {
  const target = getRole(roleId, { scope: options.scope, repoRoot: options.repoRoot, userConfigDir: options.userConfigDir });
  if (!target) {
    throw new Error(`role_not_found: role '${roleId}' does not exist`);
  }

  const updated: KxmdRoleDefinition = {
    ...target.role,
    ...updates,
    schema: KXMD_ROLE_SCHEMA,
    id: roleId, // preserve identity
  };

  const scope = options.scope ?? target.scope;
  const repoRoot = options.repoRoot ?? process.cwd();
  const dir = options.dryRun
    ? rolesDirectory(scope, repoRoot, options.userConfigDir)
    : ensureRolesDirectory(scope, repoRoot, options.userConfigDir);
  const filePath = join(dir, `${roleId}.yaml`);

  if (!options.dryRun) writeFileSync(filePath, stringify(updated), "utf8");
  return { id: roleId, role: updated, filePath, scope };
}

export type KxmdProvenanceSource = "default" | "global" | "local" | `extends:${string}`;

export interface KxmdRosterEntryWithProvenance extends KxmdRosterEntry {
  source: KxmdProvenanceSource;
}

export interface KxmdResolvedRole {
  role: KxmdRoleDefinition;
  scope: "global" | "local";
  filePath: string;
  extendsChain: string[];
  provenance: {
    fields: Record<string, KxmdProvenanceSource>;
    roster: KxmdRosterEntryWithProvenance[];
  };
}

/** Resolve a role definition with `extends` inheritance (cycle-guarded) and per-field provenance. */
export function resolveRoleWithProvenance(
  roleId: string,
  options: {
    scope?: "all" | "global" | "local" | undefined;
    repoRoot?: string | undefined;
    userConfigDir?: string | undefined;
  } = {},
): KxmdResolvedRole | undefined {
  const leaf = getRole(roleId, options);
  if (!leaf) return undefined;

  const extendsChain: string[] = [];
  const seen = new Set<string>([leaf.role.id]);
  const parents: KxmdRoleDefinition[] = [];
  let cursor = leaf.role.extends;
  while (cursor) {
    if (seen.has(cursor)) {
      throw new Error(`role_extends_cycle: ${[...seen, cursor].join(" -> ")}`);
    }
    const parent = getRole(cursor, {
      scope: "all",
      repoRoot: options.repoRoot,
      userConfigDir: options.userConfigDir,
    });
    if (!parent) {
      throw new Error(`role_extends_unknown: role '${leaf.role.id}' extends unknown role '${cursor}'`);
    }
    seen.add(cursor);
    extendsChain.push(parent.role.id);
    parents.push(parent.role);
    cursor = parent.role.extends;
  }

  const fields: Record<string, KxmdProvenanceSource> = {
    schema: leaf.scope,
    id: leaf.scope,
    purpose: leaf.scope,
    permission: leaf.scope,
    description: leaf.scope,
    outputStyle: leaf.role.outputStyle !== undefined ? leaf.scope : "default",
    skills: (leaf.role.skills?.length ?? 0) > 0 ? leaf.scope : "default",
  };
  if (leaf.role.extends !== undefined) fields.extends = leaf.scope;
  if (leaf.role.tools !== undefined) fields.tools = leaf.scope;
  if (leaf.role.policy !== undefined) fields.policy = leaf.scope;

  let mergedSkills = [...(leaf.role.skills ?? [])];
  let mergedTools = leaf.role.tools;
  let mergedPolicy = leaf.role.policy;
  let mergedOutputStyle = leaf.role.outputStyle;

  const roster: KxmdRosterEntryWithProvenance[] = leaf.role.roster.map((entry) => ({
    ...entry,
    source: leaf.scope,
  }));

  for (const parent of parents) {
    const parentSource: KxmdProvenanceSource = `extends:${parent.id}`;
    if (mergedOutputStyle === undefined && parent.outputStyle !== undefined) {
      mergedOutputStyle = parent.outputStyle;
      fields.outputStyle = parentSource;
    }
    if (mergedSkills.length === 0 && (parent.skills?.length ?? 0) > 0) {
      mergedSkills = [...(parent.skills ?? [])];
      fields.skills = parentSource;
    }
    if (mergedTools === undefined && parent.tools !== undefined) {
      mergedTools = parent.tools;
      fields.tools = parentSource;
    }
    if (mergedPolicy === undefined && parent.policy !== undefined) {
      mergedPolicy = parent.policy;
      fields.policy = parentSource;
    }
    for (const entry of parent.roster) {
      if (!roster.some((existing) => existing.route === entry.route)) {
        roster.push({ ...entry, source: parentSource });
      }
    }
  }

  const resolvedRole: KxmdRoleDefinition = {
    ...leaf.role,
    ...(mergedOutputStyle !== undefined ? { outputStyle: mergedOutputStyle } : {}),
    skills: mergedSkills,
    ...(mergedTools !== undefined ? { tools: mergedTools } : {}),
    ...(mergedPolicy !== undefined ? { policy: mergedPolicy } : {}),
    roster: roster.map(({ source: _source, ...rest }) => rest),
  };

  return {
    role: resolvedRole,
    scope: leaf.scope,
    filePath: leaf.filePath,
    extendsChain,
    provenance: { fields, roster },
  };
}
