/**
 * KontextMind (KXMD) CLI Program and Entrypoint.
 *
 * Provides Commander command definitions and argument routing for:
 * - Workflow modes & context explain (`kxmd explain`)
 * - Multiplexed remote SSH operations (`kxmd ssh`)
 * - Role & workflow governance (`kxmd role`, `kxmd workflow`, `kxmd gate`, `kxmd signal`)
 * - Task & goal management (`kxmd goal`, `kxmd task`, `kxmd suggest`, `kxmd studio`)
 * - Knowledge, skills, and memory (`kxmd context`, `kxmd skills`, `kxmd memory`)
 * - KXMD runtime & initialization (`kxmd init`, `kxmd trust`, `kxmd run`, `kxmd harness`)
 * - Hub, workers, and dashboard (`kxmd hub`, `kxmd worker`, `kxmd dash`, `kxmd session`, `kxmd auth`)
 * - System, update, and configuration (`kxmd update`, `kxmd config`, `kxmd completion`, `kxmd improve`)
 */

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, CommanderError } from "commander";
import { readInstalledKxmdVersion } from "./kxmd-update.ts";
import { findKxmdRepoRoot } from "./repo-root.ts";
import { HubClient, HubHttpError } from "./client.ts";
import { AgentProjectTokenMissingError, resolveAgentHubAuthToken } from "./hub-env.ts";
import { CloudTokenError } from "./hub-binding.ts";
import { KxmdHubConfigError } from "./config.ts";
import { resolveProjectIdentity } from "./hub-identity.ts";
import {
  AGENT_COMMANDS_MAP,
  enforceToolPolicy,
} from "./commands.ts";
import { discoverKxmdProjectRoot } from "./project-config.ts";
import {
  isHostedRemoteInvocation,
  parseWorkspaceFlag,
  runHostedRemoteCommand,
} from "./cli/remote-commands.ts";
import { JOURNAL_CATEGORIES } from "./workflow.ts";
import { ensureKxmdSupervisor, kxmdRuntimeRequest } from "./runtime-supervisor.ts";
import { projectRuntimeOwnsRun } from "./runtime-store.ts";
import {
  getOrCreateBrowserBridgeToken,
  resolveBrowserBridgePort,
  resolveBrowserBridgeTokenPath,
  resolveBrowserExtensionDir,
  resolveDefaultBrowserBridgeSocketPath,
} from "./browser-bridge.ts";
import {
  discoverLegacyRoots,
  isKxmdV2HomeActive,
  LEGACY_MIGRATION_META_KEY,
  migrateLegacyStateToKxmdHome,
  resolveBaseHome,
  resolveKxmdLayout,
  ensureKxmdLayoutDirs,
  type LegacyMigrationReceipt,
} from "./state-paths.ts";
import { readWorkspaceUid } from "./workspace-uid.ts";
import { openReadOnlyDatabase } from "./sqlite.ts";
import {
  bridgeNativeStdioToSocket,
  buildNativeMessagingManifest,
  installNativeMessagingHost,
  NATIVE_HOST_NAME,
  resolveNativeMessagingManifestPaths,
  writeNativeHostShim,
} from "./native-bridge.ts";

// Submodule imports
import {
  CLI_RESULT_SCHEMA,
  print,
  printUnredacted,
  refuseDryRun,
  runtimeFrom,
  redactConfiguredValues,
  type CliContext,
  type CliIo,
  type CliSpawnResult,
  type Runtime,
} from "./cli/types.ts";

import {
  cmdRoleList,
  cmdRoleGet,
  cmdRoleAdd,
  cmdRoleRemove,
  cmdRoleModify,

  cmdRoleResume,
} from "./cli/roles.ts";

import {
  cmdWorkflowDefinitions,
  cmdWorkflowAdd,
  cmdWorkflowRemove,
  cmdWorkflowModify,
  cmdWorkflowStart,
  cmdWorkflowDegrade,
  cmdWorkflowInspect,
  cmdSignal,
  cmdGithubWatch,
  cmdRetrospectiveExport,
} from "./cli/workflows.ts";

import {
  cmdSuggest,
  cmdGoalCreate,
  cmdGoalList,
  cmdTaskCreate,
  cmdTaskList,
  cmdTaskGet,
  cmdTaskRun,
  cmdTaskSync,
  cmdStudioLayout,
  cmdStudioServe,
} from "./cli/tasks.ts";

import {
  hubContextPost,
  cmdContextGet,
  cmdContextRecall,
  cmdContextState,
  cmdContextEpisode,
  cmdContextPromote,
  cmdContextExplain,
  cmdContextWikiCompile,
  cmdContextWikiLint,
  cmdSkillsCreate,
  cmdSkillsEvaluate,
  cmdSkillsPromote,
  cmdSkillsReject,
  cmdSkillsList,
  cmdSkillsVerify,
  cmdMemoryBrief,
  cmdMemoryNote,
  cmdMemorySync,
} from "./cli/context-skills.ts";

import {
  cmdKxmdInit,
cmdBackup,
  cmdRestore,
  cmdKxmdTrust,
  cmdKxmdRunStatus,
  cmdKxmdRunDrive,
  cmdKxmdRunReceipt,
  cmdKxmdRunCancel,
  cmdKxmdRunList,
  cmdTenantStatus,
  cmdHarnessList,
  cmdRouteChange,
  cmdModelsScreen,
  cmdRouteList,
  cmdVisionAssert,
  cmdRouteCount,
  cmdRouteCheck,
  cmdModelInventoryRefresh,
  cmdKxmdRuntime,
} from "./cli/project.ts";

import { cmdPluginInstall } from "./cli/plugins.ts";
import { cmdSkillsAudit } from "./cli/skills-audit.ts";
import { cmdDocsBuild, cmdDocsServe } from "./cli/docs.ts";

import {
  applyLane,
  cmdKxmdRunCli,
  cmdLaneCreate,
  cmdLaneDrop,
  cmdLaneList,
  cmdLaneRun,
  cmdLaneStatus,
} from "./cli/lanes.ts";

import { cmdLand } from "./cli/land.ts";
import { cmdSuperviseRecord, cmdSuperviseStatus, cmdSuperviseTick } from "./cli/supervise.ts";
import { cmdAssign } from "./cli/assign.ts";

import {
  cmdStatus,
  cmdDash,
  cmdHub,
  cmdHubBind,
  cmdHubUnbind,
  cmdWorker,
  cmdStop,
  cmdSessionStatus,
  cmdAuthToken,
  cmdSessionBrief,
  cmdSessionStart,
} from "./cli/hub.ts";

import {
  cmdBareOnboard,
  cmdDoctor,
  cmdExplain,
  cmdSshInfo,
  cmdSshRun,
  cmdSshFile,
  cmdSshClose,
  cmdUpdate,
  cmdValidate,
  cmdArtifactsExist,
  cmdImprove,
  cmdConfigGet,
  cmdConfigSet,
  cmdConfigEdit,
  cmdConfigList,
  cmdCompletion,
  cmdCompletionInstall,
  cmdPricesAcknowledge,
  cmdRoutingReport,
  cmdRoutingBenchmark,
  maybeOfferCompletionInstall,
  maybeOfferGuideSetup,
} from "./cli/system.ts";

// Re-export public API types and functions
export type { CliIo, CliSpawnResult };
export { hubContextPost };

const CLI_NAME = "kxmd";

const USAGE_ERROR_CODES = new Set([
  "commander.help",
  "commander.helpDisplayed",
  "commander.unknownCommand",
  "commander.unknownOption",
  "commander.missingArgument",
  "commander.missingMandatoryOptionValue",
  "commander.invalidArgument",
  "commander.excessArguments",
  "commander.variadicArgNotLast",
  "commander.invalidOptionArgument",
  "commander.optionMissingArgument",
]);

/**
 * Every command that answers `--dry-run` without changing anything: it only
 * reads, or it prints the plan (`dryRun: true` plus `planned`) and stops.
 * A command missing from this set is refused under `--dry-run` with
 * `dry_run_unsupported` before its action runs, so a new command that forgets
 * to check the flag fails closed instead of mutating. Keyed by command path.
 */
const DRY_RUN_COMMANDS: ReadonlySet<string> = new Set([
  "init", "backup", "restore", "run", "doctor", "explain", "suggest", "update", "dash", "completion", "completion install",
  "lane create", "lane list", "lane status", "lane drop", "lane run",
  "land",
  "assign run", "assign witness", "assign plan-current", "assign attribute",
  "assign observe-cost", "assign accept", "assign change-report",
  "plugin install", "plugin",
  "runs status", "runs drive", "runs receipt", "runs cancel", "runs list",
  "tenant status", "models inventory-refresh", "harness list", "auth token",
  "routes list", "routes count", "routes admit", "routes disable",
  "runtime start", "runtime status", "runtime sync-retry", "runtime stop",
  "trust diff", "trust check", "agent worker",
  "session status", "session brief", "session token", "session start", "session stop",
  "peer list", "peer send", "peer get", "peer await", "peer cancel", "peer fanout", "peer inbox", "peer reply",
  "workflow list", "workflow get", "workflow checkpoint", "workflow record", "workflow wait", "workflow signal",
  "workflow start", "workflow export", "workflow definitions", "workflow add", "workflow remove", "workflow modify",
  "role list", "role get", "role add", "role remove", "role modify", "role resume",
  "gate validate", "gate artifacts-exist", "gate degrade", "gate signal", "gate github watch",
  "improve report",
  "context get", "context recall", "context state", "context episode", "context promote", "context explain",
  "context wiki-compile", "context wiki-lint",
  "skills create", "skills evaluate", "skills promote", "skills reject", "skills list", "skills verify", "skills audit",
  "memory brief", "memory note", "memory sync",
  "routing report", "routing benchmark",
  "ssh info", "ssh run", "ssh file", "ssh close",
  "hub view", "hub start", "hub stop", "hub bind", "hub unbind",
  "config get", "config set", "config edit", "config list",
  "goal create", "goal list",
  "task create", "task list", "task get", "task run", "task sync",
  "studio layout", "studio serve",
  "docs build", "docs serve",
  "state status", "state migrate", "browser install-native-host",
  "supervise status", "supervise tick", "supervise record",
]);

class DryRunRefused extends Error {
  readonly code: number;
  constructor(code: number) {
    super("dry_run_unsupported");
    this.code = code;
  }
}

function commandPath(command: Command): string {
  const names: string[] = [];
  for (let current: Command | null = command; current?.parent; current = current.parent) names.unshift(current.name());
  return names.join(" ");
}

function addGlobalOptions(command: Command): Command {
  return command
    .option("--json", "Print machine-readable JSON")
    .option("--dry-run", "Plan without making changes")
    .option("--workspace <dir>", "Workspace directory");
}

async function ensureCliClient(runtime: Runtime): Promise<HubClient> {
  const serverUrl = runtime.serverUrl;
  const identity = resolveProjectIdentity(runtime.cwd, runtime.env);
  const project = identity.project;
  const name = runtime.env.KXMD_AGENT_NAME?.trim() || `cli-${process.pid}`;
  const purpose = runtime.env.KXMD_AGENT_PURPOSE?.trim() || "CLI agent client";
  // These commands act as a peer agent, so they take the agent credential: never the
  // persisted admin token, which the hub accepts for any project without its own token.
  const authToken = resolveAgentHubAuthToken(runtime.env, project, runtime.cwd);
  if (!authToken) throw new AgentProjectTokenMissingError(identity);
  const client = new HubClient({
    serverUrl,
    name,
    project,
    purpose,
    fetchImpl: runtime.fetchImpl,
    authToken,
  });
  await client.start(() => {});
  return client;
}

function parseJsonOption(val: unknown): unknown {
  if (typeof val === "string") {
    const trimmed = val.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return val;
      }
    }
  }
  return val;
}

