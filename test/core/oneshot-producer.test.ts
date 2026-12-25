import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test, { before, after } from "node:test";
import { isolateSessionEnvironment } from "../helpers/session-env.ts";
let restoreSession: () => void;
before(() => { restoreSession = isolateSessionEnvironment(); });
after(() => { restoreSession(); });
import { fileURLToPath } from "node:url";
import { loadKxmdProject } from "../../plugins/kxmd/src/project-config.ts";
import {
  driveKxmdRun,
  pinKxmdCompiledPlan,
} from "../../plugins/kxmd/src/engine.ts";
import {
  acceptKxmdRun,
  closeKxmdRuntimeContext,
  openKxmdRuntimeContext,
} from "../../plugins/kxmd/src/runtime-service.ts";
import {
  createKxmdOneShotProducer,
  defaultSpawn,
  type KxmdOneShotProcessResult,
  type KxmdOneShotSpawn,
} from "../../plugins/kxmd/src/oneshot-producer.ts";
import {
  parseClaudeOneShotUsage,
  parseCodexOneShotUsage,
  parseGenericOneShotUsage,
  parseKimiOneShotUsage,
  parseAgyOneShotUsage,
  resolveDispatchStatus,
} from "../../plugins/kxmd/src/harness.ts";
import { loadPriceCatalog } from "../../plugins/kxmd/src/prices.ts";
import {
  acceptKxmdIntakeMessage,
  bindKxmdCoordinator,
  dispatchReadyRoleIntakeOnce,
} from "../../plugins/kxmd/src/intake.ts";
import { setRouteState, updateRouteState } from "../../plugins/kxmd/src/routes.ts";
import { emitCodexArtifacts } from "../../scripts/emit-codex-artifacts.mjs";
import { admitDefaultWriterRoute, engineProject } from "../helpers/project.ts";
import { removeTempDir } from "../helpers.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOME = "rtm_01JDRIVER0000000000000000";

test("parseClaudeOneShotUsage parses valid JSON and errors", () => {
  const empty = parseClaudeOneShotUsage("", "some error");
  assert.equal(empty.isError, true);
  assert.equal(empty.errorMessage, "some error");

  const validJson = JSON.stringify({
    result: "Analysis complete. passed",
    total_cost_usd: 0.005,
    usage: {
      input_tokens: 500,
      output_tokens: 150,
      cache_read_input_tokens: 50,
      cache_creation_input_tokens: 25,
    },
    modelUsage: {
      "claude-3-7-sonnet": {
        inputTokens: 500,
        outputTokens: 150,
        cacheReadInputTokens: 50,
        cacheCreationInputTokens: 25,
        costUSD: 0.005,
      },
    },
  });

  const parsed = parseClaudeOneShotUsage(validJson, "");
  assert.equal(parsed.isError, false);
  assert.equal(parsed.text, "Analysis complete. passed");
  assert.equal(parsed.usage?.tokensIn, 500);
  assert.equal(parsed.usage?.tokensOut, 150);
  assert.equal(parsed.usage?.cacheReadTokens, 50);
  assert.equal(parsed.usage?.cacheWriteTokens, 25);
  assert.equal(parsed.usage?.costUsd, 0.005);

  const errorJson = JSON.stringify({
    is_error: true,
    result: "quota exceeded",
  });
  const parsedError = parseClaudeOneShotUsage(errorJson, "");
  assert.equal(parsedError.isError, true);
  assert.equal(parsedError.errorMessage, "quota exceeded");
});

test("parseCodexOneShotUsage parses JSONL events and errors", () => {
  const empty = parseCodexOneShotUsage("", "codex crashed");
  assert.equal(empty.isError, true);
  assert.equal(empty.errorMessage, "codex crashed");

  const jsonl = [
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Code review complete. passed" } }),
    JSON.stringify({
      type: "turn.completed",
      usage: {
        input_tokens: 800,
        output_tokens: 200,
        cached_input_tokens: 100,
        cache_write_input_tokens: 40,
        reasoning_output_tokens: 50,
      },
    }),
  ].join("\n");

  const parsed = parseCodexOneShotUsage(jsonl, "");
  assert.equal(parsed.isError, false);
  assert.equal(parsed.text, "Code review complete. passed");
  assert.equal(parsed.usage?.tokensIn, 800);
  assert.equal(parsed.usage?.tokensOut, 200);
  assert.equal(parsed.usage?.cacheReadTokens, 100);
  assert.equal(parsed.usage?.cacheWriteTokens, 40);

  const failureJsonl = [
    JSON.stringify({ type: "turn.failed", error: { message: "Rate limit exceeded" } }),
  ].join("\n");
  const parsedFailure = parseCodexOneShotUsage(failureJsonl, "");
  assert.equal(parsedFailure.isError, true);
  assert.equal(parsedFailure.errorMessage, "Rate limit exceeded");
});

test("parseGenericOneShotUsage handles JSON and plain text", () => {
  const jsonStr = JSON.stringify({ result: "done" });
  assert.equal(parseGenericOneShotUsage(jsonStr, "").text, "done");
  assert.equal(parseGenericOneShotUsage("plain text", "").text, "plain text");
});

test("Claude one-shot producer isolates stdin execution and separates reported estimates from billed cost", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, authMethod: "claude.ai", issues: [] });
  const catalog = loadPriceCatalog(repoRoot);

  let capturedCommand = "";
  let capturedArgs: readonly string[] = [];
  let capturedInput: string | undefined;

  const mockSpawn: KxmdOneShotSpawn = async (command, args, options) => {
    capturedCommand = command;
    capturedArgs = args;
    capturedInput = options.input;
    return {
      stdout: JSON.stringify({
        result: '{"outcome":"passed","summary":"Task completed successfully."}',
        total_cost_usd: 0.0045,
        usage: {
          input_tokens: 1000,
          output_tokens: 200,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 50,
        },
      }),
      stderr: "",
      code: 0,
    };
  };

  const producer = createKxmdOneShotProducer({
    defaultModel: "claude-3-7-sonnet",
    priceCatalog: catalog,
    probeHarness: fakeAuth as any,
    spawnProcess: mockSpawn,
  });

  try {
    const controller = new AbortController();
    const result = await producer.produce({
      runId: "run_claude_1",
      harness: "claude",
      stepId: "plan_step",
      stepAttempt: 1,
      assignmentId: "asg_c1",
      attemptId: "att_c1",
      agentId: "planner",
      capability: "secret",
      allowedOutcomes: ["passed", "failed"],
      signal: controller.signal,
      thinking: "high",
    });

    assert.equal(capturedCommand, "claude");
    assert.ok(capturedArgs.includes("-p"));
    assert.ok(capturedArgs.includes("--model"));
    assert.ok(capturedArgs.includes("claude-3-7-sonnet"));
    assert.ok(capturedArgs.includes("--effort"));
    assert.ok(capturedArgs.includes("high"));
    for (const flag of ["--restricted", "--safe-mode", "--permission-mode", "--permission-prompts", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) assert.ok(capturedArgs.includes(flag));
    assert.equal(capturedArgs[capturedArgs.indexOf("--tools") + 1], "Read,Glob,Grep");
    assert.equal(capturedArgs[capturedArgs.indexOf("--permission-mode") + 1], "plan");
    assert.equal(capturedArgs[capturedArgs.indexOf("--permission-prompts") + 1], "none");
    assert.equal(capturedArgs[capturedArgs.indexOf("--mcp-config") + 1], '{"mcpServers":{}}');
    assert.ok(capturedArgs.includes("--output-format"));
    assert.ok(capturedArgs.includes("json"));
    assert.ok(capturedInput && capturedInput.includes("plan_step"));

    assert.equal(result.outcome, "passed");
    assert.equal(result.harness, "claude");
    assert.equal(result.provider, "anthropic");
    assert.equal(result.requestedModel, "claude-3-7-sonnet");
    assert.equal(result.thinking, "high");
    assert.equal(result.tokensIn, 1000);
    assert.equal(result.tokensOut, 200);
    assert.equal(result.cacheReadTokens, 100);
    assert.equal(result.cacheWriteTokens, 50);
    assert.equal(result.costBasis, "unmetered");
    assert.equal(result.costUsd, null);
    assert.equal(result.providerMetadata?.providerReportedCostUsd, 0.0045);
    assert.equal(result.contextTokens, null);
    assert.equal(result.effectiveModel, "unknown");
  } finally {
    await producer.close();
  }
});

