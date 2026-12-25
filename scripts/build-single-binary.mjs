#!/usr/bin/env node
/**
 * Build a single self-contained `kxmd` CLI artifact bundling the TypeScript CLI
 * and `KxmdRemoteClient` without requiring Python wrapper copies.
 *
 * Modes:
 *   --dry-run      Print the build plan as JSON without writing artifacts.
 *   --bundle-only  Bundle `dist/kxmd-standalone.mjs` with `#!/usr/bin/env node`.
 *   --compile      Bundle then compile a native executable via `bun build --compile`
 *                  or emit a Node SEA config when `--sea-config` is requested.
 *   --sea-config   Emit a Node Single Executable Application config JSON and CJS entry.
 *   --outfile PATH Override standalone JS bundle output path.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BUNDLE_OUT = resolve(REPO_ROOT, "dist/kxmd-standalone.mjs");
const DEFAULT_CJS_OUT = resolve(REPO_ROOT, "dist/kxmd-standalone.cjs");
const DEFAULT_SEA_CONFIG_OUT = resolve(REPO_ROOT, "dist/sea-config.json");
const DEFAULT_SEA_BLOB_OUT = resolve(REPO_ROOT, "dist/kxmd-sea.blob");
const DEFAULT_BIN_OUT = resolve(REPO_ROOT, "dist/kxmd");

const SHEBANG = "#!/usr/bin/env node\n";
const CREATE_REQUIRE_SHIM =
  "import { createRequire as __kxmdCreateRequire } from 'node:module'; const require = __kxmdCreateRequire(import.meta.url);\n";

const VIRTUAL_ENTRY_SOURCE = [
  'import "./plugins/kxmd/src/cli.ts";',
  'export { KxmdRemoteClient, KxmdRemoteError, DEFAULT_REMOTE_API, LIVE_ARCHITECTURE_SCHEMA, readRemoteConfig, resolveRemoteClientSettings, sanitizeBaseUrl, validatePlatformKey, validateWorkspaceSlug } from "./plugins/kxmd/src/remote-client.ts";',
  "",
].join("\n");

function parseArgs(argv) {
  const opts = {
    mode: "bundle-only",
    dryRun: false,
    seaConfig: false,
    outfile: DEFAULT_BUNDLE_OUT,
    binaryOut: DEFAULT_BIN_OUT,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--bundle-only") {
      opts.mode = "bundle-only";
    } else if (arg === "--compile") {
      opts.mode = "compile";
    } else if (arg === "--sea-config") {
      opts.seaConfig = true;
    } else if (arg === "--outfile" && i + 1 < argv.length) {
      opts.outfile = resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--outfile=")) {
      opts.outfile = resolve(process.cwd(), arg.slice("--outfile=".length));
    } else if (arg === "--bin-out" && i + 1 < argv.length) {
      opts.binaryOut = resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--bin-out=")) {
      opts.binaryOut = resolve(process.cwd(), arg.slice("--bin-out=".length));
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

function commandVersion(bin) {
  const result = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 5_000 });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trim().split(/\r?\n/, 1)[0] || "available";
}

function detectToolchains() {
  const bunVersion = commandVersion("bun");
  const nodeVersion = process.version;
  const nodeMajor = Number.parseInt(nodeVersion.replace(/^v/, "").split(".", 1)[0] ?? "0", 10);
  return {
    node: nodeVersion,
    nodeSeaSupported: Number.isFinite(nodeMajor) && nodeMajor >= 20,
    bun: bunVersion,
    preferredCompiler: bunVersion ? "bun" : (nodeMajor >= 20 ? "node-sea" : "none"),
  };
}

function buildSeaConfig(cjsPath, blobPath) {
  return {
    main: cjsPath,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: true,
  };
}

function rel(filePath) {
  return relative(REPO_ROOT, filePath) || ".";
}

async function bundleStandaloneEsm(outfile) {
  mkdirSync(dirname(outfile), { recursive: true });
  await build({
    absWorkingDir: REPO_ROOT,
    stdin: {
      contents: VIRTUAL_ENTRY_SOURCE,
      resolveDir: REPO_ROOT,
      sourcefile: "kxmd-standalone-entry.ts",
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    banner: { js: SHEBANG.trimEnd() },
    minify: false,
    sourcemap: false,
  });

  const bundled = readFileSync(outfile, "utf8");
  if (!bundled.startsWith(SHEBANG)) {
    throw new Error(`standalone bundle is missing shebang: ${outfile}`);
  }
  if (!bundled.includes("__kxmdCreateRequire")) {
    writeFileSync(outfile, `${SHEBANG}${CREATE_REQUIRE_SHIM}${bundled.slice(SHEBANG.length)}`, "utf8");
  }
  chmodSync(outfile, 0o755);
  return statSync(outfile).size;
}

async function bundleSeaCjs(outfile) {
  mkdirSync(dirname(outfile), { recursive: true });
  await build({
    absWorkingDir: REPO_ROOT,
    stdin: {
      contents: VIRTUAL_ENTRY_SOURCE,
      resolveDir: REPO_ROOT,
      sourcefile: "kxmd-standalone-sea-entry.ts",
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile,
    minify: false,
    sourcemap: false,
    define: {
      "import.meta.url": "__kxmdSeaMetaUrl",
    },
    banner: {
      js: 'const __kxmdSeaMetaUrl = require("node:url").pathToFileURL(__filename).href;',
    },
  });
  return statSync(outfile).size;
}

function printHelp() {
  process.stdout.write(
    [
      "Usage: node scripts/build-single-binary.mjs [options]",
      "",
      "Options:",
      "  --dry-run       Emit the build plan without writing files",
      "  --bundle-only   Build dist/kxmd-standalone.mjs (default)",
      "  --compile       Bundle and compile via bun build --compile or emit Node SEA config",
      "  --sea-config    Emit dist/sea-config.json and dist/kxmd-standalone.cjs",
      "  --outfile PATH  Standalone ESM bundle output path",
      "  --bin-out PATH  Compiled binary output path (for --compile)",
      "  -h, --help      Show this help message",
      "",
    ].join("\n"),
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return 0;
  }

  const toolchains = detectToolchains();
  const plan = {
    schema: "kxmd.single-binary-plan.v1",
    mode: opts.mode,
    dryRun: opts.dryRun,
    entries: ["plugins/kxmd/src/cli.ts", "plugins/kxmd/src/remote-client.ts"],
    outputs: {
      esmBundle: rel(opts.outfile),
      ...(opts.seaConfig || (opts.mode === "compile" && !toolchains.bun && toolchains.nodeSeaSupported)
        ? {
            seaEntryCjs: rel(DEFAULT_CJS_OUT),
            seaConfig: rel(DEFAULT_SEA_CONFIG_OUT),
            seaBlob: rel(DEFAULT_SEA_BLOB_OUT),
          }
        : {}),
      ...(opts.mode === "compile" && toolchains.bun ? { binary: rel(opts.binaryOut) } : {}),
    },
    toolchains,
  };

  if (opts.dryRun) {
    process.stdout.write(`${JSON.stringify({ ok: true, ...plan }, null, 2)}\n`);
    return 0;
  }

  const esmBytes = await bundleStandaloneEsm(opts.outfile);
  const result = {
    ok: true,
    ...plan,
    artifacts: {
      esmBundle: { path: rel(opts.outfile), bytes: esmBytes, executable: true },
    },
  };

  const wantSea = opts.seaConfig || (opts.mode === "compile" && !toolchains.bun && toolchains.nodeSeaSupported);
  if (wantSea) {
    const cjsBytes = await bundleSeaCjs(DEFAULT_CJS_OUT);
    const seaConfig = buildSeaConfig(rel(DEFAULT_CJS_OUT), rel(DEFAULT_SEA_BLOB_OUT));
    mkdirSync(dirname(DEFAULT_SEA_CONFIG_OUT), { recursive: true });
    writeFileSync(DEFAULT_SEA_CONFIG_OUT, `${JSON.stringify(seaConfig, null, 2)}\n`, "utf8");
    result.artifacts.seaEntryCjs = { path: rel(DEFAULT_CJS_OUT), bytes: cjsBytes };
    result.artifacts.seaConfig = { path: rel(DEFAULT_SEA_CONFIG_OUT), targetBlob: rel(DEFAULT_SEA_BLOB_OUT) };
  }

  if (opts.mode === "compile") {
    if (toolchains.bun) {
      mkdirSync(dirname(opts.binaryOut), { recursive: true });
      const compiled = spawnSync("bun", ["build", "--compile", opts.outfile, "--outfile", opts.binaryOut], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      if (compiled.status !== 0) {
        process.stderr.write(compiled.stderr || "bun build --compile failed\n");
        return compiled.status ?? 1;
      }
      result.artifacts.binary = { path: rel(opts.binaryOut), bytes: statSync(opts.binaryOut).size, compiler: "bun" };
    } else if (toolchains.nodeSeaSupported) {
      result.compileStatus = "sea_config_ready";
      result.nextCommand = `node --experimental-sea-config ${rel(DEFAULT_SEA_CONFIG_OUT)}`;
    } else {
      result.compileStatus = "compiler_unavailable";
    }
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

const isMain = process.argv[1] ? resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isMain) {
  try {
    process.exitCode = await main();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`build-single-binary failed: ${message}\n`);
    process.exitCode = 1;
  }
}

export { buildSeaConfig, detectToolchains, parseArgs };
