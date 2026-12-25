/**
 * Hosted remote control-plane CLI subcommands for `kxmd`.
 *
 * Implements `kxmd remote ...` and `kxmd -w <slug> ...` verbs directly on top
 * of `KxmdRemoteClient` with zero Python wrappers and strict secret redaction.
 */

import {
  KxmdRemoteClient,
  KxmdRemoteError,
  resolveRemoteClientSettings,
  validateWorkspaceSlug,
  type CreateWorkspaceInput,
  type ListOrgsResponse,
  type ListWorkspacesResponse,
  type LiveArchitectureSnapshot,
  type SpawnSpecialistInput,
  type SpawnSpecialistResponse,
  type WhoamiResponse,
  type WorkspaceAction,
  type WorkspaceActionResponse,
  type WorkspaceSummary,
} from "../remote-client.ts";
import { redactSecrets } from "../redact.ts";
import type { CliIo } from "./types.ts";

export interface HostedServiceEntry {
  service_id?: string;
  id?: string;
  label?: string;
  enabled?: boolean;
  requirement?: "required" | "optional" | "available" | string;
  required?: boolean;
  isolation_mode?: string;
  isolation_boundary?: string;
  [key: string]: unknown;
}

export interface HostedWorkspaceProfile {
  slug?: string;
  project?: string;
  summary?: string;
  required_services?: string[];
  optional_services?: string[];
  is_fleet?: boolean;
  [key: string]: unknown;
}

export interface WorkspaceServicesResponse {
  ok?: boolean;
  slug?: string;
  workspace?: string;
  org_id?: string;
  profile?: string | HostedWorkspaceProfile;
  services?: HostedServiceEntry[];
  [key: string]: unknown;
}

export interface WorkspaceSpawnerResponse {
  ok?: boolean;
  workspace?: string;
  spawner?: { ok?: boolean; status?: string; [key: string]: unknown };
  allowed_roles?: string[];
  allowed_engines?: string[];
  default_engine?: string;
  default_model?: string;
  [key: string]: unknown;
}

export interface HostedRemoteClientLike {
  whoami(): Promise<WhoamiResponse>;
  listWorkspaces(): Promise<ListWorkspacesResponse>;
  createWorkspace(input: CreateWorkspaceInput): Promise<unknown>;
  workspaceAction(name: string, action: WorkspaceAction): Promise<WorkspaceActionResponse>;
  listOrgs(): Promise<ListOrgsResponse>;
  spawnSpecialist(workspace: string, input: SpawnSpecialistInput): Promise<SpawnSpecialistResponse>;
  getLiveArchitecture(): Promise<LiveArchitectureSnapshot>;
  getWorkspaceStatus?(workspace: string): Promise<WorkspaceSummary>;
  getWorkspaceServices?(workspace: string): Promise<WorkspaceServicesResponse>;
  getWorkspaceSpawner?(workspace: string): Promise<WorkspaceSpawnerResponse>;
}

export interface HostedRemoteCommandOptions {
  client?: HostedRemoteClientLike;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}

export interface ParsedWorkspaceFlag {
  workspace?: string;
  rest: string[];
}

const HOSTED_WORKSPACE_VERBS = new Set([
  "status",
  "start",
  "stop",
  "restart",
  "services",
  "spawner",
  "spawn",
]);

const REMOTE_SUBCOMMANDS = new Set(["whoami", "ls", "orgs", "arch-live", "help"]);
const WORKSPACE_SLUG_RE = /^[a-z][a-z0-9]{0,15}$/;
const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30_000;

export function parseWorkspaceFlag(argv: readonly string[]): ParsedWorkspaceFlag {
  const rest: string[] = [];
  let workspace: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if ((token === "-w" || token === "--workspace") && i + 1 < argv.length) {
      workspace = argv[i + 1]!;
      i += 1;
      continue;
    }
    if (token.startsWith("--workspace=")) {
      workspace = token.slice("--workspace=".length);
      continue;
    }
    if (token.startsWith("-w=") && token.length > 3) {
      workspace = token.slice(3);
      continue;
    }
    rest.push(token);
  }

  return workspace !== undefined ? { workspace, rest } : { rest };
}

