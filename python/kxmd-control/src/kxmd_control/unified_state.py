"""Unified PostgreSQL 17 control-plane state schema (`kxmd_v2`) and stores.

Consolidates legacy fragmented control-plane JSON and SQLite stores
(`tenants.json`, `plans.json`, `registry.json`, `org-rbac.sqlite3`,
`bot-control.sqlite3`, `tenant-brain.sqlite3`) into a single tenant-isolated
PostgreSQL 17 schema while leaving local/guest `.kxmd/` offline state on SQLite.

Key invariants:
- REV-015 composite tenant foreign keys (`FOREIGN KEY (slug, org_id) REFERENCES ...`
  and `FOREIGN KEY (org_id, username) REFERENCES ...`).
- PostgreSQL Row-Level Security (`ENABLE ROW LEVEL SECURITY`,
  `FORCE ROW LEVEL SECURITY`) keyed on `current_setting('app.org_id', true)`.
- `tenant_scoped_cursor(conn, org_id)` validates `org_id` strictly and executes
  `SET LOCAL app.org_id = ...` inside the transaction scope.
- `kxmd_v2.edge_routes` trigger emits `pg_notify('kxmd_edge_routes', ...)` so
  dynamic edge routers update in O(1) memory with zero proxy reloads.
- `InMemoryUnifiedStateStore` mirrors composite-FK, CHECK, RLS, fencing, FTS,
  and notification contracts with zero TCP sockets for deterministic unit tests.
"""

from __future__ import annotations

import ipaddress
import json
import re
import threading
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol

import psycopg
from psycopg import sql

SCHEMA_NAME = "kxmd_v2"
EDGE_NOTIFY_CHANNEL = "kxmd_edge_routes"

ORG_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
ORG_SLUG_RE = re.compile(r"^[a-z][a-z0-9-]{1,30}[a-z0-9]$")
USERNAME_RE = re.compile(r"^[a-z][a-z0-9._-]{0,31}$")
WS_SLUG_RE = re.compile(r"^[a-z][a-z0-9-]{0,31}$")

ORG_KINDS = ("personal", "team")
ORG_ROLES = ("owner", "admin", "developer", "viewer")
GRANT_ROLES = ("admin", "operator", "viewer")
WORKSPACE_STATES = ("provisioning", "running", "sleeping", "stopped", "destroying", "deleted")
BOT_PRINCIPAL_KINDS = ("workspace_bot", "account_bot", "worker")
CORTEX_KINDS = (
    "wiki",
    "raw_source",
    "declarative_memory",
    "procedural_skill",
    "brain_item",
    "log_entry",
)
SUBSCRIPTION_STATUSES = ("trialing", "active", "past_due", "canceled", "incomplete", "free")


class UnifiedStateError(Exception):
    """Base error for unified control-plane state violations."""

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        super().__init__(message)


class TenantIntegrityError(UnifiedStateError):
    """Raised on composite tenant FK, RLS, or schema constraint violations."""


class LeaseConflictError(UnifiedStateError):
    """Raised when a bot lease is actively held by another holder."""


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def validate_org_id(org_id: str) -> str:
    value = str(org_id or "").strip()
    if not ORG_ID_RE.fullmatch(value):
        raise ValueError(f"invalid org_id: {org_id!r}")
    return value


def _validate_ipv4_host(value: str | None, field: str) -> str | None:
    if value is None or str(value).strip() == "":
        return None
    raw = str(value).strip()
    try:
        iface = ipaddress.ip_interface(raw)
    except ValueError as exc:
        raise TenantIntegrityError("invalid_ip", f"{field} must be a valid IPv4 host or /32 address") from exc
    if not isinstance(iface.ip, ipaddress.IPv4Address):
        raise TenantIntegrityError("invalid_ip", f"{field} must be IPv4")
    if "/" in raw and iface.network.prefixlen != 32:
        raise TenantIntegrityError("invalid_ip", f"{field} must be a /32 host route")
    return f"{iface.ip}/32"


