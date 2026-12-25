import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

test("resolveBoundPolicy loads a committed policy and returns that identity", () => {
  const runner = readFileSync("scripts/assignment-run.mjs", "utf8");
  assert.match(runner, /resolveBoundPolicy,\r?\n\} from "\.\/roster-policy\.mjs"/);
  const fixture = mkdtempSync(join(resolve("."), ".tmp-roster-bind-"));
  const root = spawnSync("realpath", [fixture], { encoding: "utf8" }).stdout.trim() || fixture;
  try {
    mkdirSync(join(root, ".kxmd", "models"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "roles"), { recursive: true });
    mkdirSync(join(root, "plans", "evidence"), { recursive: true });
    for (const name of readdirSync(join(".kxmd", "models"))) {
      if (!name.endsWith(".yaml") || name === "inventory.yaml") continue;
      cpSync(join(".kxmd", "models", name), join(root, ".kxmd", "models", name));
    }
    for (const name of ["planner.yaml", "reviewer-arch.yaml", "reviewer-cli.yaml", "writer.yaml"]) {
      cpSync(join(".kxmd", "roles", name), join(root, ".kxmd", "roles", name));
    }
    for (const name of readdirSync(join("plans", "evidence"))) {
      if (name.startsWith("route-") && name.endsWith(".md")) {
        cpSync(join("plans", "evidence", name), join(root, "plans", "evidence", name));
      }
    }
    const source = readFileSync("scripts/roster-policy.mjs", "utf8").replace(
      "const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');",
      `const ROOT = ${JSON.stringify(root)};`,
    ).replace(
      "from '../plugins/kxmd/src/workforce-names.mjs'",
      "from './workforce-names.mjs'",
    );
    writeFileSync(join(root, "roster-policy.mjs"), source);
    cpSync("scripts/harness-run.mjs", join(root, "harness-run.mjs"));
    cpSync("plugins/kxmd/src/workforce-names.mjs", join(root, "workforce-names.mjs"));
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
      assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr}`);
    };
    git("-c", "init.defaultBranch=main", "init", "--quiet");
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "policy");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    const ran = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { loadTrustedRosterPolicy, resolveBoundPolicy } from ${JSON.stringify(pathToFileURL(join(root, "roster-policy.mjs")).href)};
      const loaded = loadTrustedRosterPolicy();
      const resolved = resolveBoundPolicy(loaded.identity);
      if (resolved.identity.blob !== loaded.identity.blob) throw new Error("blob");
      if (resolved.identity.sha256 !== loaded.identity.sha256) throw new Error("sha256");
      if (resolved.identity.commit !== loaded.identity.commit) throw new Error("commit");
      if (!resolved.policy.lineup.writer.includes("grok-grok-4-7")) throw new Error("writer lineup");
      if (resolved.policy.lineup["reviewer-arch"][0] !== "claude-fable") throw new Error("reviewer-arch");
    `], {
      encoding: "utf8",
      env: { ...process.env, NODE_PATH: resolve("node_modules") },
    });
    assert.equal(ran.status, 0, `${ran.stderr}\n${ran.stdout}`);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

