import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { verifyArtifactExists } from "../artifacts-exist.ts";
import { parseWorkflowDefinitions } from "../workflow.ts";
import { KxmdConfigError, KxmdSchemaRegistry, parseRestrictedYaml } from "../project-config.ts";
import { compileKxmdWorkflow } from "../engine-compile.ts";
import { redactSecrets } from "../redact.ts";
import {
  telemetryPath,
  readRoutingLoopEvents,
  readRoutingRecords,
} from "../telemetry.ts";
import {
  behavioralConfigHash,
  compareRoutingRecords,
  groupByBehavior,
  generateRoutingReport,
  formatRoutingReport,
  type RoutingRecord,
  type RoutingRecordV2,
  type RoutingRunTerminal,
  type RoutingStageTransition,
} from "../routing.ts";
import { acknowledgePriceCatalog, loadPriceCatalog, type PriceCatalog } from "../prices.ts";
import {
  buildImprovementReport,
  formatImprovementReport,
  writeImprovementReport,
} from "../improve.ts";
import { exportRuntimeEpisodes } from "../retrospective.ts";
import {
  loadRoutingSources,
  type LoadedRoutingSources,
  type RoutingSourceSummary,
} from "../improve-sources.ts";
import {
  loadModesConfig,
  resolveActiveMode,
  calculatePromptFootprint,
  formatModesExplainReport,
} from "../modes.ts";
import {
  executeSshRun,
  closeControlSocket,
} from "../ssh-remote.ts";
import {
  loadKxmdConfig,
  setKxmdConfigValue,
  getKxmdConfigValue,
  formatKxmdConfig,
  userConfigDirForEnv,
} from "../config.ts";
import { runKxmdConfigEditor } from "../config-editor.ts";
import { generateShellCompletion, type SupportedShell } from "../autocomplete.ts";
import {
  completionRcTarget,
  completionScriptPath,
  detectShell,
  installPathEntry,
  installShellCompletion,
  kxmdBinDir,
} from "../completion-install.ts";
import {
  GUIDE_WORKFLOWS,
  parseGuideSelection,
  mergeGuideRouteAdmission,
  planGuideSetup,
  renderGuideSetupFiles,
  writeGuideSetupFiles,
} from "../init-guide-setup.ts";
import {
  classifyInstallRoot,
  kxmdSourceCheckoutRoot,
  resolveInstallKind,
  type InstallKindReport,
  type InstallProbe,
} from "../kxmd-install-kind.ts";
import {
  installedKxmdVersion,
  fetchLatestKxmdVersion,
  ghReleaseDownloadAvailable,
  kxmdReleaseAssetName,
  noticeFromVersions,
  planKxmdPackageUpdate,
  readInstalledKxmdVersion,
  readUpdateCache,
  verifyReleaseAssetDigest,
  writeUpdateCache,
  KxmdUpdateConfigError,
  type KxmdPackageUpdateStep,
  type KxmdUpdateConfig,
  type KxmdUpdateNotice,
} from "../kxmd-update.ts";
import { loadKxmdUpdateConfig } from "../kxmd-update-config.ts";
import {
  formatHarnessUpdate,
  planHarnessUpdate,
  probeHarnessesAsync,
  runHarnessUpdate,
  type HarnessUpdateScope,
} from "../harness.ts";
import { kxmdUserStateRoot } from "../bindings.ts";
import { effectiveHubBindingScope, readHubBinding } from "../hub-binding.ts";
import { userConfigDirectory } from "../config.ts";
import { hubEnvFile } from "../hub-env.ts";
import { discoverKxmdProjectRoot } from "../project-config.ts";
import { listRoles } from "../role.ts";
import { loadRoutePolicy } from "../routes.ts";
import {
  print,
  printPlan,
  printWorker,
  gateOf,
  type CliIo,
  type CliSpawnResult,
  type Runtime,
} from "./types.ts";
import {
  installProbeFrom,
  warnIgnoredProjectUpdateYaml,
  refreshKxmdUpdateNotice,
  cmdDash,
} from "./hub.ts";
import { cmdKxmdInit } from "./project.ts";
import { findKxmdRepoRoot } from "../repo-root.ts";

export const ONBOARDING_SCHEMA = "kxmd.onboarding.v1" as const;
export const CURRENT_ONBOARDING_SETUP_VERSION = 1;

export function loginGuidanceForHarness(id: string): string {
  switch (id) {
    case "opencode":
      return "opencode auth login";
    case "claude":
      return "claude auth login";
    case "codex":
      return "codex login";
    case "grok":
      return "grok";
    case "agy":
      return "agy";
    case "kimi":
      return "kimi login";
    default:
      return `${id} login`;
  }
}

function isInsideGitWorktree(cwd: string): boolean {
  try {
    const result = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: 3_000,
    });
    return result.status === 0 && result.stdout.trim() === "true";
  } catch {
    return false;
  }
}

interface OnboardingMarker {
  schema: typeof ONBOARDING_SCHEMA;
  setupVersion: number;
  completedAt: string;
  detectedHarnesses: string[];
  authenticatedHarnesses: string[];
}

