import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parseSkillFrontmatter } from "./skills.ts";

/**
 * Static intake check for a skill directory. It does not fetch, execute, or
 * follow symlinks. A signature on one file is not a result this check returns.
 *
 * High-severity findings fail `kxmd skills audit`. An allow marker can record
 * why a specific file or line stays, except for a missing pin, a malformed
 * pin, and a symlink. Those three always fail.
 */

export const SKILL_AUDIT_SCAN_CAP_BYTES = 1_048_576;
const SNIFF_BYTES = 8192;
const ALLOW_WINDOW_LINES = 3;

const FIRST_PARTY_PACKAGE = "@kontextmind/kxmd";
const FIRST_PARTY_REPOSITORY = "https://github.com/kontextmind/kxmd";
const FIRST_PARTY_SUITE_ID = "kxmd-agent-skills-suite";
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const HTTPS_URL = /^https:\/\/\S+$/;

const BINARY_EXTENSIONS = new Set([
  ".exe", ".dll", ".so", ".dylib", ".bin", ".wasm", ".msi", ".dmg", ".class", ".pyc", ".node", ".elf",
]);

const DOC_BASENAMES = new Set([
  "README", "README.md", "README.txt", "LICENSE", "LICENSE.md", "LICENSE.txt",
  "NOTICE", "NOTICE.md", "CHANGELOG.md",
]);

const INSTALL_BASENAMES = /^(?:install|setup|bootstrap|preinstall|postinstall)(?:\.[a-z0-9]+)?$/i;

/** Content rules: an allow covers the marker line and the next three lines of that same file. */
const PROXIMITY_RULES = new Set([
  "pipe-to-shell", "base64-blob", "credential-path", "env-exfil",
]);

/** File rules: SKILL.md may name the relative path. A content rule ignores path=. */
const FILE_SCOPED_RULES = new Set([
  "executable", "binary", "hook", "install-script", "unreferenced-file", "vendored-tree", "oversized-file",
]);

const NO_ANNOTATE = new Set(["missing-provenance", "invalid-provenance", "symlink"]);