async function dispatchAgentCliCommand(
  runtime: Runtime,
  toolName: string,
  rawArgs: Record<string, unknown>,
): Promise<number> {
  const policy = enforceToolPolicy(toolName, runtime.env);
  if (!policy.allowed) {
    print(
      runtime.io,
      runtime.json,
      { ok: false, error: policy.error ?? "tool_policy_denied", detail: policy.detail },
      `tool_policy_denied: ${policy.detail ?? policy.error}`,
    );
    return 1;
  }

  const cmd = AGENT_COMMANDS_MAP.get(toolName);
  if (!cmd) {
    print(runtime.io, runtime.json, { ok: false, error: "unknown_command", detail: toolName }, `unknown command: ${toolName}`);
    return 2;
  }

  const explicitProject = typeof rawArgs.project === "string" ? rawArgs.project.trim() : "";
  if (explicitProject) runtime = { ...runtime, env: { ...runtime.env, KXMD_PROJECT: explicitProject } };

  let args: Record<string, unknown> = {};
  if (typeof rawArgs.payload === "string" && rawArgs.payload.trim()) {
    try {
      const parsed = JSON.parse(rawArgs.payload.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        args = { ...parsed };
      }
    } catch {
      print(runtime.io, runtime.json, { ok: false, error: "invalid_payload", detail: "failed to parse --payload JSON" }, "invalid payload JSON");
      return 2;
    }
  }

  for (const [key, val] of Object.entries(rawArgs)) {
    if (val !== undefined && key !== "payload" && key !== "project") {
      if (key === "timeoutMs" || key === "ttlMs" || key === "attempt") {
        args[key] = Number(val);
      } else if (key === "targets" && typeof val === "string") {
        args[key] = val.split(",").map((s) => s.trim()).filter(Boolean);
      } else {
        args[key] = parseJsonOption(val);
      }
    }
  }

  // A workflow wait on a run this project's Runtime owns goes to the Runtime; any other
  // run id, including a hub workflow run of the same shape, goes to the hub.
  if (toolName === "kxmd_workflow_wait") {
    const runId = typeof args.runId === "string" ? args.runId : undefined;
    const projectRoot = discoverKxmdProjectRoot(runtime.cwd);
    if (runId && projectRoot && projectRuntimeOwnsRun(projectRoot, runId, runtime.env)) {
      if (runtime.dryRun) {
        print(runtime.io, runtime.json, { ok: true, command: "workflow wait", runId, dryRun: true }, `would wait for signal on KXMD run ${runId}`);
        return 0;
      }
      try {
        const supervisor = await ensureKxmdSupervisor({ env: runtime.env });
        const result = await kxmdRuntimeRequest(
          supervisor,
          "POST",
          `/v1/runs/${encodeURIComponent(runId)}/wait?projectRoot=${encodeURIComponent(projectRoot)}`,
          args,
        );
        print(runtime.io, runtime.json, result, `waiting for signal on KXMD run ${runId}`);
        return 0;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "wait_failed";
        print(runtime.io, runtime.json, { ok: false, error: "wait_failed", detail: msg }, `KXMD wait failed: ${msg}`);
        return 1;
      }
    }
  }

  if (runtime.dryRun) {
    print(runtime.io, runtime.json, { ok: true, command: `${cmd.group} ${cmd.verb}`, dryRun: true, args }, `would execute ${cmd.group} ${cmd.verb}`);
    return 0;
  }

  let client: HubClient | undefined;
  try {
    client = await ensureCliClient(runtime);
    // A one-shot call keeps no inbox, so `peer inbox` reads this agent's open requests from
    // the hub; with a stable KXMD_AGENT_NAME those include ones queued while it was offline.
    const output = await cmd.execute(client, args, { hubInbox: true });
    const payload = (output && typeof output === "object" ? output : { result: output }) as object;
    print(runtime.io, runtime.json, payload, JSON.stringify(output, null, 2));
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof AgentProjectTokenMissingError) {
      print(
        runtime.io,
        runtime.json,
        {
          ok: false,
          error: error.code,
          project: error.project,
          projectSource: error.projectSource,
          nextAction: "configure_hub_project",
          hint: error.hint,
          detail: message,
        },
        message,
      );
      return 2;
    }
    if (error instanceof HubHttpError && error.code === "project_token_missing") {
      const identity = resolveProjectIdentity(runtime.cwd, runtime.env);
      const missing = new AgentProjectTokenMissingError(identity);
      print(
        runtime.io,
        runtime.json,
        {
          ok: false,
          error: missing.code,
          project: identity.project,
          projectSource: identity.source,
          nextAction: "configure_hub_project",
          hint: missing.hint,
          detail: missing.message,
        },
        missing.message,
      );
      return 2;
    }
    if (error instanceof CloudTokenError) {
      print(
        runtime.io,
        runtime.json,
        { ok: false, error: error.code, detail: message },
        message,
      );
      return 2;
    }
    print(runtime.io, runtime.json, { ok: false, error: "command_failed", detail: message }, `command failed: ${message}`);
    return 1;
  } finally {
    if (client) {
      try {
        await client.stop();
      } catch {
        // best effort
      }
    }
  }
}