test("Codex one-shot producer dispatches with JSONL output and unmetered subscription cost", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, authMethod: "ChatGPT", issues: [] });

  let capturedCommand = "";
  let capturedArgs: readonly string[] = [];
  let capturedInput: string | undefined;

  const mockSpawn: KxmdOneShotSpawn = async (command, args, options) => {
    capturedCommand = command;
    capturedArgs = args;
    capturedInput = options.input;
    return {
      stdout: [
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"outcome":"passed","summary":"Architecture verified."}' } }),
        JSON.stringify({
          type: "turn.completed",
          usage: {
            input_tokens: 1200,
            output_tokens: 300,
            cached_input_tokens: 200,
            cache_write_input_tokens: 0,
          },
        }),
      ].join("\n"),
      stderr: "",
      code: 0,
    };
  };

  // Empty catalog so Codex falls back to unmetered subscription pricing
  const emptyCatalog = {
    schema: "kxmd.prices.v1" as const,
    date: "2026-09-08",
    sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    currency: "USD",
    models: [],
  };

  const producer = createKxmdOneShotProducer({
    defaultModel: "gpt-5.6-sol",
    priceCatalog: emptyCatalog as any,
    probeHarness: fakeAuth as any,
    spawnProcess: mockSpawn,
  });

  try {
    const controller = new AbortController();
    const result = await producer.produce({
      runId: "run_codex_1",
      harness: "codex",
      stepId: "review_step",
      stepAttempt: 1,
      assignmentId: "asg_cdx1",
      attemptId: "att_cdx1",
      agentId: "reviewer",
      capability: "secret",
      allowedOutcomes: ["passed", "failed"],
      signal: controller.signal,
      thinking: "medium",
    });

    assert.equal(capturedCommand, "codex");
    assert.ok(capturedArgs.includes("exec"));
    assert.ok(capturedArgs.includes("-m"));
    assert.ok(capturedArgs.includes("gpt-5.6-sol"));
    assert.ok(capturedArgs.includes("-c"));
    assert.ok(capturedArgs.includes('model_reasoning_effort="medium"'));
    assert.equal(capturedArgs[capturedArgs.indexOf("--sandbox") + 1], "read-only");
    assert.ok(capturedArgs.includes("--ignore-user-config"));
    assert.ok(capturedArgs.includes('approval_policy="never"'));
    assert.ok(!capturedArgs.includes("--full-auto"));
    assert.ok(!capturedArgs.includes("--dangerously-bypass-approvals-and-sandbox"));
    assert.ok(!capturedArgs.includes("--ignore-rules"));
    assert.ok(capturedArgs.includes("--json"));
    assert.ok(capturedArgs.includes("-"));
    assert.ok(capturedInput && capturedInput.includes("review_step"));

    assert.equal(result.outcome, "passed");
    assert.equal(result.harness, "codex");
    assert.equal(result.provider, "openai");
    assert.equal(result.requestedModel, "gpt-5.6-sol");
    assert.equal(result.thinking, "medium");
    assert.equal(result.tokensIn, 1200);
    assert.equal(result.tokensOut, 300);
    assert.equal(result.cacheReadTokens, 200);
    assert.equal(result.costBasis, "unmetered");
    assert.equal(result.costUsd, null);
    assert.equal(result.priceRef, "subscription:codex");
  } finally {
    await producer.close();
  }
});

test("One-shot producer fails closed when harness is unauthenticated or not detected", async () => {
  // 1. Not detected
  const notDetectedProbe = () => ({ detected: false, authenticated: false as const, issues: ["binary not found"] });
  const p1 = createKxmdOneShotProducer({
    defaultModel: "fable",
    probeHarness: notDetectedProbe as any,
  });
  await assert.rejects(
    p1.produce({
      runId: "run_fail_1",
      harness: "claude",
      stepId: "s1",
      stepAttempt: 1,
      assignmentId: "asg_f1",
      attemptId: "att_f1",
      agentId: "planner",
      capability: "secret",
      allowedOutcomes: ["passed"],
      signal: new AbortController().signal,
    }),
    /claude_not_authenticated: claude harness not detected/,
  );

  // 2. Not authenticated
  const loggedOutProbe = () => ({ detected: true, authenticated: false as const, issues: ["not_authenticated"] });
  const p2 = createKxmdOneShotProducer({
    defaultModel: "gpt-5.6-sol",
    probeHarness: loggedOutProbe as any,
  });
  await assert.rejects(
    p2.produce({
      runId: "run_fail_2",
      harness: "codex",
      stepId: "s1",
      stepAttempt: 1,
      assignmentId: "asg_f2",
      attemptId: "att_f2",
      agentId: "reviewer",
      capability: "secret",
      allowedOutcomes: ["passed"],
      signal: new AbortController().signal,
    }),
    /codex_not_authenticated: codex not authenticated/,
  );

  // 3. Inventory not authenticated
  const unauthInventory = {
    defaultHarness: "opencode" as const,
    harnesses: [{ id: "claude", label: "Claude", default: false, mode: "either" as const, detected: true, authenticated: false, canUpdate: { self: false, extensions: false, models: false }, issues: ["logged_out"] }],
  };
  const p3 = createKxmdOneShotProducer({
    defaultModel: "fable",
    inventory: unauthInventory,
    probeHarness: (() => ({ detected: true, authenticated: true as const, issues: [] })) as any,
  });
  await assert.rejects(
    p3.produce({
      runId: "run_fail_3",
      harness: "claude",
      stepId: "s1",
      stepAttempt: 1,
      assignmentId: "asg_f3",
      attemptId: "att_f3",
      agentId: "planner",
      capability: "secret",
      allowedOutcomes: ["passed"],
      signal: new AbortController().signal,
    }),
    /claude_not_authenticated: claude harness not authenticated in inventory/,
  );
});

