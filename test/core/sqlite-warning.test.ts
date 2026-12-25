import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { isolatedMcpEnv } from "../helpers/mcp-spawn.ts";

test("loading kxmd sqlite drops the SQLite ExperimentalWarning and keeps other warnings", () => {
  const sqliteUrl = pathToFileURL(resolve("plugins/kxmd/src/sqlite.ts")).href;
  const script = `
    await import(${JSON.stringify(sqliteUrl)});
    process.emitWarning("SQLite is an experimental feature and might change at any time", "ExperimentalWarning");
    process.emitWarning("keep this experimental warning", "ExperimentalWarning");
  `;
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--input-type=module", "--eval", script],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /SQLite is an experimental feature/);
  assert.match(result.stderr, /keep this experimental warning/);
});

test("bundled MCP server stdio launch does not print the SQLite ExperimentalWarning", async () => {
  const spawnEnv = isolatedMcpEnv();
  try {
    const result = spawnSync(
      process.execPath,
      [resolve("plugins/kxmd/dist/mcp-server.js")],
      {
        cwd: spawnEnv.cwd,
        env: spawnEnv.env,
        encoding: "utf8",
        input: "",
        timeout: 5_000,
      },
    );
    assert.equal(result.error, undefined, result.error?.message);
    assert.doesNotMatch(result.stderr, /ExperimentalWarning/);
    assert.doesNotMatch(result.stderr, /SQLite is an experimental feature/);
  } finally {
    await spawnEnv.cleanup();
  }
});
