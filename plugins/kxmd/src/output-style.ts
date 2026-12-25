/**
 * Length guidance for one-shot writer and reviewer prompts.
 *
 * `terse` is the dispatch default. `default` leaves the JSON outcome suffix
 * unchanged. A workflow value overrides the role so one run can be compared
 * or turned off without editing roles. The text stays a few lines and does
 * not replace required outcome or finding fields, and it tells the model
 * not to shorten code or diffs.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { findYamlBasename } from "./workforce-names.mjs";

export const OUTPUT_STYLES = ["terse", "default"] as const;
export type OutputStyle = (typeof OUTPUT_STYLES)[number];

export function parseOutputStyle(value: unknown): OutputStyle | undefined {
  return value === "terse" || value === "default" ? value : undefined;
}

/** Workflow wins when it is set. Otherwise the role. Otherwise terse. */
export function resolveOutputStyle(
  workflow: OutputStyle | undefined,
  role: OutputStyle | undefined,
): OutputStyle {
  return workflow ?? role ?? "terse";
}

const WRITER_GUIDANCE = [
  "Be terse. Do not restate the task or narrate each step. No pleasantries.",
  "Do not shorten code or diffs.",
].join("\n");

const ARCH_GUIDANCE = [
  "Be terse. Architecture findings are bullets with file:line. Do not restate the task or narrate each step. No pleasantries.",
  "Do not shorten code or diffs. Keep every required finding field.",
].join("\n");

const CLI_GUIDANCE = [
  "Be terse. CLI and docs findings are bullets with file:line. Do not restate the task or narrate each step. No pleasantries.",
  "Do not shorten code or diffs. Keep every required finding field.",
].join("\n");

const OTHER_GUIDANCE = [
  "Be terse. Do not restate the task or narrate each step. No pleasantries.",
  "Do not shorten code, diffs, or required fields.",
].join("\n");

/** Empty when style is `default`, so the historical JSON suffix is the only length line. */
export function outputStyleGuidance(style: OutputStyle, role: string | undefined): string {
  if (style !== "terse") return "";
  const id = (role ?? "").trim().toLowerCase();
  if (id === "writer") return WRITER_GUIDANCE;
  if (id === "reviewer-arch") return ARCH_GUIDANCE;
  if (id === "reviewer-cli") return CLI_GUIDANCE;
  return OTHER_GUIDANCE;
}

export function composeOneShotPrompt(
  taskPrompt: string,
  allowedOutcomes: readonly string[],
  style: OutputStyle | undefined,
  role: string | undefined,
): string {
  const resolved = style === "default" ? "default" : "terse";
  const guidance = outputStyleGuidance(resolved, role);
  const suffix = `Return a final JSON object with an "outcome" field chosen from ${JSON.stringify(allowedOutcomes)} and a concise "summary". Do not wrap it in Markdown. If no allowed outcome is truthful, return {"outcome":"failed"}; never infer success from an incomplete task.`;
  return guidance.length > 0 ? `${taskPrompt}\n\n${guidance}\n\n${suffix}` : `${taskPrompt}\n\n${suffix}`;
}

export interface AgentOutputSeat {
  roleId?: string | undefined;
  purpose?: string | undefined;
  outputStyle?: OutputStyle | undefined;
}

function readYaml(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const parsed = parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Role purpose and outputStyle for an agent id, including an alias. Missing files yield an empty seat. */
export function readAgentOutputSeat(projectRoot: string, agentId: string): AgentOutputSeat {
  const agentsDir = join(projectRoot, ".kxmd", "agents");
  const agentFile = findYamlBasename(agentsDir, agentId, "agent") ?? agentId;
  const agent = readYaml(join(agentsDir, `${agentFile}.yaml`));
  const roleId = typeof agent?.role === "string" && agent.role.length > 0 ? agent.role : undefined;
  if (!roleId) return {};
  const role = readYaml(join(projectRoot, ".kxmd", "roles", `${roleId}.yaml`));
  const purpose = typeof role?.purpose === "string" && role.purpose.length > 0 ? role.purpose : undefined;
  const outputStyle = parseOutputStyle(role?.outputStyle);
  return {
    roleId,
    ...(purpose ? { purpose } : {}),
    ...(outputStyle ? { outputStyle } : {}),
  };
}
