---
schema: "kxmd.doc.v1"
id: "FEAT-WORKFLOW-MODES"
type: "feature"
title: "Declarative workflow modes, domain isolation, and kxmd explain"
project: "kxmd"
status: "accepted"
owner: "kxmd"
created: "2026-09-11"
updated: "2026-12-24"
authority: "decision"
confidence: "high"
summary: "Delivered 2026-12-24: declarative .kxmd/modes.yaml major modes and domains now map to real kxmd_* MCP tools and portable skill bundles intersected strictly with kxmd.role.v2 ceilings, and kxmd explain reports role provenance, loaded vs omitted skills, estimator identity, and price catalog status."
tags: ["modes", "context"]
related:
  - implementation-plan.md
  - plan-unified-kxmd-milestones.md
  - history/plan-role-configuration-governance.md
  - plan-token-reduction-rtk-ai.md
  - plan-omp-config-alignment.md
  - research-omp-config-schema.md
  - kxmd-roadmap/phases/07-workflow-modes.md
depends_on: []
blocked_by: []
details:
  delivery_status: "implemented"
---

# Plan: Declarative Workflow Modes, Domain Isolation, and `kxmd explain`

Task Reference: `task_workflow_modes_explain`  
Status: Draft / Proposed  
Tracking: [`plans/implementation-plan.md`](implementation-plan.md)

**Design reference.** This document retains mode/domain composition and selective activation contracts. The [implementation plan](implementation-plan.md) owns decisions, status, owners and phase gates; the [unified plan](plan-unified-kxmd-milestones.md) supplies proposed M1/M6 scope/order with M5 context accounting. Existing parser/explain code is a foundation, not evidence of host tool enforcement. This is not an independent backlog or permission authority.

**Related plans:** [`implementation-plan.md`](implementation-plan.md) (execution tracker);
archived [`plan-role-configuration-governance.md`](history/plan-role-configuration-governance.md)
(role-seat tool scoping);
[`plan-token-reduction-rtk-ai.md`](plan-token-reduction-rtk-ai.md)
(shell-output compression).

The roadmap phase is
[`kxmd-roadmap/phases/07-workflow-modes.md`](kxmd-roadmap/phases/07-workflow-modes.md).

## 1. Objective

Connect existing declarative major modes and domains (`.kxmd/modes.yaml`) to actual host tool, skill and resource activation. Retain `doompi`'s explicit composition idea and improve existing `kxmd explain` so its estimates and omissions describe the effective session. Selective loading must preserve mandatory policy and cannot expand inherited permissions.

---

## 2. Background and Architectural Gap

In KXMD today:

- `plugins/kxmd/src/modes.ts` and `schemas/modes.schema.json` already define major modes/domains and resolve tools, context files and prompt snippets. `kxmd explain` is registered in `plugins/kxmd/src/cli.ts`; the CLI implementation uses the current `cli/` module layout.
- Existing context arbitration and packet assembly also provide bounded context mechanisms; the gap is not the complete absence of scoping or pre-flight inspection.
- **Remaining gap:** metadata composition and explain output do not prove that each native host registers only the intended tools or loads only the selected bundles. M1/M6 must test actual activation and enforcement, while M5 accounts for evidence, omitted context and estimates.
- Unnecessary context can increase token use and obscure instructions. Measure representative tasks rather than asserting a universal quality or cost improvement.

---

## 3. Reference Architecture: `doompi` (<https://github.com/kontextmind/doompi>)

`doompi` addresses this exact problem with an Emacs-inspired configuration model:

- **"Loads only the skills and tools you name."**
- **Major Modes:** Define the operational role (e.g. `coder`, `planner`, `auditor`), requested prompt and tool surface. In KXMD, a mode can only narrow the inherited permission floor.
- **Minor Modes / Domains:** Modular, stackable toolkits switched on only when required by the task (e.g. `git`, `docker`, `k8s`, `database`).
- **Pre-Flight inspection:** Explain-style output exposes selected context and schemas before launch. Exact provider token counts and cost require more evidence than configuration inspection; KXMD must label estimates and their assumptions.

---

## 4. Proposed Changes in KXMD

