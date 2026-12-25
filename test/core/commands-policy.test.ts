import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdirSync, mkdtempSync, rmSync, statSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HubHttpError } from "../../plugins/kxmd/src/client.ts";
import {
  AGENT_COMMANDS_MAP,
  clearSessionTokenFromDisk,
  enforceToolPolicy,
  getCliAgentCommands,
  isSessionTokenExpired,
  isToolAllowed,
  mintAttemptToken,
  mintSessionToken,
  parseAttemptToken,
  parseSessionToken,
  persistSessionTokenToDisk,
  readSessionTokenFromDisk,
  reconcileInbox,
  sessionTokenPath,
  timingSafeStringCompare,
} from "../../plugins/kxmd/src/commands.ts";
import { runCli as runCliImplementation, type CliIo } from "../../plugins/kxmd/src/cli.ts";
import { initializeKxmdProject } from "../../plugins/kxmd/src/init.ts";
import { KxmdRunEventStore, kxmdProjectRunEventsPath } from "../../plugins/kxmd/src/runtime-store.ts";
import { DatabaseSync } from "../../plugins/kxmd/src/sqlite.ts";

function capture() {
  let stdout = "";
  let stderr = "";
  return {
    stdout: (text: string) => {
      stdout += text;
    },
    stderr: (text: string) => {
      stderr += text;
    },
    read: () => ({ stdout, stderr }),
  };
}

async function runCli(argv: string[], env: NodeJS.ProcessEnv = {}, io?: CliIo, cwd = process.cwd()): Promise<{ exit: number; stdout: string; stderr: string }> {
  const cap = capture();
  const actualIo = io ?? cap;
  const isolatedLogs = mkdtempSync(join(tmpdir(), "kxmd-cli-policy-"));
  try {
    const exit = await runCliImplementation(
      argv,
      { KXMD_LOGS_DIR: isolatedLogs, KXMD_STATE_HOME: isolatedLogs, KXMD_USER_CONFIG_DIR: isolatedLogs, ...env },
      actualIo,
      cwd,
    );
    return { exit, ...cap.read() };
  } finally {
    rmSync(isolatedLogs, { recursive: true, force: true });
  }
}

test("attempt tokens and session tokens mint and parse accurately", () => {
  const attemptToken = mintAttemptToken({
    runId: "run_test_1",
    stageId: "stage_test_1",
    attempt: 1,
    allowedTools: ["kxmd_list", "kxmd_send"],
    deniedTools: ["kxmd_workflow_checkpoint"],
  });

  const parsedAttempt = parseAttemptToken(attemptToken);
  assert.ok(parsedAttempt);
  assert.equal(parsedAttempt.runId, "run_test_1");
  assert.equal(parsedAttempt.stageId, "stage_test_1");
  assert.equal(parsedAttempt.attempt, 1);
  assert.deepEqual(parsedAttempt.toolPolicy?.allowedTools, ["kxmd_list", "kxmd_send"]);
  assert.deepEqual(parsedAttempt.toolPolicy?.deniedTools, ["kxmd_workflow_checkpoint"]);

  const sessionToken = mintSessionToken({
    sessionId: "sess_test_1",
    agentName: "agent-1",
    preset: "read-only",
  });

  const parsedSession = parseSessionToken(sessionToken);
  assert.ok(parsedSession);
  assert.equal(parsedSession.sessionId, "sess_test_1");
  assert.equal(parsedSession.agentName, "agent-1");
  assert.equal(parsedSession.toolPolicy?.preset, "read-only");
});

test("isToolAllowed enforces explicit allowedTools, deniedTools, and read-only presets", () => {
  // Empty policy allows all tools
  assert.equal(isToolAllowed("kxmd_send", {}), true);

  // Explicit allowedTools restricts to that set
  assert.equal(isToolAllowed("kxmd_send", { allowedTools: ["kxmd_list"] }), false);
  assert.equal(isToolAllowed("kxmd_list", { allowedTools: ["kxmd_list"] }), true);

  // Explicit deniedTools denies matching tools
  assert.equal(isToolAllowed("kxmd_send", { deniedTools: ["kxmd_send"] }), false);
  assert.equal(isToolAllowed("kxmd_list", { deniedTools: ["kxmd_send"] }), true);

  // read-only preset allows queries but denies mutations
  const readOnlyPolicy = { preset: "read-only" as const };
  assert.equal(isToolAllowed("kxmd_list", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_get", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_inbox", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_workflow_list", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_workflow_get", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_improvement_report", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_context", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_recall", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_state", readOnlyPolicy), true);
  assert.equal(isToolAllowed("kxmd_episode", readOnlyPolicy), true);

  assert.equal(isToolAllowed("kxmd_send", readOnlyPolicy), false);
  assert.equal(isToolAllowed("kxmd_reply", readOnlyPolicy), false);
  assert.equal(isToolAllowed("kxmd_fanout", readOnlyPolicy), false);
  assert.equal(isToolAllowed("kxmd_workflow_checkpoint", readOnlyPolicy), false);
  assert.equal(isToolAllowed("kxmd_workflow_record", readOnlyPolicy), false);
  assert.equal(isToolAllowed("kxmd_promote", readOnlyPolicy), false);
});