test("One-shot producer handles pre-aborted signal and abort during execution", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, issues: [] });

  // 1. Pre-aborted signal
  const producer = createKxmdOneShotProducer({
    defaultModel: "fable",
    probeHarness: fakeAuth as any,
  });

  const abortedController = new AbortController();
  abortedController.abort();

  const preResult = await producer.produce({
    runId: "run_abort_1",
    harness: "claude",
    stepId: "s1",
    stepAttempt: 1,
    assignmentId: "asg_ab1",
    attemptId: "att_ab1",
    agentId: "planner",
    capability: "secret",
    allowedOutcomes: ["passed", "cancelled"],
    signal: abortedController.signal,
  });
  assert.equal(preResult.outcome, "cancelled");

  // 2. Abort during execution
  const activeProducer = createKxmdOneShotProducer({
    defaultModel: "fable",
    probeHarness: fakeAuth as any,
    spawnProcess: async (_cmd, _args, options) => {
      return new Promise((resolve) => {
        options.signal?.addEventListener("abort", () => {
          resolve({ stdout: "", stderr: "aborted", code: null, error: new Error("process_aborted") });
        });
      });
    },
  });

  const activeController = new AbortController();
  setTimeout(() => activeController.abort(), 20);

  const activeResult = await activeProducer.produce({
    runId: "run_abort_2",
    harness: "claude",
    stepId: "s2",
    stepAttempt: 1,
    assignmentId: "asg_ab2",
    attemptId: "att_ab2",
    agentId: "planner",
    capability: "secret",
    allowedOutcomes: ["passed", "cancelled"],
    signal: activeController.signal,
  });
  assert.equal(activeResult.outcome, "cancelled");
});

for (const cacheReadTokens of [10, 1_000_001]) {
test(`One-shot producer settles in engine with ${cacheReadTokens} cumulative cache-read tokens`, async () => {
  const { root, stateRoot } = engineProject("kxmd-oneshot-driver-");
  try {
    admitDefaultWriterRoute(root);
    const bundle = loadKxmdProject(root);
    const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });

    const fakeAuth = () => ({ detected: true, authenticated: true as const, issues: [] });
    const producer = createKxmdOneShotProducer({
      projectRoot: root,
      probeHarness: fakeAuth as any,
      spawnProcess: async () => ({
        stdout: JSON.stringify({
          result: '{"outcome":"passed"}',
          total_cost_usd: 0.002,
          usage: { input_tokens: 300, output_tokens: 80, cache_read_input_tokens: cacheReadTokens, cache_creation_input_tokens: 5 },
        }),
        stderr: "",
        code: 0,
      }),
    });

    try {
      const accepted = acceptKxmdRun(context, bundle, { workflowId: "one-step", prompt: "test prompt" });
      pinKxmdCompiledPlan(context, bundle, accepted.run.runId);

      const result = await driveKxmdRun(context, accepted.run.runId, producer, { allowLimits: true });
      assert.equal(result.state.status, "completed");

      // The route file names grok. The producer must not substitute another harness.
      const events = context.eventStore.events(accepted.run.runId, 0, 100);
      const routingEvents = events.filter((e) => e.eventType === "routing.attempt.recorded");
      assert.ok(routingEvents.length > 0);
      for (const ev of routingEvents) {
        const routing = (ev.payload as any).routing;
        assert.equal(routing.harness, "grok");
        assert.equal(routing.cacheReadTokens, cacheReadTokens > 1_000_000 ? null : cacheReadTokens);
        if (cacheReadTokens > 1_000_000) {
          assert.equal(routing.providerMetadata.rawCacheReadTokens, cacheReadTokens);
        }
      }
    } finally {
      await producer.close();
      closeKxmdRuntimeContext(context);
    }
  } finally {
    removeTempDir(root, stateRoot);
  }
});
}

test("Codex artifacts: skills directory and AGENTS.md block are emitted and match check", () => {
  const result = emitCodexArtifacts(repoRoot);

  // Check that the suite manifest exists
  assert.ok(existsSync(join(repoRoot, "plugins", "kxmd", "skill-suite.json")));

  // Load the suite manifest to verify it covers all expected skills
  const suiteManifest = JSON.parse(readFileSync(join(repoRoot, "plugins", "kxmd", "skill-suite.json"), "utf8"));
  assert.ok(Array.isArray(suiteManifest.skills));
  assert.ok(suiteManifest.skills.length > 0);

  // Check that all skills from the manifest exist in both authored and generated locations
  for (const skill of suiteManifest.skills) {
    const authoredSkillPath = join(repoRoot, "plugins", "kxmd", "skills", skill.name, "SKILL.md");
    const generatedSkillPath = join(repoRoot, ".agents", "skills", skill.name, "SKILL.md");

    assert.ok(existsSync(authoredSkillPath), `Authored skill file should exist: ${authoredSkillPath}`);
    assert.ok(existsSync(generatedSkillPath), `Generated skill file should exist: ${generatedSkillPath}`);
  }

  // Check that the protocol reference exists if it's part of a skill
  if (existsSync(join(repoRoot, "plugins", "kxmd", "skills", "kxmd", "references", "protocol.md"))) {
    assert.ok(existsSync(join(repoRoot, ".agents", "skills", "kxmd", "references", "protocol.md")));
  }

  const agentsContent = readFileSync(join(repoRoot, "AGENTS.md"), "utf8");
  assert.ok(agentsContent.includes("<!-- kxmd:codex:commands:start -->"));
  assert.ok(agentsContent.includes("<!-- kxmd:codex:commands:end -->"));
  assert.ok(agentsContent.includes("kxmd peer send"));
  assert.ok(agentsContent.includes("kxmd workflow checkpoint"));
});

test("One-shot producer uses the request harness, resolveModel, an explicit prompt, and defaultSpawn", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, issues: [] });

  let capturedInput: string | undefined;
  const producer = createKxmdOneShotProducer({
    resolveModel: (agentId) => {
      if (agentId === "custom_agent") {
        return { provider: "xai", model: "grok-4.6", thinking: "medium" };
      }
      return undefined;
    },
    probeHarness: fakeAuth as any,
    spawnProcess: async (cmd, args, opts) => {
      capturedInput = opts.input ?? args.at(-1);
      return {
        stdout: JSON.stringify({ result: '{"outcome": "passed"}' }),
        stderr: "",
        code: 0,
      };
    },
  });

  try {
    const res = await producer.produce({
      runId: "run_custom_1",
      harness: "grok",
      stepId: "step_custom",
      stepAttempt: 1,
      assignmentId: "asg_cust",
      attemptId: "att_cust",
      agentId: "custom_agent",
      capability: "secret",
      allowedOutcomes: ["passed", "failed"],
      prompt: "Custom prompt text",
      signal: new AbortController().signal,
    });

    assert.equal(res.harness, "grok");
    assert.equal(res.provider, "xai");
    assert.equal(res.requestedModel, "grok-4.6");
    assert.equal(res.outcome, "passed");
    assert.ok(capturedInput?.startsWith("Custom prompt text\n\nBe terse."));
    assert.ok(capturedInput?.includes("Do not shorten code, diffs, or required fields."));
    assert.ok(capturedInput?.includes('Return a final JSON object with an "outcome" field chosen from ["passed","failed"]'));
    assert.ok(capturedInput?.includes("a concise \"summary\""));
  } finally {
    await producer.close();
  }

  // OpenCode's one-shot is audited (standalone, archived, no auto tools), so it
  // dispatches instead of refusing; unaudited harnesses still do.
  let capturedArgs: readonly string[] = [];
  const opencodeStream = [
    JSON.stringify({ type: "text", part: { text: '{"outcome":"completed"}' } }),
    JSON.stringify({ type: "step_finish", part: { reason: "stop", modelID: "qwen3.8-flash", tokens: { input: 9, output: 4 } } }),
  ].join("\n");
  const argProducer = createKxmdOneShotProducer({
    defaultModel: "openrouter/qwen/qwen3-coder-plus",
    probeHarness: fakeAuth as any,
    spawnProcess: async (cmd, args) => {
      capturedArgs = args;
      return { stdout: opencodeStream, stderr: "", code: 0 };
    },
  });
  const opencodeResult = await argProducer.produce({
    runId: "run_arg_1",
    harness: "opencode",
    stepId: "s1",
    stepAttempt: 1,
    assignmentId: "asg_arg",
    attemptId: "att_arg",
    agentId: "planner",
    capability: "secret",
    allowedOutcomes: ["completed"],
    prompt: "Prompt in args",
    signal: new AbortController().signal,
  });
  assert.equal(opencodeResult.outcome, "completed");
  assert.ok(capturedArgs.includes("run") && capturedArgs.includes("--standalone") && capturedArgs.includes("--archived") && capturedArgs.includes("--format") && capturedArgs.includes("json"));
  await argProducer.close();

  const refusedProducer = createKxmdOneShotProducer({
    defaultModel: "deepseek-v4",
    probeHarness: fakeAuth as any,
    spawnProcess: async () => { throw new Error("must not spawn"); },
  });
  await assert.rejects(refusedProducer.produce({
    runId: "run_arg_2",
    harness: "deepseek",
    stepId: "s1",
    stepAttempt: 1,
    assignmentId: "asg_ref",
    attemptId: "att_ref",
    agentId: "planner",
    capability: "secret",
    allowedOutcomes: ["completed"],
    prompt: "Prompt in args",
    signal: new AbortController().signal,
  }), /oneshot_harness_unsupported|harness_unknown/);
  await refusedProducer.close();
});