function isLocalPathLike(value: string): boolean {
  return value.startsWith(".") || value.startsWith("/") || value.includes("/") || value.includes("\\");
}

function extractCommandWord(tokens: readonly string[]): { word?: string; hasRemoteFlag: boolean } {
  let hasRemoteFlag = false;
  let word: string | undefined;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "--") {
      if (word === undefined && tokens[i + 1] !== undefined) {
        word = tokens[i + 1]!;
      }
      break;
    }
    if (token === "--remote") {
      hasRemoteFlag = true;
      continue;
    }
    if (token === "--json" || token === "--dry-run" || token === "--yes" || token === "--offline") {
      continue;
    }
    if (token === "--api" && i + 1 < tokens.length) {
      i += 1;
      continue;
    }
    if (token.startsWith("--api=")) {
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    if (word === undefined) {
      word = token;
    }
  }
  return word !== undefined ? { word, hasRemoteFlag } : { hasRemoteFlag };
}

export function isHostedRemoteInvocation(argv: readonly string[]): boolean {
  const { workspace, rest } = parseWorkspaceFlag(argv);
  const { word, hasRemoteFlag } = extractCommandWord(rest);

  if (word === "remote") return true;
  if (word === "ls" && hasRemoteFlag) return true;
  if (
    workspace !== undefined
    && !isLocalPathLike(workspace)
    && WORKSPACE_SLUG_RE.test(workspace.trim())
    && word !== undefined
    && HOSTED_WORKSPACE_VERBS.has(word)
  ) {
    return true;
  }
  return false;
}

function redactErrorText(message: string, env: NodeJS.ProcessEnv): string {
  let safe = message;
  const envKey = (env.KXMD_KEY ?? "").trim();
  if (envKey.length >= 4) {
    safe = safe.replaceAll(envKey, "[REDACTED]");
  }
  return redactSecrets(safe);
}

function writeJson(sink: (text: string) => void, payload: Record<string, unknown>): void {
  sink(`${JSON.stringify(payload)}\n`);
}

function writeUsageError(
  io: Pick<CliIo, "stdout" | "stderr">,
  asJson: boolean,
  message: string,
  env: NodeJS.ProcessEnv,
): number {
  const safe = redactErrorText(message, env);
  if (asJson) {
    writeJson(io.stderr, { ok: false, error: safe, code: "usage_error" });
  } else {
    io.stderr(`kxmd: ${safe}\n`);
  }
  return 2;
}

function writeRemoteError(
  io: Pick<CliIo, "stdout" | "stderr">,
  asJson: boolean,
  error: unknown,
  env: NodeJS.ProcessEnv,
): number {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const safe = redactErrorText(rawMessage, env);
  const code = error instanceof KxmdRemoteError ? error.code : "remote_error";
  const statusCode = error instanceof KxmdRemoteError && error.statusCode > 0 ? error.statusCode : undefined;
  if (asJson) {
    writeJson(io.stderr, {
      ok: false,
      error: safe,
      code,
      ...(statusCode !== undefined ? { status_code: statusCode } : {}),
    });
  } else {
    io.stderr(`kxmd: ${safe}\n`);
  }
  return 1;
}

function originKey(url: URL): string {
  const defaultPort = url.protocol === "https:" ? "443" : "80";
  return `${url.protocol}//${url.hostname.replace(/\.+$/, "").toLowerCase()}:${url.port || defaultPort}`;
}

