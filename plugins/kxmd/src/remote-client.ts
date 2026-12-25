/**
 * Native TypeScript remote control-plane client for hosted KXMD workspaces.
 *
 * Replaces the Python HTTP wrapper layer in the CLI with a zero-dependency
 * Node/TypeScript client sharing the same `~/.config/kxmd/config` file and
 * `KXMD_KEY` / `KXMD_API` environment overrides.
 */

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_REMOTE_API = "https://kxmd.dev";
export const LIVE_ARCHITECTURE_SCHEMA = "kxmd.live-architecture.v2";

const WORKSPACE_SLUG_RE = /^[a-z][a-z0-9]{0,15}$/;
const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30_000;

export type WorkspaceAction = "start" | "stop" | "restart" | "destroy";

export type RemoteErrorCode =
  | "missing_api_key"
  | "invalid_api_key"
  | "invalid_api_url"
  | "invalid_workspace_slug"
  | "insecure_config_permissions"
  | "insecure_redirect"
  | "too_many_redirects"
  | "timeout"
  | "invalid_json"
  | "http_error";

export class KxmdRemoteError extends Error {
  readonly statusCode: number;
  readonly code: RemoteErrorCode;
  readonly path?: string;

  constructor(statusCode: number, message: string, code: RemoteErrorCode, path?: string) {
    super(message);
    this.name = "KxmdRemoteError";
    this.statusCode = statusCode;
    this.code = code;
    if (path !== undefined) this.path = path;
  }
}

export interface RemoteConfigInspection {
  configDir: string;
  configPath: string;
  exists: boolean;
  values: Record<string, string>;
  mode?: string;
  modeOk: boolean;
  warnings: string[];
}

export interface ResolvedRemoteSettings {
  apiBase: string;
  apiKey?: string;
  keySource: "option" | "env" | "file" | "missing";
  configDir: string;
  configPath: string;
  configMode?: string;
  warnings: string[];
}

export interface KxmdRemoteClientOptions {
  apiBase?: string;
  apiKey?: string;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** When true, emit a warning instead of throwing if config file mode is wider than 0600. */
  allowInsecureConfigFile?: boolean;
}

export interface ProjectTokenMeta {
  stored?: boolean;
  project?: string;
  id?: string;
  created?: string;
  reason?: string;
}

export interface WhoamiLimits {
  hosts?: number;
  cpu?: number;
  memory_mib?: number;
}

export interface WhoamiResponse {
  user: string;
  plan: string;
  hosts?: number;
  limits?: WhoamiLimits;
  project_token?: ProjectTokenMeta;
  [key: string]: unknown;
}

export interface WorkspaceSummary {
  name: string;
  state: string;
  vmid?: string;
  ip?: string;
  memory?: number | string;
  cores?: number | string;
  owner?: string;
  pinned?: boolean;
  primary?: boolean;
  idle_timeout_hours?: number;
  tags?: string[];
  port?: number;
  domains?: string[];
  git?: string;
  comment?: string;
  ports?: number[];
  [key: string]: unknown;
}

export interface ListWorkspacesResponse {
  workspaces: WorkspaceSummary[];
  [key: string]: unknown;
}

export interface CreateWorkspaceInput {
  name: string;
  git?: string;
  memory?: number | string;
  cores?: number;
  tags?: string[];
  comment?: string;
}

export interface CreateWorkspaceResponse {
  ok: boolean;
  workspace?: WorkspaceSummary | string;
  [key: string]: unknown;
}

export interface WorkspaceActionResponse {
  ok: boolean;
  action?: WorkspaceAction;
  workspace?: string;
  state?: string;
  [key: string]: unknown;
}

export interface OrganizationSummary {
  org_id: string;
  name?: string;
  slug?: string;
  role?: string;
  workspace_count?: number;
  member_count?: number;
  [key: string]: unknown;
}

export interface ListOrgsResponse {
  organizations: OrganizationSummary[];
  [key: string]: unknown;
}

export interface SpawnSpecialistInput {
  agent_role: string;
  task_prompt: string;
  workflow_id?: string;
  parent_bot?: string;
  engine?: string;
  model?: string;
  shell_probe?: string;
  include_context?: boolean;
}

