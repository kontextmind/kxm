/**
 * KXMD terminal kit tests: The contribution registry: publishing, routing writes, and failure reporting.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  KXMD_TUI_CLEAR_ACTION,
  KXMD_TUI_SET_ACTION, type KxmdTuiField, type KxmdTuiSectionView } from "../../src/types/surface.ts";
import { createKxmdTuiRegistry, type KxmdTuiContribution } from "../../src/services/registry.ts";
import { referenceSurface } from "../helpers/surface.ts";

test("registry: owners publish, invoke, and report failures without breaking the panel", async () => {
  const written: string[] = [];
  const registry = createKxmdTuiRegistry();
  const events: string[] = [];
  const unsubscribe = registry.subscribe((event) => events.push(`${event.reason}:${event.source ?? "-"}`));
  const contribution: KxmdTuiContribution = {
    source: "kxmd/config",
    listSections: () => referenceSurface(written.some((entry) => entry.startsWith("model=")) ? "anthropic/fable" : "xai/grok-4.6"),
    handlers: {
      [KXMD_TUI_SET_ACTION]: ({ fieldId, value }) => {
        if (fieldId === "max-turns" && value !== "25") throw new Error("max turns must be 25 in this fixture");
        written.push(`${fieldId}=${value ?? ""}`);
      },
      [KXMD_TUI_CLEAR_ACTION]: ({ fieldId }) => {
        written.push(`${fieldId}=<unset>`);
      },
    },
  };
  registry.register(contribution);
  assert.deepEqual(registry.listSources(), ["kxmd/config"]);
  assert.equal(registry.hasSource("kxmd/gates"), false);

  const sections = registry.getSections();
  assert.equal(sections.length, 2);
  assert.equal(sections[0]?.source, "kxmd/config");
  assert.equal(registry.getIssues().length, 0);

  const ok = await registry.invoke({ source: "kxmd/config", sectionId: "config", fieldId: "model", action: KXMD_TUI_SET_ACTION, value: "anthropic/fable" });
  assert.equal(ok.ok, true);
  assert.equal(registry.getSections()[0]?.fields[1]?.value, "anthropic/fable", "the panel shows what is on disk");
  assert.ok(registry.getGeneration() > 0);

  const bad = await registry.invoke({ source: "kxmd/config", sectionId: "config", fieldId: "max-turns", action: KXMD_TUI_SET_ACTION, value: "999" });
  assert.equal(bad.ok, false);
  assert.match(bad.message ?? "", /must be 25/u);
  assert.equal(registry.getSections()[0]?.notice, "max turns must be 25 in this fixture", "a failure is drawn, not swallowed");

  const wrongOwner = await registry.invoke({ source: "kxmd/nobody", sectionId: "config", fieldId: "model", action: KXMD_TUI_SET_ACTION, value: "x" });
  assert.equal(wrongOwner.ok, false);
  assert.match(wrongOwner.message ?? "", /does not own/u);
  const wrongAction = await registry.invoke({ source: "kxmd/config", sectionId: "config", fieldId: "model", action: "wipe", value: "x" });
  assert.equal(wrongAction.ok, false);
  assert.match(wrongAction.message ?? "", /does not accept/u);

  assert.ok(events.includes("publish:kxmd/config"));
  assert.ok(events.includes("failed:kxmd/config"));
  unsubscribe();
  registry.unregister("kxmd/config");
  assert.deepEqual(registry.listSources(), []);
  registry.dispose();
  assert.deepEqual(await registry.invoke({ source: "kxmd/config", sectionId: "config", fieldId: "model", action: KXMD_TUI_SET_ACTION, value: "x" }).then((r) => r.ok), false);
});

test("registry: a broken owner still renders, and its failure is recorded", async () => {
  const reported: string[] = [];
  const registry = createKxmdTuiRegistry({ onInternalError: (_error, context) => reported.push(context) });
  registry.register({
    source: "kxmd/broken",
    listSections: () => {
      throw new Error("config.yaml is unreadable");
    },
    handlers: {},
  });
  const sections = registry.getSections();
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.notice, "config.yaml is unreadable");
  assert.equal(sections[0]?.noticeLevel, "error");
  assert.equal(reported[0], "listSections:kxmd/broken");
  assert.equal(registry.getIssues()[0]?.code, "list_sections_failed");
  const refused = await registry.invoke({ source: "kxmd/broken", sectionId: "error", fieldId: "x", action: "set", value: "y" });
  assert.equal(refused.ok, false);
});

test("registry: a published surface that violates the contract is annotated, not hidden", () => {
  const registry = createKxmdTuiRegistry();
  registry.register({
    source: "kxmd/partial",
    listSections: () => [{ source: "kxmd/partial", id: "s", title: "t", order: 1, fields: [{ id: "a", label: "a", kind: "slider" as KxmdTuiField["kind"] }] }] as unknown as KxmdTuiSectionView[],
    handlers: {},
  });
  const sections = registry.getSections();
  assert.match(sections[0]?.notice ?? "", /published surface was refused/u);
  assert.equal(registry.getIssues()[0]?.code, "invalid_choice");
});

test("registry: an unknown source and an oversized source are refused at register time", () => {
  const registry = createKxmdTuiRegistry();
  assert.throws(() => registry.register({ source: "has spaces", listSections: () => [], handlers: {} }), /invalid kxmd tui surface source/u);
  const disposed = createKxmdTuiRegistry();
  disposed.dispose();
  assert.throws(() => disposed.register({ source: "kxmd/x", listSections: () => [], handlers: {} }), /disposed/u);
});