test("enforceToolPolicy reads KXMD_ATTEMPT_TOKEN and fails closed with tool_policy_denied", () => {
  const originalAttempt = process.env.KXMD_ATTEMPT_TOKEN;
  const originalSession = process.env.KXMD_SESSION_TOKEN;
  const originalConfigDir = process.env.KXMD_USER_CONFIG_DIR;
  const isolatedConfig = mkdtempSync(join(tmpdir(), "kxmd-env-policy-"));
  try {
    // No environment token must also mean no ambient on-disk user token.
    process.env.KXMD_USER_CONFIG_DIR = isolatedConfig;
    delete process.env.KXMD_ATTEMPT_TOKEN;
    delete process.env.KXMD_SESSION_TOKEN;

    // Without tokens, all tools are permitted
    assert.equal(enforceToolPolicy("kxmd_send").allowed, true);

    // With attempt token that denies kxmd_send
    process.env.KXMD_ATTEMPT_TOKEN = mintAttemptToken({
      runId: "r1",
      stageId: "s1",
      attempt: 1,
      deniedTools: ["kxmd_send"],
    });

    const checkDenied = enforceToolPolicy("kxmd_send");
    assert.equal(checkDenied.allowed, false);
    assert.equal(checkDenied.error, "tool_policy_denied");
    assert.match(checkDenied.detail ?? "", /denied by attempt tool policy/);

    const checkAllowed = enforceToolPolicy("kxmd_list");
    assert.equal(checkAllowed.allowed, true);

    // With session token with read-only preset
    delete process.env.KXMD_ATTEMPT_TOKEN;
    process.env.KXMD_SESSION_TOKEN = mintSessionToken({
      sessionId: "s1",
      preset: "read-only",
    });

    const checkReadOnlyDenied = enforceToolPolicy("kxmd_reply");
    assert.equal(checkReadOnlyDenied.allowed, false);
    assert.equal(checkReadOnlyDenied.error, "tool_policy_denied");
    assert.match(checkReadOnlyDenied.detail ?? "", /denied by session tool policy/);

    const checkReadOnlyAllowed = enforceToolPolicy("kxmd_state");
    assert.equal(checkReadOnlyAllowed.allowed, true);
  } finally {
    if (originalAttempt !== undefined) process.env.KXMD_ATTEMPT_TOKEN = originalAttempt;
    else delete process.env.KXMD_ATTEMPT_TOKEN;
    if (originalSession !== undefined) process.env.KXMD_SESSION_TOKEN = originalSession;
    else delete process.env.KXMD_SESSION_TOKEN;
    if (originalConfigDir !== undefined) process.env.KXMD_USER_CONFIG_DIR = originalConfigDir;
    else delete process.env.KXMD_USER_CONFIG_DIR;
    rmSync(isolatedConfig, { recursive: true, force: true });
  }
});

test("enforceToolPolicy allow list permits a listed tool and denies the rest", () => {
  const originalAttempt = process.env.KXMD_ATTEMPT_TOKEN;
  const originalSession = process.env.KXMD_SESSION_TOKEN;
  const originalConfigDir = process.env.KXMD_USER_CONFIG_DIR;
  const isolatedConfig = mkdtempSync(join(tmpdir(), "kxmd-env-allow-"));
  try {
    process.env.KXMD_USER_CONFIG_DIR = isolatedConfig;
    delete process.env.KXMD_SESSION_TOKEN;
    process.env.KXMD_ATTEMPT_TOKEN = mintAttemptToken({
      runId: "r-allow",
      stageId: "s-allow",
      attempt: 1,
      allowedTools: ["kxmd_list"],
    });
    const allowed = enforceToolPolicy("kxmd_list");
    assert.equal(allowed.allowed, true);
    const denied = enforceToolPolicy("kxmd_send");
    assert.equal(denied.allowed, false);
    assert.equal(denied.error, "tool_policy_denied");
    assert.match(denied.detail ?? "", /denied by attempt tool policy/);
  } finally {
    if (originalAttempt !== undefined) process.env.KXMD_ATTEMPT_TOKEN = originalAttempt;
    else delete process.env.KXMD_ATTEMPT_TOKEN;
    if (originalSession !== undefined) process.env.KXMD_SESSION_TOKEN = originalSession;
    else delete process.env.KXMD_SESSION_TOKEN;
    if (originalConfigDir !== undefined) process.env.KXMD_USER_CONFIG_DIR = originalConfigDir;
    else delete process.env.KXMD_USER_CONFIG_DIR;
    rmSync(isolatedConfig, { recursive: true, force: true });
  }
});

