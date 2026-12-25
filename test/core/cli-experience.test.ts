import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import test from "node:test";
import {
  loadKxmdConfig,
  setKxmdConfigValue,
  getKxmdConfigValue,
  formatKxmdConfig,
  KXMD_CONFIG_SCHEMA,
  type KxmdResolvedConfig,
} from "../../plugins/kxmd/src/config.ts";
import { generateShellCompletion } from "../../plugins/kxmd/src/autocomplete.ts";
import {
  completionRcTarget,
  completionScriptPath,
  detectShell,
  installPathEntry,
  installShellCompletion,
  kxmdBinDir,
} from "../../plugins/kxmd/src/completion-install.ts";
import { suggestWorkflowAndRoles } from "../../plugins/kxmd/src/suggest.ts";
import {
  createGoal,
  createTask,
  listGoals,
  listTasks,
  updateTaskStatus,
  syncTaskWithTracker,
  GOAL_SCHEMA,
  TASK_SCHEMA,
} from "../../plugins/kxmd/src/task-manager.ts";
import { runCli as runCliImplementation, type CliIo } from "../../plugins/kxmd/src/cli.ts";
import { PROMOTION_REQUIRED_EVALUATIONS } from "../../plugins/kxmd/src/skills.ts";
import { DatabaseSync } from "../../plugins/kxmd/src/sqlite.ts";
import { KxmdRunEventStore, kxmdProjectRunEventsPath, kxmdRuntimePaths } from "../../plugins/kxmd/src/runtime-store.ts";
import { kxmdSupervisorStatus } from "../../plugins/kxmd/src/runtime-supervisor.ts";
import { WORKFLOW_TEMPLATES } from "../../plugins/kxmd/src/workflow-manager.ts";
import { loadKxmdProject } from "../../plugins/kxmd/src/project-config.ts";
import { compileKxmdWorkflow } from "../../plugins/kxmd/src/engine-compile.ts";

function createSandbox(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-cli-exp-"));
  return {
    dir,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best effort
      }
    },
  };
}

test("config: loads defaults and resolves user/repo overrides", () => {
  const sandbox = createSandbox();
  try {
    const config = loadKxmdConfig(sandbox.dir, {
      userConfigDir: join(sandbox.dir, "user-config"),
    });
    assert.equal(config.schema, KXMD_CONFIG_SCHEMA);
    assert.equal(config.dash.defaultScreen, "agents");
    assert.equal(config.sync.defaultTracker, "none");
    assert.equal(config.user.theme, "dark");
    assert.equal(config.improvement.promotionPolicy, "manual_pr");
    assert.equal(config.improvement.telemetryHalfLifeDays, 14);
    assert.equal(config.routing.shadowExecution.enabled, false);
    assert.equal(config.routing.shadowExecution.sampleRate, 0.05);
    assert.equal(config.routing.circuitBreaker?.mode, "soft_demotion");
    assert.equal(config.routing.circuitBreaker?.failureThreshold, 3);
    assert.equal(config.telemetry.federated, true);
    assert.equal(config.telemetry.anonymize, true);

    // Set repo-level config
    setKxmdConfigValue(sandbox.dir, "user.preferredModel", "grok-4.6", { scope: "project" });
    setKxmdConfigValue(sandbox.dir, "sync.defaultTracker", "github", { scope: "project" });
    setKxmdConfigValue(sandbox.dir, "dash.defaultScreen", "workflows", { scope: "project" });
    setKxmdConfigValue(sandbox.dir, "improvement.promotionPolicy", "critic_quorum", { scope: "project" });

    const reloaded = loadKxmdConfig(sandbox.dir, {
      userConfigDir: join(sandbox.dir, "user-config"),
    });
    assert.equal(reloaded.user.preferredModel, "grok-4.6");
    assert.equal(reloaded.sync.defaultTracker, "github");
    assert.equal(reloaded.dash.defaultScreen, "workflows");
    assert.equal(reloaded.improvement.promotionPolicy, "critic_quorum");

    setKxmdConfigValue(sandbox.dir, "improvement.promotionPolicy", "auto_threshold", { scope: "project" });
    setKxmdConfigValue(sandbox.dir, "routing.shadowExecution.enabled", true, { scope: "project" });
    setKxmdConfigValue(sandbox.dir, "routing.shadowExecution.sampleRate", 0.15, { scope: "project" });
    setKxmdConfigValue(sandbox.dir, "routing.circuitBreaker.mode", "quarantine", { scope: "project" });
    setKxmdConfigValue(sandbox.dir, "telemetry.federated", false, { scope: "project" });
    const reloaded2 = loadKxmdConfig(sandbox.dir, {
      userConfigDir: join(sandbox.dir, "user-config"),
    });
    assert.equal(reloaded2.improvement.promotionPolicy, "auto_threshold");
    assert.equal(reloaded2.routing.shadowExecution.enabled, true);
    assert.equal(reloaded2.routing.shadowExecution.sampleRate, 0.15);
    assert.equal(reloaded2.routing.circuitBreaker?.mode, "quarantine");
    assert.equal(reloaded2.telemetry.federated, false);

    // improvement.* fails closed: an unknown policy is manual_pr and an out-of-range half-life is 14 days.
    setKxmdConfigValue(sandbox.dir, "improvement.promotionPolicy", "auto_merge", { scope: "project" });
    setKxmdConfigValue(sandbox.dir, "improvement.telemetryHalfLifeDays", 0, { scope: "project" });
    const normalized = loadKxmdConfig(sandbox.dir, {
      userConfigDir: join(sandbox.dir, "user-config"),
    });
    assert.equal(normalized.improvement.promotionPolicy, "manual_pr");
    assert.equal(normalized.improvement.telemetryHalfLifeDays, 14);

    // Getter works for deep keys
    assert.equal(getKxmdConfigValue(reloaded, "user.preferredModel"), "grok-4.6");
    assert.equal(getKxmdConfigValue(reloaded, "dash.defaultScreen"), "workflows");
    assert.equal(getKxmdConfigValue(reloaded, "non.existent.key"), undefined);

    // Formatter outputs valid text
    const text = formatKxmdConfig(reloaded);
    assert.match(text, /preferredModel:\s*grok-4\.6/);
  } finally {
    sandbox.cleanup();
  }
});

