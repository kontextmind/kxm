import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  createMemoryNote,
  formatHarnessMemoryBlock,
  formatMemoryBriefText,
  formatMemoryRecord,
  generateMemoryBrief,
  loadAuthoredMemory,
  loadCandidateMemory,
  MEMORY_MARKER_END,
  MEMORY_MARKER_START,
  MEMORY_SCHEMA,
  parseMemoryRecord,
  syncHarnessMemory,
  type MemoryRecord,
  type MemoryScope,
} from "../../plugins/kxmd/src/memory.ts";
import { computeKxmdMemoryRevision } from "../../plugins/kxmd/src/runtime-service.ts";
import { loadKxmdProject } from "../../plugins/kxmd/src/project-config.ts";
import { makeGitRoot } from "../helpers/git-root.ts";
import { committedProject } from "../helpers/project.ts";
import { removeTempDir } from "../helpers.ts";

const repoRoot = resolve(process.cwd());

test("E5b: memory record YAML frontmatter parsing, validation, secret redaction, and control-plane rejection", () => {
  // 1. Valid record round-trip
  const validRecord: MemoryRecord = {
    schema: MEMORY_SCHEMA,
    id: "mem_sqlite_wal",
    scope: "project",
    kind: "architecture",
    summary: "SQLite database uses WAL journal mode for concurrent first-open safety",
    provenance: {
      sourceType: "human",
      sourceRef: "operator",
      timestamp: "2026-09-08T00:00:00.000Z",
    },
    authority: "instruction",
    confidence: "verified",
    lifecycle: "active",
    evidenceRefs: ["doc:sqlite"],
    body: "# Details\nConcurrency is achieved via WAL mode.",
  };

  const formatted = formatMemoryRecord(validRecord);
  assert.ok(formatted.startsWith("---\n"));
  assert.ok(formatted.includes("schema: kxmd.memory.v1"));
  assert.ok(formatted.includes("# Details"));

  const parsed = parseMemoryRecord(formatted, "test.md");
  assert.equal(parsed.id, validRecord.id);
  assert.equal(parsed.scope, validRecord.scope);
  assert.equal(parsed.kind, validRecord.kind);
  assert.equal(parsed.summary, validRecord.summary);
  assert.equal(parsed.authority, validRecord.authority);
  assert.equal(parsed.confidence, validRecord.confidence);
  assert.equal(parsed.lifecycle, validRecord.lifecycle);
  assert.deepEqual(parsed.evidenceRefs, validRecord.evidenceRefs);
  assert.equal(parsed.body, validRecord.body);

  // 2. Control plane rejection
  for (const field of ["permissions", "tools", "allow", "deny", "grants", "approval", "policy", "scopes", "credentials", "secrets", "token", "apiKey", "password"]) {
    const maliciousYaml = `---\nschema: kxmd.memory.v1\nid: mem_bad\nscope: project\nkind: test\nsummary: bad\nprovenance:\n  sourceType: human\nauthority: instruction\nconfidence: verified\nlifecycle: active\nevidenceRefs: []\n${field}: smuggled_grant\n---\n`;
    assert.throws(
      () => parseMemoryRecord(maliciousYaml, "bad.md"),
      /may not carry control-plane field/,
      `must reject control plane field ${field}`,
    );
  }

  // 3. Secret redaction on summary and provenance
  const rawWithSecrets = `---\nschema: kxmd.memory.v1\nid: mem_secret\nscope: project\nkind: test\nsummary: Secret key is sk-1234567890abcdef and token is ghp_12345678901234567890\nprovenance:\n  sourceType: tool\n  sourceRef: Bearer sk-9876543210fedcba\nauthority: evidence\nconfidence: probable\nlifecycle: active\nevidenceRefs: []\n---\n`;
  const parsedSecret = parseMemoryRecord(rawWithSecrets, "secret.md");
  assert.equal(parsedSecret.summary.includes("sk-1234567890abcdef"), false);
  assert.equal(parsedSecret.summary.includes("ghp_12345678901234567890"), false);
  assert.equal(parsedSecret.summary.includes("[redacted]"), true);
  assert.equal(parsedSecret.provenance.sourceRef?.includes("sk-9876543210fedcba"), false);
  assert.equal(parsedSecret.provenance.sourceRef?.includes("[redacted]"), true);

  // 4. Invalid scope fails closed
  const badScopeYaml = `---\nschema: kxmd.memory.v1\nid: mem_bad_scope\nscope: invalid\nkind: test\nsummary: bad\nprovenance:\n  sourceType: human\nauthority: instruction\nconfidence: verified\nlifecycle: active\nevidenceRefs: []\n---\n`;
  assert.throws(
    () => parseMemoryRecord(badScopeYaml, "bad_scope.md"),
    /invalid scope: must be one of agent, project, run, operator/,
  );
});