test("defaultSpawn handles standard process execution, stdin piping, and exit codes", async () => {
  // Test stdout, stderr, stdin
  const res1 = await defaultSpawn(
    process.execPath,
    ["-e", "process.stdin.pipe(process.stdout); console.error('test_err')"],
    { input: "piped input" },
  );
  assert.equal(res1.stdout, "piped input");
  assert.equal(res1.stderr.trim(), "test_err");
  assert.equal(res1.code, 0);
  assert.equal(res1.error, undefined);

  // Test without input (input undefined)
  const res2 = await defaultSpawn(
    process.execPath,
    ["-e", "console.log('no input')"],
    {},
  );
  assert.equal(res2.stdout.trim(), "no input");
  assert.equal(res2.code, 0);

  // Test timeout
  const res3 = await defaultSpawn(
    process.execPath,
    ["-e", "setTimeout(() => {}, 5000)"],
    { timeoutMs: 50 },
  );
  assert.ok(res3.error);

  // Test pre-aborted signal
  const preAborted = new AbortController();
  preAborted.abort();
  const res4 = await defaultSpawn(
    process.execPath,
    ["-e", "console.log('never')"],
    { signal: preAborted.signal },
  );
  assert.ok(res4.error);

  // Test signal abort while running
  const abortWhileRunning = new AbortController();
  setTimeout(() => abortWhileRunning.abort(), 30);
  const res5 = await defaultSpawn(
    process.execPath,
    ["-e", "setTimeout(() => {}, 5000)"],
    { signal: abortWhileRunning.signal },
  );
  assert.ok(res5.error);

  // Test spawn error (invalid executable)
  const res6 = await defaultSpawn("/invalid/path/to/binary_kxmd", [], {});
  assert.ok(res6.error);
});

test("One-shot rejects unprofiled executables and preserves native option resolution", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, issues: [] });

  // Authenticated custom inventory cannot authorize arbitrary executable permissions.
  const customInventory = {
    defaultHarness: "node_test" as any,
    harnesses: [
      {
        id: "node_test",
        displayName: "Node Test Harness",
        detected: true,
        authenticated: true,
        issues: [],
      },
    ],
  };

  const customCatalog = [
    {
      id: "node_test",
      displayName: "Node Test Harness",
      commands: [process.execPath],
      aliases: [],
      models: ["eval"],
      defaultModel: "eval",
      oneShot: {
        argv: [
          "-e",
          "process.stdout.write(JSON.stringify({ result: '{\\\"outcome\\\": \\\"passed\\\"}', usage: { input_tokens: 15, output_tokens: 25 } }))",
          "--", // Node must treat the test harness flags as script arguments.
        ],
        promptVia: "stdin" as const,
        outputFormat: "json" as const,
        usageParser: parseGenericOneShotUsage,
      },
    },
  ];

  const producer = createKxmdOneShotProducer({
    defaultModel: "eval",
    inventory: customInventory as any,
    catalog: customCatalog as any,
    probeHarness: fakeAuth as any,
  });

  try {
    await assert.rejects(producer.produce({
      runId: "run_default_spawn_1",
      harness: "node_test",
      stepId: "step_ds",
      stepAttempt: 1,
      assignmentId: "asg_ds",
      attemptId: "att_ds",
      agentId: "evaluator",
      capability: "secret",
      allowedOutcomes: ["passed", "failed"],
      prompt: "test default spawn",
      signal: new AbortController().signal,
    }), /permission_profile_unaudited/);
  } finally {
    await producer.close();
  }

  // The request names the harness. resolveModel supplies provider and model when the request omits them.
  let capturedModelOpts: any;
  const resolveModelProducer = createKxmdOneShotProducer({
    resolveModel: () => ({ provider: "anthropic", model: "fable" }),
    probeHarness: fakeAuth as any,
    spawnProcess: async (cmd, args) => {
      capturedModelOpts = args;
      return { stdout: JSON.stringify({ result: "ok" }), stderr: "", code: 0 };
    },
  });
  await resolveModelProducer.produce({
    runId: "run_res_1",
    harness: "claude",
    stepId: "s1",
    stepAttempt: 1,
    assignmentId: "asg_res",
    attemptId: "att_res",
    agentId: "planner",
    capability: "secret",
    allowedOutcomes: ["passed"],
    prompt: "check resolveModel",
    signal: new AbortController().signal,
  });
  await resolveModelProducer.close();

  // Test model spec with slash e.g. "openai/o3"
  const slashProducer = createKxmdOneShotProducer({
    probeHarness: fakeAuth as any,
    spawnProcess: async () => {
      return { stdout: JSON.stringify({ result: "done" }), stderr: "", code: 0 };
    },
  });
  const slashRes = await slashProducer.produce({
    runId: "run_slash_1",
    harness: "codex",
    stepId: "s1",
    stepAttempt: 1,
    assignmentId: "asg_slash",
    attemptId: "att_slash",
    agentId: "reviewer",
    capability: "secret",
    allowedOutcomes: ["completed"],
    model: "custom-lab/custom-model",
    provider: "custom-lab",
    prompt: "check slash model",
    signal: new AbortController().signal,
  });
  assert.equal(slashRes.provider, "custom-lab");
  // A separate provider field means the model id is bare and namespace-intact
  // (the #262 rule); the old reparse stripped "custom-lab/" from a model that
  // was never namespaced under it.
  assert.equal(slashRes.requestedModel, "custom-lab/custom-model");
  await slashProducer.close();
});