export interface SpawnSpecialistResponse {
  ok: boolean;
  workspace?: string;
  run_id?: string;
  status?: string;
  [key: string]: unknown;
}

export interface LiveArchitecturePillar {
  id: string;
  label: string;
  status: "ready" | "partial" | "missing";
  checks: Record<string, boolean>;
  files: Record<string, boolean>;
  details?: Record<string, unknown>;
}

export interface LiveArchitectureSnapshot {
  schema: string;
  summary: {
    pillars_ready: number;
    pillars_partial: number;
    pillars_missing: number;
    pillars_total: number;
    readiness_ratio: number;
    read_only: boolean;
    secrets_exposed: boolean;
  };
  pillars: Record<string, LiveArchitecturePillar>;
  audit?: Record<string, unknown>;
  go_live?: Record<string, unknown>;
  [key: string]: unknown;
}

export function defaultRemoteConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.KXMD_CONFIG_DIR ?? env.KXMD_USER_CONFIG_DIR ?? "").trim();
  if (explicit) return resolve(expandHome(explicit));
  const xdg = (env.XDG_CONFIG_HOME ?? "").trim();
  const base = xdg ? resolve(expandHome(xdg)) : join(homedir(), ".config");
  return join(base, "kxmd");
}

export function defaultRemoteConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(defaultRemoteConfigDir(env), "config");
}

function expandHome(inputPath: string): string {
  if (inputPath === "~") return homedir();
  if (inputPath.startsWith("~/")) return join(homedir(), inputPath.slice(2));
  return inputPath;
}

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x0a || code === 0x09 || (code >= 0x20 && !(code >= 0x7f && code <= 0x9f))) {
      out += value[i];
    }
  }
  return out;
}

function cleanValue(value: unknown): unknown {
  if (typeof value === "string") {
    return stripControlChars(value.replaceAll("\r\n", "\n").replaceAll("\r", "\n"));
  }
  if (Array.isArray(value)) {
    return value.map((item) => cleanValue(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = cleanValue(item);
    }
    return out;
  }
  return value;
}

function parseConfigMap(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

export function readRemoteConfig(env: NodeJS.ProcessEnv = process.env): RemoteConfigInspection {
  const configDir = defaultRemoteConfigDir(env);
  const configPath = join(configDir, "config");
  const warnings: string[] = [];

  let exists = false;
  let mode: string | undefined;
  let modeOk = true;
  let values: Record<string, string> = {};

  try {
    const st = statSync(configPath);
    exists = st.isFile();
    if (exists) {
      if (process.platform !== "win32") {
        const perm = st.mode & 0o777;
        mode = `0o${perm.toString(8).padStart(3, "0")}`;
        if ((perm & 0o077) !== 0) {
          modeOk = false;
          warnings.push(`${configPath} permissions ${mode} are wider than 0o600`);
        }
      }
      values = parseConfigMap(readFileSync(configPath, "utf8"));
    }
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String((err as NodeJS.ErrnoException).code) : "";
    if (code !== "ENOENT") throw err;
  }

  return {
    configDir,
    configPath,
    exists,
    values,
    ...(mode !== undefined ? { mode } : {}),
    modeOk,
    warnings,
  };
}

export function sanitizeBaseUrl(raw: string): string {
  const candidate = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new KxmdRemoteError(0, `invalid API base URL: ${candidate}`, "invalid_api_url");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new KxmdRemoteError(0, `unsupported API URL protocol: ${parsed.protocol}`, "invalid_api_url");
  }
  if (parsed.username || parsed.password) {
    throw new KxmdRemoteError(0, "API base URL must not embed credentials", "invalid_api_url");
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function validatePlatformKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new KxmdRemoteError(0, "API key cannot be empty", "invalid_api_key");
  }
  if (!trimmed.startsWith("kxmd_") || trimmed.startsWith("kxmd_llm_")) {
    throw new KxmdRemoteError(
      0,
      "invalid API key: expected a platform key starting with kxmd_ (not kxmd_llm_)",
      "invalid_api_key",
    );
  }
  return trimmed;
}

export function validateWorkspaceSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!WORKSPACE_SLUG_RE.test(trimmed)) {
    throw new KxmdRemoteError(
      0,
      `invalid workspace name '${trimmed}': expected lowercase alphanumeric starting with a letter (1-16 chars)`,
      "invalid_workspace_slug",
    );
  }
  return trimmed;
}