function withBoundPolicy(body: (root: string, run: (script: string) => { status: number | null; stderr: string; stdout: string }) => void): void {
  const fixture = mkdtempSync(join(resolve("."), ".tmp-roster-bind-"));
  const root = spawnSync("realpath", [fixture], { encoding: "utf8" }).stdout.trim() || fixture;
  try {
    mkdirSync(join(root, ".kxmd", "models"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "roles"), { recursive: true });
    mkdirSync(join(root, "plans", "evidence"), { recursive: true });
    for (const name of readdirSync(join(".kxmd", "models"))) {
      if (!name.endsWith(".yaml") || name === "inventory.yaml") continue;
      cpSync(join(".kxmd", "models", name), join(root, ".kxmd", "models", name));
    }
    for (const name of ["planner.yaml", "reviewer-arch.yaml", "reviewer-cli.yaml", "writer.yaml"]) {
      cpSync(join(".kxmd", "roles", name), join(root, ".kxmd", "roles", name));
    }
    for (const name of readdirSync(join("plans", "evidence"))) {
      if (name.startsWith("route-") && name.endsWith(".md")) {
        cpSync(join("plans", "evidence", name), join(root, "plans", "evidence", name));
      }
    }
    const source = readFileSync("scripts/roster-policy.mjs", "utf8").replace(
      "const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');",
      `const ROOT = ${JSON.stringify(root)};`,
    ).replace(
      "from '../plugins/kxmd/src/workforce-names.mjs'",
      "from './workforce-names.mjs'",
    );
    writeFileSync(join(root, "roster-policy.mjs"), source);
    cpSync("scripts/harness-run.mjs", join(root, "harness-run.mjs"));
    cpSync("plugins/kxmd/src/workforce-names.mjs", join(root, "workforce-names.mjs"));
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
      assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr}`);
    };
    git("-c", "init.defaultBranch=main", "init", "--quiet");
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "policy");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    const run = (script: string) => spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, NODE_PATH: resolve("node_modules") },
    });
    body(root, run);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test("loadTrustedRosterPolicy refuses a working role file that differs from the committed bytes", () => {
  withBoundPolicy((root, run) => {
    const role = join(root, ".kxmd", "roles", "writer.yaml");
    const listed = spawnSync("git", ["-C", root, "ls-files", "--debug", "--", ".kxmd/roles/writer.yaml"], { encoding: "utf8" });
    const mtime = /mtime: (\d+):(\d+)/.exec(listed.stdout);
    assert.ok(mtime);
    const when = Number(mtime[1]) + Number(mtime[2]) / 1e9;
    const original = readFileSync(role);
    const flipped = Buffer.from(original.toString("utf8").replace("writer", "writre"));
    assert.equal(flipped.length, original.length);
    writeFileSync(role, flipped);
    utimesSync(role, when, when);
    const configured = spawnSync("git", ["-C", root, "config", "core.checkStat", "minimal"], { encoding: "utf8" });
    assert.equal(configured.status, 0, configured.stderr);
    const index = join(root, ".git", "index");
    const later = when + 5;
    utimesSync(index, later, later);
    const ran = run(`
      import { loadTrustedRosterPolicy } from ${JSON.stringify(pathToFileURL(join(root, "roster-policy.mjs")).href)};
      loadTrustedRosterPolicy();
    `);
    assert.notEqual(ran.status, 0);
    assert.match(`${ran.stderr}\n${ran.stdout}`, /working policy differs from committed bytes/);
  });
});

test("resolveBoundPolicy refuses a bound commit that is not an ancestor of origin/main", () => {
  withBoundPolicy((root, run) => {
    const ran = run(`
      import { execFileSync } from "node:child_process";
      import { loadTrustedRosterPolicy, resolveBoundPolicy } from ${JSON.stringify(pathToFileURL(join(root, "roster-policy.mjs")).href)};
      const loaded = loadTrustedRosterPolicy();
      execFileSync("git", ["-C", ${JSON.stringify(root)}, "checkout", "--quiet", "-b", "side"]);
      execFileSync("git", ["-C", ${JSON.stringify(root)}, "commit", "--quiet", "--allow-empty", "-m", "side"], { env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.test", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.test" } });
      const side = execFileSync("git", ["-C", ${JSON.stringify(root)}, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      execFileSync("git", ["-C", ${JSON.stringify(root)}, "checkout", "--quiet", "main"]);
      resolveBoundPolicy({ ...loaded.identity, commit: side });
    `);
    assert.notEqual(ran.status, 0);
    assert.match(`${ran.stderr}\n${ran.stdout}`, /Git evidence unavailable \(merge-base\)/);
  });
});

test("resolveBoundPolicy refuses a changed blob or sha256 after bind", () => {
  withBoundPolicy((root, run) => {
    const ran = run(`
      import { loadTrustedRosterPolicy, resolveBoundPolicy } from ${JSON.stringify(pathToFileURL(join(root, "roster-policy.mjs")).href)};
      const loaded = loadTrustedRosterPolicy();
      const flipped = "a".repeat(64);
      resolveBoundPolicy({ ...loaded.identity, blob: flipped, sha256: flipped });
    `);
    assert.notEqual(ran.status, 0);
    assert.match(`${ran.stderr}\n${ran.stdout}`, /bound identity mismatch/);
  });
});
