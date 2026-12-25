/**
 * KXMD Declarative Workflow Modes, Domain Isolation, and Pre-Flight Explain
 *
 * Implements major modes (base role + MCP tools + portable skill bundles + prompt)
 * and stackable domain toolkits intersected strictly with `kxmd.role.v2` ceilings.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { rolePolicy } from "./arbiter.ts";
import { AGENT_COMMANDS_MAP, isToolAllowed, type ToolPolicy } from "./commands.ts";
import { DISPATCH_CONTEXT_BUDGET_TOKENS } from "./dispatch-context.ts";
import {
  calculateModelCost,
  loadPriceCatalog,
  loadPriceCatalogForEstimate,
  type PriceCatalog,
  type PriceCatalogEstimateSource,
} from "./prices.ts";
import { tryFindKxmdRepoRoot } from "./repo-root.ts";
import { resolveRoleWithProvenance, type KxmdResolvedRole } from "./role.ts";

export type PriceCatalogStatus = "verified" | "stale" | "corrupt" | "missing";

export const TOKEN_ESTIMATOR_ID = "chars-div-3.8-ceil-v1" as const;
export const TOKEN_ESTIMATOR_CHARS_PER_TOKEN = 3.8;

const DEFAULT_ROLE_FOR_MODE: Readonly<Record<string, string>> = Object.freeze({
  coder: "writer",
  planner: "planner",
  auditor: "reviewer-arch",
  browser: "writer",
});

export interface MajorMode {
  description?: string | undefined;
  baseTools: string[];
  mcpTools?: string[] | undefined;
  skills?: string[] | undefined;
  contextFiles?: string[] | undefined;
  thinkingLevel?: "low" | "medium" | "high" | "xhigh" | undefined;
  model?: string | undefined;
}

export interface Domain {
  description?: string | undefined;
  tools: string[];
  mcpTools?: string[] | undefined;
  skills?: string[] | undefined;
  contextFiles?: string[] | undefined;
  promptSnippet?: string | undefined;
}

export interface ModesConfig {
  schema: "kxmd.modes.v1";
  majorModes: Record<string, MajorMode>;
  domains?: Record<string, Domain> | undefined;
}

export interface ResolvedMode {
  majorMode: string;
  enabledDomains: string[];
  tools: string[];
  skills: string[];
  contextFiles: string[];
  promptSnippets: string[];
  thinkingLevel?: string | undefined;
  model?: string | undefined;
}

export interface PortableSkillBundle {
  id: string;
  source: "builtin" | "promoted";
  revision: string;
  chars: number;
  estimatedTokens: number;
}

export interface ModeRoleIntersection {
  roleId: string | null;
  roleScope: "local" | "global" | "none";
  permission: "edit" | "read-only";
  preset: string | null;
  extendsChain: string[];
  provenanceFields: Record<string, string>;
  primaryRoute: string | null;
  requestedTools: string[];
  effectiveTools: string[];
  deniedByRoleTools: string[];
  unsupportedTools: string[];
  omittedMcpTools: string[];
  narrowedToolPolicy: ToolPolicy;
  loadedSkills: PortableSkillBundle[];
  omittedSkills: Array<{ id: string; chars: number; estimatedTokens: number }>;
  unsupportedSkills: string[];
  loadedSkillTokens: number;
  omittedSkillTokens: number;
}

export interface ContextBreakdownItem {
  name: string;
  chars: number;
  estimatedTokens: number;
}

export interface PromptFootprint {
  majorMode: string;
  enabledDomains: string[];
  model: string;
  estimator: {
    id: typeof TOKEN_ESTIMATOR_ID;
    charsPerToken: number;
    kind: "heuristic";
  };
  roleProvenance: {
    roleId: string | null;
    scope: "local" | "global" | "none";
    permission: "edit" | "read-only";
    preset: string | null;
    extendsChain: string[];
    fields: Record<string, string>;
    primaryRoute: string | null;
  };
  toolActivation: {
    requestedTools: string[];
    effectiveTools: string[];
    deniedByRole: string[];
    unsupportedTools: string[];
    omittedMcpTools: string[];
  };
  skillBundles: {
    loaded: Array<{ id: string; revision: string; chars: number; estimatedTokens: number }>;
    omitted: Array<{ id: string; chars: number; estimatedTokens: number }>;
    unsupported: string[];
    loadedTokens: number;
    omittedTokens: number;
  };
  contextBudget: {
    dispatchPacketBudgetTokens: number;
    roleArbitrationBudgetTokens: number;
    loadedSkillTokens: number;
    omittedSkillTokens: number;
  };
  breakdown: ContextBreakdownItem[];
  totalChars: number;
  totalTokens: number;
  contextWindowRatio: number;
  projectedCost: {
    inputCostUsd: number | null;
    cacheReadCostUsd: number | null;
    outputCostEstimateUsd: number | null;
  };
  catalogStatus: PriceCatalogStatus;
  catalogReason: string;
}

export const DEFAULT_MODES_CONFIG: ModesConfig = Object.freeze({
  schema: "kxmd.modes.v1",
  majorModes: {
    coder: {
      description: "First-pass implementation, bug fixing, and test authoring",
      baseTools: [
        "kxmd_context",
        "kxmd_recall",
        "kxmd_state",
        "kxmd_workflow_list",
        "kxmd_workflow_get",
        "kxmd_workflow_checkpoint",
        "kxmd_workflow_record",
      ],
      skills: ["kxmd-work", "kxmd-context-memory", "kxmd-runs"],
      contextFiles: ["AGENTS.md"],
      thinkingLevel: "medium" as const,
      model: "grok/grok-4.7",
    },
    planner: {
      description: "High-level architectural planning, scoping, and decomposition",
      baseTools: [
        "kxmd_context",
        "kxmd_recall",
        "kxmd_state",
        "kxmd_episode",
        "kxmd_workflow_list",
        "kxmd_workflow_get",
      ],
      skills: ["kxmd-tasks", "kxmd-triage", "kxmd-definitions"],
      contextFiles: ["plans/implementation-plan.md"],
      thinkingLevel: "high" as const,
      model: "claude/fable",
    },
    auditor: {
      description: "Security, compliance, and code quality verification",
      baseTools: [
        "kxmd_context",
        "kxmd_recall",
        "kxmd_state",
        "kxmd_episode",
        "kxmd_workflow_list",
        "kxmd_workflow_get",
        "kxmd_improvement_report",
      ],
      skills: ["kxmd-query", "kxmd-insights", "kxmd-skill-lifecycle"],
      contextFiles: ["SECURITY.md"],
      thinkingLevel: "high" as const,
      model: "codex/gpt-6.2-sol",
    },
    browser: {
      description: "Web application exploration, screenshotting, and UI testing",
      baseTools: [
        "kxmd_context",
        "kxmd_browser_status",
        "kxmd_browser_tabs",
        "kxmd_browser_navigate",
        "kxmd_browser_snapshot",
        "kxmd_browser_screenshot",
      ],
      skills: ["kxmd-browser-session", "kxmd-browser-explore", "kxmd-browser-verify"],
      contextFiles: ["docs/guides/browser-automation.md"],
      thinkingLevel: "medium" as const,
      model: "grok/grok-4.7",
    },
  },
  domains: {
    git: {
      description: "Git version control conventions and workflow checkpointing",
      tools: ["kxmd_workflow_record", "kxmd_workflow_checkpoint"],
      skills: ["kxmd-work", "kxmd-runs"],
      promptSnippet: "Follow git branch conventions; never commit directly to main.",
    },
    workflow: {
      description: "Workflow run inspection, checkpoints, journal records, and waits",
      tools: [
        "kxmd_workflow_list",
        "kxmd_workflow_get",
        "kxmd_workflow_checkpoint",
        "kxmd_workflow_record",
        "kxmd_workflow_wait",
      ],
      skills: ["kxmd-workflow", "kxmd-runs"],
      promptSnippet: "Record checkpoints and evidence through verified workflow gates.",
    },
    k8s: {
      description: "Hosted service and runtime operations inspection",
      tools: ["kxmd_list", "kxmd_state", "kxmd_workflow_list"],
      skills: ["kxmd-hub-ops", "kxmd-session"],
      promptSnippet: "Inspect live service state read-only and verify namespaces before mutating.",
    },
    database: {
      description: "Durable state, context recall, and episodic query inspection",
      tools: ["kxmd_state", "kxmd_recall", "kxmd_episode"],
      skills: ["kxmd-query", "kxmd-context-memory"],
      promptSnippet: "Use admitted read-only state and recall tools against project stores.",
    },
    peer: {
      description: "Project peer agent discovery, messaging, and inbox replies",
      tools: ["kxmd_list", "kxmd_send", "kxmd_get", "kxmd_await", "kxmd_inbox", "kxmd_reply"],
      skills: ["kxmd-peer", "kxmd-protocol"],
      promptSnippet: "Keep peer requests focused, scoped to workflowContext when recording evidence.",
    },
    browser: {
      description: "Remote browser sessions, inspection, and visual verification",
      tools: [
        "kxmd_browser_status",
        "kxmd_browser_tabs",
        "kxmd_browser_navigate",
        "kxmd_browser_snapshot",
        "kxmd_browser_screenshot",
        "kxmd_browser_interact",
        "kxmd_browser_console",
        "kxmd_browser_network",
      ],
      skills: [
        "kxmd-browser-session",
        "kxmd-browser-explore",
        "kxmd-browser-verify",
        "kxmd-browser-diagnostics",
      ],
      promptSnippet: "Use authenticated browser bridge sessions; send Authorization headers, never credentials in URLs.",
    },
  },
});

/**
 * Estimate tokens from character count using the named `chars-div-3.8-ceil-v1` heuristic.
 */
