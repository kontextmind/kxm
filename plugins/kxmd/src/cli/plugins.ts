import { spawnSync } from "node:child_process";
import { findKxmdRepoRoot } from "../repo-root.ts";
import { probeHarnesses } from "../harness.ts";
import { print, type CliSpawnResult, type Runtime } from "./types.ts";

export type PluginHarnessId = "opencode" | "claude";

export const PLUGIN_SUPPORTED_HARNESSES: readonly PluginHarnessId[] = Object.freeze(["opencode", "claude"]);

export interface PluginInstallOptions {
  all?: boolean | undefined;
  claude?: boolean | undefined;
  opencode?: boolean | undefined;
}

export interface PluginInstallHarnessResult {
  harness: string;
  status: "passed" | "failed" | "would" | "skipped";
  command?: string | undefined;
  args?: readonly string[] | undefined;
  detail?: string | undefined;
  error?: string | undefined;
}

function spawnHarness(runtime: Runtime, command: string, args: readonly string[]): CliSpawnResult {
  return runtime.io.spawnSync
    ? runtime.io.spawnSync(command, args)
    : spawnSync(command, args, { encoding: "utf8", windowsHide: true, env: runtime.env });
}

function spawnFailed(run: CliSpawnResult): boolean {
  return Boolean(run.error) || run.status !== 0;
}

function spawnFailureDetail(run: CliSpawnResult, fallback: string): string {
  return (run.stderr || run.stdout || run.error?.message || fallback).trim();
}

export async function cmdPluginInstall(
  runtime: Runtime,
  options: PluginInstallOptions,
): Promise<number> {
  const repoRoot = findKxmdRepoRoot(import.meta.url);
  const env = runtime.env.PATH ? runtime.env : { ...process.env, ...runtime.env };
  const inventory = probeHarnesses({ env });

  const isExplicit = Boolean(options.claude || options.opencode);
  const requestedHarnesses: PluginHarnessId[] = [];
  if (options.opencode) requestedHarnesses.push("opencode");
  if (options.claude) requestedHarnesses.push("claude");

  const targetHarnesses: readonly PluginHarnessId[] = isExplicit
    ? requestedHarnesses
    : PLUGIN_SUPPORTED_HARNESSES;

  const results: PluginInstallHarnessResult[] = [];

  for (const harnessId of targetHarnesses) {
    const status = inventory.harnesses.find((h) => h.id === harnessId);
    const detected = Boolean(status?.detected && status?.command);

    if (!detected) {
      if (isExplicit) {
        results.push({
          harness: harnessId,
          status: "failed",
          error: "harness_not_detected",
          detail: `${harnessId} harness is not installed or not found on PATH`,
        });
      }
      continue;
    }

    const command = status!.command!;

    if (harnessId === "opencode") {
      const args = ["plugin", "add", repoRoot];
      if (runtime.dryRun) {
        results.push({
          harness: "opencode",
          status: "would",
          command,
          args,
          detail: `would install kxmd plugin into opencode: ${command} ${args.join(" ")}`,
        });
      } else {
        const run = spawnHarness(runtime, command, args);
        if (spawnFailed(run)) {
          results.push({
            harness: "opencode",
            status: "failed",
            command,
            args,
            error: run.error?.message || "install_failed",
            detail: spawnFailureDetail(run, "opencode plugin add exited with error"),
          });
        } else {
          results.push({
            harness: "opencode",
            status: "passed",
            command,
            args,
            detail: "installed kxmd plugin into opencode",
          });
        }
      }
    } else if (harnessId === "claude") {
      const marketplaceArgs = ["plugin", "marketplace", "add", repoRoot];
      const installArgs = ["plugin", "install", "kxmd", "-y"];
      if (runtime.dryRun) {
        results.push({
          harness: "claude",
          status: "would",
          command,
          args: installArgs,
          detail: `would add marketplace and install kxmd plugin into claude: ${command} ${installArgs.join(" ")}`,
        });
      } else {
        if (runtime.io.spawnSync) {
          runtime.io.spawnSync(command, marketplaceArgs);
        } else {
          spawnSync(command, marketplaceArgs, { encoding: "utf8", windowsHide: true, env: runtime.env });
        }
        const run = spawnHarness(runtime, command, installArgs);
        if (spawnFailed(run)) {
          results.push({
            harness: "claude",
            status: "failed",
            command,
            args: installArgs,
            error: run.error?.message || "install_failed",
            detail: spawnFailureDetail(run, "claude install exited with error"),
          });
        } else {
          results.push({
            harness: "claude",
            status: "passed",
            command,
            args: installArgs,
            detail: "installed kxmd plugin into claude",
          });
        }
      }
    }
  }

  if (results.length === 0) {
    const errorMsg = "no supported harnesses (opencode, claude) detected on PATH";
    print(
      runtime.io,
      runtime.json,
      { ok: false, command: "plugin install", error: "no_harnesses_detected", results: [] },
      errorMsg,
    );
    return 1;
  }

  const ok = results.every((r) => r.status === "passed" || r.status === "would");
  const summary = results
    .map((r) => `${r.harness}: ${r.status}${r.detail ? ` (${r.detail})` : ""}`)
    .join("\n");

  print(
    runtime.io,
    runtime.json,
    {
      ok,
      command: "plugin install",
      ...(runtime.dryRun ? { dryRun: true } : {}),
      results,
    },
    summary,
  );

  return ok ? 0 : 1;
}