test("parseKimiOneShotUsage parses stream-json events, plain text, and errors", () => {
  // Multiple stream-json lines with assistant chunks
  const streamOutput = [
    JSON.stringify({ role: "meta", type: "system.version", version: "0.41.0" }),
    JSON.stringify({ role: "assistant", content: "First part of answer." }),
    JSON.stringify({ role: "assistant", content: "Second part of answer." }),
    JSON.stringify({ role: "meta", type: "session.resume_hint", session_id: "s1" }),
  ].join("\n");

  const parsed = parseKimiOneShotUsage(streamOutput, "");
  assert.equal(parsed.isError, false);
  assert.equal(parsed.text, "First part of answer.\nSecond part of answer.");
  assert.equal(parsed.usage?.tokensIn, null);
  assert.equal(parsed.usage?.tokensOut, null);
  assert.equal(parsed.usage?.cacheReadTokens, null);

  // Error stream
  const errorOutput = JSON.stringify({ role: "error", message: "model rate limit reached" });
  const errorParsed = parseKimiOneShotUsage(errorOutput, "");
  assert.equal(errorParsed.isError, true);
  assert.equal(errorParsed.errorMessage, "model rate limit reached");

  // Fallback plain text
  const plainParsed = parseKimiOneShotUsage("Plain text answer from kimi", "");
  assert.equal(plainParsed.text, "Plain text answer from kimi");
  assert.equal(plainParsed.isError, false);
  assert.equal(plainParsed.usage?.tokensIn, null);
});

test("parseAgyOneShotUsage parses Antigravity JSON payload, usage, and errors", () => {
  const successOutput = JSON.stringify({
    conversation_id: "agy-conv-123",
    status: "SUCCESS",
    response: "Analysis complete. All requirements satisfied.",
    duration_seconds: 2.5,
    num_turns: 1,
    usage: {
      input_tokens: 45,
      output_tokens: 30,
      cache_read_tokens: 15,
      total_tokens: 90,
    },
  });

  const parsed = parseAgyOneShotUsage(successOutput, "");
  assert.equal(parsed.isError, false);
  assert.equal(parsed.text, "Analysis complete. All requirements satisfied.");
  assert.equal(parsed.usage?.tokensIn, 45);
  assert.equal(parsed.usage?.tokensOut, 30);
  assert.equal(parsed.usage?.cacheReadTokens, 15);
  assert.equal(parsed.usage?.contextTokens, 90);

  // Error output
  const errorOutput = JSON.stringify({
    conversation_id: "agy-err",
    status: "ERROR",
    error: "timeout waiting for response",
    response: "",
  });
  const errorParsed = parseAgyOneShotUsage(errorOutput, "");
  assert.equal(errorParsed.isError, true);
  assert.equal(errorParsed.errorMessage, "timeout waiting for response");

  // Fallback plain text
  const plainParsed = parseAgyOneShotUsage("Plain text agy response", "");
  assert.equal(plainParsed.text, "Plain text agy response");
  assert.equal(plainParsed.usage?.tokensIn, null);
});

test("Kimi one-shot execution applies sandboxed --plan flag with authenticated profile", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, issues: [] });

  let capturedArgs: readonly string[] = [];
  const kimiProducer = createKxmdOneShotProducer({
    probeHarness: fakeAuth as any,
    spawnProcess: async (cmd, args) => {
      capturedArgs = args;
      return {
        stdout: [
          JSON.stringify({ role: "meta", type: "system.version", version: "0.41.0" }),
          JSON.stringify({ role: "assistant", content: '{"outcome": "passed"}' }),
        ].join("\n"),
        stderr: "",
        code: 0,
      };
    },
  });

  try {
    const res = await kimiProducer.produce({
      runId: "run_kimi_1",
      harness: "kimi",
      stepId: "step_kimi",
      stepAttempt: 1,
      assignmentId: "asg_kimi",
      attemptId: "att_kimi",
      agentId: "portability_reviewer",
      capability: "secret",
      allowedOutcomes: ["passed", "failed"],
      model: "kimi-k2",
      prompt: "Review Windows path portability",
      signal: new AbortController().signal,
    });
    assert.equal(res.outcome, "passed");
    assert.ok(capturedArgs.includes("--plan"));
  } finally {
    await kimiProducer.close();
  }
});

test("AGY subscription auth executes one-shot with sandboxed flags", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, authMethod: "antigravity-oauth", issues: [] });

  let capturedArgs: readonly string[] = [];
  const agyProducer = createKxmdOneShotProducer({
    probeHarness: fakeAuth as any,
    spawnProcess: async (cmd, args) => {
      capturedArgs = args;
      return {
        stdout: JSON.stringify({
          conversation_id: "agy-conv-test",
          status: "SUCCESS",
          response: '{"outcome": "passed"}',
          usage: {
            input_tokens: 50,
            output_tokens: 25,
            cache_read_tokens: 10,
            total_tokens: 85,
          },
        }),
        stderr: "",
        code: 0,
      };
    },
  });

  try {
    const res = await agyProducer.produce({
      runId: "run_agy_1",
      harness: "agy",
      stepId: "step_agy",
      stepAttempt: 1,
      assignmentId: "asg_agy",
      attemptId: "att_agy",
      agentId: "writer",
      capability: "secret",
      allowedOutcomes: ["passed", "failed"],
      model: "gemini-3.8-flash-high",
      thinking: "medium",
      prompt: "Implement feature in repository",
      signal: new AbortController().signal,
    });
    assert.equal(res.outcome, "passed");
    assert.ok(capturedArgs.includes("--mode"));
    assert.ok(capturedArgs.includes("plan"));
    assert.ok(capturedArgs.includes("--sandbox"));
    assert.ok(capturedArgs.includes("--disable-slash-commands"));
  } finally {
    await agyProducer.close();
  }
});

test("Gemini CLI is non-dispatchable and fails closed with clear message", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, issues: [] });

  const geminiProducer = createKxmdOneShotProducer({
    defaultModel: "gemini-2.0-flash",
    probeHarness: fakeAuth as any,
    spawnProcess: async () => ({ stdout: "", stderr: "", code: 0 }),
  });

  await assert.rejects(
    async () => {
      await geminiProducer.produce({
        runId: "run_gemini_1",
        harness: "legacy-gemini",
        stepId: "step_gemini",
        stepAttempt: 1,
        assignmentId: "asg_gem",
        attemptId: "att_gem",
        agentId: "writer",
        capability: "secret",
        allowedOutcomes: ["passed"],
        signal: new AbortController().signal,
      });
    },
    /oneshot_harness_unsupported: legacy-gemini/,
  );
  await geminiProducer.close();
});

test("resolveDispatchStatus calculates dispatch availability and reason accurately", () => {
  const catalogEntryWithOneShot = {
    id: "claude",
    label: "Test fixture",
    default: false,
    mode: "either" as const,
    commands: ["test"],
    versionArgs: ["--version"],
    update: { self: [] },
    oneShot: {
      argv: ["-p"],
      promptVia: "arg" as const,
      outputFormat: "json" as const,
      usageParser: () => ({ text: "", usage: {} }),
    },
  };

  const catalogEntryWithoutOneShot = {
    id: "legacy-gemini",
    label: "Legacy Gemini CLI",
    default: false,
    mode: "either" as const,
    commands: ["gemini"],
    versionArgs: ["--version"],
    update: { self: [] },
  };

  // Undetected
  const notDetected = resolveDispatchStatus(catalogEntryWithOneShot, false, true, []);
  assert.equal(notDetected.status, "no");
  assert.equal(notDetected.reason, "not_detected");

  // No headless mode
  const noHeadless = resolveDispatchStatus(catalogEntryWithoutOneShot, true, true, []);
  assert.equal(noHeadless.status, "no");
  assert.equal(noHeadless.reason, "no_headless_mode");

  // Not authenticated
  const unauthenticated = resolveDispatchStatus(catalogEntryWithOneShot, true, false, ["not_authenticated"]);
  assert.equal(unauthenticated.status, "no");
  assert.equal(unauthenticated.reason, "not_authenticated");

  // Auth unknown
  const authUnknown = resolveDispatchStatus(catalogEntryWithOneShot, true, null, ["auth_unknown"]);
  assert.equal(authUnknown.status, "no");
  assert.equal(authUnknown.reason, "auth_unknown");

  // Ready and dispatchable
  const ready = resolveDispatchStatus(catalogEntryWithOneShot, true, true, []);
  assert.equal(ready.status, "yes");
  assert.equal(ready.supported, true);
});