export function estimateTokens(charCount: number): number {
  return Math.ceil(charCount / TOKEN_ESTIMATOR_CHARS_PER_TOKEN);
}

/**
 * Load and validate `.kxmd/modes.yaml` from project root or return defaults.
 */
export function loadModesConfig(projectRoot?: string): ModesConfig {
  if (!projectRoot) {
    return DEFAULT_MODES_CONFIG;
  }

  const modesPath = join(projectRoot, ".kxmd", "modes.yaml");
  if (!existsSync(modesPath)) {
    return DEFAULT_MODES_CONFIG;
  }

  try {
    const raw = readFileSync(modesPath, "utf8");
    const parsed = parse(raw) as Partial<ModesConfig>;
    if (parsed && parsed.schema === "kxmd.modes.v1" && parsed.majorModes) {
      return {
        schema: "kxmd.modes.v1",
        majorModes: { ...DEFAULT_MODES_CONFIG.majorModes, ...parsed.majorModes },
        domains: { ...DEFAULT_MODES_CONFIG.domains, ...parsed.domains },
      };
    }
  } catch {
    // Malformed config falls back to default safely
  }

  return DEFAULT_MODES_CONFIG;
}

/**
 * Resolve active MCP tools, portable skill bundles, context files, and prompt snippets
 * for a major mode and domain set.
 */