async function hostedGetJson<T>(
  path: string,
  options: HostedRemoteCommandOptions,
  env: NodeJS.ProcessEnv,
  apiOverride?: string,
): Promise<T> {
  const resolved = resolveRemoteClientSettings({
    env,
    ...(apiOverride !== undefined ? { apiBase: apiOverride } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
  });
  if (!resolved.apiKey) {
    throw new KxmdRemoteError(
      0,
      `no API key: set KXMD_KEY or write key=... in ${resolved.configPath} (mode 0600)`,
      "missing_api_key",
      path,
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);

  let currentUrl = new URL(`${resolved.apiBase}${path}`);
  const headers: Record<string, string> = {
    "X-Platform-Key": resolved.apiKey,
    Accept: "application/json",
  };
  let response: Response | undefined;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: "GET",
        headers: { ...headers },
        redirect: "manual",
        signal: timeoutSignal,
      });
    } catch (err) {
      if (timeoutSignal.aborted) {
        throw new KxmdRemoteError(0, `request timed out after ${timeoutMs}ms`, "timeout", path);
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(msg.replaceAll(resolved.apiKey, "[REDACTED]"));
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) break;
      if (hop === MAX_REDIRECTS) {
        throw new KxmdRemoteError(response.status, `too many redirects for ${path}`, "too_many_redirects", path);
      }
      const nextUrl = new URL(location, currentUrl);
      if (currentUrl.protocol === "https:" && nextUrl.protocol === "http:") {
        throw new KxmdRemoteError(response.status, "refusing HTTPS-to-HTTP redirect", "insecure_redirect", path);
      }
      if (originKey(currentUrl) !== originKey(nextUrl)) {
        delete headers["X-Platform-Key"];
      }
      currentUrl = nextUrl;
      continue;
    }
    break;
  }

  if (!response) {
    throw new KxmdRemoteError(0, `request failed for ${path}`, "http_error", path);
  }
  const text = await response.text();
  let parsed: Record<string, unknown> | undefined;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!response.ok) {
        throw new KxmdRemoteError(response.status, `${path}: HTTP ${response.status}`, "http_error", path);
      }
      throw new KxmdRemoteError(response.status, `invalid JSON response from ${path}`, "invalid_json", path);
    }
  }
  if (!response.ok) {
    const serverMsg = parsed && typeof parsed.error === "string" ? parsed.error : `HTTP ${response.status}`;
    throw new KxmdRemoteError(
      response.status,
      `${path}: ${serverMsg.replaceAll(resolved.apiKey, "[REDACTED]")}`,
      "http_error",
      path,
    );
  }
  return (parsed ?? {}) as T;
}

function buildClient(options: HostedRemoteCommandOptions, env: NodeJS.ProcessEnv, apiOverride?: string): HostedRemoteClientLike {
  if (options.client) return options.client;
  return new KxmdRemoteClient({
    env,
    ...(apiOverride !== undefined ? { apiBase: apiOverride } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
  });
}

function extractCommonFlags(tokens: readonly string[]): {
  args: string[];
  asJson: boolean;
  hasRemoteFlag: boolean;
  apiBase?: string;
} {
  const args: string[] = [];
  let asJson = false;
  let hasRemoteFlag = false;
  let apiBase: string | undefined;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "--") {
      args.push(...tokens.slice(i + 1));
      break;
    }
    if (token === "--json") {
      asJson = true;
      continue;
    }
    if (token === "--remote") {
      hasRemoteFlag = true;
      continue;
    }
    if (token === "--api" && i + 1 < tokens.length) {
      apiBase = tokens[i + 1]!;
      i += 1;
      continue;
    }
    if (token.startsWith("--api=")) {
      apiBase = token.slice("--api=".length);
      continue;
    }
    args.push(token);
  }

  return apiBase !== undefined ? { args, asJson, hasRemoteFlag, apiBase } : { args, asJson, hasRemoteFlag };
}

function printRemoteHelp(io: Pick<CliIo, "stdout">): void {
  io.stdout(
    [
      "Usage:",
      "  kxmd remote whoami [--json]",
      "  kxmd remote ls [--json]",
      "  kxmd ls --remote [--json]",
      "  kxmd remote orgs [--json]",
      "  kxmd remote arch-live [--json]",
      "  kxmd -w <slug> status|start|stop|restart|services|spawner [--json]",
      "  kxmd -w <slug> spawn --role <role> --prompt <text> [--workflow <id>] [--parent-bot <name>] [--engine <engine>] [--model <model>] [--include-context] [--json]",
      "",
    ].join("\n"),
  );
}