```mermaid
flowchart TD
    Config[".kxmd/modes.yaml Configuration"] --> Engine[KXMD Context Assembly Engine]
    
    subgraph ModeSelection["Mode Composition"]
        Major[Major Mode: coder / planner / auditor]
        Minor1[+ Domain: git]
        Minor2[+ Domain: k8s]
        Minor3[+ Domain: database]
    end
    
    Config --> ModeSelection
    ModeSelection --> Filter[Filter Tools & Context Files]
    Filter --> Policy[Intersect host capabilities and inherited policy]
    Policy --> CleanContext[Effective Tools and Required Context]
    
    subgraph Explain["Pre-Flight Inspection"]
        CleanContext --> KxmdExplain["kxmd explain Command"]
        KxmdExplain --> AuditReport["Output: Token Footprint, Active Tools, Projected Cost"]
    end
    
    CleanContext --> Dispatch[Dispatch Model Turn]
```

### 1. Declarative Mode Configuration (`.kxmd/modes.yaml`)

The existing `kxmd.modes.v1` shape defines major roles and stackable domains. This illustrative configuration is not a guarantee that these tool names exist on every host; activation must map them to admitted host capabilities:

```yaml
# .kxmd/modes.yaml
schema: kxmd.modes.v1
majorModes:
  coder:
    description: "First-pass implementation and bug fixing"
    baseTools: [read, edit, write, bash]
    contextFiles: [AGENTS.md]
    thinkingLevel: medium
  
  planner:
    description: "High-level architectural planning and decomposition"
    baseTools: [read, grep, find]
    contextFiles: [plans/implementation-plan.md]
    thinkingLevel: high

  auditor:
    description: "Security and compliance verification"
    baseTools: [read, grep]
    contextFiles: [SECURITY.md]
    thinkingLevel: high

domains:
  git:
    tools: [git_status, git_diff, git_commit]
    promptSnippet: "Follow git branch conventions; never commit directly to main."

  k8s:
    tools: [kubectl_get, kubectl_describe]
    promptSnippet: "Target local dev cluster; verify namespaces before mutating."

  database:
    tools: [sqlite_query, sqlite_schema]
    promptSnippet: "Use the configured project database through admitted read-only tools."
```

### 2. Selective Context Assembly (`plugins/kxmd/src/context-packet.ts`)

Connect existing mode resolution to host registration and context assembly so selected tools, skill bundles and resources match the effective session. Omit unused optional schemas/context, but retain mandatory instructions, policy and required evidence. `context-packet.ts` handles context; actual tool availability and native restrictions must also be enforced at the adapter boundary. Record unsupported selections and bundle revisions rather than silently pretending they loaded.

### 3. Pre-Flight `kxmd explain` CLI Command

Extend existing `kxmd explain` through its current CLI owner to describe effective activation, omitted/unsupported resources, estimator identity and price-catalog provenance. The following is an illustrative report shape, not captured output or a verified model price. Counts and costs are estimates; cache savings depend on actual hits and provider rates:

```bash
$ kxmd explain --mode coder --domains git,database
============================================================
KXMD PRE-FLIGHT CONTEXT EXPLAIN
============================================================
Major Mode:      coder
Enabled Domains: git, database
Target Model:    <observed admitted model id>

ESTIMATED CONTEXT BREAKDOWN (named estimator required):
- Base System Prompt:        850 tokens
- Guidelines (AGENTS.md):   1,220 tokens
- Domain Prompts:            310 tokens
- Tool Schemas (6 tools):    940 tokens
------------------------------------------------------------
ESTIMATED PROMPT FOOTPRINT: 3,320 tokens (illustrative)

PROJECTED COSTS (dated catalog and observed model required):
- Input Turn Estimate:      <estimate or unknown>
- Cache Read Estimate:      <conditional on provider/cache behavior>
- Output Turn Estimate:     <estimate for stated output-token assumption>
============================================================
```

---

## 5. Delivery Mapping

Parser/schema and CLI explain are existing foundations. M1 proposes actual cross-host activation; M6 narrows trusted workflow/tool contracts; M5 accounts for retrieved context and estimates. The former stage table is replaced by this mapping, and the earlier 40% reduction target remains an unmeasured hypothesis. Only the implementation plan selects and tracks slices, owners, status and gates.

---

## 6. Design Invariants for the Owning Milestones

- Effective tools are the intersection of selected modes, inherited policy and admitted host capabilities; fixtures inspect actual registration and execution, not only prompt text.
- Explain output identifies estimators, price provenance, assumptions, unknown costs and omitted/unsupported resources.
- Optional unused skills/schemas are absent while mandatory policy and required evidence remain; loaded bundles have stable identity and revisions.
- Representative measurements compare token use and task outcomes without assuming a fixed reduction. These invariants do not pass a phase gate or authorize a new tool surface.
