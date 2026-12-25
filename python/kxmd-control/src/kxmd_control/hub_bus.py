"""Tenant- and project-partitioned 18-route hosted hub bus (REC-07 / py-mg4).

Replaces the single-container SQLite kxmd-hub bottleneck for hosted multi-workspace
coordination by persisting presence, durable inboxes, fenced leases, workflow
projections, journals, and context items inside PostgreSQL (kxmd_registry.hub_*).
A stdlib sqlite3 implementation (SqliteHubBus) shares the exact contract for fast
deterministic tests and offline single-node fallback.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Protocol

import psycopg

DEFAULT_STALE_AFTER_MS = 60_000
DEFAULT_MESSAGE_TTL_MS = 300_000
DEFAULT_LEASE_TTL_MS = 30_000
MIN_LEASE_TTL_MS = 1_000
MAX_LEASE_TTL_MS = 3_600_000
VALID_DELIVERIES = ("followUp", "steer", "queue", "immediate")


class HubBusError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        self.status = status
        self.code = code
        super().__init__(message)


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _iso_from_ms(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:24]}"


def _agent_view(
    *,
    agent_id: str,
    project_id: str,
    name: str,
    host: str | None,
    capabilities_json: str,
    status: str,
    last_seen_ms: int,
    created_at: str,
    now_ms: int,
    stale_after_ms: int = DEFAULT_STALE_AFTER_MS,
) -> dict[str, Any]:
    online = status == "online" and (now_ms - last_seen_ms) <= stale_after_ms
    try:
        caps = json.loads(capabilities_json) if capabilities_json else []
    except ValueError:
        caps = []
    return {
        "id": agent_id,
        "name": name,
        "project": project_id,
        "host": host,
        "capabilities": caps if isinstance(caps, list) else [],
        "status": "online" if online else "offline",
        "online": online,
        "lastSeenAt": _iso_from_ms(last_seen_ms),
        "createdAt": created_at,
    }


def _message_view(row: tuple[Any, ...]) -> dict[str, Any]:
    (
        msg_id,
        project_id,
        sender_id,
        sender_name,
        target_id,
        target_name,
        content,
        delivery,
        status,
        idempotency_key,
        reply_content,
        wf_ctx_json,
        created_at_ms,
        expires_at_ms,
        updated_at_ms,
    ) = row
    wf_ctx = None
    if wf_ctx_json:
        try:
            wf_ctx = json.loads(wf_ctx_json)
        except ValueError:
            wf_ctx = None
    out: dict[str, Any] = {
        "id": msg_id,
        "project": project_id,
        "senderId": sender_id,
        "senderName": sender_name,
        "targetId": target_id,
        "targetName": target_name,
        "content": content,
        "delivery": delivery,
        "status": status,
        "createdAt": _iso_from_ms(int(created_at_ms)),
        "expiresAt": _iso_from_ms(int(expires_at_ms)),
        "updatedAt": _iso_from_ms(int(updated_at_ms)),
    }
    if idempotency_key is not None:
        out["idempotencyKey"] = idempotency_key
    if reply_content is not None:
        out["reply"] = reply_content
    if wf_ctx is not None:
        out["workflowContext"] = wf_ctx
    return out


class HubBus(Protocol):
    def provision_project_token(self, project_id: str, tenant_id: str, token: str | None = None) -> dict[str, Any]: ...
    def verify_project_token(self, project_id: str, token: str) -> bool: ...
    def register_agent(
        self,
        project: str,
        name: str,
        capabilities: list[str] | None = None,
        host: str | None = None,
    ) -> dict[str, Any]: ...
    def verify_agent(self, project: str, agent_id: str, agent_key: str) -> dict[str, Any]: ...
    def heartbeat_agent(self, project: str, agent_id: str) -> dict[str, Any]: ...
    def disconnect_agent(self, project: str, agent_id: str) -> dict[str, Any]: ...
    def list_agents(self, project: str, include_offline: bool = False, stale_after_ms: int = DEFAULT_STALE_AFTER_MS) -> list[dict[str, Any]]: ...
    def send_message(
        self,
        project: str,
        sender_id: str,
        target: str,
        content: str,
        delivery: str = "followUp",
        ttl_ms: int = DEFAULT_MESSAGE_TTL_MS,
        idempotency_key: str | None = None,
        workflow_context: dict[str, Any] | None = None,
    ) -> dict[str, Any]: ...
    def list_inbox(self, project: str, agent_id: str) -> list[dict[str, Any]]: ...
    def get_message(self, project: str, caller_id: str, message_id: str) -> dict[str, Any]: ...
    def cancel_message(self, project: str, sender_id: str, message_id: str) -> dict[str, Any]: ...
    def ack_message(self, project: str, recipient_id: str, message_id: str) -> dict[str, Any]: ...
    def reply_message(self, project: str, recipient_id: str, message_id: str, content: str) -> dict[str, Any]: ...
    def acquire_lease(self, project: str, holder_id: str, resource: str, ttl_ms: int = DEFAULT_LEASE_TTL_MS) -> dict[str, Any]: ...
    def renew_lease(self, project: str, holder_id: str, resource: str, fencing_token: int, ttl_ms: int = DEFAULT_LEASE_TTL_MS) -> dict[str, Any]: ...
    def release_lease(self, project: str, holder_id: str, resource: str, fencing_token: int) -> dict[str, Any]: ...
    def list_workflows(self, project: str) -> list[dict[str, Any]]: ...
    def get_workflow(self, project: str, run_id: str) -> dict[str, Any]: ...
    def upsert_workflow(
        self,
        project: str,
        run_id: str,
        definition_id: str,
        status: str,
        stages: list[dict[str, Any]] | None = None,
        target_agent_name: str | None = None,
        temporal_workflow_id: str | None = None,
    ) -> dict[str, Any]: ...
    def record_checkpoint(self, project: str, agent_id: str, run_id: str, stage_id: str, status: str, summary: str = "") -> dict[str, Any]: ...
    def record_wait(self, project: str, agent_id: str, run_id: str, stage_id: str, signal_key: str, timeout_ms: int = 3_600_000) -> dict[str, Any]: ...
    def record_journal(
        self,
        project: str,
        agent_id: str,
        run_id: str,
        category: str,
        area: str,
        severity: str,
        summary: str,
        stage_id: str | None = None,
        evidence: list[str] | None = None,
    ) -> dict[str, Any]: ...
    def get_improvements(self, project: str) -> dict[str, Any]: ...
    def context_read(self, project: str, action: str, payload: dict[str, Any]) -> dict[str, Any]: ...
    def context_state_propose(self, project: str, payload: dict[str, Any]) -> dict[str, Any]: ...
    def ops_snapshot(self, project: str) -> dict[str, Any]: ...


class _BaseHubBus:
    """Shared validation and SQL logic parameterized by placeholder style."""

    placeholder: str = "?"
    now_fn: Callable[[], int]

    def _now_ms(self) -> int:
        return int(self.now_fn())

    def _sql(self, query: str) -> str:
        return query.replace("?", self.placeholder)

    def _table(self, name: str) -> str:
        return name

    def _validate_lease_ttl(self, ttl_ms: int) -> int:
        if not isinstance(ttl_ms, int) or isinstance(ttl_ms, bool):
            raise HubBusError(400, "invalid_ttl", "lease ttlMs must be an integer")
        return max(MIN_LEASE_TTL_MS, min(MAX_LEASE_TTL_MS, ttl_ms))

    def _validate_delivery(self, delivery: str) -> str:
        val = delivery or "followUp"
        if val not in VALID_DELIVERIES:
            raise HubBusError(400, "invalid_delivery", f"unsupported delivery mode '{val}'")
        return val

    def _execute_in_tx(self, fn: Callable[[Any], Any]) -> Any:  # pragma: no cover - overridden
        raise NotImplementedError

    def _begin_write(self, conn: Any) -> None:
        return None

    def _lock_clause(self) -> str:
        return ""

    def provision_project_token(self, project_id: str, tenant_id: str, token: str | None = None) -> dict[str, Any]:
        if not project_id or not project_id.strip():
            raise HubBusError(400, "invalid_project", "project_id is required")
        raw_token = (token or f"kxmd_prj_{secrets.token_urlsafe(24)}").strip()
        if len(raw_token) < 8:
            raise HubBusError(400, "invalid_token", "project token must be at least 8 characters")
        digest = _sha256(raw_token)
        now_s = self._now_ms() / 1000.0
        tbl = self._table("hub_project_tokens")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            conn.execute(
                self._sql(
                    f"INSERT INTO {tbl} (project_id, tenant_id, token_sha256, created_at) "
                    "VALUES (?, ?, ?, ?) "
                    "ON CONFLICT (project_id) DO UPDATE SET tenant_id = excluded.tenant_id, "
                    "token_sha256 = excluded.token_sha256, created_at = excluded.created_at"
                ),
                (project_id, tenant_id, digest, now_s),
            )
            return {"projectId": project_id, "tenantId": tenant_id, "token": raw_token}

        return self._execute_in_tx(op)

    def verify_project_token(self, project_id: str, token: str) -> bool:
        if not project_id or not token:
            return False
        tbl = self._table("hub_project_tokens")
        expected_digest = _sha256(token)

        def op(conn: Any) -> bool:
            row = conn.execute(
                self._sql(f"SELECT token_sha256 FROM {tbl} WHERE project_id = ?"),
                (project_id,),
            ).fetchone()
            if row is None:
                return False
            return hmac.compare_digest(str(row[0]), expected_digest)

        return bool(self._execute_in_tx(op))

    def register_agent(
        self,
        project: str,
        name: str,
        capabilities: list[str] | None = None,
        host: str | None = None,
    ) -> dict[str, Any]:
        clean_name = (name or "").strip()
        if not clean_name:
            raise HubBusError(400, "invalid_name", "agent name is required")
        caps_json = json.dumps(list(capabilities or []))
        new_key = f"key_{secrets.token_urlsafe(24)}"
        key_digest = _sha256(new_key)
        now_ms = self._now_ms()
        now_iso = _iso_from_ms(now_ms)
        tbl = self._table("hub_agents")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            existing = conn.execute(
                self._sql(f"SELECT id, created_at FROM {tbl} WHERE project_id = ? AND name = ?"),
                (project, clean_name),
            ).fetchone()
            if existing is not None:
                agent_id, created_at = str(existing[0]), str(existing[1])
                conn.execute(
                    self._sql(
                        f"UPDATE {tbl} SET key_sha256 = ?, host = ?, capabilities_json = ?, "
                        "status = 'online', last_seen_ms = ? WHERE id = ?"
                    ),
                    (key_digest, host, caps_json, now_ms, agent_id),
                )
            else:
                agent_id = _new_id("agt")
                created_at = now_iso
                conn.execute(
                    self._sql(
                        f"INSERT INTO {tbl} (id, project_id, name, key_sha256, host, capabilities_json, "
                        "status, last_seen_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, 'online', ?, ?)"
                    ),
                    (agent_id, project, clean_name, key_digest, host, caps_json, now_ms, created_at),
                )
            agent = _agent_view(
                agent_id=agent_id,
                project_id=project,
                name=clean_name,
                host=host,
                capabilities_json=caps_json,
                status="online",
                last_seen_ms=now_ms,
                created_at=created_at,
                now_ms=now_ms,
            )
            return {"agent": agent, "agentKey": new_key, "resumed": existing is not None}

        return self._execute_in_tx(op)

    def verify_agent(self, project: str, agent_id: str, agent_key: str) -> dict[str, Any]:
        if not agent_id or not agent_key:
            raise HubBusError(401, "invalid_agent_identity", "missing agent identity headers")
        tbl = self._table("hub_agents")
        digest = _sha256(agent_key)
        now_ms = self._now_ms()

        def op(conn: Any) -> dict[str, Any]:
            row = conn.execute(
                self._sql(
                    f"SELECT id, project_id, name, key_sha256, host, capabilities_json, status, last_seen_ms, created_at "
                    f"FROM {tbl} WHERE id = ? AND project_id = ?"
                ),
                (agent_id, project),
            ).fetchone()
            if row is None or not hmac.compare_digest(str(row[3]), digest):
                raise HubBusError(401, "invalid_agent_identity", "agent key mismatch")
            return _agent_view(
                agent_id=str(row[0]),
                project_id=str(row[1]),
                name=str(row[2]),
                host=row[4],
                capabilities_json=str(row[5]),
                status=str(row[6]),
                last_seen_ms=int(row[7]),
                created_at=str(row[8]),
                now_ms=now_ms,
            )

        return self._execute_in_tx(op)

    def heartbeat_agent(self, project: str, agent_id: str) -> dict[str, Any]:
        now_ms = self._now_ms()
        tbl = self._table("hub_agents")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            cur = conn.execute(
                self._sql(f"UPDATE {tbl} SET status = 'online', last_seen_ms = ? WHERE id = ? AND project_id = ?"),
                (now_ms, agent_id, project),
            )
            if cur.rowcount == 0:
                raise HubBusError(404, "agent_not_found", "agent not found")
            row = conn.execute(
                self._sql(
                    f"SELECT id, project_id, name, host, capabilities_json, status, last_seen_ms, created_at "
                    f"FROM {tbl} WHERE id = ?"
                ),
                (agent_id,),
            ).fetchone()
            return _agent_view(
                agent_id=str(row[0]),
                project_id=str(row[1]),
                name=str(row[2]),
                host=row[3],
                capabilities_json=str(row[4]),
                status=str(row[5]),
                last_seen_ms=int(row[6]),
                created_at=str(row[7]),
                now_ms=now_ms,
            )

        return self._execute_in_tx(op)

    def disconnect_agent(self, project: str, agent_id: str) -> dict[str, Any]:
        now_ms = self._now_ms()
        tbl = self._table("hub_agents")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            cur = conn.execute(
                self._sql(f"UPDATE {tbl} SET status = 'offline', last_seen_ms = ? WHERE id = ? AND project_id = ?"),
                (now_ms, agent_id, project),
            )
            if cur.rowcount == 0:
                raise HubBusError(404, "agent_not_found", "agent not found")
            return {"ok": True, "id": agent_id, "status": "offline"}

        return self._execute_in_tx(op)

    def list_agents(
        self,
        project: str,
        include_offline: bool = False,
        stale_after_ms: int = DEFAULT_STALE_AFTER_MS,
    ) -> list[dict[str, Any]]:
        now_ms = self._now_ms()
        tbl = self._table("hub_agents")

        def op(conn: Any) -> list[dict[str, Any]]:
            rows = conn.execute(
                self._sql(
                    f"SELECT id, project_id, name, host, capabilities_json, status, last_seen_ms, created_at "
                    f"FROM {tbl} WHERE project_id = ? ORDER BY name"
                ),
                (project,),
            ).fetchall()
            agents = [
                _agent_view(
                    agent_id=str(r[0]),
                    project_id=str(r[1]),
                    name=str(r[2]),
                    host=r[3],
                    capabilities_json=str(r[4]),
                    status=str(r[5]),
                    last_seen_ms=int(r[6]),
                    created_at=str(r[7]),
                    now_ms=now_ms,
                    stale_after_ms=stale_after_ms,
                )
                for r in rows
            ]
            return agents if include_offline else [a for a in agents if a["online"]]

        return self._execute_in_tx(op)

    def _expire_messages(self, conn: Any, project: str, now_ms: int) -> None:
        tbl = self._table("hub_messages")
        conn.execute(
            self._sql(
                f"UPDATE {tbl} SET status = 'expired', updated_at_ms = ? "
                "WHERE project_id = ? AND status IN ('queued', 'delivered') AND expires_at_ms <= ?"
            ),
            (now_ms, project, now_ms),
        )

    def send_message(
        self,
        project: str,
        sender_id: str,
        target: str,
        content: str,
        delivery: str = "followUp",
        ttl_ms: int = DEFAULT_MESSAGE_TTL_MS,
        idempotency_key: str | None = None,
        workflow_context: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        clean_target = (target or "").strip()
        if not clean_target:
            raise HubBusError(400, "invalid_target", "target is required")
        if not isinstance(content, str) or not content.strip():
            raise HubBusError(400, "invalid_content", "message content is required")
        deliv = self._validate_delivery(delivery)
        eff_ttl = max(1_000, min(86_400_000, int(ttl_ms)))
        now_ms = self._now_ms()
        agents_tbl = self._table("hub_agents")
        msg_tbl = self._table("hub_messages")
        wf_json = json.dumps(workflow_context, sort_keys=True) if workflow_context is not None else None

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            self._expire_messages(conn, project, now_ms)
            sender = conn.execute(
                self._sql(f"SELECT id, name FROM {agents_tbl} WHERE id = ? AND project_id = ?"),
                (sender_id, project),
            ).fetchone()
            if sender is None:
                raise HubBusError(404, "sender_not_found", "sender agent not found")
            target_row = conn.execute(
                self._sql(f"SELECT id, name FROM {agents_tbl} WHERE project_id = ? AND (id = ? OR name = ?)"),
                (project, clean_target, clean_target),
            ).fetchone()
            if target_row is None:
                raise HubBusError(404, "target_not_found", f"target '{clean_target}' not found in project")
            if idempotency_key:
                dup = conn.execute(
                    self._sql(
                        f"SELECT id, project_id, sender_id, sender_name, target_id, target_name, content, delivery, "
                        f"status, idempotency_key, reply_content, workflow_context_json, created_at_ms, "
                        f"expires_at_ms, updated_at_ms FROM {msg_tbl} "
                        "WHERE project_id = ? AND sender_id = ? AND idempotency_key = ?"
                    ),
                    (project, sender_id, idempotency_key),
                ).fetchone()
                if dup is not None:
                    if str(dup[4]) != str(target_row[0]) or str(dup[6]) != content or str(dup[7]) != deliv:
                        raise HubBusError(409, "idempotency_conflict", "idempotency key reused with different payload")
                    return {"message": _message_view(dup), "duplicate": True}
            msg_id = _new_id("msg")
            expires_ms = now_ms + eff_ttl
            conn.execute(
                self._sql(
                    f"INSERT INTO {msg_tbl} (id, project_id, sender_id, sender_name, target_id, target_name, "
                    "content, delivery, status, idempotency_key, reply_content, workflow_context_json, "
                    "created_at_ms, expires_at_ms, updated_at_ms) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, NULL, ?, ?, ?, ?)"
                ),
                (
                    msg_id,
                    project,
                    str(sender[0]),
                    str(sender[1]),
                    str(target_row[0]),
                    str(target_row[1]),
                    content,
                    deliv,
                    idempotency_key,
                    wf_json,
                    now_ms,
                    expires_ms,
                    now_ms,
                ),
            )
            row = (
                msg_id,
                project,
                str(sender[0]),
                str(sender[1]),
                str(target_row[0]),
                str(target_row[1]),
                content,
                deliv,
                "queued",
                idempotency_key,
                None,
                wf_json,
                now_ms,
                expires_ms,
                now_ms,
            )
            return {"message": _message_view(row), "duplicate": False}

        return self._execute_in_tx(op)

    def list_inbox(self, project: str, agent_id: str) -> list[dict[str, Any]]:
        now_ms = self._now_ms()
        msg_tbl = self._table("hub_messages")

        def op(conn: Any) -> list[dict[str, Any]]:
            self._begin_write(conn)
            self._expire_messages(conn, project, now_ms)
            rows = conn.execute(
                self._sql(
                    f"SELECT id, project_id, sender_id, sender_name, target_id, target_name, content, delivery, "
                    f"status, idempotency_key, reply_content, workflow_context_json, created_at_ms, "
                    f"expires_at_ms, updated_at_ms FROM {msg_tbl} "
                    "WHERE project_id = ? AND target_id = ? AND status IN ('queued', 'delivered') "
                    "ORDER BY created_at_ms ASC, id ASC"
                ),
                (project, agent_id),
            ).fetchall()
            return [_message_view(r) for r in rows]

        return self._execute_in_tx(op)

    def get_message(self, project: str, caller_id: str, message_id: str) -> dict[str, Any]:
        now_ms = self._now_ms()
        msg_tbl = self._table("hub_messages")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            self._expire_messages(conn, project, now_ms)
            row = conn.execute(
                self._sql(
                    f"SELECT id, project_id, sender_id, sender_name, target_id, target_name, content, delivery, "
                    f"status, idempotency_key, reply_content, workflow_context_json, created_at_ms, "
                    f"expires_at_ms, updated_at_ms FROM {msg_tbl} WHERE id = ? AND project_id = ?"
                ),
                (message_id, project),
            ).fetchone()
            if row is None:
                raise HubBusError(404, "message_not_found", "message not found")
            if caller_id not in (str(row[2]), str(row[4])):
                raise HubBusError(403, "message_forbidden", "caller is not sender or recipient")
            return _message_view(row)

        return self._execute_in_tx(op)

    def cancel_message(self, project: str, sender_id: str, message_id: str) -> dict[str, Any]:
        now_ms = self._now_ms()
        msg_tbl = self._table("hub_messages")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            self._expire_messages(conn, project, now_ms)
            row = conn.execute(
                self._sql(f"SELECT sender_id, status FROM {msg_tbl} WHERE id = ? AND project_id = ?"),
                (message_id, project),
            ).fetchone()
            if row is None:
                raise HubBusError(404, "message_not_found", "message not found")
            if str(row[0]) != sender_id:
                raise HubBusError(403, "message_forbidden", "only the sender may cancel a message")
            if str(row[1]) not in ("queued", "delivered"):
                raise HubBusError(409, "message_terminal", f"cannot cancel message in status '{row[1]}'")
            conn.execute(
                self._sql(f"UPDATE {msg_tbl} SET status = 'cancelled', updated_at_ms = ? WHERE id = ?"),
                (now_ms, message_id),
            )
            full = conn.execute(
                self._sql(
                    f"SELECT id, project_id, sender_id, sender_name, target_id, target_name, content, delivery, "
                    f"status, idempotency_key, reply_content, workflow_context_json, created_at_ms, "
                    f"expires_at_ms, updated_at_ms FROM {msg_tbl} WHERE id = ?"
                ),
                (message_id,),
            ).fetchone()
            return _message_view(full)

        return self._execute_in_tx(op)

    def ack_message(self, project: str, recipient_id: str, message_id: str) -> dict[str, Any]:
        now_ms = self._now_ms()
        msg_tbl = self._table("hub_messages")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            self._expire_messages(conn, project, now_ms)
            row = conn.execute(
                self._sql(f"SELECT target_id, status FROM {msg_tbl} WHERE id = ? AND project_id = ?"),
                (message_id, project),
            ).fetchone()
            if row is None:
                raise HubBusError(404, "message_not_found", "message not found")
            if str(row[0]) != recipient_id:
                raise HubBusError(403, "message_forbidden", "only the recipient may acknowledge a message")
            if str(row[1]) == "queued":
                conn.execute(
                    self._sql(f"UPDATE {msg_tbl} SET status = 'delivered', updated_at_ms = ? WHERE id = ?"),
                    (now_ms, message_id),
                )
            elif str(row[1]) != "delivered":
                raise HubBusError(409, "message_terminal", f"cannot acknowledge message in status '{row[1]}'")
            full = conn.execute(
                self._sql(
                    f"SELECT id, project_id, sender_id, sender_name, target_id, target_name, content, delivery, "
                    f"status, idempotency_key, reply_content, workflow_context_json, created_at_ms, "
                    f"expires_at_ms, updated_at_ms FROM {msg_tbl} WHERE id = ?"
                ),
                (message_id,),
            ).fetchone()
            return _message_view(full)

        return self._execute_in_tx(op)

    def reply_message(self, project: str, recipient_id: str, message_id: str, content: str) -> dict[str, Any]:
        if not isinstance(content, str) or not content.strip():
            raise HubBusError(400, "invalid_content", "reply content is required")
        now_ms = self._now_ms()
        msg_tbl = self._table("hub_messages")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            self._expire_messages(conn, project, now_ms)
            row = conn.execute(
                self._sql(f"SELECT target_id, status FROM {msg_tbl} WHERE id = ? AND project_id = ?"),
                (message_id, project),
            ).fetchone()
            if row is None:
                raise HubBusError(404, "message_not_found", "message not found")
            if str(row[0]) != recipient_id:
                raise HubBusError(403, "message_forbidden", "only the recipient may reply to a message")
            if str(row[1]) not in ("queued", "delivered"):
                raise HubBusError(409, "message_terminal", f"cannot reply to message in status '{row[1]}'")
            conn.execute(
                self._sql(
                    f"UPDATE {msg_tbl} SET status = 'replied', reply_content = ?, updated_at_ms = ? WHERE id = ?"
                ),
                (content, now_ms, message_id),
            )
            full = conn.execute(
                self._sql(
                    f"SELECT id, project_id, sender_id, sender_name, target_id, target_name, content, delivery, "
                    f"status, idempotency_key, reply_content, workflow_context_json, created_at_ms, "
                    f"expires_at_ms, updated_at_ms FROM {msg_tbl} WHERE id = ?"
                ),
                (message_id,),
            ).fetchone()
            return _message_view(full)

        return self._execute_in_tx(op)

    def acquire_lease(
        self,
        project: str,
        holder_id: str,
        resource: str,
        ttl_ms: int = DEFAULT_LEASE_TTL_MS,
    ) -> dict[str, Any]:
        clean_res = (resource or "").strip()
        if not clean_res:
            raise HubBusError(400, "invalid_resource", "lease resource is required")
        eff_ttl = self._validate_lease_ttl(ttl_ms)
        now_ms = self._now_ms()
        expires_ms = now_ms + eff_ttl
        fencing_tbl = self._table("hub_fencing")
        lease_tbl = self._table("hub_leases")
        lock = self._lock_clause()

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            existing = conn.execute(
                self._sql(
                    f"SELECT holder_id, fencing_token, expires_at_ms FROM {lease_tbl} "
                    f"WHERE project_id = ? AND resource = ?{lock}"
                ),
                (project, clean_res),
            ).fetchone()
            if existing is not None:
                cur_holder, cur_token, cur_exp = str(existing[0]), int(existing[1]), int(existing[2])
                if cur_exp > now_ms and cur_holder != holder_id:
                    raise HubBusError(409, "lease_held", f"lease held by {cur_holder} until {_iso_from_ms(cur_exp)}")
            f_row = conn.execute(
                self._sql(f"SELECT last_token FROM {fencing_tbl} WHERE project_id = ?{lock}"),
                (project,),
            ).fetchone()
            if f_row is None:
                next_token = 1
                conn.execute(
                    self._sql(f"INSERT INTO {fencing_tbl} (project_id, last_token) VALUES (?, ?)"),
                    (project, next_token),
                )
            else:
                next_token = int(f_row[0]) + 1
                conn.execute(
                    self._sql(f"UPDATE {fencing_tbl} SET last_token = ? WHERE project_id = ?"),
                    (next_token, project),
                )
            conn.execute(
                self._sql(
                    f"INSERT INTO {lease_tbl} (project_id, resource, holder_id, fencing_token, expires_at_ms, updated_at_ms) "
                    "VALUES (?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT (project_id, resource) DO UPDATE SET holder_id = excluded.holder_id, "
                    "fencing_token = excluded.fencing_token, expires_at_ms = excluded.expires_at_ms, "
                    "updated_at_ms = excluded.updated_at_ms"
                ),
                (project, clean_res, holder_id, next_token, expires_ms, now_ms),
            )
            return {
                "lease": {
                    "project": project,
                    "resource": clean_res,
                    "holderId": holder_id,
                    "fencingToken": next_token,
                    "expiresAt": _iso_from_ms(expires_ms),
                    "updatedAt": _iso_from_ms(now_ms),
                }
            }

        return self._execute_in_tx(op)

    def renew_lease(
        self,
        project: str,
        holder_id: str,
        resource: str,
        fencing_token: int,
        ttl_ms: int = DEFAULT_LEASE_TTL_MS,
    ) -> dict[str, Any]:
        eff_ttl = self._validate_lease_ttl(ttl_ms)
        now_ms = self._now_ms()
        expires_ms = now_ms + eff_ttl
        lease_tbl = self._table("hub_leases")
        lock = self._lock_clause()

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            row = conn.execute(
                self._sql(
                    f"SELECT holder_id, fencing_token, expires_at_ms FROM {lease_tbl} "
                    f"WHERE project_id = ? AND resource = ?{lock}"
                ),
                (project, resource),
            ).fetchone()
            if row is None:
                raise HubBusError(404, "lease_not_found", "lease not found")
            if str(row[0]) != holder_id:
                raise HubBusError(409, "lease_held", "lease is held by another agent")
            if int(row[1]) != int(fencing_token):
                raise HubBusError(409, "stale_fencing_token", "fencing token has been superseded")
            if int(row[2]) <= now_ms:
                raise HubBusError(409, "lease_expired", "lease has expired")
            conn.execute(
                self._sql(
                    f"UPDATE {lease_tbl} SET expires_at_ms = ?, updated_at_ms = ? "
                    "WHERE project_id = ? AND resource = ?"
                ),
                (expires_ms, now_ms, project, resource),
            )
            return {
                "lease": {
                    "project": project,
                    "resource": resource,
                    "holderId": holder_id,
                    "fencingToken": int(fencing_token),
                    "expiresAt": _iso_from_ms(expires_ms),
                    "updatedAt": _iso_from_ms(now_ms),
                }
            }

        return self._execute_in_tx(op)

    def release_lease(
        self,
        project: str,
        holder_id: str,
        resource: str,
        fencing_token: int,
    ) -> dict[str, Any]:
        lease_tbl = self._table("hub_leases")
        lock = self._lock_clause()

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            row = conn.execute(
                self._sql(
                    f"SELECT holder_id, fencing_token FROM {lease_tbl} "
                    f"WHERE project_id = ? AND resource = ?{lock}"
                ),
                (project, resource),
            ).fetchone()
            if row is None:
                return {"ok": True, "released": False}
            if str(row[0]) != holder_id:
                raise HubBusError(409, "lease_held", "lease is held by another agent")
            if int(row[1]) != int(fencing_token):
                raise HubBusError(409, "stale_fencing_token", "fencing token has been superseded")
            conn.execute(
                self._sql(f"DELETE FROM {lease_tbl} WHERE project_id = ? AND resource = ?"),
                (project, resource),
            )
            return {"ok": True, "released": True, "resource": resource}

        return self._execute_in_tx(op)

    def _wf_view(self, row: tuple[Any, ...]) -> dict[str, Any]:
        wf_id, project_id, def_id, status, target_name, temporal_id, stages_json, created_at, updated_at = row
        try:
            stages = json.loads(stages_json) if stages_json else []
        except ValueError:
            stages = []
        return {
            "id": str(wf_id),
            "project": str(project_id),
            "definitionId": str(def_id),
            "status": str(status),
            "targetAgentName": target_name,
            "temporalWorkflowId": temporal_id,
            "stages": stages,
            "createdAt": str(created_at),
            "updatedAt": str(updated_at),
        }

    def list_workflows(self, project: str) -> list[dict[str, Any]]:
        tbl = self._table("hub_workflows")

        def op(conn: Any) -> list[dict[str, Any]]:
            rows = conn.execute(
                self._sql(
                    f"SELECT id, project_id, definition_id, status, target_agent_name, temporal_workflow_id, "
                    f"stages_json, created_at, updated_at FROM {tbl} WHERE project_id = ? ORDER BY updated_at DESC"
                ),
                (project,),
            ).fetchall()
            return [self._wf_view(r) for r in rows]

        return self._execute_in_tx(op)

    def get_workflow(self, project: str, run_id: str) -> dict[str, Any]:
        tbl = self._table("hub_workflows")

        def op(conn: Any) -> dict[str, Any]:
            row = conn.execute(
                self._sql(
                    f"SELECT id, project_id, definition_id, status, target_agent_name, temporal_workflow_id, "
                    f"stages_json, created_at, updated_at FROM {tbl} WHERE id = ? AND project_id = ?"
                ),
                (run_id, project),
            ).fetchone()
            if row is None:
                raise HubBusError(404, "workflow_not_found", "workflow run not found")
            return self._wf_view(row)

        return self._execute_in_tx(op)

    def upsert_workflow(
        self,
        project: str,
        run_id: str,
        definition_id: str,
        status: str,
        stages: list[dict[str, Any]] | None = None,
        target_agent_name: str | None = None,
        temporal_workflow_id: str | None = None,
    ) -> dict[str, Any]:
        now_iso = _iso_from_ms(self._now_ms())
        stages_json = json.dumps(list(stages or []))
        tbl = self._table("hub_workflows")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            conn.execute(
                self._sql(
                    f"INSERT INTO {tbl} (id, project_id, definition_id, status, target_agent_name, "
                    "temporal_workflow_id, stages_json, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT (id) DO UPDATE SET status = excluded.status, stages_json = excluded.stages_json, "
                    "temporal_workflow_id = COALESCE(excluded.temporal_workflow_id, "
                    f"{tbl}.temporal_workflow_id), updated_at = excluded.updated_at"
                ),
                (run_id, project, definition_id, status, target_agent_name, temporal_workflow_id, stages_json, now_iso, now_iso),
            )
            row = conn.execute(
                self._sql(
                    f"SELECT id, project_id, definition_id, status, target_agent_name, temporal_workflow_id, "
                    f"stages_json, created_at, updated_at FROM {tbl} WHERE id = ?"
                ),
                (run_id,),
            ).fetchone()
            return self._wf_view(row)

        return self._execute_in_tx(op)

    def record_checkpoint(
        self,
        project: str,
        agent_id: str,
        run_id: str,
        stage_id: str,
        status: str,
        summary: str = "",
    ) -> dict[str, Any]:
        now_iso = _iso_from_ms(self._now_ms())
        tbl = self._table("hub_workflows")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            row = conn.execute(
                self._sql(
                    f"SELECT id, project_id, definition_id, status, target_agent_name, temporal_workflow_id, "
                    f"stages_json, created_at, updated_at FROM {tbl} WHERE id = ? AND project_id = ?"
                ),
                (run_id, project),
            ).fetchone()
            if row is None:
                stages = [{"id": stage_id, "status": status, "attempts": 1, "summary": summary, "updatedAt": now_iso}]
                run_status = "failed" if status == "failed" else "running"
                conn.execute(
                    self._sql(
                        f"INSERT INTO {tbl} (id, project_id, definition_id, status, target_agent_name, "
                        "temporal_workflow_id, stages_json, created_at, updated_at) "
                        "VALUES (?, ?, 'default', ?, ?, NULL, ?, ?, ?)"
                    ),
                    (run_id, project, run_status, agent_id, json.dumps(stages), now_iso, now_iso),
                )
            else:
                stages = json.loads(row[6] or "[]")
                found = False
                for st in stages:
                    if st.get("id") == stage_id:
                        st["status"] = status
                        st["attempts"] = int(st.get("attempts") or 0) + 1
                        if summary:
                            st["summary"] = summary
                        st["updatedAt"] = now_iso
                        found = True
                        break
                if not found:
                    stages.append({"id": stage_id, "status": status, "attempts": 1, "summary": summary, "updatedAt": now_iso})
                run_status = "failed" if status == "failed" else str(row[3])
                conn.execute(
                    self._sql(f"UPDATE {tbl} SET status = ?, stages_json = ?, updated_at = ? WHERE id = ?"),
                    (run_status, json.dumps(stages), now_iso, run_id),
                )
            updated = conn.execute(
                self._sql(
                    f"SELECT id, project_id, definition_id, status, target_agent_name, temporal_workflow_id, "
                    f"stages_json, created_at, updated_at FROM {tbl} WHERE id = ?"
                ),
                (run_id,),
            ).fetchone()
            return {"run": self._wf_view(updated)}

        return self._execute_in_tx(op)

    def record_wait(
        self,
        project: str,
        agent_id: str,
        run_id: str,
        stage_id: str,
        signal_key: str,
        timeout_ms: int = 3_600_000,
    ) -> dict[str, Any]:
        return self.record_checkpoint(
            project,
            agent_id,
            run_id,
            stage_id,
            "waiting",
            summary=f"waiting on signal '{signal_key}' (timeoutMs={timeout_ms})",
        )

    def record_journal(
        self,
        project: str,
        agent_id: str,
        run_id: str,
        category: str,
        area: str,
        severity: str,
        summary: str,
        stage_id: str | None = None,
        evidence: list[str] | None = None,
    ) -> dict[str, Any]:
        entry_id = _new_id("jrn")
        now_iso = _iso_from_ms(self._now_ms())
        ev_json = json.dumps(list(evidence or []))
        tbl = self._table("hub_journal")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            conn.execute(
                self._sql(
                    f"INSERT INTO {tbl} (id, project_id, run_id, agent_id, category, area, severity, "
                    "summary, stage_id, evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                ),
                (entry_id, project, run_id, agent_id, category, area, severity, summary, stage_id, ev_json, now_iso),
            )
            return {
                "entry": {
                    "id": entry_id,
                    "runId": run_id,
                    "agentId": agent_id,
                    "category": category,
                    "area": area,
                    "severity": severity,
                    "summary": summary,
                    "stageId": stage_id,
                    "evidence": list(evidence or []),
                    "createdAt": now_iso,
                }
            }

        return self._execute_in_tx(op)

    def get_improvements(self, project: str) -> dict[str, Any]:
        tbl = self._table("hub_journal")

        def op(conn: Any) -> dict[str, Any]:
            rows = conn.execute(
                self._sql(
                    f"SELECT id, run_id, category, area, severity, summary, created_at "
                    f"FROM {tbl} WHERE project_id = ? AND category IN ('error', 'lesson', 'contradiction') "
                    "ORDER BY created_at DESC LIMIT 50"
                ),
                (project,),
            ).fetchall()
            signals = [
                {
                    "id": str(r[0]),
                    "runId": str(r[1]),
                    "category": str(r[2]),
                    "area": str(r[3]),
                    "severity": str(r[4]),
                    "summary": str(r[5]),
                    "createdAt": str(r[6]),
                }
                for r in rows
            ]
            return {"project": project, "signals": signals}

        return self._execute_in_tx(op)

    def context_read(self, project: str, action: str, payload: dict[str, Any]) -> dict[str, Any]:
        requested = payload.get("project")
        if requested is not None and requested != project:
            raise HubBusError(403, "context_isolation_violation", "cross-project context access denied")
        tbl = self._table("hub_context_items")

        def op(conn: Any) -> dict[str, Any]:
            rows = conn.execute(
                self._sql(
                    f"SELECT id, kind, key_name, summary, status, authority, confidence, payload_json, created_at "
                    f"FROM {tbl} WHERE project_id = ? AND status != 'rejected' ORDER BY created_at DESC LIMIT 100"
                ),
                (project,),
            ).fetchall()
            items = [
                {
                    "id": str(r[0]),
                    "project": project,
                    "kind": str(r[1]),
                    "key": r[2],
                    "summary": str(r[3]),
                    "status": str(r[4]),
                    "authority": str(r[5]),
                    "confidence": str(r[6]),
                    "createdAt": str(r[8]),
                }
                for r in rows
            ]
            if action == "recall":
                q = str(payload.get("query") or "").strip().lower()
                matched = [it for it in items if not q or q in it["summary"].lower()]
                return {"items": matched, "unresolvedGaps": [] if matched else ["no matching context records"]}
            if action == "state":
                key = str(payload.get("key") or "")
                found = next((it for it in items if it["kind"] == "state" and it["key"] == key), None)
                return {"state": found}
            if action == "episode":
                return {"episodes": [it for it in items if it["kind"] == "episode"]}
            if action == "explain":
                target_id = str(payload.get("id") or "")
                found = next((it for it in items if it["id"] == target_id), None)
                return {"found": found is not None, "item": found, "lineage": []}
            return {
                "packet": {"project": project, "role": str(payload.get("role") or ""), "items": items},
                "audit": {"selectedIds": [it["id"] for it in items], "candidateCount": len(items)},
            }

        return self._execute_in_tx(op)

    def context_state_propose(self, project: str, payload: dict[str, Any]) -> dict[str, Any]:
        requested = payload.get("project")
        if requested is not None and requested != project:
            raise HubBusError(403, "context_isolation_violation", "cross-project context write denied")
        item_id = _new_id("ctx")
        key_name = str(payload.get("key") or "state")
        summary = str(payload.get("summary") or f"Proposed state for {key_name}")
        now_iso = _iso_from_ms(self._now_ms())
        tbl = self._table("hub_context_items")

        def op(conn: Any) -> dict[str, Any]:
            self._begin_write(conn)
            conn.execute(
                self._sql(
                    f"INSERT INTO {tbl} (id, project_id, kind, key_name, summary, status, authority, "
                    "confidence, payload_json, created_at) VALUES (?, ?, 'state', ?, ?, 'proposed', 'hypothesis', 'probable', ?, ?)"
                ),
                (item_id, project, key_name, summary, json.dumps(payload), now_iso),
            )
            return {"proposal": {"id": item_id, "project": project, "key": key_name, "summary": summary, "status": "proposed"}}

        return self._execute_in_tx(op)

    def ops_snapshot(self, project: str) -> dict[str, Any]:
        now_ms = self._now_ms()
        agents_tbl = self._table("hub_agents")
        msg_tbl = self._table("hub_messages")
        wf_tbl = self._table("hub_workflows")
        jrn_tbl = self._table("hub_journal")

        def op(conn: Any) -> dict[str, Any]:
            agent_rows = conn.execute(
                self._sql(
                    f"SELECT id, project_id, name, host, capabilities_json, status, last_seen_ms, created_at "
                    f"FROM {agents_tbl} WHERE project_id = ? ORDER BY name"
                ),
                (project,),
            ).fetchall()
            agents = [
                _agent_view(
                    agent_id=str(r[0]),
                    project_id=str(r[1]),
                    name=str(r[2]),
                    host=r[3],
                    capabilities_json=str(r[4]),
                    status=str(r[5]),
                    last_seen_ms=int(r[6]),
                    created_at=str(r[7]),
                    now_ms=now_ms,
                )
                for r in agent_rows
            ]
            open_msgs = conn.execute(
                self._sql(
                    f"SELECT COUNT(*) FROM {msg_tbl} "
                    "WHERE project_id = ? AND status IN ('queued', 'delivered') AND expires_at_ms > ?"
                ),
                (project, now_ms),
            ).fetchone()[0]
            wf_rows = conn.execute(
                self._sql(
                    f"SELECT id, project_id, definition_id, status, target_agent_name, temporal_workflow_id, "
                    f"stages_json, created_at, updated_at FROM {wf_tbl} WHERE project_id = ? ORDER BY updated_at DESC LIMIT 50"
                ),
                (project,),
            ).fetchall()
            runs = [self._wf_view(r) for r in wf_rows]
            plan_rows = conn.execute(
                self._sql(
                    f"SELECT id, run_id, summary, severity, created_at FROM {jrn_tbl} "
                    "WHERE project_id = ? AND category = 'plan' ORDER BY created_at DESC LIMIT 25"
                ),
                (project,),
            ).fetchall()
            plans = [
                {"id": str(r[0]), "runId": str(r[1]), "summary": str(r[2]), "severity": str(r[3]), "createdAt": str(r[4])}
                for r in plan_rows
            ]
            return {
                "project": project,
                "fetchedAt": _iso_from_ms(now_ms),
                "agents": agents,
                "openMessageTotal": int(open_msgs),
                "runTotal": len(runs),
                "runs": runs,
                "plans": plans,
            }

        return self._execute_in_tx(op)


class SqliteHubBus(_BaseHubBus):
    """SQLite-backed HubBus for deterministic unit tests and offline single-node mode."""

    placeholder = "?"

    def __init__(self, path: str = ":memory:", *, now: Callable[[], int] | None = None) -> None:
        self.now_fn = now or (lambda: int(time.time() * 1000))
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS hub_project_tokens (
                  project_id TEXT PRIMARY KEY,
                  tenant_id TEXT NOT NULL,
                  token_sha256 TEXT NOT NULL,
                  created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS hub_agents (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL,
                  name TEXT NOT NULL,
                  key_sha256 TEXT NOT NULL,
                  host TEXT,
                  capabilities_json TEXT NOT NULL,
                  status TEXT NOT NULL,
                  last_seen_ms INTEGER NOT NULL,
                  created_at TEXT NOT NULL,
                  UNIQUE (project_id, name)
                );
                CREATE TABLE IF NOT EXISTS hub_messages (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL,
                  sender_id TEXT NOT NULL,
                  sender_name TEXT NOT NULL,
                  target_id TEXT NOT NULL,
                  target_name TEXT NOT NULL,
                  content TEXT NOT NULL,
                  delivery TEXT NOT NULL,
                  status TEXT NOT NULL,
                  idempotency_key TEXT,
                  reply_content TEXT,
                  workflow_context_json TEXT,
                  created_at_ms INTEGER NOT NULL,
                  expires_at_ms INTEGER NOT NULL,
                  updated_at_ms INTEGER NOT NULL
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_hub_messages_idemp
                  ON hub_messages (project_id, sender_id, idempotency_key)
                  WHERE idempotency_key IS NOT NULL;
                CREATE TABLE IF NOT EXISTS hub_fencing (
                  project_id TEXT PRIMARY KEY,
                  last_token INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS hub_leases (
                  project_id TEXT NOT NULL,
                  resource TEXT NOT NULL,
                  holder_id TEXT NOT NULL,
                  fencing_token INTEGER NOT NULL,
                  expires_at_ms INTEGER NOT NULL,
                  updated_at_ms INTEGER NOT NULL,
                  PRIMARY KEY (project_id, resource)
                );
                CREATE TABLE IF NOT EXISTS hub_workflows (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL,
                  definition_id TEXT NOT NULL,
                  status TEXT NOT NULL,
                  target_agent_name TEXT,
                  temporal_workflow_id TEXT,
                  stages_json TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS hub_journal (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL,
                  run_id TEXT NOT NULL,
                  agent_id TEXT NOT NULL,
                  category TEXT NOT NULL,
                  area TEXT NOT NULL,
                  severity TEXT NOT NULL,
                  summary TEXT NOT NULL,
                  stage_id TEXT,
                  evidence_json TEXT NOT NULL,
                  created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS hub_context_items (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL,
                  kind TEXT NOT NULL,
                  key_name TEXT,
                  summary TEXT NOT NULL,
                  status TEXT NOT NULL,
                  authority TEXT NOT NULL,
                  confidence TEXT NOT NULL,
                  payload_json TEXT NOT NULL,
                  created_at TEXT NOT NULL
                );
                """
            )

    def _begin_write(self, conn: Any) -> None:
        conn.execute("SAVEPOINT hub_tx")

    def _execute_in_tx(self, fn: Callable[[Any], Any]) -> Any:
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                result = fn(self._conn)
                self._conn.execute("COMMIT")
                return result
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

    def close(self) -> None:
        with self._lock:
            self._conn.close()


class PostgresHubBus(_BaseHubBus):
    """PostgreSQL-backed HubBus storing state inside kxmd_registry.hub_*."""

    placeholder = "%s"

    def __init__(
        self,
        connect: Callable[[], psycopg.Connection],
        *,
        now: Callable[[], int] | None = None,
    ) -> None:
        self._connect = connect
        self.now_fn = now or (lambda: int(time.time() * 1000))

    def _table(self, name: str) -> str:
        return f"kxmd_registry.{name}"

    def _lock_clause(self) -> str:
        return " FOR UPDATE"

    def _execute_in_tx(self, fn: Callable[[Any], Any]) -> Any:
        with self._connect() as conn:
            result = fn(conn)
            conn.commit()
            return result
