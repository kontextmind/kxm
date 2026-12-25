import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Duplex } from "node:stream";
import test from "node:test";
import { HubClient } from "../../plugins/kxmd/src/client.ts";
import { createMeshHub } from "../../plugins/kxmd/src/hub.ts";
import { workflowWebhookHeaders } from "../../plugins/kxmd/src/workflow.ts";

/**
 * In-process fetch adapter invoking `hub.server`'s HTTP request listener
 * directly over synthetic streams — zero TCP sockets required, so cross-host
 * peer and presence witnesses run deterministically inside restricted sandboxes.
 */
function inMemoryFetch(server: ReturnType<typeof createMeshHub>["server"]): typeof fetch {
  return async (input, init = {}) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl);
    const method = (init.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    if (init.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    const bodyText = typeof init.body === "string"
      ? init.body
      : init.body instanceof Uint8Array
        ? Buffer.from(init.body).toString("utf8")
        : init.body !== undefined && init.body !== null
          ? String(init.body)
          : "";
    if (bodyText && !headers["content-length"]) {
      headers["content-length"] = String(Buffer.byteLength(bodyText, "utf8"));
    }
    headers.host = url.host;

    class MemorySocket extends Duplex {
      public readonly chunks: Buffer[] = [];
      override _read(): void {}
      override _write(chunk: Buffer | string, _enc: BufferEncoding, cb: (error?: Error | null) => void): void {
        this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        cb();
      }
    }

    const socket = new MemorySocket();
    const req = new IncomingMessage(socket as never);
    req.url = `${url.pathname}${url.search}`;
    req.method = method;
    req.headers = headers;

    const res = new ServerResponse(req);
    res.assignSocket(socket as never);

    return await new Promise<Response>((resolve, reject) => {
      const responseHeaders = new Headers();
      const bodyChunks: Buffer[] = [];
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);

      res.write = ((chunk: unknown, ...rest: unknown[]) => {
        if (chunk) bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof res.write;

      res.end = ((chunk?: unknown, ...rest: unknown[]) => {
        if (chunk && typeof chunk !== "function") {
          bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        const out = (origEnd as (...args: unknown[]) => ServerResponse)(chunk, ...rest);
        for (const [key, value] of Object.entries(res.getHeaders())) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) responseHeaders.append(key, String(item));
          } else {
            responseHeaders.set(key, String(value));
          }
        }
        const status = res.statusCode || 200;
        const body = status === 204 || status === 304 ? null : Buffer.concat(bodyChunks);
        resolve(new Response(body, { status, headers: responseHeaders }));
        return out;
      }) as typeof res.end;

      res.on("error", reject);
      server.emit("request", req, res);
      if (bodyText) req.push(Buffer.from(bodyText, "utf8"));
      req.push(null);
    });
  };
}

