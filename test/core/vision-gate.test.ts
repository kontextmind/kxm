import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runCli } from "../../plugins/kxmd/src/cli.ts";
import { renderKxmdTemplate } from "../../plugins/kxmd/src/template.ts";
import {
  parseVisionVerdict,
  runVisionGate,
  visionGatePrompt,
  visionOpencodeArgs,
  VISION_GATE_DEFAULT_ROUTE,
} from "../../plugins/kxmd/src/vision-gate.ts";

function projectWithRoutes(admitted: string[]): { root: string; image: string } {
  const root = mkdtempSync(join(tmpdir(), "kxmd-vision-gate-"));
  mkdirSync(join(root, ".kxmd"), { recursive: true });
  writeFileSync(
    join(root, ".kxmd", "routes.yaml"),
    `schema: kxmd.routes.v2\nupdatedAt: '2026-09-16T00:00:00.000Z'\nadmitted:\n${admitted.map((m) => `  - ${m}`).join("\n")}\ndisabled: []\n`,
    "utf8",
  );
  const image = join(root, "shot.png");
  writeFileSync(image, "png-bytes");
  return { root, image };
}

test("vision gate prompt embeds the image reference, stays bounded, demands a strict verdict", () => {
  const prompt = visionGatePrompt("Does the page show an error banner? " + "x".repeat(800), "/tmp/shot.png");
  assert.match(prompt, /Does the page show an error banner\?/);
  assert.match(prompt, /@\/tmp\/shot\.png/, "the @path image reference is how pi attaches the screenshot");
  assert.ok(prompt.length < 1200, "prompt must stay bounded");
  assert.match(prompt, /\{"verdict": true\} or \{"verdict": false\}/);
});

test("parseVisionVerdict accepts only strict verdict objects", () => {
  assert.equal(parseVisionVerdict('{"verdict": true}'), true);
  assert.equal(parseVisionVerdict('noise {"verdict":false} noise'), false);
  assert.equal(parseVisionVerdict("the banner is red"), null);
  assert.equal(parseVisionVerdict('{"error": true}'), null);
});