function formatWhoami(me: WhoamiResponse): string {
  const hostsLimit = me.limits?.hosts ?? "-";
  const cpuLimit = me.limits?.cpu ?? "-";
  const memLimit = me.limits?.memory_mib ?? "-";
  const lines = [
    `user: ${me.user}  plan: ${me.plan}  hosts: ${me.hosts ?? 0}/${hostsLimit}`,
    `pool: ${cpuLimit} cpu / ${memLimit} MiB`,
  ];
  if (me.project_token?.stored) {
    lines.push(`project token: stored  project=${me.project_token.project ?? "-"}  id=${me.project_token.id ?? "-"}`);
  }
  return `${lines.join("\n")}\n`;
}

function formatWorkspaces(data: ListWorkspacesResponse): string {
  if (!data.workspaces.length) return "no workspaces\n";
  return `${data.workspaces
    .map((w) => {
      const mark = w.state === "running" ? "●" : "○";
      const tags = (w.tags ?? []).join(",");
      return `${mark} ${w.name.padEnd(16)} ${w.state.padEnd(9)} ${String(w.memory ?? "").padStart(5)}MiB ${String(w.cores ?? "").padStart(2)}c  ${tags}`.trimEnd();
    })
    .join("\n")}\n`;
}

function formatOrgs(data: ListOrgsResponse): string {
  if (!data.organizations.length) return "no organizations\n";
  return `${data.organizations
    .map((org) => `${org.org_id.padEnd(20)} ${String(org.role ?? "-").padEnd(10)} ${org.name ?? org.slug ?? ""}`.trimEnd())
    .join("\n")}\n`;
}

function formatLiveArch(snap: LiveArchitectureSnapshot): string {
  const { pillars_ready, pillars_total, readiness_ratio, read_only, secrets_exposed } = snap.summary;
  const lines = [
    `schema: ${snap.schema}  pillars: ${pillars_ready}/${pillars_total} ready (${Math.round(readiness_ratio * 100)}%)  read_only=${read_only}  secrets_exposed=${secrets_exposed}`,
  ];
  for (const pillar of Object.values(snap.pillars)) {
    lines.push(`  [${pillar.status}] ${pillar.id}: ${pillar.label}`);
  }
  return `${lines.join("\n")}\n`;
}

function formatWorkspaceStatus(ws: WorkspaceSummary): string {
  const lines = [
    `${ws.name}  state=${ws.state}  vmid=${ws.vmid ?? "-"}  ip=${ws.ip ?? "-"}`,
    `spec: ${ws.cores ?? "-"}c / ${ws.memory ?? "-"} MiB  port=${ws.port ?? "-"}`,
  ];
  return `${lines.join("\n")}\n`;
}

function formatWorkspaceServices(slug: string, data: WorkspaceServicesResponse): string {
  const services = data.services ?? [];
  const wsName = data.slug ?? data.workspace ?? slug;
  const profileLabel = typeof data.profile === "string"
    ? data.profile
    : (data.profile?.project ?? data.profile?.slug ?? "-");
  const header = `workspace: ${wsName}  org: ${data.org_id ?? "-"}  profile: ${profileLabel}`;
  if (!services.length) return `${header}\nno shared services configured\n`;
  const rows = services.map((svc) => {
    const id = svc.id ?? svc.service_id ?? "unknown";
    const state = svc.enabled ? "enabled" : "disabled";
    const req = svc.requirement ?? (svc.required ? "required" : "optional");
    const isolation = svc.isolation_mode ?? svc.isolation_boundary ?? "";
    return `  ${id.padEnd(16)} ${state.padEnd(9)} ${req.padEnd(9)} ${isolation}`.trimEnd();
  });
  return `${[header, ...rows].join("\n")}\n`;
}

function formatWorkspaceSpawner(slug: string, data: WorkspaceSpawnerResponse): string {
  const health = data.spawner?.status ?? (data.spawner?.ok ? "ok" : "unknown");
  const roles = (data.allowed_roles ?? []).join(", ") || "-";
  const engines = (data.allowed_engines ?? []).join(", ") || "-";
  return [
    `workspace: ${data.workspace ?? slug}  spawner=${health}`,
    `default: ${data.default_engine ?? "-"} / ${data.default_model ?? "-"}`,
    `roles: ${roles}`,
    `engines: ${engines}`,
    "",
  ].join("\n");
}