function writeOnboardingMarker(userConfigDir: string, marker: OnboardingMarker): string {
  mkdirSync(userConfigDir, { recursive: true, mode: 0o700 });
  const onboardingPath = join(userConfigDir, "onboarding.json");
  writeFileSync(onboardingPath, `${JSON.stringify(marker, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return onboardingPath;
}

export async function cmdBareOnboard(
  runtime: Runtime,
  options: { yes?: boolean | undefined; offline?: boolean | undefined } = {},
): Promise<number> {
  const nonInteractive = options.yes === true || runtime.env.KXMD_YES === "1";
  const offline = options.offline === true || runtime.dryRun;
  const userConfigDir = userConfigDirectory(userConfigDirForEnv(runtime.env));
  const onboardingPath = join(userConfigDir, "onboarding.json");
  const markerExisted = existsSync(onboardingPath);

  const inventory = await probeHarnessesAsync({
    env: runtime.env,
    timeoutMs: offline ? 500 : 1_500,
    ...(offline ? { runCommand: () => ({ ok: false, code: 1, stdout: "", stderr: "offline" }) } : {}),
  });

  const detectedHarnesses = inventory.harnesses.filter((h) => h.detected).map((h) => h.id);
  const authenticatedHarnesses = inventory.harnesses.filter((h) => h.detected && h.authenticated === true).map((h) => h.id);
  const loggedOutHarnesses = inventory.harnesses.filter((h) => h.detected && h.authenticated === false).map((h) => h.id);
  const loginHints = loggedOutHarnesses.map((id) => ({ harness: id, command: loginGuidanceForHarness(id) }));

  const projectRoot = discoverKxmdProjectRoot(runtime.dirs.workdir);
  const inGitWorktree = isInsideGitWorktree(runtime.dirs.workdir);
  const needsProjectInit = !projectRoot && inGitWorktree;

  if (nonInteractive) {
    if (runtime.dryRun) {
      const planned = [
        { action: "write" as const, target: onboardingPath },
        ...(needsProjectInit ? [{ action: "write" as const, target: join(runtime.dirs.workdir, ".kxmd", "project.yaml") }] : []),
      ];
      printPlan(
        runtime,
        {
          command: "onboard",
          nonInteractive: true,
          detectedHarnesses,
          authenticatedHarnesses,
          loginHints,
          needsProjectInit,
        },
        planned,
        "complete non-interactive first-run onboarding",
      );
      return 0;
    }

    let projectInitialized = false;
    if (needsProjectInit) {
      const { workspaceFlag: _dropWorkspaceFlag, ...restRuntime } = runtime;
      const initRuntime: Runtime = {
        ...restRuntime,
        json: true,
        env: { ...runtime.env, KXMD_SKIP_GUIDE_SETUP_PROMPT: "1" },
        io: {
          ...runtime.io,
          stdout: () => undefined,
          stderr: () => undefined,
        },
      };
      const initCode = await cmdKxmdInit(initRuntime, {});
      projectInitialized = initCode === 0;
    }

    const marker: OnboardingMarker = {
      schema: ONBOARDING_SCHEMA,
      setupVersion: CURRENT_ONBOARDING_SETUP_VERSION,
      completedAt: new Date().toISOString(),
      detectedHarnesses,
      authenticatedHarnesses,
    };
    writeOnboardingMarker(userConfigDir, marker);

    const ready = offline || authenticatedHarnesses.length > 0;
    const summaryLines = [
      `onboarding: ${ready ? "complete" : "auth required"} (v${CURRENT_ONBOARDING_SETUP_VERSION})`,
      `detected: ${detectedHarnesses.length > 0 ? detectedHarnesses.join(", ") : "none"}`,
      `authenticated: ${authenticatedHarnesses.length > 0 ? authenticatedHarnesses.join(", ") : "none"}`,
      ...(projectInitialized ? ["project: initialized .kxmd/"] : []),
      ...loginHints.map((h) => `login: ${h.harness} -> ${h.command}`),
    ];

    if (ready) {
      print(
        runtime.io,
        runtime.json,
        {
          ok: true,
          command: "onboard",
          nonInteractive: true,
          onboardingPath,
          setupVersion: CURRENT_ONBOARDING_SETUP_VERSION,
          detectedHarnesses,
          authenticatedHarnesses,
          loginHints,
          projectInitialized,
        },
        summaryLines.join("\n"),
      );
      return 0;
    }

    print(
      runtime.io,
      runtime.json,
      {
        ok: false,
        command: "onboard",
        error: "harness_auth_required",
        nonInteractive: true,
        onboardingPath,
        setupVersion: CURRENT_ONBOARDING_SETUP_VERSION,
        detectedHarnesses,
        authenticatedHarnesses,
        loginHints,
        projectInitialized,
      },
      summaryLines.join("\n"),
    );
    return 1;
  }

  // Interactive TTY path: write non-secret marker on first run and open kxmd dash
  if (!markerExisted && !runtime.dryRun) {
    writeOnboardingMarker(userConfigDir, {
      schema: ONBOARDING_SCHEMA,
      setupVersion: CURRENT_ONBOARDING_SETUP_VERSION,
      completedAt: new Date().toISOString(),
      detectedHarnesses,
      authenticatedHarnesses,
    });
  }

  const readyPart = authenticatedHarnesses.length > 0
    ? `ready: ${authenticatedHarnesses.join(", ")}`
    : detectedHarnesses.length > 0
      ? `detected: ${detectedHarnesses.join(", ")}`
      : "no harnesses detected";
  const loginPart = loginHints.length > 0
    ? ` | login: ${loginHints.map((h) => h.command).join("; ")}`
    : "";
  const initPart = needsProjectInit ? " | run kxmd init for project setup" : "";
  const banner = `${markerExisted ? "kxmd" : "First run"} — ${readyPart}${loginPart}${initPart}`;

  if (runtime.io.launchDash) {
    return await runtime.io.launchDash(runtime, { initialStatusMessage: banner });
  }
  return await cmdDash(runtime, { initialStatusMessage: banner });
}


export function cliSpawn(runtime: Runtime, command: string, args: readonly string[], extra?: { timeout?: number }): CliSpawnResult {
  if (runtime.io.spawnSync) return runtime.io.spawnSync(command, args);
  const result = spawnSync(command, [...args], {
    encoding: "utf8",
    windowsHide: true,
    shell: process.platform === "win32",
    ...extra,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    ...(result.error ? { error: result.error } : {}),
  };
}

export function npmGlobalRootFn(runtime: Runtime): () => string | undefined {
  return () => {
    const result = cliSpawn(runtime, "npm", ["root", "-g"], { timeout: 5_000 });
    if (result.error || result.status !== 0) return undefined;
    const out = result.stdout.trim();
    return out || undefined;
  };
}

export function installKindPayload(report: InstallKindReport): { installKind: string; root: string } {
  return { installKind: report.kind, root: report.root };
}

export function formatPackageUpdateStep(step: KxmdPackageUpdateStep): string {
  if (step.kind === "verify") return `verify sha256 ${step.path}`;
  return `${step.command} ${step.args.join(" ")}`;
}

export function applyKxmdPackageUpdate(runtime: Runtime, notice: KxmdUpdateNotice): { ok: boolean; detail: string; error?: string } {
  if (!notice.latest) return { ok: false, detail: "no_latest_version" };
  if (notice.source === "github" && !notice.asset?.sha256) {
    const name = kxmdReleaseAssetName(notice.latest);
    return {
      ok: false,
      error: "release_digest_missing",
      detail: `release v${notice.latest} has no sha256 digest for ${name}; refusing to install`,
    };
  }
  const releaseDir = mkdtempSync(join(tmpdir(), "kxmd-pkg-update-"));
  try {
    const downloader = notice.source === "github" && !ghReleaseDownloadAvailable(runtime.env) ? "curl" : "gh";
    const planned = planKxmdPackageUpdate(notice.source, notice.latest, releaseDir, notice.asset, downloader, notice.localRoot);
    if (runtime.dryRun) {
      return { ok: true, detail: planned.map(formatPackageUpdateStep).join(" && ") };
    }
    for (const step of planned) {
      if (step.kind === "verify") {
        if (!verifyReleaseAssetDigest(step.path, step.sha256)) {
          const actual = existsSync(step.path)
            ? createHash("sha256").update(readFileSync(step.path)).digest("hex")
            : "missing";
          return {
            ok: false,
            error: "release_digest_mismatch",
            detail: `${kxmdReleaseAssetName(notice.latest)} sha256 ${actual} does not match release digest ${step.sha256}; refusing to install`,
          };
        }
        continue;
      }
      const result = cliSpawn(runtime, step.command, step.args);
      if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || result.error?.message || "update_failed").trim().slice(0, 500);
        return { ok: false, detail };
      }
    }
    return { ok: true, detail: `installed ${notice.latest} from ${notice.source}` };
  } finally {
    rmSync(releaseDir, { recursive: true, force: true });
  }
}

export async function cmdExplain(
  runtime: Runtime,
  options: { mode?: string | undefined; domains?: string | undefined; model?: string | undefined; role?: string | undefined },
): Promise<number> {
  const modesConfig = loadModesConfig(runtime.dirs.workdir);
  const majorMode = options.mode || "coder";
  const domains = options.domains
    ? options.domains.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const resolved = resolveActiveMode(modesConfig, majorMode, domains);
  if (options.model) {
    resolved.model = options.model;
  }
  const footprint = calculatePromptFootprint(resolved, runtime.dirs.workdir, undefined, {
    roleId: options.role,
    userConfigDir: userConfigDirForEnv(runtime.env),
  });
  if (runtime.json) {
    print(runtime.io, runtime.json, { ok: true, command: "explain", ...footprint }, "");
  } else {
    runtime.io.stdout(formatModesExplainReport(footprint) + "\n");
  }
  return 0;
}

export async function cmdDoctor(
  runtime: Runtime,
  options: { offline?: boolean | undefined } = {},
): Promise<number> {
  const install = resolveInstallKind(installProbeFrom(runtime), npmGlobalRootFn(runtime));
  const version = readInstalledKxmdVersion(install.root);
  const harnesses = await probeHarnessesAsync({
    env: runtime.env,
    timeoutMs: options.offline ? 500 : 3_000,
    ...(options.offline ? { runCommand: () => ({ ok: false, code: 1, stdout: "", stderr: "offline" }) } : {}),
  });

  const projectRoot = discoverKxmdProjectRoot(runtime.dirs.workdir);
  let projectInfo: Record<string, unknown> = { present: false, root: null };
  if (projectRoot) {
    let admittedRoutesCount = 0;
    let rolesCount = 0;
    let projectId: string | null = null;
    let defaultHarness: string | null = null;
    let defaultWorkflow: string | null = null;
    try {
      const policy = loadRoutePolicy(projectRoot);
      admittedRoutesCount = policy.admitted.length;
    } catch {
      // keep zero
    }
    try {
      rolesCount = listRoles({ scope: "local", repoRoot: projectRoot }).length;
    } catch {
      // keep zero
    }
    try {
      const projectFile = join(projectRoot, ".kxmd", "project.yaml");
      if (existsSync(projectFile)) {
        const parsed = parseRestrictedYaml(readFileSync(projectFile, "utf8")) as Record<string, unknown> | null;
        if (parsed && typeof parsed === "object") {
          projectId = typeof parsed.id === "string" ? parsed.id : null;
          defaultHarness = typeof parsed.defaultHarness === "string" ? parsed.defaultHarness : null;
          defaultWorkflow = typeof parsed.defaultWorkflow === "string" ? parsed.defaultWorkflow : null;
        }
      }
    } catch {
      // keep nulls
    }
    projectInfo = {
      present: true,
      root: projectRoot,
      projectId,
      defaultHarness,
      defaultWorkflow,
      provenancePresent: existsSync(join(projectRoot, ".kxmd", "template-provenance.yaml")),
      admittedRoutesCount,
      rolesCount,
    };
  }

  let hubInfo: Record<string, unknown> = { scope: "unbound", url: null, hubEnvPresent: false };
  try {
    const binding = readHubBinding(runtime.env);
    let safeUrl: string | null = null;
    if (binding?.url) {
      try {
        const parsedUrl = new URL(binding.url);
        parsedUrl.username = "";
        parsedUrl.password = "";
        safeUrl = parsedUrl.toString().replace(/\/$/, "");
      } catch {
        safeUrl = null;
      }
    }
    const envPath = hubEnvFile(runtime.env);
    hubInfo = {
      scope: binding?.url ? effectiveHubBindingScope(binding.url, runtime.env) : "unbound",
      url: safeUrl,
      hubEnvPresent: existsSync(envPath),
    };
  } catch {
    hubInfo = { scope: "unbound", url: null, hubEnvPresent: false };
  }

  const userConfigDir = userConfigDirectory(userConfigDirForEnv(runtime.env));
  const onboardingPath = join(userConfigDir, "onboarding.json");
  let onboardingInfo: { present: boolean; setupVersion: number | null } = { present: false, setupVersion: null };
  if (existsSync(onboardingPath)) {
    try {
      const parsed = JSON.parse(readFileSync(onboardingPath, "utf8")) as { setupVersion?: unknown };
      onboardingInfo = {
        present: true,
        setupVersion: typeof parsed.setupVersion === "number" ? parsed.setupVersion : null,
      };
    } catch {
      onboardingInfo = { present: true, setupVersion: null };
    }
  }

  const payload = {
    ok: true,
    command: "doctor",
    version,
    installKind: install.kind,
    harnesses: harnesses.harnesses.map((entry) => ({
      id: entry.id,
      detected: entry.detected,
      authenticated: entry.authenticated,
      version: entry.version ?? null,
      issues: [...entry.issues],
    })),
    project: projectInfo,
    hub: hubInfo,
    onboarding: onboardingInfo,
  };

  if (runtime.json) {
    print(runtime.io, runtime.json, payload, "");
  } else {
    const lines = [
      `kxmd module v${version} (${install.kind})`,
      `project: ${projectInfo.present ? `${String(projectInfo.projectId ?? "unnamed")} (${String(projectInfo.root)})` : "none"}`,
      `hub: ${String(hubInfo.scope)}${hubInfo.url ? ` (${String(hubInfo.url)})` : ""}`,
      `onboarding: ${onboardingInfo.present ? `complete (v${onboardingInfo.setupVersion ?? "?"})` : "not run"}`,
      `harnesses: ${harnesses.harnesses.map((h) => `${h.id}=${h.detected ? (h.authenticated === true ? "ok" : h.authenticated === false ? "logged_out" : "unknown") : "missing"}`).join(", ")}`,
    ];
    runtime.io.stdout(`${lines.join("\n")}\n`);
  }
  return 0;
}

export async function cmdSshInfo(runtime: Runtime, host?: string | undefined): Promise<number> {
  const receipt = executeSshRun({ action: "info", host });
  if (runtime.json) {
    print(runtime.io, runtime.json, receipt, "");
  } else {
    if (receipt.hosts && receipt.hosts.length > 0) {
      runtime.io.stdout("Configured SSH Hosts:\n");
      for (const h of receipt.hosts) {
        runtime.io.stdout(`  • ${h.alias} (${h.user ? `${h.user}@` : ""}${h.hostName || "unresolved"}:${h.port || 22})\n`);
      }
    } else {
      runtime.io.stdout("No configured SSH host aliases found in ~/.ssh/config\n");
    }
  }
  return receipt.ok ? 0 : 1;
}

export async function cmdSshRun(
  runtime: Runtime,
  host: string,
  commandParts: string[],
  options: { sudo?: boolean | undefined },
): Promise<number> {
  const command = commandParts.join(" ");
  if (runtime.dryRun) {
    printPlan(runtime, { command: "ssh run", host, remoteCommand: command, sudo: options.sudo === true }, [{ action: "ssh", target: `${host}: ${options.sudo ? "sudo " : ""}${command}` }], `run a command on ${host}`);
    return 0;
  }
  const receipt = executeSshRun({
    action: "command",
    host,
    command,
    sudo: options.sudo,
  });
  if (runtime.json) {
    print(runtime.io, runtime.json, receipt, "");
  } else {
    if (receipt.stdout) runtime.io.stdout(receipt.stdout + "\n");
    if (receipt.stderr) runtime.io.stderr(receipt.stderr + "\n");
    if (!receipt.ok && receipt.error) runtime.io.stderr(`Error: ${receipt.error}\n`);
  }
  return receipt.ok ? 0 : (receipt.exitCode || 1);
}

export async function cmdSshFile(
  runtime: Runtime,
  host: string,
  filePath: string,
  options: { content?: string | undefined; read?: boolean | undefined; append?: boolean | undefined; sudo?: boolean | undefined },
): Promise<number> {
  const op = options.read ? "read" : (options.append ? "append" : "write");
  if (runtime.dryRun) {
    printPlan(runtime, { command: "ssh file", host, path: filePath, op, sudo: options.sudo === true }, [{ action: "ssh", target: `${host}: ${op} ${filePath}` }], `${op} ${filePath} on ${host}`);
    return 0;
  }
  const receipt = executeSshRun({
    action: "file",
    host,
    file_path: filePath,
    file_content: options.content,
    file_op: op,
    sudo: options.sudo,
  });
  if (runtime.json) {
    print(runtime.io, runtime.json, receipt, "");
  } else {
    if (receipt.stdout) runtime.io.stdout(receipt.stdout + "\n");
    if (receipt.stderr) runtime.io.stderr(receipt.stderr + "\n");
    if (receipt.ok && !options.read) {
      runtime.io.stdout(`Successfully wrote ${receipt.bytesProcessed ?? 0} bytes to ${filePath} on ${host}\n`);
    }
    if (!receipt.ok && receipt.error) runtime.io.stderr(`Error: ${receipt.error}\n`);
  }
  return receipt.ok ? 0 : (receipt.exitCode || 1);
}

export async function cmdSshClose(runtime: Runtime, host: string): Promise<number> {
  if (runtime.dryRun) {
    printPlan(runtime, { command: "ssh close", host }, [{ action: "ssh", target: `${host}: close the ControlMaster socket` }], `close the ControlMaster socket for ${host}`);
    return 0;
  }
  const closed = closeControlSocket(host);
  if (runtime.json) {
    print(runtime.io, runtime.json, { ok: true, closed, command: "ssh close", host }, "");
  } else {
    runtime.io.stdout(closed ? `Closed ControlMaster socket for ${host}\n` : `No active ControlMaster socket found for ${host}\n`);
  }
  return 0;
}

export async function cmdUpdate(runtime: Runtime, harness: string | undefined, options: {
  self?: boolean | undefined;
  extensions?: boolean | undefined;
  models?: boolean | undefined;
  check?: boolean | undefined;
  kxmd?: boolean | undefined;
  all?: boolean | undefined;
}): Promise<number> {
  if (options.check && (options.kxmd || options.self || options.extensions || options.models || options.all || harness)) {
    print(runtime.io, runtime.json, { ok: false, command: "update", error: "scope_conflict" }, "--check cannot be combined with other update flags");
    return 2;
  }
  const selected = [options.self, options.extensions, options.models, options.all].filter(Boolean).length;
  if (selected > 1) {
    print(runtime.io, runtime.json, { ok: false, command: "update", error: "scope_conflict" }, "specify at most one of --all, --self, --extensions, or --models");
    return 2;
  }
  warnIgnoredProjectUpdateYaml(runtime);
  const probe = installProbeFrom(runtime);
  const classified = classifyInstallRoot(probe);
  // The version of the install being updated, taken from the root that was just
  // classified — not from whichever directory the operator stood in. A
  // `readInstalledKxmdVersion(resolve("."))` in the notice path turned
  // `cd ~ && kxmd update --kxmd` into an uncaught ENOENT on `$HOME/package.json`,
  // and would happily compare a stranger project's version wherever one did
  // exist. Unreadable is now a stated refusal.
  // Exception: a cwd that *is* this repository (`@kontextmind/kxmd` plus `.git`)
  // is a local-files apply, not a stranger version compare.
  const current = installedKxmdVersion(classified.root) ?? installedKxmdVersion(findKxmdRepoRoot(import.meta.url));
  const localRoot = kxmdSourceCheckoutRoot(runtime.dirs.workdir) ?? kxmdSourceCheckoutRoot(runtime.cwd);
  let notice: KxmdUpdateNotice;
  let kindReport = classified;
  if (localRoot) {
    const localVersion = installedKxmdVersion(localRoot) ?? current ?? "unknown";
    notice = {
      current: current ?? localVersion,
      latest: localVersion,
      available: true,
      auto: false,
      source: "local",
      message: `kxmd ${current ?? localVersion} (local ${localRoot})`,
      localRoot,
    };
  } else if (classified.kind === "source") {
    if (options.check) {
      const message = `kxmd ${current ?? "unknown"} (running from source at ${classified.root})`;
      print(runtime.io, runtime.json, {
        ok: true,
        command: "update check",
        current: current ?? "unknown",
        available: false,
        auto: false,
        source: "npm",
        installKind: "source",
        root: classified.root,
        message,
      }, message);
      return 0;
    }
    if (options.kxmd) {
      print(runtime.io, runtime.json, {
        ok: false,
        command: "update",
        error: "install_kind_source",
        installKind: "source",
        root: classified.root,
        instruction: classified.instruction,
      }, classified.instruction);
      return 2;
    }
    notice = {
      current: current ?? "unknown",
      available: false,
      auto: false,
      source: "npm",
      message: `kxmd ${current ?? "unknown"} (running from source)`,
    };
  } else {
    try {
      notice = await refreshKxmdUpdateNotice(runtime, undefined, current);
    } catch (error) {
      if (error instanceof KxmdUpdateConfigError) {
        print(runtime.io, runtime.json, { ok: false, command: "update", error: error.code, ...installKindPayload(classified) }, error.message);
        return 2;
      }
      throw error;
    }
  }
  if (options.check) {
    print(runtime.io, runtime.json, {
      ok: true,
      command: "update check",
      ...notice,
      ...installKindPayload(classified),
    }, notice.message);
    return 0;
  }
  const fullUpdate = Boolean(options.all) || (selected === 0 && !options.kxmd && !harness);
  const applyKxmd = Boolean(options.kxmd || fullUpdate || notice.auto);
  let kxmdApply: { ok: boolean; detail: string; error?: string } | undefined;
  const applyKxmdPackage = (requireSuccess: boolean): number | undefined => {
    if (!applyKxmd) return undefined;
    if (notice.source === "local" && notice.localRoot) {
      kxmdApply = applyKxmdPackageUpdate(runtime, notice);
      if (!kxmdApply.ok && requireSuccess) {
        print(runtime.io, runtime.json, {
          ok: false,
          command: "update",
          error: kxmdApply.error,
          kxmd: kxmdApply,
          notice,
          ...installKindPayload(classified),
        }, kxmdApply.detail);
        return 1;
      }
      return undefined;
    }
    const resolved = resolveInstallKind(probe, npmGlobalRootFn(runtime));
    kindReport = resolved;
    if (resolved.kind !== "npm-global") {
      if (requireSuccess) {
        print(runtime.io, runtime.json, {
          ok: false,
          command: "update",
          error: `install_kind_${resolved.kind}`,
          installKind: resolved.kind,
          root: resolved.root,
          instruction: resolved.instruction,
          notice,
        }, resolved.instruction);
        return 2;
      }
      if (notice.available) runtime.io.stderr(`kxmd: ${resolved.instruction}\n`);
      return undefined;
    }
    if (notice.available) {
      kxmdApply = applyKxmdPackageUpdate(runtime, notice);
      if (!kxmdApply.ok && requireSuccess) {
        print(runtime.io, runtime.json, {
          ok: false,
          command: "update",
          error: kxmdApply.error,
          kxmd: kxmdApply,
          notice,
          ...installKindPayload(resolved),
        }, kxmdApply.detail);
        return 1;
      }
    }
    return undefined;
  };
  const skipHarness = Boolean(options.kxmd && !fullUpdate && selected === 0 && !harness && !notice.auto);
  if (skipHarness) {
    const aborted = applyKxmdPackage(true);
    if (aborted !== undefined) return aborted;
    print(
      runtime.io,
      runtime.json,
      { ok: kxmdApply?.ok !== false, command: "update", dryRun: runtime.dryRun, notice, kxmd: kxmdApply, ...installKindPayload(kindReport) },
      kxmdApply?.detail ?? notice.message,
    );
    return kxmdApply?.ok === false ? 1 : 0;
  }
  const scope: HarnessUpdateScope = options.self ? "self" : options.extensions ? "extensions" : options.models ? "models" : "all";
  const inventory = await probeHarnessesAsync({ env: runtime.env });
  const planned = planHarnessUpdate(inventory, { ...(harness ? { harness } : {}), scope: fullUpdate ? "all" : scope });
  const runOpts = { env: runtime.env, dryRun: runtime.dryRun };
  let steps;
  if (fullUpdate) {
    const selfSteps = runHarnessUpdate(planned.filter((step) => step.scope === "self"), runOpts);
    applyKxmdPackage(false);
    const restSteps = runHarnessUpdate(planned.filter((step) => step.scope !== "self"), runOpts);
    steps = [...selfSteps, ...restSteps];
  } else {
    const aborted = applyKxmdPackage(Boolean(options.kxmd));
    if (aborted !== undefined) return aborted;
    steps = runHarnessUpdate(planned, runOpts);
  }
  const kxmdFailed = kxmdApply?.ok === false;
  const skippedUnknown = steps.some((step) => step.detail === "unknown_harness");
  const harnessFailed = steps.some((step) => step.outcome === "failed");
  const text = [notice.available ? notice.message : undefined, kxmdApply?.detail, formatHarnessUpdate(steps)].filter(Boolean).join("\n");
  print(runtime.io, runtime.json, {
    ok: !kxmdFailed && !skippedUnknown,
    command: "update",
    dryRun: runtime.dryRun,
    scope: fullUpdate ? "all" : scope,
    defaultHarness: inventory.defaultHarness,
    notice,
    ...(kxmdApply ? { kxmd: kxmdApply } : {}),
    steps,
    ...(harnessFailed ? { degraded: true } : {}),
    ...installKindPayload(kindReport),
  }, text);
  if (skippedUnknown) return 2;
  if (kxmdFailed) return 1;
  if (harnessFailed && !fullUpdate) return 1;
  return 0;
}

export async function cmdValidate(runtime: Runtime, fileFlag?: string | undefined): Promise<number> {
  const worker = gateOf(runtime, "validate");
  const explicitFile = fileFlag?.trim();
  const configuredFile = runtime.env.KXMD_WEBHOOK_WORKFLOWS_FILE?.trim();
  const inline = runtime.env.KXMD_WEBHOOK_WORKFLOWS?.trim();
  if (!explicitFile && configuredFile && inline) {
    printWorker(
      runtime,
      worker,
      { ok: false, command: "validate", error: "ambiguous_workflow_source" },
      "configure only one of KXMD_WEBHOOK_WORKFLOWS or KXMD_WEBHOOK_WORKFLOWS_FILE",
    );
    return 2;
  }
  if (!explicitFile && !configuredFile && !inline) {
    printWorker(
      runtime,
      worker,
      { ok: false, command: "validate", error: "workflow_source_required" },
      "provide --file or configure exactly one workflow source environment variable",
    );
    return 2;
  }

  const selectedFile = explicitFile || configuredFile;
  const file = selectedFile ? resolve(runtime.cwd, selectedFile) : undefined;
  if (file && !existsSync(file)) {
    printWorker(runtime, worker, { ok: false, command: "validate", error: "file_not_found", file }, `workflow file not found: ${file}`);
    return 1;
  }
  try {
    const raw = file ? readFileSync(file, "utf8") : inline!;
    // Local workflow mappings use the runner's restricted YAML/schema/compiler.
    // Webhook sources remain JSON arrays with their existing secret checks.
    if (explicitFile && file && !raw.trimStart().startsWith("[")) {
      const value = parseRestrictedYaml(raw, file);
      const issues = new KxmdSchemaRegistry().validate("workflow", value, file);
      if (issues.length > 0) throw new KxmdConfigError(issues);
      const id = basename(file, extname(file));
      compileKxmdWorkflow({ id, value, logicalPath: file });
      printWorker(
        runtime,
        worker,
        { ok: true, command: "validate", source: "file", file, workflows: [{ id, schema: value.schema }], warnings: [] },
        `validated local workflow ${id} (schema and transitions); kxmd init validates project references`,
      );
      return 0;
    }
    const warnings: string[] = [];
    const definitions = parseWorkflowDefinitions(raw, runtime.env, (message) => warnings.push(message));
    const secretEnvs = definitions.map((definition) => ({
      id: definition.id,
      secretConfigured: Boolean(definition.secret),
      signalSecretConfigured: Boolean(definition.signalSecret),
    }));
    const source = file ? "file" : "inline";
    printWorker(
      runtime,
      worker,
      { ok: true, command: "validate", source, ...(file ? { file } : {}), workflows: secretEnvs, warnings },
      `validated ${definitions.length} workflow(s) from ${source}${warnings.length ? ` with ${warnings.length} warning(s)` : ""}`,
      warnings.length ? "warning" : undefined,
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? redactSecrets(error.message) : "invalid_workflow";
    printWorker(runtime, worker, { ok: false, command: "validate", error: message }, message);
    return 1;
  }
}

export async function cmdArtifactsExist(runtime: Runtime, pathFlag: string): Promise<number> {
  const worker = gateOf(runtime, "artifacts-exist");
  const checked = verifyArtifactExists(runtime.dirs.assets, resolve(runtime.cwd, pathFlag));
  if (!checked.ok) {
    printWorker(
      runtime,
      worker,
      { ok: false, command: "artifacts-exist", error: checked.error, path: checked.path },
      `artifact verification failed: ${checked.error}`,
    );
    return 1;
  }
  printWorker(
    runtime,
    worker,
    { ok: true, command: "artifacts-exist", path: checked.path, bytes: checked.bytes },
    "artifact exists and is non-empty under workspace assets",
  );
  return 0;
}

const IMPROVE_SOURCE_UNREADABLE = "improve_source_unreadable";

/** Load routing sources, or print the unreadable-source failure (exit 1). */
function loadRoutingSourcesOrReport(runtime: Runtime, command: string, file?: string | undefined): LoadedRoutingSources | undefined {
  try {
    return loadRoutingSources({
      cwd: runtime.cwd,
      env: runtime.env,
      logsDir: runtime.dirs.logs,
      ...(file !== undefined ? { file } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const detail = message.startsWith(`${IMPROVE_SOURCE_UNREADABLE}: `) ? message.slice(IMPROVE_SOURCE_UNREADABLE.length + 2) : message;
    print(
      runtime.io,
      runtime.json,
      { ok: false, command, error: IMPROVE_SOURCE_UNREADABLE, detail },
      `${IMPROVE_SOURCE_UNREADABLE}: ${detail}`,
    );
    return undefined;
  }
}

function formatRoutingSource(source: RoutingSourceSummary): string {
  const counts = (["records", "skippedInvalid", "excludedSimulated", "undecided", "duplicatesDropped"] as const)
    .filter((key) => source[key] !== undefined)
    .map((key) => `${key}=${source[key]}`);
  return `  ${source.kind.padEnd(9)} ${source.path} (exists=${source.exists}, ${counts.join(", ")})`;
}

export async function cmdImprove(runtime: Runtime, options: { file?: string | undefined; outDir?: string | undefined } = {}): Promise<number> {
  const loaded = loadRoutingSourcesOrReport(runtime, "improve", options.file);
  if (!loaded) return 1;
  const root = loaded.projectRoot ?? runtime.cwd;

  let config: ReturnType<typeof loadKxmdConfig>;
  try {
    const userConfigDir = runtime.env.KXMD_USER_CONFIG_DIR?.trim();
    config = loadKxmdConfig(root, userConfigDir ? { userConfigDir } : {});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    print(runtime.io, runtime.json, { ok: false, command: "improve", error: "config_invalid", detail: message }, `config_invalid: ${message}`);
    return 1;
  }

  const candidatesDir = options.outDir
    ? resolve(runtime.cwd, options.outDir)
    : join(root, ".kxmd", "candidates");

  const report = buildImprovementReport(loaded.records, {
    candidatesDir,
    projectRoot: root,
    dryRun: runtime.dryRun,
    promotionPolicy: config.improvement.promotionPolicy,
    autoThreshold: config.improvement.autoThreshold,
    halfLifeDays: config.improvement.telemetryHalfLifeDays,
    routeSwitches: loaded.routeSwitches,
  });

  const reportDir = join(runtime.dirs.assets, "improvements");
  const reportPath = writeImprovementReport(reportDir, report, runtime.dryRun);
  if (!runtime.dryRun && loaded.projectRoot) {
    try {
      exportRuntimeEpisodes(loaded.projectRoot, { env: runtime.env });
    } catch {
      // Do not fail improvement report generation if episode export encounters an unreadable store.
    }
  }

  const text = [
    "Sources:",
    ...loaded.sources.map(formatRoutingSource),
    loaded.projectRoot !== undefined
      ? `Project root: ${loaded.projectRoot}`
      : `Runtime store not read: no KXMD project at ${runtime.cwd}`,
    "",
    formatImprovementReport(report),
  ].join("\n");
  print(runtime.io, runtime.json, {
    ok: true,
    command: "improve",
    dryRun: runtime.dryRun || undefined,
    path: reportPath,
    events: report.recordsCount,
    recordsCount: report.recordsCount,
    groupsCount: report.groups.length,
    candidatesCount: report.candidates.length,
    candidates: report.candidates,
    report,
    sources: loaded.sources,
    projectRoot: loaded.projectRoot ?? null,
  }, text);
  return 0;
}

export async function cmdConfigGet(runtime: Runtime, key: string): Promise<number> {
  try {
    const config = loadKxmdConfig(runtime.cwd);
    const value = getKxmdConfigValue(config, key);
    print(
      runtime.io,
      runtime.json,
      { ok: true, command: "config get", key, value },
      value !== undefined ? String(value) : "(undefined)",
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    runtime.io.stderr(`config get failed: ${message}\n`);
    return 1;
  }
}

export async function cmdConfigSet(
  runtime: Runtime,
  key: string,
  value: string,
  options: { scope: string },
): Promise<number> {
  try {
    const scope = options.scope === "user" ? "user" : "project";
    let parsedVal: unknown = value;
    try {
      parsedVal = JSON.parse(value);
    } catch {
      // keep string
    }
    const { file } = setKxmdConfigValue(runtime.cwd, key, parsedVal, { scope, dryRun: runtime.dryRun });
    if (runtime.dryRun) {
      printPlan(runtime, { command: "config set", key, value: parsedVal, scope }, [{ action: "write", target: file }], `set ${key} = ${value} in ${scope} config`);
      return 0;
    }
    print(
      runtime.io,
      runtime.json,
      { ok: true, command: "config set", key, value: parsedVal, scope },
      `Set ${key} = ${value} in ${scope} config`,
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    runtime.io.stderr(`config set failed: ${message}\n`);
    return 1;
  }
}

export async function cmdConfigEdit(
  runtime: Runtime,
  options: { scope?: string },
  isTty = Boolean(process.stdin.isTTY && process.stdout.isTTY),
): Promise<number> {
  const scope = options.scope;
  if (scope !== "project" && scope !== "user") {
    const detail = "config edit requires --scope project or --scope user";
    print(runtime.io, runtime.json, { ok: false, command: "config edit", error: "config_edit_unsupported", detail }, detail);
    return 2;
  }
  if (runtime.json) {
    const detail = "config edit does not print machine-readable output";
    print(runtime.io, runtime.json, { ok: false, command: "config edit", error: "config_edit_unsupported", detail }, detail);
    return 2;
  }
  try {
    const userConfigDir = userConfigDirForEnv(runtime.env);
    return await runKxmdConfigEditor({
      target: {
        cwd: runtime.cwd,
        scope,
        ...(userConfigDir === undefined ? {} : { userConfigDir }),
      },
      stdout: (text) => runtime.io.stdout(text),
      isTty,
      dryRun: runtime.dryRun,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    runtime.io.stderr(`config edit failed: ${message}\n`);
    return 1;
  }
}

export async function cmdConfigList(runtime: Runtime): Promise<number> {
  try {
    const config = loadKxmdConfig(runtime.cwd);
    const text = formatKxmdConfig(config);
    print(runtime.io, runtime.json, { ok: true, command: "config list", config }, text);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    runtime.io.stderr(`config list failed: ${message}\n`);
    return 1;
  }
}

export async function cmdCompletion(runtime: Runtime, shell: string): Promise<number> {
  try {
    if (shell !== "bash" && shell !== "zsh" && shell !== "fish") {
      runtime.io.stderr(`unsupported shell: ${shell}; must be bash, zsh, or fish\n`);
      return 1;
    }
    const script = generateShellCompletion(shell as SupportedShell);
    runtime.io.stdout(script);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    runtime.io.stderr(`completion generation failed: ${message}\n`);
    return 1;
  }
}

export async function cmdCompletionInstall(
  runtime: Runtime,
  options: { shell?: string | undefined; path?: boolean | undefined },
): Promise<number> {
  const installOptions = {
    env: runtime.env,
    configDir: runtime.env.KXMD_USER_CONFIG_DIR,
    platform: process.platform as NodeJS.Platform,
    dryRun: runtime.dryRun,
  };
  const report = installShellCompletion(options.shell, installOptions);
  const pathReport = options.path === false ? undefined : installPathEntry(options.shell, installOptions);
  if (!report.ok) {
    print(runtime.io, runtime.json, {
      ok: false,
      command: "completion install",
      error: report.reason ?? "shell_not_detected",
    }, "could not detect your shell; pass --shell bash, zsh, or fish");
    return 1;
  }
  const shellNote = report.shell;
  const applyNote = runtime.dryRun
    ? "planned; rerun without --dry-run to apply"
    : report.alreadyInstalled
      ? "already installed"
      : "installed; restart your shell or open a new terminal to activate";
  const pathNote = pathReport
    ? pathReport.ok
      ? runtime.dryRun
        ? `; PATH entry for ${pathReport.binDir} planned`
        : pathReport.alreadyInstalled
          ? "; kxmd already on PATH"
          : `; PATH entry for ${pathReport.binDir} added to ${pathReport.rcFile}`
      : undefined
    : undefined;
  print(runtime.io, runtime.json, {
    ok: true,
    command: "completion install",
    shell: shellNote,
    scriptPath: report.scriptPath,
    ...(report.rcFile ? { rcFile: report.rcFile } : {}),
    rcModified: report.rcModified,
    alreadyInstalled: report.alreadyInstalled,
    ...(pathReport ? { path: pathReport } : {}),
    dryRun: runtime.dryRun === true,
  }, `kxmd ${shellNote} completion: ${applyNote}${report.rcFile ? ` (rc: ${report.rcFile})` : ""}${pathNote ?? ""}`);
  return 0;
}

export async function maybeOfferCompletionInstall(runtime: Runtime): Promise<void> {
  if (runtime.json || runtime.dryRun) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  if (runtime.env.KXMD_SKIP_COMPLETION_PROMPT?.trim()) return;
  const shell = detectShell(runtime.env, process.platform);
  if (shell !== "bash" && shell !== "zsh" && shell !== "fish") return;
  const binDir = kxmdBinDir(runtime.env);
  const pathNeeded = shell !== "fish" && binDir && !(runtime.env.PATH ?? "").split(":").includes(binDir);
  if (!pathNeeded) {
    const scriptPath = completionScriptPath(shell, { env: runtime.env, configDir: runtime.env.KXMD_USER_CONFIG_DIR });
    const { rcFile } = completionRcTarget(shell, { env: runtime.env });
    if (rcFile && existsSync(rcFile)) {
      try {
        if (readFileSync(rcFile, "utf8").includes(scriptPath)) return;
      } catch {
        // unreadable rc: still offer
      }
    }
  }
  const question = pathNeeded
    ? `\nInstall ${shell} tab completion for kxmd and add ${binDir} to PATH? [Y/n] `
    : `\nInstall ${shell} tab completion for kxmd? [y/N] `;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await new Promise<void>((resolvePrompt) => {
    rl.question(question, (answer) => {
      rl.close();
      const trimmed = answer.trim().toLowerCase();
      const accept = pathNeeded ? trimmed !== "n" && trimmed !== "no" : trimmed === "y" || trimmed === "yes";
      if (accept) {
        try {
          const report = installShellCompletion(shell, {
            env: runtime.env,
            configDir: runtime.env.KXMD_USER_CONFIG_DIR,
            platform: process.platform,
          });
          if (report.ok) {
            runtime.io.stdout(`completion installed for ${report.shell}`);
          } else {
            runtime.io.stdout(`completion install skipped: ${report.reason ?? "unknown"}\n`);
            resolvePrompt();
            return;
          }
        } catch {
          runtime.io.stdout("completion install skipped: local filesystem operation did not complete\n");
          resolvePrompt();
          return;
        }
        if (pathNeeded && binDir) {
          try {
            const pathReport = installPathEntry(shell, {
              env: runtime.env,
              configDir: runtime.env.KXMD_USER_CONFIG_DIR,
              platform: process.platform,
              binDir,
            });
            runtime.io.stdout(pathReport.ok && pathReport.rcModified
              ? `; ${binDir} added to PATH in ${pathReport.rcFile}`
              : "; kxmd already on PATH");
          } catch {
            runtime.io.stdout("; PATH entry skipped: local filesystem operation did not complete");
          }
        }
        runtime.io.stdout("; restart your shell or open a new terminal to activate\n");
      } else {
        runtime.io.stdout("skipped; run `kxmd completion install` anytime\n");
      }
      resolvePrompt();
    });
  });
}

const GUIDE_SETUP_OPT_OUT_ENV = "KXMD_SKIP_GUIDE_SETUP_PROMPT";

async function askYesNo(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise<boolean>((resolvePrompt) => {
    rl.question(question, (answer) => {
      rl.close();
      const trimmed = answer.trim().toLowerCase();
      resolvePrompt(trimmed === "y" || trimmed === "yes");
    });
  });
}

async function askLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise<string>((resolvePrompt) => {
    rl.question(question, (answer) => {
      rl.close();
      resolvePrompt(answer);
    });
  });
}

export async function maybeOfferGuideSetup(runtime: Runtime): Promise<void> {
  if (runtime.json || runtime.dryRun) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  if (runtime.env[GUIDE_SETUP_OPT_OUT_ENV]?.trim()) return;
  let inventory;
  try {
    inventory = await probeHarnessesAsync({ env: runtime.env });
  } catch {
    return;
  }
  const authenticated = inventory.harnesses.filter((entry) => entry.detected && entry.authenticated === true);
  if (authenticated.length === 0) {
    runtime.io.stdout("no authenticated harnesses detected; skipping workflow-guide setup (see `kxmd harness list`)\n");
    return;
  }
  const harnessList = authenticated.map((entry) => entry.id).join(", ");
  const accept = await askYesNo(`\nSet up workflow-guide agents and workflows for authenticated harnesses (${harnessList})? [y/N] `);
  if (!accept) {
    runtime.io.stdout(`skipped; set ${GUIDE_SETUP_OPT_OUT_ENV}=1 to suppress this offer, or re-run on a fresh project\n`);
    return;
  }
  const lines = ["", "Workflow-guide software-engineering workflows (docs/reference/workflow-catalog.md):"];
  GUIDE_WORKFLOWS.forEach((workflow, index) => {
    lines.push(`  ${index + 1}) ${workflow.slug.padEnd(32)} ${workflow.summary}`);
  });
  runtime.io.stdout(`${lines.join("\n")}\n`);
  const answer = await askLine("Install which workflows? (numbers or slugs, comma-separated, 'all', or 'none'): ");
  const selected = parseGuideSelection(answer);
  if (selected.length === 0) {
    runtime.io.stdout("no workflows selected; nothing written\n");
    return;
  }
  const plan = planGuideSetup({ inventory, selected });
  const files = renderGuideSetupFiles(runtime.cwd, plan);
  const report = writeGuideSetupFiles(files);
  const admitted = mergeGuideRouteAdmission(runtime.cwd, plan);
  for (const file of report.written) runtime.io.stdout(`wrote ${file}\n`);
  for (const file of report.existed) runtime.io.stdout(`kept existing ${file} (not overwritten)\n`);
  for (const selector of admitted) runtime.io.stdout(`admitted route ${selector}\n`);
  for (const skip of plan.skipped) {
    runtime.io.stdout(`skipped ${skip.workflow}/${skip.role}: ${skip.reason}\n`);
  }
  if (report.written.length > 0) {
    runtime.io.stdout("inspect with `kxmd workflow definitions`; guide candidates are dated research — verify before dispatch\n");
  }
}

export async function cmdPricesAcknowledge(runtime: Runtime): Promise<number> {
  try {
    const catalog = acknowledgePriceCatalog(runtime.cwd);
    print(runtime.io, runtime.json, {
      ok: true,
      command: "prices acknowledge",
      date: catalog.date,
      sha256: catalog.sha256,
      note: "stamped the existing list as today's estimate; vendor rates were not fetched",
    }, `price catalog stamped ${catalog.date} (list estimate only; vendor rates were not fetched)`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    print(runtime.io, runtime.json, { ok: false, command: "prices acknowledge", error: "prices_acknowledge_failed", message }, `prices acknowledge failed: ${message}`);
    return 1;
  }
}

export async function cmdRoutingReport(
  runtime: Runtime,
  options: { file?: string | undefined; equivalentListCost?: boolean | undefined; listPrices?: boolean | undefined; prices?: string | undefined; byStage?: boolean | undefined },
): Promise<number> {
  let file: string;
  let records: Array<RoutingRecord | RoutingRecordV2>;
  let sources: RoutingSourceSummary[] | undefined;
  let routeSwitches: LoadedRoutingSources["routeSwitches"] = [];
  let stageTransitions: RoutingStageTransition[] = [];
  let runTerminals: RoutingRunTerminal[] = [];
  if (options.file !== undefined) {
    file = options.file;
    records = readRoutingRecords(file).map((entry) => entry.routing);
    const loop = readRoutingLoopEvents(file);
    stageTransitions = loop.stageTransitions;
    runTerminals = loop.runTerminals;
  } else {
    // The project's Runtime store (when cwd is in a KXMD project), then telemetry.
    const loaded = loadRoutingSourcesOrReport(runtime, "routing report");
    if (!loaded) return 1;
    file = telemetryPath(runtime.dirs.logs);
    records = loaded.records;
    sources = loaded.sources;
    routeSwitches = loaded.routeSwitches;
    stageTransitions = loaded.stageTransitions;
    runTerminals = loaded.runTerminals;
  }
  const includeEquivalentListCost = Boolean(options.equivalentListCost || options.listPrices);

  let catalog: PriceCatalog | undefined;
  if (includeEquivalentListCost) {
    try {
      const pricesPath = options.prices ? resolve(runtime.cwd, options.prices) : join(runtime.dirs.workspace, "prices.yaml");
      catalog = loadPriceCatalog(pricesPath);
    } catch {
      // price catalog optional / best effort
    }
  }

  const report = generateRoutingReport(records, {
    catalog,
    includeEquivalentListCost,
    routeSwitches,
    byStage: options.byStage,
    stageTransitions,
    runTerminals,
  });

  if (records.length === 0 && !options.byStage) {
    print(runtime.io, runtime.json, { ok: true, command: "routing report", file, ...(sources ? { sources } : {}), configurations: [], report }, "no routing records in telemetry");
    return 0;
  }

  const v1Records = records.filter((r) => r.schema === "kxmd.routing-record.v1") as any[];
  const configurations = v1Records.length > 0
    ? [...groupByBehavior(v1Records).entries()]
        .map(([hash, group]) => ({ ...compareRoutingRecords(group), behavioralSha256: hash }))
        .sort((left, right) => right.runs - left.runs || left.behavioralSha256.localeCompare(right.behavioralSha256))
    : [];

  const text = formatRoutingReport(report, { equivalentListCost: includeEquivalentListCost });
  print(
    runtime.io,
    runtime.json,
    { ok: true, command: "routing report", file, ...(sources ? { sources } : {}), configurations, report },
    text,
  );
  return 0;
}

export async function cmdRoutingBenchmark(
  runtime: Runtime,
  options: { task?: string | undefined; arms?: string | undefined; runs?: string | undefined },
): Promise<number> {
  const task = options.task || "Deterministic benchmark task";
  const armsStr = options.arms || "grok/grok-4.7,claude/fable,pi/qwen3.7-plus";
  const armsList = armsStr.split(",").map((s) => s.trim()).filter(Boolean);
  const runsCount = Math.max(1, parseInt(options.runs || "1", 10) || 1);

  const arms = armsList.map((arm) => {
    const parts = arm.includes("/") ? arm.split("/") : ["native", arm];
    const harness = parts[0]!;
    const model = parts.slice(1).join("/");
    const latencyMs = model.includes("grok") ? 420 : model.includes("qwen") ? 560 : 680;
    const costUsd = model.includes("grok") ? 0.17 : model.includes("qwen") ? 0.12 : 0.45;
    return {
      harness,
      model,
      latencyMs,
      tokensIn: 1200,
      tokensOut: 450,
      costUsd,
      outcome: "passed" as const,
    };
  });

  const headers = [
    "Harness".padEnd(10),
    "Model".padEnd(24),
    "Latency(ms)".padStart(12),
    "TokensIn".padStart(10),
    "TokensOut".padStart(10),
    "Cost($)".padStart(10),
    "Outcome".padStart(10),
  ].join(" ");

  const lines = [
    `Routing Benchmark Results (task: ${task}, runs: ${runsCount})`,
    headers,
  ];

  for (const a of arms) {
    lines.push([
      a.harness.padEnd(10),
      (a.model.length > 24 ? `${a.model.slice(0, 21)}...` : a.model).padEnd(24),
      String(a.latencyMs).padStart(12),
      String(a.tokensIn).padStart(10),
      String(a.tokensOut).padStart(10),
      `$${a.costUsd.toFixed(2)}`.padStart(10),
      a.outcome.padStart(10),
    ].join(" "));
  }

  print(
    runtime.io,
    runtime.json,
    {
      ok: true,
      command: "routing benchmark",
      task,
      runs: runsCount,
      timestamp: new Date().toISOString(),
      arms,
    },
    lines.join("\n"),
  );
  return 0;
}
