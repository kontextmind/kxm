"""Temporal Saga lifecycle workflows and offline simulator for KXMD workspaces.

Clean-Slate Pillar 2: Replace imperative god-container provisioning scripts with
durable, idempotent Temporal Saga workflows and compensating actions so failures
at any step leave zero orphan microVMs, routes, CoW volumes, or quota holds.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import re
from typing import Any, Callable, Mapping, Sequence

from temporalio import activity, workflow
from temporalio.client import Client

from kxmd_control.account import AccountTarget

DEFAULT_LIFECYCLE_TASK_QUEUE = "kxmd-lifecycle"
DEFAULT_PRIMARY_IDLE_SECONDS = 172_800
DEFAULT_SECONDARY_IDLE_SECONDS = 86_400
DEFAULT_BUSY_LOAD_THRESHOLD = 0.20

ORG_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{1,47}\Z")
SLUG_RE = re.compile(r"^[a-z][a-z0-9-]{0,47}\Z")
OWNER_ID_RE = re.compile(r"^[a-z][a-z0-9_.-]{0,47}\Z")
SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}\Z")
VERSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,47}\Z")

PROVISION_STEPS = (
    ("allocate_org_route", "release_org_route"),
    ("prepare_cow_volume", "delete_cow_volume"),
    ("boot_microvm_ro_base", "terminate_microvm"),
    ("activate_dynamic_edge", "deactivate_dynamic_edge"),
)


class LifecycleValidationError(ValueError):
    """Raised when a lifecycle workflow input violates naming or bounds rules."""


class SagaStepError(RuntimeError):
    """Raised when a saga forward step fails during simulation or execution."""

    def __init__(self, step_name: str, message: str) -> None:
        super().__init__(f"{step_name}: {message}")
        self.step_name = step_name
        self.message = message


def _require_match(value: str, pattern: re.Pattern[str], field_name: str) -> str:
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise LifecycleValidationError(f"invalid {field_name}")
    return value


def _require_int_range(value: int, low: int, high: int, field_name: str) -> int:
    if type(value) is not int or not (low <= value <= high):
        raise LifecycleValidationError(f"{field_name} must be an integer in [{low}, {high}]")
    return value


@dataclass(frozen=True)
class ProvisionWorkspaceInput:
    org_id: str
    workspace_slug: str
    owner_id: str
    plan_tier: str
    ro_base_version: str
    idempotency_key: str
    vcpus: int = 2
    memory_mib: int = 2048
    disk_gib: int = 32
    ip_hint: str | None = None

    def validate(self) -> None:
        _require_match(self.org_id, ORG_ID_RE, "org_id")
        _require_match(self.workspace_slug, SLUG_RE, "workspace_slug")
        _require_match(self.owner_id, OWNER_ID_RE, "owner_id")
        _require_match(self.plan_tier, VERSION_RE, "plan_tier")
        _require_match(self.ro_base_version, VERSION_RE, "ro_base_version")
        _require_match(self.idempotency_key, SAFE_TOKEN_RE, "idempotency_key")
        _require_int_range(self.vcpus, 1, 32, "vcpus")
        _require_int_range(self.memory_mib, 256, 65536, "memory_mib")
        _require_int_range(self.disk_gib, 4, 512, "disk_gib")
        if self.ip_hint is not None:
            if not isinstance(self.ip_hint, str) or not re.fullmatch(
                r"(?:\d{1,3}\.){3}\d{1,3}", self.ip_hint
            ):
                raise LifecycleValidationError("invalid ip_hint")


@dataclass(frozen=True)
class DestroyWorkspaceInput:
    org_id: str
    workspace_slug: str
    idempotency_key: str
    snapshot_before_destroy: bool = False
    keep_cow_volume: bool = False

    def validate(self) -> None:
        _require_match(self.org_id, ORG_ID_RE, "org_id")
        _require_match(self.workspace_slug, SLUG_RE, "workspace_slug")
        _require_match(self.idempotency_key, SAFE_TOKEN_RE, "idempotency_key")


@dataclass(frozen=True)
class DestroyTenantInput:
    org_id: str
    workspace_slugs: tuple[str, ...]
    idempotency_key: str
    purge_billing: bool = True
    revoke_tokens: bool = True

    def validate(self) -> None:
        _require_match(self.org_id, ORG_ID_RE, "org_id")
        _require_match(self.idempotency_key, SAFE_TOKEN_RE, "idempotency_key")
        seen: set[str] = set()
        for slug in self.workspace_slugs:
            _require_match(slug, SLUG_RE, "workspace_slug")
            if slug in seen:
                raise LifecycleValidationError(f"duplicate workspace_slug: {slug}")
            seen.add(slug)


@dataclass(frozen=True)
class IdleWorkspaceCandidate:
    org_id: str
    workspace_slug: str
    is_primary: bool
    idle_seconds: int
    pinned: bool = False
    is_canary: bool = False
    active_connections: int = 0
    load_1m: float = 0.0
    state: str = "running"


@dataclass(frozen=True)
class IdleWorkspaceSweepInput:
    candidates: tuple[IdleWorkspaceCandidate, ...]
    primary_idle_seconds: int = DEFAULT_PRIMARY_IDLE_SECONDS
    secondary_idle_seconds: int = DEFAULT_SECONDARY_IDLE_SECONDS
    busy_load_threshold: float = DEFAULT_BUSY_LOAD_THRESHOLD
    stop_paired_bot: bool = False

    def validate(self) -> None:
        _require_int_range(self.primary_idle_seconds, 60, 31_536_000, "primary_idle_seconds")
        _require_int_range(self.secondary_idle_seconds, 60, 31_536_000, "secondary_idle_seconds")
        if self.busy_load_threshold < 0:
            raise LifecycleValidationError("busy_load_threshold must be non-negative")
        for candidate in self.candidates:
            _require_match(candidate.org_id, ORG_ID_RE, "org_id")
            _require_match(candidate.workspace_slug, SLUG_RE, "workspace_slug")


@dataclass(frozen=True)
class SagaStep:
    name: str
    action: Callable[[dict[str, Any]], dict[str, Any]]
    compensate_name: str | None = None
    compensate: Callable[[dict[str, Any]], Any] | None = None


@dataclass
class SagaExecutionResult:
    workflow_name: str
    status: str  # "succeeded" | "compensated" | "compensation_failed"
    completed_steps: list[str] = field(default_factory=list)
    compensated_steps: list[str] = field(default_factory=list)
    failed_step: str | None = None
    error: str | None = None
    compensation_errors: dict[str, str] = field(default_factory=dict)
    outputs: dict[str, dict[str, Any]] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "workflowName": self.workflow_name,
            "status": self.status,
            "completedSteps": list(self.completed_steps),
            "compensatedSteps": list(self.compensated_steps),
            "failedStep": self.failed_step,
            "error": self.error,
            "compensationErrors": dict(self.compensation_errors),
            "outputs": {k: dict(v) for k, v in self.outputs.items()},
        }


# ---------------------------------------------------------------------------
# Pure planning helpers (safe for API preview endpoints and tests)
# ---------------------------------------------------------------------------


def build_provision_plan(payload: ProvisionWorkspaceInput) -> list[dict[str, Any]]:
    payload.validate()
    return [
        {
            "step": "allocate_org_route",
            "compensate": "release_org_route",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
            "ipHint": payload.ip_hint,
        },
        {
            "step": "prepare_cow_volume",
            "compensate": "delete_cow_volume",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
            "roBaseVersion": payload.ro_base_version,
            "diskGib": payload.disk_gib,
        },
        {
            "step": "boot_microvm_ro_base",
            "compensate": "terminate_microvm",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
            "roBaseVersion": payload.ro_base_version,
            "vcpus": payload.vcpus,
            "memoryMib": payload.memory_mib,
        },
        {
            "step": "activate_dynamic_edge",
            "compensate": "deactivate_dynamic_edge",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
            "planTier": payload.plan_tier,
        },
    ]


def build_destroy_workspace_plan(payload: DestroyWorkspaceInput) -> list[dict[str, Any]]:
    payload.validate()
    steps: list[dict[str, Any]] = [
        {
            "step": "deactivate_dynamic_edge",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
        }
    ]
    if payload.snapshot_before_destroy:
        steps.append(
            {
                "step": "snapshot_cow_volume",
                "orgId": payload.org_id,
                "workspaceSlug": payload.workspace_slug,
            }
        )
    steps.append(
        {
            "step": "terminate_microvm",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
        }
    )
    if not payload.keep_cow_volume:
        steps.append(
            {
                "step": "delete_cow_volume",
                "orgId": payload.org_id,
                "workspaceSlug": payload.workspace_slug,
            }
        )
    steps.append(
        {
            "step": "release_org_route",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
        }
    )
    return steps


def build_destroy_tenant_plan(payload: DestroyTenantInput) -> list[dict[str, Any]]:
    payload.validate()
    steps: list[dict[str, Any]] = []
    if payload.revoke_tokens:
        steps.append({"step": "revoke_tenant_tokens", "orgId": payload.org_id})
    for slug in payload.workspace_slugs:
        steps.append(
            {
                "step": "destroy_tenant_workspace",
                "orgId": payload.org_id,
                "workspaceSlug": slug,
            }
        )
    if payload.purge_billing:
        steps.append({"step": "cancel_tenant_billing", "orgId": payload.org_id})
    steps.append({"step": "purge_tenant_metadata", "orgId": payload.org_id})
    return steps


def evaluate_idle_candidate(
    candidate: IdleWorkspaceCandidate,
    *,
    primary_idle_seconds: int = DEFAULT_PRIMARY_IDLE_SECONDS,
    secondary_idle_seconds: int = DEFAULT_SECONDARY_IDLE_SECONDS,
    busy_load_threshold: float = DEFAULT_BUSY_LOAD_THRESHOLD,
) -> dict[str, Any]:
    """Classify one workspace candidate as stop/skip with explicit reason."""
    limit = primary_idle_seconds if candidate.is_primary else secondary_idle_seconds
    base = {
        "orgId": candidate.org_id,
        "workspaceSlug": candidate.workspace_slug,
        "isPrimary": candidate.is_primary,
        "idleLimitSeconds": limit,
        "idleSeconds": candidate.idle_seconds,
    }
    if candidate.state != "running":
        return {**base, "action": "skip", "reason": "already_stopped"}
    if candidate.is_canary:
        return {**base, "action": "skip", "reason": "canary"}
    if candidate.pinned:
        return {**base, "action": "skip", "reason": "pinned"}
    if candidate.active_connections > 0 or candidate.load_1m >= busy_load_threshold:
        return {**base, "action": "skip", "reason": "busy"}
    if candidate.idle_seconds >= limit:
        return {**base, "action": "stop", "reason": "idle_timeout_exceeded"}
    return {**base, "action": "skip", "reason": "within_idle_window"}


# ---------------------------------------------------------------------------
# Temporal activities
# ---------------------------------------------------------------------------


@activity.defn
async def allocate_org_route_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "allocate_org_route",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "routeKey": f"{step_input['org_id']}/{step_input['workspace_slug']}",
        "status": "allocated",
    }


@activity.defn
async def release_org_route_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "release_org_route",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "status": "released",
    }


@activity.defn
async def prepare_cow_volume_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "prepare_cow_volume",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "cowVolume": f"cow-{step_input['org_id']}-{step_input['workspace_slug']}",
        "roBaseVersion": step_input["ro_base_version"],
        "status": "prepared",
    }


@activity.defn
async def delete_cow_volume_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "delete_cow_volume",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "status": "deleted",
    }


@activity.defn
async def snapshot_cow_volume_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "snapshot_cow_volume",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "snapshotId": f"snap-{step_input['workspace_slug']}-{step_input['idempotency_key'][:12]}",
        "status": "snapshotted",
    }


@activity.defn
async def boot_microvm_ro_base_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "boot_microvm_ro_base",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "vmId": f"vm-{step_input['org_id']}-{step_input['workspace_slug']}",
        "roBaseVersion": step_input["ro_base_version"],
        "status": "running",
    }


@activity.defn
async def terminate_microvm_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "terminate_microvm",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "status": "terminated",
    }


@activity.defn
async def activate_dynamic_edge_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "activate_dynamic_edge",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "edgeState": "active",
        "status": "active",
    }


@activity.defn
async def deactivate_dynamic_edge_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "deactivate_dynamic_edge",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "edgeState": "removed",
        "status": "deactivated",
    }


@activity.defn
async def revoke_tenant_tokens_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {"step": "revoke_tenant_tokens", "orgId": step_input["org_id"], "status": "revoked"}


@activity.defn
async def destroy_tenant_workspace_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "destroy_tenant_workspace",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "status": "destroyed",
    }


@activity.defn
async def cancel_tenant_billing_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {"step": "cancel_tenant_billing", "orgId": step_input["org_id"], "status": "cancelled"}


@activity.defn
async def purge_tenant_metadata_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {"step": "purge_tenant_metadata", "orgId": step_input["org_id"], "status": "purged"}


@activity.defn
async def stop_idle_workspace_activity(step_input: dict[str, Any]) -> dict[str, Any]:
    return {
        "step": "stop_idle_workspace",
        "orgId": step_input["org_id"],
        "workspaceSlug": step_input["workspace_slug"],
        "stopPairedBot": bool(step_input.get("stop_paired_bot", False)),
        "status": "stopped",
    }


# ---------------------------------------------------------------------------
# Temporal Saga Workflows
# ---------------------------------------------------------------------------


@workflow.defn
class ProvisionWorkspaceSagaWorkflow:
    """Durable Saga provisioning: route -> CoW volume -> RO-base microVM -> edge."""

    def __init__(self) -> None:
        self._status = "pending"
        self._completed: list[str] = []
        self._compensated: list[str] = []

    @workflow.run
    async def run(self, payload: ProvisionWorkspaceInput) -> dict[str, Any]:
        payload.validate()
        ctx: dict[str, Any] = {
            "org_id": payload.org_id,
            "workspace_slug": payload.workspace_slug,
            "owner_id": payload.owner_id,
            "plan_tier": payload.plan_tier,
            "ro_base_version": payload.ro_base_version,
            "idempotency_key": payload.idempotency_key,
            "vcpus": payload.vcpus,
            "memory_mib": payload.memory_mib,
            "disk_gib": payload.disk_gib,
            "ip_hint": payload.ip_hint,
        }
        pipeline = (
            ("allocate_org_route", allocate_org_route_activity, "release_org_route", release_org_route_activity),
            ("prepare_cow_volume", prepare_cow_volume_activity, "delete_cow_volume", delete_cow_volume_activity),
            ("boot_microvm_ro_base", boot_microvm_ro_base_activity, "terminate_microvm", terminate_microvm_activity),
            ("activate_dynamic_edge", activate_dynamic_edge_activity, "deactivate_dynamic_edge", deactivate_dynamic_edge_activity),
        )
        compensators: list[tuple[str, Any]] = []
        outputs: dict[str, dict[str, Any]] = {}
        compensation_errors: dict[str, str] = {}
        self._status = "running"

        for step_name, forward_act, comp_name, comp_act in pipeline:
            try:
                result = await workflow.execute_activity(
                    forward_act,
                    ctx,
                    start_to_close_timeout=workflow.timedelta(minutes=2),
                )
                outputs[step_name] = dict(result)
                self._completed.append(step_name)
                compensators.append((comp_name, comp_act))
            except Exception as exc:
                self._status = "compensating"
                for rollback_name, rollback_act in reversed(compensators):
                    try:
                        await workflow.execute_activity(
                            rollback_act,
                            ctx,
                            start_to_close_timeout=workflow.timedelta(minutes=2),
                        )
                        self._compensated.append(rollback_name)
                    except Exception as comp_exc:
                        compensation_errors[rollback_name] = str(comp_exc)
                self._status = "compensation_failed" if compensation_errors else "compensated"
                return {
                    "workflowName": "ProvisionWorkspaceSagaWorkflow",
                    "workflowId": f"kxmd-prov-{payload.idempotency_key}",
                    "orgId": payload.org_id,
                    "workspaceSlug": payload.workspace_slug,
                    "status": self._status,
                    "completedSteps": list(self._completed),
                    "compensatedSteps": list(self._compensated),
                    "failedStep": step_name,
                    "error": str(exc),
                    "compensationErrors": compensation_errors,
                    "outputs": outputs,
                }

        self._status = "succeeded"
        return {
            "workflowName": "ProvisionWorkspaceSagaWorkflow",
            "workflowId": f"kxmd-prov-{payload.idempotency_key}",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
            "status": self._status,
            "completedSteps": list(self._completed),
            "compensatedSteps": list(self._compensated),
            "failedStep": None,
            "error": None,
            "compensationErrors": {},
            "outputs": outputs,
        }

    @workflow.query
    def current_status(self) -> dict[str, Any]:
        return {
            "status": self._status,
            "completedSteps": list(self._completed),
            "compensatedSteps": list(self._compensated),
        }


@workflow.defn
class DestroyWorkspaceSagaWorkflow:
    """Ordered teardown of one workspace with optional pre-destroy CoW snapshot."""

    def __init__(self) -> None:
        self._status = "pending"
        self._completed: list[str] = []

    @workflow.run
    async def run(self, payload: DestroyWorkspaceInput) -> dict[str, Any]:
        payload.validate()
        ctx: dict[str, Any] = {
            "org_id": payload.org_id,
            "workspace_slug": payload.workspace_slug,
            "idempotency_key": payload.idempotency_key,
        }
        steps: list[tuple[str, Any]] = [("deactivate_dynamic_edge", deactivate_dynamic_edge_activity)]
        if payload.snapshot_before_destroy:
            steps.append(("snapshot_cow_volume", snapshot_cow_volume_activity))
        steps.append(("terminate_microvm", terminate_microvm_activity))
        if not payload.keep_cow_volume:
            steps.append(("delete_cow_volume", delete_cow_volume_activity))
        steps.append(("release_org_route", release_org_route_activity))

        outputs: dict[str, dict[str, Any]] = {}
        self._status = "running"
        for step_name, act in steps:
            result = await workflow.execute_activity(
                act,
                ctx,
                start_to_close_timeout=workflow.timedelta(minutes=2),
            )
            outputs[step_name] = dict(result)
            self._completed.append(step_name)

        self._status = "succeeded"
        return {
            "workflowName": "DestroyWorkspaceSagaWorkflow",
            "workflowId": f"kxmd-destroy-ws-{payload.idempotency_key}",
            "orgId": payload.org_id,
            "workspaceSlug": payload.workspace_slug,
            "status": self._status,
            "completedSteps": list(self._completed),
            "outputs": outputs,
        }

    @workflow.query
    def current_status(self) -> dict[str, Any]:
        return {"status": self._status, "completedSteps": list(self._completed)}


@workflow.defn
class DestroyTenantSagaWorkflow:
    """Ordered offboarding of an entire tenant and all owned workspaces."""

    def __init__(self) -> None:
        self._status = "pending"
        self._completed: list[str] = []

    @workflow.run
    async def run(self, payload: DestroyTenantInput) -> dict[str, Any]:
        payload.validate()
        outputs: dict[str, dict[str, Any]] = {}
        self._status = "running"

        if payload.revoke_tokens:
            res = await workflow.execute_activity(
                revoke_tenant_tokens_activity,
                {"org_id": payload.org_id, "idempotency_key": payload.idempotency_key},
                start_to_close_timeout=workflow.timedelta(minutes=1),
            )
            outputs["revoke_tenant_tokens"] = dict(res)
            self._completed.append("revoke_tenant_tokens")

        for slug in payload.workspace_slugs:
            res = await workflow.execute_activity(
                destroy_tenant_workspace_activity,
                {
                    "org_id": payload.org_id,
                    "workspace_slug": slug,
                    "idempotency_key": payload.idempotency_key,
                },
                start_to_close_timeout=workflow.timedelta(minutes=3),
            )
            step_key = f"destroy_tenant_workspace:{slug}"
            outputs[step_key] = dict(res)
            self._completed.append(step_key)

        if payload.purge_billing:
            res = await workflow.execute_activity(
                cancel_tenant_billing_activity,
                {"org_id": payload.org_id, "idempotency_key": payload.idempotency_key},
                start_to_close_timeout=workflow.timedelta(minutes=2),
            )
            outputs["cancel_tenant_billing"] = dict(res)
            self._completed.append("cancel_tenant_billing")

        res = await workflow.execute_activity(
            purge_tenant_metadata_activity,
            {"org_id": payload.org_id, "idempotency_key": payload.idempotency_key},
            start_to_close_timeout=workflow.timedelta(minutes=2),
        )
        outputs["purge_tenant_metadata"] = dict(res)
        self._completed.append("purge_tenant_metadata")

        self._status = "succeeded"
        return {
            "workflowName": "DestroyTenantSagaWorkflow",
            "workflowId": f"kxmd-destroy-tenant-{payload.idempotency_key}",
            "orgId": payload.org_id,
            "status": self._status,
            "completedSteps": list(self._completed),
            "outputs": outputs,
        }

    @workflow.query
    def current_status(self) -> dict[str, Any]:
        return {"status": self._status, "completedSteps": list(self._completed)}


@workflow.defn
class IdleWorkspaceSweepWorkflow:
    """Scale-to-zero sweep stopping unpinned idle workspaces cleanly."""

    def __init__(self) -> None:
        self._status = "pending"
        self._stopped: list[str] = []

    @workflow.run
    async def run(self, payload: IdleWorkspaceSweepInput) -> dict[str, Any]:
        payload.validate()
        self._status = "running"
        decisions: list[dict[str, Any]] = []
        for candidate in payload.candidates:
            decision = evaluate_idle_candidate(
                candidate,
                primary_idle_seconds=payload.primary_idle_seconds,
                secondary_idle_seconds=payload.secondary_idle_seconds,
                busy_load_threshold=payload.busy_load_threshold,
            )
            if decision["action"] == "stop":
                await workflow.execute_activity(
                    stop_idle_workspace_activity,
                    {
                        "org_id": candidate.org_id,
                        "workspace_slug": candidate.workspace_slug,
                        "stop_paired_bot": payload.stop_paired_bot,
                    },
                    start_to_close_timeout=workflow.timedelta(minutes=2),
                )
                self._stopped.append(f"{candidate.org_id}/{candidate.workspace_slug}")
            decisions.append(decision)
        self._status = "succeeded"
        return {
            "workflowName": "IdleWorkspaceSweepWorkflow",
            "status": self._status,
            "stopped": list(self._stopped),
            "decisions": decisions,
        }

    @workflow.query
    def current_status(self) -> dict[str, Any]:
        return {"status": self._status, "stopped": list(self._stopped)}


LIFECYCLE_WORKFLOWS = (
    ProvisionWorkspaceSagaWorkflow,
    DestroyWorkspaceSagaWorkflow,
    DestroyTenantSagaWorkflow,
    IdleWorkspaceSweepWorkflow,
)

LIFECYCLE_ACTIVITIES = (
    allocate_org_route_activity,
    release_org_route_activity,
    prepare_cow_volume_activity,
    delete_cow_volume_activity,
    snapshot_cow_volume_activity,
    boot_microvm_ro_base_activity,
    terminate_microvm_activity,
    activate_dynamic_edge_activity,
    deactivate_dynamic_edge_activity,
    revoke_tenant_tokens_activity,
    destroy_tenant_workspace_activity,
    cancel_tenant_billing_activity,
    purge_tenant_metadata_activity,
    stop_idle_workspace_activity,
)


# ---------------------------------------------------------------------------
# In-process deterministic SagaRunner for offline compensation testing
# ---------------------------------------------------------------------------


class SagaRunner:
    """Deterministic in-process Saga executor with full reverse compensation.

    Maintains an in-memory resource ledger (`routes`, `cow_volumes`, `microvms`,
    `edge_routes`, `snapshots`, `quotas_held`, `revoked_orgs`,
    `cancelled_billing`, `purged_orgs`, `stopped_workspaces`, `call_log`) so
    offline tests can verify zero orphan state after failure at any step.
    """

    def __init__(
        self,
        *,
        fail_at: str | None = None,
        fail_compensations: set[str] | frozenset[str] | None = None,
        step_overrides: Mapping[str, Callable[[dict[str, Any]], dict[str, Any]]] | None = None,
    ) -> None:
        self.fail_at = fail_at
        self.fail_compensations = frozenset(fail_compensations or ())
        self.step_overrides = dict(step_overrides or {})
        self.routes: set[tuple[str, str]] = set()
        self.cow_volumes: set[tuple[str, str]] = set()
        self.microvms: set[tuple[str, str]] = set()
        self.edge_routes: set[tuple[str, str]] = set()
        self.quotas_held: set[tuple[str, str]] = set()
        self.snapshots: list[str] = []
        self.revoked_orgs: set[str] = set()
        self.cancelled_billing: set[str] = set()
        self.purged_orgs: set[str] = set()
        self.stopped_workspaces: set[tuple[str, str]] = set()
        self.call_log: list[str] = []

    def execute(
        self,
        workflow_name: str,
        steps: Sequence[SagaStep],
        context: dict[str, Any],
    ) -> SagaExecutionResult:
        result = SagaExecutionResult(workflow_name=workflow_name, status="running")
        executed: list[SagaStep] = []

        for step in steps:
            self.call_log.append(f"do:{step.name}")
            try:
                if self.fail_at == step.name:
                    raise SagaStepError(step.name, "injected failure")
                handler = self.step_overrides.get(step.name, step.action)
                out = handler(context)
                result.outputs[step.name] = dict(out) if isinstance(out, dict) else {"value": out}
                result.completed_steps.append(step.name)
                executed.append(step)
            except Exception as exc:
                result.failed_step = step.name
                result.error = str(exc)
                for done_step in reversed(executed):
                    if done_step.compensate is None:
                        continue
                    comp_name = done_step.compensate_name or f"compensate_{done_step.name}"
                    self.call_log.append(f"undo:{comp_name}")
                    try:
                        if comp_name in self.fail_compensations:
                            raise SagaStepError(comp_name, "injected compensation failure")
                        done_step.compensate(context)
                        result.compensated_steps.append(comp_name)
                    except Exception as comp_exc:
                        result.compensation_errors[comp_name] = str(comp_exc)
                result.status = "compensation_failed" if result.compensation_errors else "compensated"
                return result

        result.status = "succeeded"
        return result

    def provision_workspace(self, payload: ProvisionWorkspaceInput) -> SagaExecutionResult:
        payload.validate()
        key = (payload.org_id, payload.workspace_slug)
        ctx: dict[str, Any] = {
            "org_id": payload.org_id,
            "workspace_slug": payload.workspace_slug,
            "owner_id": payload.owner_id,
            "plan_tier": payload.plan_tier,
            "ro_base_version": payload.ro_base_version,
            "idempotency_key": payload.idempotency_key,
            "vcpus": payload.vcpus,
            "memory_mib": payload.memory_mib,
            "disk_gib": payload.disk_gib,
            "ip_hint": payload.ip_hint,
        }

        def do_allocate_route(c: dict[str, Any]) -> dict[str, Any]:
            self.routes.add(key)
            self.quotas_held.add(key)
            return {"routeKey": f"{c['org_id']}/{c['workspace_slug']}", "status": "allocated"}

        def undo_allocate_route(_c: dict[str, Any]) -> None:
            self.routes.discard(key)
            self.quotas_held.discard(key)

        def do_prepare_cow(c: dict[str, Any]) -> dict[str, Any]:
            self.cow_volumes.add(key)
            return {"cowVolume": f"cow-{c['org_id']}-{c['workspace_slug']}", "status": "prepared"}

        def undo_prepare_cow(_c: dict[str, Any]) -> None:
            self.cow_volumes.discard(key)

        def do_boot_vm(c: dict[str, Any]) -> dict[str, Any]:
            self.microvms.add(key)
            return {"vmId": f"vm-{c['org_id']}-{c['workspace_slug']}", "status": "running"}

        def undo_boot_vm(_c: dict[str, Any]) -> None:
            self.microvms.discard(key)

        def do_activate_edge(_c: dict[str, Any]) -> dict[str, Any]:
            self.edge_routes.add(key)
            return {"edgeState": "active", "status": "active"}

        def undo_activate_edge(_c: dict[str, Any]) -> None:
            self.edge_routes.discard(key)

        steps = (
            SagaStep("allocate_org_route", do_allocate_route, "release_org_route", undo_allocate_route),
            SagaStep("prepare_cow_volume", do_prepare_cow, "delete_cow_volume", undo_prepare_cow),
            SagaStep("boot_microvm_ro_base", do_boot_vm, "terminate_microvm", undo_boot_vm),
            SagaStep("activate_dynamic_edge", do_activate_edge, "deactivate_dynamic_edge", undo_activate_edge),
        )
        return self.execute("ProvisionWorkspaceSagaWorkflow", steps, ctx)

    def destroy_workspace(self, payload: DestroyWorkspaceInput) -> SagaExecutionResult:
        payload.validate()
        key = (payload.org_id, payload.workspace_slug)
        ctx = {
            "org_id": payload.org_id,
            "workspace_slug": payload.workspace_slug,
            "idempotency_key": payload.idempotency_key,
        }
        steps: list[SagaStep] = [
            SagaStep(
                "deactivate_dynamic_edge",
                lambda _c: (self.edge_routes.discard(key) or {"status": "deactivated"}),
            )
        ]
        if payload.snapshot_before_destroy:
            def do_snap(c: dict[str, Any]) -> dict[str, Any]:
                snap = f"snap-{c['org_id']}-{c['workspace_slug']}-{c['idempotency_key'][:12]}"
                self.snapshots.append(snap)
                return {"snapshotId": snap, "status": "snapshotted"}

            steps.append(SagaStep("snapshot_cow_volume", do_snap))
        steps.append(
            SagaStep(
                "terminate_microvm",
                lambda _c: (self.microvms.discard(key) or {"status": "terminated"}),
            )
        )
        if not payload.keep_cow_volume:
            steps.append(
                SagaStep(
                    "delete_cow_volume",
                    lambda _c: (self.cow_volumes.discard(key) or {"status": "deleted"}),
                )
            )
        steps.append(
            SagaStep(
                "release_org_route",
                lambda _c: (
                    self.routes.discard(key)
                    or self.quotas_held.discard(key)
                    or {"status": "released"}
                ),
            )
        )
        return self.execute("DestroyWorkspaceSagaWorkflow", steps, ctx)

    def destroy_tenant(self, payload: DestroyTenantInput) -> SagaExecutionResult:
        payload.validate()
        ctx = {"org_id": payload.org_id, "idempotency_key": payload.idempotency_key}
        steps: list[SagaStep] = []
        if payload.revoke_tokens:
            steps.append(
                SagaStep(
                    "revoke_tenant_tokens",
                    lambda _c: (self.revoked_orgs.add(payload.org_id) or {"status": "revoked"}),
                )
            )
        for slug in payload.workspace_slugs:
            def _make_destroy(target_slug: str) -> Callable[[dict[str, Any]], dict[str, Any]]:
                def _do(_c: dict[str, Any]) -> dict[str, Any]:
                    sub = self.destroy_workspace(
                        DestroyWorkspaceInput(
                            org_id=payload.org_id,
                            workspace_slug=target_slug,
                            idempotency_key=f"{payload.idempotency_key}-{target_slug}",
                        )
                    )
                    return sub.to_dict()

                return _do

            steps.append(SagaStep(f"destroy_tenant_workspace:{slug}", _make_destroy(slug)))
        if payload.purge_billing:
            steps.append(
                SagaStep(
                    "cancel_tenant_billing",
                    lambda _c: (self.cancelled_billing.add(payload.org_id) or {"status": "cancelled"}),
                )
            )
        steps.append(
            SagaStep(
                "purge_tenant_metadata",
                lambda _c: (self.purged_orgs.add(payload.org_id) or {"status": "purged"}),
            )
        )
        return self.execute("DestroyTenantSagaWorkflow", steps, ctx)

    def sweep_idle_workspaces(self, payload: IdleWorkspaceSweepInput) -> dict[str, Any]:
        payload.validate()
        stopped: list[str] = []
        decisions: list[dict[str, Any]] = []
        for candidate in payload.candidates:
            decision = evaluate_idle_candidate(
                candidate,
                primary_idle_seconds=payload.primary_idle_seconds,
                secondary_idle_seconds=payload.secondary_idle_seconds,
                busy_load_threshold=payload.busy_load_threshold,
            )
            if decision["action"] == "stop":
                key = (candidate.org_id, candidate.workspace_slug)
                self.microvms.discard(key)
                self.stopped_workspaces.add(key)
                stopped.append(f"{candidate.org_id}/{candidate.workspace_slug}")
            decisions.append(decision)
        return {
            "workflowName": "IdleWorkspaceSweepWorkflow",
            "status": "succeeded",
            "stopped": stopped,
            "decisions": decisions,
        }


class LiveLifecycleDispatcher:
    """Starts lifecycle saga workflows in the fixed kxmd Temporal namespace."""

    def __init__(self, target: AccountTarget, task_queue: str = DEFAULT_LIFECYCLE_TASK_QUEUE) -> None:
        self._target = target
        self._task_queue = task_queue

    async def start_provision(self, payload: ProvisionWorkspaceInput) -> dict[str, Any]:
        payload.validate()
        workflow_id = f"kxmd-prov-{payload.idempotency_key}"
        client = await Client.connect(self._target.temporal_target, namespace=self._target.namespace)
        await client.start_workflow(
            ProvisionWorkspaceSagaWorkflow.run,
            payload,
            id=workflow_id,
            task_queue=self._task_queue,
        )
        return {"workflowId": workflow_id, "namespace": self._target.namespace, "status": "running"}