export function resolveActiveMode(
  config: ModesConfig,
  majorModeName = "coder",
  domainNames: string[] = [],
): ResolvedMode {
  const major = config.majorModes[majorModeName] || config.majorModes["coder"] || DEFAULT_MODES_CONFIG.majorModes["coder"]!;
  const tools = new Set<string>([...major.baseTools, ...(major.mcpTools ?? [])]);
  const skills = new Set<string>(major.skills ?? []);
  const contextFiles = new Set<string>(major.contextFiles ?? []);
  const promptSnippets: string[] = [];
  const enabledDomains: string[] = [];

  if (config.domains) {
    for (const dName of domainNames) {
      const normalized = dName.toLowerCase().trim();
      const d = config.domains[normalized];
      if (d) {
        enabledDomains.push(normalized);
        d.tools.forEach((t) => tools.add(t));
        (d.mcpTools ?? []).forEach((t) => tools.add(t));
        (d.skills ?? []).forEach((s) => skills.add(s));
        (d.contextFiles ?? []).forEach((f) => contextFiles.add(f));
        if (d.promptSnippet) {
          promptSnippets.push(d.promptSnippet);
        }
      }
    }
  }

  return {
    majorMode: majorModeName,
    enabledDomains,
    tools: Array.from(tools),
    skills: Array.from(skills),
    contextFiles: Array.from(contextFiles),
    promptSnippets,
    thinkingLevel: major.thinkingLevel,
    model: major.model || "grok/grok-4.7",
  };
}

