/**
 * Secret-free authentication and credential reference broker.
 *
 * Stores only symbolic references (`keychain://kxmd/<account>`, `op://...`,
 * `env://<VAR>`) in `state.sqlite`, never plaintext secrets. Rejects raw secret
 * literals before persistence and forbids `--reveal` on 1Password lookups.
 */

import { execFileSync } from "node:child_process";

export type SecretScheme = "keychain" | "op" | "env";

export type AuthBrokerErrorCode =
  | "raw_secret_rejected"
  | "invalid_secret_ref"
  | "secret_not_found"
  | "backend_unavailable"
  | "readonly_backend"
  | "forbidden_flag";

export class AuthBrokerError extends Error {
  readonly code: AuthBrokerErrorCode;

  constructor(code: AuthBrokerErrorCode, message: string) {
    super(message);
    this.name = "AuthBrokerError";
    this.code = code;
  }
}

export interface ParsedSecretRef {
  raw: string;
  scheme: SecretScheme;
  target: string;
  account?: string;
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options?: { input?: string; encoding?: "utf8"; timeout?: number },
) => string;

export interface SecretBackend {
  readonly scheme: SecretScheme;
  get(ref: ParsedSecretRef): string | undefined;
  set?(ref: ParsedSecretRef, secretValue: string): void;
  delete?(ref: ParsedSecretRef): boolean;
}

export interface HubTokenRefStore {
  upsertHubBinding(input: {
    scope: string;
    url: string;
    cloud?: boolean;
    tokenRef?: string;
    boundAt?: string;
  }): unknown;
}

const RAW_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\bsk-or-v1-[A-Za-z0-9_-]{8,}/g,
  /\bsk_[A-Za-z0-9_-]{6,}/g,
  /\brk_[A-Za-z0-9_-]{6,}/g,
  /\bpk_[A-Za-z0-9_-]{6,}/g,
  /\bwhsec_[A-Za-z0-9_-]{6,}/g,
  /\bops_[A-Za-z0-9_-]{6,}/g,
  /\bre_[A-Za-z0-9_-]{6,}/g,
  /\bghp_[A-Za-z0-9_-]{6,}/g,
  /\bghs_[A-Za-z0-9_-]{6,}/g,
  /\bkxmd_admin_[A-Za-z0-9_-]{4,}/g,
];

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const KEYCHAIN_ACCOUNT_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
const SHELL_META_RE = /[|&;<>$`\r\n]/;

function defaultExecFile(
  file: string,
  args: readonly string[],
  options?: { input?: string; encoding?: "utf8"; timeout?: number },
): string {
  return execFileSync(file, [...args], {
    encoding: "utf8",
    timeout: options?.timeout ?? 10_000,
    ...(options?.input !== undefined ? { input: options.input } : {}),
  });
}

/**
 * Return `true` when `value` matches any known raw secret literal or PEM block.
 */
export function looksLikeRawSecret(value: string): boolean {
  for (const pattern of RAW_SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(value)) return true;
  }
  return false;
}

/**
 * Reject raw secret literals before they reach metadata stores or logs.
 * Never includes the offending value in the thrown error message.
 */
export function assertNotRawSecretLiteral(value: string, fieldName = "value"): void {
  if (looksLikeRawSecret(value)) {
    throw new AuthBrokerError(
      "raw_secret_rejected",
      `Refusing to store raw secret literal in ${fieldName}; use keychain://, op://, or env:// reference`,
    );
  }
}

/**
 * Scrub known raw secret patterns and PEM private keys from text.
 */
export function scrubSecretPatterns(text: string): string {
  let out = text;
  for (const pattern of RAW_SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, "[REDACTED]");
  }
  return out;
}

/**
 * Strictly parse and validate a symbolic secret reference.
 */
export function parseSecretRef(ref: string): ParsedSecretRef {
  const trimmed = ref.trim();
  if (!trimmed) {
    throw new AuthBrokerError("invalid_secret_ref", "Secret reference cannot be empty");
  }
  assertNotRawSecretLiteral(trimmed, "secretRef");
  if (SHELL_META_RE.test(trimmed)) {
    throw new AuthBrokerError("invalid_secret_ref", "Secret reference contains forbidden shell characters");
  }

  if (trimmed.startsWith("keychain://")) {
    const rest = trimmed.slice("keychain://".length);
    const slash = rest.indexOf("/");
    const service = slash >= 0 ? rest.slice(0, slash) : "";
    const account = slash >= 0 ? rest.slice(slash + 1) : "";
    if (!service || !account || !KEYCHAIN_ACCOUNT_RE.test(account)) {
      throw new AuthBrokerError("invalid_secret_ref", "Invalid keychain:// reference (expected keychain://<service>/<account>)");
    }
    return { raw: trimmed, scheme: "keychain", target: service, account };
  }

  if (trimmed.startsWith("op://")) {
    const rest = trimmed.slice("op://".length);
    const parts = rest.split("/").filter(Boolean);
    if (parts.length < 3) {
      throw new AuthBrokerError("invalid_secret_ref", "Invalid op:// reference (expected op://<vault>/<item>/<field>)");
    }
    return { raw: trimmed, scheme: "op", target: trimmed };
  }

  if (trimmed.startsWith("env://")) {
    const varName = trimmed.slice("env://".length);
    if (!ENV_NAME_RE.test(varName)) {
      throw new AuthBrokerError("invalid_secret_ref", "Invalid env:// variable name");
    }
    return { raw: trimmed, scheme: "env", target: varName };
  }

  throw new AuthBrokerError("invalid_secret_ref", "Unsupported secret reference scheme (expected keychain://, op://, or env://)");
}

export function isValidSecretRef(ref: string): boolean {
  try {
    parseSecretRef(ref);
    return true;
  } catch {
    return false;
  }
}