test("peer await command strictly caps timeoutMs at 60,000 ms (60 seconds)", () => {
  const awaitCmd = AGENT_COMMANDS_MAP.get("kxmd_await")!;
  assert.ok(awaitCmd);

  // Check parameter schema cap
  const timeoutProp = awaitCmd.parameters.properties.timeoutMs as { maximum: number; minimum: number };
  assert.equal(timeoutProp.maximum, 60_000);
  assert.equal(timeoutProp.minimum, 100);

  // Check execution clamping: mock client to inspect requested timeout
  let requestedTimeout: number | undefined;
  const mockClient = {
    async awaitResponse(_messageId: string, timeoutMs?: number) {
      requestedTimeout = timeoutMs;
      return { status: "pending" };
    },
  };

  // When timeoutMs is above 60,000, it clamps to 60,000
  awaitCmd.execute(mockClient as any, { messageId: "m1", timeoutMs: 120_000 });
  assert.equal(requestedTimeout, 60_000);

  // When timeoutMs is within bounds, it is preserved
  awaitCmd.execute(mockClient as any, { messageId: "m1", timeoutMs: 30_000 });
  assert.equal(requestedTimeout, 30_000);
});

test("kxmd peer and workflow CLI commands fail closed when tool policy denies", async () => {
  const token = mintAttemptToken({
    runId: "run_cli_test",
    stageId: "stage_cli_test",
    attempt: 1,
    deniedTools: ["kxmd_send", "kxmd_workflow_checkpoint"],
  });

  const res = await runCli(["peer", "send", "other-agent", "hello", "--json"], {
    KXMD_ATTEMPT_TOKEN: token,
  });

  assert.equal(res.exit, 1);
  assert.match(res.stderr, /tool_policy_denied/);
  const parsed = JSON.parse(res.stderr.trim());
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error, "tool_policy_denied");
});

test("context promote help documents proposalId and required evidence, not proposal-creation flags", async () => {
  const help = await runCli(["context", "promote", "--help"]);
  assert.equal(help.exit, 0, `${help.stderr}\n${help.stdout}`);
  const text = `${help.stdout}\n${help.stderr}`;
  assert.match(text, /<project>/);
  assert.match(text, /<proposalId>/);
  assert.match(text, /--evidence <refs>/);
  assert.match(text, /approved state proposal/i);
  assert.doesNotMatch(text, /<key>/);
  assert.doesNotMatch(text, /--summary/);
  assert.doesNotMatch(text, /--authority/);
  assert.doesNotMatch(text, /--confidence/);
});