function parseSpawnArgs(tokens: readonly string[]): { input?: SpawnSpecialistInput; error?: string } {
  let role: string | undefined;
  let prompt: string | undefined;
  let workflowId: string | undefined;
  let parentBot: string | undefined;
  let engine: string | undefined;
  let model: string | undefined;
  let includeContext: boolean | undefined;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if ((token === "--role") && i + 1 < tokens.length) {
      role = tokens[i + 1]!.trim();
      i += 1;
    } else if (token.startsWith("--role=")) {
      role = token.slice("--role=".length).trim();
    } else if ((token === "--prompt") && i + 1 < tokens.length) {
      prompt = tokens[i + 1]!.trim();
      i += 1;
    } else if (token.startsWith("--prompt=")) {
      prompt = token.slice("--prompt=".length).trim();
    } else if ((token === "--workflow") && i + 1 < tokens.length) {
      workflowId = tokens[i + 1]!.trim();
      i += 1;
    } else if (token.startsWith("--workflow=")) {
      workflowId = token.slice("--workflow=".length).trim();
    } else if ((token === "--parent-bot") && i + 1 < tokens.length) {
      parentBot = tokens[i + 1]!.trim();
      i += 1;
    } else if (token.startsWith("--parent-bot=")) {
      parentBot = token.slice("--parent-bot=".length).trim();
    } else if ((token === "--engine") && i + 1 < tokens.length) {
      engine = tokens[i + 1]!.trim();
      i += 1;
    } else if (token.startsWith("--engine=")) {
      engine = token.slice("--engine=".length).trim();
    } else if ((token === "--model") && i + 1 < tokens.length) {
      model = tokens[i + 1]!.trim();
      i += 1;
    } else if (token.startsWith("--model=")) {
      model = token.slice("--model=".length).trim();
    } else if (token === "--include-context") {
      includeContext = true;
    } else {
      return { error: `unknown spawn option: ${token}` };
    }
  }

  if (!role) return { error: "spawn requires --role <role>" };
  if (!prompt) return { error: "spawn requires --prompt <text>" };

  const input: SpawnSpecialistInput = {
    agent_role: role,
    task_prompt: prompt,
    ...(workflowId ? { workflow_id: workflowId } : {}),
    ...(parentBot ? { parent_bot: parentBot } : {}),
    ...(engine ? { engine } : {}),
    ...(model ? { model } : {}),
    ...(includeContext !== undefined ? { include_context: includeContext } : {}),
  };
  return { input };
}