function scanSkillDirectory(dir: string, source: "builtin" | "promoted", out: Map<string, PortableSkillBundle>): void {
  if (!existsSync(dir)) return;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const id of entries) {
    const skillFile = join(dir, id, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    try {
      const content = readFileSync(skillFile, "utf8");
      const revision = createHash("sha256").update(content, "utf8").digest("hex").slice(0, 12);
      out.set(id, {
        id,
        source,
        revision,
        chars: content.length,
        estimatedTokens: estimateTokens(content.length),
      });
    } catch {
      // Skip unreadable skill files
    }
  }
}

/**
 * Discover real portable skill bundles from built-in `plugins/kxmd/skills/`
 * and project `.kxmd/skills/promoted/`.
 */
export function discoverPortableSkillBundles(projectRoot?: string): Map<string, PortableSkillBundle> {
  const bundles = new Map<string, PortableSkillBundle>();
  const repoRoot = tryFindKxmdRepoRoot(import.meta.url);
  if (repoRoot) {
    scanSkillDirectory(join(repoRoot, "plugins", "kxmd", "skills"), "builtin", bundles);
  }
  if (projectRoot) {
    scanSkillDirectory(join(projectRoot, ".kxmd", "skills", "promoted"), "promoted", bundles);
  }
  return bundles;
}

function buildRoleToolCeiling(resolvedRole: KxmdResolvedRole | undefined): ToolPolicy {
  if (!resolvedRole) return {};
  const role = resolvedRole.role;
  const policy: ToolPolicy = {};
  if (role.tools?.preset) {
    policy.preset = role.tools.preset;
  } else if (role.permission === "read-only") {
    policy.preset = "read-only";
  }
  if (Array.isArray(role.tools?.allow) && role.tools.allow.length > 0) {
    policy.allow = [...role.tools.allow];
  }
  if (Array.isArray(role.tools?.deny) && role.tools.deny.length > 0) {
    policy.deny = [...role.tools.deny];
  }
  return policy;
}

/**
 * Intersect a resolved major mode + domains strictly with a `kxmd.role.v2` role ceiling.
 * Mode selection can only narrow tools and optional skill bundles, never widen a role ceiling.
 */
