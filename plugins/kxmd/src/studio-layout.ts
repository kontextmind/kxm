/**
 * KXMD Web Studio Layout Engine (Phase 10 / Decision D14)
 * Generates form/stepper metadata, ELK/React Flow-derived DAG nodes/edges,
 * and Temporal swimlane activity timelines from compiled plans and run states.
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { parse as parseYaml } from "yaml";
import { compileKxmdWorkflow, type KxmdCompiledPlan, type KxmdCompiledStep } from "./engine-compile.ts";
import type { KxmdRunState } from "./engine-fold.ts";

export const STUDIO_LAYOUT_SCHEMA = "kxmd.studio-layout.v1" as const;
export const WORKSPACE_STUDIO_SCHEMA = "kxmd.workspace-studio.v1" as const;

export interface WorkspaceStudioMeta {
  slug?: string | undefined;
  projectId?: string | undefined;
}

export interface WorkspaceStudioStarterDoc {
  schema: typeof WORKSPACE_STUDIO_SCHEMA;
  workspaceName: string;
  projectId: string;
  overview: string;
  subsystems: Array<{ name: string; role: string; boundary: string; status: string }>;
  overlaps: Array<{ boundary: string; overlap: string; canonical: string }>;
  harnesses: Array<{ name: string; binary: string; source: string; status: string }>;
  roadmap: Array<{
    wave: string;
    title: string;
    status: "done" | "next" | "planned";
    steps: Array<{ id: string; status: "done" | "open"; title: string; detail: string }>;
  }>;
}

function safeReadText(filePath: string, maxBytes = 32_768): string | undefined {
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size > maxBytes * 4) return undefined;
    const raw = readFileSync(filePath, "utf8");
    return raw.length > maxBytes ? raw.slice(0, maxBytes) + "\n\n...(truncated)" : raw;
  } catch {
    return undefined;
  }
}

function safeParseYaml(filePath: string): Record<string, unknown> | undefined {
  const raw = safeReadText(filePath, 131_072);
  if (!raw) return undefined;
  try {
    const parsed = parseYaml(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function listWorkspaceRepos(projectRoot: string): string[] {
  const out: string[] = [];
  const reposDir = join(projectRoot, "repos");
  try {
    if (existsSync(reposDir) && statSync(reposDir).isDirectory()) {
      for (const entry of readdirSync(reposDir).sort()) {
        if (entry.startsWith(".")) continue;
        try {
          if (statSync(join(reposDir, entry)).isDirectory()) out.push(`repos/${entry}`);
        } catch {
          // skip unreadable
        }
      }
    }
  } catch {
    // ignore
  }
  if (!out.length) {
    try {
      for (const entry of readdirSync(projectRoot).sort()) {
        if (entry.startsWith(".") || ["node_modules", "dist", "logs", "state", "assets", "config", "wiki"].includes(entry)) continue;
        try {
          if (statSync(join(projectRoot, entry)).isDirectory()) out.push(entry);
        } catch {
          // skip
        }
      }
    } catch {
      // ignore
    }
  }
  return out.slice(0, 24);
}

/**
 * Seed starter Architecture + Roadmap Studio content inside a workspace's `.kxmd/`
 * and `wiki/` directories without touching `.kxmd/template-provenance.yaml`.
 * Existing files are never overwritten.
 */