function createProgram(ctx: CliContext, result: { code: number }, argv: readonly string[]): Command {
  const bind = (action: (runtime: Runtime, ...args: never[]) => Promise<number>) => {
    return async function commandAction(this: Command, ...args: unknown[]) {
      const command = args.at(-1) instanceof Command ? args.at(-1) as Command : this;
      result.code = await (action as (runtime: Runtime, ...rest: unknown[]) => Promise<number>)(runtimeFrom(ctx, command), ...args.slice(0, -1));
    };
  };

  const program = new Command(CLI_NAME);
  program
    .description("KXMD local-first orchestration CLI")
    .version(readInstalledKxmdVersion(findKxmdRepoRoot(import.meta.url)), "-V, --version", "Print the installed kxmd version")
    .option("--yes", "Run non-interactive first-run onboarding without prompts")
    .option("--offline", "Skip live harness auth probes during bare onboarding")
    .exitOverride()
    .configureOutput({
      writeOut: (text) => ctx.io.stdout(text),
      // Subcommands inherit this object by reference (copyInheritedSettings).
      writeErr: (text) => {
        if (hasJsonFlag(argv)) return;
        ctx.io.stderr(text);
      },
    })
    .helpCommand("help", "Show help");
  addGlobalOptions(program);
  program.hook("preAction", (_program, actionCommand) => {
    const opts = actionCommand.optsWithGlobals() as { dryRun?: boolean; json?: boolean };
    if (!opts.dryRun) return;
    const path = commandPath(actionCommand);
    if (DRY_RUN_COMMANDS.has(path)) return;
    throw new DryRunRefused(refuseDryRun(ctx.io, Boolean(opts.json), path, "this command cannot plan without making changes; rerun without --dry-run"));
  });

  program.command("init").description("Create, validate, repair, or join a KXMD project")
    .option("--json", "Print machine-readable JSON")
    .option("--dry-run", "Plan without making changes")
    .option("--name <name>", "Project display name for a new project")
    .option("--project-id <id>", "Stable project ID for controlled provisioning")
    .option("--repository <id=absolute-path>", "Bind a member repository outside Git configuration", (value, previous: string[]) => [...previous, value], [])
    .action(async function initAction(this: Command, options: { name?: string; projectId?: string; repository?: string[] }) {
      result.code = await cmdKxmdInit(runtimeFrom(ctx, this), options, {
        maybeOfferCompletionInstall,
        maybeOfferGuideSetup,
      });
    });

  addGlobalOptions(program.command("backup").description("Create a verified SQLite backup of this project's hub store and Runtime event store, with a hashed manifest"))
    .option("--out <dir>", "Directory to write backup and manifest")
    .option("--all-projects", "Also back up the shared Runtime registry and every project's event store on this machine")
    .action(async function backupAction(this: Command, options: { out?: string; allProjects?: boolean }) {
      result.code = await cmdBackup(runtimeFrom(ctx, this), options);
    });

  addGlobalOptions(program.command("restore <manifest>").description("Restore this project's SQLite stores from a verified backup manifest; refuses while the Runtime or hub is running"))
    .option("--all-projects", "Also restore the shared Runtime registry and other projects' event stores the backup holds")
    .action(async function restoreAction(this: Command, manifest: string, options: { allProjects?: boolean }) {
      result.code = await cmdRestore(runtimeFrom(ctx, this), manifest, options);
    });

  const laneCmd = addGlobalOptions(program.command("lane").description("Manage one git worktree per unit of work"));
  laneCmd.helpCommand("help", "Show lane help");
  addGlobalOptions(laneCmd.command("create").description("Create a worktree lane from a base ref (default origin/main)"))
    .argument("<unit>", "Lane unit name")
    .option("--base <ref>", "Base ref to resolve before adding the worktree (default origin/main)")
    .action(async function laneCreateAction(this: Command, unit: string, options: { base?: string }) {
      result.code = await cmdLaneCreate(runtimeFrom(ctx, this), unit, options);
    });
  addGlobalOptions(laneCmd.command("list").description("List lanes with dirty, ahead, and behind counts"))
    .action(async function laneListAction(this: Command) {
      result.code = await cmdLaneList(runtimeFrom(ctx, this));
    });
  addGlobalOptions(laneCmd.command("status").description("Show one lane and the projected status of its last run"))
    .argument("<unit>", "Lane unit name")
    .action(async function laneStatusAction(this: Command, unit: string) {
      result.code = await cmdLaneStatus(runtimeFrom(ctx, this), unit);
    });
  addGlobalOptions(laneCmd.command("drop").description("Remove a lane worktree and its record without deleting the branch"))
    .argument("<unit>", "Lane unit name")
    .option("--force", "Remove a dirty lane or one whose last run is still open")
    .action(async function laneDropAction(this: Command, unit: string, options: { force?: boolean }) {
      result.code = await cmdLaneDrop(runtimeFrom(ctx, this), unit, { force: options.force === true });
    });
  addGlobalOptions(laneCmd.command("run").description("Create the lane if needed, start a run from a brief, and drive it"))
    .argument("<unit>", "Lane unit name")
    .requiredOption("--brief <file>", "Read the run prompt from a file")
    .option("--workflow <id>", "Workflow id (default: the project default)")
    .option("--base <ref>", "Base ref when the lane does not exist yet (default origin/main)")
    .option("--wait", "Wait until a drive receipt is recorded")
    .option("--timeout-ms <n>", "Wait timeout in milliseconds (default 60000, max 600000)")
    .action(async function laneRunAction(this: Command, unit: string, options: { brief?: string; workflow?: string; base?: string; wait?: boolean; timeoutMs?: string }) {
      result.code = await cmdLaneRun(runtimeFrom(ctx, this), unit, {
        ...(options.brief !== undefined ? { brief: options.brief } : {}),
        ...(options.workflow !== undefined ? { workflow: options.workflow } : {}),
        ...(options.base !== undefined ? { base: options.base } : {}),
        wait: options.wait === true,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      });
    });

  const superviseCmd = addGlobalOptions(program.command("supervise").description("Persist roadmap supervisor state across restarts"));
  superviseCmd.helpCommand("help", "Show supervise help");
  addGlobalOptions(superviseCmd.command("status").description("Show persisted in-flight lanes, pull request and CI state, and backoff timers"))
    .action(async function superviseStatusAction(this: Command) {
      result.code = cmdSuperviseStatus(runtimeFrom(ctx, this));
    });
  addGlobalOptions(superviseCmd.command("tick").description("Resume lanes whose backoff has elapsed and append a supervisor log line"))
    .action(async function superviseTickAction(this: Command) {
      result.code = cmdSuperviseTick(runtimeFrom(ctx, this));
    });
  addGlobalOptions(superviseCmd.command("record").description("Record one lane observation in the supervisor state"))
    .requiredOption("--lane <unit>", "Lane unit")
    .option("--pr <n>", "Last-seen pull request number")
    .option("--merge-state <status>", "Last-seen mergeStateStatus")
    .option("--ci-status <status>", "Last-seen CI status")
    .option("--ci-conclusion <conclusion>", "Last-seen CI conclusion")
    .option("--backoff-ms <n>", "Backoff from now, in milliseconds; 0 clears it")
    .option("--settled", "Mark the lane not in flight")
    .action(async function superviseRecordAction(this: Command, options: { lane: string; pr?: string; mergeState?: string; ciStatus?: string; ciConclusion?: string; backoffMs?: string; settled?: boolean }) {
      result.code = cmdSuperviseRecord(runtimeFrom(ctx, this), {
        lane: options.lane,
        ...(options.pr !== undefined ? { pr: options.pr } : {}),
        ...(options.mergeState !== undefined ? { mergeState: options.mergeState } : {}),
        ...(options.ciStatus !== undefined ? { ciStatus: options.ciStatus } : {}),
        ...(options.ciConclusion !== undefined ? { ciConclusion: options.ciConclusion } : {}),
        ...(options.backoffMs !== undefined ? { backoffMs: options.backoffMs } : {}),
        settled: options.settled === true,
      });
    });

  addGlobalOptions(program.command("land").description("Land the current branch: verify, regenerate docs, push, pull request, rebase, unblock, squash-merge, release, and milestone"))
    .option("--pr <n>", "Existing pull request number")
    .option("--stage <name>", "Run one stage: verify, docs, push, pr, rebase, unblock, merge, release, or milestone")
    .option("--title <text>", "Pull request title. Default is the subject of the first commit on the branch")
    .option("--body-file <path>", "Pull request body file used when creating a pull request")
    .action(async function landAction(this: Command, options: { pr?: string; stage?: string; title?: string; bodyFile?: string }) {
      result.code = await cmdLand(runtimeFrom(ctx, this), {
        ...(options.pr !== undefined ? { pr: options.pr } : {}),
        ...(options.stage !== undefined ? { stage: options.stage } : {}),
        ...(options.title !== undefined ? { title: options.title } : {}),
        ...(options.bodyFile !== undefined ? { bodyFile: options.bodyFile } : {}),
      });
    });
  const assignCmd = addGlobalOptions(program.command("assign").description("Run this repository's developer assignment runner"));
  assignCmd.helpCommand("help", "Show assign help");
  addGlobalOptions(assignCmd.command("run").description("Dispatch a bound assignment manifest"))
    .requiredOption("--manifest <path>", "Absolute path to the assignment manifest")
    .action(async function assignRunAction(this: Command, options: { manifest: string }) {
      result.code = await cmdAssign(runtimeFrom(ctx, this), "run", { manifest: options.manifest });
    });
  addGlobalOptions(assignCmd.command("witness").description("Run the fixed verification witness for an existing assignment"))
    .requiredOption("--record-dir <path>", "Absolute path to the assignment record directory")
    .action(async function assignWitnessAction(this: Command, options: { recordDir: string }) {
      result.code = await cmdAssign(runtimeFrom(ctx, this), "witness", { recordDir: options.recordDir });
    });
  addGlobalOptions(assignCmd.command("plan-current").description("Stamp or advance the current-plan pointer"))
    .requiredOption("--task-dir <path>", "Absolute path to the task directory")
    .requiredOption("--plan <path>", "Absolute path to the plan file")
    .requiredOption("--sha256 <hex>", "SHA-256 of the plan file")
    .requiredOption("--base-commit <sha>", "Base commit the pointer records")
    .requiredOption("--expected-generation <n>", "Generation the pointer must currently have")
    .action(async function assignPlanCurrentAction(this: Command, options: { taskDir: string; plan: string; sha256: string; baseCommit: string; expectedGeneration: string }) {
      result.code = await cmdAssign(runtimeFrom(ctx, this), "plan-current", {
        taskDir: options.taskDir,
        plan: options.plan,
        sha256: options.sha256,
        baseCommit: options.baseCommit,
        expectedGeneration: options.expectedGeneration,
      });
    });
  addGlobalOptions(assignCmd.command("attribute").description("Attach a private attribution note"))
    .requiredOption("--task-dir <path>", "Absolute path to the task directory")
    .requiredOption("--record-dir <path>", "Absolute path to the assignment record directory")
    .requiredOption("--class <class>", "orchestration, model, environment, or unclassified")
    .requiredOption("--explanation-file <path>", "Absolute path to the note file")
    .action(async function assignAttributeAction(this: Command, options: { taskDir: string; recordDir: string; class: string; explanationFile: string }) {
      result.code = await cmdAssign(runtimeFrom(ctx, this), "attribute", {
        taskDir: options.taskDir,
        recordDir: options.recordDir,
        classification: options.class,
        explanationFile: options.explanationFile,
      });
    });
  addGlobalOptions(assignCmd.command("observe-cost").description("Import one historical cost observation as cost-only"))
    .requiredOption("--task-dir <path>", "Absolute path to the task directory")
    .requiredOption("--input <path>", "Absolute path to the observation file")
    .action(async function assignObserveCostAction(this: Command, options: { taskDir: string; input: string }) {
      result.code = await cmdAssign(runtimeFrom(ctx, this), "observe-cost", { taskDir: options.taskDir, input: options.input });
    });
  addGlobalOptions(assignCmd.command("accept").description("Bind an exact witnessed commit and two critic PASS records"))
    .requiredOption("--task-dir <path>", "Absolute path to the task directory")
    .requiredOption("--commit <sha>", "Commit to accept")
    .requiredOption("--record-dir <path>", "Absolute path to the writer record directory")
    .requiredOption("--critic <path>", "Absolute path to a critic record directory; pass twice", (value: string, previous: string[]) => previous.concat(value), [] as string[])
    .option("--observed-pr <id>", "Observed pull request id")
    .option("--observed-ci <id>", "Observed CI run id")
    .action(async function assignAcceptAction(this: Command, options: { taskDir: string; commit: string; recordDir: string; critic: string[]; observedPr?: string; observedCi?: string }) {
      result.code = await cmdAssign(runtimeFrom(ctx, this), "accept", {
        taskDir: options.taskDir,
        commit: options.commit,
        recordDir: options.recordDir,
        critics: options.critic,
        ...(options.observedPr !== undefined ? { observedPr: options.observedPr } : {}),
        ...(options.observedCi !== undefined ? { observedCi: options.observedCi } : {}),
      });
    });
  addGlobalOptions(assignCmd.command("change-report").description("Report attempts, rework, costs, and retained verification history"))
    .requiredOption("--task-dir <path>", "Absolute path to the task directory")
    .action(async function assignChangeReportAction(this: Command, options: { taskDir: string }) {
      result.code = await cmdAssign(runtimeFrom(ctx, this), "change-report", { taskDir: options.taskDir });
    });

  addGlobalOptions(program.command("run").description("Create a KXMD run without executing steps; follow its prerequisites, then kxmd runs drive <runId> --wait")
    .argument("[workflow]", "Workflow id to run")
    .argument("[prompt...]", "Run prompt (events keep its hash; the full text is kept in a local 0600 sidecar file)")
    .option("--brief <file>", "Read the run prompt from a file instead of the positional prompt")
    .option("--lane <unit>", "Discover the project from this lane's worktree")
    .action(async function runAction(this: Command, workflow: string | undefined, promptParts: string[], options: { brief?: string; lane?: string }) {
      result.code = await cmdKxmdRunCli(runtimeFrom(ctx, this), workflow, promptParts, options);
    }));
  const runCmd = addGlobalOptions(program.command("runs").description("Inspect KXMD runs"));
  runCmd.helpCommand("help", "Show runs help");
  addGlobalOptions(runCmd.command("status").description("Show the projected status of a run, including durable drive receipt state (open / receipt verified / unsettled / orphaned)"))
    .argument("<runId>", "Run id")
    .option("--lane <unit>", "Discover the project from this lane's worktree")
    .action(async function runStatusAction(this: Command, runId: string, options: { lane?: string }) {
      const runtime = applyLane(runtimeFrom(ctx, this), options.lane, "runs status");
      result.code = typeof runtime === "number" ? runtime : await cmdKxmdRunStatus(runtime, runId);
    });
  addGlobalOptions(runCmd.command("drive").description("Drive a run with live harness calls, or with the model-free simulation when --simulated is passed"))
    .argument("<runId>", "Run id")
    .option("--simulated", "Use the model-free simulation producer instead of a live model")
    .option("--wait", "Wait until a drive receipt is recorded; exits 0 only for a VERIFIED COMPLETED settlement")
    .option("--timeout-ms <n>", "Wait timeout in milliseconds (default 60000, max 600000)")
    .option("--lane <unit>", "Discover the project from this lane's worktree")
    .action(async function runDriveAction(this: Command, runId: string, options: { simulated?: boolean; wait?: boolean; timeoutMs?: string; lane?: string }) {
      const runtime = applyLane(runtimeFrom(ctx, this), options.lane, "runs drive");
      if (typeof runtime === "number") {
        result.code = runtime;
        return;
      }
      result.code = await cmdKxmdRunDrive(runtime, runId, options.simulated === true, {
        wait: options.wait === true,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      });
    });
  addGlobalOptions(runCmd.command("receipt").description("Print the newest drive receipt for a run"))
    .argument("<runId>", "Run id")
    .option("--all", "Print the capped receipt list for the run")
    .option("--lane <unit>", "Discover the project from this lane's worktree")
    .action(async function runReceiptAction(this: Command, runId: string, options: { all?: boolean; lane?: string }) {
      const runtime = applyLane(runtimeFrom(ctx, this), options.lane, "runs receipt");
      result.code = typeof runtime === "number" ? runtime : await cmdKxmdRunReceipt(runtime, runId, { all: options.all === true });
    });
  addGlobalOptions(runCmd.command("cancel").description("Durably request cancellation of a run"))
    .argument("<runId>", "Run id")
    .option("--lane <unit>", "Discover the project from this lane's worktree")
    .action(async function runCancelAction(this: Command, runId: string, options: { lane?: string }) {
      const runtime = applyLane(runtimeFrom(ctx, this), options.lane, "runs cancel");
      result.code = typeof runtime === "number" ? runtime : await cmdKxmdRunCancel(runtime, runId);
    });
  addGlobalOptions(runCmd.command("list").description("List recent runs for the current project"))
    .action(async function runListAction(this: Command) {
      result.code = await cmdKxmdRunList(runtimeFrom(ctx, this));
    });

  const docsCmd = addGlobalOptions(program.command("docs").description("Build and serve the tailnet docs site"));
  docsCmd.helpCommand("help", "Show docs help");
  addGlobalOptions(docsCmd.command("build").description("Regenerate the docs site from the roadmap state"))
    .action(async function docsBuildAction(this: Command) {
      result.code = await cmdDocsBuild(runtimeFrom(ctx, this));
    });
  addGlobalOptions(docsCmd.command("serve").description("Serve the built docs site on this machine's tailnet address"))
    .option("--port <port>", "Port passed through to the docs server")
    .action(async function docsServeAction(this: Command, options: { port?: string }) {
      result.code = await cmdDocsServe(runtimeFrom(ctx, this), options);
    });

  const tenantCmd = addGlobalOptions(program.command("tenant").description("Composed tenant reads for machine clients (portal)"));
  tenantCmd.helpCommand("help", "Show tenant help");
  addGlobalOptions(tenantCmd.command("status").description("Read hub metadata and authoritative Runtime run state as one labeled view"))
    .option("--project <id>", "Hub project; overrides KXMD_PROJECT for this command")
    .action(async function tenantStatusAction(this: Command, options: { project?: string }) {
      result.code = await cmdTenantStatus(runtimeFrom(ctx, this), options);
    });

  const pricesCmd = addGlobalOptions(program.command("prices").description("Stamp the local list-price catalog. Estimates stay unknown until today's stamp"));
  pricesCmd.helpCommand("help", "Show prices help");
  addGlobalOptions(pricesCmd.command("acknowledge").description("Stamp the existing .kxmd/prices.yaml list as today's estimate without fetching vendor rates"))
    .action(async function pricesAcknowledgeAction(this: Command) {
      result.code = await cmdPricesAcknowledge(runtimeFrom(ctx, this));
    });

  const modelsCmd = addGlobalOptions(program.command("models").description("Manage model catalogs, roles, and route state"));
  modelsCmd.action(async function modelsScreenAction(this: Command) { result.code = await cmdModelsScreen(runtimeFrom(ctx, this)); });
  modelsCmd.helpCommand("help", "Show models help");
  addGlobalOptions(modelsCmd.command("inventory-refresh").alias("refresh").description("Refresh the YAML model inventory with standard and Nous/OpenRouter prices"))
    .action(async function modelInventoryRefreshAction(this: Command) {
      result.code = await cmdModelInventoryRefresh(runtimeFrom(ctx, this));
    });

  const routesCmd = addGlobalOptions(program.command("routes").description("Admit, disable, or canary-check model routes"));
  routesCmd.helpCommand("help", "Show routes help");
  addGlobalOptions(routesCmd.command("list").description("List route decisions")).action(async function routesListAction(this: Command) { result.code = await cmdRouteList(runtimeFrom(ctx, this)); });
  addGlobalOptions(routesCmd.command("count").description("Count admitted and disabled routes")).action(async function routesCountAction(this: Command) { result.code = await cmdRouteCount(runtimeFrom(ctx, this)); });
  addGlobalOptions(routesCmd.command("check").description("Run a live tool-call canary for one model route").argument("<selector>", "Route id, alias, or model selector")).action(async function routesCheckAction(this: Command, selector: string) { result.code = await cmdRouteCheck(runtimeFrom(ctx, this), selector); });
  for (const status of ["admit", "disable"] as const) {
    addGlobalOptions(routesCmd.command(status).description(`${status === "admit" ? "Admit" : "Disable"} a model route from the inventory`)).option("--model <id>", "Exact model id; omit to choose interactively").action(async function routeChangeAction(this: Command, options: { model?: string }) { result.code = await cmdRouteChange(runtimeFrom(ctx, this), status === "admit" ? "admitted" : "disabled", options.model); });
  }

  const visionCmd = addGlobalOptions(program.command("vision").description("Judge captured UI screenshots through the admitted vision gate"));
  visionCmd.helpCommand("help", "Show vision help");
  addGlobalOptions(visionCmd.command("assert").description("Assert a UI state on a screenshot (deterministic vision gate)"))
    .requiredOption("--image <path>", "Path to the captured screenshot")
    .requiredOption("--question <text>", "Yes/no assertion to verify on the screenshot")
    .option("--route <id>", `Vision route (default ${"openrouter/z-ai/glm-5.3-flash"})`)
    .option("--timeout-ms <n>", "Transport timeout in milliseconds (5000-300000)")
    .option("--expect <bool>", "Exit 0 only when the verdict matches true|false")
    .action(async function visionAssertAction(this: Command, options: { image?: string; question?: string; route?: string; timeoutMs?: string; expect?: string }) { result.code = await cmdVisionAssert(runtimeFrom(ctx, this), options ?? {}); });

  const harnessCmd = addGlobalOptions(program.command("harness").description("Detect coding-agent harnesses and authentication"));
  harnessCmd.helpCommand("help", "Show harness help");
  addGlobalOptions(harnessCmd.command("list").description("Show installed harnesses, auth, and native updaters")).action(bind(cmdHarnessList));

  const pluginCmd = addGlobalOptions(program.command("plugin").description("Install or manage KXMD harness plugins"));
  pluginCmd.helpCommand("help", "Show plugin help");
  addGlobalOptions(pluginCmd.command("install", { isDefault: true }).description("Install the KXMD plugin into discovered or specified harnesses"))
    .option("--all", "Install plugin for all discovered harnesses (default)")
    .option("--claude", "Install plugin for Claude Code")
    .option("--opencode", "Install plugin for OpenCode")
    .action(async function pluginInstallAction(this: Command, options: { all?: boolean; claude?: boolean; opencode?: boolean }) {
      result.code = await cmdPluginInstall(runtimeFrom(ctx, this), options);
    });

  const authCmd = addGlobalOptions(program.command("auth").description("Manage credentials, tokens, and authorization"));
  authCmd.helpCommand("help", "Show auth help");
  addGlobalOptions(authCmd.command("token").description("Inspect, issue, or clear local disk session tokens"))
    .option("--status", "Check status of the active session token")
    .option("--clear", "Clear persisted disk session token")
    .option("--issue", "Force issuing a fresh session token")
    .action(async function authTokenAction(this: Command, options: { status?: boolean; clear?: boolean; issue?: boolean }) {
      result.code = await cmdAuthToken(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(program.command("update").description("Update kxmd, harness CLIs, extensions, plugins, and model catalogs")
    .argument("[harness]", "Harness id (default: every detected harness)")
    .option("--check", "Check for a kxmd package update without applying")
    .option("--all", "Update harness CLIs first (--self), then kxmd, extensions, and models (default)")
    .option("--kxmd", "Apply only the kxmd operator package update")
    .option("--self", "Update only harness CLIs")
    .option("--extensions", "Update only extensions/plugins (Pi packages, Claude kxmd)")
    .option("--models", "Refresh model catalogs where the harness supports it"))
    .action(async function updateAction(this: Command, harness: string | undefined, options: {
      self?: boolean;
      extensions?: boolean;
      models?: boolean;
      check?: boolean;
      kxmd?: boolean;
      all?: boolean;
    }) {
      result.code = await cmdUpdate(runtimeFrom(ctx, this), harness, options);
    });

  const runtimeCmd = addGlobalOptions(program.command("runtime").description("Manage the KXMD Runtime supervisor"));
  runtimeCmd.helpCommand("help", "Show runtime help");
  addGlobalOptions(runtimeCmd.command("start").description("Start the Runtime supervisor if not running"))
    .action(async function runtimeStartAction(this: Command) {
      result.code = await cmdKxmdRuntime(runtimeFrom(ctx, this), "start");
    });
  addGlobalOptions(runtimeCmd.command("status").description("Show Runtime supervisor liveness"))
    .action(async function runtimeStatusAction(this: Command) {
      result.code = await cmdKxmdRuntime(runtimeFrom(ctx, this), "status");
    });
  addGlobalOptions(runtimeCmd.command("sync-retry").description("Re-queue outbox rows the hub durably refused, after the hub-side state is corrected"))
    .action(async function runtimeSyncRetryAction(this: Command) {
      result.code = await cmdKxmdRuntime(runtimeFrom(ctx, this), "sync-retry");
    });
  addGlobalOptions(runtimeCmd.command("stop").description("Gracefully stop the Runtime supervisor"))
    .action(async function runtimeStopAction(this: Command) {
      result.code = await cmdKxmdRuntime(runtimeFrom(ctx, this), "stop");
    });

  const trust = addGlobalOptions(program.command("trust").description("Permission-diff trust review for KXMD configuration"));
  trust.helpCommand("help", "Show trust help");
  addGlobalOptions(trust.command("diff").description("Show the structured permission diff against a base Git revision"))
    .option("--base <revision>", "Base Git revision (default: HEAD)")
    .action(async function trustDiffAction(this: Command, options: { base?: string }) {
      result.code = await cmdKxmdTrust(runtimeFrom(ctx, this), false, options);
    });
  addGlobalOptions(trust.command("check").description("Exit non-zero when the working tree expands permissions against the base revision"))
    .option("--base <revision>", "Base Git revision (default: HEAD)")
    .action(async function trustCheckAction(this: Command, options: { base?: string }) {
      result.code = await cmdKxmdTrust(runtimeFrom(ctx, this), true, options);
    });

  const agent = addGlobalOptions(program.command("agent").description("Run and supervise agents"));
  agent.helpCommand("help", "Show agent help");
  addGlobalOptions(agent.command("worker").description("Start a long-lived Pi worker"))
    .option("--name <name>", "Agent name")
    .option("--project <project>", "Hub project")
    .option("--model <id>", "Primary model")
    .option("--fallback-models <ids>", "Comma-separated fallback models")
    .option("--tools <names>", "Comma-separated Pi tool allowlist")
    .option("--session-isolation <mode>", "Pi session isolation: workflow or off (default: off for upgrade compatibility)")
    .option("--no-continue", "Disable every session resume")
    .option("--fresh-start", "Skip only the initial session resume")
    .action(async function workerAction(this: Command, options: {
      name?: string;
      project?: string;
      model?: string;
      fallbackModels?: string;
      tools?: string;
      sessionIsolation?: string;
      continue?: boolean;
      freshStart?: boolean;
    }) {
      result.code = await cmdWorker(runtimeFrom(ctx, this), options);
    });

  const session = addGlobalOptions(program.command("session").description("Create manifests, inspect sessions, and brief recent hub work"));
  session.helpCommand("help", "Show session help");
  addGlobalOptions(session.command("status").description("Show session claims and recovery envelopes")).action(bind(cmdSessionStatus));
  addGlobalOptions(session.command("brief").description("Show recent hub tasks and plans for a new session (read-only)"))
    .option("--status", "Print only the status line")
    .option("--token", "Issue interactive session token with operator policy")
    .action(async function sessionBriefAction(this: Command, options: { status?: boolean; token?: boolean }) {
      result.code = await cmdSessionBrief(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(session.command("token").description("Inspect, issue, or clear local disk session tokens"))
    .option("--status", "Check status of the active session token")
    .option("--clear", "Clear persisted disk session token")
    .option("--issue", "Force issuing a fresh session token")
    .action(async function sessionTokenAction(this: Command, options: { status?: boolean; clear?: boolean; issue?: boolean }) {
      result.code = await cmdAuthToken(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(session.command("start").description("Create an agent/gate or workflow session manifest (does not launch processes)"))
    .option("--id <id>", "Session id")
    .option("--workflow <id>", "Workflow definition id")
    .option("--mix <names>", "Comma-separated agent and gate names")
    .action(async function sessionStartAction(this: Command, options: { id?: string; workflow?: string; mix?: string }) {
      result.code = await cmdSessionStart(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(session.command("stop").description("Request managed hub and worker session shutdown"))
    .option("--wait-ms <ms>", "How long to wait for PID files to clear")
    .action(async function sessionStopAction(this: Command, options: { waitMs?: string }) {
      result.code = await cmdStop(runtimeFrom(ctx, this), options.waitMs);
    });

  const peer = addGlobalOptions(program.command("peer").description("Peer agent messaging and coordination"));
  peer.helpCommand("help", "Show peer help");

  addGlobalOptions(peer.command("list").description("List peer agents in this project's hub pool with host and presence"))
    .option("--project <id>", "Hub project; overrides KXMD_PROJECT for this command")
    .option("--include-offline", "Also list registered peers whose hub lease has expired")
    .option("--payload <json>", "JSON payload")
    .action(async function peerListAction(this: Command, opts?: Record<string, unknown>) {
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_list", opts ?? {});
    });

  addGlobalOptions(peer.command("send [target] [content]").description("Send a focused request to a peer agent"))
    .option("--target <name>", "Peer name or agent ID")
    .option("--content <text>", "Focused request content")
    .option("--delivery <mode>", "steer, followUp, or nextTurn")
    .option("--correlation-id <id>", "Task grouping ID")
    .option("--idempotency-key <key>", "Deduplication key")
    .option("--workflow-context <json>", "Workflow context JSON")
    .option("--ttl-ms <ms>", "Message TTL in milliseconds")
    .option("--allow-offline", "Queue the request if the target is registered but offline")
    .option("--payload <json>", "JSON payload")
    .action(async function peerSendAction(this: Command, target?: string, content?: string, opts?: Record<string, unknown>) {
      const options = { ...opts, ...(target ? { target } : {}), ...(content ? { content } : {}) };
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_send", options);
    });

  addGlobalOptions(peer.command("get [messageId]").description("Check a peer request status and reply"))
    .option("--message-id <id>", "Message ID")
    .option("--payload <json>", "JSON payload")
    .action(async function peerGetAction(this: Command, messageId?: string, opts?: Record<string, unknown>) {
      const options = { ...opts, ...(messageId ? { messageId } : {}) };
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_get", options);
    });

  addGlobalOptions(peer.command("await [messageId]").description("Wait for a peer request reply (capped at 60 seconds)"))
    .option("--message-id <id>", "Message ID")
    .option("--timeout-ms <ms>", "Timeout in milliseconds (max 60000)")
    .option("--payload <json>", "JSON payload")
    .action(async function peerAwaitAction(this: Command, messageId?: string, opts?: Record<string, unknown>) {
      const options = { ...opts, ...(messageId ? { messageId } : {}) };
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_await", options);
    });

  addGlobalOptions(peer.command("cancel [messageId]").description("Cancel a sent peer request"))
    .option("--message-id <id>", "Message ID")
    .option("--payload <json>", "JSON payload")
    .action(async function peerCancelAction(this: Command, messageId?: string, opts?: Record<string, unknown>) {
      const options = { ...opts, ...(messageId ? { messageId } : {}) };
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_cancel", options);
    });

  addGlobalOptions(peer.command("fanout").description("Send the same request to one through three peers"))
    .option("--targets <items...>", "Target peer names (1-3)")
    .option("--content <text>", "Request content")
    .option("--correlation-id <id>", "Task grouping ID")
    .option("--idempotency-key-prefix <prefix>", "Idempotency prefix")
    .option("--workflow-context <json>", "Workflow context JSON")
    .option("--ttl-ms <ms>", "Message TTL in milliseconds")
    .option("--timeout-ms <ms>", "Timeout in milliseconds")
    .option("--payload <json>", "JSON payload")
    .action(async function peerFanoutAction(this: Command, opts?: Record<string, unknown>) {
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_fanout", opts ?? {});
    });

  addGlobalOptions(peer.command("inbox").description("List inbound peer requests"))
    .option("--payload <json>", "JSON payload")
    .action(async function peerInboxAction(this: Command, opts?: Record<string, unknown>) {
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_inbox", opts ?? {});
    });

  addGlobalOptions(peer.command("reply [messageId] [content]").description("Reply to an inbound request"))
    .option("--message-id <id>", "Message ID")
    .option("--content <text>", "Reply content")
    .option("--payload <json>", "JSON payload")
    .action(async function peerReplyAction(this: Command, messageId?: string, content?: string, opts?: Record<string, unknown>) {
      const options = { ...opts, ...(messageId ? { messageId } : {}), ...(content ? { content } : {}) };
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_reply", options);
    });

  const workflow = addGlobalOptions(program.command("workflow").description("Start and inspect workflow runs"));
  workflow.helpCommand("help", "Show workflow help");
  addGlobalOptions(workflow.command("list").description("List local workflow runs")).action(async function listAction(this: Command) {
    result.code = await cmdWorkflowInspect(runtimeFrom(ctx, this), "list");
  });
  addGlobalOptions(workflow.command("get").description("Show one local workflow run"))
    .argument("<runId>", "Workflow run ID")
    .action(async function getAction(this: Command, runId: string) {
      result.code = await cmdWorkflowInspect(runtimeFrom(ctx, this), "get", runId);
    });
  addGlobalOptions(workflow.command("checkpoint [runId] [stageId] [status] [summary]").description("Record a workflow stage checkpoint with evidence"))
    .option("--run-id <id>", "Workflow run ID")
    .option("--stage-id <id>", "Active stage ID")
    .option("--status <status>", "passed, warning, or failed")
    .option("--summary <text>", "Stage summary")
    .option("--evidence <json>", "Key-value evidence JSON")
    .option("--evidence-refs <json>", "Peer evidence references JSON")
    .option("--payload <json>", "JSON payload")
    .action(async function checkpointAction(this: Command, runId?: string, stageId?: string, status?: string, summary?: string, opts?: Record<string, unknown>) {
      const options = {
        ...opts,
        ...(runId ? { runId } : {}),
        ...(stageId ? { stageId } : {}),
        ...(status ? { status } : {}),
        ...(summary ? { summary } : {}),
      };
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_workflow_checkpoint", options);
    });
  addGlobalOptions(workflow.command("record").description("Record workflow journal knowledge"))
    .argument("[runId]", "Workflow run ID")
    .argument("[category]", "Journal category (see --category)")
    .argument("[area]", "Optional improvement area; with three positionals and no --summary, the third is the summary")
    .argument("[summary]", "Entry summary")
    .option("--run-id <id>", "Workflow run ID")
    .option("--category <category>", JOURNAL_CATEGORIES.join(", "))
    .option("--area <area>", "harness, gates, implementation, workflow, documentation, security, other (defaults to the stage area with --stage-id)")
    .option("--stage-id <id>", "Stage the entry is about; the hub derives attempt and default area")
    .option("--severity <level>", "info, warning, error")
    .option("--summary <text>", "Entry summary")
    .option("--details <text>", "Detailed text")
    .option("--evidence <items...>", "Evidence strings")
    .option("--related-entry-ids <ids...>", "Related entry IDs")
    .option("--payload <json>", "JSON payload")
    .action(async function recordAction(this: Command, runId?: string, category?: string, area?: string, summary?: string, opts?: Record<string, unknown>) {
      // Area is optional: `record <runId> <category> <summary>` reads the third
      // positional as the summary when neither a fourth positional nor --summary
      // supplies one.
      const areaIsSummary = area !== undefined && summary === undefined && opts?.summary === undefined;
      const options = {
        ...opts,
        ...(runId ? { runId } : {}),
        ...(category ? { category } : {}),
        ...(area && !areaIsSummary ? { area } : {}),
        ...(areaIsSummary ? { summary: area } : summary ? { summary } : {}),
      };
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_workflow_record", options);
    });
  addGlobalOptions(workflow.command("wait [runId] [stageId] [signalKey] [summary]").description("Wait for a workflow signal callback"))
    .option("--run-id <id>", "Workflow run ID")
    .option("--stage-id <id>", "Active stage ID")
    .option("--signal-key <key>", "Wait signal key")
    .option("--summary <text>", "Expected result summary")
    .option("--evidence <json>", "Evidence JSON")
    .option("--evidence-refs <json>", "Peer evidence refs JSON")
    .option("--timeout-ms <ms>", "Wait timeout in milliseconds")
    .option("--payload <json>", "JSON payload")
    .action(async function waitAction(this: Command, runId?: string, stageId?: string, signalKey?: string, summary?: string, opts?: Record<string, unknown>) {
      const options = {
        ...opts,
        ...(runId ? { runId } : {}),
        ...(stageId ? { stageId } : {}),
        ...(signalKey ? { signalKey } : {}),
        ...(summary ? { summary } : {}),
      };
      result.code = await dispatchAgentCliCommand(runtimeFrom(ctx, this), "kxmd_workflow_wait", options);
    });
  addGlobalOptions(workflow.command("signal").description("Post a signed workflow callback or unblock a KXMD run"))
    .argument("<runId>", "Workflow run ID")
    .argument("<signalKey>", "Wait signal key")
    .argument("<status>", "passed, warning, or failed")
    .argument("<summary>", "Callback summary")
    .argument("[evidence...]", "required-key=evidence pairs")
    .option("--delivery-id <id>", "Stable callback delivery ID")
    .action(async function workflowSignalAction(this: Command, runId: string, signalKey: string, status: string, summary: string, evidence: string[], options: { deliveryId?: string }) {
      result.code = await cmdSignal(runtimeFrom(ctx, this), runId, signalKey, status, summary, evidence ?? [], options.deliveryId);
    });
  addGlobalOptions(workflow.command("start").description("POST a signed workflow-start webhook"))
    .argument("[definitionId]", "Workflow definition ID")
    .option("--payload <json>", "JSON object or @file", "{}")
    .option("--delivery-id <id>", "Stable provider delivery ID")
    .option("--event <name>", "Optional provider event name")
    .action(async function startAction(this: Command, definitionId: string | undefined, options: { payload?: string; deliveryId?: string; event?: string }) {
      result.code = await cmdWorkflowStart(runtimeFrom(ctx, this), definitionId, options);
    });
  addGlobalOptions(workflow.command("export").description("Export a proposed retrospective"))
    .argument("<runId>", "Workflow run ID")
    .option("--input <file>", "Offline snapshot JSON")
    .option("--out-dir <dir>", "Directory under workspace assets")
    .action(async function exportAction(this: Command, runId: string, options: { input?: string; outDir?: string }) {
      result.code = await cmdRetrospectiveExport(runtimeFrom(ctx, this), runId, options);
    });
  addGlobalOptions(workflow.command("definitions").description("List workflow definitions across scopes"))
    .option("--scope <scope>", "Filter by scope: all, global, or local", "all")
    .action(async function definitionsAction(this: Command, options: { scope?: "all" | "global" | "local" }) {
      result.code = await cmdWorkflowDefinitions(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(workflow.command("add [workflowId]").description("Add a workflow definition to global or local configuration"))
    .option("--file <path>", "Path to YAML workflow definition file")
    .option("--description <text>", "Workflow description")
    .option("--scope <scope>", "Configuration scope: global or local (default: local)", "local")
    .option("--overwrite", "Overwrite existing workflow definition if present")
    .option("--pick [selection]", "Pick from available workflow templates (index or id)")
    .option("--template <name>", "Start from a built-in template: implement-and-verify, dual-critic-review, or spec-and-plan")
    .action(async function workflowAddAction(this: Command, workflowId?: string, options?: { file?: string; description?: string; scope?: "global" | "local"; overwrite?: boolean; pick?: string | boolean; template?: string }) {
      result.code = await cmdWorkflowAdd(runtimeFrom(ctx, this), workflowId, options ?? {});
    });
  addGlobalOptions(workflow.command("remove [workflowId]").description("Remove a workflow definition"))
    .option("--scope <scope>", "Configuration scope: global or local (default: local)", "local")
    .option("--pick [selection]", "Pick a workflow to remove (index or id)")
    .action(async function workflowRemoveAction(this: Command, workflowId?: string, options?: { scope?: "global" | "local"; pick?: string | boolean }) {
      result.code = await cmdWorkflowRemove(runtimeFrom(ctx, this), workflowId, options ?? {});
    });
  addGlobalOptions(workflow.command("modify [workflowId]").description("Modify a workflow definition"))
    .option("--description <text>", "Updated description")
    .option("--scope <scope>", "Configuration scope: global or local")
    .option("--pick [selection]", "Pick a workflow to modify (index or id)")
    .action(async function workflowModifyAction(this: Command, workflowId?: string, options?: { description?: string; scope?: "global" | "local"; pick?: string | boolean }) {
      result.code = await cmdWorkflowModify(runtimeFrom(ctx, this), workflowId, options ?? {});
    });

  const role = addGlobalOptions(program.command("role").description("Manage role definitions, tool policies, and rosters"));
  role.helpCommand("help", "Show role help");
  addGlobalOptions(role.command("list", { isDefault: true }).description("List configured roles across global and local scopes"))
    .option("--scope <scope>", "Filter by scope: all, global, or local", "all")
    .action(async function roleListAction(this: Command, options: { scope?: "all" | "global" | "local" }) {
      result.code = await cmdRoleList(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(role.command("get <roleId>").description("Get role definition YAML and details"))
    .option("--scope <scope>", "Filter by scope: all, global, or local", "all")
    .action(async function roleGetAction(this: Command, roleId: string, options: { scope?: "all" | "global" | "local" }) {
      result.code = await cmdRoleGet(runtimeFrom(ctx, this), roleId, options);
    });
  addGlobalOptions(role.command("add [roleId]").description("Add a role definition to global or local configuration"))
    .option("--file <path>", "Path to YAML role definition file")
    .option("--description <text>", "Role description")
    .option("--skills <skills>", "Comma-separated skills list")
    .option("--route <route-id>", "Route id under .kxmd/models/. Repeat to set the roster; the first id is primary", (value: string, previous: string[] | undefined) => (previous ?? []).concat(value))
    .option("--effort <level>", "Default effort level for routes added via --route")
    .option("--scope <scope>", "Configuration scope: global or local (default: local)", "local")
    .option("--overwrite", "Overwrite existing role definition if present")
    .option("--pick [selection]", "Pick a global role to copy (index or id)")
    .action(async function roleAddAction(this: Command, roleId?: string, options?: { file?: string; description?: string; skills?: string; route?: string[]; effort?: string; scope?: "global" | "local"; overwrite?: boolean; pick?: string | boolean }) {
      result.code = await cmdRoleAdd(runtimeFrom(ctx, this), roleId, options ?? {});
    });
  addGlobalOptions(role.command("remove [roleId]").description("Remove a role definition"))
    .option("--scope <scope>", "Configuration scope: global or local (default: local)", "local")
    .option("--pick [selection]", "Pick a role to remove (index or id)")
    .action(async function roleRemoveAction(this: Command, roleId?: string, options?: { scope?: "global" | "local"; pick?: string | boolean }) {
      result.code = await cmdRoleRemove(runtimeFrom(ctx, this), roleId, options ?? {});
    });
  addGlobalOptions(role.command("modify [roleId]").description("Modify an existing role definition"))
    .option("--description <text>", "Updated description")
    .option("--add-skill <skill>", "Skill to add")
    .option("--remove-skill <skill>", "Skill to remove")
    .option("--add-route <route-id>", "Route id to add to the roster. The id must name a file under .kxmd/models/")
    .option("--effort <level>", "Effort level for the route added via --add-route")
    .option("--remove-route <route-id>", "Route id to remove from the roster")
    .option("--scope <scope>", "Configuration scope: global or local")
    .option("--pick [selection]", "Pick a role to modify (index or id)")
    .action(async function roleModifyAction(this: Command, roleId?: string, options?: { description?: string; addSkill?: string; removeSkill?: string; addRoute?: string; effort?: string; removeRoute?: string; scope?: "global" | "local"; pick?: string | boolean }) {
      result.code = await cmdRoleModify(runtimeFrom(ctx, this), roleId, options ?? {});
    });
  addGlobalOptions(role.command("resume <runId> [ruling]").description("Resume an audit-escalated role run with an operator directive"))
    .action(async function roleResumeAction(this: Command, runId: string, ruling?: string) {
      result.code = await cmdRoleResume(runtimeFrom(ctx, this), runId, ruling);
    });

  const gate = addGlobalOptions(program.command("gate").description("Validate definitions and operate evidence gates"));
  gate.helpCommand("help", "Show gate help");
  addGlobalOptions(gate.command("validate").description("Parse workflow definitions without printing secrets"))
    .option("--file <path>", "Workflow definition file")
    .action(async function validateAction(this: Command, options: { file?: string }) {
      result.code = await cmdValidate(runtimeFrom(ctx, this), options.file);
    });
  addGlobalOptions(gate.command("artifacts-exist").description("Verify a non-empty file under workspace assets"))
    .requiredOption("--path <file>", "Artifact file under workspace assets")
    .action(async function artifactsExistAction(this: Command, options: { path: string }) {
      result.code = await cmdArtifactsExist(runtimeFrom(ctx, this), options.path);
    });
  addGlobalOptions(gate.command("degrade").description("Approve a configured lower peer quorum"))
    .argument("<runId>", "Workflow run ID")
    .argument("<stageId>", "Active stage ID")
    .option("--requirement <key>", "Canonical requirement key")
    .option("--reason <text>", "Non-secret operator reason")
    .action(async function degradeAction(this: Command, runId: string, stageId: string, options: { requirement?: string; reason?: string }) {
      result.code = await cmdWorkflowDegrade(runtimeFrom(ctx, this), runId, stageId, options);
    });
  addGlobalOptions(gate.command("signal").description("Post a signed workflow callback"))
    .argument("<runId>", "Workflow run ID")
    .argument("<signalKey>", "Wait signal key")
    .argument("<status>", "passed, warning, or failed")
    .argument("<summary>", "Callback summary")
    .argument("[evidence...]", "required-key=evidence pairs")
    .option("--delivery-id <id>", "Stable callback delivery ID")
    .option("--recovery-action <action>", "KXMD recovery action: retry, fail, cancel, unblock")
    .action(async function signalAction(this: Command, runId: string, signalKey: string, status: string, summary: string, evidence: string[], options: { deliveryId?: string; recoveryAction?: string }) {
      result.code = await cmdSignal(runtimeFrom(ctx, this), runId, signalKey, status, summary, evidence ?? [], options.deliveryId, options.recoveryAction);
    });
  const github = addGlobalOptions(gate.command("github").description("GitHub adapters"));
  github.helpCommand("help", "Show GitHub help");
  addGlobalOptions(github.command("watch").description("Poll required checks and post the signed signal"))
    .option("--run-id <id>", "Workflow run ID")
    .option("--stage-id <id>", "Waiting stage ID")
    .option("--signal-key <key>", "Wait signal key")
    .option("--repo <owner/name>", "GitHub repository")
    .option("--pr <number>", "Pull request number")
    .option("--required <names>", "Comma-separated required check names")
    .option("--timeout-ms <ms>", "Watch timeout")
    .option("--interval-ms <ms>", "Poll interval")
    .option("--delivery-id <id>", "Stable callback delivery ID")
    .action(async function watchAction(this: Command, options: {
      runId?: string;
      stageId?: string;
      signalKey?: string;
      repo?: string;
      pr?: string;
      required?: string;
      timeoutMs?: string;
      intervalMs?: string;
      deliveryId?: string;
    }) {
      result.code = await cmdGithubWatch(runtimeFrom(ctx, this), options);
    });

  const improve = addGlobalOptions(program.command("improve").description("Propose coded-repeat candidates from this project's Runtime routing records and telemetry. Proposals are not applied to the next run"));
  improve.helpCommand("help", "Show improve help");
  addGlobalOptions(improve.command("report", { isDefault: true }).description("Generate improvement report and candidates from routing records"))
    .option("--file <path>", "Read only this routing-record JSONL instead of the project's Runtime store and telemetry")
    .option("--out-dir <path>", "Directory for candidates (default .kxmd/candidates)")
    .action(async function improveReportAction(this: Command, options: { file?: string; outDir?: string }) {
      result.code = await cmdImprove(runtimeFrom(ctx, this), options);
    });

  const context = addGlobalOptions(program.command("context").description("KXMD context operating-system queries"));
  context.helpCommand("help", "Show context help");
  addGlobalOptions(context.command("get").description("Assemble a role-aware context packet"))
    .argument("<project>", "Project scope")
    .requiredOption("--role <role>", "Requesting role (repro, planner, critic, implementer, verifier, or custom)")
    .requiredOption("--task <task>", "What the role is trying to do")
    .option("--run <runId>", "Workflow run scope")
    .option("--stage <stageId>", "Workflow stage scope")
    .option("--budget <tokens>", "Token budget for the packet")
    .option("--kinds <kinds>", "Comma-separated item kinds to include")
    .action(async function contextGetAction(this: Command, project: string, options: { role: string; task: string; run?: string; stage?: string; budget?: string; kinds?: string }) {
      result.code = await cmdContextGet(runtimeFrom(ctx, this), project, options);
    });
  addGlobalOptions(context.command("recall").description("Search durable context records (metadata only)"))
    .argument("<project>", "Project scope")
    .option("--query <text>", "Substring query against summaries and state keys")
    .option("--kinds <kinds>", "Comma-separated item kinds to include")
    .option("--limit <n>", "Maximum results (1-100)")
    .action(async function contextRecallAction(this: Command, project: string, options: { query?: string; kinds?: string; limit?: string }) {
      result.code = await cmdContextRecall(runtimeFrom(ctx, this), project, options);
    });
  addGlobalOptions(context.command("state").description("Current or historical value for one state key"))
    .argument("<project>", "Project scope")
    .argument("<key>", "State key")
    .option("--as-of <iso>", "Historical timestamp query")
    .action(async function contextStateAction(this: Command, project: string, key: string, options: { asOf?: string }) {
      result.code = await cmdContextState(runtimeFrom(ctx, this), project, key, options);
    });
  addGlobalOptions(context.command("episode").description("Episodic learning records from workflow journals"))
    .argument("<project>", "Project scope")
    .option("--run <runId>", "Limit to one workflow run")
    .action(async function contextEpisodeAction(this: Command, project: string, options: { run?: string }) {
      result.code = await cmdContextEpisode(runtimeFrom(ctx, this), project, options);
    });
  addGlobalOptions(context.command("promote").description("Promote an approved state proposal (control plane)"))
    .argument("<project>", "Project scope")
    .argument("<proposalId>", "State proposal ID")
    .requiredOption("--evidence <refs>", "Comma-separated durable evidence references")
    .action(async function contextPromoteAction(this: Command, project: string, proposalId: string, options: { evidence: string }) {
      result.code = await cmdContextPromote(runtimeFrom(ctx, this), project, proposalId, options);
    });
  addGlobalOptions(context.command("explain").description("Explain which evidence and lineage back a context item"))
    .argument("<project>", "Project scope")
    .argument("<itemId>", "Context item ID")
    .action(async function contextExplainAction(this: Command, project: string, itemId: string) {
      result.code = await cmdContextExplain(runtimeFrom(ctx, this), project, itemId);
    });

  addGlobalOptions(context.command("wiki-compile").description("Compile the Karpathy-style knowledge wiki for review"))
    .argument("<project>", "Project scope")
    .option("--out <dir>", "Workspace root to write .kxmd/knowledge/wiki into (default: dry-run output only)")
    .action(async function contextWikiCompileAction(this: Command, project: string, options: { out?: string }) {
      result.code = await cmdContextWikiCompile(runtimeFrom(ctx, this), project, options);
    });
  addGlobalOptions(context.command("wiki-lint").description("Lint a compiled wiki for broken refs, orphans, and stale state"))
    .argument("<project>", "Project scope")
    .action(async function contextWikiLintAction(this: Command, project: string) {
      result.code = await cmdContextWikiLint(runtimeFrom(ctx, this), project);
    });

  const skills = addGlobalOptions(program.command("skills").description("Governed skill candidate lifecycle and skill-directory audit"));
  skills.helpCommand("help", "Show skills help");
  addGlobalOptions(skills.command("create").description("Submit a skill candidate from verified episodes"))
    .requiredOption("--file <path>", "SKILL.md content file")
    .requiredOption("--name <name>", "Skill name")
    .option("--description <text>", "Short description")
    .requiredOption("--created-by <id>", "Author identity")
    .option("--run <ids>", "Comma-separated source run IDs")
    .option("--journal <ids>", "Comma-separated source journal entry IDs")
    .option("--receipt <refs>", "Comma-separated evidence receipts")
    .requiredOption("--harness <name>", "Harness compatibility (pi, claude-code, ...)" )
    .requiredOption("--models <models>", "Comma-separated compatible models")
    .option("--supersedes <id>", "Prior skill this candidate supersedes")
    .action(async function skillsCreateAction(this: Command, options: { file: string; name: string; description?: string; createdBy: string; run?: string; journal?: string; receipt?: string; harness: string; models: string; supersedes?: string }) {
      result.code = await cmdSkillsCreate(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(skills.command("evaluate").description("Record a protected evaluation for a candidate"))
    .argument("<skillId>", "Skill candidate ID")
    .requiredOption("--kind <kind>", "static-review, sandbox, functional, safety, or optimization")
    .requiredOption("--evaluator <version>", "Evaluator version")
    .option("--fail", "Record a failed evaluation")
    .option("--score <n>", "Numeric score")
    .option("--details <text>", "Bounded evaluation details")
    .action(async function skillsEvaluateAction(this: Command, skillId: string, options: { kind: string; evaluator: string; fail?: boolean; score?: string; details?: string }) {
      result.code = await cmdSkillsEvaluate(runtimeFrom(ctx, this), skillId, options);
    });
  addGlobalOptions(skills.command("promote").description("Promote a candidate that passed all protected evaluations"))
    .argument("<skillId>", "Skill candidate ID")
    .requiredOption("--decided-by <id>", "Promoter identity (must differ from the author)")
    .requiredOption("--evidence <refs>", "Comma-separated durable evidence references")
    .option("--reason <text>", "Decision reason")
    .action(async function skillsPromoteAction(this: Command, skillId: string, options: { decidedBy: string; evidence: string; reason?: string }) {
      result.code = await cmdSkillsPromote(runtimeFrom(ctx, this), skillId, options);
    });
  addGlobalOptions(skills.command("reject").description("Reject a candidate; history is retained for learning"))
    .argument("<skillId>", "Skill candidate ID")
    .requiredOption("--decided-by <id>", "Decider identity")
    .option("--reason <text>", "Decision reason")
    .action(async function skillsRejectAction(this: Command, skillId: string, options: { decidedBy: string; reason?: string }) {
      result.code = await cmdSkillsReject(runtimeFrom(ctx, this), skillId, options);
    });
  addGlobalOptions(skills.command("list").description("List skills by state"))
    .option("--state <state>", "candidate, promoted, quarantined, or rejected", "promoted")
    .action(async function skillsListAction(this: Command, options: { state: string }) {
      result.code = await cmdSkillsList(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(skills.command("verify").description("Verify a stored skill against its pinned content hash"))
    .argument("<skillId>", "Skill ID")
    .option("--state <state>", "candidate, promoted, quarantined, or rejected", "promoted")
    .action(async function skillsVerifyAction(this: Command, skillId: string, options: { state: string }) {
      result.code = await cmdSkillsVerify(runtimeFrom(ctx, this), skillId, options);
    });
  addGlobalOptions(skills.command("audit").description("Audit a skill directory for unreferenced files, executables, hooks, suspicious patterns, and a missing provenance pin"))
    .argument("[path]", "Skill directory, or a parent of skill directories")
    .action(async function skillsAuditAction(this: Command, skillPath?: string) {
      result.code = await cmdSkillsAudit(runtimeFrom(ctx, this), typeof skillPath === "string" ? skillPath : undefined);
    });

  const memory = addGlobalOptions(program.command("memory").description("Harness-agnostic Git memory operations"));
  memory.helpCommand("help", "Show memory help");
  addGlobalOptions(memory.command("brief").description("Show active project memory facts for harness context"))
    .action(async function memoryBriefAction(this: Command) {
      result.code = await cmdMemoryBrief(runtimeFrom(ctx, this));
    });
  addGlobalOptions(memory.command("note").description("Record an evidence-based memory candidate (promoted via PR)"))
    .argument("<fact>", "Summary of the observed fact or learning")
    .option("--scope <scope>", "Scope: agent, project, run, or operator (default: project)")
    .option("--kind <kind>", "Kind: decision, architecture, convention, policy, learning (default: learning)")
    .option("--body <text>", "Detailed markdown context for the fact")
    .action(async function memoryNoteAction(this: Command, fact: string, options: { scope?: string; kind?: string; body?: string }) {
      result.code = await cmdMemoryNote(runtimeFrom(ctx, this), fact, options);
    });
  addGlobalOptions(memory.command("sync").description("Regenerate the memory block in whichever of AGENTS.md, CLAUDE.md, and GEMINI.md exist; never creates them"))
    .action(async function memorySyncAction(this: Command) {
      result.code = await cmdMemorySync(runtimeFrom(ctx, this));
    });

  const routing = addGlobalOptions(program.command("routing").description("Model/harness routing telemetry and behavioral comparisons"));
  routing.helpCommand("help", "Show routing help");
  addGlobalOptions(routing.command("report").description("Compare verified completion, cost, and rework per behavioral configuration"))
    .option("-f, --file <path>", "Read only this telemetry or event log JSONL file (default: this project's Runtime event store plus workspace telemetry)")
    .option("-l, --equivalent-list-cost", "Include equivalent list price column using price catalog")
    .option("--list-prices", "Alias for --equivalent-list-cost")
    .option("--by-stage", "Add per-stage and rework-edge loop value: transition count, next-attempt verify pass, median added latency, and added cost")
    .option("--prices <path>", "Path to price catalog (default: .kxmd/prices.yaml)")
    .action(async function routingReportAction(this: Command, options: { file?: string; equivalentListCost?: boolean; listPrices?: boolean; prices?: string; byStage?: boolean }) {
      result.code = await cmdRoutingReport(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(routing.command("benchmark").description("Dedicated offline benchmark for side-by-side model comparison (Decision Q12)"))
    .option("--task <fixture>", "Task prompt or fixture path for benchmark comparison")
    .option("--arms <models>", "Comma-separated model routes to benchmark (e.g. grok/grok-4.7,claude/fable)")
    .option("--runs <count>", "Benchmark runs per arm", "1")
    .action(async function routingBenchmarkAction(this: Command, options: { task?: string; arms?: string; runs?: string }) {
      result.code = await cmdRoutingBenchmark(runtimeFrom(ctx, this), options);
    });

  addGlobalOptions(
    program
      .command("doctor")
      .description("Read-only check of harnesses, project policy, hub scope, and onboarding state")
      .option("--offline", "Skip live harness auth probes")
  ).action(async function doctorAction(this: Command, options: { offline?: boolean }) {
    const runtime = runtimeFrom(ctx, this);
    const v2Active = isKxmdV2HomeActive({ env: runtime.env });
    const layout = resolveKxmdLayout({ env: runtime.env });
    const stateDbExists = existsSync(layout.stateDbFile);
    let migratedReceiptPresent = false;
    if (stateDbExists) {
      const db = openReadOnlyDatabase(layout.stateDbFile);
      try {
        const hasTable = db.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv_meta'",
        ).get();
        if (hasTable) {
          const row = db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(LEGACY_MIGRATION_META_KEY);
          migratedReceiptPresent = typeof row?.value === "string" && row.value.length > 0;
        }
      } catch {
        migratedReceiptPresent = false;
      } finally {
        db.close();
      }
    }
    const projectRoot = discoverKxmdProjectRoot(runtime.cwd) ?? runtime.cwd;
    let workspaceUid: string | null = null;
    try {
      workspaceUid = readWorkspaceUid(projectRoot)?.workspaceUid ?? null;
    } catch {
      workspaceUid = null;
    }
    const legacyRootsDiscovered = discoverLegacyRoots({ env: runtime.env }).filter((root) => existsSync(root));
    const socketPath = resolveDefaultBrowserBridgeSocketPath(runtime.env) ?? layout.bridgeSocketPath;
    const socketExists = existsSync(socketPath);
    let nativeHostManifestsPresent = 0;
    try {
      const manifestPaths = resolveNativeMessagingManifestPaths(process.platform, resolveBaseHome({ env: runtime.env }));
      nativeHostManifestsPresent = manifestPaths.filter((entry) => existsSync(entry.path)).length;
    } catch {
      nativeHostManifestsPresent = 0;
    }
    const v2State = {
      active: v2Active,
      home: layout.home,
      stateDbExists,
      migratedReceiptPresent,
      workspaceUid,
      legacyRootsDiscovered,
    };
    const browserBridge = {
      socketPath,
      socketExists,
      nativeHostManifestsPresent,
    };

    if (!runtime.json) {
      result.code = await cmdDoctor(runtime, options);
      runtime.io.stdout(
        `v2 state: active=${v2State.active} home=${v2State.home} stateDb=${v2State.stateDbExists} migrated=${v2State.migratedReceiptPresent} workspaceUid=${v2State.workspaceUid ?? "none"}\n`
        + `browser bridge: socket=${browserBridge.socketPath} (${browserBridge.socketExists ? "present" : "absent"}) nativeManifests=${browserBridge.nativeHostManifestsPresent}\n`,
      );
      return;
    }

    let captured = "";
    const captureIo: CliIo = {
      ...runtime.io,
      stdout: (text) => {
        captured += text;
      },
    };
    result.code = await cmdDoctor({ ...runtime, io: captureIo }, options);
    const trimmed = captured.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        runtime.io.stdout(`${JSON.stringify({ ...parsed, v2State, browserBridge })}\n`);
        return;
      } catch {
        // Fall through to emitting raw captured output.
      }
    }
    runtime.io.stdout(captured);
  });

  addGlobalOptions(
    program
      .command("explain")
      .description("Pre-flight context footprint and token cost inspection for workflow modes")
      .option("--mode <name>", "Major mode (coder, planner, auditor, browser)", "coder")
      .option("--domains <list>", "Comma-separated domain modules (git, workflow, k8s, database, peer, browser)")
      .option("--model <id>", "Target model identifier (e.g. grok/grok-4.7, claude/fable)")
      .option("--role <id>", "Inspect effective intersection and provenance against a kxmd.role.v2 role")
  ).action(async function explainAction(this: Command, options: { mode?: string; domains?: string; model?: string; role?: string }) {
    result.code = await cmdExplain(runtimeFrom(ctx, this), options);
  });

  const sshCmd = addGlobalOptions(program.command("ssh").description("Multiplexed remote SSH execution and worker orchestration"));
  sshCmd.helpCommand("help", "Show ssh help");
  addGlobalOptions(sshCmd.command("info [host]").description("Discover SSH host aliases and parameters safely without opening sockets"))
    .action(async function sshInfoAction(this: Command, host?: string) {
      result.code = await cmdSshInfo(runtimeFrom(ctx, this), host);
    });
  addGlobalOptions(sshCmd.command("run <host> <command...>").description("Execute a command on a remote SSH host via multiplexed ControlMaster socket"))
    .option("--sudo", "Execute remote command with sudo privileges")
    .action(async function sshRunAction(this: Command, host: string, commandParts: string[], options: { sudo?: boolean }) {
      result.code = await cmdSshRun(runtimeFrom(ctx, this), host, commandParts, options);
    });
  addGlobalOptions(sshCmd.command("file <host> <path>").description("Read or write remote files over SSH"))
    .option("--content <text>", "Content to write to remote file")
    .option("--read", "Read remote file content")
    .option("--append", "Append content to remote file")
    .option("--sudo", "Use sudo privileges on remote file")
    .action(async function sshFileAction(this: Command, host: string, filePath: string, options: { content?: string; read?: boolean; append?: boolean; sudo?: boolean }) {
      result.code = await cmdSshFile(runtimeFrom(ctx, this), host, filePath, options);
    });
  addGlobalOptions(sshCmd.command("close <host>").description("Close active ControlMaster socket for an SSH host"))
    .action(async function sshCloseAction(this: Command, host: string) {
      result.code = await cmdSshClose(runtimeFrom(ctx, this), host);
    });

  const hub = addGlobalOptions(program.command("hub").description("Start, inspect, and stop the local KXMD hub"));
  hub.helpCommand("help", "Show hub help");
  addGlobalOptions(hub.command("view").description("Check hub /health and /ready")).action(bind(cmdStatus));
  addGlobalOptions(hub.command("start").description("Start the hub")).action(bind(cmdHub));
  addGlobalOptions(hub.command("stop").description("Request managed hub and worker shutdown"))
    .option("--wait-ms <ms>", "How long to wait for PID files to clear")
    .action(async function hubStopAction(this: Command, options: { waitMs?: string }) {
      result.code = await cmdStop(runtimeFrom(ctx, this), options.waitMs);
    });
  addGlobalOptions(hub.command("bind").description("Bind this machine to a running hub").argument("<url>", "Hub base URL (http or https)"))
    .option("--cloud", "Mark the hub remote even when the URL is a loopback forward")
    .option("--token-env <name>", "Environment variable that holds the hub token; the token is not stored")
    .option("--token-command <command>", "Program that prints the hub token; the token is not stored")
    .option("--key-op <ref>", "op:// reference for the hub token; resolved with op read, never stored")
    .option("--force", "Bind even when the URL is not a kxmd hub")
    .action(async function hubBindAction(this: Command, url: string, options: { cloud?: boolean; tokenEnv?: string; tokenCommand?: string; keyOp?: string; force?: boolean }) {
      result.code = await cmdHubBind(runtimeFrom(ctx, this), url, options);
    });
  addGlobalOptions(hub.command("unbind").description("Remove this machine's hub binding")).action(bind(cmdHubUnbind));
  addGlobalOptions(program.command("dash").description("Live screens for headless agents, tasks, workflows, and plans")
    .option("--screen <name>", "agents, tasks, workflows, plans, inbox, procs, or spend"))
    .action(async function dashAction(this: Command, options: { screen?: string }) {
      result.code = await cmdDash(runtimeFrom(ctx, this), options);
    });

  const configCmd = addGlobalOptions(program.command("config").description("Inspect and update personalization and workflow configuration"));
  configCmd.helpCommand("help", "Show config help");
  addGlobalOptions(configCmd.command("get <key>").description("Get a configuration value by key"))
    .action(async function configGetAction(this: Command, key: string) {
      result.code = await cmdConfigGet(runtimeFrom(ctx, this), key);
    });
  addGlobalOptions(configCmd.command("set <key> <value>").description("Set a configuration value"))
    .option("--scope <scope>", "Configuration scope: user or project (default: project)", "project")
    .action(async function configSetAction(this: Command, key: string, value: string, options: { scope: string }) {
      result.code = await cmdConfigSet(runtimeFrom(ctx, this), key, value, options);
    });
  addGlobalOptions(configCmd.command("edit").description("Edit supported non-secret settings in the terminal panel"))
    .option("--scope <scope>", "Write scope: project or user")
    .action(async function configEditAction(this: Command, options: { scope?: string }) {
      result.code = await cmdConfigEdit(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(configCmd.command("list", { isDefault: true }).description("List resolved configuration values"))
    .action(async function configListAction(this: Command) {
      result.code = await cmdConfigList(runtimeFrom(ctx, this));
    });

  const completionCmd = addGlobalOptions(program.command("completion [shell]").description("Generate shell completion script, or install it into the current shell")).action(async function completionAction(this: Command, shell?: string) {
    if (shell && shell !== "install") {
      result.code = await cmdCompletion(runtimeFrom(ctx, this), shell);
      return;
    }
    if (shell === "install") {
      result.code = await cmdCompletionInstall(runtimeFrom(ctx, this), this.opts<{ shell?: string; path?: boolean }>());
      return;
    }
    ctx.io.stderr("usage: kxmd completion <bash|zsh|fish> | kxmd completion install [--shell <shell>] [--no-path]\n");
    result.code = 2;
  });
  completionCmd.helpCommand("help", "Show completion help");
  addGlobalOptions(completionCmd.command("install").description("Install tab completion for the detected or given shell and ensure kxmd is on PATH"))
    .option("--shell <shell>", "Shell to install for (bash, zsh, fish; default: detect from $SHELL)")
    .option("--no-path", "Only install completion; do not add a PATH entry")
    .action(async function completionInstallAction(this: Command, options: { shell?: string; path?: boolean }) {
      result.code = await cmdCompletionInstall(runtimeFrom(ctx, this), options);
    });

  addGlobalOptions(program.command("suggest <prompt...>").description("Recommend workflow, area, roles, and skills from a prompt or issue description"))
    .action(async function suggestAction(this: Command, promptParts: string[]) {
      result.code = await cmdSuggest(runtimeFrom(ctx, this), promptParts);
    });

  const goalCmd = addGlobalOptions(program.command("goal").description("Internal project goal management"));
  goalCmd.helpCommand("help", "Show goal help");
  addGlobalOptions(goalCmd.command("create <title>").description("Create a project goal"))
    .option("--area <area>", "Workflow area (e.g. software-engineering, security-reliability)")
    .option("--metric <metric...>", "Success metrics for this goal")
    .option("--target-date <date>", "Target achievement date (ISO-8601 or YYYY-MM-DD)")
    .action(async function goalCreateAction(this: Command, title: string, options: { area?: string; metric?: string[]; targetDate?: string }) {
      result.code = await cmdGoalCreate(runtimeFrom(ctx, this), title, options);
    });
  addGlobalOptions(goalCmd.command("list", { isDefault: true }).description("List project goals"))
    .action(async function goalListAction(this: Command) {
      result.code = await cmdGoalList(runtimeFrom(ctx, this));
    });

  const taskCmd = addGlobalOptions(program.command("task").description("Project task management driving workflows and issue board synchronization"));
  taskCmd.helpCommand("help", "Show task help");
  addGlobalOptions(taskCmd.command("create <title>").description("Create a task"))
    .option("--goal <goalId>", "Parent goal ID")
    .option("--objective <text>", "Task objective")
    .option("--workflow <id>", "Assigned workflow ID")
    .option("--tracker <tracker>", "Issue tracker (github or jira)")
    .option("--issue <key>", "Issue number or Jira key")
    .action(async function taskCreateAction(this: Command, title: string, options: { goal?: string; objective?: string; workflow?: string; tracker?: string; issue?: string }) {
      result.code = await cmdTaskCreate(runtimeFrom(ctx, this), title, options);
    });
  addGlobalOptions(taskCmd.command("list", { isDefault: true }).description("List project tasks"))
    .option("--goal <goalId>", "Filter by goal ID")
    .option("--status <status>", "Filter by status: todo, in_progress, blocked, in_review, done")
    .action(async function taskListAction(this: Command, options: { goal?: string; status?: string }) {
      result.code = await cmdTaskList(runtimeFrom(ctx, this), options);
    });
  addGlobalOptions(taskCmd.command("get <taskId>").description("Get task details and linked workflow status"))
    .action(async function taskGetAction(this: Command, taskId: string) {
      result.code = await cmdTaskGet(runtimeFrom(ctx, this), taskId);
    });
  addGlobalOptions(taskCmd.command("run <taskId>").description("Launch a workflow run driven by this task"))
    .action(async function taskRunAction(this: Command, taskId: string) {
      result.code = await cmdTaskRun(runtimeFrom(ctx, this), taskId);
    });
  addGlobalOptions(taskCmd.command("sync <taskId>").description("Sync task status and evidence with its linked issue board"))
    .action(async function taskSyncAction(this: Command, taskId: string) {
      result.code = await cmdTaskSync(runtimeFrom(ctx, this), taskId);
    });

  const studioCmd = addGlobalOptions(program.command("studio").description("KXMD Web Studio layout and inspection utilities"));
  studioCmd.helpCommand("help", "Show studio help");
  addGlobalOptions(studioCmd.command("layout [workflowPath]").description("Generate Decision D14 DAG, stepper, and Temporal swimlanes layout JSON"))
    .action(async function studioLayoutAction(this: Command, workflowPath?: string) {
      result.code = await cmdStudioLayout(runtimeFrom(ctx, this), workflowPath);
    });
  addGlobalOptions(studioCmd.command("serve").description("Start embedded Web Studio server on http://localhost:4242 (Decision Q8 & D14)"))
    .option("-p, --port <port>", "Port to bind (default: 4242)", "4242")
    .option("--host <host>", "Host address to bind", "127.0.0.1")
    .option("--token <token>", "Session token for mutation authentication")
    .action(async function studioServeAction(this: Command, options: { port?: string; host?: string; token?: string }) {
      result.code = await cmdStudioServe(runtimeFrom(ctx, this), options);
    });

  const browserBridgeCmd = addGlobalOptions(
    program.command("browser-bridge").description("Brave/Chromium Browser Bridge extension and MCP relay utilities"),
  );
  browserBridgeCmd.helpCommand("help", "Show browser-bridge help");
  addGlobalOptions(browserBridgeCmd.command("path").description("Print the unpacked browser extension directory path"))
    .action(async function browserBridgePathAction(this: Command) {
      const runtime = runtimeFrom(ctx, this);
      const extensionDir = resolveBrowserExtensionDir();
      print(runtime.io, runtime.json, { ok: true, command: "browser-bridge.path", extensionDir }, extensionDir);
    });
  addGlobalOptions(browserBridgeCmd.command("token").description("Print or locate the browser-bridge authentication token"))
    .option("--path", "Print only the token file path instead of the token value")
    .action(async function browserBridgeTokenAction(this: Command, options: { path?: boolean }) {
      const runtime = runtimeFrom(ctx, this);
      const tokenPath = resolveBrowserBridgeTokenPath(runtime.env);
      if (options.path) {
        print(runtime.io, runtime.json, { ok: true, command: "browser-bridge.token", tokenPath }, tokenPath);
        return;
      }
      const token = getOrCreateBrowserBridgeToken(runtime.env);
      printUnredacted(
        runtime.io,
        runtime.json,
        { ok: true, command: "browser-bridge.token", tokenPath, token },
        `${token}\n`,
      );
    });
  addGlobalOptions(browserBridgeCmd.command("status").description("Show browser-bridge configuration paths and relay port"))
    .action(async function browserBridgeStatusAction(this: Command) {
      const runtime = runtimeFrom(ctx, this);
      const extensionDir = resolveBrowserExtensionDir();
      const tokenPath = resolveBrowserBridgeTokenPath(runtime.env);
      const port = resolveBrowserBridgePort(runtime.env);
      const payload = { ok: true, command: "browser-bridge.status", port, extensionDir, tokenPath };
      print(
        runtime.io,
        runtime.json,
        payload,
        `port=${port}\nextension=${extensionDir}\ntokenPath=${tokenPath}`,
      );
    });

  const stateCmd = addGlobalOptions(
    program.command("state").description("Unified ~/.kxmd/ home layout and non-destructive legacy migration utilities"),
  );
  stateCmd.helpCommand("help", "Show state help");
  addGlobalOptions(stateCmd.command("status").description("Show unified ~/.kxmd/ layout, workspace UID, legacy roots, and migration receipt"))
    .action(async function stateStatusAction(this: Command) {
      const runtime = runtimeFrom(ctx, this);
      const layout = resolveKxmdLayout({ env: runtime.env });
      const projectRoot = discoverKxmdProjectRoot(runtime.cwd) ?? runtime.cwd;
      let workspaceUid: ReturnType<typeof readWorkspaceUid>;
      try {
        workspaceUid = readWorkspaceUid(projectRoot);
      } catch {
        workspaceUid = undefined;
      }
      const legacyRoots = discoverLegacyRoots({ env: runtime.env });
      let migrationReceipt: LegacyMigrationReceipt | null = null;
      if (existsSync(layout.stateDbFile)) {
        const db = openReadOnlyDatabase(layout.stateDbFile);
        try {
          const row = db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(LEGACY_MIGRATION_META_KEY);
          const raw = typeof row?.value === "string" ? row.value : undefined;
          if (raw) migrationReceipt = JSON.parse(raw) as LegacyMigrationReceipt;
        } catch {
          migrationReceipt = null;
        } finally {
          db.close();
        }
      }
      const payload = {
        ok: true,
        command: "state.status",
        layout,
        workspaceIdentity: workspaceUid ?? null,
        legacyRoots,
        stateDbExists: existsSync(layout.stateDbFile),
        migrationReceipt,
      };
      const lines = [
        `home=${layout.home}`,
        `stateDb=${layout.stateDbFile} (exists=${existsSync(layout.stateDbFile)})`,
        `bridgeSocket=${layout.bridgeSocketPath}`,
        `workspaceUid=${workspaceUid?.workspaceUid ?? "none"}`,
        `legacyRoots=${legacyRoots.length}`,
        `migrated=${migrationReceipt ? migrationReceipt.recordedAt : "no"}`,
      ];
      print(runtime.io, runtime.json, payload, lines.join("\n"));
    });
  addGlobalOptions(stateCmd.command("migrate").description("Copy legacy OS-divergent KXMD state non-destructively into ~/.kxmd/"))
    .action(async function stateMigrateAction(this: Command) {
      const runtime = runtimeFrom(ctx, this);
      if (runtime.dryRun) {
        const layout = resolveKxmdLayout({ env: runtime.env });
        const legacyRoots = discoverLegacyRoots({ env: runtime.env });
        const payload = {
          ok: true,
          dryRun: true,
          command: "state.migrate",
          layout,
          legacyRoots,
        };
        print(
          runtime.io,
          runtime.json,
          payload,
          `dryRun=true\nhome=${layout.home}\nlegacyRoots=${legacyRoots.length}`,
        );
        return;
      }
      const receipt = migrateLegacyStateToKxmdHome({ env: runtime.env });
      const payload = {
        ok: true,
        command: "state.migrate",
        receipt,
      };
      const lines = [
        `home=${receipt.home}`,
        `migrated=${receipt.migratedFiles.length}`,
        `skipped=${receipt.skippedFiles.length}`,
        `recordedAt=${receipt.recordedAt}`,
      ];
      print(runtime.io, runtime.json, payload, lines.join("\n"));
    });

  const browserCmd = addGlobalOptions(
    program.command("browser").description("Browser bridge Native Messaging host and extension utilities"),
  );
  browserCmd.helpCommand("help", "Show browser help");
  addGlobalOptions(browserCmd.command("native-host [origin]").description("Run Chromium Native Messaging stdio-to-local-bridge host"))
    .allowExcessArguments(true)
    .action(async function browserNativeHostAction(this: Command) {
      const runtime = runtimeFrom(ctx, this);
      const layout = resolveKxmdLayout({ env: runtime.env });
      let hadError = false;
      const handle = bridgeNativeStdioToSocket({
        stdin: process.stdin,
        stdout: process.stdout,
        socketPath: layout.bridgeSocketPath,
        onError(err) {
          hadError = true;
          runtime.io.stderr(`kxmd native-host: ${err.message}\n`);
        },
      });
      await handle.closed;
      if (hadError) result.code = 1;
    });
  addGlobalOptions(browserCmd.command("install-native-host").description("Install Chromium Native Messaging host manifest restricted to pinned extension ID(s)"))
    .requiredOption(
      "--extension-id <id>",
      "32-character Chromium extension ID (repeatable)",
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option("--host-binary <path>", "Absolute path to the kxmd native messaging host executable")
    .action(async function browserInstallNativeHostAction(
      this: Command,
      options: { extensionId: string[]; hostBinary?: string },
    ) {
      const runtime = runtimeFrom(ctx, this);
      const homeDir = resolveBaseHome({ env: runtime.env });
      const layout = resolveKxmdLayout({ env: runtime.env });
      const defaultBin = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "kxmd.mjs");
      const cliScriptPath = existsSync(defaultBin) ? defaultBin : resolve(process.argv[1] ?? process.execPath);
      const defaultShimPath = join(
        layout.runDir,
        process.platform === "win32" ? "kxmd-native-host.cmd" : "kxmd-native-host",
      );
      const usingDefaultShim = !options.hostBinary;
      const hostBinaryPath = options.hostBinary ? resolve(options.hostBinary) : defaultShimPath;
      const windowsManifestPath = join(layout.nativeMessagingDir, `${NATIVE_HOST_NAME}.json`);
      try {
        if (runtime.dryRun) {
          const manifest = buildNativeMessagingManifest({
            hostBinaryPath,
            extensionIds: options.extensionId,
          });
          const targetPaths = process.platform === "win32"
            ? [windowsManifestPath]
            : resolveNativeMessagingManifestPaths(process.platform, homeDir).map((p) => p.path);
          const payload = {
            ok: true,
            dryRun: true,
            command: "browser.install-native-host",
            hostName: NATIVE_HOST_NAME,
            hostBinaryPath,
            shimPath: usingDefaultShim ? defaultShimPath : null,
            targetPaths,
            allowedOrigins: manifest.allowed_origins,
          };
          print(
            runtime.io,
            runtime.json,
            payload,
            `dryRun=true\nhost=${NATIVE_HOST_NAME}\npath=${hostBinaryPath}\ntargets=${targetPaths.join(", ")}`,
          );
          return;
        }
        ensureKxmdLayoutDirs(layout);
        if (usingDefaultShim) {
          writeNativeHostShim({
            shimPath: defaultShimPath,
            nodePath: process.execPath,
            cliScriptPath,
          });
        }
        const installed = installNativeMessagingHost({
          hostBinaryPath,
          extensionIds: options.extensionId,
          homeDir,
          ...(process.platform === "win32" ? { manifestPaths: [windowsManifestPath] } : {}),
        });
        const payload = {
          ok: true,
          command: "browser.install-native-host",
          hostName: installed.hostName,
          hostBinaryPath,
          shimPath: usingDefaultShim ? defaultShimPath : null,
          writtenPaths: installed.writtenPaths,
          allowedOrigins: installed.manifest.allowed_origins,
        };
        print(
          runtime.io,
          runtime.json,
          payload,
          `host=${installed.hostName}\nwritten=${installed.writtenPaths.join(", ")}`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        print(runtime.io, runtime.json, { ok: false, command: "browser.install-native-host", error: message }, `error: ${message}`);
        result.code = 2;
      }
    });

  return program;
}

function hasJsonFlag(argv: readonly string[]): boolean {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--") break;
    if (arg === "--json") return true;
  }
  return false;
}

function commandWords(argv: readonly string[]): string[] {
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--") break;
    if (!arg.startsWith("-")) {
      words.push(arg);
      continue;
    }
    if (arg.includes("=") || arg === "--json" || arg === "--dry-run" || arg === "-h" || arg === "--help" || arg === "-V" || arg === "--version") continue;
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("-")) index += 1;
  }
  return words;
}

function commandPathFromArgv(program: Command, argv: readonly string[]): string {
  const names: string[] = [];
  let current: Command = program;
  for (const word of commandWords(argv)) {
    const next = current.commands.find((command) => command.name() === word || command.aliases().includes(word));
    if (!next) break;
    names.push(next.name());
    current = next;
  }
  return names.join(" ");
}

function mapCommanderError(error: CommanderError, argv: readonly string[], program: Command, io: CliIo): number {
  if (error.exitCode === 0) return 0;
  const code = USAGE_ERROR_CODES.has(error.code) ? 2 : (error.exitCode || 1);
  if (code === 2 && hasJsonFlag(argv)) {
    const command = commandPathFromArgv(program, argv);
    io.stdout(`${JSON.stringify({
      schema: CLI_RESULT_SCHEMA,
      ok: false,
      command: command || "kxmd",
      error: "usage_error",
      detail: error.message,
    })}\n`);
  }
  return code;
}

const MESH_REMOVED_TEXT = "kxmd mesh was removed. Use kxmd init, kxmd hub start|view|stop, and node scripts/smoke-multi-pi.mjs (KXMD_SMOKE=1).";

function removedMeshInvocation(argv: string[]): { invoked: boolean; json: boolean } {
  let json = false;
  let invoked = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      if (argv[i + 1] === "mesh") invoked = true;
      break;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--dry-run") continue;
    if (arg === "--workspace") {
      i += 1;
      continue;
    }
    if (arg.startsWith("--workspace=")) continue;
    if (arg.startsWith("-")) break;
    invoked = arg === "mesh";
    break;
  }
  if (invoked && argv.includes("--json")) json = true;
  return { invoked, json };
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  isTty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
};

export async function runCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  io: CliIo = defaultIo,
  cwd = process.cwd(),
): Promise<number> {
  const nested = (io as { io?: CliIo }).io;
  const sink = nested && typeof nested.stdout === "function" && typeof nested.stderr === "function" ? nested : io;
  const originalStdout = sink.stdout;
  const originalStderr = sink.stderr;
  io = { ...io, stdout: (text) => originalStdout(redactConfiguredValues(text, env)), stderr: (text) => originalStderr(redactConfiguredValues(text, env)) };
  const mesh = removedMeshInvocation(argv);
  if (mesh.invoked) {
    print(io, mesh.json, { ok: false, command: "mesh", error: "removed_command" }, MESH_REMOVED_TEXT);
    return 2;
  }
  if (isHostedRemoteInvocation(argv)) {
    const parsedRemote = parseWorkspaceFlag(argv);
    const candidateDir = parsedRemote.workspace !== undefined ? resolve(cwd, parsedRemote.workspace) : undefined;
    const hasLocalOverride = candidateDir !== undefined && existsSync(join(candidateDir, ".kxmd", "project.yaml"));
    if (!hasLocalOverride) {
      return await runHostedRemoteCommand(argv, io, { env });
    }
  }
  const result = { code: 0 };
  const program = createProgram({ env, io, cwd }, result, argv);

  const hasHelpOrVersion = argv.some((arg) => arg === "-h" || arg === "--help" || arg === "-V" || arg === "--version");
  const isBareInvocation = !hasHelpOrVersion && commandWords(argv).length === 0;
  const yesFlag = argv.includes("--yes") || env.KXMD_YES === "1";
  const offlineFlag = argv.includes("--offline");
  if (isBareInvocation && (yesFlag || (io.isTty === true && !hasJsonFlag(argv)))) {
    const runtime = runtimeFrom({ env, io, cwd }, program);
    if (hasJsonFlag(argv)) runtime.json = true;
    if (argv.includes("--dry-run")) runtime.dryRun = true;
    return await cmdBareOnboard(runtime, { yes: yesFlag, offline: offlineFlag });
  }

  try {
    await program.parseAsync(argv, { from: "user" });
    return result.code;
  } catch (error) {
    if (error instanceof CommanderError) return mapCommanderError(error, argv, program, io);
    if (error instanceof DryRunRefused) return error.code;
    if (error instanceof KxmdHubConfigError) {
      print(io, hasJsonFlag(argv), { ok: false, error: error.code, detail: error.message }, error.message);
      return 2;
    }
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