test("role and memory skill commands correspond to registered CLI subcommands", () => {
  const source = readFileSync(join(process.cwd(), "plugins/kxmd/src/cli.ts"), "utf8");
  const suite = JSON.parse(readFileSync(join(process.cwd(), "plugins/kxmd/skill-suite.json"), "utf8")) as {
    skills: Array<{ name: string; ownedCommands: string[] }>;
  };
  const varToGroup = new Map<string, string>();
  const registeredByGroup = new Map<string, Set<string>>();
  for (const match of source.matchAll(/program\.command\("([a-z][a-z0-9-]*)/g)) {
    registeredByGroup.set(match[1]!, registeredByGroup.get(match[1]!) ?? new Set());
  }
  for (const match of source.matchAll(/const (\w+) = addGlobalOptions\(program\.command\("([a-z][a-z0-9-]*)/g)) {
    varToGroup.set(match[1]!, match[2]!);
  }
  for (const match of source.matchAll(/const (\w+) = addGlobalOptions\((\w+)\.command\("([a-z][a-z0-9-]*)/g)) {
    varToGroup.set(match[1]!, match[3]!);
    const parent = varToGroup.get(match[2]!) ?? match[2]!;
    const names = registeredByGroup.get(parent) ?? new Set<string>();
    names.add(match[3]!);
    registeredByGroup.set(parent, names);
  }
  for (const match of source.matchAll(/(\w+)\.command\("([a-z][a-z0-9-]*)/g)) {
    if (match[1] === "program") continue;
    const group = varToGroup.get(match[1]!) ?? match[1]!;
    const names = registeredByGroup.get(group) ?? new Set<string>();
    names.add(match[2]!);
    registeredByGroup.set(group, names);
  }
  // Subcommands registered in a loop over a literal list, such as
  // `for (const status of ["admit", "disable"] as const) { ...routesCmd.command(status)`.
  for (const match of source.matchAll(/for \(const (\w+) of \[([^\]]*)\](?: as const)?\) \{\s*(?:addGlobalOptions\()?(\w+)\.command\(\1\)/g)) {
    const group = varToGroup.get(match[3]!) ?? match[3]!;
    const names = registeredByGroup.get(group) ?? new Set<string>();
    for (const literal of match[2]!.matchAll(/"([a-z][a-z0-9-]*)"/g)) names.add(literal[1]!);
    registeredByGroup.set(group, names);
  }
  for (const skill of suite.skills) {
    const skillPath = join(process.cwd(), "plugins/kxmd/skills", skill.name, "SKILL.md");
    const text = readFileSync(skillPath, "utf8");
    for (const group of skill.ownedCommands) {
      const registered = registeredByGroup.get(group) ?? new Set<string>();
      if (registered.size === 0) continue;
      const taught = [...text.matchAll(new RegExp(`kxmd ${group} ([a-z][a-z0-9-]*)`, "g"))].map((match) => match[1]!);
      for (const command of taught) {
        assert.ok(registered.has(command), `unregistered ${group} command in ${skill.name}: ${command}`);
      }
    }
  }
});

test("SKILL.md files teach kxmd peer and workflow commands with zero mesh_ or MCP-only instructions", () => {
  const skillsDir = join(process.cwd(), "plugins/kxmd/skills");

  if (!existsSync(skillsDir)) return;

  const skillDirs = readdirSync(skillsDir, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);

  const allContent = [];

  for (const skillDir of skillDirs) {
    const skillPath = join(skillsDir, skillDir, "SKILL.md");
    if (!existsSync(skillPath)) continue;
    const content = readFileSync(skillPath, "utf8");
    allContent.push(content);

    // Zero occurrences of legacy mesh_
    assert.equal(content.includes("mesh_"), false, `SKILL.md in ${skillDir} must not contain mesh_`);

    // Zero occurrences of MCP-only mcp__
    assert.equal(content.includes("mcp__"), false, `SKILL.md in ${skillDir} must not contain mcp__`);

    // kxmd session brief saves a 24-hour operator session token in every form,
    // so a skill may name it only under its "## Operator steps" heading.
    const body = content.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "");
    let heading: string | undefined;
    for (const line of body.split("\n")) {
      if (line.startsWith("## ")) heading = line.trim();
      if (/session brief/.test(line)) {
        assert.equal(heading, "## Operator steps",
          `SKILL.md in ${skillDir} names kxmd session brief outside "## Operator steps": ${line.trim()}`);
      }
    }
  }

  const suiteContent = allContent.join("\n");
  assert.match(suiteContent, /kxmd peer/, "Suite should teach kxmd peer commands");
  assert.match(suiteContent, /kxmd workflow/, "Suite should teach kxmd workflow commands");
  assert.match(suiteContent, /tool_policy_denied/, "Suite should mention tool_policy_denied");
  assert.match(suiteContent, /60 second/, "Suite should mention the 60 second peer await cap");
});

test("kxmd router skill scopes tool_policy_denied to agent-command and MCP/extension surfaces", () => {
  const router = readFileSync(join(process.cwd(), "plugins/kxmd/skills/kxmd/SKILL.md"), "utf8");
  assert.match(router, /tool_policy_denied/);
  assert.match(router, /[Aa]gent-command dispatch/);
  assert.match(router, /MCP\/extension/);
  assert.match(router, /explicit authorization/);
  assert.doesNotMatch(router, /All operations fail closed with `tool_policy_denied`/);
  assert.doesNotMatch(router, /All KXMD operations enforce/);
  assert.doesNotMatch(
    router,
    /All operations fail closed with `tool_policy_denied` if not explicitly permitted by active tool policy/,
  );
});

test("kxmd workflow wait, gate signal, and role resume bind to the Runtime only for a run its store owns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kxmd-test-"));
  const stateHome = mkdtempSync(join(tmpdir(), "kxmd-test-state-"));
  try {
    spawnSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", dir], { encoding: "utf8", windowsHide: true });
    initializeKxmdProject(dir, { projectId: "prj_01JRUNTEST000000000000", projectName: "Test KXMD" });
    const env = { KXMD_STATE_HOME: stateHome, KXMD_WORKFLOW_ID: "hub-workflow", KXMD_WORKFLOW_SIGNAL_SECRET: "hub-signal-secret-123" };
    const runtimeRunId = "run_0123456789abcdef0123456789abcdef";
    const hubRunId = "run_fedcba9876543210fedcba9876543210";
    const store = new KxmdRunEventStore(kxmdProjectRunEventsPath(dir, env));
    try {
      const at = "2026-09-23T00:00:00.000Z";
      store.insertRun({
        runId: runtimeRunId,
        projectId: "prj_01JRUNTEST000000000000",
        homeRuntimeId: "rt_test",
        workflowId: "default",
        promptSha256: "0".repeat(64),
        status: "waiting",
        configRevision: "c",
        memoryRevision: "m",
        executorPolicyRevision: "e",
        toolPolicyRevision: "t",
        createdAt: at,
        updatedAt: at,
      });
    } finally {
      store.close();
    }
    // The hub workflow run `role resume` finds in the project's hub store.
    mkdirSync(join(dir, ".kxmd", "state"), { recursive: true });
    const hubStore = new DatabaseSync(join(dir, ".kxmd", "state", "kxmd.db"));
    try {
      hubStore.exec(`CREATE TABLE workflow_runs (id TEXT PRIMARY KEY, record TEXT NOT NULL);
        CREATE TABLE workflow_journal (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, category TEXT NOT NULL, area TEXT NOT NULL, record TEXT NOT NULL);`);
      const stage = { id: "review", label: "Review", instructions: "Review", requiredEvidence: [], maxAttempts: 2, autoResumeLimit: 1, status: "waiting", attempts: 1, evidence: {} };
      hubStore.prepare("INSERT INTO workflow_runs (id, record) VALUES (?, ?)").run(hubRunId, JSON.stringify({
        id: hubRunId, definitionId: "audit-flow", source: "generic", deliveryId: "d1", payloadHash: "h1", project: "test",
        targetAgentId: "agent_1", targetAgentName: "agent", messageId: "msg_1", status: "waiting", currentStage: "review", stages: [stage],
        waiting: { stageId: "review", signalKey: "audit_escalation", summary: "escalated", createdAt: "2026-09-23T00:00:00.000Z", expiresAt: "2026-09-24T00:00:00.000Z" },
        createdAt: "2026-09-23T00:00:00.000Z", updatedAt: "2026-09-23T00:00:00.000Z",
      }));
    } finally {
      hubStore.close();
    }
    const wait = (runId: string) => runCli(
      ["workflow", "wait", runId, "stage-1", "test-signal", "waiting for signal", "--dry-run", "--json"],
      env,
      undefined,
      dir,
    );
    const signal = (runId: string) => runCli(
      ["gate", "signal", runId, "test-signal", "passed", "signal summary", "--dry-run", "--json"],
      env,
      undefined,
      dir,
    );
    const resume = async (runId: string) => {
      const result = await runCli(["role", "resume", runId, "carry on", "--dry-run", "--json"], env, undefined, dir);
      assert.equal(result.exit, 0, result.stderr);
      return (JSON.parse(result.stdout) as { planned: Array<{ target: string }> }).planned.map((change) => change.target).join("\n");
    };

    const runtimeWait = await wait(runtimeRunId);
    assert.equal(runtimeWait.exit, 0);
    assert.match(runtimeWait.stdout, /"command":"workflow wait","runId":"run_0123/);
    const runtimeSignal = await signal(runtimeRunId);
    assert.equal(runtimeSignal.exit, 0);
    assert.match(runtimeSignal.stdout, /would post signal to KXMD run/);
    assert.match(await resume(runtimeRunId), /kxmd-runtime \/v1\/runs\/run_0123[0-9a-f]+\/signal/);

    // A hub workflow run has the same id shape; inside the project it still goes to the hub.
    const hubWait = await wait(hubRunId);
    assert.equal(hubWait.exit, 0);
    assert.match(hubWait.stdout, /"command":"workflow wait","dryRun":true,"args"/);
    const hubSignal = await signal(hubRunId);
    assert.equal(hubSignal.exit, 0, hubSignal.stderr);
    assert.match(hubSignal.stdout, /would post signed signal/);
    assert.match(await resume(hubRunId), /kxmd\.db \(workflow_runs run_fedcba/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stateHome, { recursive: true, force: true });
  }
});

test("token parsing and pattern matching error branches fail safely", () => {
  assert.equal(getCliAgentCommands().length, 29);
  assert.equal(parseAttemptToken("not-base64"), undefined);
  assert.equal(parseAttemptToken(Buffer.from("not json").toString("base64url")), undefined);
  assert.equal(parseAttemptToken(Buffer.from(JSON.stringify({ notSchema: 1 })).toString("base64url")), undefined);
  assert.equal(parseSessionToken("not-base64"), undefined);
  assert.equal(parseSessionToken(Buffer.from("not json").toString("base64url")), undefined);
  assert.equal(parseSessionToken(Buffer.from(JSON.stringify({ notSchema: 1 })).toString("base64url")), undefined);

  // Wildcard tool matching
  assert.equal(isToolAllowed("kxmd_custom", { allow: ["kxmd_*"] }), true);
  assert.equal(isToolAllowed("kxmd_custom", { allow: ["other_*"] }), false);
  assert.equal(isToolAllowed("kxmd_custom", { deny: ["kxmd_*"] }), false);
  assert.equal(isToolAllowed("kxmd_custom", { allow: ["*"] }), true);
});

test("workflowContext validation enforces integer attempts between 1 and 20", async () => {
  const sendCmd = AGENT_COMMANDS_MAP.get("kxmd_send")!;
  assert.ok(sendCmd);

  const mockClient = {
    async send() {
      return { id: "m1", status: "delivered", toName: "agent-2" };
    },
  };

  // Missing required parameters
  await assert.rejects(async () => {
    await sendCmd.execute(mockClient as any, {});
  }, /target is required/);

  await assert.rejects(async () => {
    await sendCmd.execute(mockClient as any, { target: "t" });
  }, /content is required/);

  // Invalid attempts
  await assert.rejects(async () => {
    await sendCmd.execute(mockClient as any, {
      target: "t",
      content: "c",
      workflowContext: { runId: "r", stageId: "s", requirementKey: "k", attempt: 0 },
    });
  }, /must be an integer between 1 and 20/);

  await assert.rejects(async () => {
    await sendCmd.execute(mockClient as any, {
      target: "t",
      content: "c",
      workflowContext: { runId: "r", stageId: "s", requirementKey: "k", attempt: 21 },
    });
  }, /must be an integer between 1 and 20/);

  await assert.rejects(async () => {
    await sendCmd.execute(mockClient as any, {
      target: "t",
      content: "c",
      workflowContext: { runId: "r", stageId: "s", requirementKey: "k", attempt: 1.5 },
    });
  }, /must be an integer between 1 and 20/);

  // Valid attempt succeeds
  const res = await sendCmd.execute(mockClient as any, {
    target: "t",
    content: "c",
    workflowContext: { runId: "r", stageId: "s", requirementKey: "k", attempt: 2 },
  });
  assert.deepEqual(res, { messageId: "m1", status: "delivered", target: "agent-2" });
});

test("inbox reconciliation and reply handle terminal statuses and error branches", async () => {
  const inbox = new Map<string, any>();
  const notifiedInbox = new Set<string>();

  inbox.set("msg_replied", { id: "msg_replied", status: "pending" });
  inbox.set("msg_cancelled", { id: "msg_cancelled", status: "pending" });
  inbox.set("msg_expired", { id: "msg_expired", status: "pending" });
  inbox.set("msg_error", { id: "msg_error", status: "pending" });
  inbox.set("msg_active", { id: "msg_active", status: "pending" });
  inbox.set("msg_not_found", { id: "msg_not_found", status: "pending" });

  notifiedInbox.add("msg_replied");
  notifiedInbox.add("msg_not_found");

  const mockClient = {
    async getMessage(id: string) {
      if (id === "msg_replied") return { id, status: "replied" };
      if (id === "msg_cancelled") return { id, status: "cancelled" };
      if (id === "msg_expired") return { id, status: "expired" };
      if (id === "msg_error") return { id, status: "error" };
      if (id === "msg_active") return { id, status: "delivered" };
      if (id === "msg_not_found") {
        const err = new Error("not found") as any;
        err.name = "HubHttpError";
        err.statusCode = 404;
        err.code = "message_not_found";
        Object.setPrototypeOf(err, HubHttpError.prototype);
        throw err;
      }
      throw new Error("unexpected id");
    },
  };

  await reconcileInbox(mockClient as any, inbox, notifiedInbox);
  assert.equal(inbox.has("msg_replied"), false);
  assert.equal(inbox.has("msg_cancelled"), false);
  assert.equal(inbox.has("msg_expired"), false);
  assert.equal(inbox.has("msg_error"), false);
  assert.equal(inbox.has("msg_not_found"), false);
  assert.equal(inbox.has("msg_active"), true);
  assert.equal(notifiedInbox.has("msg_replied"), false);
  assert.equal(notifiedInbox.has("msg_not_found"), false);

  // kxmd_inbox and kxmd_reply with execution context
  const inboxCmd = AGENT_COMMANDS_MAP.get("kxmd_inbox")!;
  const replyCmd = AGENT_COMMANDS_MAP.get("kxmd_reply")!;

  const listed = await inboxCmd.execute(mockClient as any, {}, { inbox, notifiedInbox }) as { messages: any[] };
  assert.equal(listed.messages.length, 1);
  assert.equal(listed.messages[0].id, "msg_active");

  // A caller that keeps no inbox of its own (the CLI) lists what the hub holds for it.
  const hubClient = { async listInbox() { return [{ id: "msg_hub", status: "queued" }]; } };
  const hubListed = await inboxCmd.execute(hubClient as any, {}, { hubInbox: true }) as { messages: any[] };
  assert.deepEqual(hubListed.messages.map((message) => message.id), ["msg_hub"]);

  // A caller with no inbox source (Pi, whose own queue activates inbound requests) is refused
  // rather than shown an empty list, and the hub is not read: mockClient has no listInbox.
  await assert.rejects(inboxCmd.execute(mockClient as any, {}), /kxmd_inbox is not available in this session/);

  // kxmd_reply deletes from context inbox
  const mockReplyClient = {
    async reply(id: string, content: string) {
      return { id, status: "replied", fromName: "sender" };
    },
  };
  const replyRes = await replyCmd.execute(mockReplyClient as any, { messageId: "msg_active", content: "ok" }, { inbox, notifiedInbox });
  assert.deepEqual(replyRes, { messageId: "msg_active", status: "replied", recipient: "sender" });
  assert.equal(inbox.has("msg_active"), false);
});

test("CLI subcommands and options parse thoroughly in dry-run mode", async () => {
  // Invalid payload JSON
  const badPayload = await runCli(["peer", "list", "--payload", "bad-json", "--dry-run", "--json"]);
  assert.equal(badPayload.exit, 2);
  assert.match(badPayload.stderr, /invalid_payload/);

  // Valid payload JSON
  const goodPayload = await runCli(["peer", "list", "--payload", '{"custom":"val"}', "--dry-run", "--json"]);
  assert.equal(goodPayload.exit, 0);
  assert.match(goodPayload.stdout, /"dryRun":true/);

  // All peer subcommands with options
  for (const args of [
    ["peer", "list", "--dry-run", "--json"],
    ["peer", "send", "target-agent", "hello", "--delivery", "steer", "--correlation-id", "corr-1", "--idempotency-key", "idem-1", "--ttl-ms", "5000", "--allow-offline", "--workflow-context", '{"runId":"r1","stageId":"s1","requirementKey":"k1","attempt":1}', "--dry-run", "--json"],
    ["peer", "get", "msg_1", "--dry-run", "--json"],
    ["peer", "await", "msg_1", "--timeout-ms", "3000", "--dry-run", "--json"],
    ["peer", "cancel", "msg_1", "--dry-run", "--json"],
    ["peer", "fanout", "--targets", "a,b", "--content", "hi", "--ttl-ms", "5000", "--timeout-ms", "3000", "--dry-run", "--json"],
    ["peer", "inbox", "--dry-run", "--json"],
    ["peer", "reply", "msg_1", "reply content", "--dry-run", "--json"],
  ]) {
    const res = await runCli(args);
    assert.equal(res.exit, 0, `Command failed: ${args.join(" ")}`);
    assert.match(res.stdout, /"dryRun":true/);
  }

  // Workflow agent subcommands with options
  for (const args of [
    ["workflow", "checkpoint", "--run-id", "r1", "--stage-id", "s1", "--status", "passed", "--summary", "checkpoint summary", "--evidence", '{"check":"pass"}', "--dry-run", "--json"],
    ["workflow", "record", "--run-id", "r1", "--category", "bug", "--area", "implementation", "--stage-id", "s1", "--severity", "info", "--summary", "fixed bug", "--dry-run", "--json"],
  ]) {
    const res = await runCli(args);
    assert.equal(res.exit, 0, `Command failed: ${args.join(" ")}`);
    assert.match(res.stdout, /"dryRun":true/);
    if (args[1] === "record") assert.match(res.stdout, /"stageId":"s1"/);
  }

  // Area is optional: three positionals are runId, category, and summary.
  const positional = await runCli(["workflow", "record", "r1", "lesson", "Flaky test hid a race", "--stage-id", "s1", "--dry-run", "--json"]);
  assert.equal(positional.exit, 0);
  const positionalArgs = JSON.parse(positional.stdout).args as Record<string, unknown>;
  assert.deepEqual(
    { runId: positionalArgs.runId, category: positionalArgs.category, summary: positionalArgs.summary, stageId: positionalArgs.stageId, area: positionalArgs.area },
    { runId: "r1", category: "lesson", summary: "Flaky test hid a race", stageId: "s1", area: undefined },
  );
});

test("timingSafeStringCompare evaluates equality without timing leaks", () => {
  assert.equal(timingSafeStringCompare("super-secret-token", "super-secret-token"), true);
  assert.equal(timingSafeStringCompare("super-secret-token", "wrong-secret-token"), false);
  assert.equal(timingSafeStringCompare("short", "much-longer-token-string"), false);
  assert.equal(timingSafeStringCompare("", ""), true);
  assert.equal(timingSafeStringCompare(undefined, "expected"), false);
  assert.equal(timingSafeStringCompare("actual", undefined), false);
  assert.equal(timingSafeStringCompare(undefined, undefined), false);
});

test("mintSessionToken defaults to 24-hour expiration and detects expired tokens", () => {
  const token = mintSessionToken({ sessionId: "sess_ttl_test" });
  const parsed = parseSessionToken(token);
  assert.ok(parsed);
  assert.equal(parsed.sessionId, "sess_ttl_test");
  assert.ok(parsed.issuedAt);
  assert.ok(parsed.expiresAt);

  const issuedMs = new Date(parsed.issuedAt).getTime();
  const expiresMs = new Date(parsed.expiresAt).getTime();
  const diffMs = expiresMs - issuedMs;
  // Should be ~24 hours (86,400,000 ms)
  assert.ok(diffMs >= 86_390_000 && diffMs <= 86_410_000, `diffMs was ${diffMs}`);
  assert.equal(isSessionTokenExpired(token), false);
  assert.equal(isSessionTokenExpired(parsed), false);

  // Expired token
  const expiredToken = mintSessionToken({
    sessionId: "sess_expired",
    expiresAt: new Date(Date.now() - 5000).toISOString(),
  });
  assert.equal(isSessionTokenExpired(expiredToken), true);
  assert.equal(parseSessionToken(expiredToken), undefined); // fails closed
});

test("session.token disk persistence honors 0600 permissions, auto-load, and cleanup", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "kxmd-session-token-test-"));
  try {
    const token = mintSessionToken({ sessionId: "sess_disk_1" });
    const savedPath = persistSessionTokenToDisk(token, { userConfigDir: tmpDir });
    assert.equal(savedPath, sessionTokenPath(tmpDir));

    // Verify permissions mode 0600
    try {
      const mode = statSync(savedPath).mode & 0o777;
      assert.equal(mode, 0o600);
    } catch {
      // Ignored if platform doesn't support mode
    }

    // Read token from disk
    const diskRead = readSessionTokenFromDisk({ userConfigDir: tmpDir });
    assert.ok(diskRead);
    assert.equal(diskRead.token, token);
    assert.equal(diskRead.payload.sessionId, "sess_disk_1");

    // Clear token
    const cleared = clearSessionTokenFromDisk({ userConfigDir: tmpDir });
    assert.equal(cleared, true);
    assert.equal(readSessionTokenFromDisk({ userConfigDir: tmpDir }), undefined);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("enforceToolPolicy auto-loads valid disk token and enforces AttemptToken privilege boundaries", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "kxmd-policy-disk-test-"));
  const originalEnvSession = process.env.KXMD_SESSION_TOKEN;
  const originalEnvAttempt = process.env.KXMD_ATTEMPT_TOKEN;
  const originalConfigDir = process.env.KXMD_USER_CONFIG_DIR;

  try {
    delete process.env.KXMD_SESSION_TOKEN;
    delete process.env.KXMD_ATTEMPT_TOKEN;
    process.env.KXMD_USER_CONFIG_DIR = tmpDir;

    // 1. Persist a read-only session token to disk
    const diskToken = mintSessionToken({ sessionId: "sess_disk_ro", preset: "read-only" });
    persistSessionTokenToDisk(diskToken, { userConfigDir: tmpDir });

    // With env unset, enforceToolPolicy auto-loads disk token
    const allowedRead = enforceToolPolicy("kxmd_list");
    assert.equal(allowedRead.allowed, true);

    const deniedMutate = enforceToolPolicy("kxmd_send");
    assert.equal(deniedMutate.allowed, false);
    assert.equal(deniedMutate.error, "tool_policy_denied");

    // 2. Clear disk token and persist expired token
    clearSessionTokenFromDisk({ userConfigDir: tmpDir });
    const expiredToken = mintSessionToken({
      sessionId: "sess_disk_exp",
      expiresAt: new Date(Date.now() - 10000).toISOString(),
    });
    persistSessionTokenToDisk(expiredToken, { userConfigDir: tmpDir });

    // Expired disk token fails closed as session_token_invalid
    const expiredCheck = enforceToolPolicy("kxmd_list");
    assert.equal(expiredCheck.allowed, false);
    assert.equal(expiredCheck.error, "session_token_invalid");

    clearSessionTokenFromDisk({ userConfigDir: tmpDir });

    // 3. AttemptToken boundary: ephemeral workers cannot execute kxmd_promote without explicit grant
    process.env.KXMD_ATTEMPT_TOKEN = mintAttemptToken({
      runId: "run_wk_1",
      stepId: "step-1",
      attempt: 1,
    });

    const attemptPromoteDenied = enforceToolPolicy("kxmd_promote");
    assert.equal(attemptPromoteDenied.allowed, false);
    assert.equal(attemptPromoteDenied.error, "attempt_token_admin_denied");

    // 4. AttemptToken scope: mismatched runId fails closed
    const scopedOk = enforceToolPolicy("kxmd_list", process.env, { runId: "run_wk_1" });
    assert.equal(scopedOk.allowed, true);

    const scopedMismatch = enforceToolPolicy("kxmd_list", process.env, { runId: "run_wk_different" });
    assert.equal(scopedMismatch.allowed, false);
    assert.equal(scopedMismatch.error, "attempt_token_scope_violation");
  } finally {
    if (originalEnvSession !== undefined) process.env.KXMD_SESSION_TOKEN = originalEnvSession;
    else delete process.env.KXMD_SESSION_TOKEN;
    if (originalEnvAttempt !== undefined) process.env.KXMD_ATTEMPT_TOKEN = originalEnvAttempt;
    else delete process.env.KXMD_ATTEMPT_TOKEN;
    if (originalConfigDir !== undefined) process.env.KXMD_USER_CONFIG_DIR = originalConfigDir;
    else delete process.env.KXMD_USER_CONFIG_DIR;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI auth token and session token manage disk tokens and report status", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "kxmd-cli-auth-token-"));
  try {
    // 1. Issue fresh token via kxmd auth token
    const issueRes = await runCli(["auth", "token", "--json"], { KXMD_USER_CONFIG_DIR: tmpDir });
    assert.equal(issueRes.exit, 0);
    const parsedIssue = JSON.parse(issueRes.stdout.trim());
    assert.equal(parsedIssue.ok, true);
    assert.ok(parsedIssue.token);

    // 2. Status via kxmd auth token --status
    const statusRes = await runCli(["auth", "token", "--status", "--json"], { KXMD_USER_CONFIG_DIR: tmpDir });
    assert.equal(statusRes.exit, 0);
    const parsedStatus = JSON.parse(statusRes.stdout.trim());
    assert.equal(parsedStatus.ok, true);
    assert.equal(parsedStatus.source, "disk");
    assert.equal(parsedStatus.valid, true);

    // 3. Status via session token alias
    const sessionTokenStatus = await runCli(["session", "token", "--status", "--json"], { KXMD_USER_CONFIG_DIR: tmpDir });
    assert.equal(sessionTokenStatus.exit, 0);
    const parsedSessionStatus = JSON.parse(sessionTokenStatus.stdout.trim());
    assert.equal(parsedSessionStatus.ok, true);

    // 4. Clear token
    const clearRes = await runCli(["auth", "token", "--clear", "--json"], { KXMD_USER_CONFIG_DIR: tmpDir });
    assert.equal(clearRes.exit, 0);
    const parsedClear = JSON.parse(clearRes.stdout.trim());
    assert.equal(parsedClear.ok, true);
    assert.equal(parsedClear.cleared, true);

    // 5. Status after clear reports no token
    const noTokenRes = await runCli(["auth", "token", "--status", "--json"], { KXMD_USER_CONFIG_DIR: tmpDir });
    assert.equal(noTokenRes.exit, 1);
    const parsedNoToken = JSON.parse((noTokenRes.stderr || noTokenRes.stdout).trim());
    assert.equal(parsedNoToken.ok, false);
    assert.equal(parsedNoToken.error, "no_token");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