export function ensureStarterWorkspaceStudioContent(
  projectRoot: string,
  meta: WorkspaceStudioMeta = {},
): { created: string[] } {
  const created: string[] = [];
  const kxmdDir = join(projectRoot, ".kxmd");
  if (!existsSync(kxmdDir)) return { created };

  const projectDoc = safeParseYaml(join(kxmdDir, "project.yaml"));
  const workspaceName = meta.slug || String(projectDoc?.name || basename(projectRoot) || "workspace");
  const projectId = meta.projectId || String(projectDoc?.id || "prj_local");

  const studioJsonPath = join(kxmdDir, "workspace-studio.json");
  if (!existsSync(studioJsonPath)) {
    const starter: WorkspaceStudioStarterDoc = {
      schema: WORKSPACE_STUDIO_SCHEMA,
      workspaceName,
      projectId,
      overview: `Tailored architecture, roadmap, bot harness, and Git-backed memory control plane for ${workspaceName}. Fleet metrics, usage, and insights live on kxmd.dev; everything specific to this computer and its coding bot lives here at /_studio/.`,
      subsystems: [
        { name: "Control Repository", role: "Git-reviewed .kxmd/, AGENTS.md, CLAUDE.md, and wiki/ docs", boundary: "/workspace/project", status: "active" },
        { name: "Firecracker Bot MicroVM", role: "Isolated hardware-virtualized coding worker with dedicated /dev/vdb project drive", boundary: "kxmd-fcd vsock + secret-stripping sync", status: "active" },
        { name: "Agent CLI Harnesses", role: "OpenCode (oc), Claude, Antigravity (agy), Grok, and Codex (latest official web installs)", boundary: "/usr/local/bin/*", status: "active" },
        { name: "Verification Gates", role: "Command and browser checks gating every workflow completion", boundary: ".kxmd/gates.yaml", status: "active" },
        { name: "Cortex Memory Projection", role: "Read-only projection of Git rules & wiki pages into Engram", boundary: "Git → Cortex (one-way)", status: "active" },
      ],
      overlaps: [
        {
          boundary: "Fleet Portal ↔ Instance Studio",
          overlap: "Shared visibility into workspace status and plans.",
          canonical: "Metrics, usage, insights, and active fleet plans live on kxmd.dev. Per-VM architecture, workflows, DAGs, bot harnesses, and roadmap live here at /_studio/.",
        },
        {
          boundary: "Git .kxmd/ ↔ Cortex Engram",
          overlap: "Both provide context to assistants and agents.",
          canonical: "Author rules, architecture, and roadmap in Git (AGENTS.md, CLAUDE.md, wiki/). Project read-only into Cortex on sync/deploy.",
        },
        {
          boundary: "Human Workspace ↔ Bot MicroVM",
          overlap: "Shared source tree for collaboration.",
          canonical: "Secret-stripping chunked sync copies source & .kxmd/ to /dev/vdb while excluding .env, .ssh, auth.json, and git credentials.",
        },
      ],
      harnesses: [
        { name: "OpenCode", binary: "opencode / oc", source: "https://opencode.ai/install", status: "default" },
        { name: "Claude Code", binary: "claude", source: "https://claude.ai/install.sh", status: "installed" },
        { name: "Antigravity CLI", binary: "agy", source: "https://antigravity.google/cli/install.sh", status: "installed" },
        { name: "Grok CLI", binary: "grok", source: "https://x.ai/cli/install.sh", status: "installed" },
        { name: "Codex CLI", binary: "codex", source: "https://chatgpt.com/codex/install.sh", status: "installed" },
      ],
      roadmap: [
        {
          wave: "Wave 1",
          title: "Foundation & Workspace Isolation",
          status: "done",
          steps: [
            { id: "W1.1", status: "done", title: "Initialize .kxmd/ project & workflow definitions", detail: "Project configuration, roles, models, and verification gates bootstrapped." },
            { id: "W1.2", status: "done", title: "Attach isolated Firecracker bot runtime & 1Password Environment", detail: "Per-bot scoped kxmd_env_* key materialized without placing master 1Password key in guest." },
            { id: "W1.3", status: "done", title: "Seed starter Architecture, Roadmap & Wiki docs", detail: "Workspace Studio (/_studio/) and Git-to-Cortex projection ready." },
          ],
        },
        {
          wave: "Wave 2",
          title: "Feature Build & Verification Gates",
          status: "next",
          steps: [
            { id: "W2.1", status: "open", title: "Customize AGENTS.md and .kxmd/gates.yaml commands", detail: "Define repository lint, build, and test verification commands." },
            { id: "W2.2", status: "open", title: "Connect primary repository and run smoke workflow", detail: "Confirm end-to-end bot execution, receipt verification, and secret-free sync." },
            { id: "W2.3", status: "open", title: "Update wiki/architecture.md with service boundaries", detail: "Document APIs, data stores, and integration contracts for agents." },
          ],
        },
        {
          wave: "Wave 3",
          title: "Production Readiness & Observability",
          status: "planned",
          steps: [
            { id: "W3.1", status: "open", title: "Configure preview port & custom domain", detail: "Default preview routes on port 8000 (fallback 3000); additional ports on /p/<port>/." },
            { id: "W3.2", status: "open", title: "Add dual-critic review & browser verification gates", detail: "Require independent review and CDP checks before production deploys." },
          ],
        },
      ],
    };
    writeFileSync(studioJsonPath, JSON.stringify(starter, null, 2) + "\n", "utf8");
    created.push(".kxmd/workspace-studio.json");
  }

  const wikiDir = join(projectRoot, "wiki");
  const archPath = join(wikiDir, "architecture.md");
  const roadmapPath = join(wikiDir, "roadmap.md");
  if (!existsSync(archPath) || !existsSync(roadmapPath)) {
    mkdirSync(wikiDir, { recursive: true });
    if (!existsSync(archPath)) {
      writeFileSync(
        archPath,
        [
          `# ${workspaceName} Architecture`,
          "",
          `> Starter architecture doc for **${workspaceName}** (\`${projectId}\`). Edit this file in Git; Cortex projects it read-only on sync.`,
          "",
          "## Core Boundaries",
          "- **Control repository**: `.kxmd/`, `AGENTS.md`, `CLAUDE.md`, and `wiki/`.",
          "- **Bot compute**: Dedicated Firecracker microVM with `/dev/vdb` secret-stripping project sync.",
          "- **Agent CLIs**: `opencode` (`oc`), `claude`, `agy`, `grok`, and `codex`.",
          "- **Per-VM Studio**: Served at `/_studio/` (this instance); fleet metrics & insights live on `kxmd.dev`.",
          "",
          "## Overlaps & Sources of Truth",
          "- Author rules and design docs in Git here; never treat Cortex chat summaries as the source of record.",
          "- Update `.kxmd/gates.yaml` when adding build, lint, or browser checks.",
          "",
        ].join("\n"),
        "utf8",
      );
      created.push("wiki/architecture.md");
    }
    if (!existsSync(roadmapPath)) {
      writeFileSync(
        roadmapPath,
        [
          `# ${workspaceName} Roadmap`,
          "",
          `> Starter milestone roadmap for **${workspaceName}**. Mirrors \`.kxmd/workspace-studio.json\` and projects into Cortex Engram.`,
          "",
          "## Wave 1 — Foundation & Workspace Isolation (done)",
          "- [x] Initialize `.kxmd/` project & workflow definitions",
          "- [x] Attach isolated Firecracker bot runtime & 1Password Environment",
          "- [x] Seed starter Architecture, Roadmap & Wiki docs",
          "",
          "## Wave 2 — Feature Build & Verification Gates (next)",
          "- [ ] Customize `AGENTS.md` and `.kxmd/gates.yaml` commands",
          "- [ ] Connect primary repository and run `smoke` workflow",
          "- [ ] Update `wiki/architecture.md` with service boundaries",
          "",
          "## Wave 3 — Production Readiness (planned)",
          "- [ ] Configure preview port (`8000` default) and custom domain",
          "- [ ] Add dual-critic review & browser verification gates",
          "",
        ].join("\n"),
        "utf8",
      );
      created.push("wiki/roadmap.md");
    }
  }

  return { created };
}