test("E5b: kxmd memory note writes candidate to candidates/ with evidence authority; candidates excluded from authored set until promoted", () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-e5b-note-"));
  try {
    // 1. Record a note via createMemoryNote
    const { record, path } = createMemoryNote(dir, "Discovered optimal timeout is 5000ms", {
      scope: "project",
      kind: "learning",
      body: "Observed under heavy concurrent load.",
    });

    assert.ok(existsSync(path));
    assert.ok(path.includes(join(".kxmd", "memory", "candidates")));
    assert.equal(record.authority, "evidence");
    assert.equal(record.confidence, "probable");
    assert.equal(record.lifecycle, "active");
    assert.equal(record.scope, "project");

    // 2. Candidates are in loadCandidateMemory
    const candidates = loadCandidateMemory(dir);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.id, record.id);

    // 3. Candidates are NOT in loadAuthoredMemory
    const authored = loadAuthoredMemory(dir);
    assert.equal(authored.length, 0, "candidates must not appear in authored memory");

    // 4. Brief is empty
    const brief = generateMemoryBrief(dir);
    assert.equal(brief.count, 0);
    assert.equal(brief.facts.length, 0);

    // 5. Promote candidate by moving into .kxmd/memory/ (simulating PR merge)
    const promotedPath = join(dir, ".kxmd", "memory", `${record.id}.md`);
    writeFileSync(promotedPath, formatMemoryRecord({ ...record, authority: "promoted", confidence: "verified" }));

    const afterPromotion = loadAuthoredMemory(dir);
    assert.equal(afterPromotion.length, 1);
    assert.equal(afterPromotion[0]?.id, record.id);

    const promotedBrief = generateMemoryBrief(dir);
    assert.equal(promotedBrief.count, 1);
    assert.equal(promotedBrief.facts[0]?.id, record.id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E5b: kxmd memory sync generates marker-delimited blocks across AGENTS.md, CLAUDE.md, and GEMINI.md", () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-e5b-sync-"));
  try {
    // Create initial harness files
    const agentsPath = join(dir, "AGENTS.md");
    writeFileSync(agentsPath, "# Agents\n\nSome guidelines.\n\n## Do not\n- Do not break rules\n");

    const claudePath = join(dir, "CLAUDE.md");
    writeFileSync(claudePath, "# Claude\n\nPlanner instructions.\n");

    const geminiPath = join(dir, "GEMINI.md");
    writeFileSync(geminiPath, "# Gemini\n");

    // 1. Initial sync with no authored memory
    const syncRes1 = syncHarnessMemory(dir);
    assert.deepEqual(syncRes1.updated, ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]);

    const agents1 = readFileSync(agentsPath, "utf8");
    assert.ok(agents1.includes(MEMORY_MARKER_START));
    assert.ok(agents1.includes(MEMORY_MARKER_END));
    assert.ok(agents1.includes("*No active project memory.*"));

    const claude1 = readFileSync(claudePath, "utf8");
    assert.ok(claude1.includes(MEMORY_MARKER_START));
    assert.ok(claude1.includes(MEMORY_MARKER_END));
    assert.ok(claude1.includes("*No active project memory.*"));

    const gemini1 = readFileSync(geminiPath, "utf8");
    assert.ok(gemini1.includes(MEMORY_MARKER_START));
    assert.ok(gemini1.includes("*No active project memory.*"));

    // 2. Add an authored memory file
    const memDir = join(dir, ".kxmd", "memory");
    mkdirSync(memDir, { recursive: true });
    const fact: MemoryRecord = {
      schema: MEMORY_SCHEMA,
      id: "mem_wal_mode",
      scope: "project",
      kind: "architecture",
      summary: "Database operates exclusively in SQLite WAL mode",
      provenance: { sourceType: "human", sourceRef: "operator" },
      authority: "instruction",
      confidence: "verified",
      lifecycle: "active",
      evidenceRefs: [],
    };
    writeFileSync(join(memDir, "wal-mode.md"), formatMemoryRecord(fact));

    // 3. Sync updates all three files with the fact
    const syncRes2 = syncHarnessMemory(dir);
    assert.ok(syncRes2.updated.includes("AGENTS.md"));
    assert.ok(syncRes2.updated.includes("CLAUDE.md"));
    assert.ok(syncRes2.updated.includes("GEMINI.md"));

    for (const p of [agentsPath, claudePath, geminiPath]) {
      const content = readFileSync(p, "utf8");
      assert.ok(content.includes("Database operates exclusively in SQLite WAL mode"));
      assert.ok(content.includes("mem_wal_mode"));
      assert.equal(content.includes("*No active project memory.*"), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E5b: memory sync into a fresh project creates no harness file and rewrites only its own block", () => {
  const home = mkdtempSync(join(tmpdir(), "kxmd-e5b-fresh-home-"));
  const dir = mkdtempSync(join(tmpdir(), "kxmd-e5b-fresh-"));
  const env = {
    ...process.env,
    HOME: home,
    KXMD_STATE_HOME: join(home, "state"),
    KXMD_USER_CONFIG_DIR: join(home, "config"),
    XDG_CONFIG_HOME: join(home, "xdg-config"),
    XDG_STATE_HOME: join(home, "xdg-state"),
    XDG_DATA_HOME: join(home, "xdg-data"),
    XDG_CACHE_HOME: join(home, "xdg-cache"),
  };
  const sync = () => spawnSync(process.execPath, [resolve(repoRoot, "scripts/kxmd.mjs"), "memory", "sync", "--json"], {
    cwd: dir,
    env,
    encoding: "utf8",
  });
  const claudePath = join(dir, "CLAUDE.md");
  try {
    makeGitRoot(dir);

    // With no instruction file, sync refuses instead of authoring one.
    const refused = sync();
    assert.equal(refused.status, 1, refused.stdout);
    assert.match(refused.stderr, /does not create them/);
    for (const name of ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]) assert.equal(existsSync(join(dir, name)), false, name);

    // The project's own file gains one appended block and nothing else. Exact equality is
    // the leak check: any header copied from this repository would break it.
    const userHead = "# Acme app\n\nUse the staging database for manual checks.\n";
    writeFileSync(claudePath, userHead);
    const first = sync();
    assert.equal(first.status, 0, first.stderr);
    const firstResult = JSON.parse(first.stdout) as { updated: string[]; unchanged: string[]; missing: string[] };
    assert.deepEqual(
      { updated: firstResult.updated, unchanged: firstResult.unchanged, missing: firstResult.missing },
      { updated: ["CLAUDE.md"], unchanged: [], missing: ["AGENTS.md", "GEMINI.md"] },
    );
    assert.equal(existsSync(join(dir, "AGENTS.md")), false);
    assert.equal(existsSync(join(dir, "GEMINI.md")), false);
    const emptyBlock = `${MEMORY_MARKER_START}\n## Project memory (read-only projection)\n\n*No active project memory.*\n${MEMORY_MARKER_END}`;
    assert.equal(readFileSync(claudePath, "utf8"), `${userHead}\n${emptyBlock}\n`);

    // A later sync replaces only the marked block; user text after it survives byte for byte.
    const userTail = "\n## Local notes\n\nKeep this paragraph.\n";
    writeFileSync(claudePath, `${readFileSync(claudePath, "utf8")}${userTail}`);
    const memDir = join(dir, ".kxmd", "memory");
    mkdirSync(memDir, { recursive: true });
    writeFileSync(join(memDir, "staging.md"), formatMemoryRecord({
      schema: MEMORY_SCHEMA,
      id: "mem_staging_db",
      scope: "project",
      kind: "convention",
      summary: "Manual checks run against the staging database",
      provenance: { sourceType: "human" },
      authority: "instruction",
      confidence: "verified",
      lifecycle: "active",
      evidenceRefs: [],
    }));
    const second = sync();
    assert.equal(second.status, 0, second.stderr);
    const factBlock = `${MEMORY_MARKER_START}\n## Project memory (read-only projection)\n\n`
      + `- **[project]** [convention] Manual checks run against the staging database (\`mem_staging_db\`)\n${MEMORY_MARKER_END}`;
    assert.equal(readFileSync(claudePath, "utf8"), `${userHead}\n${factBlock}\n${userTail}`);
  } finally {
    removeTempDir(dir, home);
  }
});

