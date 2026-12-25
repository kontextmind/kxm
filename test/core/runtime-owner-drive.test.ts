import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import {
  admitKxmdRun,
  attachKxmDriveSession,
  clearKxmDriveSession,
  registerKxmdRuntimeHandle,
  releaseKxmdRun,
  unregisterKxmdRuntimeHandle,
  kxmDriveSession,
  kxmdOpenDriveSessions,
  kxmdRuntimeHandleCount,
  type KxmDriveSession,
} from "../../plugins/kxmd/src/runtime-owner.ts";
import {
  isRouteAdmitted,
  listInventoryModels,
  listRoleBindings,
  loadRoutePolicy,
  rolesForInventoryModel,
} from "../../plugins/kxmd/src/routes.ts";
import { removeTempDir } from "../helpers.ts";

function session(runId: string, token: string, driveId: string): KxmDriveSession {
  return {
    driveId,
    runId,
    token,
    homeRuntimeId: "rtm_owner_drive",
    mode: "simulated",
    openedAt: new Date().toISOString(),
    producerId: "driver-simulated",
    controller: new AbortController(),
    settled: Promise.resolve(),
  };
}

test("drive session attach is token-bound, exclusive, and listed while open", () => {
  const storePath = join(tmpdir(), `kxmd-owner-drive-${randomUUID()}`);
  const missing = kxmdOpenDriveSessions(storePath);
  assert.deepEqual(missing, []);
  assert.equal(kxmDriveSession(storePath, "run-missing"), undefined);

  const runId = "run-drive-1";
  const token = admitKxmdRun(storePath, runId, "rev-1", 2);
  try {
    const first = session(runId, token, "drv_aaaaaaaaaaaaaaaaaaaaaaaa");
    attachKxmDriveSession(storePath, runId, token, first);
    assert.equal(kxmDriveSession(storePath, runId)?.driveId, first.driveId);
    assert.equal(kxmdOpenDriveSessions(storePath).length, 1);

    assert.throws(
      () => attachKxmDriveSession(storePath, runId, token, session(runId, token, "drv_bbbbbbbbbbbbbbbbbbbbbbbb")),
      /already has a drive session/,
    );
    assert.throws(
      () => attachKxmDriveSession(storePath, runId, "wrong-token", session(runId, "wrong-token", "drv_cccccccccccccccccccccccc")),
      /exact admitted token/,
    );

    clearKxmDriveSession(storePath, runId, "wrong-token");
    assert.equal(kxmDriveSession(storePath, runId)?.driveId, first.driveId);
    clearKxmDriveSession(storePath, runId, token);
    assert.equal(kxmDriveSession(storePath, runId), undefined);
    assert.deepEqual(kxmdOpenDriveSessions(storePath), []);

    const second = session(runId, token, "drv_dddddddddddddddddddddddd");
    attachKxmDriveSession(storePath, runId, token, second);
    assert.equal(kxmDriveSession(storePath, runId)?.driveId, second.driveId);
  } finally {
    releaseKxmdRun(storePath, runId, token);
  }
  assert.equal(kxmDriveSession(storePath, runId), undefined);
});

test("runtime handle counts and producer inventory helpers stay fail-closed", () => {
  const storePath = join(tmpdir(), `kxmd-owner-handle-${randomUUID()}`);
  assert.equal(kxmdRuntimeHandleCount(storePath), 0);
  unregisterKxmdRuntimeHandle(storePath);
  assert.equal(kxmdRuntimeHandleCount(storePath), 0);
  registerKxmdRuntimeHandle(storePath);
  registerKxmdRuntimeHandle(storePath);
  assert.equal(kxmdRuntimeHandleCount(storePath), 2);
  unregisterKxmdRuntimeHandle(storePath);
  assert.equal(kxmdRuntimeHandleCount(storePath), 1);
  unregisterKxmdRuntimeHandle(storePath);
  assert.equal(kxmdRuntimeHandleCount(storePath), 0);

  const root = mkdtempSync(join(tmpdir(), "kxmd-producer-helpers-"));
  try {
    assert.deepEqual(listRoleBindings(root), {});
    assert.deepEqual(listInventoryModels(root), []);
    assert.equal(isRouteAdmitted(root, "missing"), false);
    assert.equal(loadRoutePolicy(root).schema, "kxmd.routes.v2");
    mkdirSync(join(root, ".kxmd", "roles"), { recursive: true });
    mkdirSync(join(root, ".kxmd", "models"), { recursive: true });
    writeFileSync(join(root, ".kxmd", "roles", "writer.yaml"), "schema: kxmd.role.v2\nid: writer\nroster:\n  - route: grok-native\n", "utf8");
    writeFileSync(join(root, ".kxmd", "models", "inventory.yaml"), "models:\n  - id: grok-4.6\n", "utf8");
    assert.deepEqual(listRoleBindings(root).writer, ["grok-native"]);
    assert.deepEqual(listInventoryModels(root), ["grok-4.6"]);
    writeFileSync(join(root, ".kxmd", "models", "grok-native.yaml"), "schema: kxmd.model.v2\nid: grok-native\nvendor: xai\nmodel: grok-4.6\nharness: grok\n", "utf8");
    assert.deepEqual(rolesForInventoryModel(root, "xai/grok-4.6"), ["writer"]);
    assert.deepEqual(rolesForInventoryModel(root, "grok-4.6"), ["writer"]);
  } finally {
    removeTempDir(root);
  }
});