export function intersectModeWithRole(
  resolved: ResolvedMode,
  options: {
    roleId?: string | undefined;
    repoRoot?: string | undefined;
    userConfigDir?: string | undefined;
  } = {},
): ModeRoleIntersection {
  const candidateRoleId = options.roleId?.trim() || DEFAULT_ROLE_FOR_MODE[resolved.majorMode];
  let resolvedRole: KxmdResolvedRole | undefined;
  if (candidateRoleId) {
    try {
      resolvedRole = resolveRoleWithProvenance(candidateRoleId, {
        scope: "all",
        repoRoot: options.repoRoot,
        userConfigDir: options.userConfigDir,
      });
    } catch {
      resolvedRole = undefined;
    }
  }

  const ceiling = buildRoleToolCeiling(resolvedRole);
  const effectiveTools: string[] = [];
  const deniedByRoleTools: string[] = [];
  const unsupportedTools: string[] = [];

  for (const tool of resolved.tools) {
    if (!AGENT_COMMANDS_MAP.has(tool)) {
      unsupportedTools.push(tool);
      continue;
    }
    if (isToolAllowed(tool, ceiling)) {
      effectiveTools.push(tool);
    } else {
      deniedByRoleTools.push(tool);
    }
  }

  const effectiveSet = new Set(effectiveTools);
  const omittedMcpTools = [...AGENT_COMMANDS_MAP.keys()].filter((name) => !effectiveSet.has(name)).sort();
  const narrowedToolPolicy: ToolPolicy = {
    ...ceiling,
    allow: [...effectiveTools],
  };

  const catalog = discoverPortableSkillBundles(options.repoRoot);
  const roleAllowedSkills = resolvedRole && (resolvedRole.role.skills?.length ?? 0) > 0
    ? new Set(resolvedRole.role.skills)
    : undefined;

  const requestedSkills = Array.from(new Set(resolved.skills));
  const loadedSkills: PortableSkillBundle[] = [];
  const unsupportedSkills: string[] = [];
  const loadedIds = new Set<string>();

  for (const skillId of requestedSkills) {
    const bundle = catalog.get(skillId);
    if (!bundle) {
      unsupportedSkills.push(skillId);
      continue;
    }
    if (roleAllowedSkills && !roleAllowedSkills.has(skillId)) {
      continue;
    }
    loadedSkills.push(bundle);
    loadedIds.add(skillId);
  }

  const omittedSkills: Array<{ id: string; chars: number; estimatedTokens: number }> = [];
  for (const [id, bundle] of catalog) {
    if (!loadedIds.has(id)) {
      omittedSkills.push({
        id,
        chars: bundle.chars,
        estimatedTokens: bundle.estimatedTokens,
      });
    }
  }
  omittedSkills.sort((a, b) => a.id.localeCompare(b.id));

  const loadedSkillTokens = loadedSkills.reduce((sum, s) => sum + s.estimatedTokens, 0);
  const omittedSkillTokens = omittedSkills.reduce((sum, s) => sum + s.estimatedTokens, 0);

  return {
    roleId: resolvedRole?.role.id ?? null,
    roleScope: resolvedRole?.scope ?? "none",
    permission: resolvedRole?.role.permission ?? (resolved.majorMode === "planner" || resolved.majorMode === "auditor" ? "read-only" : "edit"),
    preset: ceiling.preset ?? null,
    extendsChain: resolvedRole ? [...resolvedRole.extendsChain] : [],
    provenanceFields: resolvedRole ? { ...resolvedRole.provenance.fields } : {},
    primaryRoute: resolvedRole?.provenance.roster[0]?.route ?? null,
    requestedTools: [...resolved.tools],
    effectiveTools,
    deniedByRoleTools,
    unsupportedTools,
    omittedMcpTools,
    narrowedToolPolicy,
    loadedSkills,
    omittedSkills,
    unsupportedSkills,
    loadedSkillTokens,
    omittedSkillTokens,
  };
}

const CATALOG_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

function boundedCatalogDate(value: unknown): string | undefined {
  return typeof value === "string" && CATALOG_DATE_RE.test(value) ? value : undefined;
}

function catalogDateForStatus(
  loaded: PriceCatalogEstimateSource,
  injected: PriceCatalog | undefined,
  projectRoot: string,
): string | undefined {
  const fromLoaded = boundedCatalogDate(loaded.catalog?.date);
  if (fromLoaded) return fromLoaded;
  const fromInjected = boundedCatalogDate(injected?.date);
  if (fromInjected) return fromInjected;
  if (!loaded.stale) return undefined;
  try {
    return boundedCatalogDate(loadPriceCatalog(projectRoot)?.date);
  } catch {
    return undefined;
  }
}

function describePriceCatalogStatus(
  loaded: PriceCatalogEstimateSource,
  catalogDate?: string,
): { catalogStatus: PriceCatalogStatus; catalogReason: string } {
  if (loaded.stale) {
    return {
      catalogStatus: "stale",
      catalogReason: catalogDate
        ? `price catalog stale (dated ${catalogDate})`
        : "price catalog stale",
    };
  }
  if (loaded.unavailable) {
    return { catalogStatus: "corrupt", catalogReason: "price catalog corrupt" };
  }
  if (!loaded.catalog) {
    return { catalogStatus: "missing", catalogReason: "price catalog missing" };
  }
  return { catalogStatus: "verified", catalogReason: "price catalog verified" };
}