const PIPE_TO_SHELL = [
  /\b(?:curl|wget)\b[^|\n]{0,240}\|\s*(?:sudo\s+)?(?:ba)?sh\b/i,
  /\b(?:ba)?sh\s*<\(\s*(?:curl|wget)\b/i,
  /\beval\s+[`"']?\$\(\s*(?:curl|wget)\b/i,
  /\b(?:ba)?sh\b[^|\n]{0,40}\s-c\b[^|\n]{0,160}\b(?:curl|wget)\b/i,
  /\b(?:Invoke-Expression|\biex)\s*\(/i,
  /\bpowershell(?:\.exe)?\b[^|\n]{0,80}\s-(?:e|enc|encodedcommand)\b/i,
  /\b(?:base64\s+(?:-d|--decode)|atob\s*\()[^|\n]{0,80}\|\s*(?:sudo\s+)?(?:ba)?sh\b/i,
];

const CREDENTIAL_PATHS = [
  /~\/\.ssh\b/,
  /~\/\.aws\b/,
  /~\/\.gnupg\b/,
  /~\/\.kube\b/,
  /~\/\.azure\b/,
  /~\/\.config\/gh\b/,
  /~\/\.config\/google-chrome\b/,
  /~\/\.config\/chromium\b/,
  /~\/\.config\/microsoft-edge\b/,
  /~\/\.mozilla\/firefox\b/,
  /~\/Library\/Keychains\b/,
  /~\/Library\/Application Support\/Google\/Chrome\b/,
  /~\/Library\/Application Support\/Chromium\b/,
  /~\/Library\/Application Support\/Firefox\b/,
  /~\/Library\/Application Support\/BraveSoftware\b/,
  /~\/Library\/Application Support\/Microsoft Edge\b/,
  /\blogin\.keychain\b/i,
  /\bkeychains?\b/i,
  /\/Login Data\b/,
  /Cookies\.sqlite\b/,
  /Google\/Chrome\/(?:User Data|Default)\b/,
  /Chromium\/(?:User Data|Default)\b/,
  /BraveSoftware\/Brave-Browser\b/,
  /Firefox\/Profiles\b/,
  /microsoft-edge\/Default\b/i,
  /AppData\/Local\/Google\/Chrome\b/,
  /AppData\/Local\/Microsoft\/Edge\b/,
  /AppData\/Roaming\/Mozilla\/Firefox\b/,
];

const SECRET_ENV = /\$(?:\{)?[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|KEY)[A-Z0-9_]*(?:\})?/;
const BASE64_BLOB = /(?:^|[^A-Za-z0-9+/])([A-Za-z0-9+/]{100,}={0,2})(?![A-Za-z0-9+/])/g;
const ALLOW_MARKER = /kxmd-audit-allow:\s*rule=([a-z0-9-]+)(?:\s+path=(\S+))?\s+reason="([^"\n]{15,240})"/g;

const RULE_MESSAGES: Record<string, string> = {
  "pipe-to-shell": "Pipes a download or decoded blob into a shell",
  "base64-blob": "Contains a long base64 blob",
  "credential-path": "References a credential path or browser profile directory",
  "env-exfil": "Reads or sends environment or credential material",
  executable: "File is executable or starts with a shebang",
  binary: "File is a binary or has a binary extension",
  hook: "File is a hook or lives in a hooks directory",
  "install-script": "File is an install or setup script",
  "unreferenced-file": "SKILL.md does not reference this file",
  symlink: "Symlink is not followed",
  "vendored-tree": "Vendored dependency directory is not reviewed file by file",
  "oversized-file": "File is larger than the audit scan cap",
  "missing-provenance": "Skill has no pinned commit SHA and is not a declared first-party suite skill",
  "invalid-provenance": "Provenance must include a maintainer, an https repository, and a 40-character lowercase commit SHA",
};

export type SkillAuditSeverity = "high" | "medium";

export interface SkillAuditFinding {
  severity: SkillAuditSeverity;
  rule: string;
  path: string;
  line?: number;
  message: string;
  annotated: boolean;
  reason?: string;
}

export interface SkillAuditProvenance {
  status: "pinned" | "first-party" | "missing";
  maintainer?: string;
  repository?: string;
  pinnedSha?: string;
  pin?: "git-commit";
}

export interface SkillAuditSkill {
  path: string;
  name: string;
  provenance: SkillAuditProvenance;
  findings: SkillAuditFinding[];
}

export interface SkillAuditReport {
  root: string;
  skills: SkillAuditSkill[];
}

export class SkillAuditError extends Error {
  readonly code: "skill_audit_not_found" | "skill_audit_not_a_directory" | "skill_audit_symlink" | "skill_audit_no_skills" | "skill_audit_unreadable";
  constructor(code: SkillAuditError["code"], message: string) {
    super(message);
    this.name = "SkillAuditError";
    this.code = code;
  }
}

interface AllowMarker {
  rule: string;
  path?: string;
  reason: string;
  line: number;
  sourcePath: string;
}

interface WalkEntry {
  relPath: string;
  full: string;
  kind: "file" | "symlink" | "vendored" | "hook-dir";
  mode?: number;
  size?: number;
}

function finding(
  rule: string,
  severity: SkillAuditSeverity,
  path: string,
  line?: number,
): SkillAuditFinding {
  const created: SkillAuditFinding = {
    severity,
    rule,
    path,
    message: RULE_MESSAGES[rule] ?? rule,
    annotated: false,
  };
  if (line !== undefined) created.line = line;
  return created;
}

function toPosix(relativePath: string): string {
  return relativePath.split(sep).join("/");
}

function extensionOf(relativePath: string): string {
  const name = basename(relativePath);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

function looksBinary(buffer: Buffer): boolean {
  if (buffer.includes(0)) return true;
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) return true;
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) return true;
  if (buffer.length >= 4) {
    const magic = buffer.readUInt32BE(0);
    if (magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe) return true;
  }
  return false;
}

function hasBase64Blob(line: string): boolean {
  BASE64_BLOB.lastIndex = 0;
  for (const match of line.matchAll(BASE64_BLOB)) {
    const blob = match[1] ?? "";
    if (/[+/=]/.test(blob)) return true;
  }
  return false;
}

function hasPipeToShell(line: string): boolean {
  return PIPE_TO_SHELL.some((pattern) => pattern.test(line));
}

function hasCredentialPath(line: string): boolean {
  return CREDENTIAL_PATHS.some((pattern) => pattern.test(line));
}

function hasEnvExfil(line: string): boolean {
  if (/\bprintenv\b/.test(line) || /\/proc\/self\/environ\b/.test(line)) return true;
  if (/\bJSON\.stringify\(\s*process\.env\s*\)/.test(line)) return true;
  if (/\bObject\.(?:entries|keys|values)\(\s*process\.env\s*\)/.test(line)) return true;
  if (/\bos\.environ\b/.test(line)) return true;
  if (/\bprocess\.env\b/.test(line) && /\b(?:fetch|axios|http\.request|https\.request|net\.connect)\b/.test(line)) return true;
  if (/\b(?:printenv|^env|[^A-Za-z0-9_]env)\b/.test(line) && /\|\s*(?:sudo\s+)?(?:curl|wget|nc|ncat)\b/.test(line)) return true;
  return /\b(?:curl|wget)\b/.test(line) && SECRET_ENV.test(line);
}

function contentFindings(relativePath: string, text: string): SkillAuditFinding[] {
  const found: SkillAuditFinding[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const lineNumber = index + 1;
    if (hasPipeToShell(line)) found.push(finding("pipe-to-shell", "high", relativePath, lineNumber));
    if (hasBase64Blob(line)) found.push(finding("base64-blob", "high", relativePath, lineNumber));
    if (hasCredentialPath(line)) found.push(finding("credential-path", "high", relativePath, lineNumber));
    if (hasEnvExfil(line)) found.push(finding("env-exfil", "high", relativePath, lineNumber));
  }
  return found;
}

function allowMarkers(relativePath: string, text: string): AllowMarker[] {
  const markers: AllowMarker[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    ALLOW_MARKER.lastIndex = 0;
    for (const match of line.matchAll(ALLOW_MARKER)) {
      const rule = match[1];
      const reason = match[3];
      if (!rule || !reason) continue;
      const marker: AllowMarker = { rule, reason, line: index + 1, sourcePath: relativePath };
      if (match[2]) marker.path = match[2];
      markers.push(marker);
    }
  }
  return markers;
}

function applyAllows(findings: SkillAuditFinding[], allows: readonly AllowMarker[]): void {
  for (const item of findings) {
    if (NO_ANNOTATE.has(item.rule) || item.annotated) continue;
    for (const allow of allows) {
      if (allow.rule !== item.rule) continue;
      if (allow.path) {
        if (!FILE_SCOPED_RULES.has(item.rule) || allow.path !== item.path) continue;
        item.annotated = true;
        item.reason = allow.reason;
        break;
      }
      if (!PROXIMITY_RULES.has(item.rule) && !FILE_SCOPED_RULES.has(item.rule)) continue;
      if (allow.sourcePath !== item.path || item.line === undefined) continue;
      if (item.line < allow.line || item.line > allow.line + ALLOW_WINDOW_LINES) continue;
      item.annotated = true;
      item.reason = allow.reason;
      break;
    }
  }
}

function walkSkill(skillDir: string): WalkEntry[] {
  const entries: WalkEntry[] = [];
  const visit = (directory: string, relativeDir: string): void => {
    let children;
    try {
      children = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SkillAuditError("skill_audit_unreadable", message);
    }
    for (const child of children) {
      const relPath = relativeDir ? `${relativeDir}/${child.name}` : child.name;
      const full = join(directory, child.name);
      let info;
      try {
        info = lstatSync(full);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new SkillAuditError("skill_audit_unreadable", message);
      }
      if (info.isSymbolicLink()) {
        entries.push({ relPath, full, kind: "symlink" });
        continue;
      }
      if (info.isDirectory()) {
        if (child.name === "node_modules" || child.name === "__pycache__") {
          entries.push({ relPath, full, kind: "vendored" });
          continue;
        }
        const nested = readdirSync(full);
        if (child.name === "hooks" && nested.length === 0) {
          entries.push({ relPath, full, kind: "hook-dir" });
        }
        visit(full, relPath);
        continue;
      }
      if (info.isFile()) {
        entries.push({ relPath, full, kind: "file", mode: info.mode, size: info.size });
      }
    }
  };
  visit(skillDir, "");
  return entries;
}

function referencedBySkill(skillMarkdown: string, files: readonly string[]): Set<string> {
  const referenced = new Set<string>();
  for (const file of files) {
    if (file === "SKILL.md") continue;
    const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const boundary = new RegExp(`(?:^|[^\\w./-])${escaped}(?=$|[^\\w./-])`, "m");
    if (boundary.test(skillMarkdown)) referenced.add(file);
  }
  return referenced;
}

function isHookPath(relativePath: string): boolean {
  const parts = relativePath.split("/");
  if (parts.includes("hooks")) return true;
  return /^hooks\.(?:json|ya?ml)$/i.test(basename(relativePath));
}

function isInstallScript(relativePath: string): boolean {
  const name = basename(relativePath);
  return INSTALL_BASENAMES.test(name) || name === "package.json" || name === "Makefile" || name === "GNUmakefile";
}

function unreferencedSeverity(relativePath: string): SkillAuditSeverity {
  const name = basename(relativePath);
  if (DOC_BASENAMES.has(name) || extensionOf(relativePath) === ".md" || extensionOf(relativePath) === ".txt") {
    return "medium";
  }
  return "high";
}

interface FrontmatterProvenance {
  pinned?: { maintainer: string; repository: string; pinnedSha: string };
  invalid: boolean;
}

function readFrontmatterProvenance(frontmatter: Record<string, unknown> | null): FrontmatterProvenance {
  if (!frontmatter || !Object.hasOwn(frontmatter, "provenance")) return { invalid: false };
  const raw = frontmatter.provenance;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { invalid: true };
  const record = raw as Record<string, unknown>;
  const maintainer = typeof record.maintainer === "string" ? record.maintainer.trim() : "";
  const repository = typeof record.repository === "string" ? record.repository.trim() : "";
  const pinnedSha = typeof record.pinnedSha === "string" ? record.pinnedSha.trim() : "";
  if (maintainer && HTTPS_URL.test(repository) && COMMIT_SHA.test(pinnedSha)) {
    return { invalid: false, pinned: { maintainer, repository, pinnedSha } };
  }
  if (record.origin === "first-party" && pinnedSha === "") return { invalid: false };
  return { invalid: true };
}

function readPackageRepo(packagePath: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as { name?: unknown; repository?: unknown };
    if (parsed.name !== FIRST_PARTY_PACKAGE) return false;
    const repository = parsed.repository;
    const url = typeof repository === "string"
      ? repository
      : repository && typeof repository === "object" && "url" in repository && typeof repository.url === "string"
        ? repository.url
        : "";
    return url.includes("github.com/kontextmind/kxmd");
  } catch {
    return false;
  }
}

function findSuiteManifest(skillDir: string): string | undefined {
  let current = resolve(skillDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(current, "skill-suite.json");
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Keep walking toward the repository root.
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const root = packageRootFrom(skillDir);
  if (!root) return undefined;
  const packaged = join(root, "plugins", "kxmd", "skill-suite.json");
  try {
    if (statSync(packaged).isFile()) return packaged;
  } catch {
    return undefined;
  }
  return undefined;
}

function firstPartyProvenance(skillDir: string): SkillAuditProvenance | undefined {
  const manifestPath = findSuiteManifest(skillDir);
  if (!manifestPath) return undefined;
  let manifest: Record<string, unknown>;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    manifest = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (manifest.id !== FIRST_PARTY_SUITE_ID) return undefined;
  const provenance = manifest.provenance;
  if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)) return undefined;
  const record = provenance as Record<string, unknown>;
  if (record.origin !== "first-party" || record.repository !== FIRST_PARTY_REPOSITORY || record.pin !== "git-commit") {
    return undefined;
  }
  if (typeof record.maintainer !== "string" || !record.maintainer.trim()) return undefined;
  const manifestDir = dirname(manifestPath);
  if (!readPackageRepo(resolve(manifestDir, "..", "..", "package.json"))) return undefined;
  const skillName = basename(skillDir);
  if (!Array.isArray(manifest.skills)) return undefined;
  const declared = manifest.skills.some((entry) => {
    return Boolean(entry) && typeof entry === "object" && (entry as { name?: unknown }).name === skillName;
  });
  if (!declared) return undefined;
  const expectedPaths = [
    resolve(manifestDir, "skills", skillName),
    resolve(manifestDir, "..", "..", ".agents", "skills", skillName),
  ];
  let actual = "";
  try {
    actual = realpathSync(skillDir);
  } catch {
    return undefined;
  }
  const matched = expectedPaths.some((candidate) => {
    try {
      return realpathSync(candidate) === actual;
    } catch {
      return false;
    }
  });
  if (!matched) return undefined;
  return {
    status: "first-party",
    maintainer: record.maintainer.trim(),
    repository: FIRST_PARTY_REPOSITORY,
    pin: "git-commit",
  };
}

function packageRootFrom(start: string): string | undefined {
  let current = resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(current, "package.json");
    try {
      if (statSync(candidate).isFile() && readPackageRepo(candidate)) return current;
    } catch {
      // A directory without this package's manifest keeps the walk going.
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
  return undefined;
}

/** A skill kept in this checkout may record origin first-party instead of a copied SHA. */
function inRepoFirstParty(
  skillDir: string,
  frontmatter: Record<string, unknown> | null,
): SkillAuditProvenance | undefined {
  if (!frontmatter || !Object.hasOwn(frontmatter, "provenance")) return undefined;
  const raw = frontmatter.provenance;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (record.origin !== "first-party" || record.repository !== FIRST_PARTY_REPOSITORY) return undefined;
  if (typeof record.maintainer !== "string" || !record.maintainer.trim()) return undefined;
  if (typeof record.pinnedSha === "string" && record.pinnedSha.trim() !== "") return undefined;
  const root = packageRootFrom(skillDir);
  if (!root) return undefined;
  try {
    const actual = realpathSync(skillDir);
    const rootReal = realpathSync(root);
    const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
    if (actual !== rootReal && !actual.startsWith(prefix)) return undefined;
  } catch {
    return undefined;
  }
  return {
    status: "first-party",
    maintainer: record.maintainer.trim(),
    repository: FIRST_PARTY_REPOSITORY,
    pin: "git-commit",
  };
}

function skillNameFrom(frontmatter: Record<string, unknown> | null, skillDir: string): string {
  const name = frontmatter && typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
  return name || basename(skillDir);
}

function auditOneSkill(skillDir: string): SkillAuditSkill {
  const entries = walkSkill(skillDir);
  const findings: SkillAuditFinding[] = [];
  const allows: AllowMarker[] = [];
  let skillMarkdown = "";
  let frontmatter: Record<string, unknown> | null = null;
  const skillStat = (() => {
    try {
      return lstatSync(join(skillDir, "SKILL.md"));
    } catch {
      return undefined;
    }
  })();
    if (skillStat?.isSymbolicLink()) {
    findings.push(finding("symlink", "high", "SKILL.md"));
  } else if (skillStat?.isFile()) {
    skillMarkdown = readFileSync(join(skillDir, "SKILL.md"), "utf8");
    frontmatter = parseSkillFrontmatter(skillMarkdown).frontmatter;
    allows.push(...allowMarkers("SKILL.md", skillMarkdown));
    findings.push(...contentFindings("SKILL.md", skillMarkdown));
    if ((skillStat.mode & 0o111) !== 0) findings.push(finding("executable", "high", "SKILL.md"));
    if (frontmatter && Object.hasOwn(frontmatter, "hooks")) {
      findings.push(finding("hook", "high", "SKILL.md", 1));
    }
  }

  const files = entries.filter((entry) => entry.kind === "file").map((entry) => entry.relPath);
  const referenced = referencedBySkill(skillMarkdown, files);
  const textByPath = new Map<string, string>();

  for (const entry of entries) {
    if (entry.kind === "symlink") {
      findings.push(finding("symlink", "high", entry.relPath));
      continue;
    }
    if (entry.kind === "vendored") {
      findings.push(finding("vendored-tree", "high", entry.relPath));
      continue;
    }
    if (entry.kind === "hook-dir") {
      findings.push(finding("hook", "high", entry.relPath));
      continue;
    }
    if (entry.relPath === "SKILL.md") continue;
    const executable = ((entry.mode ?? 0) & 0o111) !== 0;
    const binaryExtension = BINARY_EXTENSIONS.has(extensionOf(entry.relPath));
    let binary = binaryExtension;
    let text = "";
    const size = entry.size ?? 0;
    if (size > SKILL_AUDIT_SCAN_CAP_BYTES) {
      findings.push(finding("oversized-file", "medium", entry.relPath));
    } else if (!binaryExtension) {
      const sniffed = readFileSync(entry.full).subarray(0, SNIFF_BYTES);
      binary = looksBinary(sniffed);
      if (!binary) {
        text = readFileSync(entry.full, "utf8");
        textByPath.set(entry.relPath, text);
        if (text.startsWith("#!")) findings.push(finding("executable", "high", entry.relPath, 1));
      }
    }
    if (executable) findings.push(finding("executable", "high", entry.relPath));
    if (binary) findings.push(finding("binary", "high", entry.relPath));
    if (isHookPath(entry.relPath)) findings.push(finding("hook", "high", entry.relPath));
    if (isInstallScript(entry.relPath)) findings.push(finding("install-script", "high", entry.relPath));
    if (entry.relPath !== "metadata.json" && !referenced.has(entry.relPath)) {
      findings.push(finding("unreferenced-file", unreferencedSeverity(entry.relPath), entry.relPath));
    }
    if (text) {
      allows.push(...allowMarkers(entry.relPath, text));
      findings.push(...contentFindings(entry.relPath, text));
    }
  }

  const frontmatterPin = readFrontmatterProvenance(frontmatter);
  const suitePin = firstPartyProvenance(skillDir);
  const repoPin = inRepoFirstParty(skillDir, frontmatter);
  let provenance: SkillAuditProvenance;
  if (frontmatterPin.pinned) {
    provenance = { status: "pinned", ...frontmatterPin.pinned };
  } else if (suitePin && !frontmatterPin.invalid) {
    provenance = suitePin;
  } else if (repoPin && !frontmatterPin.invalid) {
    provenance = repoPin;
  } else {
    provenance = { status: "missing" };
    findings.push(finding(frontmatterPin.invalid ? "invalid-provenance" : "missing-provenance", "high", "SKILL.md"));
  }

  applyAllows(findings, allows);
  findings.sort((left, right) => {
    if (left.severity !== right.severity) return left.severity === "high" ? -1 : 1;
    if (left.path !== right.path) return left.path < right.path ? -1 : 1;
    return (left.line ?? 0) - (right.line ?? 0);
  });
  return {
    path: skillDir,
    name: skillNameFrom(frontmatter, skillDir),
    provenance,
    findings,
  };
}

function assertAuditRoot(root: string): void {
  let info;
  try {
    info = lstatSync(root);
  } catch {
    throw new SkillAuditError("skill_audit_not_found", `skill directory not found: ${root}`);
  }
  if (info.isSymbolicLink()) {
    throw new SkillAuditError("skill_audit_symlink", `skill path is a symlink and was not followed: ${root}`);
  }
  if (!info.isDirectory()) {
    throw new SkillAuditError("skill_audit_not_a_directory", `skill path is not a directory: ${root}`);
  }
}

function directoryHasSkill(directory: string): boolean {
  try {
    return statSync(join(directory, "SKILL.md")).isFile();
  } catch {
    return false;
  }
}

/**
 * Audit one skill directory, or each immediate child directory that contains
 * SKILL.md. Files that sit beside those children are outside the check.
 */
export function auditSkills(root: string): SkillAuditReport {
  const resolved = resolve(root);
  assertAuditRoot(resolved);
  const targets: string[] = [];
  if (directoryHasSkill(resolved)) {
    targets.push(resolved);
  } else {
    let children;
    try {
      children = readdirSync(resolved, { withFileTypes: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SkillAuditError("skill_audit_unreadable", message);
    }
    for (const child of children) {
      const full = join(resolved, child.name);
      let info;
      try {
        info = lstatSync(full);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) {
        targets.push(full);
        continue;
      }
      if (info.isDirectory() && directoryHasSkill(full)) targets.push(full);
    }
  }
  if (targets.length === 0) {
    throw new SkillAuditError("skill_audit_no_skills", `no SKILL.md under ${resolved}`);
  }
  const skills = targets.map((target) => {
    let info;
    try {
      info = lstatSync(target);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SkillAuditError("skill_audit_unreadable", message);
    }
    if (info.isSymbolicLink()) {
      return {
        path: target,
        name: basename(target),
        provenance: { status: "missing" } as SkillAuditProvenance,
        findings: [finding("symlink", "high", basename(target))],
      };
    }
    return auditOneSkill(target);
  });
  skills.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return { root: resolved, skills };
}

export function remainingHighCount(report: SkillAuditReport): number {
  return report.skills.reduce((count, skill) => {
    return count + skill.findings.filter((item) => item.severity === "high" && !item.annotated).length;
  }, 0);
}

export function formatSkillAudit(report: SkillAuditReport): string {
  const high = remainingHighCount(report);
  const annotated = report.skills.reduce((count, skill) => count + skill.findings.filter((item) => item.annotated).length, 0);
  const interesting = report.skills.filter((skill) => skill.findings.length > 0);
  if (interesting.length === 0) {
    return `audited ${report.skills.length} skill(s), 0 high finding(s)`;
  }
  const lines: string[] = [];
  for (const skill of interesting) {
    const remaining = skill.findings.filter((item) => item.severity === "high" && !item.annotated).length;
    lines.push(`${skill.name}: ${remaining} high finding(s)`);
    for (const item of skill.findings) {
      const where = item.line === undefined ? item.path : `${item.path}:${item.line}`;
      const note = item.annotated ? ` annotated: ${item.reason}` : "";
      lines.push(`  ${item.severity} ${item.rule} ${where}${note}`);
    }
  }
  lines.push(`audited ${report.skills.length} skill(s), ${high} high finding(s), ${annotated} annotated`);
  return lines.join("\n");
}

export function defaultSkillAuditPath(cwd: string): string {
  const suite = join(cwd, "plugins", "kxmd", "skills");
  try {
    if (statSync(suite).isDirectory()) return suite;
  } catch {
    // Fall through to the working directory.
  }
  return cwd;
}
