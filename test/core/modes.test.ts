import { describe, it } from "node:test";
import assert from "node:assert";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { AGENT_COMMANDS_MAP, isToolAllowed } from "../../plugins/kxmd/src/commands.ts";
import { runCli } from "../../plugins/kxmd/src/cli.ts";
import { assembleDispatchContext, type DispatchContextSources } from "../../plugins/kxmd/src/dispatch-context.ts";
import {
  DEFAULT_MODES_CONFIG,
  TOKEN_ESTIMATOR_ID,
  loadModesConfig,
  resolveActiveMode,
  intersectModeWithRole,
  calculatePromptFootprint,
  formatModesExplainReport,
  type ModesConfig,
} from "../../plugins/kxmd/src/modes.ts";
import { hashPriceCatalog, type PriceCatalog } from "../../plugins/kxmd/src/prices.ts";
import { SkillLifecycle } from "../../plugins/kxmd/src/skills.ts";

describe("KXMD Declarative Workflow Modes and Explain", () => {
  it("loads default modes config backed solely by real MCP tools and portable skill bundles", () => {
    const config = loadModesConfig();
    assert.strictEqual(config.schema, "kxmd.modes.v1");
    assert.ok(config.majorModes.coder);
    assert.strictEqual(config.majorModes.coder?.model, "grok/grok-4.7");
    assert.strictEqual(config.majorModes.browser?.model, "grok/grok-4.7");
    assert.ok(config.majorModes.planner);
    assert.ok(config.majorModes.auditor);
    assert.ok(config.majorModes.browser);
    assert.ok(config.domains?.git);
    assert.ok(config.domains?.k8s);
    assert.ok(config.domains?.peer);
    assert.ok(config.domains?.workflow);

    const skillsRoot = join(process.cwd(), "plugins", "kxmd", "skills");
    for (const [modeName, mode] of Object.entries(config.majorModes)) {
      for (const tool of [...mode.baseTools, ...(mode.mcpTools ?? [])]) {
        assert.ok(AGENT_COMMANDS_MAP.has(tool), `majorMode '${modeName}' references unknown MCP tool '${tool}'`);
      }
      for (const skill of mode.skills ?? []) {
        assert.ok(existsSync(join(skillsRoot, skill, "SKILL.md")), `majorMode '${modeName}' references missing skill '${skill}'`);
      }
    }
    for (const [domainName, domain] of Object.entries(config.domains ?? {})) {
      for (const tool of [...domain.tools, ...(domain.mcpTools ?? [])]) {
        assert.ok(AGENT_COMMANDS_MAP.has(tool), `domain '${domainName}' references unknown MCP tool '${tool}'`);
      }
      for (const skill of domain.skills ?? []) {
        assert.ok(existsSync(join(skillsRoot, skill, "SKILL.md")), `domain '${domainName}' references missing skill '${skill}'`);
      }
    }

    const configEmpty = loadModesConfig("");
    assert.strictEqual(configEmpty.schema, "kxmd.modes.v1");
  });

  it("loads and parses custom .kxmd/modes.yaml from project root", () => {
    const dir = mkdtempSync(join(tmpdir(), "kxmd-modes-test-"));
    try {
      mkdirSync(join(dir, ".kxmd"), { recursive: true });
      writeFileSync(
        join(dir, ".kxmd", "modes.yaml"),
        `schema: kxmd.modes.v1
majorModes:
  custom-coder:
    description: "Specialized coder"
    baseTools: ["kxmd_context", "kxmd_recall"]
    skills: ["kxmd-work"]
    contextFiles: ["README.md"]
    thinkingLevel: "low"
    model: "test/model-v1"
domains:
  custom-domain:
    tools: ["kxmd_state"]
    skills: ["kxmd-query"]
    promptSnippet: "Special domain prompt"
`,
      );

      const config = loadModesConfig(dir);
      assert.strictEqual(config.schema, "kxmd.modes.v1");
      assert.ok(config.majorModes["custom-coder"]);
      assert.strictEqual(config.majorModes["custom-coder"]?.thinkingLevel, "low");
      assert.deepStrictEqual(config.majorModes["custom-coder"]?.skills, ["kxmd-work"]);
      assert.ok(config.domains?.["custom-domain"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves active mode with selective MCP tool filtering, skill bundles, and domain prompts", () => {
    const resolved = resolveActiveMode(DEFAULT_MODES_CONFIG, "coder", ["git", "database"]);
    assert.strictEqual(resolved.majorMode, "coder");
    assert.ok(resolved.tools.includes("kxmd_context"));
    assert.ok(resolved.tools.includes("kxmd_workflow_checkpoint"));
    assert.ok(resolved.tools.includes("kxmd_recall"));
    assert.ok(resolved.skills.includes("kxmd-work"));
    assert.ok(resolved.skills.includes("kxmd-query"));
    assert.strictEqual(resolved.enabledDomains.length, 2);
    assert.ok(resolved.promptSnippets.length >= 2);
  });

  it("intersects mode tools and skills strictly inside kxmd.role.v2 ceilings (never widens)", () => {
    const dir = mkdtempSync(join(tmpdir(), "kxmd-modes-role-"));
    try {
      const rolesDir = join(dir, ".kxmd", "roles");
      mkdirSync(rolesDir, { recursive: true });
      writeFileSync(
        join(rolesDir, "base-ro.yaml"),
        stringify({
          schema: "kxmd.role.v2",
          id: "base-ro",
          purpose: "reviewer-arch",
          permission: "read-only",
          description: "Base read-only role",
          tools: { preset: "read-only" },
          roster: [{ route: "opencode/default", effort: "high" }],
        }),
      );
      writeFileSync(
        join(rolesDir, "auditor-ro.yaml"),
        stringify({
          schema: "kxmd.role.v2",
          id: "auditor-ro",
          purpose: "reviewer-arch",
          permission: "read-only",
          description: "Inherited read-only auditor",
          extends: "base-ro",
          skills: ["kxmd-query", "kxmd-peer"],
          roster: [],
        }),
      );

      const resolved = resolveActiveMode(DEFAULT_MODES_CONFIG, "coder", ["peer", "browser"]);
      const intersection = intersectModeWithRole(resolved, { roleId: "auditor-ro", repoRoot: dir });
      assert.strictEqual(intersection.roleId, "auditor-ro");
      assert.strictEqual(intersection.roleScope, "local");
      assert.strictEqual(intersection.permission, "read-only");
      assert.strictEqual(intersection.preset, "read-only");
      assert.deepStrictEqual(intersection.extendsChain, ["base-ro"]);
      assert.strictEqual(intersection.primaryRoute, "opencode/default");

      assert.ok(intersection.deniedByRoleTools.includes("kxmd_send"));
      assert.ok(intersection.deniedByRoleTools.includes("kxmd_workflow_checkpoint"));
      assert.ok(intersection.deniedByRoleTools.includes("kxmd_workflow_record"));
      assert.ok(intersection.deniedByRoleTools.includes("kxmd_browser_interact"));
      assert.ok(intersection.effectiveTools.includes("kxmd_context"));
      assert.ok(intersection.effectiveTools.includes("kxmd_list"));
      assert.strictEqual(isToolAllowed("kxmd_send", intersection.narrowedToolPolicy), false);
      assert.strictEqual(isToolAllowed("kxmd_promote", intersection.narrowedToolPolicy), false);
      assert.strictEqual(isToolAllowed("kxmd_context", intersection.narrowedToolPolicy), true);

      const loadedIds = intersection.loadedSkills.map((s) => s.id);
      assert.ok(loadedIds.includes("kxmd-query") || loadedIds.includes("kxmd-peer"));
      assert.ok(!loadedIds.includes("kxmd-work"), "role.skills must prevent loading unselected skill bundles");
      assert.ok(intersection.omittedSkills.some((s) => s.id === "kxmd-work"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps unselected optional promoted skills unloaded during dispatch context assembly", () => {
    const dir = mkdtempSync(join(tmpdir(), "kxmd-modes-dispatch-"));
    try {
      const lifecycle = new SkillLifecycle(join(dir, ".kxmd", "skills"));
      const createPromoted = (name: string) => {
        const candidate = lifecycle.create({
          name,
          description: `Test skill ${name}`,
          content: `# ${name}\n\nVerified procedure for ${name}.\n`,
          createdBy: "author-1",
          sources: { runIds: ["run_1"], journalEntryIds: ["j_1"], evidenceReceipts: ["ev_1"] },
          compatibility: { harness: "opencode", models: ["grok/grok-4.7"] },
        });
        for (const kind of ["static-review", "sandbox", "functional", "safety"] as const) {
          lifecycle.evaluate(candidate.id, { kind, passed: true, evaluatorVersion: "v1" });
        }
        return lifecycle.promote(candidate.id, {
          decidedBy: "reviewer-1",
          evidenceRefs: ["ev_1"],
          reason: "verified",
        });
      };

      const selected = createPromoted("skill-keep");
      const excluded = createPromoted("skill-omit");
      const sources: DispatchContextSources = {
        present: true,
        pool: [
          {
            id: "mem_mandatory",
            project: "proj-1",
            kind: "knowledge",
            scope: "project",
            summary: "Mandatory repository policy rule",
            status: "current",
            authority: "policy",
            confidence: "verified",
            observedAt: new Date().toISOString(),
            provenance: { sourceType: "git" },
          },
        ],
        promoted: [selected, excluded],
        gaps: [],
        skippedUnboundScopes: 0,
      };

      const assembly = assembleDispatchContext(sources, {
        projectId: "proj-1",
        runId: "run_1",
        stepId: "step_1",
        agentId: "implementer",
        task: "Apply fix using skill-keep and skill-omit",
        activeMode: {
          majorMode: "coder",
          domains: ["git"],
          allowedSkills: [selected.id],
        },
      });
      assert.deepStrictEqual(assembly.omittedSkillIds, [excluded.id]);
      assert.ok(assembly.deliveredIds.includes("mem_mandatory"), "mandatory policy memory must remain loaded");
      assert.ok(!assembly.deliveredIds.some((id) => id.includes(excluded.id)), "excluded optional skill must stay unloaded");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles malformed modes.yaml and unknown modes gracefully", () => {
    const dir = mkdtempSync(join(tmpdir(), "kxmd-modes-malformed-"));
    try {
      mkdirSync(join(dir, ".kxmd"), { recursive: true });
      writeFileSync(join(dir, ".kxmd", "modes.yaml"), "invalid: yaml: [unterminated");
      const fallbackConfig = loadModesConfig(dir);
      assert.strictEqual(fallbackConfig.schema, "kxmd.modes.v1");
      assert.ok(fallbackConfig.majorModes.coder);

      const resolved = resolveActiveMode(fallbackConfig, "unknown-mode", ["unknown-domain", "git"]);
      assert.ok(resolved.tools.includes("kxmd_context"));
      assert.ok(resolved.tools.includes("kxmd_workflow_checkpoint"));
      assert.strictEqual(resolved.enabledDomains.length, 1);
      assert.strictEqual(resolved.enabledDomains[0], "git");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("calculates prompt footprint with estimator identity, role provenance, skill budgets, and custom catalog", () => {
    const resolved = resolveActiveMode(DEFAULT_MODES_CONFIG, "coder", ["git"]);
    const tempDir = mkdtempSync(join(tmpdir(), "kxmd-dir-catch-"));
    resolved.contextFiles = ["package.json", "non-existent-file.md", tempDir];
    resolved.model = "claude/fable";

    const customBody = {
      schema: "kxmd.prices.v1" as const,
      date: new Date().toISOString().slice(0, 10),
      currency: "USD" as const,
      models: [
        {
          id: "claude/fable",
          provider: "claude",
          model: "fable",
          tiers: [
            {
              inputPerMillion: 3,
              outputPerMillion: 15,
              cacheReadPerMillion: 0.3,
            },
          ],
        },
      ],
    };
    const customCatalog: PriceCatalog = { ...customBody, sha256: hashPriceCatalog(customBody) };

    try {
      const footprint = calculatePromptFootprint(resolved, process.cwd(), customCatalog);
      assert.strictEqual(footprint.model, "claude/fable");
      assert.strictEqual(footprint.estimator.id, TOKEN_ESTIMATOR_ID);
      assert.ok(footprint.skillBundles.loaded.length > 0);
      assert.ok(footprint.skillBundles.omitted.length > 0);
      assert.ok(footprint.totalTokens > 0);
      assert.ok(footprint.projectedCost.inputCostUsd !== null);
      assert.ok(footprint.projectedCost.cacheReadCostUsd !== null);
      assert.ok(footprint.projectedCost.outputCostEstimateUsd !== null);
      assert.strictEqual(footprint.catalogStatus, "verified");
      assert.strictEqual(footprint.catalogReason, "price catalog verified");

      const report = formatModesExplainReport(footprint);
      assert.ok(report.includes("coder"));
      assert.ok(report.includes("git"));
      assert.ok(report.includes(TOKEN_ESTIMATOR_ID));
      assert.ok(report.includes("Role Provenance:"));
      assert.ok(report.includes("SKILL BUNDLES"));
      assert.ok(report.includes("Initial Turn Input Cost:"));
      assert.ok(report.includes("price catalog verified"));
      assert.ok(report.includes(`$${footprint.projectedCost.inputCostUsd!.toFixed(4)}`));
      assert.ok(report.includes(`$${footprint.projectedCost.cacheReadCostUsd!.toFixed(4)}`));
      assert.ok(report.includes(`$${footprint.projectedCost.outputCostEstimateUsd!.toFixed(4)}`));
      assert.ok(!report.includes("unmetered/unknown"));
      assert.ok(!report.includes(customCatalog.sha256));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("kxmd explain --role reports effective role provenance, omitted bundles, and catalog status via CLI", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kxmd-explain-cli-"));
    try {
      mkdirSync(join(dir, ".kxmd", "roles"), { recursive: true });
      writeFileSync(
        join(dir, ".kxmd", "roles", "reviewer-cli.yaml"),
        stringify({
          schema: "kxmd.role.v2",
          id: "reviewer-cli",
          purpose: "reviewer-cli",
          permission: "read-only",
          description: "CLI reviewer",
          tools: { preset: "read-only" },
          roster: [{ route: "opencode/fast", effort: "low" }],
        }),
      );
      let stdout = "";
      let stderr = "";
      const code = await runCli(
        ["explain", "--mode", "coder", "--domains", "peer", "--role", "reviewer-cli", "--json"],
        {},
        {
          stdout: (t) => { stdout += t; },
          stderr: (t) => { stderr += t; },
        },
        dir,
      );
      assert.strictEqual(code, 0, stderr);
      const parsed = JSON.parse(stdout) as {
        ok: boolean;
        command: string;
        estimator: { id: string };
        roleProvenance: { roleId: string; permission: string; scope: string };
        toolActivation: { deniedByRole: string[] };
        skillBundles: { loaded: unknown[]; omitted: unknown[] };
        catalogStatus: string;
      };
      assert.strictEqual(parsed.ok, true);
      assert.strictEqual(parsed.command, "explain");
      assert.strictEqual(parsed.estimator.id, TOKEN_ESTIMATOR_ID);
      assert.strictEqual(parsed.roleProvenance.roleId, "reviewer-cli");
      assert.strictEqual(parsed.roleProvenance.permission, "read-only");
      assert.strictEqual(parsed.roleProvenance.scope, "local");
      assert.ok(parsed.toolActivation.deniedByRole.includes("kxmd_send"));
      assert.ok(parsed.skillBundles.loaded.length > 0);
      assert.ok(parsed.skillBundles.omitted.length > 0);
      assert.strictEqual(parsed.catalogStatus, "missing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles empty domains and missing catalog branches", () => {
    const emptyConfig: ModesConfig = {
      schema: "kxmd.modes.v1",
      majorModes: {
        custom: {
          baseTools: ["custom"],
        },
      },
    };

    const resolved = resolveActiveMode(emptyConfig, "custom", ["non-existent"]);
    assert.strictEqual(resolved.majorMode, "custom");
    assert.strictEqual(resolved.enabledDomains.length, 0);
    assert.strictEqual(resolved.contextFiles.length, 0);
    assert.strictEqual(resolved.promptSnippets.length, 0);

    const missingRoot = "/non/existent/root";
    const footprint = calculatePromptFootprint(resolved, missingRoot);
    assert.strictEqual(footprint.projectedCost.inputCostUsd, null);
    assert.strictEqual(footprint.projectedCost.cacheReadCostUsd, null);
    assert.strictEqual(footprint.projectedCost.outputCostEstimateUsd, null);
    assert.strictEqual(footprint.catalogStatus, "missing");
    assert.strictEqual(footprint.catalogReason, "price catalog missing");
    assert.ok(footprint.toolActivation.unsupportedTools.includes("custom"));

    const report = formatModesExplainReport(footprint);
    assert.ok(report.includes("(none)"));
    assert.ok(report.includes("price catalog missing"));
    assert.ok(!report.includes("unmetered/unknown"));
    assert.ok(!report.includes(missingRoot));
  });

  it("fails closed on corrupt-hash, stale, and missing catalogs", () => {
    const resolved = resolveActiveMode(DEFAULT_MODES_CONFIG, "coder", []);
    resolved.model = "claude/fable";
    const body = {
      schema: "kxmd.prices.v1" as const,
      date: new Date().toISOString().slice(0, 10),
      currency: "USD" as const,
      models: [
        {
          id: "claude/fable",
          provider: "claude",
          model: "fable",
          tiers: [{ inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3 }],
        },
      ],
    };
    const hashed: PriceCatalog = { ...body, sha256: hashPriceCatalog(body) };

    const badDigest = "0".repeat(64);
    const corrupt = calculatePromptFootprint(resolved, process.cwd(), { ...hashed, sha256: badDigest });
    assert.strictEqual(corrupt.projectedCost.inputCostUsd, null);
    assert.strictEqual(corrupt.projectedCost.cacheReadCostUsd, null);
    assert.strictEqual(corrupt.projectedCost.outputCostEstimateUsd, null);
    assert.strictEqual(corrupt.catalogStatus, "corrupt");
    assert.strictEqual(corrupt.catalogReason, "price catalog corrupt");
    const corruptReport = formatModesExplainReport(corrupt);
    assert.ok(corruptReport.includes("price catalog corrupt"));
    assert.ok(!corruptReport.includes("unmetered/unknown"));
    assert.ok(!corruptReport.includes(badDigest));

    const staleBody = { ...body, date: "2020-01-01" };
    const staleCatalog: PriceCatalog = { ...staleBody, sha256: hashPriceCatalog(staleBody) };
    const stale = calculatePromptFootprint(resolved, process.cwd(), staleCatalog);
    assert.strictEqual(stale.projectedCost.inputCostUsd, null);
    assert.strictEqual(stale.projectedCost.cacheReadCostUsd, null);
    assert.strictEqual(stale.projectedCost.outputCostEstimateUsd, null);
    assert.strictEqual(stale.catalogStatus, "stale");
    assert.strictEqual(stale.catalogReason, "price catalog stale (dated 2020-01-01)");
    const staleReport = formatModesExplainReport(stale);
    assert.ok(staleReport.includes("price catalog stale (dated 2020-01-01)"));
    assert.ok(!staleReport.includes("unmetered/unknown"));
    assert.ok(!staleReport.includes(staleCatalog.sha256));

    const unpriced = calculatePromptFootprint(
      { ...resolved, model: "unknown/unpriced" },
      process.cwd(),
      hashed,
    );
    assert.strictEqual(unpriced.catalogStatus, "verified");
    assert.strictEqual(unpriced.catalogReason, "price catalog verified");
    assert.strictEqual(unpriced.projectedCost.inputCostUsd, null);
    const unpricedReport = formatModesExplainReport(unpriced);
    assert.ok(unpricedReport.includes("price catalog verified"));
    assert.ok(unpricedReport.includes("unmetered/unknown"));
    assert.ok(!unpricedReport.includes(hashed.sha256));

    const missingRoot = "/non/existent/root";
    const missing = calculatePromptFootprint(resolved, missingRoot);
    assert.strictEqual(missing.projectedCost.inputCostUsd, null);
    assert.strictEqual(missing.catalogStatus, "missing");
    assert.strictEqual(missing.catalogReason, "price catalog missing");
    const missingReport = formatModesExplainReport(missing);
    assert.ok(missingReport.includes("price catalog missing"));
    assert.ok(!missingReport.includes("unmetered/unknown"));
    assert.ok(!missingReport.includes(missingRoot));

    const dir = mkdtempSync(join(tmpdir(), "kxmd-explain-catalog-"));
    try {
      mkdirSync(join(dir, ".kxmd"), { recursive: true });
      writeFileSync(join(dir, ".kxmd", "prices.yaml"), stringify({ ...hashed, sha256: badDigest }), "utf8");
      const fromDiskCorrupt = calculatePromptFootprint(resolved, dir);
      assert.strictEqual(fromDiskCorrupt.projectedCost.inputCostUsd, null);
      assert.strictEqual(fromDiskCorrupt.projectedCost.outputCostEstimateUsd, null);
      assert.strictEqual(fromDiskCorrupt.catalogStatus, "corrupt");
      assert.strictEqual(fromDiskCorrupt.catalogReason, "price catalog corrupt");
      const fromDiskCorruptReport = formatModesExplainReport(fromDiskCorrupt);
      assert.ok(fromDiskCorruptReport.includes("price catalog corrupt"));
      assert.ok(!fromDiskCorruptReport.includes(dir));
      assert.ok(!fromDiskCorruptReport.includes("prices.yaml"));
      assert.ok(!fromDiskCorruptReport.includes(badDigest));

      const diskStaleBody = { ...body, date: "2020-01-01" };
      const diskStale: PriceCatalog = { ...diskStaleBody, sha256: hashPriceCatalog(diskStaleBody) };
      writeFileSync(join(dir, ".kxmd", "prices.yaml"), stringify(diskStale), "utf8");
      const fromDiskStale = calculatePromptFootprint(resolved, dir);
      assert.strictEqual(fromDiskStale.projectedCost.inputCostUsd, null);
      assert.strictEqual(fromDiskStale.catalogStatus, "stale");
      assert.strictEqual(fromDiskStale.catalogReason, "price catalog stale (dated 2020-01-01)");
      const fromDiskStaleReport = formatModesExplainReport(fromDiskStale);
      assert.ok(fromDiskStaleReport.includes("price catalog stale (dated 2020-01-01)"));
      assert.ok(!fromDiskStaleReport.includes(dir));
      assert.ok(!fromDiskStaleReport.includes(diskStale.sha256));

      const diskVerified: PriceCatalog = { ...hashed };
      writeFileSync(join(dir, ".kxmd", "prices.yaml"), stringify(diskVerified), "utf8");
      const fromDiskVerified = calculatePromptFootprint(resolved, dir);
      assert.strictEqual(fromDiskVerified.catalogStatus, "verified");
      assert.strictEqual(fromDiskVerified.catalogReason, "price catalog verified");
      assert.ok(fromDiskVerified.projectedCost.inputCostUsd !== null);
      assert.ok(fromDiskVerified.projectedCost.cacheReadCostUsd !== null);
      assert.ok(fromDiskVerified.projectedCost.outputCostEstimateUsd !== null);
      const fromDiskVerifiedReport = formatModesExplainReport(fromDiskVerified);
      assert.ok(fromDiskVerifiedReport.includes("price catalog verified"));
      assert.ok(fromDiskVerifiedReport.includes(`$${fromDiskVerified.projectedCost.inputCostUsd!.toFixed(4)}`));
      assert.ok(!fromDiskVerifiedReport.includes("unmetered/unknown"));
      assert.ok(!fromDiskVerifiedReport.includes(dir));
      assert.ok(!fromDiskVerifiedReport.includes(diskVerified.sha256));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