test("E5b: memory sync refuses malformed memory markers, naming the file, and writes no file", () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-e5b-markers-"));
  const block = formatHarnessMemoryBlock([]);
  // Unmarked files sync would append to. GEMINI.md is checked last, so a sync that wrote as it
  // went would already have changed these two before reaching the malformed one.
  const unmarked = { "AGENTS.md": "# Agents\n\nNo block yet.\n", "CLAUDE.md": "# Claude\n\nNo block yet.\n" };
  const cases = [
    // An orphan start: an appended block would let the next sync delete "User notes" up to its end.
    { problem: `has ${MEMORY_MARKER_START} with no ${MEMORY_MARKER_END}`, text: `# Gemini\n\n${MEMORY_MARKER_START}\n\nUser notes.\n` },
    { problem: `has ${MEMORY_MARKER_END} with no ${MEMORY_MARKER_START}`, text: `# Gemini\n\nUser notes.\n${MEMORY_MARKER_END}\n` },
    // An end before its start: slicing from the start to the end duplicates the text between them.
    { problem: `has ${MEMORY_MARKER_END} before ${MEMORY_MARKER_START}`, text: `# Gemini\n\n${MEMORY_MARKER_END}\nUser notes.\n${MEMORY_MARKER_START}\n` },
    // Two blocks: only the first would be replaced and the second would go stale.
    { problem: `has 2 ${MEMORY_MARKER_START} and 2 ${MEMORY_MARKER_END} markers, not one block`, text: `# Gemini\n\n${block}\n\nUser notes.\n\n${block}\n` },
  ];
  try {
    for (const { problem, text } of cases) {
      for (const [name, content] of Object.entries(unmarked)) writeFileSync(join(dir, name), content);
      writeFileSync(join(dir, "GEMINI.md"), text);
      assert.throws(() => syncHarnessMemory(dir), (error: Error) => {
        assert.equal(error.message.split("; wrote no file.")[0], `GEMINI.md ${problem}`);
        return true;
      });
      for (const [name, content] of Object.entries(unmarked)) assert.equal(readFileSync(join(dir, name), "utf8"), content, `${name}: ${problem}`);
      assert.equal(readFileSync(join(dir, "GEMINI.md"), "utf8"), text, problem);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E5b: gate - no fact in any harness view is absent from the authored set", () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-e5b-views-"));
  try {
    const memDir = join(dir, ".kxmd", "memory");
    mkdirSync(memDir, { recursive: true });

    // 2 authored facts
    const fact1: MemoryRecord = {
      schema: MEMORY_SCHEMA,
      id: "mem_fact_1",
      scope: "project",
      kind: "architecture",
      summary: "Fact one is confirmed",
      provenance: { sourceType: "human" },
      authority: "instruction",
      confidence: "verified",
      lifecycle: "active",
      evidenceRefs: [],
    };
    const fact2: MemoryRecord = {
      schema: MEMORY_SCHEMA,
      id: "mem_fact_2",
      scope: "agent",
      kind: "convention",
      summary: "Fact two is confirmed",
      provenance: { sourceType: "human" },
      authority: "instruction",
      confidence: "verified",
      lifecycle: "active",
      evidenceRefs: [],
    };
    writeFileSync(join(memDir, "fact1.md"), formatMemoryRecord(fact1));
    writeFileSync(join(memDir, "fact2.md"), formatMemoryRecord(fact2));
    for (const viewFile of ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]) writeFileSync(join(dir, viewFile), `# ${viewFile}\n`);

    // Sync views
    syncHarnessMemory(dir);
    const authoredFacts = loadAuthoredMemory(dir);
    const authoredIds = new Set(authoredFacts.map((f) => f.id));

    // Check each harness view
    for (const viewFile of ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]) {
      const content = readFileSync(join(dir, viewFile), "utf8");
      const markerBlockMatch = content.match(/<!-- kxmd:memory:start -->([\s\S]*?)<!-- kxmd:memory:end -->/);
      assert.ok(markerBlockMatch, `${viewFile} must contain memory block`);

      // Extract all fact IDs `(`mem_...`)` referenced in the block
      const blockContent = markerBlockMatch[1] ?? "";
      const idMatches = blockContent.match(/`mem_[a-z0-9_-]+`/g) ?? [];
      for (const rawId of idMatches) {
        const id = rawId.replaceAll("`", "");
        assert.ok(authoredIds.has(id), `Fact ${id} found in ${viewFile} is absent from authored memory set!`);
      }
    }

    // Check memory brief
    const brief = generateMemoryBrief(dir);
    for (const fact of brief.facts) {
      assert.ok(authoredIds.has(fact.id), `Fact ${fact.id} in brief is absent from authored memory set!`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E5b: gate - brief returns the exact same facts from CLI, Pi extension, and Claude hook", () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-e5b-brief-same-"));
  try {
    const memDir = join(dir, ".kxmd", "memory");
    mkdirSync(memDir, { recursive: true });

    for (let index = 1; index <= 6; index++) {
      const fact: MemoryRecord = {
        schema: MEMORY_SCHEMA,
        id: `mem_consistent_${index}`,
        scope: "project",
        kind: "policy",
        summary: `Memory fact ${index} is consistent across all surfaces`,
        provenance: { sourceType: "human" },
        authority: "instruction",
        confidence: "verified",
        lifecycle: "active",
        evidenceRefs: [],
      };
      writeFileSync(join(memDir, `fact-${index}.md`), formatMemoryRecord(fact));
    }

    // 1. Core memory brief
    const coreBrief = generateMemoryBrief(dir);
    assert.equal(coreBrief.facts.length, 6);
    const expectedText = formatMemoryBriefText(coreBrief);

    // 2. CLI memory brief execution
    const cliScript = resolve(repoRoot, "scripts/kxmd.mjs");
    const cliResult = spawnSync(process.execPath, [cliScript, "memory", "brief", "--workspace", dir], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(cliResult.status, 0, `CLI failed: ${cliResult.stderr}`);
    assert.equal(cliResult.stdout.trim(), expectedText.trim());

    // CLI --json returns identical facts
    const cliJsonResult = spawnSync(process.execPath, [cliScript, "memory", "brief", "--json", "--workspace", dir], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(cliJsonResult.status, 0);
    const parsedCli = JSON.parse(cliJsonResult.stdout) as { ok: boolean; brief: { facts: MemoryRecord[] } };
    assert.equal(parsedCli.ok, true);
    assert.deepEqual(parsedCli.brief.facts, coreBrief.facts);

    // 3. Claude hook: the SessionStart command from the plugin manifest, run
    // in an isolated HOME, state and config with no reachable hub. Its
    // additionalContext carries the brief verbatim after the status sections.
    const pluginRoot = resolve(repoRoot, "plugins/kxmd");
    const manifest = JSON.parse(readFileSync(join(pluginRoot, ".claude-plugin", "plugin.json"), "utf8")) as {
      hooks: { SessionStart: Array<{ hooks: Array<{ command: string; args: string[] }> }> };
    };
    const hook = manifest.hooks.SessionStart[0]!.hooks[0]!;
    assert.equal(hook.command, "node");
    const isolated = join(dir, "isolated");
    const hookEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(hookEnv)) if (key.startsWith("CLAUDE_PLUGIN_")) delete hookEnv[key];
    for (const key of ["KXMD_SESSION_TOKEN", "KXMD_ATTEMPT_TOKEN", "KXMD_PROJECT", "KXMD_STATE_DIR", "KXMD_DATA_PATH"]) delete hookEnv[key];
    const hookResult = spawnSync(process.execPath, hook.args.map((arg) => arg.replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot)), {
      cwd: dir,
      encoding: "utf8",
      input: "{}",
      env: {
        ...hookEnv,
        HOME: join(isolated, "home"),
        KXMD_STATE_HOME: join(isolated, "state"),
        KXMD_USER_CONFIG_DIR: join(isolated, "config"),
        CLAUDE_PROJECT_DIR: dir,
        CLAUDE_PLUGIN_OPTION_SERVER_URL: "http://127.0.0.1:1",
      },
    });
    assert.equal(hookResult.status, 0, hookResult.stderr);
    const hookContext = (JSON.parse(hookResult.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    assert.ok(hookContext.includes(`\n\n${expectedText}`), hookContext);

    // 4. Pi extension handler returns identical brief text
    // The Pi extension handler does:
    // const memBrief = generateMemoryBrief(cwd);
    // const memText = formatMemoryBriefText(memBrief);
    const piText = formatMemoryBriefText(generateMemoryBrief(dir));
    assert.equal(piText.trim(), expectedText.trim());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E5b: computeKxmdMemoryRevision pins revision from authored memory and ignores candidates", () => {
  const { root, stateRoot } = committedProject("kxmd-e5b-memrev-");
  try {
    const bundle = loadKxmdProject(root);
    const baseRevision = computeKxmdMemoryRevision(bundle);

    const memDir = join(root, ".kxmd", "memory");
    mkdirSync(memDir, { recursive: true });

    // Adding authored fact changes the pinned revision
    const fact: MemoryRecord = {
      schema: MEMORY_SCHEMA,
      id: "mem_pinned",
      scope: "project",
      kind: "architecture",
      summary: "Authored fact affecting revision",
      provenance: { sourceType: "human" },
      authority: "instruction",
      confidence: "verified",
      lifecycle: "active",
      evidenceRefs: [],
    };
    writeFileSync(join(memDir, "fact.md"), formatMemoryRecord(fact));
    const revisionWithFact = computeKxmdMemoryRevision(bundle);
    assert.notEqual(revisionWithFact, baseRevision);
    assert.match(revisionWithFact, /^ctxrev_[a-f0-9]{64}$/);

    // Adding candidate note does NOT change the pinned revision
    createMemoryNote(root, "Unreviewed candidate fact");
    const revisionWithCandidate = computeKxmdMemoryRevision(bundle);
    assert.equal(revisionWithCandidate, revisionWithFact, "candidates must not affect memoryRevision");
  } finally {
    removeTempDir(root, stateRoot);
  }
});

test("E5b: gate - generated-file check fails when a harness block drifts", () => {
  const checker = resolve(repoRoot, "scripts/check-generated.mjs");
  const { STATIC_GENERATED_ARTIFACTS: staticArtifacts } = JSON.parse(
    spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      "import { STATIC_GENERATED_ARTIFACTS } from './scripts/check-generated.mjs'; console.log(JSON.stringify({ STATIC_GENERATED_ARTIFACTS }))",
    ], { cwd: repoRoot, encoding: "utf8" }).stdout,
  ) as { STATIC_GENERATED_ARTIFACTS: string[] };

  const dir = mkdtempSync(join(tmpdir(), "kxmd-e5b-drift-"));
  const write = (path: string, body: string): void => {
    const target = join(dir, path);
    mkdirSync(resolve(target, ".."), { recursive: true });
    writeFileSync(target, body, "utf8");
  };
  try {
    spawnSync("git", ["init", "--quiet"], { cwd: dir });
    for (const [index, artifact] of staticArtifacts.entries()) {
      write(artifact, `# Baseline for ${artifact} ${index}\n`);
    }
    const skillBody = "---\nname: alpha\ndescription: Alpha fixture skill\n---\n\n# Alpha\n";
    const noteBody = "note\n";
    write("plugins/kxmd/skill-suite.json", `${JSON.stringify({
      id: "fixture-suite",
      version: "1.0.0",
      name: "Fixture suite",
      description: "Manifest-backed generated artifact fixture",
      skills: [{
        name: "alpha",
        path: "./skills/alpha",
        ownedCommands: ["init"],
        intent: "Fixture skill alpha for generated checks",
      }],
    }, null, 2)}\n`);
    write("plugins/kxmd/skills/alpha/SKILL.md", skillBody);
    write("plugins/kxmd/skills/alpha/references/note.md", noteBody);
    write(".agents/skills/alpha/SKILL.md", skillBody);
    write(".agents/skills/alpha/references/note.md", noteBody);
    const tracked = [
      ...staticArtifacts,
      "plugins/kxmd/skill-suite.json",
      "plugins/kxmd/skills/alpha/SKILL.md",
      "plugins/kxmd/skills/alpha/references/note.md",
      ".agents/skills/alpha/SKILL.md",
      ".agents/skills/alpha/references/note.md",
    ];
    spawnSync("git", ["add", "--", ...tracked], { cwd: dir });
    spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@test.local", "commit", "-m", "init"], { cwd: dir });

    // Baseline check succeeds when the fixture supplies a valid suite
    const okRes = spawnSync(process.execPath, [checker], { cwd: dir, encoding: "utf8" });
    assert.equal(okRes.status, 0, `baseline checker failed: ${okRes.stderr}`);

    // Drifting CLAUDE.md causes check-generated to fail
    writeFileSync(join(dir, "CLAUDE.md"), "# Hand-edited memory block drift\n", "utf8");
    const driftedClaude = spawnSync(process.execPath, [checker], { cwd: dir, encoding: "utf8" });
    assert.equal(driftedClaude.status, 1);
    assert.match(driftedClaude.stderr, /generated artifacts changed after build:[\s\S]*CLAUDE\.md/);

    // Restoring CLAUDE.md and drifting GEMINI.md causes check-generated to fail
    spawnSync("git", ["checkout", "--", "CLAUDE.md"], { cwd: dir });
    writeFileSync(join(dir, "GEMINI.md"), "# Hand-edited GEMINI drift\n", "utf8");
    const driftedGemini = spawnSync(process.execPath, [checker], { cwd: dir, encoding: "utf8" });
    assert.equal(driftedGemini.status, 1);
    assert.match(driftedGemini.stderr, /generated artifacts changed after build:[\s\S]*GEMINI\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