function formatExplainCost(
  value: number | null,
  footprint: PromptFootprint,
  suffix = "",
): string {
  if (value !== null) return `$${value.toFixed(4)}${suffix}`;
  return footprint.catalogStatus === "verified" ? "unmetered/unknown" : footprint.catalogReason;
}

/**
 * Calculate the exact prompt token footprint, role provenance, loaded vs omitted skill budgets,
 * and projected costs for a mode configuration.
 */
export function calculatePromptFootprint(
  resolved: ResolvedMode,
  projectRoot: string = process.cwd(),
  catalog?: PriceCatalog,
  options: { roleId?: string | undefined; userConfigDir?: string | undefined } = {},
): PromptFootprint {
  const intersection = intersectModeWithRole(resolved, {
    roleId: options.roleId,
    repoRoot: projectRoot,
    userConfigDir: options.userConfigDir,
  });
  const breakdown: ContextBreakdownItem[] = [];

  // 1. Base System Prompt
  const baseSystemPromptChars = 3200; // ~850 tokens base system prompt
  breakdown.push({
    name: `Base System Prompt (${resolved.majorMode})`,
    chars: baseSystemPromptChars,
    estimatedTokens: estimateTokens(baseSystemPromptChars),
  });

  // 2. Context Files
  for (const relPath of resolved.contextFiles) {
    const fullPath = join(projectRoot, relPath);
    let chars = 0;
    if (existsSync(fullPath)) {
      try {
        chars = readFileSync(fullPath, "utf8").length;
      } catch {
        chars = 0;
      }
    }
    if (chars === 0) {
      chars = 1500; // Estimated fallback if missing
    }
    breakdown.push({
      name: `Context File: ${relPath}`,
      chars,
      estimatedTokens: estimateTokens(chars),
    });
  }

  // 3. Domain Prompts
  if (resolved.promptSnippets.length > 0) {
    const snippetChars = resolved.promptSnippets.join("\n").length;
    breakdown.push({
      name: `Domain Prompts (${resolved.enabledDomains.join(", ")})`,
      chars: snippetChars,
      estimatedTokens: estimateTokens(snippetChars),
    });
  }

  // 4. Loaded Portable Skill Bundles
  if (intersection.loadedSkills.length > 0) {
    const skillChars = intersection.loadedSkills.reduce((sum, s) => sum + s.chars, 0);
    breakdown.push({
      name: `Skill Bundles (${intersection.loadedSkills.length} loaded)`,
      chars: skillChars,
      estimatedTokens: intersection.loadedSkillTokens,
    });
  }

  // 5. Effective MCP Tool Schemas (narrowed by role ceiling)
  const toolSchemaCount = intersection.effectiveTools.length > 0
    ? intersection.effectiveTools.length
    : resolved.tools.length;
  const toolSchemaChars = toolSchemaCount * 650;
  breakdown.push({
    name: `Tool Schemas (${toolSchemaCount} effective tools)`,
    chars: toolSchemaChars,
    estimatedTokens: estimateTokens(toolSchemaChars),
  });

  const totalChars = breakdown.reduce((sum, item) => sum + item.chars, 0);
  const totalTokens = breakdown.reduce((sum, item) => sum + item.estimatedTokens, 0);
  const maxContextWindow = 200000;
  const contextWindowRatio = Math.round((totalTokens / maxContextWindow) * 1000) / 10;

  // 6. Projected Costs — unverified or stale catalogs stay unknown.
  const loaded = loadPriceCatalogForEstimate(
    catalog ? { priceCatalog: catalog } : { projectRoot },
  );
  const catalogInfo = describePriceCatalogStatus(
    loaded,
    catalogDateForStatus(loaded, catalog, projectRoot),
  );
  const cat = loaded.catalog;
  const rawModel = resolved.model || "grok/grok-4.7";
  const [prov, mod] = rawModel.includes("/") ? rawModel.split("/", 2) : [undefined, rawModel];

  const inputCost = cat
    ? calculateModelCost(cat, {
        model: mod || rawModel,
        ...(prov !== undefined ? { provider: prov } : {}),
        tokensIn: totalTokens,
        tokensOut: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      })
    : undefined;

  const cacheReadCost = cat
    ? calculateModelCost(cat, {
        model: mod || rawModel,
        ...(prov !== undefined ? { provider: prov } : {}),
        tokensIn: 0,
        tokensOut: 0,
        cacheReadTokens: totalTokens,
        cacheWriteTokens: 0,
      })
    : undefined;

  const outputEstimateCost = cat
    ? calculateModelCost(cat, {
        model: mod || rawModel,
        ...(prov !== undefined ? { provider: prov } : {}),
        tokensIn: 0,
        tokensOut: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      })
    : undefined;

  const arbitrationRole = intersection.roleId === "writer"
    ? "implementer"
    : intersection.roleId === "reviewer-arch" || intersection.roleId === "reviewer-cli"
      ? "critic"
      : intersection.roleId ?? resolved.majorMode;
  const roleArbitrationBudgetTokens = Math.min(
    rolePolicy(arbitrationRole).budgetTokens,
    DISPATCH_CONTEXT_BUDGET_TOKENS,
  );

  return {
    majorMode: resolved.majorMode,
    enabledDomains: resolved.enabledDomains,
    model: resolved.model || "grok/grok-4.7",
    estimator: {
      id: TOKEN_ESTIMATOR_ID,
      charsPerToken: TOKEN_ESTIMATOR_CHARS_PER_TOKEN,
      kind: "heuristic",
    },
    roleProvenance: {
      roleId: intersection.roleId,
      scope: intersection.roleScope,
      permission: intersection.permission,
      preset: intersection.preset,
      extendsChain: intersection.extendsChain,
      fields: intersection.provenanceFields,
      primaryRoute: intersection.primaryRoute,
    },
    toolActivation: {
      requestedTools: intersection.requestedTools,
      effectiveTools: intersection.effectiveTools,
      deniedByRole: intersection.deniedByRoleTools,
      unsupportedTools: intersection.unsupportedTools,
      omittedMcpTools: intersection.omittedMcpTools,
    },
    skillBundles: {
      loaded: intersection.loadedSkills.map((s) => ({
        id: s.id,
        revision: s.revision,
        chars: s.chars,
        estimatedTokens: s.estimatedTokens,
      })),
      omitted: intersection.omittedSkills,
      unsupported: intersection.unsupportedSkills,
      loadedTokens: intersection.loadedSkillTokens,
      omittedTokens: intersection.omittedSkillTokens,
    },
    contextBudget: {
      dispatchPacketBudgetTokens: DISPATCH_CONTEXT_BUDGET_TOKENS,
      roleArbitrationBudgetTokens,
      loadedSkillTokens: intersection.loadedSkillTokens,
      omittedSkillTokens: intersection.omittedSkillTokens,
    },
    breakdown,
    totalChars,
    totalTokens,
    contextWindowRatio,
    projectedCost: {
      inputCostUsd: inputCost?.costUsd ?? null,
      cacheReadCostUsd: cacheReadCost?.costUsd ?? null,
      outputCostEstimateUsd: outputEstimateCost?.costUsd ?? null,
    },
    catalogStatus: catalogInfo.catalogStatus,
    catalogReason: catalogInfo.catalogReason,
  };
}

