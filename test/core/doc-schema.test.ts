import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse } from "yaml";
import {
  DOC_SCHEMA,
  DOC_STATUSES,
  checkDocTree,
  docFrontmatterErrors,
  docSchemaStatusEnum,
  splitFrontmatter,
  type DocStatus,
} from "../../plugins/kxmd/src/doc-schema.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const planPath = join(repoRoot, "plans/plan-pi-context-trimming.md");

function frontmatter(status: DocStatus): Record<string, unknown> {
  return {
    schema: DOC_SCHEMA,
    id: "PLAN-STATUS",
    type: "feature",
    title: "Status fixture",
    project: "kxmd",
    status,
    owner: "kxmd",
    created: "2026-12-10",
    updated: "2026-12-10",
    authority: "hypothesis",
    confidence: "high",
    summary: "A document whose status is under test.",
    tags: ["schema"],
    related: [],
  };
}

test("kxmd.doc.v1 status enum includes blocked with the document statuses", () => {
  assert.deepEqual(docSchemaStatusEnum(), [...DOC_STATUSES]);
  for (const status of ["draft", "in_review", "approved", "superseded", "archived", "blocked"] as const) {
    assert.equal(DOC_STATUSES.includes(status), true, status);
    assert.equal(docFrontmatterErrors(frontmatter(status)), undefined, status);
  }
});

test("kxmd.doc.v1 rejects an unknown status", () => {
  assert.equal((DOC_STATUSES as readonly string[]).includes("paused"), false);
  const invalid = frontmatter("draft");
  invalid.status = "paused";
  const errors = docFrontmatterErrors(invalid);
  assert.equal(typeof errors, "string");
  assert.match(errors ?? "", /status/);
  assert.equal(docFrontmatterErrors(frontmatter("blocked")), undefined);
});

test("plans/plan-pi-context-trimming.md stays blocked and schema-valid", () => {
  const markdown = readFileSync(planPath, "utf8");
  const split = splitFrontmatter(markdown);
  assert.ok(split);
  const value = parse(split.frontmatter) as { schema?: string; status?: string };
  assert.equal(value.schema, DOC_SCHEMA);
  assert.equal(value.status, "blocked");
  assert.equal(docFrontmatterErrors(value), undefined);
});

test("every kxmd.doc.v1 file in the repository validates", () => {
  assert.deepEqual(checkDocTree(repoRoot), []);
});

test("checkDocTree reports a blocked document as valid and an unknown status as invalid", () => {
  const root = mkdtempSync(join(tmpdir(), "kxmd-doc-schema-"));
  try {
    mkdirSync(join(root, "plans"));
    const document = (status: string) => [
      "---",
      `schema: "${DOC_SCHEMA}"`,
      "id: PLAN-FIXTURE",
      "type: feature",
      "title: Fixture",
      "project: kxmd",
      `status: "${status}"`,
      "owner: kxmd",
      "created: \"2026-12-10\"",
      "updated: \"2026-12-10\"",
      "authority: hypothesis",
      "confidence: high",
      "summary: Fixture document.",
      "tags: []",
      "related: []",
      "---",
      "",
      "# Fixture",
      "",
    ].join("\n");
    writeFileSync(join(root, "plans", "blocked.md"), document("blocked"));
    writeFileSync(join(root, "plans", "paused.md"), document("paused"));
    writeFileSync(join(root, "plans", "plain.md"), "# No frontmatter\n");
    const problems = checkDocTree(root);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", /paused\.md/);
    assert.match(problems[0] ?? "", /status/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
