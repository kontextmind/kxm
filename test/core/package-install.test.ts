import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { npmPackArtifacts } from "../../scripts/npm-pack-json.mjs";
import { hubEnvFile } from "../../plugins/kxmd/src/hub-env.ts";

function makeGitRoot(root: string): void {
  const initialized = spawnSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", root], { encoding: "utf8", windowsHide: true });
  assert.equal(initialized.status, 0, initialized.stderr);
}

function runNpm(args: string[], cwd: string) {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, "npm_execpath is required for the packed-consumer smoke");
  return spawnSync(process.execPath, [npmCli, ...args], {
    cwd,
    encoding: "utf8",
    env: process.env,
  });
}

function runOperatorBin(command: string, args: string[], cwd: string) {
  if (process.platform !== "win32") {
    return spawnSync(command, args, { cwd, encoding: "utf8" });
  }
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const commandLine = `"${[command, ...args].map(quote).join(" ")}"`;
  return spawnSync(process.env.ComSpec?.trim() || "cmd.exe", [
    "/d",
    "/s",
    "/v:off",
    "/c",
    commandLine,
  ], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
}

test("packed npm artifact runs the operator CLI and hub outside the repository", { timeout: 480_000 }, async () => {
  const realHubEnvPath = hubEnvFile(process.env);
  const realHubEnvBefore = existsSync(realHubEnvPath) ? readFileSync(realHubEnvPath, "utf8") : undefined;
  const repository = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "pi-mesh-package-install-"));
  const packDirectory = join(root, "pack");
  const consumer = join(root, "consumer");
  const globalPrefix = join(root, "global-prefix");
  const runtime = join(root, "runtime");
  mkdirSync(packDirectory);
  mkdirSync(consumer);
  mkdirSync(globalPrefix);
  mkdirSync(runtime);

  let hub: ReturnType<typeof spawn> | undefined;
  let hubExit: Promise<number | null> | undefined;
  try {
    const packed = runNpm(["pack", "--json", "--pack-destination", packDirectory], repository);
    assert.equal(packed.status, 0, `${packed.stderr}\n${packed.stdout}`);
    const artifacts = npmPackArtifacts(packed.stdout) as Array<{ filename: string }>;
    assert.equal(artifacts.length, 1);
    const filename = artifacts[0]?.filename;
    assert.ok(filename);
    const tarball = join(packDirectory, filename);
    assert.equal(existsSync(tarball), true);

    writeFileSync(join(consumer, "package.json"), `${JSON.stringify({ private: true })}\n`, "utf8");
    const installed = runNpm([
      "install",
      "--legacy-peer-deps",
      "--no-audit",
      "--no-fund",
      tarball,
    ], consumer);
    assert.equal(installed.status, 0, `${installed.stderr}\n${installed.stdout}`);

    const packageRoot = join(consumer, "node_modules", "@kontextmind", "kxmd");
    const cli = spawnSync(process.execPath, [join(packageRoot, "scripts", "kxmd.mjs"), "hub", "help"], {
      cwd: consumer,
      encoding: "utf8",
    });
    assert.equal(cli.status, 0, `${cli.stderr}\n${cli.stdout}`);
    assert.match(cli.stdout, /Usage: kxmd hub/);
    assert.doesNotMatch(cli.stderr, /ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/);

    const installedBin = runNpm(["exec", "--offline", "--", "kxmd", "hub", "help"], consumer);
    assert.equal(installedBin.status, 0, `${installedBin.stderr}\n${installedBin.stdout}`);
    assert.match(installedBin.stdout, /Usage: kxmd hub/);

    writeFileSync(join(consumer, "import-seams.mjs"), `${[
      "const core = await import('@kontextmind/kxmd/core');",
      "const runtime = await import('@kontextmind/kxmd/runtime');",
      "const client = await import('@kontextmind/kxmd/client');",
      "if (typeof core.redactSecrets !== 'function') throw new Error('missing redactSecrets');",
      "if (typeof runtime.kxmdRuntimePaths !== 'function') throw new Error('missing kxmdRuntimePaths');",
      "if (typeof client.HubClient !== 'function') throw new Error('missing HubClient');",
      "const { existsSync } = await import('node:fs');",
      "const { fileURLToPath } = await import('node:url');",
      "const extensionUrl = import.meta.resolve('@kontextmind/kxmd/extension');",
      "const mcpUrl = import.meta.resolve('@kontextmind/kxmd/mcp');",
      "if (!existsSync(fileURLToPath(extensionUrl))) throw new Error('extension export did not resolve');",
      "if (!existsSync(fileURLToPath(mcpUrl))) throw new Error('mcp export did not resolve');",
    ].join("\n")}\n`);
    const librarySmoke = spawnSync(process.execPath, [join(consumer, "import-seams.mjs")], {
      cwd: consumer,
      encoding: "utf8",
    });
    assert.equal(librarySmoke.status, 0, `${librarySmoke.stderr}\n${librarySmoke.stdout}`);
    assert.doesNotMatch(librarySmoke.stderr, /ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/);

    const unknownMesh = spawnSync(process.execPath, [join(packageRoot, "scripts", "kxmd.mjs"), "mesh"], {
      cwd: consumer,
      encoding: "utf8",
    });
    assert.equal(unknownMesh.status, 2, `${unknownMesh.stderr}\n${unknownMesh.stdout}`);
    assert.match(unknownMesh.stderr, /kxmd mesh was removed/);
    assert.equal(unknownMesh.stdout, "");

    const kxmdProject = join(consumer, "kxmd-project");
    const packedState = join(consumer, "kxmd-state");
    mkdirSync(kxmdProject);
    makeGitRoot(kxmdProject);
    const kxmdInit = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"),
      "init",
      "--json",
      "--name",
      "Packed Project",
      "--project-id",
      "prj_01JPACKEDPROJECT00000000000",
    ], { cwd: kxmdProject, encoding: "utf8", env: { ...process.env, KXMD_STATE_HOME: packedState } });
    assert.equal(kxmdInit.status, 0, `${kxmdInit.stderr}\n${kxmdInit.stdout}`);
    const kxmdPayload = JSON.parse(kxmdInit.stdout) as { action: string; configRevision: string };
    assert.equal(kxmdPayload.action, "created");
    assert.match(kxmdPayload.configRevision, /^sha256:[a-f0-9]{64}$/);
    const packedProjectFile = join(kxmdProject, ".kxmd", "project.yaml");
    assert.equal(existsSync(packedProjectFile), true);
    assert.equal(existsSync(join(kxmdProject, ".kxmd", "template-provenance.yaml")), true);
    assert.equal(existsSync(join(packageRoot, "schemas", "project.schema.json")), true);
    assert.equal(existsSync(join(packageRoot, "schemas", "template-provenance.schema.json")), true);
    assert.equal(existsSync(join(packageRoot, "schemas", "init-operation.schema.json")), true);

    const unsupportedWorkspace = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "--workspace", join(kxmdProject, "wrong"), "init", "--json",
    ], { cwd: kxmdProject, encoding: "utf8" });
    assert.equal(unsupportedWorkspace.status, 2, `${unsupportedWorkspace.stderr}\n${unsupportedWorkspace.stdout}`);
    assert.match(unsupportedWorkspace.stderr, /workspace_option_unsupported/);

    const packedProjectYaml = readFileSync(packedProjectFile, "utf8");
    writeFileSync(packedProjectFile, packedProjectYaml.replace("pathHint: .", "pathHint: COM¹"));
    const invalidPortablePath = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "init", "--json",
    ], { cwd: kxmdProject, encoding: "utf8" });
    assert.equal(invalidPortablePath.status, 1, `${invalidPortablePath.stderr}\n${invalidPortablePath.stdout}`);
    assert.match(invalidPortablePath.stderr, /schema_pattern/);
    writeFileSync(packedProjectFile, packedProjectYaml);

    const invalidDryRun = join(consumer, "invalid-kxmd-project");
    mkdirSync(invalidDryRun);
    makeGitRoot(invalidDryRun);
    const invalidProvisioning = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "init", "--json", "--dry-run", "--project-id", "invalid",
    ], { cwd: invalidDryRun, encoding: "utf8" });
    assert.equal(invalidProvisioning.status, 1, `${invalidProvisioning.stderr}\n${invalidProvisioning.stdout}`);
    assert.match(invalidProvisioning.stderr, /project_id_invalid/);

    const packedMember = join(consumer, "packed-api");
    mkdirSync(packedMember);
    makeGitRoot(packedMember);
    mkdirSync(join(packedMember, ".kxmd", "repo"), { recursive: true });
    writeFileSync(join(packedMember, ".kxmd", "repo", "repo.yaml"), [
      "schema: kxmd.repository.v1",
      "projectId: prj_01JPACKEDPROJECT00000000000",
      "repositoryId: api",
      "defaultAccess: write",
      "",
    ].join("\n"));
    const joinProjectYaml = packedProjectYaml.replace(
      "    pathHint: .\n",
      "    pathHint: .\n  - id: api\n    role: member\n    required: true\n",
    );
    writeFileSync(packedProjectFile, joinProjectYaml);
    const joinEnvironment = { ...process.env, KXMD_STATE_HOME: packedState };
    const packedJoin = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "init", "--json", "--repository", `api=${packedMember}`,
    ], { cwd: kxmdProject, encoding: "utf8", env: joinEnvironment });
    assert.equal(packedJoin.status, 0, `${packedJoin.stderr}\n${packedJoin.stdout}`);
    const packedJoinPayload = JSON.parse(packedJoin.stdout) as { action: string; localBindingFile: string };
    assert.equal(packedJoinPayload.action, "joined");
    assert.match(packedJoinPayload.localBindingFile, /repository-bindings\.json$/);
    const packedProjectStateDirs = readdirSync(join(packedState, "projects"));
    assert.equal(packedProjectStateDirs.length, 1);
    assert.equal(existsSync(join(packedState, "projects", packedProjectStateDirs[0]!, "repository-bindings.json")), true);
    assert.equal(readFileSync(packedProjectFile, "utf8"), joinProjectYaml);
    const packedJoinRepeated = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "init", "--json",
    ], { cwd: kxmdProject, encoding: "utf8", env: joinEnvironment });
    assert.equal(packedJoinRepeated.status, 0, `${packedJoinRepeated.stderr}\n${packedJoinRepeated.stdout}`);
    assert.match(packedJoinRepeated.stdout, /"action":"validated"/);

    // Packed consumer: a natively initialised project that carries the writer agent and
    // the `fix` workflow the trust and run-lifecycle sections below exercise. This block
    // used to build the same tree through `kxmd migrate plan/apply/verify`; that legacy
    // conversion path was deleted under the single-operator decision, so the fixture is
    // authored directly and the downstream coverage is unchanged.
    const nativeConsumer = join(consumer, "native-project");
    mkdirSync(nativeConsumer);
    makeGitRoot(nativeConsumer);
    const nativeInit = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "init", "--json",
      "--name", "Native Project", "--project-id", "prj_01JNATIVEPROJECT0000000000",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment });
    assert.equal(nativeInit.status, 0, `${nativeInit.stderr}\n${nativeInit.stdout}`);
    const agentDir = join(nativeConsumer, ".kxmd", "agents");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "writer.yaml"), [
      "schema: kxmd.agent.v1",
      "purpose: Writes and verifies the change.",
      "tools:",
      "  preset: workspace-writer",
      "defaultRepositoryAccess: write",
      "network: provider-only",
      "resultSchema: kxmd.assignment-result.v1",
      "",
    ].join("\n"));
    const workflowDir = join(nativeConsumer, ".kxmd", "workflows");
    mkdirSync(workflowDir, { recursive: true });
    writeFileSync(join(workflowDir, "fix.yaml"), [
      "schema: kxmd.workflow.v1",
      "description: Plan, implement, and verify one bounded change.",
      "coordinator: writer",
      "limits:",
      "  maxTransitions: 4",
      "steps:",
      "  - id: plan",
      "    kind: agent",
      "    agent: writer",
      "    maxAttempts: 1",
      "    timeoutMs: 1200000",
      "    requiredEvidence:",
      "      - key: plan",
      "        kind: artifact",
      "    on:",
      "      passed:",
      "        target: $terminal",
      "        terminalStatus: completed",
      "      blocked:",
      "        target: $terminal",
      "        terminalStatus: failed",
      "",
    ].join("\n"));
    // Re-running init loads the whole bundle: it is the check that the fixture above is
    // a valid project, so a broken agent/workflow file cannot slip through silently.
    const nativeValidated = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "init", "--json",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment });
    assert.equal(nativeValidated.status, 0, `${nativeValidated.stderr}\n${nativeValidated.stdout}`);
    assert.match(nativeValidated.stdout, /"action":"validated"/);

    // Packed consumer: trust diff/check against HEAD on the migrated project.
    // Commit the native tree first so HEAD is a loadable KXMD base, then
    // expand a permission and observe the check fail until committed.
    spawnSync("git", ["-C", nativeConsumer, "add", "-A"], { windowsHide: true });
    const nativeCommit = spawnSync("git", ["-C", nativeConsumer, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "initialise"], { windowsHide: true });
    assert.equal(nativeCommit.status, 0, nativeCommit.stderr as unknown as string);
    const trustClean = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "trust", "check", "--json",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment });
    assert.equal(trustClean.status, 0, `${trustClean.stderr}\n${trustClean.stdout}`);
    assert.match(trustClean.stdout, /"requiresReview":false/);
    const trustAgentFile = join(nativeConsumer, ".kxmd", "agents", "writer.yaml");
    writeFileSync(trustAgentFile, readFileSync(trustAgentFile, "utf8").replace("network: provider-only", "network: host"), "utf8");
    const trustExpanded = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "trust", "check", "--json",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment });
    assert.equal(trustExpanded.status, 1, `${trustExpanded.stderr}\n${trustExpanded.stdout}`);
    assert.match(trustExpanded.stderr, /"requiresReview":true/);
    spawnSync("git", ["-C", nativeConsumer, "add", "-A"], { windowsHide: true });
    const trustCommit = spawnSync("git", ["-C", nativeConsumer, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "grant host network"], { windowsHide: true });
    assert.equal(trustCommit.status, 0, trustCommit.stderr as unknown as string);
    const trustCommitted = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "trust", "check", "--json",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment });
    assert.equal(trustCommitted.status, 0, `${trustCommitted.stderr}\n${trustCommitted.stdout}`);
    assert.match(trustCommitted.stdout, /"requiresReview":false/);
    assert.equal(existsSync(join(packageRoot, "schemas", "permission-diff.schema.json")), true);

    // Packed consumer: KXMD run lifecycle with an auto-started supervisor.
    const packedRun = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "run", "fix", "--json", "smoke the runtime",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment, timeout: 120_000 });
    assert.equal(packedRun.status, 0, `${packedRun.stderr}\n${packedRun.stdout}`);
    const packedRunPayload = JSON.parse(packedRun.stdout) as { run: { runId: string; status: string }; supervisor: { started: boolean } };
    assert.equal(packedRunPayload.run.status, "created");
    assert.equal(packedRunPayload.supervisor.started, true);
    assert(!packedRun.stdout.includes("smoke the runtime"), "prompt content never appears in output");
    const packedRunsList = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "runs", "list", "--json",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment, timeout: 60_000 });
    assert.equal(packedRunsList.status, 0, `${packedRunsList.stderr}\n${packedRunsList.stdout}`);
    assert.match(packedRunsList.stdout, new RegExp(packedRunPayload.run.runId));
    const packedCancel = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "runs", "cancel", packedRunPayload.run.runId, "--json",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment, timeout: 60_000 });
    assert.equal(packedCancel.status, 0, `${packedCancel.stderr}\n${packedCancel.stdout}`);
    assert.match(packedCancel.stdout, /"status":"cancelled"/);
    const packedStop = spawnSync(process.execPath, [
      join(packageRoot, "scripts", "kxmd.mjs"), "runtime", "stop", "--json",
    ], { cwd: nativeConsumer, encoding: "utf8", env: joinEnvironment, timeout: 60_000 });
    assert.equal(packedStop.status, 0, `${packedStop.stderr}\n${packedStop.stdout}`);
    assert.equal(existsSync(join(packageRoot, "plugins", "kxmd", "dist", "runtime-supervisor.js")), true);

    const globalInstall = runNpm([
      "install",
      "--global",
      "--omit=peer",
      "--no-audit",
      "--no-fund",
      "--prefix",
      globalPrefix,
      tarball,
    ], consumer);
    assert.equal(globalInstall.status, 0, `${globalInstall.stderr}\n${globalInstall.stdout}`);
    const operatorBin = process.platform === "win32"
      ? join(globalPrefix, "kxmd.cmd")
      : join(globalPrefix, "bin", "kxmd");
    assert.equal(existsSync(operatorBin), true);
    const globalCli = runOperatorBin(operatorBin, ["hub", "help"], consumer);
    assert.equal(globalCli.status, 0, `${globalCli.stderr}\n${globalCli.stdout}`);
    assert.match(globalCli.stdout, /Usage: kxmd hub/);

    const environment = { ...process.env };
    for (const key of [
      "KXMD_WORKSPACE_DIR",
      "KXMD_CONFIG_DIR",
      "KXMD_LOGS_DIR",
      "KXMD_ASSETS_DIR",
      "KXMD_STATE_DIR",
      "KXMD_DATA_PATH",
      "KXMD_LOG_PATH",
      "KXMD_WEBHOOK_WORKFLOWS",
      "KXMD_WEBHOOK_WORKFLOWS_FILE",
    ]) delete environment[key];
    Object.assign(environment, {
      KXMD_HOST: "127.0.0.1",
      KXMD_PORT: "0",
      KXMD_AUTH_TOKEN: "packed-consumer-test-token",
      // Isolate user state so the wrapper never persists this fixture token
      // into the developer's real hub-env.json.
      KXMD_STATE_HOME: packedState,
    });
    hub = spawn(process.execPath, [join(packageRoot, "scripts", "kxmd-hub.mjs")], {
      cwd: runtime,
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    hub.stdout!.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    hub.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    hubExit = new Promise((resolveExit) => hub!.once("exit", resolveExit));
    const url = await new Promise<string>((resolveUrl, reject) => {
      const timeout = setTimeout(() => reject(new Error(`packed hub did not start: ${stdout}\n${stderr}`)), 10_000);
      const inspect = () => {
        const match = stdout.match(/kxmd hub listening at (http:\/\/[^;]+);/);
        if (!match) return;
        clearTimeout(timeout);
        resolveUrl(match[1]!);
      };
      hub!.stdout!.on("data", inspect);
      hub!.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`packed hub exited before startup with ${code}: ${stderr}`));
      });
    });
    assert.equal((await fetch(`${url}/ready`)).status, 200);
    assert.equal(
      existsSync(realHubEnvPath) ? readFileSync(realHubEnvPath, "utf8") : undefined,
      realHubEnvBefore,
      "packed consumer must not write the developer's persisted hub env",
    );
    const stateDirectory = join(runtime, ".kxmd", "state");
    const record = JSON.parse(readFileSync(join(stateDirectory, "hub.pid"), "utf8")) as { startedAt: string };
    writeFileSync(join(stateDirectory, "hub.stop"), JSON.stringify({
      startedAt: record.startedAt,
      requestedAt: new Date().toISOString(),
    }));
    assert.equal(await hubExit, 0);
    assert.equal(stderr, "");
    assert.match(readFileSync(join(runtime, ".kxmd", "logs", "kxmd-hub.jsonl"), "utf8"), /"event":"hub_stopping"/);
  } finally {
    if (hub?.exitCode === null) hub.kill("SIGKILL");
    if (hubExit) await hubExit;
    rmSync(root, { recursive: true, force: true });
  }
});