test("runVisionGate returns the model verdict on an admitted route", async () => {
  const { root, image } = projectWithRoutes([VISION_GATE_DEFAULT_ROUTE]);
  try {
    const result = await runVisionGate({
      projectRoot: root,
      imagePath: image,
      question: "Does the page show an error banner?",
      transport: async () => 'prefix {"verdict": true} suffix',
    });
    assert.equal(result.verdict, true);
    assert.equal(result.divergence, undefined);
    assert.equal(result.route, VISION_GATE_DEFAULT_ROUTE);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runVisionGate fails closed on unadmitted routes without calling transport", async () => {
  const { root, image } = projectWithRoutes(["anthropic/fable"]);
  try {
    let called = false;
    const result = await runVisionGate({
      projectRoot: root,
      imagePath: image,
      question: "error banner?",
      transport: async () => { called = true; return '{"verdict": true}'; },
    });
    assert.equal(called, false, "transport must not run for unadmitted routes");
    assert.equal(result.verdict, null);
    assert.match(result.divergence ?? "", /route_not_admitted: openrouter\/z-ai\/glm-5\.3-flash/);
    assert.match(result.divergence ?? "", /kxmd routes admit --model openrouter\/z-ai\/glm-5\.3-flash/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runVisionGate fails closed on unreadable images and unparsable verdicts", async () => {
  const { root } = projectWithRoutes([VISION_GATE_DEFAULT_ROUTE]);
  try {
    const missing = await runVisionGate({
      projectRoot: root,
      imagePath: join(root, "missing.png"),
      question: "error banner?",
      transport: async () => '{"verdict": true}',
    });
    assert.equal(missing.verdict, null);
    assert.equal(missing.divergence, "image unreadable");

    const image = join(root, "shot.png");
    writeFileSync(image, "png-bytes");
    const unparsable = await runVisionGate({
      projectRoot: root,
      imagePath: image,
      question: "error banner?",
      transport: async () => "the banner is definitely red",
    });
    assert.equal(unparsable.verdict, null);
    assert.equal(unparsable.divergence, "verdict unreadable");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runVisionGate validates the timeout bound", async () => {
  const { root, image } = projectWithRoutes([VISION_GATE_DEFAULT_ROUTE]);
  try {
    for (const timeoutMs of [0, 4_000, 300_001, Number.NaN]) {
      const result = await runVisionGate({
        projectRoot: root,
        imagePath: image,
        question: "error banner?",
        timeoutMs,
        transport: async () => '{"verdict": true}',
      });
      assert.equal(result.verdict, null);
      assert.equal(result.divergence, "timeout_out_of_bounds");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("vision OpenCode args use --model for the default and for other ids", () => {
  assert.deepEqual(visionOpencodeArgs(VISION_GATE_DEFAULT_ROUTE), {
    ok: true,
    args: ["run", "--standalone", "--archived", "--model", "openrouter/z-ai/glm-5.3-flash"],
  });
  assert.deepEqual(visionOpencodeArgs("openrouter/qwen/qwen3.7-plus"), {
    ok: true,
    args: ["run", "--standalone", "--archived", "--model", "openrouter/qwen/qwen3.7-plus"],
  });
  const legacy = visionOpencodeArgs("zai-coding-cn/glm-5.3-flash");
  assert.equal(legacy.ok, true);
  if (legacy.ok) {
    assert.deepEqual(legacy.args, ["run", "--standalone", "--archived", "--model", "zai-coding-cn/glm-5.3-flash"]);
  }
  const blocked = visionOpencodeArgs("xai/grok-4.7");
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.match(blocked.divergence, /must not impersonate native provider xai/);
});

test("runVisionGate refuses a native-vendor route before transport, even when it is admitted", async () => {
  const { root, image } = projectWithRoutes(["anthropic/fable"]);
  try {
    let called = false;
    const result = await runVisionGate({
      projectRoot: root,
      imagePath: image,
      question: "error banner?",
      route: "anthropic/fable",
      transport: async () => { called = true; return '{"verdict": true}'; },
    });
    assert.equal(called, false);
    assert.equal(result.verdict, null);
    assert.match(result.divergence ?? "", /must not impersonate native provider anthropic/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("vision assert CLI: fail-closed on unreadable images, validates --expect", async () => {
  const { root, image } = projectWithRoutes([VISION_GATE_DEFAULT_ROUTE]);
  try {
    let stdout = "";
    let stderr = "";
    const code = await runCli(
      ["vision", "assert", "--json", "--image", "missing.png", "--question", "error banner?"],
      { KXMD_STATE_HOME: join(root, ".kxmd", "state") },
      { stdout: (line: string) => { stdout += `${line}\n`; }, stderr: (line: string) => { stderr += `${line}\n`; } },
      root,
    );
    assert.equal(code, 1);
    assert.match(stderr, /"divergence":"image unreadable"/);

    stdout = ""; stderr = "";
    const badExpect = await runCli(
      ["vision", "assert", "--json", "--image", image, "--question", "q", "--expect", "maybe"],
      { KXMD_STATE_HOME: join(root, ".kxmd", "state") },
      { stdout: (line: string) => { stdout += `${line}\n`; }, stderr: (line: string) => { stderr += `${line}\n`; } },
      root,
    );
    assert.equal(badExpect, 2);
    assert.match(stderr, /"error":"expect_invalid"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("vision assert help names the admitted default route", async () => {
  let stdout = "";
  const code = await runCli(
    ["vision", "assert", "--help"],
    {},
    { stdout: (line: string) => { stdout += `${line}\n`; }, stderr: () => undefined },
  );
  assert.equal(code, 0);
  assert.match(stdout, new RegExp(`default ${VISION_GATE_DEFAULT_ROUTE.replaceAll(".", "\\.")}`));
  assert.doesNotMatch(stdout, /zai-coding-cn/);
});

test("kxmd init admits the default vision route without a roster model file", () => {
  const rendered = renderKxmdTemplate("prj_01JVISIONINIT000000000000", "Vision init");
  const routes = rendered.values.get(".kxmd/routes.yaml") as { admitted?: string[] } | undefined;
  assert.ok(routes?.admitted?.includes("xai/grok-4.7"));
  assert.ok(routes?.admitted?.includes(VISION_GATE_DEFAULT_ROUTE));
  assert.equal(rendered.files.has(".kxmd/models/grok-grok-4-7.yaml"), true);
  assert.equal(rendered.files.has(".kxmd/models/grok-grok-4-6.yaml"), false);
  assert.equal(rendered.files.has(".kxmd/models/pi-glm-5-3-flash-openrouter.yaml"), false);
});
