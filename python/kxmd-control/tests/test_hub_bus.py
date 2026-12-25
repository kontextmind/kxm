"""Offline unit tests for the 18-route hosted hub bus and Temporal schedule dispatcher."""

from __future__ import annotations

import json
import unittest

from fastapi.testclient import TestClient

from kxmd_control.api import create_app
from kxmd_control.hub_bus import SqliteHubBus
from kxmd_control.temporal_workflows import InMemoryTemporalDispatcher

PRJ_A = "prj_" + "a" * 32
PRJ_B = "prj_" + "b" * 32
ADMIN_TOKEN = "hub-admin-secret-token"


class _Clock:
    def __init__(self, start_ms: int = 1_766_600_000_000) -> None:
        self.now_ms = start_ms

    def __call__(self) -> int:
        return self.now_ms


class HubBusApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = _Clock()
        self.bus = SqliteHubBus(":memory:", now=self.clock)
        self.dispatcher = InMemoryTemporalDispatcher()
        self.client = TestClient(
            create_app(
                hub_bus=self.bus,
                hub_admin_token=ADMIN_TOKEN,
                temporal_dispatcher=self.dispatcher,
            )
        )
        tok_a = self.client.post(
            f"/v1/hub/projects/{PRJ_A}/token",
            json={"tenantId": "ten_alpha"},
            headers={"authorization": f"Bearer {ADMIN_TOKEN}"},
        )
        self.assertEqual(tok_a.status_code, 200, tok_a.text)
        self.token_a = tok_a.json()["token"]
        tok_b = self.client.post(
            f"/v1/hub/projects/{PRJ_B}/token",
            json={"tenantId": "ten_beta"},
            headers={"authorization": f"Bearer {ADMIN_TOKEN}"},
        )
        self.assertEqual(tok_b.status_code, 200, tok_b.text)
        self.token_b = tok_b.json()["token"]

    def tearDown(self) -> None:
        self.bus.close()

    def _register(self, project: str, token: str, name: str) -> tuple[str, str]:
        resp = self.client.post(
            "/v1/agents/register",
            json={"project": project, "name": name, "capabilities": ["tasks:execute"]},
            headers={"authorization": f"Bearer {token}"},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        return body["agent"]["id"], body["agentKey"]

    def _agent_headers(self, token: str, agent_id: str, agent_key: str) -> dict[str, str]:
        return {
            "authorization": f"Bearer {token}",
            "x-kxmd-agent-id": agent_id,
            "x-kxmd-agent-key": agent_key,
        }

    def test_project_token_isolation_and_durable_resumption(self) -> None:
        aid1, key1 = self._register(PRJ_A, self.token_a, "worker-one")
        # Same durable name resumes ID and rotates key.
        aid2, key2 = self._register(PRJ_A, self.token_a, "worker-one")
        self.assertEqual(aid1, aid2)
        self.assertNotEqual(key1, key2)
        # Old key is rejected.
        stale = self.client.get(
            f"/v1/agents/{aid1}/inbox?project={PRJ_A}",
            headers=self._agent_headers(self.token_a, aid1, key1),
        )
        self.assertEqual(stale.status_code, 401)
        # Cross-project token is rejected.
        cross = self.client.get(
            f"/v1/agents?project={PRJ_A}",
            headers={"authorization": f"Bearer {self.token_b}"},
        )
        self.assertEqual(cross.status_code, 401)
        # Heartbeat, SSE ready frame, and disconnect work cleanly.
        hb = self.client.post(
            f"/v1/agents/{aid1}/heartbeat?project={PRJ_A}",
            headers=self._agent_headers(self.token_a, aid1, key2),
        )
        self.assertEqual(hb.status_code, 200)
        events = self.client.get(
            f"/v1/events?project={PRJ_A}&agentId={aid1}&presenceOnly=true",
            headers=self._agent_headers(self.token_a, aid1, key2),
        )
        self.assertEqual(events.status_code, 200)
        self.assertIn("text/event-stream", events.headers["content-type"])
        self.assertIn("event: ready", events.text)
        disc = self.client.delete(
            f"/v1/agents/{aid1}?project={PRJ_A}",
            headers=self._agent_headers(self.token_a, aid1, key2),
        )
        self.assertEqual(disc.status_code, 200)
        online = self.client.get(
            f"/v1/agents?project={PRJ_A}",
            headers={"authorization": f"Bearer {self.token_a}"},
        )
        self.assertEqual(online.json()["agents"], [])
        all_agents = self.client.get(
            f"/v1/agents?project={PRJ_A}&includeOffline=true",
            headers={"authorization": f"Bearer {self.token_a}"},
        )
        self.assertEqual(len(all_agents.json()["agents"]), 1)

    def test_offline_inbox_idempotency_ack_reply_cancel_and_expiry(self) -> None:
        sender_id, sender_key = self._register(PRJ_A, self.token_a, "planner")
        recv_id, recv_key = self._register(PRJ_A, self.token_a, "coder")
        self.client.delete(
            f"/v1/agents/{recv_id}?project={PRJ_A}",
            headers=self._agent_headers(self.token_a, recv_id, recv_key),
        )
        send_payload = {
            "project": PRJ_A,
            "target": "coder",
            "content": "ship track b",
            "idempotencyKey": "idem-1",
            "ttlMs": 10_000,
        }
        sent1 = self.client.post(
            "/v1/messages",
            json=send_payload,
            headers=self._agent_headers(self.token_a, sender_id, sender_key),
        )
        self.assertEqual(sent1.status_code, 201, sent1.text)
        msg_id = sent1.json()["message"]["id"]
        sent_dup = self.client.post(
            "/v1/messages",
            json=send_payload,
            headers=self._agent_headers(self.token_a, sender_id, sender_key),
        )
        self.assertEqual(sent_dup.status_code, 200)
        self.assertTrue(sent_dup.json()["duplicate"])
        conflict = self.client.post(
            "/v1/messages",
            json={**send_payload, "content": "different body"},
            headers=self._agent_headers(self.token_a, sender_id, sender_key),
        )
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()["code"], "idempotency_conflict")

        # Offline target resumes and receives queued message.
        recv_id2, recv_key2 = self._register(PRJ_A, self.token_a, "coder")
        self.assertEqual(recv_id, recv_id2)
        inbox = self.client.get(
            f"/v1/agents/{recv_id}/inbox?project={PRJ_A}",
            headers=self._agent_headers(self.token_a, recv_id, recv_key2),
        )
        self.assertEqual(len(inbox.json()["messages"]), 1)
        ack = self.client.post(
            f"/v1/messages/{msg_id}/ack",
            json={"project": PRJ_A},
            headers=self._agent_headers(self.token_a, recv_id, recv_key2),
        )
        self.assertEqual(ack.json()["message"]["status"], "delivered")
        reply = self.client.post(
            f"/v1/messages/{msg_id}/reply",
            json={"project": PRJ_A, "content": "done"},
            headers=self._agent_headers(self.token_a, recv_id, recv_key2),
        )
        self.assertEqual(reply.json()["message"]["status"], "replied")

        # Cancel & expiry checks.
        c_msg = self.client.post(
            "/v1/messages",
            json={"project": PRJ_A, "target": "coder", "content": "cancel me", "ttlMs": 5_000},
            headers=self._agent_headers(self.token_a, sender_id, sender_key),
        ).json()["message"]["id"]
        cancelled = self.client.delete(
            f"/v1/messages/{c_msg}?project={PRJ_A}",
            headers=self._agent_headers(self.token_a, sender_id, sender_key),
        )
        self.assertEqual(cancelled.json()["message"]["status"], "cancelled")
        e_msg = self.client.post(
            "/v1/messages",
            json={"project": PRJ_A, "target": "coder", "content": "expire me", "ttlMs": 2_000},
            headers=self._agent_headers(self.token_a, sender_id, sender_key),
        ).json()["message"]["id"]
        self.clock.now_ms += 3_000
        expired = self.client.get(
            f"/v1/messages/{e_msg}?project={PRJ_A}",
            headers=self._agent_headers(self.token_a, sender_id, sender_key),
        )
        self.assertEqual(expired.json()["message"]["status"], "expired")

    def test_monotonic_fenced_leases(self) -> None:
        a1, k1 = self._register(PRJ_A, self.token_a, "holder-a")
        a2, k2 = self._register(PRJ_A, self.token_a, "holder-b")
        acq1 = self.client.post(
            "/v1/leases/repo-main/acquire",
            json={"project": PRJ_A, "ttlMs": 5_000},
            headers=self._agent_headers(self.token_a, a1, k1),
        )
        self.assertEqual(acq1.status_code, 200)
        tok1 = acq1.json()["lease"]["fencingToken"]
        blocked = self.client.post(
            "/v1/leases/repo-main/acquire",
            json={"project": PRJ_A, "ttlMs": 5_000},
            headers=self._agent_headers(self.token_a, a2, k2),
        )
        self.assertEqual(blocked.status_code, 409)
        self.assertEqual(blocked.json()["code"], "lease_held")
        renewed = self.client.post(
            "/v1/leases/repo-main/renew",
            json={"project": PRJ_A, "fencingToken": tok1, "ttlMs": 5_000},
            headers=self._agent_headers(self.token_a, a1, k1),
        )
        self.assertEqual(renewed.status_code, 200)
        self.clock.now_ms += 6_000
        acq2 = self.client.post(
            "/v1/leases/repo-main/acquire",
            json={"project": PRJ_A, "ttlMs": 5_000},
            headers=self._agent_headers(self.token_a, a2, k2),
        )
        self.assertEqual(acq2.status_code, 200)
        tok2 = acq2.json()["lease"]["fencingToken"]
        self.assertGreater(tok2, tok1)
        stale_release = self.client.post(
            "/v1/leases/repo-main/release",
            json={"project": PRJ_A, "fencingToken": tok1},
            headers=self._agent_headers(self.token_a, a2, k2),
        )
        self.assertEqual(stale_release.status_code, 409)
        self.assertEqual(stale_release.json()["code"], "stale_fencing_token")
        rel = self.client.post(
            "/v1/leases/repo-main/release",
            json={"project": PRJ_A, "fencingToken": tok2},
            headers=self._agent_headers(self.token_a, a2, k2),
        )
        self.assertEqual(rel.status_code, 200)
        self.assertTrue(rel.json()["released"])

    def test_workflows_context_isolation_snapshot_and_temporal_dispatch(self) -> None:
        a1, k1 = self._register(PRJ_A, self.token_a, "planner")
        b1, bk1 = self._register(PRJ_B, self.token_b, "other")
        cp = self.client.post(
            "/v1/workflows/run_001/checkpoints",
            json={"project": PRJ_A, "stageId": "plan", "status": "passed", "summary": "planned"},
            headers=self._agent_headers(self.token_a, a1, k1),
        )
        self.assertEqual(cp.status_code, 200)
        wt = self.client.post(
            "/v1/workflows/run_001/waits",
            json={"project": PRJ_A, "stageId": "gate", "signalKey": "approve", "timeoutMs": 60_000},
            headers=self._agent_headers(self.token_a, a1, k1),
        )
        self.assertEqual(wt.status_code, 200)
        jr = self.client.post(
            "/v1/workflows/run_001/journal",
            json={"project": PRJ_A, "category": "lesson", "area": "implementation", "severity": "warn", "summary": "verify lease token"},
            headers=self._agent_headers(self.token_a, a1, k1),
        )
        self.assertEqual(jr.status_code, 201)
        imps = self.client.get(f"/v1/improvements?project={PRJ_A}", headers={"authorization": f"Bearer {self.token_a}"})
        self.assertEqual(len(imps.json()["signals"]), 1)

        # Context isolation across projects.
        prop = self.client.post(
            "/v1/context/state/propose",
            json={"project": PRJ_A, "key": "deploy.target", "summary": "alpha private state"},
            headers=self._agent_headers(self.token_a, a1, k1),
        )
        self.assertEqual(prop.status_code, 201)
        recall_a = self.client.post(
            "/v1/context/recall",
            json={"project": PRJ_A, "query": "alpha private"},
            headers=self._agent_headers(self.token_a, a1, k1),
        )
        self.assertEqual(len(recall_a.json()["items"]), 1)
        recall_b = self.client.post(
            "/v1/context/recall",
            json={"project": PRJ_B, "query": "alpha private"},
            headers=self._agent_headers(self.token_b, b1, bk1),
        )
        self.assertEqual(recall_b.json()["items"], [])
        cross_ctx = self.client.post(
            "/v1/context/recall",
            json={"project": PRJ_A, "query": "alpha private"},
            headers=self._agent_headers(self.token_b, b1, bk1),
        )
        self.assertIn(cross_ctx.status_code, (401, 403))
        from kxmd_control.hub_bus import HubBusError
        with self.assertRaises(HubBusError) as caught:
            self.bus.context_read(PRJ_B, "recall", {"project": PRJ_A, "query": "alpha private"})
        self.assertEqual(caught.exception.status, 403)
        self.assertEqual(caught.exception.code, "context_isolation_violation")

        # Ops snapshot & Temporal schedule dispatch deduplication.
        snap = self.client.get(f"/v1/ops/snapshot?project={PRJ_A}", headers={"authorization": f"Bearer {ADMIN_TOKEN}"})
        self.assertEqual(snap.status_code, 200)
        self.assertEqual(snap.json()["runTotal"], 1)

        disp_payload = {
            "tenant_id": "ten_alpha",
            "project_id": PRJ_A,
            "workspace_slug": "alpha",
            "schedule_id": "sch_daily",
            "template_id": "nightly-audit",
            "occurrence_key": "sch_daily:2026-12-24T12:00",
            "prompt": "run nightly audit",
        }
        d1 = self.client.post(
            "/v1/temporal/schedules/dispatch",
            json=disp_payload,
            headers={"authorization": f"Bearer {ADMIN_TOKEN}"},
        )
        self.assertEqual(d1.status_code, 200, d1.text)
        self.assertFalse(d1.json()["deduplicated"])
        d2 = self.client.post(
            "/v1/temporal/schedules/dispatch",
            json=disp_payload,
            headers={"authorization": f"Bearer {ADMIN_TOKEN}"},
        )
        self.assertEqual(d2.status_code, 200)
        self.assertTrue(d2.json()["deduplicated"])
        wf = self.client.get(
            f"/v1/workflows/{d1.json()['workflowId']}?project={PRJ_A}",
            headers={"authorization": f"Bearer {self.token_a}"},
        )
        self.assertEqual(wf.status_code, 200)
        self.assertEqual(wf.json()["run"]["temporalWorkflowId"], d1.json()["workflowId"])

    def test_postgres_hub_bus_schema_statement_present(self) -> None:
        from kxmd_control.registry import install

        stmts: list[str] = []

        class _FakeConn:
            def execute(self, sql: str) -> None:
                stmts.append(sql)

            def commit(self) -> None:
                return None

        install(_FakeConn())  # type: ignore[arg-type]
        joined = "\n".join(stmts)
        for tbl in (
            "hub_project_tokens",
            "hub_agents",
            "hub_messages",
            "hub_fencing",
            "hub_leases",
            "hub_workflows",
            "hub_journal",
            "hub_context_items",
        ):
            self.assertIn(f"kxmd_registry.{tbl}", joined)


if __name__ == "__main__":
    unittest.main()