test("P0 cross-host peer witness: send -> await -> reply and checkpoint/signal resume wait step", async () => {
  const token = "kxmd-xhost-witness-token";
  const secret = "kxmd-xhost-webhook-secret-with-entropy";
  const clock = Date.now();
  const hub = createMeshHub({
    authToken: token,
    staleAfterMs: 5_000,
    now: () => clock,
    webhookWorkflows: [
      {
        id: "xhost-wf",
        source: "generic",
        project: "xhost-demo",
        target: "agent-a",
        secret,
        delivery: "followUp",
        promptTemplate: "Cross-host witness {{task}}",
        stages: [
          {
            id: "await-peer",
            label: "Await peer",
            instructions: "Wait for peer signal from box-b",
            requiredEvidence: [],
            maxAttempts: 1,
          },
          {
            id: "verify",
            label: "Verify",
            instructions: "Verify resumed workflow state",
            requiredEvidence: [],
            maxAttempts: 1,
          },
        ],
      },
    ],
  });
  const fetchImpl = inMemoryFetch(hub.server);
  const serverUrl = "http://127.0.0.1:4242";

  const boxA = new HubClient({
    serverUrl,
    authToken: token,
    name: "agent-a",
    purpose: "owner",
    project: "xhost-demo",
    host: "box-a",
    fetchImpl,
  });
  const boxB = new HubClient({
    serverUrl,
    authToken: token,
    name: "peer-b",
    purpose: "remote-worker",
    project: "xhost-demo",
    host: "box-b",
    fetchImpl,
  });

  await (boxA as unknown as { register(): Promise<unknown> }).register();
  await (boxB as unknown as { register(): Promise<unknown> }).register();

  // 1. send -> inbox -> reply -> getMessage round trip across hosts.
  const sent = await boxB.send({ target: "agent-a", content: "ping from box-b" });
  assert.equal(sent.fromName, "peer-b");
  assert.equal(sent.toName, "agent-a");

  const inboxA = await boxA.listInbox();
  assert.equal(inboxA.some((m) => m.id === sent.id && m.content === "ping from box-b"), true);

  const replied = await boxA.reply(sent.id, "pong from box-a");
  assert.equal(replied.status, "replied");
  assert.equal(replied.reply?.content, "pong from box-a");

  const observed = await boxB.getMessage(sent.id);
  assert.equal(observed.status, "replied");
  assert.equal(observed.reply?.content, "pong from box-a");

  // 2. Start workflow on box-a, park on wait step, resume via signal, and checkpoint passed.
  const startBody = JSON.stringify({ task: "witness" });
  const startRes = await fetchImpl(`${serverUrl}/v1/webhooks/xhost-wf`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...workflowWebhookHeaders({
        secret,
        scope: { definitionId: "xhost-wf" },
        deliveryId: "deliv-start-1",
        body: startBody,
        nowMs: clock,
      }),
    },
    body: startBody,
  });
  assert.equal(startRes.status, 202);
  const started = await startRes.json() as { run: { id: string } };
  const runId = started.run.id;

  const waiting = await boxA.waitForWorkflowSignal(runId, {
    stageId: "await-peer",
    signalKey: "peer-ready",
    summary: "waiting for box-b signal",
  });
  assert.equal(waiting.run.status, "waiting");

  const sigBody = JSON.stringify({ status: "passed", summary: "box-b peer signal ready" });
  const sigRes = await fetchImpl(`${serverUrl}/v1/webhooks/xhost-wf/runs/${runId}/signals/peer-ready`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...workflowWebhookHeaders({
        secret,
        scope: { definitionId: "xhost-wf", runId, signalKey: "peer-ready" },
        deliveryId: "deliv-sig-1",
        body: sigBody,
        nowMs: clock,
      }),
    },
    body: sigBody,
  });
  assert.equal(sigRes.status, 202);

  const cp = await boxA.checkpointWorkflow(runId, {
    stageId: "verify",
    status: "passed",
    summary: "verified resumed workflow after box-b signal",
  });
  assert.equal(cp.run.id, runId);
  assert.equal(cp.run.status, "completed");

  const workflowState = await boxA.getWorkflow(runId);
  assert.equal(workflowState.run.id, runId);
  assert.equal(workflowState.run.status, "completed");
  assert.equal(workflowState.run.stages.every((s) => s.status === "passed"), true);

  await hub.close();
});

test("P1 presence across boxes: host label, lease expiry, online -> stale -> offline", async () => {
  const token = "kxmd-xhost-presence-token";
  let clock = Date.now();
  const hub = createMeshHub({
    authToken: token,
    staleAfterMs: 5_000,
    now: () => clock,
  });
  const fetchImpl = inMemoryFetch(hub.server);
  const serverUrl = "http://127.0.0.1:4242";

  const boxA = new HubClient({
    serverUrl,
    authToken: token,
    name: "agent-a",
    purpose: "owner",
    project: "xhost-presence",
    host: "box-a",
    fetchImpl,
  });
  const boxB = new HubClient({
    serverUrl,
    authToken: token,
    name: "peer-b",
    purpose: "remote-worker",
    project: "xhost-presence",
    host: "box-b",
    fetchImpl,
  });

  await (boxA as unknown as { register(): Promise<unknown> }).register();
  await (boxB as unknown as { register(): Promise<unknown> }).register();

  const onlineList = await boxB.listAgents({ includeOffline: false });
  const peerAOnline = onlineList.find((a) => a.name === "agent-a");
  assert.ok(peerAOnline);
  assert.equal(peerAOnline.host, "box-a");
  assert.equal(peerAOnline.presence, "online");
  assert.ok(peerAOnline.leaseExpiresAt);

  // Advance hub clock past staleAfterMs: agent-a becomes stale while registered.
  clock += 6_000;
  const staleList = await boxB.listAgents({ includeOffline: true });
  const peerAStale = staleList.find((a) => a.name === "agent-a");
  assert.ok(peerAStale);
  assert.equal(peerAStale.presence, "stale");
  assert.equal(peerAStale.host, "box-a");

  // Unregister agent-a: excluded by default, visible as offline when requested.
  const agentAId = peerAStale.id;
  const agentAKey = (boxA as unknown as { agentKey: string }).agentKey;
  const unreg = await fetchImpl(`${serverUrl}/v1/agents/${agentAId}`, {
    method: "DELETE",
    headers: {
      authorization: `Bearer ${token}`,
      "x-kxmd-agent-id": agentAId,
      "x-kxmd-agent-key": agentAKey,
    },
  });
  assert.equal(unreg.status, 204);

  const defaultAfter = await boxB.listAgents({ includeOffline: false });
  assert.equal(defaultAfter.find((a) => a.name === "agent-a"), undefined);

  const withOffline = await boxB.listAgents({ includeOffline: true });
  const peerAOffline = withOffline.find((a) => a.name === "agent-a");
  assert.ok(peerAOffline);
  assert.equal(peerAOffline.presence, "offline");
  assert.equal(peerAOffline.host, "box-a");

  await hub.close();
});