test("one-shot edit permission uses the audited writer argv and refuses a missing profile", async () => {
  const fakeAuth = () => ({ detected: true, authenticated: true as const, authMethod: "subscription", issues: [] });
  let grokArgs: readonly string[] = [];
  const spawn: KxmdOneShotSpawn = async (_command, args) => {
    grokArgs = args;
    return { stdout: "{\"outcome\":\"passed\",\"summary\":\"edited\"}", stderr: "", code: 0 };
  };
  const grok = createKxmdOneShotProducer({
    defaultModel: "grok-4.6",
    probeHarness: fakeAuth as never,
    spawnProcess: spawn,
  });
  try {
    await grok.produce({
      runId: "run_writer",
      harness: "grok",
      stepId: "write",
      stepAttempt: 1,
      assignmentId: "asg_w",
      attemptId: "att_w",
      agentId: "implementer",
      capability: "secret",
      allowedOutcomes: ["passed", "failed"],
      permission: "edit",
      signal: new AbortController().signal,
    });
    assert.ok(grokArgs.includes("--always-approve"));
    assert.equal(grokArgs.includes("--sandbox"), false);
    assert.equal(grokArgs.includes("--reasoning-effort"), false);
  } finally {
    await grok.close();
  }

  const claude = createKxmdOneShotProducer({
    defaultModel: "fable",
    probeHarness: fakeAuth as never,
    spawnProcess: spawn,
  });
  try {
    await assert.rejects(() => claude.produce({
      runId: "run_writer",
      harness: "claude",
      stepId: "write",
      stepAttempt: 1,
      assignmentId: "asg_w",
      attemptId: "att_w",
      agentId: "implementer",
      capability: "secret",
      allowedOutcomes: ["passed", "failed"],
      permission: "edit",
      signal: new AbortController().signal,
    }), /writer_profile_unaudited/);
  } finally {
    await claude.close();
  }
});

test("a live one-shot request without harness is refused", async () => {
  const producer = createKxmdOneShotProducer({
    defaultModel: "fable",
    probeHarness: (() => ({ detected: true, authenticated: true as const, issues: [] })) as never,
    spawnProcess: async () => { throw new Error("must not spawn"); },
  });
  try {
    await assert.rejects(() => producer.produce({
      runId: "run_noharness",
      stepId: "plan",
      stepAttempt: 1,
      assignmentId: "asg_h",
      attemptId: "att_h",
      agentId: "planner",
      capability: "secret",
      allowedOutcomes: ["passed"],
      signal: new AbortController().signal,
    }), /producer_harness_required/);
  } finally {
    await producer.close();
  }
});

test("one-shot refuses a missing model instead of a silent default", async () => {
  const producer = createKxmdOneShotProducer({
    probeHarness: (() => ({ detected: true, authenticated: true as const, issues: [] })) as never,
  });
  try {
    await assert.rejects(() => producer.produce({
      runId: "run_nomodel",
      harness: "claude",
      stepId: "plan",
      stepAttempt: 1,
      assignmentId: "asg_n",
      attemptId: "att_n",
      agentId: "planner",
      capability: "secret",
      allowedOutcomes: ["passed"],
      signal: new AbortController().signal,
    }), /producer_route_not_admitted/);
  } finally {
    await producer.close();
  }
});

async function settleOneShotText(text: string, allowedOutcomes: readonly string[]): Promise<string> {
  const producer = createKxmdOneShotProducer({
    defaultModel: "grok-4.7",
    probeHarness: (() => ({ detected: true, authenticated: true as const, authMethod: "subscription", issues: [] })) as never,
    spawnProcess: async () => ({
      stdout: JSON.stringify({ result: text, usage: { input_tokens: 3, output_tokens: 2 } }),
      stderr: "",
      code: 0,
      started: true,
      observedChildExit: true,
    }),
  });
  try {
    const result = await producer.produce({
      runId: "run_outcome",
      harness: "grok",
      stepId: "review",
      stepAttempt: 1,
      assignmentId: "asg_outcome",
      attemptId: "att_outcome",
      agentId: "critic",
      capability: "secret",
      allowedOutcomes: [...allowedOutcomes],
      signal: new AbortController().signal,
    });
    return result.outcome;
  } finally {
    await producer.close();
  }
}