test("autocomplete: generates bash, zsh, and fish completion scripts", () => {
  const bash = generateShellCompletion("bash");
  assert.match(bash, /_kxmd_completions\(\)/);
  assert.match(bash, /workflow/);
  assert.match(bash, /memory/);
  assert.match(bash, /context/);
  assert.match(bash, /dash/);
  assert.match(bash, /suggest/);
  assert.match(bash, /task/);
  assert.match(bash, /goal/);

  const zsh = generateShellCompletion("zsh");
  assert.match(zsh, /#compdef kxmd/);
  assert.match(zsh, /_kxmd\(\)/);

  const fish = generateShellCompletion("fish");
  assert.match(fish, /complete -c kxmd/);
});

test("completion install: detects shell, writes script and rc stanza idempotently", () => {
  const sandbox = createSandbox();
  const home = join(sandbox.dir, "home");
  const config = join(sandbox.dir, "config");
  mkdirSync(home, { recursive: true });
  mkdirSync(config, { recursive: true });
  try {
    // detection from $SHELL
    assert.equal(detectShell({ SHELL: "/usr/bin/zsh" } as NodeJS.ProcessEnv), "zsh");
    assert.equal(detectShell({ SHELL: "/bin/bash" } as NodeJS.ProcessEnv), "bash");
    assert.equal(detectShell({ SHELL: "/usr/local/bin/fish" } as NodeJS.ProcessEnv), "fish");
    assert.equal(detectShell({} as NodeJS.ProcessEnv), "unknown");

    const env = { HOME: home, SHELL: "/bin/bash", KXMD_USER_CONFIG_DIR: config } as NodeJS.ProcessEnv;

    // dry-run plans without writing
    const planned = installShellCompletion("auto", { env, homeDir: home, configDir: config, dryRun: true });
    assert.equal(planned.ok, true);
    assert.equal(planned.shell, "bash");
    assert.equal(planned.alreadyInstalled, false);
    assert.equal(existsSync(completionScriptPath("bash", { env, homeDir: home, configDir: config })), false);

    // real install writes the script and appends one rc stanza
    const first = installShellCompletion("auto", { env, homeDir: home, configDir: config });
    assert.equal(first.ok, true);
    assert.equal(first.rcModified, true);
    const scriptPath = completionScriptPath("bash", { env, homeDir: home, configDir: config });
    assert.equal(existsSync(scriptPath), true);
    assert.equal(readFileSync(scriptPath, "utf8"), generateShellCompletion("bash"));
    const rc = readFileSync(join(home, ".bashrc"), "utf8");
    assert.match(rc, /# kxmd completion/);
    assert.ok(rc.includes(scriptPath));

    // second install is idempotent: no duplicate stanza, script unchanged
    const second = installShellCompletion("auto", { env, homeDir: home, configDir: config });
    assert.equal(second.ok, true);
    assert.equal(second.alreadyInstalled, true);
    assert.equal(second.rcModified, false);
    const rcAfter = readFileSync(join(home, ".bashrc"), "utf8");
    assert.equal(rcAfter.match(/# kxmd completion/g)?.length, 1);

    // zsh uses .zshrc; fish writes only to the auto-loaded completions dir
    const zshHome = join(sandbox.dir, "zsh-home");
    mkdirSync(zshHome, { recursive: true });
    const zsh = installShellCompletion("zsh", { env: { ...env, HOME: zshHome, SHELL: "/bin/zsh" }, homeDir: zshHome, configDir: config });
    assert.equal(zsh.ok, true);
    assert.ok(zsh.rcFile?.endsWith(".zshrc"));

    const fishHome = join(sandbox.dir, "fish-home");
    mkdirSync(fishHome, { recursive: true });
    const fish = installShellCompletion("fish", { env: { ...env, HOME: fishHome, SHELL: "/usr/bin/fish" }, homeDir: fishHome, configDir: config });
    assert.equal(fish.ok, true);
    assert.equal(fish.rcFile, undefined);
    assert.equal(existsSync(join(fishHome, ".config", "fish", "completions", "kxmd.fish")), true);

    // unknown shell fails closed with a reason
    const unknown = installShellCompletion("auto", { env: { ...env, SHELL: "/bin/tcsh" }, homeDir: home, configDir: config });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.reason, "shell_not_detected");
  } finally {
    sandbox.cleanup();
  }
});

test("completion install: PATH entry is added once and only when missing", () => {
  const sandbox = createSandbox();
  const home = join(sandbox.dir, "home");
  const binDir = join(sandbox.dir, "bin");
  mkdirSync(home, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  const executable = join(binDir, process.platform === "win32" ? "kxmd.cmd" : "kxmd");
  writeFileSync(executable, "#!/bin/sh\n", { mode: 0o755 });
  try {
    const env = { HOME: home, SHELL: "/bin/bash", PATH: ["/usr/bin", "/bin"].join(delimiter) } as NodeJS.ProcessEnv;

    // bin dir discovery via explicit entry point
    const found = kxmdBinDir({ ...env, KXMD_ENTRY: executable });
    assert.equal(found, binDir);

    // already on PATH: nothing written
    const onPathEnv = { ...env, PATH: [binDir, "/usr/bin", "/bin"].join(delimiter), KXMD_ENTRY: executable } as NodeJS.ProcessEnv;
    const noop = installPathEntry("bash", { env: onPathEnv, homeDir: home, binDir });
    assert.equal(noop.ok, true);
    assert.equal(noop.alreadyInstalled, true);
    assert.equal(noop.rcModified, false);

    // missing: appended once, idempotent on rerun
    const first = installPathEntry("bash", { env, homeDir: home, binDir });
    assert.equal(first.ok, true);
    assert.equal(first.rcModified, true);
    const rc = readFileSync(join(home, ".bashrc"), "utf8");
    assert.match(rc, /# kxmd path/);
    assert.equal(rc.match(/# kxmd path/g)?.length, 1);

    const second = installPathEntry("bash", { env, homeDir: home, binDir });
    assert.equal(second.alreadyInstalled, true);
    assert.equal(second.rcModified, false);
    assert.equal(readFileSync(join(home, ".bashrc"), "utf8").match(/# kxmd path/g)?.length, 1);

    // dry-run never writes
    const otherHome = join(sandbox.dir, "home2");
    mkdirSync(otherHome, { recursive: true });
    const planned = installPathEntry("bash", { env, homeDir: otherHome, binDir, dryRun: true });
    assert.equal(planned.ok, true);
    assert.equal(existsSync(join(otherHome, ".bashrc")), false);
  } finally {
    sandbox.cleanup();
  }
});

test("cli completion install: executes cleanly with json and dry-run", async () => {
  const sandbox = createSandbox();
  const home = join(sandbox.dir, "home");
  const config = join(sandbox.dir, "config");
  const binDir = join(sandbox.dir, "bin");
  for (const dir of [home, config, binDir]) mkdirSync(dir, { recursive: true });
  const executable = join(binDir, process.platform === "win32" ? "kxmd.cmd" : "kxmd");
  writeFileSync(executable, "#!/bin/sh\n", { mode: 0o755 });
  try {
    const env = {
      HOME: home,
      SHELL: "/bin/bash",
      KXMD_USER_CONFIG_DIR: config,
      KXMD_ENTRY: executable,
      PATH: ["/usr/bin", "/bin"].join(delimiter),
    } as NodeJS.ProcessEnv;

    // dry-run: plans, writes nothing
    const planIo = capture();
    assert.equal(await runCli(["completion", "install", "--dry-run"], env, planIo, sandbox.dir), 0);
    assert.equal(existsSync(join(home, ".bashrc")), false);

    // real run: installs script, rc stanza, and PATH entry
    const io = capture();
    assert.equal(await runCli(["completion", "install"], env, io, sandbox.dir), 0);
    assert.equal(existsSync(join(config, "completions", "kxmd.bash")), true);
    const installedRc = readFileSync(join(home, ".bashrc"), "utf8");

    // rerun is idempotent
    const againIo = capture();
    assert.equal(await runCli(["completion", "install"], env, againIo, sandbox.dir), 0);
    assert.equal(readFileSync(join(home, ".bashrc"), "utf8"), installedRc);

    // json mode carries the structured report
    const jsonIo = capture();
    assert.equal(await runCli(["completion", "install", "--json"], env, jsonIo, sandbox.dir), 0);
    const parsed = JSON.parse(jsonIo.read().stdout) as { ok: boolean; shell: string; path?: { binDir?: string } };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.shell, "bash");
    assert.equal(parsed.path?.binDir, binDir);

    // explicit --shell zsh works and legacy generation still works
    const zshIo = capture();
    assert.equal(await runCli(["completion", "zsh"], env, zshIo, sandbox.dir), 0);
    assert.match(zshIo.read().stdout, /#compdef kxmd/);

    // --no-path skips PATH handling
    const noPathIo = capture();
    const noPathEnv = { ...env, HOME: join(sandbox.dir, "home3") } as NodeJS.ProcessEnv;
    mkdirSync(noPathEnv.HOME!, { recursive: true });
    assert.equal(await runCli(["completion", "install", "--no-path"], noPathEnv, noPathIo, sandbox.dir), 0);
    assert.doesNotMatch(noPathIo.read().stdout, /PATH entry/);
  } finally {
    sandbox.cleanup();
  }
});

test("suggest: refuses a Claude-only bug fix without verified harness authentication", () => {
  const suggestion = suggestWorkflowAndRoles("Fix a bug in an isolated worktree using Claude only");
  assert.equal(suggestion.workflowId, "bug-fix");
  assert.equal(suggestion.area, "software-engineering");
  assert.equal(suggestion.execution.supported, false);
  if (suggestion.execution.supported) assert.fail("a writer requires verified harness authentication");
  assert.equal(suggestion.execution.error, "harness_unavailable");
  assert.deepEqual(suggestion.roles, []);
  assert.equal("createCommand" in suggestion.execution, false);
  assert.equal("driveCommand" in suggestion.execution, false);
  assert.ok(suggestion.execution.nextSteps.some((step) => step.includes("Claude Code")));
  assert.equal(suggestion.suggestedCommand, "kxmd workflow add bug-fix --template implement-and-verify");
});

test("suggest recommendations install as flat, addressable workflows and name shipped KXMD skills", async () => {
  const sandbox = createSandbox();
  const env = {
    HOME: join(sandbox.dir, "home"),
    KXMD_USER_CONFIG_DIR: join(sandbox.dir, "user-config"),
    KXMD_SKIP_COMPLETION_PROMPT: "1",
    KXMD_SKIP_GUIDE_SETUP_PROMPT: "1",
    PATH: process.env.PATH,
  };
  const expected: Array<[string, string, string]> = [
    ["Fix flaky playwright gate timeout", "bug-fix", "software-engineering"],
    ["Add a new endpoint for the settings page", "feature-implementation", "software-engineering"],
    ["Refactor and simplify the module, deduplicate helpers", "refactoring", "software-engineering"],
    ["Remediate CVE vulnerability and sanitize prompt injection", "vulnerability-remediation", "security-reliability"],
    ["Harden idempotency with retry, lock and race handling for concurrency", "reliability-hardening", "security-reliability"],
    ["Migrate SQLite tables to support foreign key cascading and WAL mode", "pipeline-migration", "data-analytics"],
    ["Spike to investigate a prototype and benchmark it", "architecture-spike", "research-strategy"],
  ];
  try {
    assert.equal(spawnSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", sandbox.dir]).status, 0);
    const initIo = capture();
    assert.equal(await runCli(["init", "--name", "Suggestion templates"], env, initIo, sandbox.dir), 0, initIo.read().stderr);
    const skillsRoot = join(process.cwd(), "plugins", "kxmd", "skills");
    for (const [prompt, workflowId, area] of expected) {
      const suggestion = suggestWorkflowAndRoles(prompt);
      assert.equal(suggestion.workflowId, workflowId, prompt);
      assert.equal(suggestion.area, area, prompt);
      for (const skill of suggestion.suggestedSkills) {
        assert.ok(existsSync(join(skillsRoot, skill, "SKILL.md")), `${skill} ships in plugins/kxmd/skills`);
      }
      const installIo = capture();
      assert.equal(await runCli(suggestion.suggestedCommand.split(" ").slice(1), env, installIo, sandbox.dir), 0, installIo.read().stderr);
      const planIo = capture();
      assert.equal(await runCli(["run", workflowId, "--dry-run", "--json"], env, planIo, sandbox.dir), 0, planIo.read().stderr);
      assert.equal(JSON.parse(planIo.read().stdout).workflowId, workflowId);
    }
  } finally {
    sandbox.cleanup();
  }
});

test("task-manager: creates goals, tasks, updates lifecycle, and syncs with trackers", () => {
  const sandbox = createSandbox();
  try {
    const goal = createGoal(sandbox.dir, {
      title: "Deliver KXMD 0.6 Control Plane",
      area: "software-engineering",
      successMetrics: ["All verification gates green", "TUI and Web dashboards functional"],
    });
    assert.equal(goal.schema, GOAL_SCHEMA);
    assert.ok(goal.id.startsWith("goal_"));
    assert.equal(goal.status, "active");

    const goals = listGoals(sandbox.dir);
    assert.equal(goals.length, 1);
    assert.equal(goals[0]?.id, goal.id);

    const task = createTask(sandbox.dir, {
      goalId: goal.id,
      title: "Implement External Side-Effect Idempotency Ledger",
      objective: "Add SQLite external_effects table with preflight verification",
      acceptanceCriteria: [
        { description: "No duplicate PRs on crash recovery", required: true },
        { description: "CAS ledger tests pass", required: true },
      ],
      assignedWorkflow: "software-engineering/feature-implementation",
      trackerSync: {
        tracker: "github",
        issueKey: "127",
      },
    });
    assert.equal(task.schema, TASK_SCHEMA);
    assert.ok(task.id.startsWith("task_"));
    assert.equal(task.status, "todo");
    assert.equal(task.goalId, goal.id);

    const tasks = listTasks(sandbox.dir);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]?.id, task.id);

    // Update status
    const updated = updateTaskStatus(sandbox.dir, task.id, "in_progress", {
      workflowRunId: "run_01928abc",
    });
    assert.equal(updated.status, "in_progress");
    assert.equal(updated.workflowRunId, "run_01928abc");

    // Tracker sync simulation
    const synced = syncTaskWithTracker(sandbox.dir, task.id, {
      mockRemoteState: "open",
      commentReceipt: "Receipt sha256:abc verified",
    });
    assert.equal(synced.trackerSync?.syncStatus, "synced");
  } finally {
    sandbox.cleanup();
  }
});

function capture() {
  let stdout = "";
  let stderr = "";
  return {
    stdout: (text: string) => { stdout += text; },
    stderr: (text: string) => { stderr += text; },
    read: () => ({ stdout, stderr }),
  };
}

async function runCli(argv: string[], env: NodeJS.ProcessEnv, io: CliIo, cwd = process.cwd()): Promise<number> {
  const isolatedLogs = mkdtempSync(join(tmpdir(), "kxmd-cli-exp-run-"));
  try {
    return await runCliImplementation(argv, { KXMD_LOGS_DIR: isolatedLogs, KXMD_STATE_HOME: isolatedLogs, ...env }, io, cwd);
  } finally {
    rmSync(isolatedLogs, { recursive: true, force: true });
  }
}

test("cli commands: completion, config, suggest, goal, task, and studio layout execute cleanly", async () => {
  const sandbox = createSandbox();
  try {
    // 1. Completion
    const bashIo = capture();
    assert.equal(await runCli(["completion", "bash"], {}, bashIo, sandbox.dir), 0);
    assert.match(bashIo.read().stdout, /_kxmd_completions/);

    const zshIo = capture();
    assert.equal(await runCli(["completion", "zsh"], {}, zshIo, sandbox.dir), 0);
    assert.match(zshIo.read().stdout, /#compdef kxmd/);

    const fishIo = capture();
    assert.equal(await runCli(["completion", "fish"], {}, fishIo, sandbox.dir), 0);
    assert.match(fishIo.read().stdout, /complete -c kxmd/);

    const invalidIo = capture();
    assert.equal(await runCli(["completion", "invalid"], {}, invalidIo, sandbox.dir), 1);
    assert.match(invalidIo.read().stderr, /unsupported shell/);

    // 2. Config
    const configListIo = capture();
    assert.equal(await runCli(["config", "list"], {}, configListIo, sandbox.dir), 0);
    assert.match(configListIo.read().stdout, /dash:/);

    const configSetIo = capture();
    assert.equal(await runCli(["config", "set", "user.theme", "light", "--scope", "project"], {}, configSetIo, sandbox.dir), 0);
    assert.match(configSetIo.read().stdout, /Set user\.theme = light/);

    const configGetIo = capture();
    assert.equal(await runCli(["config", "get", "user.theme"], {}, configGetIo, sandbox.dir), 0);
    assert.match(configGetIo.read().stdout, /light/);

    // 3. Suggest
    const emptySuggestIo = capture();
    assert.equal(await runCli(["suggest"], {}, emptySuggestIo, sandbox.dir), 2);

    // 4. Goal
    const goalCreateIo = capture();
    assert.equal(
      await runCli(["goal", "create", "Release 0.6.0 MVP", "--area", "software-engineering", "--metric", "All tests green", "--target-date", "2026-09-08"], {}, goalCreateIo, sandbox.dir),
      0,
    );
    assert.match(goalCreateIo.read().stdout, /Created goal/);

    const goalListIo = capture();
    assert.equal(await runCli(["goal", "list"], {}, goalListIo, sandbox.dir), 0);
    assert.match(goalListIo.read().stdout, /Release 0\.6\.0 MVP/);

    // 5. Task
    const taskCreateIo = capture();
    assert.equal(
      await runCli(
        ["task", "create", "Cut 0.6.0 Release", "--objective", "Bump version and verify", "--workflow", "software-engineering/feature-implementation", "--tracker", "github", "--issue", "127"],
        {},
        taskCreateIo,
        sandbox.dir,
      ),
      0,
    );
    assert.match(taskCreateIo.read().stdout, /Created task task_/);
    const taskIdMatch = taskCreateIo.read().stdout.match(/Created task (task_[a-f0-9]+)/);
    assert.ok(taskIdMatch);
    const taskId = taskIdMatch[1]!;

    const taskListIo = capture();
    assert.equal(await runCli(["task", "list"], {}, taskListIo, sandbox.dir), 0);
    assert.match(taskListIo.read().stdout, /Cut 0\.6\.0 Release/);

    const taskGetIo = capture();
    assert.equal(await runCli(["task", "get", taskId], {}, taskGetIo, sandbox.dir), 0);
    assert.match(taskGetIo.read().stdout, /Title: Cut 0\.6\.0 Release/);

    const taskSyncIo = capture();
    assert.equal(await runCli(["task", "sync", taskId], {}, taskSyncIo, sandbox.dir), 0);
    assert.match(taskSyncIo.read().stdout, /Synced task/);

    const taskGetMissingIo = capture();
    assert.equal(await runCli(["task", "get", "task_nonexistent"], {}, taskGetMissingIo, sandbox.dir), 1);

    const taskRunMissingIo = capture();
    assert.equal(await runCli(["task", "run", "task_nonexistent"], {}, taskRunMissingIo, sandbox.dir), 1);

    // JSON mode coverage
    const configJsonIo = capture();
    assert.equal(await runCli(["--json", "config", "list"], {}, configJsonIo, sandbox.dir), 0);
    assert.match(configJsonIo.read().stdout, /"ok":\s*true/);

    const configGetJsonIo = capture();
    assert.equal(await runCli(["--json", "config", "get", "user.theme"], {}, configGetJsonIo, sandbox.dir), 0);
    assert.match(configGetJsonIo.read().stdout, /"value":\s*"light"/);

    const goalJsonIo = capture();
    assert.equal(await runCli(["--json", "goal", "list"], {}, goalJsonIo, sandbox.dir), 0);
    assert.match(goalJsonIo.read().stdout, /"count":/);

    const taskJsonIo = capture();
    assert.equal(await runCli(["--json", "task", "list"], {}, taskJsonIo, sandbox.dir), 0);
    assert.match(taskJsonIo.read().stdout, /"count":/);

    const taskGetJsonIo = capture();
    assert.equal(await runCli(["--json", "task", "get", taskId], {}, taskGetJsonIo, sandbox.dir), 0);
    assert.match(taskGetJsonIo.read().stdout, /"command":\s*"task get"/);

    const taskSyncJsonIo = capture();
    assert.equal(await runCli(["--json", "task", "sync", taskId], {}, taskSyncJsonIo, sandbox.dir), 0);
    assert.match(taskSyncJsonIo.read().stdout, /"command":\s*"task sync"/);

    // Filter task list
    const filteredListIo = capture();
    assert.equal(await runCli(["task", "list", "--status", "todo"], {}, filteredListIo, sandbox.dir), 0);

    // 6. Studio layout
    const studioIo = capture();
    assert.equal(
      await runCli(["studio", "layout", "examples/project/.kxmd/workflows/default.yaml"], {}, studioIo, sandbox.dir),
      0,
    );
    assert.match(studioIo.read().stdout, /workflowId/);
    assert.match(studioIo.read().stdout, /stepper/);
  } finally {
    sandbox.cleanup();
  }
});

test("task-manager error branches: nonexistent tasks and missing tracker sync fail safely", () => {
  const sandbox = createSandbox();
  try {
    assert.throws(() => updateTaskStatus(sandbox.dir, "task_none", "done"), /not found/);
    assert.throws(() => syncTaskWithTracker(sandbox.dir, "task_none"), /not found/);

    const noSyncTask = createTask(sandbox.dir, {
      title: "No Sync",
      objective: "Obj",
    });
    assert.throws(() => syncTaskWithTracker(sandbox.dir, noSyncTask.id), /does not have an associated issue board tracker/);

    const listWithFilter = listTasks(sandbox.dir, { status: "blocked" });
    assert.equal(listWithFilter.length, 0);
  } finally {
    sandbox.cleanup();
  }
});

/** Every file and directory under `root`, keyed by relative path; files carry
 * their content digest so a rewrite with identical bytes still compares equal. */
function treeSnapshot(root: string): Record<string, string> {
  const entries: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      const key = relative(root, path);
      if (stat.isDirectory()) {
        entries[key] = "dir";
        walk(path);
      } else {
        entries[key] = stat.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "other";
      }
    }
  };
  walk(root);
  return entries;
}

test("every mutating command under --dry-run leaves the workspace, state root, and hub untouched", async () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-dry-run-"));
  const project = join(root, "project");
  const state = join(root, "state");
  mkdirSync(project, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: join(root, "home"),
    KXMD_STATE_HOME: state,
    KXMD_USER_CONFIG_DIR: join(root, "user-config"),
    KXMD_USER_TELEMETRY_DIR: join(root, "telemetry"),
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    KXMD_SERVER_URL: "http://hub.kxmd-dry-run.invalid",
    KXMD_SKIP_COMPLETION_PROMPT: "1",
    KXMD_SKIP_GUIDE_SETUP_PROMPT: "1",
    PATH: process.env.PATH,
  };
  const requests: string[] = [];
  const stubHub: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname === "/v1/context/wiki/compile") {
      return Response.json({ audit: { pages: ["index.md"], contradictions: 0 }, pages: [{ path: ".kxmd/knowledge/wiki/index.md", content: "# wiki\n" }] });
    }
    return Response.json({ ok: true });
  };
  const kxmd = async (argv: string[]): Promise<{ code: number; out: string; err: string }> => {
    let out = "";
    let err = "";
    const code = await runCliImplementation(argv, env, { stdout: (text) => { out += text; }, stderr: (text) => { err += text; }, fetchImpl: stubHub }, project);
    return { code, out, err };
  };
  const seed = async (argv: string[]): Promise<Record<string, unknown>> => {
    const result = await kxmd([...argv, "--json"]);
    assert.equal(result.code, 0, `seed ${argv.join(" ")}: ${result.err}`);
    return JSON.parse(result.out) as Record<string, unknown>;
  };
  try {
    // Real state for every command to plan against: a committed project with an
    // instruction file for `memory sync` to update (sync never creates one), a role,
    // a workflow, a tracked task, a skill candidate with passing evaluations, a
    // hub store, a Runtime run, and a verified backup of it.
    assert.equal(spawnSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", project]).status, 0);
    await seed(["init", "--project-id", "prj_01JDRYRUN0000000000000000", "--name", "Dry Run"]);
    // Task planning requires a route the live read-only Runtime can execute.
    writeFileSync(join(project, ".kxmd", "workflows", "inspect.yaml"), "schema: kxmd.workflow.v1\ncoordinator: coordinator\nsteps:\n  - id: inspect\n    kind: agent\n    agent: implementer\n    repositories:\n      control: read\n    on:\n      passed:\n        target: $terminal\n        terminalStatus: completed\n      failed:\n        target: $terminal\n        terminalStatus: failed\n");
    writeFileSync(join(project, ".kxmd", "agents", "implementer.yaml"), JSON.stringify({
      schema: "kxmd.agent.v1", purpose: "Inspect", role: "writer", repositories: { control: "write" },
    }));
    writeFileSync(join(project, ".kxmd", "models", "qwen-route.yaml"), `schema: kxmd.model.v2
id: qwen-route
harness: opencode
model: openrouter/qwen/qwen3-coder-plus
vendor: alibaba
status: admitted
permissions:
  - edit
origin:
  source: .kxmd/project.yaml
  sha256: ${createHash("sha256").update(readFileSync(join(project, ".kxmd", "project.yaml"))).digest("hex")}
`);
    writeFileSync(join(project, ".kxmd", "roles", "writer.yaml"), `schema: kxmd.role.v2
id: writer
purpose: writer
permission: edit
description: Writer aligned to the dry-run implementer.
roster:
  - route: qwen-route
`);
    writeFileSync(join(project, ".kxmd", "routes.yaml"), "schema: kxmd.routes.v2\nadmitted:\n  - openrouter/qwen/qwen3-coder-plus\ndisabled: []\nroles: {}\n");
    writeFileSync(join(project, "AGENTS.md"), "# Dry Run\n");
    assert.equal(spawnSync("git", ["-C", project, "add", "-A"]).status, 0);
    assert.equal(spawnSync("git", ["-C", project, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "init"]).status, 0);
    await seed(["role", "add", "seed-role", "--description", "seed"]);
    await seed(["workflow", "add", "seed-flow", "--description", "seed", "--scope", "global"]);
    const taskId = ((await seed(["task", "create", "Seed task", "--workflow", "inspect", "--tracker", "github", "--issue", "1"])).task as { id: string }).id;
    writeFileSync(join(root, "SKILL.md"), "---\nname: seed-skill\ndescription: seed skill\n---\nDo the thing.\n");
    const skillId = ((await seed([
      "skills", "create", "--file", join(root, "SKILL.md"), "--name", "seed-skill", "--created-by", "author",
      "--receipt", "receipt:seed", "--harness", "pi", "--models", "pi/model",
    ])).metadata as { id: string }).id;
    for (const kind of PROMOTION_REQUIRED_EVALUATIONS) await seed(["skills", "evaluate", skillId, "--kind", kind, "--evaluator", "v1"]);
    // A WAL store, like every real hub store: a careless read-only open of one
    // leaves -wal/-shm sidecars behind, which the snapshot below would catch.
    mkdirSync(join(project, ".kxmd", "state"), { recursive: true });
    const hubStore = new DatabaseSync(join(project, ".kxmd", "state", "kxmd.db"));
    hubStore.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE workflow_runs (id TEXT PRIMARY KEY, record TEXT NOT NULL);
      CREATE TABLE workflow_journal (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, category TEXT NOT NULL, area TEXT NOT NULL, record TEXT NOT NULL);`);
    const stage = { id: "review", label: "Review", instructions: "Review", requiredEvidence: [], maxAttempts: 2, autoResumeLimit: 1, status: "waiting", attempts: 1, evidence: {} };
    hubStore.prepare("INSERT INTO workflow_runs (id, record) VALUES (?, ?)").run("wf_dry_run", JSON.stringify({
      id: "wf_dry_run", definitionId: "audit-flow", source: "generic", deliveryId: "d1", payloadHash: "h1", project: "dry-run",
      targetAgentId: "agent_1", targetAgentName: "agent", messageId: "msg_1", status: "waiting", currentStage: "review", stages: [stage],
      waiting: { stageId: "review", signalKey: "audit_escalation", summary: "escalated", createdAt: "2026-09-23T00:00:00.000Z", expiresAt: "2026-09-24T00:00:00.000Z" },
      createdAt: "2026-09-23T00:00:00.000Z", updatedAt: "2026-09-23T00:00:00.000Z",
    }));
    hubStore.close();
    const runtimeStore = new KxmdRunEventStore(kxmdProjectRunEventsPath(project, env));
    try {
      const at = "2026-09-23T00:00:00.000Z";
      runtimeStore.insertRun({
        runId: `run_${"0".repeat(32)}`, projectId: "prj_01JDRYRUN0000000000000000", homeRuntimeId: "rt_dry_run", workflowId: "default",
        promptSha256: "0".repeat(64), status: "waiting", configRevision: "c", memoryRevision: "m", executorPolicyRevision: "e", toolPolicyRevision: "t",
        createdAt: at, updatedAt: at,
      });
    } finally {
      runtimeStore.close();
    }
    await seed(["backup", "--out", join(root, "backup")]);

    const before = treeSnapshot(root);
    requests.length = 0;
    const planned: Array<[string[], string]> = [
      [["backup"], "write"],
      [["restore", join(root, "backup", "manifest.json")], "write"],
      [["config", "set", "user.theme", "light"], "write"],
      [["role", "add", "new-role"], "write"],
      [["role", "remove", "seed-role"], "delete"],
      [["role", "modify", "seed-role", "--add-skill", "extra"], "write"],
      [["role", "resume", `run_${"0".repeat(32)}`, "carry on"], "request"],
      [["role", "resume", "wf_dry_run", "carry on"], "write"],
      [["workflow", "add", "new-flow"], "write"],
      [["workflow", "remove", "seed-flow", "--scope", "global"], "delete"],
      [["workflow", "modify", "seed-flow", "--description", "changed", "--scope", "global"], "write"],
      [["goal", "create", "Ship it"], "write"],
      [["task", "create", "Another task"], "write"],
      [["task", "run", taskId], "request"],
      [["task", "sync", taskId], "write"],
      [["memory", "note", "a learned fact"], "write"],
      [["memory", "sync"], "write"],
      [["skills", "evaluate", skillId, "--kind", "functional", "--evaluator", "v2", "--fail"], "write"],
      [["skills", "promote", skillId, "--decided-by", "promoter", "--evidence", "receipt:seed"], "write"],
      [["skills", "reject", skillId, "--decided-by", "reviewer"], "move"],
      [["context", "promote", "dry-run", "prop_1", "--evidence", "receipt:seed"], "request"],
      [["context", "wiki-compile", "dry-run", "--out", join(project, "wiki")], "write"],
      [["session", "brief"], "write"],
      [["session", "brief", "--token"], "write"],
      [["auth", "token"], "write"],
      [["auth", "token", "--issue"], "write"],
      [["ssh", "run", "host.kxmd-dry-run.invalid", "touch", "/tmp/x"], "ssh"],
      [["ssh", "file", "host.kxmd-dry-run.invalid", "/tmp/x", "--content", "x"], "ssh"],
      [["ssh", "close", "host.kxmd-dry-run.invalid"], "ssh"],
    ];
    for (const [argv, action] of planned) {
      const result = await kxmd([...argv, "--dry-run", "--json"]);
      assert.equal(result.code, 0, `${argv.join(" ")}: ${result.err}`);
      const payload = JSON.parse(result.out) as { ok: boolean; dryRun: boolean; planned: Array<{ action: string }> };
      assert.equal(payload.dryRun, true, argv.join(" "));
      assert.ok(payload.planned.some((change) => change.action === action), `${argv.join(" ")} plans a ${action}`);
    }
    // Two answers without a plan: a read that would have to start the Runtime, and a
    // command that never learned --dry-run. Both refuse instead of acting.
    for (const argv of [["runs", "status", `run_${"0".repeat(32)}`], ["models"]]) {
      const result = await kxmd([...argv, "--dry-run", "--json"]);
      assert.equal(result.code, 2, argv.join(" "));
      assert.equal((JSON.parse(result.err) as { error: string }).error, "dry_run_unsupported");
    }

    const after = treeSnapshot(root);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]);
    assert.deepEqual(changed, [], "paths a dry run created, changed, or removed");
    const hubReads = new Set(["GET /health", "POST /v1/context/wiki/compile"]);
    assert.deepEqual(requests.filter((request) => !hubReads.has(request)), []);
    assert.equal(kxmdSupervisorStatus(kxmdRuntimePaths({ env })).running, false);
  } finally {
    const supervisor = kxmdSupervisorStatus(kxmdRuntimePaths({ env }));
    if (supervisor.running && supervisor.pid) process.kill(supervisor.pid);
    rmSync(root, { recursive: true, force: true });
  }
});

test("workflow add templates validate and plan a run, and a gate outcome the step can never produce is refused", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kxmd-workflow-add-")));
  const project = join(root, "project");
  mkdirSync(project, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: join(root, "home"),
    KXMD_STATE_HOME: join(root, "state"),
    KXMD_USER_CONFIG_DIR: join(root, "user-config"),
    KXMD_USER_TELEMETRY_DIR: join(root, "telemetry"),
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    KXMD_SKIP_COMPLETION_PROMPT: "1",
    KXMD_SKIP_GUIDE_SETUP_PROMPT: "1",
    PATH: process.env.PATH,
  };
  const kxmd = async (argv: string[]): Promise<{ code: number; out: string; err: string }> => {
    let out = "";
    let err = "";
    const code = await runCliImplementation([...argv, "--json"], env, { stdout: (text) => { out += text; }, stderr: (text) => { err += text; } }, project);
    return { code, out, err };
  };
  const workflowFile = (id: string) => join(project, ".kxmd", "workflows", `${id}.yaml`);
  try {
    assert.equal(spawnSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", project]).status, 0);
    assert.equal((await kxmd(["init", "--project-id", "prj_01JWORKFLOWADD00000000000", "--name", "Workflow add"])).code, 0);

    const ids = ["demo"];
    assert.equal((await kxmd(["workflow", "add", "demo"])).code, 0, "the one-step scaffold");
    for (const template of Object.keys(WORKFLOW_TEMPLATES)) {
      const id = `demo-${template}`;
      const planned = await kxmd(["workflow", "add", id, "--template", template, "--dry-run"]);
      assert.equal(planned.code, 0, planned.err);
      assert.equal((JSON.parse(planned.out) as { dryRun: boolean }).dryRun, true);
      assert.equal(existsSync(workflowFile(id)), false, `--dry-run writes no ${id}.yaml`);
      const added = await kxmd(["workflow", "add", id, "--template", template]);
      assert.equal(added.code, 0, added.err);
      assert.equal(realpathSync.native((JSON.parse(added.out) as { filePath: string }).filePath), realpathSync.native(workflowFile(id)));
      ids.push(id);

      const beforePick = treeSnapshot(root);
      const pickPlan = await kxmd(["workflow", "add", "--pick", template, "--dry-run"]);
      assert.equal(pickPlan.code, 0, pickPlan.err);
      assert.deepEqual(treeSnapshot(root), beforePick, `--pick ${template} --dry-run leaves all paths unchanged`);
      const picked = await kxmd(["workflow", "add", "--pick", template]);
      assert.equal(picked.code, 0, picked.err);
      ids.push(template);
    }
    const expectedStages: Record<string, string[]> = {
      demo: ["step-1"],
      "implement-and-verify": ["writer", "verify"],
      "dual-critic-review": ["writer", "reviewer-arch", "reviewer-cli", "verify"],
      "spec-and-plan": ["plan", "reviewer-arch"],
    };
    const bundle = loadKxmdProject(project);
    for (const id of ids) {
      const definition = bundle.workflows.get(id);
      assert.ok(definition, `${id} is available to the project loader`);
      const plan = compileKxmdWorkflow({ id, value: definition.value, logicalPath: definition.logicalPath });
      assert.deepEqual(plan.order, expectedStages[id.replace(/^demo-/, "")], `${id} compiles to its executable stage sequence`);
    }
    const unknown = await kxmd(["workflow", "add", "other", "--template", "nope"]);
    assert.equal(unknown.code, 2);
    assert.equal((JSON.parse(unknown.err) as { error: string }).error, "workflow_template_unknown");

    // The built-in default declares failed beside implementation-failure on its
    // gate step: a dead key next to every outcome the gate produces still settles.
    const validated = await kxmd(["init"]);
    assert.equal(validated.code, 0, validated.err);
    assert.equal((JSON.parse(validated.out) as { action: string }).action, "validated");
    for (const id of ids) {
      const plan = await kxmd(["run", id, "x", "--dry-run"]);
      assert.equal(plan.code, 0, `${id}: ${plan.err}`);
      assert.equal((JSON.parse(plan.out) as { workflowId: string; dryRun: boolean }).workflowId, id);
    }

    writeFileSync(workflowFile("stuck"), [
      "schema: kxmd.workflow.v1",
      "coordinator: coordinator",
      "steps:",
      "  - id: verify",
      "    kind: gate",
      "    gate: test",
      "    repositories:",
      "      control: write",
      "    on:",
      "      passed:",
      "        target: $terminal",
      "        terminalStatus: completed",
      "      failed:",
      "        target: $terminal",
      "        terminalStatus: failed",
      "",
    ].join("\n"));
    const expectedIssue = {
      phase: "semantic",
      code: "gate_outcome_impossible",
      file: ".kxmd/workflows/stuck.yaml",
      message: "verify declares failed, which a gate step with expect pass never produces; it settles on passed or implementation-failure, so declare implementation-failure",
    };
    const refusedInit = await kxmd(["init", "--dry-run"]);
    assert.deepEqual((JSON.parse(refusedInit.out) as { issues: unknown[] }).issues, [expectedIssue]);
    const refusedRun = await kxmd(["run", "demo", "x", "--dry-run"]);
    assert.equal(refusedRun.code, 1);
    const runError = JSON.parse(refusedRun.err) as { error: string; issues: unknown[] };
    assert.equal(runError.error, "run_failed");
    assert.deepEqual(runError.issues, [expectedIssue]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
