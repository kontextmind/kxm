import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { parse } from "yaml";

export const DOC_SCHEMA = "kxmd.doc.v1" as const;

/** Status values accepted by `schemas/doc.schema.json`. */
export const DOC_STATUSES = [
  "draft",
  "in_review",
  "approved",
  "superseded",
  "archived",
  "blocked",
  "proposed",
  "accepted",
  "deprecated",
  "rejected",
] as const;

export type DocStatus = (typeof DOC_STATUSES)[number];

const SKIP_DIRECTORIES = new Set(["node_modules", ".git", "dist", "coverage"]);

const schemaPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../schemas/doc.schema.json");

interface DocSchemaFile {
  properties: {
    status: { enum: readonly string[] };
  };
}

const schemaFile = JSON.parse(readFileSync(schemaPath, "utf8")) as DocSchemaFile;

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
ajv.addSchema(schemaFile);
const loaded = ajv.getSchema("https://schemas.kxmd.dev/doc.schema.json");
if (!loaded) throw new Error("kxmd.doc.v1 schema did not compile");
const validate: ValidateFunction = loaded;

export function docSchemaStatusEnum(): readonly string[] {
  return schemaFile.properties.status.enum;
}

/**
 * Returns Ajv's error text when `value` is not valid `kxmd.doc.v1` frontmatter.
 * A valid document returns undefined.
 */
export function docFrontmatterErrors(value: unknown): string | undefined {
  if (validate(value)) return undefined;
  return ajv.errorsText(validate.errors, { separator: "; " });
}

export function splitFrontmatter(markdown: string): { frontmatter: string } | undefined {
  if (!markdown.startsWith("---\n")) return undefined;
  const end = markdown.indexOf("\n---\n", 4);
  if (end < 0) return undefined;
  return { frontmatter: markdown.slice(4, end) };
}

function markdownFiles(directory: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(directory)) {
    if (SKIP_DIRECTORIES.has(name)) continue;
    const path = join(directory, name);
    const info = statSync(path);
    if (info.isDirectory()) files.push(...markdownFiles(path));
    else if (info.isFile() && name.endsWith(".md")) files.push(path);
  }
  return files;
}

/** Validate every Markdown file under `root` that declares `kxmd.doc.v1`. */
export function checkDocTree(root: string): string[] {
  const problems: string[] = [];
  for (const file of markdownFiles(root)) {
    const text = readFileSync(file, "utf8");
    const split = splitFrontmatter(text);
    if (!split || !split.frontmatter.includes(DOC_SCHEMA)) continue;
    const label = relative(root, file) || file;
    let value: unknown;
    try {
      value = parse(split.frontmatter);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      problems.push(`${label}: ${message}`);
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      problems.push(`${label}: frontmatter must be an object`);
      continue;
    }
    if ((value as { schema?: unknown }).schema !== DOC_SCHEMA) continue;
    const errors = docFrontmatterErrors(value);
    if (errors) problems.push(`${label}: ${errors}`);
  }
  return problems;
}
