import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import {
  compareSemver,
  fetchLatestKxmdVersion,
  kxmdReleaseAssetName,
  noticeFromVersions,
  planKxmdPackageUpdate,
  verifyReleaseAssetDigest,
  KxmdUpdateConfigError,
} from "../../plugins/kxmd/src/kxmd-update.ts";
import { loadKxmdUpdateConfig } from "../../plugins/kxmd/src/kxmd-update-config.ts";

test("semver compare rejects non-semver and orders releases", () => {
  assert.equal(compareSemver("0.5.1", "0.5.2"), -1);
  assert.equal(compareSemver("0.5.1", "0.5.1"), 0);
  assert.equal(compareSemver("1.0.0", "0.9.9"), 1);
  assert.equal(compareSemver("0.5.1-dev", "0.5.2"), undefined);
});

test("missing update.yaml defaults to npm notice-only", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-update-missing-"));
  try {
    const config = loadKxmdUpdateConfig({ KXMD_STATE_HOME: root });
    assert.equal(config.auto, false);
    assert.equal(config.source, "npm");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("update.yaml auto github is valid; unknown fields fail closed", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-update-yaml-"));
  try {
    const env = { KXMD_STATE_HOME: root };
    writeFileSync(join(root, "update.yaml"), "schema: kxmd.update.v1\nauto: true\nsource: github\n");
    const config = loadKxmdUpdateConfig(env);
    assert.equal(config.auto, true);
    assert.equal(config.source, "github");
    writeFileSync(join(root, "update.yaml"), "schema: kxmd.update.v1\nauto: false\nextra: 1\n");
    assert.throws(() => loadKxmdUpdateConfig(env), KxmdUpdateConfigError);
    writeFileSync(join(root, "update.yaml"), "schema: kxmd.update.v1\nauto: false\n");
    assert.equal(loadKxmdUpdateConfig(env).source, "npm");
    writeFileSync(join(root, "update.yaml"), "[]\n");
    assert.throws(() => loadKxmdUpdateConfig(env), /must be a mapping/);
    writeFileSync(join(root, "update.yaml"), "foo: [unterminated\n");
    assert.throws(() => loadKxmdUpdateConfig(env), /not valid YAML/);
    writeFileSync(join(root, "update.yaml"), "schema: other\nauto: false\n");
    assert.throws(() => loadKxmdUpdateConfig(env), /schema must be/);
    writeFileSync(join(root, "update.yaml"), "schema: kxmd.update.v1\nauto: yes\n");
    assert.throws(() => loadKxmdUpdateConfig(env), /auto must be a boolean/);
    writeFileSync(join(root, "update.yaml"), "schema: kxmd.update.v1\nauto: false\nsource: pypi\n");
    assert.throws(() => loadKxmdUpdateConfig(env), /source must be npm or github/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("notice and github release install plan", () => {
  const config = { schema: "kxmd.update.v1" as const, auto: false, source: "github" as const };
  const available = noticeFromVersions("0.5.1", "0.5.2", config);
  assert.equal(available.available, true);
  assert.match(available.message, /0\.5\.2/);
  const current = noticeFromVersions("0.5.1", "0.5.1", config);
  assert.equal(current.available, false);
  const missing = noticeFromVersions("0.5.1", undefined, config);
  assert.equal(missing.message, "kxmd 0.5.1");
  const failed = noticeFromVersions("0.5.1", undefined, config, "timeout");
  assert.match(failed.message, /timeout/);
  const nonSemver = noticeFromVersions("0.5.1", "1.0.0-rc.1", config);
  assert.match(nonSemver.message, /non-semver/);
  const auto = noticeFromVersions("0.5.1", "0.5.2", { ...config, auto: true });
  assert.match(auto.message, /\(auto\)/);
  const asset = { name: kxmdReleaseAssetName("0.5.2"), sha256: "b".repeat(64) };
  const steps = planKxmdPackageUpdate("github", "0.5.2", "/tmp/rel", asset);
  assert.deepEqual(steps.map((step) => step.kind), ["download", "verify", "install"]);
  assert.equal(steps[0]?.kind, "download");
  assert.ok(steps[0]?.kind === "download" && steps[0].args.includes("kxmd-0.5.2.tgz"));
  assert.equal(steps[1]?.kind, "verify");
  assert.ok(steps[1]?.kind === "verify" && steps[1].path.endsWith("kxmd-0.5.2.tgz"));
  assert.equal(steps[2]?.kind, "install");
  const curlSteps = planKxmdPackageUpdate("github", "0.5.2", "/tmp/rel", asset, "curl");
  assert.equal(curlSteps[0]?.kind, "download");
  assert.equal(curlSteps[0]?.kind === "download" ? curlSteps[0].command : "", "curl");
  assert.match(curlSteps[0]?.kind === "download" ? curlSteps[0].args.join(" ") : "", /https:\/\/github.com\/kontextmind\/kxmd\/releases\/download\/v0\.5\.2\/kxmd-0\.5\.2\.tgz/);
  assert.equal(curlSteps[1]?.kind, "verify");
  const npmSteps = planKxmdPackageUpdate("npm", "0.5.2", "/tmp/rel");
  assert.equal(npmSteps.length, 1);
  assert.equal(npmSteps[0]?.kind, "install");
  assert.match(npmSteps[0]?.kind === "install" ? npmSteps[0].args.join(" ") : "", /@kontextmind\/kxmd@0\.5\.2/);
  const localSteps = planKxmdPackageUpdate("local", "0.5.2", "/tmp/rel", undefined, "gh", "/work/kxmd");
  assert.equal(localSteps.length, 1);
  assert.deepEqual(localSteps[0]?.kind === "install" ? localSteps[0].args : [], ["install", "--global", "--omit=peer", "/work/kxmd"]);
});

test("kxmdReleaseAssetName is kxmd-<v>.tgz", () => {
  assert.equal(kxmdReleaseAssetName("0.5.2"), "kxmd-0.5.2.tgz");
});

test("github fetch selects kxmd-<v>.tgz and ignores the npm-pack decoy", async () => {
  const decoyDigest = `sha256:${"a".repeat(64)}`;
  const wantedDigest = `sha256:${"b".repeat(64)}`;
  const both = await fetchLatestKxmdVersion("github", {}, async () => new Response(JSON.stringify({
    tag_name: "v0.5.2",
    assets: [
      { name: "kontextmind-kxmd-0.5.2.tgz", digest: decoyDigest },
      { name: "kxmd-0.5.2.tgz", digest: wantedDigest },
    ],
  }), { status: 200 }));
  assert.equal(both.latest, "0.5.2");
  assert.equal(both.asset?.name, "kxmd-0.5.2.tgz");
  assert.equal(both.asset?.sha256, "b".repeat(64));

  const decoyOnly = await fetchLatestKxmdVersion("github", {}, async () => new Response(JSON.stringify({
    tag_name: "v0.5.2",
    assets: [{ name: "kontextmind-kxmd-0.5.2.tgz", digest: decoyDigest }],
  }), { status: 200 }));
  assert.equal(decoyOnly.latest, "0.5.2");
  assert.equal(decoyOnly.asset, undefined);
});

test("verifyReleaseAssetDigest matches, mismatches, and treats missing as false", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-digest-"));
  try {
    const path = join(root, "kxmd-0.5.2.tgz");
    writeFileSync(path, "not a tarball\n");
    const sha = createHash("sha256").update("not a tarball\n").digest("hex");
    assert.equal(verifyReleaseAssetDigest(path, sha), true);
    assert.equal(verifyReleaseAssetDigest(path, "0".repeat(64)), false);
    assert.equal(verifyReleaseAssetDigest(join(root, "missing.tgz"), sha), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Pi extension source graph uses declared externals or bundled workspace modules", () => {
  const srcRoot = resolve("plugins/kxmd/src");
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  const tuiPackage = JSON.parse(readFileSync("packages/core/tui/package.json", "utf8")) as { name: string };
  const runtime = new Set([
    tuiPackage.name,
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]);
  const seen = new Set<string>();
  const queue = ["extension.ts"];
  const fromRe = /\bfrom\s+["']([^"']+)["']/g;
  while (queue.length > 0) {
    const rel = queue.pop()!;
    if (seen.has(rel)) continue;
    seen.add(rel);
    const path = join(srcRoot, rel);
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(fromRe)) {
      const spec = match[1]!;
      if (spec.startsWith(".")) {
        const resolved = resolve(dirname(path), spec);
        const withTs = resolved.endsWith(".ts") ? resolved : `${resolved}.ts`;
        queue.push(relative(srcRoot, withTs).replaceAll("\\", "/"));
        continue;
      }
      if (spec.startsWith("node:")) continue;
      const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!;
      assert.ok(
        runtime.has(name),
        `Pi extension imports ${spec} but ${name} is not a dependency or peerDependency`,
      );
    }
  }
  assert.ok(seen.has("kxmd-update.ts"));
  assert.equal(seen.has("kxmd-update-config.ts"), false);
  assert.equal(seen.has("kxmd-install-kind.ts"), false);
});