UNIFIED_STATE_STATEMENTS: tuple[str, ...] = (
    f"CREATE SCHEMA IF NOT EXISTS {SCHEMA_NAME}",
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.plans (
      plan_id text PRIMARY KEY,
      title text NOT NULL,
      price_month numeric(10, 2) NOT NULL DEFAULT 0,
      cpu integer NOT NULL CHECK (cpu > 0),
      memory_mib integer NOT NULL CHECK (memory_mib > 0),
      hosts integer NOT NULL CHECK (hosts > 0),
      pool_cpu integer NOT NULL CHECK (pool_cpu > 0),
      pool_memory_mib integer NOT NULL CHECK (pool_memory_mib > 0),
      disk_gib integer NOT NULL CHECK (disk_gib > 0),
      transfer_gib integer NOT NULL CHECK (transfer_gib > 0),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.organizations (
      id text PRIMARY KEY,
      slug text UNIQUE NOT NULL,
      name text NOT NULL CHECK (length(name) > 0),
      kind text NOT NULL CHECK (kind IN ('personal', 'team')),
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.users (
      username text PRIMARY KEY,
      email text NOT NULL DEFAULT '',
      display_name text NOT NULL DEFAULT '',
      plan_id text NOT NULL DEFAULT 'free',
      is_platform_admin boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.organization_memberships (
      org_id text NOT NULL REFERENCES kxmd_v2.organizations (id) ON DELETE CASCADE,
      username text NOT NULL REFERENCES kxmd_v2.users (username) ON DELETE CASCADE,
      role text NOT NULL CHECK (role IN ('owner', 'admin', 'developer', 'viewer')),
      invited_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (org_id, username)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.workspaces (
      slug text PRIMARY KEY,
      org_id text NOT NULL REFERENCES kxmd_v2.organizations (id) ON DELETE CASCADE,
      owner_username text NOT NULL,
      project_id text,
      p2p_ip inet CHECK (p2p_ip IS NULL OR (family(p2p_ip) = 4 AND masklen(p2p_ip) = 32)),
      ro_base_version text,
      cow_volume text,
      state text NOT NULL DEFAULT 'provisioning'
        CHECK (state IN ('provisioning', 'running', 'sleeping', 'stopped', 'destroying', 'deleted')),
      vmid text,
      last_active_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (slug, org_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.workspace_grants (
      org_id text NOT NULL,
      slug text NOT NULL,
      username text NOT NULL,
      role text NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
      granted_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (slug, username),
      FOREIGN KEY (slug, org_id)
        REFERENCES kxmd_v2.workspaces (slug, org_id) ON DELETE CASCADE,
      FOREIGN KEY (org_id, username)
        REFERENCES kxmd_v2.organization_memberships (org_id, username) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.bots (
      bot_id text PRIMARY KEY,
      org_id text NOT NULL REFERENCES kxmd_v2.organizations (id) ON DELETE CASCADE,
      slug text,
      display_name text NOT NULL CHECK (length(display_name) > 0),
      principal_kind text NOT NULL DEFAULT 'workspace_bot'
        CHECK (principal_kind IN ('workspace_bot', 'account_bot', 'worker')),
      scope_mode text NOT NULL DEFAULT 'project',
      capabilities_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      grant_version integer NOT NULL DEFAULT 1 CHECK (grant_version >= 1),
      active boolean NOT NULL DEFAULT true,
      state text NOT NULL DEFAULT 'active',
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (bot_id, org_id),
      FOREIGN KEY (slug, org_id)
        REFERENCES kxmd_v2.workspaces (slug, org_id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.bot_leases (
      lease_id text PRIMARY KEY,
      org_id text NOT NULL,
      slug text NOT NULL,
      bot_id text,
      resource text NOT NULL,
      holder_id text NOT NULL,
      fencing_token bigint NOT NULL CHECK (fencing_token >= 1),
      controller text NOT NULL DEFAULT 'bot',
      state text NOT NULL DEFAULT 'active',
      expires_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (org_id, slug, resource),
      FOREIGN KEY (slug, org_id)
        REFERENCES kxmd_v2.workspaces (slug, org_id) ON DELETE CASCADE,
      FOREIGN KEY (bot_id, org_id)
        REFERENCES kxmd_v2.bots (bot_id, org_id) ON DELETE SET NULL (bot_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.cortex_documents (
      doc_id text PRIMARY KEY,
      org_id text NOT NULL REFERENCES kxmd_v2.organizations (id) ON DELETE CASCADE,
      slug text,
      kind text NOT NULL CHECK (kind IN ('wiki', 'raw_source', 'declarative_memory', 'procedural_skill', 'brain_item', 'log_entry')),
      title text NOT NULL,
      content text NOT NULL,
      provenance text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'active',
      search_tsv tsvector GENERATED ALWAYS AS (
        to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, ''))
      ) STORED,
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (slug, org_id)
        REFERENCES kxmd_v2.workspaces (slug, org_id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.billing_subscriptions (
      subscription_id text PRIMARY KEY,
      org_id text NOT NULL REFERENCES kxmd_v2.organizations (id) ON DELETE CASCADE,
      plan_id text NOT NULL,
      status text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled', 'incomplete', 'free')),
      provider text NOT NULL DEFAULT 'stripe',
      external_customer_ref text,
      external_subscription_ref text,
      budget_usd_limit numeric(12, 4),
      period_start timestamptz,
      period_end timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (org_id, provider)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS kxmd_v2.edge_routes (
      slug text PRIMARY KEY,
      org_id text NOT NULL,
      custom_domain text UNIQUE,
      upstream_ip inet CHECK (upstream_ip IS NULL OR (family(upstream_ip) = 4 AND masklen(upstream_ip) = 32)),
      upstream_port integer CHECK (upstream_port IS NULL OR (upstream_port >= 1 AND upstream_port <= 65535)),
      preview_host text,
      state text NOT NULL DEFAULT 'provisioning'
        CHECK (state IN ('provisioning', 'running', 'sleeping', 'stopped', 'destroying', 'deleted')),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (slug, org_id)
        REFERENCES kxmd_v2.workspaces (slug, org_id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_kxmd_v2_org_members_user ON kxmd_v2.organization_memberships (username)",
    "CREATE INDEX IF NOT EXISTS idx_kxmd_v2_workspaces_org ON kxmd_v2.workspaces (org_id)",
    "CREATE INDEX IF NOT EXISTS idx_kxmd_v2_ws_grants_org_user ON kxmd_v2.workspace_grants (org_id, username)",
    "CREATE INDEX IF NOT EXISTS idx_kxmd_v2_bots_org_slug ON kxmd_v2.bots (org_id, slug)",
    "CREATE INDEX IF NOT EXISTS idx_kxmd_v2_bot_leases_org_slug ON kxmd_v2.bot_leases (org_id, slug)",
    "CREATE INDEX IF NOT EXISTS idx_kxmd_v2_cortex_documents_org_slug ON kxmd_v2.cortex_documents (org_id, slug)",
    "CREATE INDEX IF NOT EXISTS idx_kxmd_v2_cortex_documents_tsv ON kxmd_v2.cortex_documents USING GIN (search_tsv)",
    "CREATE INDEX IF NOT EXISTS idx_kxmd_v2_edge_routes_org ON kxmd_v2.edge_routes (org_id)",
    """
    CREATE OR REPLACE FUNCTION kxmd_v2.notify_edge_route_change()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        PERFORM pg_notify(
          'kxmd_edge_routes',
          json_build_object(
            'op', TG_OP,
            'slug', OLD.slug,
            'org_id', OLD.org_id,
            'state', 'deleted'
          )::text
        );
        RETURN OLD;
      END IF;
      PERFORM pg_notify(
        'kxmd_edge_routes',
        json_build_object(
          'slug', NEW.slug,
          'org_id', NEW.org_id,
          'state', NEW.state,
          'op', TG_OP,
          'upstream_ip', CASE WHEN NEW.upstream_ip IS NULL THEN NULL ELSE host(NEW.upstream_ip) END,
          'upstream_port', NEW.upstream_port,
          'custom_domain', NEW.custom_domain
        )::text
      );
      RETURN NEW;
    END;
    $$
    """,
    "DROP TRIGGER IF EXISTS trg_edge_routes_notify ON kxmd_v2.edge_routes",
    """
    CREATE TRIGGER trg_edge_routes_notify
      AFTER INSERT OR UPDATE OR DELETE ON kxmd_v2.edge_routes
      FOR EACH ROW
      EXECUTE FUNCTION kxmd_v2.notify_edge_route_change()
    """,
    # Row-Level Security (RLS) on every tenant-scoped table.
    "ALTER TABLE kxmd_v2.organizations ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.organizations FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_organizations_tenant ON kxmd_v2.organizations",
    "CREATE POLICY rls_organizations_tenant ON kxmd_v2.organizations USING (id = current_setting('app.org_id', true)) WITH CHECK (id = current_setting('app.org_id', true))",
    "ALTER TABLE kxmd_v2.organization_memberships ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.organization_memberships FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_organization_memberships_tenant ON kxmd_v2.organization_memberships",
    "CREATE POLICY rls_organization_memberships_tenant ON kxmd_v2.organization_memberships USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true))",
    "ALTER TABLE kxmd_v2.workspaces ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.workspaces FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_workspaces_tenant ON kxmd_v2.workspaces",
    "CREATE POLICY rls_workspaces_tenant ON kxmd_v2.workspaces USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true))",
    "ALTER TABLE kxmd_v2.workspace_grants ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.workspace_grants FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_workspace_grants_tenant ON kxmd_v2.workspace_grants",
    "CREATE POLICY rls_workspace_grants_tenant ON kxmd_v2.workspace_grants USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true))",
    "ALTER TABLE kxmd_v2.bots ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.bots FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_bots_tenant ON kxmd_v2.bots",
    "CREATE POLICY rls_bots_tenant ON kxmd_v2.bots USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true))",
    "ALTER TABLE kxmd_v2.bot_leases ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.bot_leases FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_bot_leases_tenant ON kxmd_v2.bot_leases",
    "CREATE POLICY rls_bot_leases_tenant ON kxmd_v2.bot_leases USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true))",
    "ALTER TABLE kxmd_v2.cortex_documents ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.cortex_documents FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_cortex_documents_tenant ON kxmd_v2.cortex_documents",
    "CREATE POLICY rls_cortex_documents_tenant ON kxmd_v2.cortex_documents USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true))",
    "ALTER TABLE kxmd_v2.billing_subscriptions ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.billing_subscriptions FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_billing_subscriptions_tenant ON kxmd_v2.billing_subscriptions",
    "CREATE POLICY rls_billing_subscriptions_tenant ON kxmd_v2.billing_subscriptions USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true))",
    "ALTER TABLE kxmd_v2.edge_routes ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE kxmd_v2.edge_routes FORCE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS rls_edge_routes_tenant ON kxmd_v2.edge_routes",
    "CREATE POLICY rls_edge_routes_tenant ON kxmd_v2.edge_routes USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true))",
)

UNIFIED_STATE_DDL: str = ";\n\n".join(stmt.strip() for stmt in UNIFIED_STATE_STATEMENTS) + ";\n"

RLS_TABLES: tuple[str, ...] = (
    "organizations",
    "organization_memberships",
    "workspaces",
    "workspace_grants",
    "bots",
    "bot_leases",
    "cortex_documents",
    "billing_subscriptions",
    "edge_routes",
)


def pgvector_ddl(dimensions: int = 1536) -> tuple[str, ...]:
    """Return optional idempotent DDL statements enabling pgvector on `cortex_documents`."""
    if not isinstance(dimensions, int) or isinstance(dimensions, bool) or not (1 <= dimensions <= 4096):
        raise ValueError("dimensions must be an integer between 1 and 4096")
    return (
        "CREATE EXTENSION IF NOT EXISTS vector",
        f"ALTER TABLE {SCHEMA_NAME}.cortex_documents ADD COLUMN IF NOT EXISTS embedding vector({dimensions})",
        (
            f"CREATE INDEX IF NOT EXISTS idx_kxmd_v2_cortex_documents_embedding "
            f"ON {SCHEMA_NAME}.cortex_documents USING hnsw (embedding vector_cosine_ops)"
        ),
    )


def has_pgvector(connection: Any) -> bool:
    """Return True when the connected PostgreSQL server exposes the `vector` extension."""
    with connection.cursor() as cur:
        cur.execute("SELECT 1 FROM pg_available_extensions WHERE name = 'vector'")
        return cur.fetchone() is not None


def install_unified_state(connection: Any, *, enable_pgvector: bool = False, dimensions: int = 1536) -> bool:
    """Idempotently install the `kxmd_v2` schema, triggers, indexes, and RLS policies.

    Returns True if optional pgvector DDL was also applied.
    """
    with connection.cursor() as cur:
        for statement in UNIFIED_STATE_STATEMENTS:
            cur.execute(statement)
    vector_enabled = False
    if enable_pgvector and has_pgvector(connection):
        with connection.cursor() as cur:
            for statement in pgvector_ddl(dimensions):
                cur.execute(statement)
        vector_enabled = True
    connection.commit()
    return vector_enabled


@contextmanager
def tenant_scoped_cursor(conn: Any, org_id: str) -> Iterator[Any]:
    """Yield a cursor with transaction-local `app.org_id` set for PostgreSQL RLS.

    Uses `SET LOCAL app.org_id = <literal>` with strict regex validation and
    `psycopg.sql.Literal` so the setting is automatically cleared at COMMIT/ROLLBACK
    and safe for transaction-mode connection poolers (PgBouncer).
    """
    safe_org = validate_org_id(org_id)
    with conn.cursor() as cur:
        cur.execute(sql.SQL("SET LOCAL app.org_id = {}").format(sql.Literal(safe_org)))
        yield cur


class UnifiedStateStore(Protocol):
    def create_organization(
        self,
        org_id: str,
        *,
        slug: str,
        name: str,
        kind: str = "team",
        created_by: str,
    ) -> dict[str, Any]: ...

    def upsert_user(
        self,
        username: str,
        *,
        email: str = "",
        display_name: str = "",
        plan_id: str = "free",
        is_platform_admin: bool = False,
    ) -> dict[str, Any]: ...

    def upsert_membership(
        self,
        org_id: str,
        *,
        username: str,
        role: str,
        invited_by: str,
    ) -> dict[str, Any]: ...

    def upsert_workspace(
        self,
        org_id: str,
        *,
        slug: str,
        owner_username: str,
        project_id: str | None = None,
        p2p_ip: str | None = None,
        ro_base_version: str | None = None,
        cow_volume: str | None = None,
        state: str = "provisioning",
        vmid: str | None = None,
    ) -> dict[str, Any]: ...

    def get_workspace(self, org_id: str, slug: str) -> dict[str, Any] | None: ...

    def list_workspaces(self, org_id: str) -> list[dict[str, Any]]: ...

    def upsert_workspace_grant(
        self,
        org_id: str,
        *,
        slug: str,
        username: str,
        role: str,
        granted_by: str,
    ) -> dict[str, Any]: ...

    def upsert_bot(
        self,
        org_id: str,
        *,
        bot_id: str,
        display_name: str,
        slug: str | None = None,
        principal_kind: str = "workspace_bot",
        scope_mode: str = "project",
        capabilities: Sequence[str] = (),
        grant_version: int = 1,
        active: bool = True,
        state: str = "active",
        metadata: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]: ...

    def list_bots(self, org_id: str, *, slug: str | None = None) -> list[dict[str, Any]]: ...

    def acquire_bot_lease(
        self,
        org_id: str,
        *,
        slug: str,
        resource: str,
        holder_id: str,
        bot_id: str | None = None,
        controller: str = "bot",
        ttl_seconds: int = 300,
    ) -> dict[str, Any]: ...

    def put_cortex_document(
        self,
        org_id: str,
        *,
        doc_id: str,
        kind: str,
        title: str,
        content: str,
        slug: str | None = None,
        provenance: str = "",
        status: str = "active",
        metadata: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]: ...

    def search_cortex_documents(
        self,
        org_id: str,
        query: str,
        *,
        slug: str | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]: ...

    def upsert_billing_subscription(
        self,
        org_id: str,
        *,
        subscription_id: str,
        plan_id: str,
        status: str,
        provider: str = "stripe",
        external_customer_ref: str | None = None,
        external_subscription_ref: str | None = None,
        budget_usd_limit: float | None = None,
    ) -> dict[str, Any]: ...

    def get_billing_subscription(self, org_id: str, *, provider: str = "stripe") -> dict[str, Any] | None: ...

    def upsert_edge_route(
        self,
        org_id: str,
        *,
        slug: str,
        upstream_ip: str | None = None,
        upstream_port: int | None = None,
        custom_domain: str | None = None,
        preview_host: str | None = None,
        state: str = "provisioning",
    ) -> dict[str, Any]: ...

    def get_edge_route(self, org_id: str, slug: str) -> dict[str, Any] | None: ...

    def delete_edge_route(self, org_id: str, slug: str) -> bool: ...


class InMemoryUnifiedStateStore:
    """Offline, zero-socket `UnifiedStateStore` enforcing composite FKs and RLS."""

    def __init__(
        self,
        *,
        now: Callable[[], datetime] | None = None,
        notify_listener: Callable[[str, str], None] | None = None,
    ) -> None:
        self._now = now or _utc_now
        self._notify_listener = notify_listener
        self._lock = threading.RLock()
        self._organizations: dict[str, dict[str, Any]] = {}
        self._users: dict[str, dict[str, Any]] = {}
        self._memberships: dict[tuple[str, str], dict[str, Any]] = {}
        self._workspaces: dict[str, dict[str, Any]] = {}
        self._workspace_grants: dict[tuple[str, str], dict[str, Any]] = {}
        self._bots: dict[str, dict[str, Any]] = {}
        self._bot_leases: dict[tuple[str, str, str], dict[str, Any]] = {}
        self._cortex_documents: dict[str, dict[str, Any]] = {}
        self._billing_subscriptions: dict[tuple[str, str], dict[str, Any]] = {}
        self._edge_routes: dict[str, dict[str, Any]] = {}
        self._notifications: list[tuple[str, str]] = []

    def _emit_edge_notify(self, payload: Mapping[str, Any]) -> None:
        encoded = json.dumps(dict(payload), sort_keys=True, separators=(",", ":"))
        self._notifications.append((EDGE_NOTIFY_CHANNEL, encoded))
        if self._notify_listener is not None:
            self._notify_listener(EDGE_NOTIFY_CHANNEL, encoded)

    def drain_edge_notifications(self) -> list[tuple[str, str]]:
        with self._lock:
            out = list(self._notifications)
            self._notifications.clear()
            return out

    def _require_org(self, org_id: str) -> str:
        safe_org = validate_org_id(org_id)
        if safe_org not in self._organizations:
            raise TenantIntegrityError("org_not_found", f"organization {safe_org!r} does not exist")
        return safe_org

    def _require_workspace_in_org(self, org_id: str, slug: str) -> dict[str, Any]:
        ws = self._workspaces.get(slug)
        if ws is None or ws["org_id"] != org_id:
            raise TenantIntegrityError(
                "composite_fk_violation",
                f"workspace ({slug!r}, {org_id!r}) violates composite tenant FK",
            )
        return ws

    def create_organization(
        self,
        org_id: str,
        *,
        slug: str,
        name: str,
        kind: str = "team",
        created_by: str,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)
        if kind not in ORG_KINDS:
            raise TenantIntegrityError("invalid_org_kind", f"unsupported org kind {kind!r}")
        if not name or not name.strip():
            raise TenantIntegrityError("invalid_org_name", "organization name is required")
        clean_slug = str(slug or "").strip().lower()
        if not clean_slug:
            raise TenantIntegrityError("invalid_org_slug", "organization slug is required")
        with self._lock:
            if safe_org in self._organizations:
                raise TenantIntegrityError("org_exists", f"organization {safe_org!r} already exists")
            for existing in self._organizations.values():
                if existing["slug"] == clean_slug:
                    raise TenantIntegrityError("org_slug_taken", f"organization slug {clean_slug!r} already exists")
            row = {
                "id": safe_org,
                "slug": clean_slug,
                "name": name.strip(),
                "kind": kind,
                "created_by": str(created_by).strip().lower(),
                "created_at": _iso(self._now()),
            }
            self._organizations[safe_org] = row
            return deepcopy(row)

    def upsert_user(
        self,
        username: str,
        *,
        email: str = "",
        display_name: str = "",
        plan_id: str = "free",
        is_platform_admin: bool = False,
    ) -> dict[str, Any]:
        clean_user = str(username or "").strip().lower()
        if not clean_user or not USERNAME_RE.fullmatch(clean_user):
            raise TenantIntegrityError("invalid_username", f"invalid username {username!r}")
        with self._lock:
            existing = self._users.get(clean_user)
            row = {
                "username": clean_user,
                "email": str(email or "").strip(),
                "display_name": str(display_name or "").strip(),
                "plan_id": str(plan_id or "free").strip(),
                "is_platform_admin": bool(is_platform_admin),
                "created_at": existing["created_at"] if existing else _iso(self._now()),
            }
            self._users[clean_user] = row
            return deepcopy(row)

    def upsert_membership(
        self,
        org_id: str,
        *,
        username: str,
        role: str,
        invited_by: str,
    ) -> dict[str, Any]:
        clean_user = str(username or "").strip().lower()
        if role not in ORG_ROLES:
            raise TenantIntegrityError("invalid_org_role", f"invalid organization role {role!r}")
        with self._lock:
            safe_org = self._require_org(org_id)
            if clean_user not in self._users:
                raise TenantIntegrityError("user_not_found", f"user {clean_user!r} does not exist")
            key = (safe_org, clean_user)
            existing = self._memberships.get(key)
            row = {
                "org_id": safe_org,
                "username": clean_user,
                "role": role,
                "invited_by": str(invited_by).strip().lower(),
                "created_at": existing["created_at"] if existing else _iso(self._now()),
            }
            self._memberships[key] = row
            return deepcopy(row)

    def upsert_workspace(
        self,
        org_id: str,
        *,
        slug: str,
        owner_username: str,
        project_id: str | None = None,
        p2p_ip: str | None = None,
        ro_base_version: str | None = None,
        cow_volume: str | None = None,
        state: str = "provisioning",
        vmid: str | None = None,
    ) -> dict[str, Any]:
        clean_slug = str(slug or "").strip().lower()
        if not WS_SLUG_RE.fullmatch(clean_slug):
            raise TenantIntegrityError("invalid_slug", f"invalid workspace slug {slug!r}")
        if state not in WORKSPACE_STATES:
            raise TenantIntegrityError("invalid_state", f"invalid workspace state {state!r}")
        norm_ip = _validate_ipv4_host(p2p_ip, "p2p_ip")
        with self._lock:
            safe_org = self._require_org(org_id)
            existing = self._workspaces.get(clean_slug)
            if existing is not None and existing["org_id"] != safe_org:
                raise TenantIntegrityError("rls_denied", f"workspace {clean_slug!r} belongs to another organization")
            now_iso = _iso(self._now())
            row = {
                "slug": clean_slug,
                "org_id": safe_org,
                "owner_username": str(owner_username).strip().lower(),
                "project_id": project_id,
                "p2p_ip": norm_ip,
                "ro_base_version": ro_base_version,
                "cow_volume": cow_volume,
                "state": state,
                "vmid": str(vmid) if vmid is not None else None,
                "last_active_at": now_iso if state == "running" else (existing["last_active_at"] if existing else None),
                "created_at": existing["created_at"] if existing else now_iso,
            }
            self._workspaces[clean_slug] = row
            return deepcopy(row)

    def get_workspace(self, org_id: str, slug: str) -> dict[str, Any] | None:
        safe_org = validate_org_id(org_id)
        clean_slug = str(slug or "").strip().lower()
        with self._lock:
            ws = self._workspaces.get(clean_slug)
            if ws is None or ws["org_id"] != safe_org:
                return None
            return deepcopy(ws)

    def list_workspaces(self, org_id: str) -> list[dict[str, Any]]:
        safe_org = validate_org_id(org_id)
        with self._lock:
            return [deepcopy(ws) for ws in sorted(self._workspaces.values(), key=lambda r: r["slug"]) if ws["org_id"] == safe_org]

    def upsert_workspace_grant(
        self,
        org_id: str,
        *,
        slug: str,
        username: str,
        role: str,
        granted_by: str,
    ) -> dict[str, Any]:
        clean_slug = str(slug or "").strip().lower()
        clean_user = str(username or "").strip().lower()
        if role not in GRANT_ROLES:
            raise TenantIntegrityError("invalid_grant_role", f"invalid grant role {role!r}")
        with self._lock:
            safe_org = self._require_org(org_id)
            self._require_workspace_in_org(safe_org, clean_slug)
            if (safe_org, clean_user) not in self._memberships:
                raise TenantIntegrityError(
                    "composite_fk_violation",
                    f"membership ({safe_org!r}, {clean_user!r}) violates composite tenant FK",
                )
            key = (clean_slug, clean_user)
            existing = self._workspace_grants.get(key)
            if existing is not None and existing["org_id"] != safe_org:
                raise TenantIntegrityError("rls_denied", "cannot overwrite grant in another organization")
            row = {
                "org_id": safe_org,
                "slug": clean_slug,
                "username": clean_user,
                "role": role,
                "granted_by": str(granted_by).strip().lower(),
                "created_at": existing["created_at"] if existing else _iso(self._now()),
            }
            self._workspace_grants[key] = row
            return deepcopy(row)

    def upsert_bot(
        self,
        org_id: str,
        *,
        bot_id: str,
        display_name: str,
        slug: str | None = None,
        principal_kind: str = "workspace_bot",
        scope_mode: str = "project",
        capabilities: Sequence[str] = (),
        grant_version: int = 1,
        active: bool = True,
        state: str = "active",
        metadata: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        clean_id = str(bot_id or "").strip()
        if not clean_id:
            raise TenantIntegrityError("invalid_bot_id", "bot_id is required")
        if principal_kind not in BOT_PRINCIPAL_KINDS:
            raise TenantIntegrityError("invalid_principal_kind", f"invalid principal_kind {principal_kind!r}")
        if not display_name or not display_name.strip():
            raise TenantIntegrityError("invalid_display_name", "display_name is required")
        if not isinstance(grant_version, int) or isinstance(grant_version, bool) or grant_version < 1:
            raise TenantIntegrityError("invalid_grant_version", "grant_version must be >= 1")
        clean_slug = str(slug).strip().lower() if slug else None
        with self._lock:
            safe_org = self._require_org(org_id)
            if clean_slug is not None:
                self._require_workspace_in_org(safe_org, clean_slug)
            existing = self._bots.get(clean_id)
            if existing is not None and existing["org_id"] != safe_org:
                raise TenantIntegrityError("rls_denied", f"bot {clean_id!r} belongs to another organization")
            row = {
                "bot_id": clean_id,
                "org_id": safe_org,
                "slug": clean_slug,
                "display_name": display_name.strip(),
                "principal_kind": principal_kind,
                "scope_mode": str(scope_mode or "project"),
                "capabilities": list(capabilities),
                "grant_version": grant_version,
                "active": bool(active),
                "state": str(state or "active"),
                "metadata": deepcopy(dict(metadata or {})),
                "created_at": existing["created_at"] if existing else _iso(self._now()),
            }
            self._bots[clean_id] = row
            return deepcopy(row)

    def list_bots(self, org_id: str, *, slug: str | None = None) -> list[dict[str, Any]]:
        safe_org = validate_org_id(org_id)
        clean_slug = str(slug).strip().lower() if slug else None
        with self._lock:
            return [
                deepcopy(bot)
                for bot in sorted(self._bots.values(), key=lambda r: r["bot_id"])
                if bot["org_id"] == safe_org and (clean_slug is None or bot["slug"] == clean_slug)
            ]

    def acquire_bot_lease(
        self,
        org_id: str,
        *,
        slug: str,
        resource: str,
        holder_id: str,
        bot_id: str | None = None,
        controller: str = "bot",
        ttl_seconds: int = 300,
    ) -> dict[str, Any]:
        clean_slug = str(slug or "").strip().lower()
        clean_resource = str(resource or "").strip()
        clean_holder = str(holder_id or "").strip()
        if not clean_resource or not clean_holder:
            raise TenantIntegrityError("invalid_lease", "resource and holder_id are required")
        with self._lock:
            safe_org = self._require_org(org_id)
            self._require_workspace_in_org(safe_org, clean_slug)
            if bot_id is not None:
                bot = self._bots.get(bot_id)
                if bot is None or bot["org_id"] != safe_org:
                    raise TenantIntegrityError(
                        "composite_fk_violation",
                        f"bot ({bot_id!r}, {safe_org!r}) violates composite tenant FK",
                    )
            now = self._now()
            key = (safe_org, clean_slug, clean_resource)
            existing = self._bot_leases.get(key)
            if existing is not None:
                exp = datetime.fromisoformat(existing["expires_at"].replace("Z", "+00:00"))
                if exp > now and existing["holder_id"] != clean_holder:
                    raise LeaseConflictError(
                        "lease_held",
                        f"resource {clean_resource!r} leased by {existing['holder_id']!r} until {existing['expires_at']}",
                    )
                fencing_token = int(existing["fencing_token"]) + 1
                lease_id = existing["lease_id"]
            else:
                fencing_token = 1
                lease_id = f"lease_{safe_org}_{clean_slug}_{clean_resource}"
            expires_at = now + timedelta(seconds=max(1, int(ttl_seconds)))
            row = {
                "lease_id": lease_id,
                "org_id": safe_org,
                "slug": clean_slug,
                "bot_id": bot_id,
                "resource": clean_resource,
                "holder_id": clean_holder,
                "fencing_token": fencing_token,
                "controller": str(controller or "bot"),
                "state": "active",
                "expires_at": _iso(expires_at),
                "updated_at": _iso(now),
            }
            self._bot_leases[key] = row
            return deepcopy(row)

    def put_cortex_document(
        self,
        org_id: str,
        *,
        doc_id: str,
        kind: str,
        title: str,
        content: str,
        slug: str | None = None,
        provenance: str = "",
        status: str = "active",
        metadata: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        clean_id = str(doc_id or "").strip()
        if not clean_id:
            raise TenantIntegrityError("invalid_doc_id", "doc_id is required")
        if kind not in CORTEX_KINDS:
            raise TenantIntegrityError("invalid_cortex_kind", f"invalid cortex kind {kind!r}")
        clean_slug = str(slug).strip().lower() if slug else None
        with self._lock:
            safe_org = self._require_org(org_id)
            if clean_slug is not None:
                self._require_workspace_in_org(safe_org, clean_slug)
            existing = self._cortex_documents.get(clean_id)
            if existing is not None and existing["org_id"] != safe_org:
                raise TenantIntegrityError("rls_denied", f"cortex document {clean_id!r} belongs to another organization")
            now_iso = _iso(self._now())
            row = {
                "doc_id": clean_id,
                "org_id": safe_org,
                "slug": clean_slug,
                "kind": kind,
                "title": str(title or ""),
                "content": str(content or ""),
                "provenance": str(provenance or ""),
                "status": str(status or "active"),
                "metadata": deepcopy(dict(metadata or {})),
                "created_at": existing["created_at"] if existing else now_iso,
                "updated_at": now_iso,
            }
            self._cortex_documents[clean_id] = row
            return deepcopy(row)

    def search_cortex_documents(
        self,
        org_id: str,
        query: str,
        *,
        slug: str | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        safe_org = validate_org_id(org_id)
        clean_slug = str(slug).strip().lower() if slug else None
        terms = [t for t in re.findall(r"[a-z0-9]+", str(query or "").lower()) if t]
        if not terms:
            return []
        with self._lock:
            matches: list[tuple[int, dict[str, Any]]] = []
            for doc in self._cortex_documents.values():
                if doc["org_id"] != safe_org:
                    continue
                if clean_slug is not None and doc["slug"] != clean_slug:
                    continue
                haystack = f"{doc['title']} {doc['content']}".lower()
                tokens = set(re.findall(r"[a-z0-9]+", haystack))
                if all(t in tokens for t in terms):
                    score = sum(haystack.count(t) for t in terms)
                    matches.append((score, doc))
            matches.sort(key=lambda pair: (-pair[0], pair[1]["doc_id"]))
            return [deepcopy(doc) for _, doc in matches[: max(1, int(limit))]]

    def upsert_billing_subscription(
        self,
        org_id: str,
        *,
        subscription_id: str,
        plan_id: str,
        status: str,
        provider: str = "stripe",
        external_customer_ref: str | None = None,
        external_subscription_ref: str | None = None,
        budget_usd_limit: float | None = None,
    ) -> dict[str, Any]:
        if status not in SUBSCRIPTION_STATUSES:
            raise TenantIntegrityError("invalid_subscription_status", f"invalid subscription status {status!r}")
        clean_provider = str(provider or "stripe").strip().lower()
        with self._lock:
            safe_org = self._require_org(org_id)
            row = {
                "subscription_id": str(subscription_id).strip(),
                "org_id": safe_org,
                "plan_id": str(plan_id).strip(),
                "status": status,
                "provider": clean_provider,
                "external_customer_ref": external_customer_ref,
                "external_subscription_ref": external_subscription_ref,
                "budget_usd_limit": float(budget_usd_limit) if budget_usd_limit is not None else None,
                "updated_at": _iso(self._now()),
            }
            self._billing_subscriptions[(safe_org, clean_provider)] = row
            return deepcopy(row)

    def get_billing_subscription(self, org_id: str, *, provider: str = "stripe") -> dict[str, Any] | None:
        safe_org = validate_org_id(org_id)
        clean_provider = str(provider or "stripe").strip().lower()
        with self._lock:
            row = self._billing_subscriptions.get((safe_org, clean_provider))
            return deepcopy(row) if row is not None else None

    def upsert_edge_route(
        self,
        org_id: str,
        *,
        slug: str,
        upstream_ip: str | None = None,
        upstream_port: int | None = None,
        custom_domain: str | None = None,
        preview_host: str | None = None,
        state: str = "provisioning",
    ) -> dict[str, Any]:
        clean_slug = str(slug or "").strip().lower()
        if state not in WORKSPACE_STATES:
            raise TenantIntegrityError("invalid_state", f"invalid edge route state {state!r}")
        if upstream_port is not None and not (1 <= int(upstream_port) <= 65535):
            raise TenantIntegrityError("invalid_port", "upstream_port must be between 1 and 65535")
        norm_ip = _validate_ipv4_host(upstream_ip, "upstream_ip")
        clean_domain = str(custom_domain).strip().lower() if custom_domain else None
        with self._lock:
            safe_org = self._require_org(org_id)
            self._require_workspace_in_org(safe_org, clean_slug)
            if clean_domain is not None:
                for other_slug, other in self._edge_routes.items():
                    if other_slug != clean_slug and other["custom_domain"] == clean_domain:
                        raise TenantIntegrityError("domain_taken", f"custom_domain {clean_domain!r} already assigned")
            existing = self._edge_routes.get(clean_slug)
            if existing is not None and existing["org_id"] != safe_org:
                raise TenantIntegrityError("rls_denied", f"edge route {clean_slug!r} belongs to another organization")
            op = "UPDATE" if existing is not None else "INSERT"
            row = {
                "slug": clean_slug,
                "org_id": safe_org,
                "custom_domain": clean_domain,
                "upstream_ip": norm_ip,
                "upstream_port": int(upstream_port) if upstream_port is not None else None,
                "preview_host": preview_host,
                "state": state,
                "updated_at": _iso(self._now()),
            }
            self._edge_routes[clean_slug] = row
            self._emit_edge_notify(
                {
                    "op": op,
                    "slug": clean_slug,
                    "org_id": safe_org,
                    "state": state,
                    "upstream_ip": norm_ip.split("/", 1)[0] if norm_ip else None,
                    "upstream_port": row["upstream_port"],
                    "custom_domain": clean_domain,
                }
            )
            return deepcopy(row)

    def get_edge_route(self, org_id: str, slug: str) -> dict[str, Any] | None:
        safe_org = validate_org_id(org_id)
        clean_slug = str(slug or "").strip().lower()
        with self._lock:
            row = self._edge_routes.get(clean_slug)
            if row is None or row["org_id"] != safe_org:
                return None
            return deepcopy(row)

    def delete_edge_route(self, org_id: str, slug: str) -> bool:
        safe_org = validate_org_id(org_id)
        clean_slug = str(slug or "").strip().lower()
        with self._lock:
            row = self._edge_routes.get(clean_slug)
            if row is None or row["org_id"] != safe_org:
                return False
            del self._edge_routes[clean_slug]
            self._emit_edge_notify(
                {
                    "op": "DELETE",
                    "slug": clean_slug,
                    "org_id": safe_org,
                    "state": "deleted",
                }
            )
            return True


class PostgresUnifiedStateStore:
    """PostgreSQL 17-backed `UnifiedStateStore` scoped via `tenant_scoped_cursor`."""

    def __init__(self, connect: Callable[[], psycopg.Connection]) -> None:
        self._connect = connect

    def install_schema(self, *, enable_pgvector: bool = False, dimensions: int = 1536) -> bool:
        with self._connect() as conn:
            return install_unified_state(conn, enable_pgvector=enable_pgvector, dimensions=dimensions)

    def _run_scoped(self, org_id: str, fn: Callable[[Any], Any], *, commit: bool = False) -> Any:
        try:
            with self._connect() as conn:
                with tenant_scoped_cursor(conn, org_id) as cur:
                    result = fn(cur)
                if commit:
                    conn.commit()
                return result
        except psycopg.errors.IntegrityError as exc:
            raise TenantIntegrityError("pg_integrity_error", str(exc)) from exc

    def create_organization(
        self,
        org_id: str,
        *,
        slug: str,
        name: str,
        kind: str = "team",
        created_by: str,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO kxmd_v2.organizations (id, slug, name, kind, created_by)
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id, slug, name, kind, created_by, created_at
                """,
                (safe_org, slug, name, kind, created_by),
            )
            row = cur.fetchone()
            return {
                "id": row[0],
                "slug": row[1],
                "name": row[2],
                "kind": row[3],
                "created_by": row[4],
                "created_at": _iso(row[5]) if isinstance(row[5], datetime) else str(row[5]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def upsert_user(
        self,
        username: str,
        *,
        email: str = "",
        display_name: str = "",
        plan_id: str = "free",
        is_platform_admin: bool = False,
    ) -> dict[str, Any]:
        clean_user = str(username or "").strip().lower()
        try:
            with self._connect() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO kxmd_v2.users (username, email, display_name, plan_id, is_platform_admin)
                        VALUES (%s, %s, %s, %s, %s)
                        ON CONFLICT (username) DO UPDATE SET
                          email = EXCLUDED.email,
                          display_name = EXCLUDED.display_name,
                          plan_id = EXCLUDED.plan_id,
                          is_platform_admin = EXCLUDED.is_platform_admin
                        RETURNING username, email, display_name, plan_id, is_platform_admin, created_at
                        """,
                        (clean_user, email, display_name, plan_id, bool(is_platform_admin)),
                    )
                    row = cur.fetchone()
                conn.commit()
                return {
                    "username": row[0],
                    "email": row[1],
                    "display_name": row[2],
                    "plan_id": row[3],
                    "is_platform_admin": bool(row[4]),
                    "created_at": _iso(row[5]) if isinstance(row[5], datetime) else str(row[5]),
                }
        except psycopg.errors.IntegrityError as exc:
            raise TenantIntegrityError("pg_integrity_error", str(exc)) from exc

    def upsert_membership(
        self,
        org_id: str,
        *,
        username: str,
        role: str,
        invited_by: str,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)
        clean_user = str(username or "").strip().lower()

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO kxmd_v2.organization_memberships (org_id, username, role, invited_by)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (org_id, username) DO UPDATE SET role = EXCLUDED.role
                RETURNING org_id, username, role, invited_by, created_at
                """,
                (safe_org, clean_user, role, invited_by),
            )
            row = cur.fetchone()
            return {
                "org_id": row[0],
                "username": row[1],
                "role": row[2],
                "invited_by": row[3],
                "created_at": _iso(row[4]) if isinstance(row[4], datetime) else str(row[4]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def upsert_workspace(
        self,
        org_id: str,
        *,
        slug: str,
        owner_username: str,
        project_id: str | None = None,
        p2p_ip: str | None = None,
        ro_base_version: str | None = None,
        cow_volume: str | None = None,
        state: str = "provisioning",
        vmid: str | None = None,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)
        norm_ip = _validate_ipv4_host(p2p_ip, "p2p_ip")

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO kxmd_v2.workspaces
                  (slug, org_id, owner_username, project_id, p2p_ip, ro_base_version, cow_volume, state, vmid)
                VALUES (%s, %s, %s, %s, %s::inet, %s, %s, %s, %s)
                ON CONFLICT (slug) DO UPDATE SET
                  owner_username = EXCLUDED.owner_username,
                  project_id = EXCLUDED.project_id,
                  p2p_ip = EXCLUDED.p2p_ip,
                  ro_base_version = EXCLUDED.ro_base_version,
                  cow_volume = EXCLUDED.cow_volume,
                  state = EXCLUDED.state,
                  vmid = EXCLUDED.vmid
                WHERE kxmd_v2.workspaces.org_id = EXCLUDED.org_id
                RETURNING slug, org_id, owner_username, project_id, p2p_ip::text, ro_base_version,
                          cow_volume, state, vmid, last_active_at, created_at
                """,
                (slug, safe_org, owner_username, project_id, norm_ip, ro_base_version, cow_volume, state, vmid),
            )
            row = cur.fetchone()
            if row is None:
                raise TenantIntegrityError("rls_denied", f"workspace {slug!r} belongs to another organization")
            return {
                "slug": row[0],
                "org_id": row[1],
                "owner_username": row[2],
                "project_id": row[3],
                "p2p_ip": row[4],
                "ro_base_version": row[5],
                "cow_volume": row[6],
                "state": row[7],
                "vmid": row[8],
                "last_active_at": _iso(row[9]) if isinstance(row[9], datetime) else row[9],
                "created_at": _iso(row[10]) if isinstance(row[10], datetime) else str(row[10]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def get_workspace(self, org_id: str, slug: str) -> dict[str, Any] | None:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT slug, org_id, owner_username, project_id, p2p_ip::text, ro_base_version,
                       cow_volume, state, vmid, last_active_at, created_at
                FROM kxmd_v2.workspaces
                WHERE org_id = %s AND slug = %s
                """,
                (safe_org, slug),
            )
            row = cur.fetchone()
            if row is None:
                return None
            return {
                "slug": row[0],
                "org_id": row[1],
                "owner_username": row[2],
                "project_id": row[3],
                "p2p_ip": row[4],
                "ro_base_version": row[5],
                "cow_volume": row[6],
                "state": row[7],
                "vmid": row[8],
                "last_active_at": _iso(row[9]) if isinstance(row[9], datetime) else row[9],
                "created_at": _iso(row[10]) if isinstance(row[10], datetime) else str(row[10]),
            }

        return self._run_scoped(safe_org, op)

    def list_workspaces(self, org_id: str) -> list[dict[str, Any]]:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> list[dict[str, Any]]:
            cur.execute(
                """
                SELECT slug, org_id, owner_username, project_id, p2p_ip::text, ro_base_version,
                       cow_volume, state, vmid, last_active_at, created_at
                FROM kxmd_v2.workspaces
                WHERE org_id = %s
                ORDER BY slug ASC
                """,
                (safe_org,),
            )
            return [
                {
                    "slug": row[0],
                    "org_id": row[1],
                    "owner_username": row[2],
                    "project_id": row[3],
                    "p2p_ip": row[4],
                    "ro_base_version": row[5],
                    "cow_volume": row[6],
                    "state": row[7],
                    "vmid": row[8],
                    "last_active_at": _iso(row[9]) if isinstance(row[9], datetime) else row[9],
                    "created_at": _iso(row[10]) if isinstance(row[10], datetime) else str(row[10]),
                }
                for row in cur.fetchall()
            ]

        return self._run_scoped(safe_org, op)

    def upsert_workspace_grant(
        self,
        org_id: str,
        *,
        slug: str,
        username: str,
        role: str,
        granted_by: str,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO kxmd_v2.workspace_grants (org_id, slug, username, role, granted_by)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (slug, username) DO UPDATE SET role = EXCLUDED.role, granted_by = EXCLUDED.granted_by
                WHERE kxmd_v2.workspace_grants.org_id = EXCLUDED.org_id
                RETURNING org_id, slug, username, role, granted_by, created_at
                """,
                (safe_org, slug, username, role, granted_by),
            )
            row = cur.fetchone()
            if row is None:
                raise TenantIntegrityError("rls_denied", "grant belongs to another organization")
            return {
                "org_id": row[0],
                "slug": row[1],
                "username": row[2],
                "role": row[3],
                "granted_by": row[4],
                "created_at": _iso(row[5]) if isinstance(row[5], datetime) else str(row[5]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def upsert_bot(
        self,
        org_id: str,
        *,
        bot_id: str,
        display_name: str,
        slug: str | None = None,
        principal_kind: str = "workspace_bot",
        scope_mode: str = "project",
        capabilities: Sequence[str] = (),
        grant_version: int = 1,
        active: bool = True,
        state: str = "active",
        metadata: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO kxmd_v2.bots
                  (bot_id, org_id, slug, display_name, principal_kind, scope_mode,
                   capabilities_json, grant_version, active, state, metadata_json)
                VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s::jsonb)
                ON CONFLICT (bot_id) DO UPDATE SET
                  slug = EXCLUDED.slug,
                  display_name = EXCLUDED.display_name,
                  scope_mode = EXCLUDED.scope_mode,
                  capabilities_json = EXCLUDED.capabilities_json,
                  grant_version = EXCLUDED.grant_version,
                  active = EXCLUDED.active,
                  state = EXCLUDED.state,
                  metadata_json = EXCLUDED.metadata_json
                WHERE kxmd_v2.bots.org_id = EXCLUDED.org_id
                RETURNING bot_id, org_id, slug, display_name, principal_kind, scope_mode,
                          capabilities_json, grant_version, active, state, metadata_json, created_at
                """,
                (
                    bot_id,
                    safe_org,
                    slug,
                    display_name,
                    principal_kind,
                    scope_mode,
                    json.dumps(list(capabilities)),
                    grant_version,
                    bool(active),
                    state,
                    json.dumps(dict(metadata or {})),
                ),
            )
            row = cur.fetchone()
            if row is None:
                raise TenantIntegrityError("rls_denied", f"bot {bot_id!r} belongs to another organization")
            return {
                "bot_id": row[0],
                "org_id": row[1],
                "slug": row[2],
                "display_name": row[3],
                "principal_kind": row[4],
                "scope_mode": row[5],
                "capabilities": row[6],
                "grant_version": row[7],
                "active": bool(row[8]),
                "state": row[9],
                "metadata": row[10],
                "created_at": _iso(row[11]) if isinstance(row[11], datetime) else str(row[11]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def list_bots(self, org_id: str, *, slug: str | None = None) -> list[dict[str, Any]]:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> list[dict[str, Any]]:
            if slug is not None:
                cur.execute(
                    """
                    SELECT bot_id, org_id, slug, display_name, principal_kind, scope_mode,
                           capabilities_json, grant_version, active, state, metadata_json, created_at
                    FROM kxmd_v2.bots
                    WHERE org_id = %s AND slug = %s
                    ORDER BY bot_id ASC
                    """,
                    (safe_org, slug),
                )
            else:
                cur.execute(
                    """
                    SELECT bot_id, org_id, slug, display_name, principal_kind, scope_mode,
                           capabilities_json, grant_version, active, state, metadata_json, created_at
                    FROM kxmd_v2.bots
                    WHERE org_id = %s
                    ORDER BY bot_id ASC
                    """,
                    (safe_org,),
                )
            return [
                {
                    "bot_id": row[0],
                    "org_id": row[1],
                    "slug": row[2],
                    "display_name": row[3],
                    "principal_kind": row[4],
                    "scope_mode": row[5],
                    "capabilities": row[6],
                    "grant_version": row[7],
                    "active": bool(row[8]),
                    "state": row[9],
                    "metadata": row[10],
                    "created_at": _iso(row[11]) if isinstance(row[11], datetime) else str(row[11]),
                }
                for row in cur.fetchall()
            ]

        return self._run_scoped(safe_org, op)

    def acquire_bot_lease(
        self,
        org_id: str,
        *,
        slug: str,
        resource: str,
        holder_id: str,
        bot_id: str | None = None,
        controller: str = "bot",
        ttl_seconds: int = 300,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)
        now = _utc_now()
        expires_at = now + timedelta(seconds=max(1, int(ttl_seconds)))

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                SELECT lease_id, holder_id, fencing_token, expires_at
                FROM kxmd_v2.bot_leases
                WHERE org_id = %s AND slug = %s AND resource = %s
                FOR UPDATE
                """,
                (safe_org, slug, resource),
            )
            existing = cur.fetchone()
            if existing is not None:
                lease_id, cur_holder, cur_token, cur_exp = existing
                if isinstance(cur_exp, datetime) and cur_exp > now and cur_holder != holder_id:
                    raise LeaseConflictError("lease_held", f"resource {resource!r} leased by {cur_holder!r}")
                fencing_token = int(cur_token) + 1
            else:
                lease_id = f"lease_{safe_org}_{slug}_{resource}"
                fencing_token = 1
            cur.execute(
                """
                INSERT INTO kxmd_v2.bot_leases
                  (lease_id, org_id, slug, bot_id, resource, holder_id, fencing_token, controller, state, expires_at, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'active', %s, %s)
                ON CONFLICT (org_id, slug, resource) DO UPDATE SET
                  bot_id = EXCLUDED.bot_id,
                  holder_id = EXCLUDED.holder_id,
                  fencing_token = EXCLUDED.fencing_token,
                  controller = EXCLUDED.controller,
                  state = 'active',
                  expires_at = EXCLUDED.expires_at,
                  updated_at = EXCLUDED.updated_at
                RETURNING lease_id, org_id, slug, bot_id, resource, holder_id, fencing_token, controller, state, expires_at, updated_at
                """,
                (lease_id, safe_org, slug, bot_id, resource, holder_id, fencing_token, controller, expires_at, now),
            )
            row = cur.fetchone()
            return {
                "lease_id": row[0],
                "org_id": row[1],
                "slug": row[2],
                "bot_id": row[3],
                "resource": row[4],
                "holder_id": row[5],
                "fencing_token": int(row[6]),
                "controller": row[7],
                "state": row[8],
                "expires_at": _iso(row[9]) if isinstance(row[9], datetime) else str(row[9]),
                "updated_at": _iso(row[10]) if isinstance(row[10], datetime) else str(row[10]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def put_cortex_document(
        self,
        org_id: str,
        *,
        doc_id: str,
        kind: str,
        title: str,
        content: str,
        slug: str | None = None,
        provenance: str = "",
        status: str = "active",
        metadata: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO kxmd_v2.cortex_documents
                  (doc_id, org_id, slug, kind, title, content, provenance, status, metadata_json)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                ON CONFLICT (doc_id) DO UPDATE SET
                  slug = EXCLUDED.slug,
                  kind = EXCLUDED.kind,
                  title = EXCLUDED.title,
                  content = EXCLUDED.content,
                  provenance = EXCLUDED.provenance,
                  status = EXCLUDED.status,
                  metadata_json = EXCLUDED.metadata_json,
                  updated_at = now()
                WHERE kxmd_v2.cortex_documents.org_id = EXCLUDED.org_id
                RETURNING doc_id, org_id, slug, kind, title, content, provenance, status, metadata_json, created_at, updated_at
                """,
                (doc_id, safe_org, slug, kind, title, content, provenance, status, json.dumps(dict(metadata or {}))),
            )
            row = cur.fetchone()
            if row is None:
                raise TenantIntegrityError("rls_denied", f"cortex document {doc_id!r} belongs to another organization")
            return {
                "doc_id": row[0],
                "org_id": row[1],
                "slug": row[2],
                "kind": row[3],
                "title": row[4],
                "content": row[5],
                "provenance": row[6],
                "status": row[7],
                "metadata": row[8],
                "created_at": _iso(row[9]) if isinstance(row[9], datetime) else str(row[9]),
                "updated_at": _iso(row[10]) if isinstance(row[10], datetime) else str(row[10]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def search_cortex_documents(
        self,
        org_id: str,
        query: str,
        *,
        slug: str | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> list[dict[str, Any]]:
            if slug is not None:
                cur.execute(
                    """
                    SELECT doc_id, org_id, slug, kind, title, content, provenance, status, metadata_json, created_at, updated_at
                    FROM kxmd_v2.cortex_documents
                    WHERE org_id = %s AND slug = %s AND search_tsv @@ plainto_tsquery('english', %s)
                    ORDER BY ts_rank(search_tsv, plainto_tsquery('english', %s)) DESC, doc_id ASC
                    LIMIT %s
                    """,
                    (safe_org, slug, query, query, max(1, int(limit))),
                )
            else:
                cur.execute(
                    """
                    SELECT doc_id, org_id, slug, kind, title, content, provenance, status, metadata_json, created_at, updated_at
                    FROM kxmd_v2.cortex_documents
                    WHERE org_id = %s AND search_tsv @@ plainto_tsquery('english', %s)
                    ORDER BY ts_rank(search_tsv, plainto_tsquery('english', %s)) DESC, doc_id ASC
                    LIMIT %s
                    """,
                    (safe_org, query, query, max(1, int(limit))),
                )
            return [
                {
                    "doc_id": row[0],
                    "org_id": row[1],
                    "slug": row[2],
                    "kind": row[3],
                    "title": row[4],
                    "content": row[5],
                    "provenance": row[6],
                    "status": row[7],
                    "metadata": row[8],
                    "created_at": _iso(row[9]) if isinstance(row[9], datetime) else str(row[9]),
                    "updated_at": _iso(row[10]) if isinstance(row[10], datetime) else str(row[10]),
                }
                for row in cur.fetchall()
            ]

        return self._run_scoped(safe_org, op)

    def upsert_billing_subscription(
        self,
        org_id: str,
        *,
        subscription_id: str,
        plan_id: str,
        status: str,
        provider: str = "stripe",
        external_customer_ref: str | None = None,
        external_subscription_ref: str | None = None,
        budget_usd_limit: float | None = None,
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO kxmd_v2.billing_subscriptions
                  (subscription_id, org_id, plan_id, status, provider, external_customer_ref,
                   external_subscription_ref, budget_usd_limit, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, now())
                ON CONFLICT (org_id, provider) DO UPDATE SET
                  plan_id = EXCLUDED.plan_id,
                  status = EXCLUDED.status,
                  external_customer_ref = EXCLUDED.external_customer_ref,
                  external_subscription_ref = EXCLUDED.external_subscription_ref,
                  budget_usd_limit = EXCLUDED.budget_usd_limit,
                  updated_at = now()
                RETURNING subscription_id, org_id, plan_id, status, provider,
                          external_customer_ref, external_subscription_ref, budget_usd_limit, updated_at
                """,
                (
                    subscription_id,
                    safe_org,
                    plan_id,
                    status,
                    provider,
                    external_customer_ref,
                    external_subscription_ref,
                    budget_usd_limit,
                ),
            )
            row = cur.fetchone()
            return {
                "subscription_id": row[0],
                "org_id": row[1],
                "plan_id": row[2],
                "status": row[3],
                "provider": row[4],
                "external_customer_ref": row[5],
                "external_subscription_ref": row[6],
                "budget_usd_limit": float(row[7]) if row[7] is not None else None,
                "updated_at": _iso(row[8]) if isinstance(row[8], datetime) else str(row[8]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def get_billing_subscription(self, org_id: str, *, provider: str = "stripe") -> dict[str, Any] | None:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT subscription_id, org_id, plan_id, status, provider,
                       external_customer_ref, external_subscription_ref, budget_usd_limit, updated_at
                FROM kxmd_v2.billing_subscriptions
                WHERE org_id = %s AND provider = %s
                """,
                (safe_org, provider),
            )
            row = cur.fetchone()
            if row is None:
                return None
            return {
                "subscription_id": row[0],
                "org_id": row[1],
                "plan_id": row[2],
                "status": row[3],
                "provider": row[4],
                "external_customer_ref": row[5],
                "external_subscription_ref": row[6],
                "budget_usd_limit": float(row[7]) if row[7] is not None else None,
                "updated_at": _iso(row[8]) if isinstance(row[8], datetime) else str(row[8]),
            }

        return self._run_scoped(safe_org, op)

    def upsert_edge_route(
        self,
        org_id: str,
        *,
        slug: str,
        upstream_ip: str | None = None,
        upstream_port: int | None = None,
        custom_domain: str | None = None,
        preview_host: str | None = None,
        state: str = "provisioning",
    ) -> dict[str, Any]:
        safe_org = validate_org_id(org_id)
        norm_ip = _validate_ipv4_host(upstream_ip, "upstream_ip")

        def op(cur: Any) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO kxmd_v2.edge_routes
                  (slug, org_id, custom_domain, upstream_ip, upstream_port, preview_host, state, updated_at)
                VALUES (%s, %s, %s, %s::inet, %s, %s, %s, now())
                ON CONFLICT (slug) DO UPDATE SET
                  custom_domain = EXCLUDED.custom_domain,
                  upstream_ip = EXCLUDED.upstream_ip,
                  upstream_port = EXCLUDED.upstream_port,
                  preview_host = EXCLUDED.preview_host,
                  state = EXCLUDED.state,
                  updated_at = now()
                WHERE kxmd_v2.edge_routes.org_id = EXCLUDED.org_id
                RETURNING slug, org_id, custom_domain, upstream_ip::text, upstream_port, preview_host, state, updated_at
                """,
                (slug, safe_org, custom_domain, norm_ip, upstream_port, preview_host, state),
            )
            row = cur.fetchone()
            if row is None:
                raise TenantIntegrityError("rls_denied", f"edge route {slug!r} belongs to another organization")
            return {
                "slug": row[0],
                "org_id": row[1],
                "custom_domain": row[2],
                "upstream_ip": row[3],
                "upstream_port": row[4],
                "preview_host": row[5],
                "state": row[6],
                "updated_at": _iso(row[7]) if isinstance(row[7], datetime) else str(row[7]),
            }

        return self._run_scoped(safe_org, op, commit=True)

    def get_edge_route(self, org_id: str, slug: str) -> dict[str, Any] | None:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT slug, org_id, custom_domain, upstream_ip::text, upstream_port, preview_host, state, updated_at
                FROM kxmd_v2.edge_routes
                WHERE org_id = %s AND slug = %s
                """,
                (safe_org, slug),
            )
            row = cur.fetchone()
            if row is None:
                return None
            return {
                "slug": row[0],
                "org_id": row[1],
                "custom_domain": row[2],
                "upstream_ip": row[3],
                "upstream_port": row[4],
                "preview_host": row[5],
                "state": row[6],
                "updated_at": _iso(row[7]) if isinstance(row[7], datetime) else str(row[7]),
            }

        return self._run_scoped(safe_org, op)

    def delete_edge_route(self, org_id: str, slug: str) -> bool:
        safe_org = validate_org_id(org_id)

        def op(cur: Any) -> bool:
            cur.execute(
                "DELETE FROM kxmd_v2.edge_routes WHERE org_id = %s AND slug = %s",
                (safe_org, slug),
            )
            return bool(cur.rowcount)

        return bool(self._run_scoped(safe_org, op, commit=True))
