"""Offline unit tests for `kxmd_v2` unified PostgreSQL state schema and stores."""

from __future__ import annotations

import json
import unittest
from datetime import datetime, timedelta, timezone

from kxmd_control.unified_state import (
    EDGE_NOTIFY_CHANNEL,
    RLS_TABLES,
    UNIFIED_STATE_DDL,
    InMemoryUnifiedStateStore,
    LeaseConflictError,
    PostgresUnifiedStateStore,
    TenantIntegrityError,
    pgvector_ddl,
    tenant_scoped_cursor,
    validate_org_id,
)


class _FakeClock:
    def __init__(self, start: datetime | None = None) -> None:
        self.now = start or datetime(2026, 12, 25, 0, 0, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, seconds: int) -> None:
        self.now = self.now + timedelta(seconds=seconds)


class _FakeCursor:
    def __init__(self, executed: list[str], rows: list[tuple] | None = None) -> None:
        self.executed = executed
        self._rows = list(rows or [])
        self.rowcount = 1

    def __enter__(self) -> _FakeCursor:
        return self

    def __exit__(self, *args: object) -> None:
        return None

    def execute(self, query: object, params: object = None) -> None:
        if hasattr(query, "as_string"):
            rendered = query.as_string(None)
        else:
            rendered = str(query)
        self.executed.append(rendered)

    def fetchone(self) -> tuple | None:
        return self._rows.pop(0) if self._rows else None

    def fetchall(self) -> list[tuple]:
        out = list(self._rows)
        self._rows.clear()
        return out


class _FakeConnection:
    def __init__(self, rows: list[tuple] | None = None) -> None:
        self.executed: list[str] = []
        self.committed = False
        self._rows = rows or []

    def __enter__(self) -> _FakeConnection:
        return self

    def __exit__(self, *args: object) -> None:
        return None

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self.executed, self._rows)

    def commit(self) -> None:
        self.committed = True


class UnifiedStateDdlTest(unittest.TestCase):
    def test_ddl_contains_all_tables_fks_rls_fts_and_notify_trigger(self) -> None:
        ddl = UNIFIED_STATE_DDL
        self.assertIn("CREATE SCHEMA IF NOT EXISTS kxmd_v2", ddl)
        for table in (
            "plans",
            "organizations",
            "users",
            "organization_memberships",
            "workspaces",
            "workspace_grants",
            "bots",
            "bot_leases",
            "cortex_documents",
            "billing_subscriptions",
            "edge_routes",
        ):
            self.assertIn(f"CREATE TABLE IF NOT EXISTS kxmd_v2.{table}", ddl)
        # REV-015 composite tenant FKs.
        self.assertIn("FOREIGN KEY (slug, org_id)", ddl)
        self.assertIn("FOREIGN KEY (org_id, username)", ddl)
        self.assertIn("ON DELETE SET NULL (bot_id)", ddl)
        # Workspace /32 IP, ro_base_version, cow_volume, sleeping state.
        self.assertIn("masklen(p2p_ip) = 32", ddl)
        self.assertIn("ro_base_version", ddl)
        self.assertIn("cow_volume", ddl)
        self.assertIn("'sleeping'", ddl)
        # FTS generated column + GIN index.
        self.assertIn("tsvector GENERATED ALWAYS AS", ddl)
        self.assertIn("USING GIN (search_tsv)", ddl)
        # LISTEN/NOTIFY trigger.
        self.assertIn("pg_notify(", ddl)
        self.assertIn("'kxmd_edge_routes'", ddl)
        self.assertIn("json_build_object", ddl)
        self.assertIn("CREATE TRIGGER trg_edge_routes_notify", ddl)
        # RLS forced on every tenant-scoped table.
        for table in RLS_TABLES:
            self.assertIn(f"ALTER TABLE kxmd_v2.{table} ENABLE ROW LEVEL SECURITY", ddl)
            self.assertIn(f"ALTER TABLE kxmd_v2.{table} FORCE ROW LEVEL SECURITY", ddl)
            self.assertIn(f"ON kxmd_v2.{table}", ddl)
        self.assertIn("current_setting('app.org_id', true)", ddl)

    def test_pgvector_ddl_helper(self) -> None:
        stmts = pgvector_ddl(768)
        self.assertEqual(len(stmts), 3)
        self.assertIn("CREATE EXTENSION IF NOT EXISTS vector", stmts[0])
        self.assertIn("vector(768)", stmts[1])
        self.assertIn("hnsw", stmts[2])
        with self.assertRaises(ValueError):
            pgvector_ddl(0)
        with self.assertRaises(ValueError):
            pgvector_ddl(99999)

    def test_tenant_scoped_cursor_validates_and_sets_local_org(self) -> None:
        conn = _FakeConnection()
        with tenant_scoped_cursor(conn, "org_acme-1") as cur:
            cur.execute("SELECT * FROM kxmd_v2.workspaces")
        self.assertEqual(conn.executed[0], "SET LOCAL app.org_id = 'org_acme-1'")
        self.assertEqual(conn.executed[1], "SELECT * FROM kxmd_v2.workspaces")

        for bad in ("", "org; DROP TABLE users;--", "org'bad", "a b", "../etc"):
            with self.assertRaises(ValueError):
                validate_org_id(bad)
            with self.assertRaises(ValueError):
                with tenant_scoped_cursor(conn, bad):
                    pass

    def test_postgres_store_scopes_queries_with_rls_context(self) -> None:
        now = datetime(2026, 12, 25, 0, 0, tzinfo=timezone.utc)
        conn = _FakeConnection(
            rows=[
                (
                    "alpha",
                    "org_alpha",
                    "alice",
                    "prj_1",
                    "10.94.0.10/32",
                    "v2026.12",
                    "cow-alpha",
                    "running",
                    "201",
                    now,
                    now,
                )
            ]
        )
        store = PostgresUnifiedStateStore(lambda: conn)
        ws = store.get_workspace("org_alpha", "alpha")
        self.assertIsNotNone(ws)
        assert ws is not None
        self.assertEqual(ws["p2p_ip"], "10.94.0.10/32")
        self.assertEqual(conn.executed[0], "SET LOCAL app.org_id = 'org_alpha'")
        self.assertIn("FROM kxmd_v2.workspaces", conn.executed[1])


class InMemoryUnifiedStateStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = _FakeClock()
        self.events: list[tuple[str, str]] = []
        self.store = InMemoryUnifiedStateStore(
            now=self.clock,
            notify_listener=lambda ch, payload: self.events.append((ch, payload)),
        )
        self.store.create_organization("org_alpha", slug="alpha-org", name="Alpha", kind="team", created_by="alice")
        self.store.create_organization("org_beta", slug="beta-org", name="Beta", kind="team", created_by="bob")
        self.store.upsert_user("alice", display_name="Alice", plan_id="pro")
        self.store.upsert_user("bob", display_name="Bob", plan_id="free")
        self.store.upsert_membership("org_alpha", username="alice", role="owner", invited_by="alice")
        self.store.upsert_membership("org_beta", username="bob", role="owner", invited_by="bob")
        self.ws_a = self.store.upsert_workspace(
            "org_alpha",
            slug="ws-alpha",
            owner_username="alice",
            project_id="prj_a",
            p2p_ip="10.94.0.10/32",
            ro_base_version="golden-2026-12",
            cow_volume="btrfs:snap/ws-alpha",
            state="sleeping",
            vmid="201",
        )
        self.ws_b = self.store.upsert_workspace(
            "org_beta",
            slug="ws-beta",
            owner_username="bob",
            project_id="prj_b",
            p2p_ip="10.94.0.11",
            ro_base_version="golden-2026-12",
            cow_volume="btrfs:snap/ws-beta",
            state="running",
            vmid="202",
        )

    def test_composite_tenant_fk_and_rls_isolation(self) -> None:
        # Cross-org workspace grant rejected (bob is not in org_alpha).
        with self.assertRaises(TenantIntegrityError):
            self.store.upsert_workspace_grant("org_alpha", slug="ws-alpha", username="bob", role="operator", granted_by="alice")
        # Cross-org workspace target rejected (ws-beta belongs to org_beta).
        with self.assertRaises(TenantIntegrityError):
            self.store.upsert_workspace_grant("org_alpha", slug="ws-beta", username="alice", role="viewer", granted_by="alice")
        # Valid same-org grant succeeds.
        grant = self.store.upsert_workspace_grant("org_alpha", slug="ws-alpha", username="alice", role="admin", granted_by="alice")
        self.assertEqual(grant["org_id"], "org_alpha")

        # Cross-org bot, lease, cortex doc, and edge route rejected.
        with self.assertRaises(TenantIntegrityError):
            self.store.upsert_bot("org_alpha", bot_id="bot_cross", display_name="Cross", slug="ws-beta")
        with self.assertRaises(TenantIntegrityError):
            self.store.acquire_bot_lease("org_alpha", slug="ws-beta", resource="browser", holder_id="h1")
        with self.assertRaises(TenantIntegrityError):
            self.store.put_cortex_document("org_alpha", doc_id="doc_cross", kind="wiki", title="Bad", content="x", slug="ws-beta")
        with self.assertRaises(TenantIntegrityError):
            self.store.upsert_edge_route("org_alpha", slug="ws-beta", upstream_ip="10.94.0.11/32", upstream_port=8080, state="running")

        # RLS read isolation.
        self.assertIsNone(self.store.get_workspace("org_alpha", "ws-beta"))
        self.assertEqual([w["slug"] for w in self.store.list_workspaces("org_alpha")], ["ws-alpha"])
        self.assertEqual([w["slug"] for w in self.store.list_workspaces("org_beta")], ["ws-beta"])

        # /32 normalization and invalid CIDR rejection.
        self.assertEqual(self.ws_b["p2p_ip"], "10.94.0.11/32")
        with self.assertRaises(TenantIntegrityError):
            self.store.upsert_workspace("org_alpha", slug="ws-bad", owner_username="alice", p2p_ip="10.94.0.0/24")

    def test_bots_leases_cortex_fts_billing_and_edge_notifications(self) -> None:
        # Account bot without workspace slug is allowed.
        acct_bot = self.store.upsert_bot("org_alpha", bot_id="bot_acct", display_name="Drew", principal_kind="account_bot")
        self.assertIsNone(acct_bot["slug"])
        ws_bot = self.store.upsert_bot(
            "org_alpha",
            bot_id="bot_ws",
            display_name="Helper",
            slug="ws-alpha",
            capabilities=["tasks:execute"],
        )
        self.assertEqual([b["bot_id"] for b in self.store.list_bots("org_alpha")], ["bot_acct", "bot_ws"])
        # Cross-org bot referenced by lease is rejected.
        self.store.upsert_bot("org_beta", bot_id="bot_beta", display_name="BetaBot", slug="ws-beta")
        with self.assertRaises(TenantIntegrityError):
            self.store.acquire_bot_lease("org_alpha", slug="ws-alpha", resource="r1", holder_id="h1", bot_id="bot_beta")

        # Fenced leases prevent takeover until expiry and increment token monotonically.
        l1 = self.store.acquire_bot_lease("org_alpha", slug="ws-alpha", resource="browser", holder_id="h1", bot_id=ws_bot["bot_id"], ttl_seconds=60)
        self.assertEqual(l1["fencing_token"], 1)
        with self.assertRaises(LeaseConflictError):
            self.store.acquire_bot_lease("org_alpha", slug="ws-alpha", resource="browser", holder_id="h2", ttl_seconds=60)
        self.clock.advance(61)
        l2 = self.store.acquire_bot_lease("org_alpha", slug="ws-alpha", resource="browser", holder_id="h2", ttl_seconds=60)
        self.assertEqual(l2["fencing_token"], 2)

        # Cortex documents FTS search is tenant-isolated.
        self.store.put_cortex_document(
            "org_alpha",
            doc_id="doc_a1",
            slug="ws-alpha",
            kind="wiki",
            title="Firecracker CoW Overlay",
            content="Read-only golden root with btrfs snapshot overlay.",
        )
        self.store.put_cortex_document(
            "org_beta",
            doc_id="doc_b1",
            slug="ws-beta",
            kind="wiki",
            title="Firecracker Secret Note",
            content="Beta tenant private overlay note.",
        )
        alpha_hits = self.store.search_cortex_documents("org_alpha", "firecracker overlay")
        self.assertEqual([d["doc_id"] for d in alpha_hits], ["doc_a1"])
        beta_hits = self.store.search_cortex_documents("org_beta", "firecracker overlay")
        self.assertEqual([d["doc_id"] for d in beta_hits], ["doc_b1"])

        # Billing subscriptions are tenant-isolated.
        self.store.upsert_billing_subscription(
            "org_alpha",
            subscription_id="sub_a",
            plan_id="pro",
            status="active",
            budget_usd_limit=50.0,
        )
        self.assertEqual(self.store.get_billing_subscription("org_alpha")["plan_id"], "pro")
        self.assertIsNone(self.store.get_billing_subscription("org_beta"))

        # Edge route upsert/update/delete emits kxmd_edge_routes JSON payloads.
        self.store.upsert_edge_route(
            "org_alpha",
            slug="ws-alpha",
            upstream_ip="10.94.0.10/32",
            upstream_port=8080,
            custom_domain="alpha.example.test",
            state="sleeping",
        )
        self.store.upsert_edge_route(
            "org_alpha",
            slug="ws-alpha",
            upstream_ip="10.94.0.10/32",
            upstream_port=8080,
            custom_domain="alpha.example.test",
            state="running",
        )
        with self.assertRaises(TenantIntegrityError):
            self.store.upsert_edge_route("org_beta", slug="ws-beta", custom_domain="alpha.example.test", state="running")
        with self.assertRaises(TenantIntegrityError):
            self.store.upsert_edge_route("org_alpha", slug="ws-alpha", upstream_port=70000, state="running")
        self.assertTrue(self.store.delete_edge_route("org_alpha", "ws-alpha"))
        self.assertFalse(self.store.delete_edge_route("org_alpha", "ws-alpha"))

        drained = self.store.drain_edge_notifications()
        self.assertEqual(len(drained), 3)
        self.assertEqual(len(self.events), 3)
        parsed = [json.loads(payload) for ch, payload in drained if ch == EDGE_NOTIFY_CHANNEL]
        self.assertEqual([p["op"] for p in parsed], ["INSERT", "UPDATE", "DELETE"])
        self.assertEqual([p["state"] for p in parsed], ["sleeping", "running", "deleted"])
        self.assertEqual(parsed[0]["org_id"], "org_alpha")
        self.assertEqual(parsed[0]["slug"], "ws-alpha")
        self.assertEqual(parsed[0]["upstream_ip"], "10.94.0.10")


if __name__ == "__main__":
    unittest.main()
