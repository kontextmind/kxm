import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";


await build({
  entryPoints: [
    "plugins/kxmd/src/cli.ts",
    "plugins/kxmd/src/server.ts",
    "plugins/kxmd/src/runtime-supervisor.ts",
    "plugins/kxmd/src/claude-hook.ts",
  ],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "plugins/kxmd/dist",
  entryNames: "[name]",
  banner: { js: "#!/usr/bin/env node" },
});

await build({
  entryPoints: [
    "plugins/kxmd/src/core.ts",
    "plugins/kxmd/src/runtime.ts",
    "plugins/kxmd/src/client.ts",
    "plugins/kxmd/src/extension.ts",
  ],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "plugins/kxmd/dist",
  entryNames: "[name]",
  external: [
    "@earendil-works/pi-coding-agent",
    "typebox",
    "@anthropic-ai/claude-agent-sdk",
  ],
});

const shebang = "#!/usr/bin/env node\n";
const createRequire = "import { createRequire as __kxmdCreateRequire } from 'node:module'; const require = __kxmdCreateRequire(import.meta.url);\n";
// The bundled YAML CommonJS internals use dynamic require, which is
// unsupported in ESM output; provide createRequire for every runtime bundle.
for (const bundlePath of [
  "plugins/kxmd/dist/cli.js",
  "plugins/kxmd/dist/server.js",
  "plugins/kxmd/dist/runtime-supervisor.js",
  "plugins/kxmd/dist/claude-hook.js",
  // The MCP bundle is produced by build:mcp, then this script runs. It now
  // imports the project-id resolver, which pulls in the YAML package. That
  // package's dynamic require needs the same createRequire shim.
  "plugins/kxmd/dist/mcp-server.js",
]) {
  const bundled = readFileSync(bundlePath, "utf8");
  if (!bundled.startsWith(shebang)) throw new Error(`runtime bundle is missing its executable shebang: ${bundlePath}`);
  if (bundled.includes("__kxmdCreateRequire")) continue;
  writeFileSync(bundlePath, `${shebang}${createRequire}${bundled.slice(shebang.length)}`);
}

for (const libraryPath of [
  "plugins/kxmd/dist/core.js",
  "plugins/kxmd/dist/runtime.js",
  "plugins/kxmd/dist/client.js",
  "plugins/kxmd/dist/extension.js",
]) {
  const libraryText = readFileSync(libraryPath, "utf8");
  if (libraryText.startsWith(shebang)) {
    throw new Error(`library bundle must not have an executable shebang: ${libraryPath}`);
  }
  if (libraryText.includes("__kxmdCreateRequire")) continue;
  writeFileSync(libraryPath, `${createRequire}${libraryText}`);
}

const { emitCodexArtifacts } = await import("./emit-codex-artifacts.mjs");
emitCodexArtifacts();

const { syncHarnessMemory } = await import("../plugins/kxmd/src/memory.ts");
syncHarnessMemory(process.cwd());