test("prose followed by an outcome object yields the allowed outcome", async () => {
  const text = [
    "## Review",
    "PASS appears in the brief and does not settle the step.",
    '{"outcome":"passed","summary":"clean transport"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("a bare JSON outcome object still settles", async () => {
  assert.equal(await settleOneShotText('{"outcome":"passed","summary":"alone"}', ["passed", "failed"]), "passed");
});

test("prose with no JSON object stays failed", async () => {
  const text = "Review: PASS\nThe witness is clean and nothing is BLOCK.\nNo structured result was returned.";
  assert.equal(await settleOneShotText(text, ["passed", "failed", "blocked"]), "failed");
});

test("a JSON object whose outcome is disallowed stays failed", async () => {
  const text = 'The model answered.\n{"outcome":"passed","summary":"not on the list"}';
  assert.equal(await settleOneShotText(text, ["failed", "blocked"]), "failed");
});

test("a JSON object inside an earlier code fence does not win over the last object", async () => {
  const text = [
    "Example only:",
    "```json",
    '{"outcome":"failed","summary":"fence sample"}',
    "```",
    "Actual result",
    '{"outcome":"passed","summary":"last object"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("braces inside an outcome string do not hide the final object", async () => {
  // The last 32 `{` openers are tried. Thirty-one braces in the summary leave
  // the real opener inside that window. One more pushes it out of the budget.
  const inside = "{".repeat(31);
  const text = `{"outcome":"passed","summary":"${inside}"}`;
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
  const pastBudget = "{".repeat(32);
  const hidden = `{"outcome":"passed","summary":"${pastBudget}"}`;
  assert.equal(await settleOneShotText(hidden, ["passed", "failed"]), "failed");
});

test("nested braces and braces inside strings parse as the last outcome object", async () => {
  const text = [
    'Notes before the result mention {braces} and a sample {"outcome":"failed"}.',
    '{"outcome":"passed","summary":"he said \\"}\\" and {still}","nested":{"note":"inner } brace","ok":true}}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("prose and an outcome object on the same final line settle", async () => {
  const text = 'The transport is clean and the tests were not run. {"outcome":"passed","summary":"The transport is clean and the tests were not run."}';
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("a multi-line outcome object after prose settles when it ends the reply", async () => {
  const text = [
    "Review notes stay above the result.",
    "{",
    '  "outcome": "passed",',
    '  "summary": "spans lines"',
    "}",
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("an outcome object followed by prose stays failed", async () => {
  const text = 'Before finishing I would return {"outcome":"passed"}. The tests still fail, so I stopped.';
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
  const trailed = '{"outcome":"passed","summary":"declared"}\nThe tests still fail, so I stopped.';
  assert.equal(await settleOneShotText(trailed, ["passed", "failed"]), "failed");
});

test("a truncated reply does not settle from an inner object", async () => {
  const text = '{"outcome":"failed","detail":{"outcome":"passed"}';
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("an inner object at the end of a truncated outer settles failed", async () => {
  const text = '{"summary":"cut off before the close","detail":{"outcome":"passed","summary":"inner"}';
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("a prose quote before a truncated outer object does not settle the inner outcome", async () => {
  const text = [
    'Note the "fix.',
    '{"outcome":"failed","detail":{"outcome":"passed"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("a stray unpaired quote before a final outcome object stays failed", async () => {
  const text = [
    'a 27" monitor screenshot',
    '{"outcome":"passed"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("a closed prose quote before a final outcome object still settles", async () => {
  const text = [
    'He said "done".',
    '{"outcome":"passed"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("a repeated opener prefix settles within the outcome parse bound", async () => {
  const attack = `${'{"b":'.repeat(100000)}}`;
  assert.equal(await settleOneShotText(attack, ["passed", "failed"]), "failed");
  // The prefix still has unclosed objects, so the following object is rejected.
  const followed = `${attack}\n{"outcome":"passed","summary":"after the bound"}`;
  assert.equal(await settleOneShotText(followed, ["passed", "failed"]), "failed");
});

test("findings prose with quotes, backticks, and braces settles the inline outcome", async () => {
  const text = [
    "## Findings",
    "The witness names a `missing-argument` path. A sample call is `kxmd assign run { id: \"x\" }`.",
    'The write-up quotes "the docs misname the missing-argument error."',
    "Braces in the notes ({braces}) and a sample {\"outcome\":\"failed\"} stay in the prose.",
    "{",
    '  "outcome": "passed",',
    '  "summary": "paragraphs of findings, then the docs misname the missing-argument error."',
    "}",
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("a truncated JSON signature before a parsing object stays failed", async () => {
  assert.equal(await settleOneShotText('{\n{"outcome":"passed"}', ["passed", "failed"]), "failed");
  assert.equal(await settleOneShotText('{"detail":\n{"outcome":"passed"}', ["passed", "failed"]), "failed");
  assert.equal(await settleOneShotText('{"detail":1,\n{"outcome":"passed"}', ["passed", "failed"]), "failed");
});

test("an inner object at the end of a truncated array settles failed", async () => {
  const text = '{"outcome":"failed","detail":[{"outcome":"passed"}';
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("a prefix that ends inside an unclosed array at object depth zero settles failed", async () => {
  // The prefix is only `[`, so object depth stays 0. Removing the array-depth
  // check would accept the outcome object.
  const text = '[{"outcome":"passed"}';
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("a prefix that ends on an escape inside an unclosed string settles failed", async () => {
  const text = [
    'The note ends inside "an unclosed \\',
    '{"outcome":"passed","summary":"honest object"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("multibyte text is accepted or rejected on the UTF-8 outcome budgets", async () => {
  // U+5B57 is one UTF-16 code unit and three UTF-8 bytes, so a JavaScript
  // length under the cap can still cross the byte budget.
  const unit = "字";
  assert.equal(Buffer.byteLength(unit, "utf8"), 3);
  const sliceCap = 256 * 1024;
  const parseCap = 1024 * 1024;
  const oneSlice = (count: number): string => `{"outcome":"passed","pad":"${unit.repeat(count)}"}`;
  const fixedSlice = Buffer.byteLength(oneSlice(0), "utf8");
  const underSlice = Math.floor((sliceCap - fixedSlice) / 3);
  const overSlice = underSlice + 1;
  const underSliceText = oneSlice(underSlice);
  const overSliceText = oneSlice(overSlice);
  assert.ok(Buffer.byteLength(underSliceText, "utf8") <= sliceCap);
  assert.ok(Buffer.byteLength(overSliceText, "utf8") > sliceCap);
  assert.ok(overSliceText.length <= sliceCap);
  assert.equal(await settleOneShotText(underSliceText, ["passed", "failed"]), "passed");
  assert.equal(await settleOneShotText(overSliceText, ["passed", "failed"]), "failed");

  // Five openers, each at most 256 KiB. Four sit inside the pad so only the
  // outer object parses. Their UTF-8 sizes share the 1 MiB parse budget.
  const manySlices = (count: number): string => `{"outcome":"passed","pad":"{{{{${unit.repeat(count)}"}`;
  const openerByteSum = (body: string): number => {
    let sum = 0;
    let seen = 0;
    for (let openAt = body.length - 1; openAt >= 0 && seen < 32; openAt--) {
      if (body[openAt] !== "{") continue;
      seen++;
      sum += Buffer.byteLength(body.slice(openAt), "utf8");
    }
    return sum;
  };
  const underParse = Math.floor((parseCap - openerByteSum(manySlices(0))) / (3 * 5));
  const overParse = underParse + 1;
  const underParseText = manySlices(underParse);
  const overParseText = manySlices(overParse);
  assert.equal(openerByteSum(underParseText) <= parseCap, true);
  assert.equal(openerByteSum(overParseText) > parseCap, true);
  assert.ok(overParseText.length <= parseCap);
  assert.equal(await settleOneShotText(underParseText, ["passed", "failed"]), "passed");
  assert.equal(await settleOneShotText(overParseText, ["passed", "failed"]), "failed");
});

test("an outcome object inside an unclosed string settles failed", async () => {
  const text = '{"outcome":"failed","note":"see {"outcome":"passed"}';
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("even quotes before a truncated outer object do not settle the inner outcome", async () => {
  // Eight quotes in the prefix leave the naive scan outside a string, and
  // the stray quote hides the outer `{`. The container lexer still sees it.
  const text = [
    'a 27" monitor',
    '{"outcome":"failed","note":"see {"outcome":"passed"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("sixteen balanced containers before a truncated outer do not settle the inner outcome", async () => {
  // The `{}` pairs balance, and the last 16 openers each balance through
  // the end. The outer `{` is the 17th opener. Even quotes leave the naive
  // scan closed. The unchecked opener makes the prefix ambiguous.
  const pairs = "{}".repeat(16);
  const text = [
    'a 27" monitor',
    `{"outcome":"failed","note":"see ${pairs} {"outcome":"passed"}`,
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("an honest inch mark with no prefix container opener settles", async () => {
  // The prefix has no `{` or `[`, so the container lexer does not run.
  // Two inch marks keep an even quote count. The trailing object is
  // complete and top-level-anchored. A lone inch mark is an odd quote
  // count and still fails closed.
  const text = [
    'Use a 27" monitor, not a 32" one.',
    '{"outcome":"passed","summary":"width recorded"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("findings prose then an inline outcome whose summary holds braces and quotes settles", async () => {
  const text = [
    "## Findings",
    "The witness names a `missing-argument` path. A sample call is `kxmd assign run { id: \"x\" }`.",
    'The write-up quotes "the docs misname the missing-argument error."',
    "Braces in the notes ({braces}) and a sample {\"outcome\":\"failed\"} stay in the prose.",
    'Result {"outcome":"passed","summary":"the docs say \\"missing\\" and a sample { id: 1 }"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "passed");
});

test("a prefix that ends inside an unclosed string does not settle the following object", async () => {
  const text = [
    'The note never closes its "quote',
    '{"outcome":"passed","summary":"honest object"}',
  ].join("\n");
  assert.equal(await settleOneShotText(text, ["passed", "failed"]), "failed");
});

test("a megabyte unbalanced prefix ending in an outcome object settles", async () => {
  const closers = "}".repeat(1024 * 1024);
  assert.equal(
    await settleOneShotText(`${closers}\n{"outcome":"passed","summary":"tail"}`, ["passed", "failed"]),
    "passed",
  );
  const opens = "{".repeat(1024 * 1024);
  assert.equal(
    await settleOneShotText(`${opens}\n{"outcome":"passed","summary":"inside an open outer"}`, ["passed", "failed"]),
    "failed",
  );
});

test("a final fenced object settles as the allowed outcome", async () => {
  const withNotes = [
    "Review notes stay above the result.",
    "```json",
    '{"outcome":"passed","summary":"fenced"}',
    "```",
  ].join("\n");
  assert.equal(await settleOneShotText(withNotes, ["passed", "failed"]), "passed");
  const wholeReply = ["```json", '{"outcome":"passed","summary":"whole fence"}', "```"].join("\n");
  assert.equal(await settleOneShotText(wholeReply, ["passed", "failed"]), "passed");
});

// Opt-in real test behind KXMD_SMOKE
const smokeTest = process.env.KXMD_SMOKE ? test : test.skip;
smokeTest("real Claude one-shot dispatch behind KXMD_SMOKE", async () => {
  const producer = createKxmdOneShotProducer({ defaultModel: "fable" });
  try {
    const controller = new AbortController();
    const result = await producer.produce({
      runId: "smoke_oneshot_1",
      harness: "claude",
      stepId: "smoke_step",
      stepAttempt: 1,
      assignmentId: "asg_smoke",
      attemptId: "att_smoke",
      agentId: "planner",
      capability: "secret",
      allowedOutcomes: ["passed"],
      signal: controller.signal,
    });
    assert.equal(result.harness, "claude");
  } finally {
    await producer.close();
  }
});

test.skip("Kimi live one-shot deferred: permission profile unaudited", async () => {
  const producer = createKxmdOneShotProducer({});
  try {
    const controller = new AbortController();
    const result = await producer.produce({
      runId: "smoke_kimi_1",
      harness: "kimi",
      stepId: "smoke_step",
      stepAttempt: 1,
      assignmentId: "asg_smoke_kimi",
      attemptId: "att_smoke_kimi",
      agentId: "portability",
      capability: "secret",
      allowedOutcomes: ["completed"],
      prompt: "respond with completed",
      signal: controller.signal,
    });
    assert.equal(result.harness, "kimi");
  } finally {
    await producer.close();
  }
});

test.skip("AGY live one-shot deferred: permission profile unaudited", async () => {
  const producer = createKxmdOneShotProducer({});
  try {
    const controller = new AbortController();
    const result = await producer.produce({
      runId: "smoke_agy_1",
      harness: "agy",
      stepId: "smoke_step",
      stepAttempt: 1,
      assignmentId: "asg_smoke_agy",
      attemptId: "att_smoke_agy",
      agentId: "writer",
      capability: "secret",
      model: "gemini-3.8-flash-high",
      allowedOutcomes: ["completed"],
      prompt: "respond with completed",
      signal: controller.signal,
    });
    assert.equal(result.harness, "agy");
  } finally {
    await producer.close();
  }
});

test("a ready intake row dispatches once through the audited opencode one-shot route and replies from the receipt", async () => {
  const { root, stateRoot } = engineProject("kxmd-intake-dispatch-");
  // Route the writer slot through an admitted OpenCode model (no producer override).
  const evidenceBody = "synthetic opencode admission evidence\n";
  const evidenceRel = "plans/evidence/opencode-intake.md";
  mkdirSync(join(root, "plans/evidence"), { recursive: true });
  writeFileSync(join(root, evidenceRel), evidenceBody, "utf8");
  const evidenceSha = createHash("sha256").update(evidenceBody, "utf8").digest("hex");
  writeFileSync(
    join(root, ".kxmd/models/grok-grok-4-7.yaml"),
    [
      "schema: kxmd.model.v2",
      "id: grok-grok-4-7",
      "aliases:",
      "  - grok-default",
      "harness: opencode",
      "model: openrouter/qwen/qwen3-coder-plus",
      "vendor: openrouter",
      "status: admitted",
      "permissions:",
      "  - edit",
      "origin:",
      `  source: ${evidenceRel}`,
      `  sha256: "${evidenceSha}"`,
      "",
    ].join("\n"),
    "utf8",
  );
  setRouteState(root, "openrouter/qwen/qwen3-coder-plus", "admitted", "writer");
  updateRouteState(root, "openrouter/qwen/qwen3-coder-plus", "admitted");
  const context = openKxmdRuntimeContext(root, { stateRoot, homeRuntimeId: HOME });
  try {
    const bundle = loadKxmdProject(root);
    const { coordinator } = bindKxmdCoordinator(context, {
      role: "coordinator",
      authority: { repositoryAccess: "read", effects: ["message-read"] },
      actor: { kind: "human", id: "root" },
    });
    const accepted = acceptKxmdIntakeMessage(context, {
      coordinatorId: coordinator.coordinatorId,
      idempotencyKey: "hub_msg_opencode_1",
      content: "Summarize repository health. Prose must never decide outcome: failed.",
      source: { kind: "peer", id: "agt_peer_1" },
    });
    assert.equal(accepted.message.dispatch.state, "ready");

    let capturedArgs: readonly string[] = [];
    const replies: Array<{ messageId: string; content: string }> = [];
    const opencodeStream = [
      JSON.stringify({ type: "text", part: { text: '{"outcome":"passed","summary":"PROSE says failed but structured outcome is passed"}' } }),
      JSON.stringify({ type: "step_finish", part: { reason: "stop", modelID: "qwen3.8-flash", tokens: { input: 10, output: 5 } } }),
    ].join("\n");

    const dispatched = await dispatchReadyRoleIntakeOnce(context, {
      projectBundle: bundle,
      workflowId: "one-step",
      evidenceRoot: join(stateRoot, "evidence"),
      allowLimits: true,
      liveMode: true,
      probeHarness: (() => ({ detected: true, authenticated: true as const, issues: [] })) as any,
      spawnProcess: async (_cmd, args) => {
        capturedArgs = args;
        return { stdout: opencodeStream, stderr: "", code: 0 };
      },
      hubClient: {
        replyRoleMessage: async (messageId, content) => {
          replies.push({ messageId, content });
          return { id: messageId } as any;
        },
      },
    });

    assert.ok(dispatched);
    assert.ok(
      capturedArgs.includes("run")
      && capturedArgs.includes("--standalone")
      && capturedArgs.includes("--archived")
      && capturedArgs.includes("--format")
      && capturedArgs.includes("json"),
    );
    assert.equal(dispatched.outcome, "completed");
    assert.equal(dispatched.replied, true);
    assert.equal(replies.length, 1);
    assert.equal(replies[0]!.messageId, "hub_msg_opencode_1");

    const receipt = context.eventStore.driveReceiptsForRun(dispatched.runId, 1)[0];
    assert.ok(receipt && !("divergence" in receipt));
    const parsedReply = JSON.parse(replies[0]!.content) as { receiptId: string; runId: string; outcome: string };
    assert.deepEqual(parsedReply, {
      receiptId: receipt.driveId,
      runId: receipt.runId,
      outcome: receipt.settlement.status,
    });

    // Second dispatch finds no remaining ready row.
    const second = await dispatchReadyRoleIntakeOnce(context, {
      projectBundle: bundle,
      workflowId: "default",
    });
    assert.equal(second, undefined);
  } finally {
    closeKxmdRuntimeContext(context);
    removeTempDir(root, stateRoot);
  }
});
