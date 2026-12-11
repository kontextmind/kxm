import { resolve } from "node:path";
import {
  auditSkills,
  defaultSkillAuditPath,
  formatSkillAudit,
  remainingHighCount,
  SkillAuditError,
} from "../skill-audit.ts";
import { print, type Runtime } from "./types.ts";

export async function cmdSkillsAudit(runtime: Runtime, skillPath?: string): Promise<number> {
  const requested = skillPath?.trim() ? skillPath.trim() : defaultSkillAuditPath(runtime.cwd);
  const root = resolve(runtime.cwd, requested);
  try {
    const report = auditSkills(root);
    const highCount = remainingHighCount(report);
    print(runtime.io, runtime.json, {
      ok: highCount === 0,
      command: "skills audit",
      root: report.root,
      skillCount: report.skills.length,
      highCount,
      skills: report.skills,
    }, formatSkillAudit(report));
    return highCount === 0 ? 0 : 1;
  } catch (error) {
    if (error instanceof SkillAuditError) {
      print(
        runtime.io,
        runtime.json,
        { ok: false, command: "skills audit", error: error.code },
        `skills audit failed: ${error.message}`,
      );
      return 2;
    }
    throw error;
  }
}
