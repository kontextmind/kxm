import { createHash } from "node:crypto";
import { stringify } from "yaml";
import type { JsonObject, JsonValue } from "./project-config.ts";

export const KXMD_TEMPLATE_ID = "builtin-minimal";
export const KXMD_TEMPLATE_PROVENANCE_PATH = ".kxmd/template-provenance.yaml";
export const CURRENT_KXMD_TEMPLATE_VARIANT: KxmdTemplateVariant = "v5-opencode";
export const SUPPORTED_KXMD_TEMPLATE_VARIANTS = ["v1", "v2", "v3-policy", "v4-registry", "v5-opencode"] as const;

export type KxmdTemplateVariant = typeof SUPPORTED_KXMD_TEMPLATE_VARIANTS[number];

export interface KxmdTemplateFileRecord {
  path: string;
  sha256: string;
  authoritySha256: string;
  bytes: number;
}

export interface KxmdTemplateProvenance {
  schema: "kxmd.template-provenance.v1";
  templateId: typeof KXMD_TEMPLATE_ID;
  templateRevision: string;
  inputs: {
    projectId: string;
    projectName: string;
  };
  files: readonly KxmdTemplateFileRecord[];
}

export interface KxmdRenderedTemplate {
  projectId: string;
  projectName: string;
  templateRevision: string;
  provenance: KxmdTemplateProvenance;
  files: ReadonlyMap<string, Buffer>;
  values: ReadonlyMap<string, JsonObject>;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((candidate) => canonicalJson(candidate)).join(",")}]`;
  return `{${Object.keys(value).sort(compareCodeUnits)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key] as JsonValue)}`).join(",")}}`;
}