/**
 * Format a human-readable ASCII report for `kxmd explain`.
 * Never includes filesystem paths or raw catalog SHA-256 digests.
 */
export function formatModesExplainReport(footprint: PromptFootprint): string {
  const divider = "═".repeat(60);
  const subDivider = "─".repeat(60);

  let out = `\n${divider}\n`;
  out += `KXMD PRE-FLIGHT CONTEXT EXPLAIN\n`;
  out += `${divider}\n`;
  out += `Major Mode:       ${footprint.majorMode}\n`;
  out += `Enabled Domains:  ${footprint.enabledDomains.length > 0 ? footprint.enabledDomains.join(", ") : "(none)"}\n`;
  out += `Target Model:     ${footprint.model}\n`;
  out += `Estimator:        ${footprint.estimator.id} (${footprint.estimator.kind}, ~${footprint.estimator.charsPerToken} chars/token)\n`;
  out += `Role Provenance:  ${footprint.roleProvenance.roleId ?? "(none)"} (scope=${footprint.roleProvenance.scope}, permission=${footprint.roleProvenance.permission}${footprint.roleProvenance.preset ? `, preset=${footprint.roleProvenance.preset}` : ""}${footprint.roleProvenance.extendsChain.length > 0 ? `, extends=${footprint.roleProvenance.extendsChain.join(" -> ")}` : ""})\n`;
  out += `Catalog status:   ${footprint.catalogReason}\n\n`;

  out += `ACTIVE MCP TOOLS (${footprint.toolActivation.effectiveTools.length} effective / ${footprint.toolActivation.omittedMcpTools.length} omitted):\n`;
  out += `  • Effective: ${footprint.toolActivation.effectiveTools.length > 0 ? footprint.toolActivation.effectiveTools.join(", ") : "(none)"}\n`;
  if (footprint.toolActivation.deniedByRole.length > 0) {
    out += `  • Denied by Role: ${footprint.toolActivation.deniedByRole.join(", ")}\n`;
  }
  if (footprint.toolActivation.unsupportedTools.length > 0) {
    out += `  • Unsupported: ${footprint.toolActivation.unsupportedTools.join(", ")}\n`;
  }
  out += `\n`;

  out += `SKILL BUNDLES (${footprint.skillBundles.loaded.length} loaded, ${footprint.skillBundles.loadedTokens.toLocaleString()} tokens | ${footprint.skillBundles.omitted.length} omitted, ${footprint.skillBundles.omittedTokens.toLocaleString()} tokens):\n`;
  if (footprint.skillBundles.loaded.length > 0) {
    out += `  • Loaded: ${footprint.skillBundles.loaded.map((s) => `${s.id}@${s.revision}`).join(", ")}\n`;
  } else {
    out += `  • Loaded: (none)\n`;
  }
  if (footprint.skillBundles.unsupported.length > 0) {
    out += `  • Unsupported: ${footprint.skillBundles.unsupported.join(", ")}\n`;
  }
  out += `  • Packet Budget: ${footprint.contextBudget.roleArbitrationBudgetTokens.toLocaleString()} / ${footprint.contextBudget.dispatchPacketBudgetTokens.toLocaleString()} tokens\n\n`;

  out += `CONTEXT BREAKDOWN:\n`;
  for (const item of footprint.breakdown) {
    const padName = item.name.padEnd(38, " ");
    const tokenStr = `${item.estimatedTokens.toLocaleString()} tokens`.padStart(16, " ");
    out += `  • ${padName} ${tokenStr}\n`;
  }

  out += `${subDivider}\n`;
  const totalPad = `TOTAL PROMPT FOOTPRINT:`.padEnd(38, " ");
  const totalStr = `${footprint.totalTokens.toLocaleString()} tokens`.padStart(16, " ");
  out += `  ${totalPad} ${totalStr} (${footprint.contextWindowRatio}% of 200k window)\n\n`;

  out += `PROJECTED COSTS (per turn):\n`;
  out += `  • Initial Turn Input Cost:   ${formatExplainCost(footprint.projectedCost.inputCostUsd, footprint)}\n`;
  out += `  • Subsequent Cache-Read Cost: ${formatExplainCost(footprint.projectedCost.cacheReadCostUsd, footprint, " (approx 90% savings)")}\n`;
  out += `  • Output Estimate (1k tokens): ${formatExplainCost(footprint.projectedCost.outputCostEstimateUsd, footprint)}\n`;
  out += `${divider}\n`;

  return out;
}