export function resolveRemoteClientSettings(options: KxmdRemoteClientOptions = {}): ResolvedRemoteSettings {
  const env = options.env ?? process.env;
  const inspected = readRemoteConfig(env);
  const warnings = [...inspected.warnings];

  const envApi = (env.KXMD_API ?? "").trim();
  const cfgApi = (inspected.values.api ?? "").trim();
  const rawApi = options.apiBase ?? (envApi || cfgApi || DEFAULT_REMOTE_API);
  const apiBase = sanitizeBaseUrl(rawApi);

  const envKey = (env.KXMD_KEY ?? "").trim();
  const fileKey = (inspected.values.key ?? "").trim();

  let apiKey: string | undefined;
  let keySource: ResolvedRemoteSettings["keySource"] = "missing";

  if (options.apiKey !== undefined) {
    apiKey = validatePlatformKey(options.apiKey);
    keySource = "option";
  } else if (envKey) {
    apiKey = validatePlatformKey(envKey);
    keySource = "env";
  } else if (fileKey) {
    if (!inspected.modeOk && !options.allowInsecureConfigFile) {
      throw new KxmdRemoteError(
        0,
        `${inspected.configPath} has insecure permissions ${inspected.mode ?? "unknown"}; run chmod 600 ${inspected.configPath}`,
        "insecure_config_permissions",
      );
    }
    apiKey = validatePlatformKey(fileKey);
    keySource = "file";
  }

  return {
    apiBase,
    ...(apiKey !== undefined ? { apiKey } : {}),
    keySource,
    configDir: inspected.configDir,
    configPath: inspected.configPath,
    ...(inspected.mode !== undefined ? { configMode: inspected.mode } : {}),
    warnings,
  };
}

function originKey(url: URL): string {
  const defaultPort = url.protocol === "https:" ? "443" : "80";
  const port = url.port || defaultPort;
  const host = url.hostname.replace(/\.+$/, "").toLowerCase();
  return `${url.protocol}//${host}:${port}`;
}

function redactSecret(text: string, secret: string | undefined): string {
  if (!secret || !text.includes(secret)) return text;
  return text.replaceAll(secret, "[REDACTED]");
}

export class KxmdRemoteClient {
  readonly apiBase: string;
  readonly keySource: ResolvedRemoteSettings["keySource"];
  readonly configPath: string;
  readonly warnings: readonly string[];