export function kxmdContentSha256(input: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(input).digest("hex")}`;
}

function authorityProjection(value: JsonObject): JsonObject {
  const projected = structuredClone(value);
  if (projected.schema === "kxmd.project.v1") delete projected.name;
  if (projected.schema === "kxmd.repository.v1") delete projected.description;
  if (projected.schema === "kxmd.agent.v1") delete projected.purpose;
  if (projected.schema === "kxmd.workflow.v1") delete projected.description;
  return projected;
}

export function kxmdAuthoritySha256(value: JsonObject): string {
  return kxmdContentSha256(canonicalJson(authorityProjection(value)));
}

function coreTemplate(projectId: string, projectName: string, variant: KxmdTemplateVariant): ReadonlyMap<string, JsonObject> {
  const files = new Map<string, JsonObject>([
    [".kxmd/project.yaml", {
      schema: "kxmd.project.v1",
      id: projectId,
      name: projectName,
      defaultWorkflow: "default",
      defaultExecutor: "local",
      defaultHarness: variant === "v5-opencode" ? "opencode" : "pi",
      repositories: [{ id: "control", role: "control", required: true, pathHint: "." }],
      workspace: {
        dirtySnapshot: {
          untracked: "ask",
          dirtySubmodules: "fail",
        },
      },
    }],
    [".kxmd/repo/repo.yaml", {
      schema: "kxmd.repository.v1",
      projectId,
      repositoryId: "control",
      description: "Authoritative project configuration and repository content.",
      defaultAccess: "write",
    }],
    [".kxmd/agents/coordinator.yaml", {
      schema: "kxmd.agent.v1",
      purpose: variant === "v1" || variant === "v4-registry" || variant === "v5-opencode"
        ? "Coordinate the pinned workflow and emit schema-validated commands."
        : "Coordinate the pinned workflow and emit validated, reviewable commands.",
      tools: { preset: "coordinator" },
      defaultRepositoryAccess: "read",
      repositories: { control: variant === "v3-policy" ? "write" : "read" },
      network: "provider-only",
      resultSchema: "kxmd.assignment-result.v1",
    }],
    [".kxmd/agents/implementer.yaml", {
      schema: "kxmd.agent.v1",
      purpose: "Implement the approved change within the declared repository scope.",
      tools: { preset: "workspace-writer" },
      defaultRepositoryAccess: "none",
      repositories: { control: "write" },
      network: "provider-only",
      resultSchema: "kxmd.assignment-result.v1",
    }],
    [".kxmd/workflows/default.yaml", {
      schema: "kxmd.workflow.v1",
      description: "Plan, implement, and verify a local change.",
      coordinator: "coordinator",
      limits: {
        maxTransitions: 8,
        maxRunDurationMs: 14_400_000,
        maxAgentTimeMs: 21_600_000,
      },
      steps: [
        {
          id: "plan",
          kind: "agent",
          agent: "coordinator",
          maxAttempts: 2,
          repositories: { control: "read" },
          requiredEvidence: [{ key: "plan", kind: "artifact" }],
          timeoutMs: 1_200_000,
          on: {
            passed: "implement",
            blocked: { target: "$terminal", terminalStatus: "failed" },
          },
        },
        {
          id: "implement",
          kind: "agent",
          agent: "implementer",
          maxAttempts: 3,
          repositories: { control: "write" },
          assignments: {
            allowedAgents: ["implementer"],
            minimum: 1,
            target: 1,
            maximum: 1,
            maxParallel: 1,
            maxAttemptsPerAssignment: 2,
            maxWriteRepositories: 1,
          },
          requiredEvidence: [{ key: "implementation-diff", kind: "artifact" }],
          timeoutMs: 3_600_000,
          on: {
            passed: "verify",
            failed: { target: "$terminal", terminalStatus: "failed" },
            blocked: { target: "$terminal", terminalStatus: "failed" },
          },
        },
        {
          id: "verify",
          kind: "gate",
          gate: "test",
          maxAttempts: 3,
          repositories: { control: "write" },
          requiredEvidence: [{ key: "local-gates", kind: "gate" }],
          timeoutMs: 3_600_000,
          on: {
            passed: { target: "$terminal", terminalStatus: "completed" },
            "implementation-failure": { target: "implement", maxTransitions: 3 },
            failed: { target: "$terminal", terminalStatus: "failed" },
          },
        },
      ],
    }],
  ]);
  if (variant === "v4-registry" || variant === "v5-opencode") {
    const coordinator = files.get(".kxmd/agents/coordinator.yaml");
    if (coordinator) {
      files.delete(".kxmd/agents/coordinator.yaml");
      files.set(".kxmd/agents/planner.yaml", { ...coordinator, role: "planner", aliases: ["coordinator"] });
    }
    const implementer = files.get(".kxmd/agents/implementer.yaml");
    if (implementer) {
      files.delete(".kxmd/agents/implementer.yaml");
      files.set(".kxmd/agents/writer.yaml", { ...implementer, role: "writer", aliases: ["implementer"] });
    }
    const workflow = files.get(".kxmd/workflows/default.yaml");
    if (workflow) {
      const limits = { ...(workflow.limits as JsonObject) };
      delete limits.maxAgentTimeMs;
      const steps = (workflow.steps as JsonObject[]).map((step) => {
        if (step.id === "plan") {
          const on = { ...(step.on as JsonObject), passed: "writer" };
          return { ...step, agent: "planner", on };
        }
        if (step.id === "implement") {
          const assignments = { ...(step.assignments as JsonObject), allowedAgents: ["writer"] };
          return { ...step, id: "writer", aliases: ["implement"], agent: "writer", assignments };
        }
        if (step.id === "verify") {
          const on = { ...(step.on as JsonObject) };
          const failure = on["implementation-failure"];
          if (failure && typeof failure === "object" && !Array.isArray(failure)) {
            on["implementation-failure"] = { ...(failure as JsonObject), target: "writer" };
          }
          return { ...step, on };
        }
        return step;
      });
      files.set(".kxmd/workflows/default.yaml", { ...workflow, coordinator: "planner", limits, steps });
    }
    // The two roster models the template names, plus the vision selector the
    // built-in gate defaults to. That selector has no model file and is not a
    // roster route. A fresh project can be driven without falling through to
    // an unadmitted default model.
    // Route ids follow <harness>-<model-slug>. grok-default and fable-default
    // remain aliases so an existing --route flag still resolves.
    files.set(".kxmd/routes.yaml", {
      schema: "kxmd.routes.v2",
      updatedAt: "2026-10-21T00:00:00.000Z",
      admitted: ["anthropic/fable", "xai/grok-4.7", "openrouter/z-ai/glm-5.3-flash"],
      disabled: [],
    });
    files.set(".kxmd/models/grok-grok-4-7.yaml", {
      schema: "kxmd.model.v2",
      id: "grok-grok-4-7",
      aliases: ["grok-default"],
      harness: "grok",
      model: "grok-4.7",
      vendor: "xai",
      status: "admitted",
      permissions: ["edit"],
    });
    files.set(".kxmd/models/claude-fable.yaml", {
      schema: "kxmd.model.v2",
      id: "claude-fable",
      aliases: ["fable-default"],
      harness: "claude",
      model: "fable",
      vendor: "anthropic",
      status: "admitted",
      permissions: ["read-only"],
    });
    files.set(".kxmd/roles/writer.yaml", {
      schema: "kxmd.role.v2",
      id: "writer",
      purpose: "writer",
      permission: "edit",
      description: "Primary implementation agent.",
      roster: [{ route: "grok-grok-4-7", effort: "medium" }],
    });
    files.set(".kxmd/roles/planner.yaml", {
      schema: "kxmd.role.v2",
      id: "planner",
      purpose: "planner",
      permission: "read-only",
      description: "Plans the change before implementation.",
      roster: [{ route: "claude-fable", effort: "medium" }],
    });
    files.set(".kxmd/gates.yaml", {
      schema: "kxmd.gate-registry.v1",
      gates: { test: { kind: "command", argv: ["npm", "test"], timeoutMs: 3_600_000 } },
    });
  }
  return files;
}

function provenanceRevision(files: readonly KxmdTemplateFileRecord[]): string {
  return kxmdContentSha256(canonicalJson(files.map((file) => ({
    path: file.path,
    sha256: file.sha256,
    authoritySha256: file.authoritySha256,
    bytes: file.bytes,
  }))));
}

export function renderKxmdTemplate(
  projectId: string,
  projectName: string,
  variant: KxmdTemplateVariant = CURRENT_KXMD_TEMPLATE_VARIANT,
): KxmdRenderedTemplate {
  const values = coreTemplate(projectId, projectName, variant);
  const coreFiles = new Map<string, Buffer>();
  const records = [...values.entries()].map(([path, value]) => {
    const bytes = Buffer.from(stringify(value, { lineWidth: 0 }), "utf8");
    coreFiles.set(path, bytes);
    return {
      path,
      sha256: kxmdContentSha256(bytes),
      authoritySha256: kxmdAuthoritySha256(value),
      bytes: bytes.byteLength,
    } satisfies KxmdTemplateFileRecord;
  }).sort((left, right) => compareCodeUnits(left.path, right.path));
  const templateRevision = provenanceRevision(records);
  const provenance: KxmdTemplateProvenance = {
    schema: "kxmd.template-provenance.v1",
    templateId: KXMD_TEMPLATE_ID,
    templateRevision,
    inputs: { projectId, projectName },
    files: records,
  };
  const fileEntries: [string, Buffer][] = [...coreFiles.entries()];
  fileEntries.push([
    KXMD_TEMPLATE_PROVENANCE_PATH,
    Buffer.from(stringify(provenance as unknown as JsonObject, { lineWidth: 0 }), "utf8"),
  ]);
  fileEntries.sort(([left], [right]) => compareCodeUnits(left, right));
  const files = new Map<string, Buffer>(fileEntries);
  return { projectId, projectName, templateRevision, provenance, files, values };
}

export function validatedTemplateProvenance(value: JsonObject): KxmdTemplateProvenance | undefined {
  if (value.schema !== "kxmd.template-provenance.v1" || value.templateId !== KXMD_TEMPLATE_ID) return undefined;
  const candidate = value as unknown as KxmdTemplateProvenance;
  return provenanceRevision(candidate.files) === candidate.templateRevision ? candidate : undefined;
}

/** Resolve provenance only when its complete manifest equals a built-in baseline. */
export function resolveKxmdTemplateBaseline(value: JsonObject): KxmdTemplateProvenance | undefined {
  const candidate = validatedTemplateProvenance(value);
  if (!candidate) return undefined;
  for (const variant of SUPPORTED_KXMD_TEMPLATE_VARIANTS) {
    const known = renderKxmdTemplate(candidate.inputs.projectId, candidate.inputs.projectName, variant).provenance;
    if (known.templateRevision === candidate.templateRevision
      && canonicalJson(known as unknown as JsonObject) === canonicalJson(candidate as unknown as JsonObject)) {
      return candidate;
    }
  }
  return undefined;
}