export async function runHostedRemoteCommand(
  argv: readonly string[],
  io: Pick<CliIo, "stdout" | "stderr">,
  options: HostedRemoteCommandOptions = {},
): Promise<number> {
  const env = options.env ?? process.env;
  const { workspace, rest } = parseWorkspaceFlag(argv);
  const { args, asJson, hasRemoteFlag, apiBase } = extractCommonFlags(rest);

  if (args.length === 0) {
    return writeUsageError(io, asJson, "missing remote command (try: kxmd remote help)", env);
  }

  const head = args[0]!;
  const tail = args.slice(1);

  if (head === "remote" && (tail.length === 0 || tail[0] === "help" || tail[0] === "-h" || tail[0] === "--help")) {
    printRemoteHelp(io);
    return 0;
  }

  if (head === "remote") {
    const sub = tail[0]!;
    if (!REMOTE_SUBCOMMANDS.has(sub)) {
      return writeUsageError(io, asJson, `unknown remote command '${sub}' (expected: whoami, ls, orgs, arch-live)`, env);
    }
    if (tail.length > 1) {
      return writeUsageError(io, asJson, `unexpected arguments for 'remote ${sub}': ${tail.slice(1).join(" ")}`, env);
    }
    try {
      const client = buildClient(options, env, apiBase);
      if (sub === "whoami") {
        const me = await client.whoami();
        if (asJson) writeJson(io.stdout, { ok: true, ...me });
        else io.stdout(formatWhoami(me));
        return 0;
      }
      if (sub === "ls") {
        const data = await client.listWorkspaces();
        if (asJson) writeJson(io.stdout, { ok: true, ...data });
        else io.stdout(formatWorkspaces(data));
        return 0;
      }
      if (sub === "orgs") {
        const data = await client.listOrgs();
        if (asJson) writeJson(io.stdout, { ok: true, ...data });
        else io.stdout(formatOrgs(data));
        return 0;
      }
      const snap = await client.getLiveArchitecture();
      if (asJson) writeJson(io.stdout, { ok: true, ...snap });
      else io.stdout(formatLiveArch(snap));
      return 0;
    } catch (error) {
      return writeRemoteError(io, asJson, error, env);
    }
  }

  if (head === "ls" && hasRemoteFlag) {
    if (tail.length > 0) {
      return writeUsageError(io, asJson, `unexpected arguments for 'ls --remote': ${tail.join(" ")}`, env);
    }
    try {
      const client = buildClient(options, env, apiBase);
      const data = await client.listWorkspaces();
      if (asJson) writeJson(io.stdout, { ok: true, ...data });
      else io.stdout(formatWorkspaces(data));
      return 0;
    } catch (error) {
      return writeRemoteError(io, asJson, error, env);
    }
  }

  if (workspace === undefined) {
    return writeUsageError(io, asJson, `command '${head}' requires -w <workspace> or 'kxmd remote' prefix`, env);
  }

  let slug: string;
  try {
    slug = validateWorkspaceSlug(workspace);
  } catch (error) {
    return writeUsageError(io, asJson, error instanceof Error ? error.message : String(error), env);
  }

  if (!HOSTED_WORKSPACE_VERBS.has(head)) {
    return writeUsageError(io, asJson, `unknown hosted workspace command '${head}'`, env);
  }

  if (head === "spawn") {
    const parsed = parseSpawnArgs(tail);
    if (!parsed.input) {
      return writeUsageError(io, asJson, parsed.error ?? "invalid spawn arguments", env);
    }
    try {
      const client = buildClient(options, env, apiBase);
      const res = await client.spawnSpecialist(slug, parsed.input);
      if (asJson) writeJson(io.stdout, { ...res });
      else io.stdout(`spawned: workspace=${res.workspace ?? slug} run_id=${res.run_id ?? "-"} status=${res.status ?? "-"}\n`);
      return 0;
    } catch (error) {
      return writeRemoteError(io, asJson, error, env);
    }
  }

  if (tail.length > 0) {
    return writeUsageError(io, asJson, `unexpected arguments for '${head}': ${tail.join(" ")}`, env);
  }

  try {
    const client = buildClient(options, env, apiBase);

    if (head === "start" || head === "stop" || head === "restart") {
      const res = await client.workspaceAction(slug, head);
      if (asJson) writeJson(io.stdout, { ...res });
      else io.stdout(`${head} ok: ${slug}\n`);
      return 0;
    }

    if (head === "status") {
      const ws = client.getWorkspaceStatus
        ? await client.getWorkspaceStatus(slug)
        : await hostedGetJson<WorkspaceSummary>(`/api/workspaces/${encodeURIComponent(slug)}`, options, env, apiBase);
      if (asJson) writeJson(io.stdout, { ok: true, ...ws });
      else io.stdout(formatWorkspaceStatus(ws));
      return 0;
    }

    if (head === "services") {
      const data = client.getWorkspaceServices
        ? await client.getWorkspaceServices(slug)
        : await hostedGetJson<WorkspaceServicesResponse>(`/api/workspaces/${encodeURIComponent(slug)}/services`, options, env, apiBase);
      if (asJson) writeJson(io.stdout, { ok: true, ...data });
      else io.stdout(formatWorkspaceServices(slug, data));
      return 0;
    }

    const data = client.getWorkspaceSpawner
      ? await client.getWorkspaceSpawner(slug)
      : await hostedGetJson<WorkspaceSpawnerResponse>(`/api/workspaces/${encodeURIComponent(slug)}/kxmd/spawner`, options, env, apiBase);
    if (asJson) writeJson(io.stdout, { ok: true, ...data });
    else io.stdout(formatWorkspaceSpawner(slug, data));
    return 0;
  } catch (error) {
    return writeRemoteError(io, asJson, error, env);
  }
}