  private readonly apiKey: string | undefined;
  private readonly requestTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: KxmdRemoteClientOptions = {}) {
    const resolved = resolveRemoteClientSettings(options);
    this.apiBase = resolved.apiBase;
    this.apiKey = resolved.apiKey;
    this.keySource = resolved.keySource;
    this.configPath = resolved.configPath;
    this.warnings = Object.freeze([...resolved.warnings]);
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async whoami(): Promise<WhoamiResponse> {
    return await this.request<WhoamiResponse>("GET", "/api/me");
  }

  async listWorkspaces(): Promise<ListWorkspacesResponse> {
    return await this.request<ListWorkspacesResponse>("GET", "/api/workspaces");
  }

  async createWorkspace(input: CreateWorkspaceInput): Promise<CreateWorkspaceResponse> {
    const name = validateWorkspaceSlug(input.name);
    const body: Record<string, unknown> = {
      name,
      git: input.git ?? "",
      ...(input.memory !== undefined ? { memory: String(input.memory) } : {}),
      ...(input.cores !== undefined ? { cores: input.cores } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.comment !== undefined ? { comment: input.comment } : {}),
    };
    return await this.request<CreateWorkspaceResponse>("POST", "/api/workspaces", body);
  }

  async workspaceAction(name: string, action: WorkspaceAction): Promise<WorkspaceActionResponse> {
    const slug = validateWorkspaceSlug(name);
    return await this.request<WorkspaceActionResponse>("DELETE", `/api/workspaces/${encodeURIComponent(slug)}`, { action });
  }

  async listOrgs(): Promise<ListOrgsResponse> {
    return await this.request<ListOrgsResponse>("GET", "/api/orgs");
  }

  async spawnSpecialist(workspace: string, input: SpawnSpecialistInput): Promise<SpawnSpecialistResponse> {
    const slug = validateWorkspaceSlug(workspace);
    const body: Record<string, unknown> = {
      agent_role: input.agent_role,
      task_prompt: input.task_prompt,
      ...(input.workflow_id !== undefined ? { workflow_id: input.workflow_id } : {}),
      ...(input.parent_bot !== undefined ? { parent_bot: input.parent_bot } : {}),
      ...(input.engine !== undefined ? { engine: input.engine } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.shell_probe !== undefined ? { shell_probe: input.shell_probe } : {}),
      ...(input.include_context !== undefined ? { include_context: input.include_context } : {}),
    };
    return await this.request<SpawnSpecialistResponse>(
      "POST",
      `/api/workspaces/${encodeURIComponent(slug)}/kxmd/spawn`,
      body,
    );
  }

  async getLiveArchitecture(): Promise<LiveArchitectureSnapshot> {
    return await this.request<LiveArchitectureSnapshot>("GET", "/api/architecture/live");
  }

  private async request<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    if (!this.apiKey) {
      throw new KxmdRemoteError(
        0,
        `no API key: set KXMD_KEY or write key=... in ${this.configPath} (mode 0600)`,
        "missing_api_key",
        path,
      );
    }

    let currentUrl = new URL(`${this.apiBase}${path}`);
    let currentMethod: string = method;
    let payload: string | undefined = body !== undefined ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {
      "X-Platform-Key": this.apiKey,
      Accept: "application/json",
      ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
    };

    const timeoutSignal = AbortSignal.timeout(this.requestTimeoutMs);
    let response: Response | undefined;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const init: RequestInit = {
        method: currentMethod,
        headers: { ...headers },
        redirect: "manual",
        signal: timeoutSignal,
        ...(payload !== undefined && currentMethod !== "GET" && currentMethod !== "HEAD" ? { body: payload } : {}),
      };

      try {
        response = await this.fetchImpl(currentUrl.toString(), init);
      } catch (err) {
        if (timeoutSignal.aborted) {
          throw new KxmdRemoteError(0, `request timed out after ${this.requestTimeoutMs}ms`, "timeout", path);
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        throw new Error(redactSecret(rawMessage, this.apiKey));
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) break;
        if (hop === MAX_REDIRECTS) {
          throw new KxmdRemoteError(response.status, `too many redirects for ${path}`, "too_many_redirects", path);
        }
        const nextUrl = new URL(location, currentUrl);
        if (currentUrl.protocol === "https:" && nextUrl.protocol === "http:") {
          throw new KxmdRemoteError(
            response.status,
            "refusing HTTPS-to-HTTP redirect",
            "insecure_redirect",
            path,
          );
        }
        if (originKey(currentUrl) !== originKey(nextUrl)) {
          delete headers["X-Platform-Key"];
        }
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === "POST")) {
          currentMethod = "GET";
          payload = undefined;
          delete headers["Content-Type"];
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }

    if (!response) {
      throw new KxmdRemoteError(0, `request failed for ${path}`, "http_error", path);
    }

    const rawText = await response.text();
    let parsed: Record<string, unknown> | undefined;
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        if (!response.ok) {
          throw new KxmdRemoteError(
            response.status,
            redactSecret(`${path}: HTTP ${response.status}`, this.apiKey),
            "http_error",
            path,
          );
        }
        throw new KxmdRemoteError(
          response.status,
          `invalid JSON response from ${path}`,
          "invalid_json",
          path,
        );
      }
    }

    if (!response.ok) {
      const serverMsg = parsed && typeof parsed.error === "string" ? parsed.error : `HTTP ${response.status}`;
      const cleanedMsg = String(cleanValue(redactSecret(serverMsg, this.apiKey)));
      throw new KxmdRemoteError(response.status, `${path}: ${cleanedMsg}`, "http_error", path);
    }

    return cleanValue(parsed ?? {}) as T;
  }
}