export function readWorkspaceStudioSnapshot(projectRoot: string): Record<string, unknown> {
  const kxmdDir = join(projectRoot, ".kxmd");
  ensureStarterWorkspaceStudioContent(projectRoot);

  const projectDoc = safeParseYaml(join(kxmdDir, "project.yaml")) ?? {};
  let studioDoc: Record<string, unknown> = {};
  const studioRaw = safeReadText(join(kxmdDir, "workspace-studio.json"), 131_072);
  if (studioRaw) {
    try {
      const parsed = JSON.parse(studioRaw);
      if (parsed && typeof parsed === "object") studioDoc = parsed as Record<string, unknown>;
    } catch {
      studioDoc = {};
    }
  }

  const workflows: Array<{ id: string; description: string; stepsCount: number; layout: StudioLayoutPayload | null }> = [];
  const wfDir = join(kxmdDir, "workflows");
  if (existsSync(wfDir)) {
    for (const file of readdirSync(wfDir).sort()) {
      if (!file.endsWith(".yaml") && !file.endsWith(".yml")) continue;
      const wfId = file.replace(/\.(yaml|yml)$/, "");
      const parsed = safeParseYaml(join(wfDir, file));
      let layout: StudioLayoutPayload | null = null;
      if (parsed) {
        try {
          layout = generateStudioLayout(compileKxmdWorkflow({ id: wfId, value: parsed as any }));
        } catch {
          layout = null;
        }
      }
      workflows.push({
        id: wfId,
        description: String(parsed?.description ?? ""),
        stepsCount: Array.isArray(parsed?.steps) ? parsed.steps.length : 0,
        layout,
      });
    }
  }

  const tasks: Array<Record<string, unknown>> = [];
  const tasksDir = join(kxmdDir, "tasks");
  if (existsSync(tasksDir)) {
    for (const file of readdirSync(tasksDir).sort()) {
      if (!file.endsWith(".yaml") && !file.endsWith(".yml")) continue;
      const parsed = safeParseYaml(join(tasksDir, file));
      if (parsed) tasks.push({ id: parsed.id ?? file.replace(/\.(yaml|yml)$/, ""), ...parsed });
    }
  }

  const roles: Array<Record<string, unknown>> = [];
  const rolesDir = join(kxmdDir, "roles");
  if (existsSync(rolesDir)) {
    for (const file of readdirSync(rolesDir).sort()) {
      if (!file.endsWith(".yaml") && !file.endsWith(".yml")) continue;
      const parsed = safeParseYaml(join(rolesDir, file));
      if (parsed) roles.push({ id: parsed.id ?? file.replace(/\.(yaml|yml)$/, ""), ...parsed });
    }
  }

  const models: Array<Record<string, unknown>> = [];
  const modelsDir = join(kxmdDir, "models");
  if (existsSync(modelsDir)) {
    for (const file of readdirSync(modelsDir).sort()) {
      if (!file.endsWith(".yaml") && !file.endsWith(".yml")) continue;
      if (file === "inventory.yaml") continue;
      const parsed = safeParseYaml(join(modelsDir, file));
      if (parsed) models.push({ id: parsed.id ?? file.replace(/\.(yaml|yml)$/, ""), ...parsed });
    }
  }

  const gatesDoc = safeParseYaml(join(kxmdDir, "gates.yaml")) ?? {};
  const gatesMap = (gatesDoc.gates && typeof gatesDoc.gates === "object" && !Array.isArray(gatesDoc.gates))
    ? (gatesDoc.gates as Record<string, unknown>)
    : {};

  const memoryDocs: Array<{ path: string; title: string; content: string }> = [];
  for (const rel of ["AGENTS.md", "CLAUDE.md", ".kxmd/README.md"]) {
    const text = safeReadText(join(projectRoot, rel), 16_384);
    if (text) memoryDocs.push({ path: rel, title: rel, content: text });
  }
  const wikiDir = join(projectRoot, "wiki");
  if (existsSync(wikiDir)) {
    for (const file of readdirSync(wikiDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const rel = `wiki/${file}`;
      const text = safeReadText(join(projectRoot, rel), 16_384);
      if (text) memoryDocs.push({ path: rel, title: rel, content: text });
    }
  }

  return {
    ok: true,
    schema: WORKSPACE_STUDIO_SCHEMA,
    generatedAt: new Date().toISOString(),
    projectRoot,
    project: {
      id: String(projectDoc.id ?? studioDoc.projectId ?? ""),
      name: String(projectDoc.name ?? studioDoc.workspaceName ?? basename(projectRoot)),
      defaultWorkflow: String(projectDoc.defaultWorkflow ?? "default"),
      defaultHarness: String(projectDoc.defaultHarness ?? "opencode"),
    },
    repos: listWorkspaceRepos(projectRoot),
    studio: studioDoc,
    workflows,
    tasks,
    roles,
    models,
    gates: Object.entries(gatesMap).map(([name, def]) => ({ name, ...(typeof def === "object" && def ? def as Record<string, unknown> : {}) })),
    memoryDocs,
  };
}

export interface StudioDagNode {
  id: string;
  type: "agentStep" | "gateStep" | "approvalStep" | "waitStep";
  data: {
    label: string;
    kind: string;
    role?: string | undefined;
    gate?: string | undefined;
    status: "pending" | "preparing" | "running" | "passed" | "failed" | "waiting" | "cancelled";
    stepAttempt?: number | undefined;
    description?: string | undefined;
    outcomes: readonly string[];
  };
  position: { x: number; y: number };
}

export interface StudioDagEdge {
  id: string;
  source: string;
  target: string;
  label?: string | undefined;
  animated?: boolean | undefined;
  style?: { stroke?: string } | undefined;
}

export interface TemporalSwimlaneActivity {
  stepId: string;
  attemptId?: string | undefined;
  status: string;
  startOffsetMs: number;
  durationMs: number;
  stepAttempt: number;
}

export interface TemporalSwimlane {
  role: string;
  agentId?: string | undefined;
  activities: TemporalSwimlaneActivity[];
}

export interface StudioStepperStage {
  id: string;
  label: string;
  kind: string;
  status: "pending" | "active" | "completed" | "failed" | "skipped";
}

export interface StudioLayoutPayload {
  schema: typeof STUDIO_LAYOUT_SCHEMA;
  workflowId: string;
  runId?: string | undefined;
  generatedAt: string;
  stepper: StudioStepperStage[];
  dag: {
    nodes: StudioDagNode[];
    edges: StudioDagEdge[];
  };
  temporalSwimlanes: TemporalSwimlane[];
}

/**
 * Computes deterministic layered DAG coordinates (ELK-style hierarchical ranking)
 * without requiring any manual layout coordinates in the YAML workflow file.
 */
export function generateStudioLayout(
  plan: KxmdCompiledPlan,
  state?: KxmdRunState | undefined,
): StudioLayoutPayload {
  const generatedAt = new Date().toISOString();
  const stepIds = Object.keys(plan.steps);

  // 1. Calculate topological rank/level for each step
  const inDegree: Record<string, number> = {};
  const adj: Record<string, string[]> = {};
  for (const id of stepIds) {
    inDegree[id] = 0;
    adj[id] = [];
  }

  for (const [sourceId, step] of Object.entries(plan.steps)) {
    for (const transition of Object.values(step.transitions)) {
      if (transition.to === "step") {
        if (transition.edge === "back") continue; // Back-edges are cycles (retries), ignore for DAG forward rank
        const targetStepId = transition.target;
        if (plan.steps[targetStepId]) {
          adj[sourceId]!.push(targetStepId);
          inDegree[targetStepId] = (inDegree[targetStepId] ?? 0) + 1;
        }
      }
    }
  }

  // Assign levels (x coordinate columns)
  const levels: Record<string, number> = {};
  const queue: string[] = [];

  if (plan.entryStepId && plan.steps[plan.entryStepId]) {
    queue.push(plan.entryStepId);
    levels[plan.entryStepId] = 0;
  } else {
    for (const id of stepIds) {
      if ((inDegree[id] ?? 0) === 0) {
        queue.push(id);
        levels[id] = 0;
      }
    }
  }

  let iterations = 0;
  const maxIterations = stepIds.length * 4;
  while (queue.length > 0 && iterations++ < maxIterations) {
    const current = queue.shift()!;
    const curLevel = levels[current] ?? 0;
    for (const neighbor of adj[current] ?? []) {
      const nextLevel = Math.max(levels[neighbor] ?? 0, curLevel + 1);
      if (levels[neighbor] === undefined || nextLevel > levels[neighbor]!) {
        levels[neighbor] = nextLevel;
        queue.push(neighbor);
      }
    }
  }

  // Default any unassigned step to 0
  for (const id of stepIds) {
    if (levels[id] === undefined) levels[id] = 0;
  }

  // Group steps by level to determine y positions
  const byLevel: Record<number, string[]> = {};
  for (const [id, lvl] of Object.entries(levels)) {
    if (!byLevel[lvl]) byLevel[lvl] = [];
    byLevel[lvl]!.push(id);
  }

  const nodes: StudioDagNode[] = [];
  const edges: StudioDagEdge[] = [];
  const X_SPACING = 240;
  const Y_SPACING = 120;

  for (const [lvlStr, idsInLevel] of Object.entries(byLevel)) {
    const lvl = Number(lvlStr);
    const x = lvl * X_SPACING;
    const startY = -(idsInLevel.length - 1) * (Y_SPACING / 2);

    idsInLevel.forEach((stepId, index) => {
      const step = plan.steps[stepId]!;
      const y = startY + index * Y_SPACING;

      let status: StudioDagNode["data"]["status"] = "pending";
      let stepAttempt: number | undefined = undefined;

      if (state) {
        if (state.currentStep?.stepId === stepId) {
          status = state.currentStep.status === "running" ? "running" : "preparing";
          stepAttempt = state.currentStep.stepAttempt;
        } else if (state.stepAttempts[stepId] !== undefined) {
          status = "passed";
          stepAttempt = state.stepAttempts[stepId];
        }
      }

      let type: StudioDagNode["type"] = "agentStep";
      let role: string | undefined = undefined;
      let gate: string | undefined = undefined;

      if (step.kind === "agent" || step.kind === "moa") {
        type = "agentStep";
        role = step.agent;
      } else if (step.kind === "gate") {
        type = "gateStep";
        gate = step.gate;
      } else if (step.kind === "approval") {
        type = "approvalStep";
      } else if (step.kind === "wait") {
        type = "waitStep";
      }

      nodes.push({
        id: stepId,
        type,
        data: {
          label: step.description ?? stepId,
          kind: step.kind,
          role,
          gate,
          status,
          stepAttempt,
          description: step.instructions,
          outcomes: step.outcomes,
        },
        position: { x, y },
      });

      // Build edges
      for (const [outcome, transition] of Object.entries(step.transitions)) {
        if (transition.to === "step") {
          const targetStepId = transition.target;
          if (plan.steps[targetStepId]) {
            edges.push({
              id: `e_${stepId}_to_${targetStepId}_${outcome}`,
              source: stepId,
              target: targetStepId,
              label: outcome !== "passed" && outcome !== "completed" ? outcome : undefined,
              animated: status === "running",
              style: {
                stroke: outcome === "failed" ? "#ef4444" : outcome === "warning" ? "#f59e0b" : "#64748b",
              },
            });
          }
        }
      }
    });
  }

  // 2. Stepper stages (linear path)
  const stepper: StudioStepperStage[] = plan.order.map((stepId) => {
    const step = plan.steps[stepId];
    let status: StudioStepperStage["status"] = "pending";
    if (state) {
      if (state.currentStep?.stepId === stepId) {
        status = "active";
      } else if (state.stepAttempts[stepId] !== undefined) {
        status = "completed";
      }
    }
    return {
      id: stepId,
      label: step?.description ?? stepId,
      kind: step?.kind ?? "unknown",
      status,
    };
  });

  // 3. Temporal Swimlanes
  const swimlanesByRole: Record<string, TemporalSwimlaneActivity[]> = {};
  let currentOffset = 0;

  for (const stepId of plan.order) {
    const step = plan.steps[stepId];
    const role = step && (step.kind === "agent" || step.kind === "moa") ? step.agent : "engine-coordinator";
    if (!swimlanesByRole[role]) swimlanesByRole[role] = [];

    const duration = step?.timeoutMs ? Math.min(step.timeoutMs, 5000) : 3000;
    swimlanesByRole[role]!.push({
      stepId,
      status: state?.currentStep?.stepId === stepId ? "running" : "completed",
      startOffsetMs: currentOffset,
      durationMs: duration,
      stepAttempt: state?.stepAttempts[stepId] ?? 1,
    });
    currentOffset += duration;
  }

  const temporalSwimlanes: TemporalSwimlane[] = Object.entries(swimlanesByRole).map(([role, activities]) => ({
    role,
    activities,
  }));

  return {
    schema: STUDIO_LAYOUT_SCHEMA,
    workflowId: plan.workflowId,
    runId: state ? "active-run" : undefined,
    generatedAt,
    stepper,
    dag: { nodes, edges },
    temporalSwimlanes,
  };
}

export const DEFAULT_STUDIO_PORT = 4242; // Decision Q8 & D14

export interface StudioServerOptions {
  port?: number | undefined;
  host?: string | undefined;
  projectRoot?: string | undefined;
  sessionToken?: string | undefined;
  planProvider?: (() => KxmdCompiledPlan | undefined) | undefined;
  stateProvider?: (() => KxmdRunState | undefined) | undefined;
  onMutation?: ((command: string, args: Record<string, unknown>) => Promise<{ ok: boolean; result?: unknown; error?: string }> | { ok: boolean; result?: unknown; error?: string }) | undefined;
  controlUrl?: string | undefined;
}

export interface StudioServerHandle {
  server: Server;
  port: number;
  listen: () => Promise<number>;
  close: () => Promise<void>;
}

function isKxmdAccountView(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const account = value as Record<string, unknown>;
  return account.account === "kxmd"
    && account.database === "kxmd"
    && account.namespace === "kxmd"
    && account.role === "kxmd";
}

/**
 * Embedded Web Studio Local Server (Decision Q8 & D14).
 * Serves the visual DAG, form stepper, and Temporal swimlane dashboards on http://localhost:4242.
 * Enforces strict audit parity: web mutations authenticate via SessionToken and map 1:1 to CLI commands.
 */
export function createStudioServer(options: StudioServerOptions = {}): StudioServerHandle {
  const targetPort = options.port ?? DEFAULT_STUDIO_PORT;
  const host = options.host ?? "127.0.0.1";

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const rawUrl = new URL(req.url ?? "/", `http://${req.headers.host || "localhost"}`);
    const pathname = rawUrl.pathname === "/_studio"
      ? "/"
      : rawUrl.pathname.startsWith("/_studio/")
        ? rawUrl.pathname.slice("/_studio".length)
        : rawUrl.pathname;
    const url = { pathname, searchParams: rawUrl.searchParams };

    // CORS headers
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === "/health" || url.pathname === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, studio: true, port: targetPort }));
      return;
    }

    if (url.pathname === "/api/workspace" && req.method === "GET") {
      const root = options.projectRoot ?? process.cwd();
      const snapshot = readWorkspaceStudioSnapshot(root);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(snapshot));
      return;
    }

    if (url.pathname === "/api/control/account" && req.method === "GET") {
      const base = options.controlUrl ?? process.env.KXMD_CONTROL_URL;
      if (!base) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "control_unconfigured" }));
        return;
      }
      let upstream: Response;
      try {
        upstream = await fetch(new URL("/v1/account", base), {
          signal: AbortSignal.timeout(3_000),
        });
      } catch {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "control_unreachable" }));
        return;
      }
      const contentType = upstream.headers.get("content-type");
      if (!contentType?.toLowerCase().startsWith("application/json")) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "control_response_invalid" }));
        return;
      }
      let body: unknown;
      try {
        body = await upstream.json();
      } catch {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "control_response_invalid" }));
        return;
      }
      if (upstream.ok && !isKxmdAccountView(body)) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "control_response_invalid" }));
        return;
      }
      res.writeHead(upstream.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    if (url.pathname === "/api/layout" && req.method === "GET") {
      const plan = options.planProvider?.();
      if (!plan) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "no_active_workflow_plan" }));
        return;
      }
      const state = options.stateProvider?.();
      const layout = generateStudioLayout(plan, state);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, layout }));
      return;
    }

    if (url.pathname === "/api/mutate" && req.method === "POST") {
      // 1. Strict Authentication via SessionToken
      if (options.sessionToken) {
        const auth = req.headers.authorization;
        const expected = `Bearer ${options.sessionToken}`;
        if (!auth || auth !== expected) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            ok: false,
            error: "unauthorized",
            message: "Valid SessionToken required for Web Studio mutations",
          }));
          return;
        }
      }

      // 2. Read request body
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      let body: { command?: string; args?: Record<string, unknown> };
      try {
        body = JSON.parse(bodyStr);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "malformed_json" }));
        return;
      }

      const command = body.command;
      const args = body.args ?? {};
      if (!command || typeof command !== "string") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "missing_command" }));
        return;
      }

      // 3. Strict Audit Parity: verify command maps 1:1 to underlying CLI commands
      const ALLOWED_CLI_MUTATIONS = [
        "workflow.signal",
        "workflow.checkpoint",
        "workflow.wait",
        "workflow.start",
        "run.cancel",
        "config.set",
        "task.update",
        "task.sync",
        "peer.send",
        "peer.reply",
        "gate.signal",
        "gate.degrade",
      ];

      if (!ALLOWED_CLI_MUTATIONS.includes(command)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: false,
          error: "unsupported_web_mutation",
          message: `Command '${command}' does not have a 1:1 underlying CLI audit mapping`,
        }));
        return;
      }

      const mutationId = `mut_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      if (options.onMutation) {
        try {
          const outcome = await options.onMutation(command, args);
          res.writeHead(outcome.ok ? 200 : 400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ mutationId, ...outcome }));
        } catch (err: unknown) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ mutationId, ok: false, error: (err as Error).message }));
        }
        return;
      }

      res.writeHead(501, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: false,
        executed: false,
        mutationId,
        command,
        mappedToCli: false,
        error: "mutation_handler_missing",
      }));
      return;
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>KXMD Web Studio</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    :root {
      --bg: #101010;
      --bar: #161616;
      --row: #1c1c1c;
      --line: #2a2a2a;
      --ink: #f4f0e6;
      --mute: #9a9a9a;
      --dim: #6a6a6a;
      --accent: #3068da;
      --accent-hi: #5f8aea;
      --ok: #4ade80;
      --warn: #fbbf24;
      --bad: #f87171;
    }
    * { box-sizing: border-box; }
    body {
      font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--ink);
      margin: 0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }
    header {
      background: var(--bar);
      border-bottom: 1px solid var(--line);
      padding: 12px 22px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      position: sticky;
      top: 0;
      z-index: 20;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand h1 { font-size: 16px; font-weight: 700; margin: 0; letter-spacing: -0.02em; }
    .pill {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 3px 9px; border-radius: 999px; font-size: 11px;
      border: 1px solid var(--line); background: var(--row); color: var(--mute);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .pill.ok { border-color: rgba(74,222,128,.35); color: var(--ok); }
    .pill.accent { border-color: rgba(48,104,218,.45); color: var(--accent-hi); }
    .pill.warn { border-color: rgba(251,191,36,.4); color: var(--warn); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); }
    nav.tabs {
      display: flex; flex-wrap: wrap; gap: 6px;
      padding: 10px 22px; background: var(--bar); border-bottom: 1px solid var(--line);
    }
    nav.tabs button {
      border: 1px solid transparent; background: transparent; color: var(--mute);
      padding: 7px 12px; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;
    }
    nav.tabs button:hover { color: var(--ink); background: var(--row); }
    nav.tabs button.active { color: var(--ink); background: var(--row); border-color: var(--line); }
    main { max-width: 1240px; width: 100%; margin: 0 auto; padding: 20px 22px 48px; flex: 1; }
    .tab-pane { display: none; flex-direction: column; gap: 16px; }
    .tab-pane.active { display: flex; }
    .grid { display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
    .panel { background: var(--bar); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
    .panel-title {
      font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em;
      color: var(--mute); margin: 0 0 12px; font-weight: 700;
    }
    .card { background: var(--row); border: 1px solid var(--line); border-radius: 10px; padding: 12px; }
    .card h3 { margin: 0 0 4px; font-size: 14px; }
    .muted { color: var(--mute); font-size: 12.5px; line-height: 1.45; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th, td { text-align: left; padding: 9px 10px; border-top: 1px solid var(--line); vertical-align: top; }
    th { color: var(--mute); font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; border-top: none; }
    .toggles { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    label.toggle {
      display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--mute);
      padding: 5px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--row); cursor: pointer;
    }
    .step-row { display: flex; gap: 10px; padding: 9px 10px; border-top: 1px solid var(--line); align-items: flex-start; }
    .step-row.done.strike .step-title { text-decoration: line-through; opacity: 0.58; }
    .step-row.done.hidden { display: none; }
    .stepper { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .step-badge {
      padding: 6px 12px; border-radius: 8px; background: var(--row); border: 1px solid var(--line);
      font-size: 12.5px; font-weight: 600;
    }
    .step-badge.active { border-color: var(--accent-hi); color: var(--accent-hi); }
    .step-badge.completed { border-color: var(--ok); color: var(--ok); }
    .step-badge.failed { border-color: var(--bad); color: var(--bad); }
    .dag-wrap { display: grid; grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr); gap: 14px; }
    @media (max-width: 900px) { .dag-wrap { grid-template-columns: 1fr; } }
    .dag-panel { position: relative; min-height: 290px; overflow: auto; background: #0c0c0c; border: 1px solid var(--line); border-radius: 10px; }
    #dagCanvas { position: relative; min-width: 680px; min-height: 280px; padding: 24px; }
    .dag-node {
      position: absolute; width: 210px; background: var(--row); border: 1px solid var(--line);
      border-radius: 8px; padding: 10px 12px;
    }
    .dag-node.running { border-color: var(--accent-hi); }
    .dag-node.passed { border-color: var(--ok); }
    .track { margin-bottom: 10px; }
    .track-bar-bg { background: var(--row); height: 18px; border-radius: 5px; position: relative; overflow: hidden; }
    .track-bar { position: absolute; top: 2px; bottom: 2px; background: var(--accent); border-radius: 3px; }
    input, select, textarea {
      width: 100%; background: var(--row); border: 1px solid var(--line); border-radius: 7px;
      color: var(--ink); padding: 7px 9px; font-size: 12.5px; font-family: inherit;
    }
    button.btn {
      background: var(--accent); color: #fff; border: none; border-radius: 8px;
      padding: 8px 14px; font-size: 12.5px; font-weight: 600; cursor: pointer;
    }
    button.btn:hover { background: var(--accent-hi); }
    pre.doc {
      background: #0c0c0c; border: 1px solid var(--line); border-radius: 8px; padding: 12px;
      white-space: pre-wrap; word-break: break-word; font-size: 12px; max-height: 360px; overflow: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #dcd8ce;
    }
    .status-msg { font-size: 12px; padding: 8px; border-radius: 7px; font-family: ui-monospace, monospace; margin-top: 8px; }
    .status-ok { background: rgba(74,222,128,.12); color: var(--ok); border: 1px solid rgba(74,222,128,.3); }
    .status-err { background: rgba(248,113,113,.12); color: var(--bad); border: 1px solid rgba(248,113,113,.3); }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <h1>KXMD Web Studio</h1>
      <span class="pill ok"><span class="dot"></span><span id="wsName">workspace</span></span>
      <span class="pill accent">/_studio/ · Port ${targetPort}</span>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <span class="pill">Harness: <strong id="harnessVal">opencode</strong></span>
      <span class="pill">Project: <strong id="projVal" class="mono">-</strong></span>
      <a class="pill" href="https://kxmd.dev/studio" target="_blank" rel="noreferrer" style="text-decoration:none;color:var(--ink);">Fleet Metrics &amp; Insights ↗</a>
    </div>
  </header>

  <nav class="tabs" id="tabNav">
    <button data-tab="arch" class="active">Architecture &amp; Overlaps</button>
    <button data-tab="roadmap">Roadmap &amp; Tasks</button>
    <button data-tab="workflows">Workflows &amp; DAG</button>
    <button data-tab="bot">Bot, Harnesses &amp; Gates</button>
    <button data-tab="memory">Memory &amp; Rules</button>
  </nav>

  <main>
    <section class="tab-pane active" id="tab-arch">
      <div class="panel">
        <div class="panel-title">Workspace Overview</div>
        <div id="overviewText" class="muted">Loading workspace architecture…</div>
        <div id="repoList" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:12px;"></div>
      </div>
      <div class="panel">
        <div class="panel-title">Subsystems &amp; Boundaries</div>
        <div class="grid" id="subsystemsGrid"></div>
      </div>
      <div class="panel">
        <div class="panel-title">Workspace Overlaps &amp; Sources of Truth</div>
        <table><thead><tr><th>Boundary</th><th>What Overlaps</th><th>Canonical Source</th></tr></thead><tbody id="overlapsBody"></tbody></table>
      </div>
    </section>

    <section class="tab-pane" id="tab-roadmap">
      <div class="panel" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
        <div>
          <div class="panel-title" style="margin:0;">Workspace Milestone Roadmap</div>
          <div class="muted">Starter roadmap in <span class="mono">.kxmd/workspace-studio.json</span> &amp; <span class="mono">wiki/roadmap.md</span>.</div>
        </div>
        <div class="toggles">
          <label class="toggle"><input type="checkbox" id="toggleHideDone"> Hide completed</label>
          <label class="toggle"><input type="checkbox" id="toggleStrikeDone" checked> Line-through completed</label>
        </div>
      </div>
      <div id="roadmapWaves" style="display:flex;flex-direction:column;gap:12px;"></div>
      <div class="panel">
        <div class="panel-title">Tracked KXMD Tasks (.kxmd/tasks/*.yaml)</div>
        <div id="tasksList" class="muted">No tasks recorded yet.</div>
      </div>
    </section>

    <section class="tab-pane" id="tab-workflows">
      <div class="panel" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="panel-title" style="margin:0;">Workflow</span>
          <select id="wfSelect" style="width:auto;min-width:190px;"></select>
        </div>
        <div class="stepper" id="stepperContainer"></div>
      </div>
      <div class="dag-wrap">
        <div class="dag-panel"><div id="dagCanvas"></div></div>
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="panel">
            <div class="panel-title">Activity Swimlanes</div>
            <div id="swimlanesContainer" class="muted">No workflow selected.</div>
          </div>
          <div class="panel">
            <div class="panel-title">Audited CLI Mutations (1:1 Parity)</div>
            <form id="mutationForm" onsubmit="handleMutate(event)" style="display:flex;flex-direction:column;gap:8px;">
              <select id="mutateCmd">
                <option value="workflow.start">workflow.start</option>
                <option value="workflow.signal">workflow.signal</option>
                <option value="workflow.checkpoint">workflow.checkpoint</option>
                <option value="gate.signal">gate.signal</option>
                <option value="task.update">task.update</option>
              </select>
              <textarea id="mutateArgs" rows="3" class="mono">{"workflow": "smoke", "prompt": "studio check"}</textarea>
              <input type="password" id="sessionTokenInput" placeholder="Session token (if enabled)">
              <button type="submit" class="btn">Execute Mutation</button>
              <div id="mutateResult" style="display:none;" class="status-msg"></div>
            </form>
          </div>
        </div>
      </div>
    </section>

    <section class="tab-pane" id="tab-bot">
      <div class="panel">
        <div class="panel-title">Installed Agent CLI Harnesses (Latest Official Web Installs)</div>
        <div class="grid" id="harnessesGrid"></div>
      </div>
      <div class="grid">
        <div class="panel">
          <div class="panel-title">Roles (.kxmd/roles/*.yaml)</div>
          <div id="rolesList" class="muted">-</div>
        </div>
        <div class="panel">
          <div class="panel-title">Verification Gates (.kxmd/gates.yaml)</div>
          <div id="gatesList" class="muted">-</div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-title">Admitted Models (.kxmd/models/*.yaml)</div>
        <div id="modelsList" class="muted">-</div>
      </div>
    </section>

    <section class="tab-pane" id="tab-memory">
      <div class="panel">
        <div class="panel-title">Git-Authored Memory &amp; Rules (Auto-Projected Read-Only to Cortex)</div>
        <div id="memoryDocs" style="display:flex;flex-direction:column;gap:14px;"></div>
      </div>
    </section>
  </main>

  <script>
    let workspaceData = null;
    const hideDoneEl = document.getElementById('toggleHideDone');
    const strikeDoneEl = document.getElementById('toggleStrikeDone');
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

    document.getElementById('tabNav').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-tab]');
      if (!btn) return;
      const tab = btn.dataset.tab;
      document.querySelectorAll('#tabNav button').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + tab));
    });

    function renderRoadmap() {
      const waves = (workspaceData?.studio?.roadmap) || [];
      const hideDone = hideDoneEl.checked;
      const strikeDone = strikeDoneEl.checked;
      const root = document.getElementById('roadmapWaves');
      root.innerHTML = waves.map((w) => {
        const steps = (w.steps || []).filter((s) => !(hideDone && s.status === 'done'));
        const badgeCls = w.status === 'done' ? 'ok' : w.status === 'next' ? 'accent' : 'warn';
        const rows = steps.map((s) => {
          const isDone = s.status === 'done';
          return '<div class="step-row ' + (isDone ? 'done' : '') + (strikeDone ? ' strike' : '') + '">' +
            '<span class="pill ' + (isDone ? 'ok' : '') + '">' + esc(s.id) + '</span>' +
            '<div><div class="step-title" style="font-size:13.5px;font-weight:600;">' + esc(s.title) + '</div>' +
            '<div class="muted">' + esc(s.detail) + '</div></div></div>';
        }).join('') || '<div class="muted" style="padding:8px 10px;">All steps in this wave are completed and hidden.</div>';
        return '<div class="panel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
          '<div><span class="pill ' + badgeCls + '">' + esc(w.wave) + ' · ' + esc(w.status) + '</span> ' +
          '<strong style="margin-left:8px;font-size:14.5px;">' + esc(w.title) + '</strong></div>' +
          '<span class="muted mono">' + ((w.steps || []).filter((s) => s.status === 'done').length) + '/' + (w.steps || []).length + '</span></div>' + rows + '</div>';
      }).join('');
    }
    hideDoneEl.addEventListener('change', renderRoadmap);
    strikeDoneEl.addEventListener('change', renderRoadmap);

    function renderLayout(layout) {
      const stepper = document.getElementById('stepperContainer');
      const canvas = document.getElementById('dagCanvas');
      const lanes = document.getElementById('swimlanesContainer');
      if (!layout) {
        stepper.innerHTML = '<span class="muted">No compiled workflow plan.</span>';
        canvas.innerHTML = '';
        lanes.innerHTML = '<span class="muted">No swimlanes available.</span>';
        return;
      }
      stepper.innerHTML = (layout.stepper || []).map((st, idx) =>
        '<div class="step-badge ' + esc(st.status) + '">' + esc(st.label || st.id) + '</div>' +
        (idx < layout.stepper.length - 1 ? '<span class="muted">→</span>' : '')
      ).join('');
      canvas.innerHTML = (layout.dag?.nodes || []).map((n) =>
        '<div class="dag-node ' + esc(n.data.status) + '" style="left:' + (n.position.x + 24) + 'px;top:' + (n.position.y + 84) + 'px;">' +
        '<div style="display:flex;justify-content:space-between;gap:6px;margin-bottom:4px;">' +
        '<strong style="font-size:13px;">' + esc(n.data.label || n.id) + '</strong>' +
        '<span class="pill">' + esc(n.data.kind) + '</span></div>' +
        (n.data.role ? '<div class="muted">Role: ' + esc(n.data.role) + '</div>' : '') +
        (n.data.gate ? '<div class="muted">Gate: ' + esc(n.data.gate) + '</div>' : '') +
        '<div class="muted mono">status: ' + esc(n.data.status) + '</div></div>'
      ).join('');
      lanes.innerHTML = (layout.temporalSwimlanes || []).map((l) =>
        '<div class="track"><div class="muted mono" style="margin-bottom:3px;">' + esc(l.role) + '</div>' +
        '<div class="track-bar-bg"><div class="track-bar" style="left:6%;width:72%;"></div></div></div>'
      ).join('');
    }

    async function loadWorkspace() {
      try {
        const res = await fetch('api/workspace');
        if (!res.ok) return;
        workspaceData = await res.json();
        document.getElementById('wsName').textContent = workspaceData.project?.name || 'workspace';
        document.getElementById('harnessVal').textContent = workspaceData.project?.defaultHarness || 'opencode';
        document.getElementById('projVal').textContent = (workspaceData.project?.id || '-').slice(0, 18);
        document.getElementById('overviewText').textContent = workspaceData.studio?.overview || 'Workspace Studio ready.';
        document.getElementById('repoList').innerHTML = (workspaceData.repos || []).map((r) => '<span class="pill mono">' + esc(r) + '</span>').join('');
        document.getElementById('subsystemsGrid').innerHTML = (workspaceData.studio?.subsystems || []).map((s) =>
          '<div class="card"><h3>' + esc(s.name) + '</h3><div class="muted">' + esc(s.role) + '</div>' +
          '<div class="mono muted" style="margin-top:6px;">' + esc(s.boundary) + '</div></div>'
        ).join('');
        document.getElementById('overlapsBody').innerHTML = (workspaceData.studio?.overlaps || []).map((o) =>
          '<tr><td><strong>' + esc(o.boundary) + '</strong></td><td class="muted">' + esc(o.overlap) + '</td><td class="muted">' + esc(o.canonical) + '</td></tr>'
        ).join('');
        renderRoadmap();
        document.getElementById('tasksList').innerHTML = (workspaceData.tasks || []).length
          ? '<table><thead><tr><th>ID</th><th>Title</th><th>Status</th><th>Workflow</th></tr></thead><tbody>' +
            workspaceData.tasks.map((t) => '<tr><td class="mono">' + esc(t.id) + '</td><td>' + esc(t.title || t.summary) + '</td><td><span class="pill">' + esc(t.status || 'open') + '</span></td><td class="mono">' + esc(t.workflow || t.workflowId || '-') + '</td></tr>').join('') + '</tbody></table>'
          : 'No tasks recorded yet.';
        const wfSel = document.getElementById('wfSelect');
        const wfs = workspaceData.workflows || [];
        wfSel.innerHTML = wfs.map((w) => '<option value="' + esc(w.id) + '">' + esc(w.id) + ' (' + w.stepsCount + ' steps)</option>').join('');
        if (wfs.length) {
          const def = wfs.find((w) => w.id === workspaceData.project?.defaultWorkflow) || wfs[0];
          wfSel.value = def.id;
          renderLayout(def.layout);
          wfSel.onchange = () => {
            const pick = wfs.find((w) => w.id === wfSel.value);
            renderLayout(pick?.layout || null);
          };
        } else {
          const lres = await fetch('api/layout');
          if (lres.ok) renderLayout((await lres.json()).layout);
        }
        document.getElementById('harnessesGrid').innerHTML = (workspaceData.studio?.harnesses || []).map((h) =>
          '<div class="card"><h3>' + esc(h.name) + '</h3><div class="mono" style="color:var(--accent-hi);">' + esc(h.binary) + '</div>' +
          '<div class="muted" style="margin-top:4px;">' + esc(h.source) + '</div></div>'
        ).join('');
        document.getElementById('rolesList').innerHTML = (workspaceData.roles || []).map((r) =>
          '<div class="card" style="margin-bottom:8px;"><strong>' + esc(r.id) + '</strong> <span class="pill">' + esc(r.permission || 'read-only') + '</span>' +
          '<div class="muted">' + esc(r.description || '') + '</div></div>'
        ).join('') || 'No roles defined.';
        document.getElementById('gatesList').innerHTML = (workspaceData.gates || []).map((g) =>
          '<div class="card" style="margin-bottom:8px;"><strong class="mono">' + esc(g.name) + '</strong>' +
          '<div class="muted mono">' + esc(Array.isArray(g.argv) ? g.argv.join(' ') : (g.kind || '')) + '</div></div>'
        ).join('') || 'No gates defined.';
        document.getElementById('modelsList').innerHTML = (workspaceData.models || []).map((m) =>
          '<span class="pill" style="margin:3px;">' + esc(m.id) + ' · ' + esc(m.harness || '') + '</span>'
        ).join('') || 'No models defined.';
        document.getElementById('memoryDocs').innerHTML = (workspaceData.memoryDocs || []).map((d) =>
          '<div><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
          '<strong class="mono">' + esc(d.path) + '</strong><span class="pill ok">Git → Cortex</span></div>' +
          '<pre class="doc">' + esc(d.content) + '</pre></div>'
        ).join('') || '<div class="muted">No AGENTS.md, CLAUDE.md, or wiki/*.md files found yet.</div>';
      } catch (err) {
        console.error('workspace studio load failed:', err);
      }
    }

    async function handleMutate(e) {
      e.preventDefault();
      const cmd = document.getElementById('mutateCmd').value;
      const argsRaw = document.getElementById('mutateArgs').value;
      const token = document.getElementById('sessionTokenInput').value;
      const resDiv = document.getElementById('mutateResult');
      let args = {};
      try { args = JSON.parse(argsRaw); } catch {
        resDiv.style.display = 'block'; resDiv.className = 'status-msg status-err'; resDiv.textContent = 'Malformed JSON arguments'; return;
      }
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = 'Bearer ' + token;
      const res = await fetch('api/mutate', { method: 'POST', headers, body: JSON.stringify({ command: cmd, args }) });
      const out = await res.json();
      resDiv.style.display = 'block';
      if (res.ok && out.ok) {
        resDiv.className = 'status-msg status-ok';
        resDiv.textContent = 'Mutation applied (' + out.mutationId + ')';
        loadWorkspace();
      } else {
        resDiv.className = 'status-msg status-err';
        resDiv.textContent = 'Mutation failed: ' + (out.message || out.error || res.status);
      }
    }
    loadWorkspace();
  </script>
</body>
</html>`);
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "not_found" }));
  });

  return {
    server,
    port: targetPort,
    listen: () =>
      new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(targetPort, host, () => {
          server.removeListener("error", rejectListen);
          const addr = server.address();
          const actualPort = typeof addr === "object" && addr ? addr.port : targetPort;
          resolveListen(actualPort);
        });
      }),
    close: () =>
      new Promise((resolveClose, rejectClose) => {
        try {
          server.closeAllConnections?.();
        } catch {
          // ignore if not supported
        }
        server.close((err) => {
          if (err) rejectClose(err);
          else resolveClose();
        });
      }),
  };
}