export function createMacOsKeychainBackend(options: { execFn?: ExecFileFn } = {}): SecretBackend {
  const execFn = options.execFn ?? defaultExecFile;
  return {
    scheme: "keychain",
    get(ref) {
      try {
        const value = execFn("security", ["find-generic-password", "-s", ref.target, "-a", ref.account!, "-w"]).trim();
        return value || undefined;
      } catch {
        return undefined;
      }
    },
    set(ref, secretValue) {
      execFn("security", ["add-generic-password", "-U", "-s", ref.target, "-a", ref.account!, "-w", secretValue]);
    },
    delete(ref) {
      try {
        execFn("security", ["delete-generic-password", "-s", ref.target, "-a", ref.account!]);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function createLinuxSecretToolBackend(options: { execFn?: ExecFileFn } = {}): SecretBackend {
  const execFn = options.execFn ?? defaultExecFile;
  return {
    scheme: "keychain",
    get(ref) {
      try {
        const value = execFn("secret-tool", ["lookup", "service", ref.target, "account", ref.account!]).trim();
        return value || undefined;
      } catch {
        return undefined;
      }
    },
    set(ref, secretValue) {
      execFn(
        "secret-tool",
        ["store", "--label", `${ref.target}:${ref.account!}`, "service", ref.target, "account", ref.account!],
        { input: secretValue },
      );
    },
    delete(ref) {
      try {
        execFn("secret-tool", ["clear", "service", ref.target, "account", ref.account!]);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function createOnePasswordBackend(options: { bin?: string; execFn?: ExecFileFn } = {}): SecretBackend {
  const bin = options.bin ?? "kxmd-op";
  const execFn = options.execFn ?? defaultExecFile;
  return {
    scheme: "op",
    get(ref) {
      const args = ["read", ref.target];
      if (args.includes("--reveal")) {
        throw new AuthBrokerError("forbidden_flag", "Never pass --reveal to op/kxmd-op");
      }
      try {
        const value = execFn(bin, args).trim();
        return value || undefined;
      } catch {
        return undefined;
      }
    },
  };
}

export function createEnvBackend(env: NodeJS.ProcessEnv = process.env): SecretBackend {
  return {
    scheme: "env",
    get(ref) {
      const value = env[ref.target]?.trim();
      return value || undefined;
    },
  };
}

export function createMemorySecretBackend(
  scheme: SecretScheme,
  initial: Record<string, string> = {},
): SecretBackend {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    scheme,
    get(ref) {
      return store.get(ref.raw);
    },
    set(ref, secretValue) {
      store.set(ref.raw, secretValue);
    },
    delete(ref) {
      return store.delete(ref.raw);
    },
  };
}

export interface KxmdAuthBrokerOptions {
  backends?: readonly SecretBackend[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  opBin?: string;
}

export class KxmdAuthBroker {
  private readonly backends = new Map<SecretScheme, SecretBackend>();

  constructor(options: KxmdAuthBrokerOptions = {}) {
    if (options.backends) {
      for (const backend of options.backends) {
        this.backends.set(backend.scheme, backend);
      }
      return;
    }
    const platform = options.platform ?? process.platform;
    this.backends.set(
      "keychain",
      platform === "darwin" ? createMacOsKeychainBackend() : createLinuxSecretToolBackend(),
    );
    this.backends.set("op", createOnePasswordBackend({ ...(options.opBin ? { bin: options.opBin } : {}) }));
    this.backends.set("env", createEnvBackend(options.env ?? process.env));
  }

  private backendFor(scheme: SecretScheme): SecretBackend {
    const backend = this.backends.get(scheme);
    if (!backend) {
      throw new AuthBrokerError("backend_unavailable", `No secret backend configured for scheme '${scheme}://'`);
    }
    return backend;
  }

  /**
   * Resolve a symbolic secret reference via its registered backend.
   */
  resolve(ref: string): string {
    const parsed = parseSecretRef(ref);
    const value = this.backendFor(parsed.scheme).get(parsed);
    if (value === undefined) {
      throw new AuthBrokerError("secret_not_found", `Secret reference not found: ${parsed.raw}`);
    }
    return value;
  }

  /**
   * Store a secret value in a writable backend (e.g. `keychain://`).
   */
  storeSecret(ref: string, secretValue: string): void {
    const parsed = parseSecretRef(ref);
    const backend = this.backendFor(parsed.scheme);
    if (!backend.set) {
      throw new AuthBrokerError("readonly_backend", `Backend '${parsed.scheme}://' does not support writes`);
    }
    backend.set(parsed, secretValue);
  }

  /**
   * Delete a secret value from a writable backend.
   */
  deleteSecret(ref: string): boolean {
    const parsed = parseSecretRef(ref);
    const backend = this.backendFor(parsed.scheme);
    if (!backend.delete) {
      throw new AuthBrokerError("readonly_backend", `Backend '${parsed.scheme}://' does not support deletes`);
    }
    return backend.delete(parsed);
  }

  /**
   * Persist a hub binding using only a validated symbolic secret reference.
   */
  bindHubTokenRef(
    store: HubTokenRefStore,
    input: { scope: string; url: string; cloud?: boolean; tokenRef: string; boundAt?: string },
  ): void {
    const parsed = parseSecretRef(input.tokenRef);
    store.upsertHubBinding({
      scope: input.scope,
      url: input.url,
      ...(input.cloud !== undefined ? { cloud: input.cloud } : {}),
      tokenRef: parsed.raw,
      ...(input.boundAt !== undefined ? { boundAt: input.boundAt } : {}),
    });
  }

  redact(text: string): string {
    return scrubSecretPatterns(text);
  }
}
