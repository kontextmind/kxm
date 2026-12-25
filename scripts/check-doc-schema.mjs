#!/usr/bin/env node

// Validate kxmd.doc.v1 YAML frontmatter, including status "blocked".
// Docs lint runs this after the plan link check.
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/check-doc-schema.mjs [root]

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDocTree } from "../plugins/kxmd/src/doc-schema.ts";

function main() {
  const root = resolve(process.argv[2] ?? process.cwd());
  const problems = checkDocTree(root);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(`check-doc-schema: ${problems.length} invalid`);
    process.exit(1);
  }
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) main();
