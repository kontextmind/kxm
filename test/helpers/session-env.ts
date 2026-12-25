import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Tests must not read, overwrite, or inherit an operator's session policy. */
export function isolateSessionEnvironment(): () => void {
  const keys = ["KXMD_USER_CONFIG_DIR", "KXMD_STATE_HOME", "KXMD_SESSION_TOKEN", "KXMD_ATTEMPT_TOKEN"] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const dir = mkdtempSync(join(tmpdir(), "kxmd-test-session-"));
  const stateDir = join(dir, "state");
  mkdirSync(stateDir, { recursive: true });
  process.env.KXMD_USER_CONFIG_DIR = dir;
  process.env.KXMD_STATE_HOME = stateDir;
  delete process.env.KXMD_SESSION_TOKEN;
  delete process.env.KXMD_ATTEMPT_TOKEN;
  return () => {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  };
}
