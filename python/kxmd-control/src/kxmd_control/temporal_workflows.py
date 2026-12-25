"""Temporal workflow definitions and dispatchers for scheduled KXMD runs (py-mg5)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from temporalio import activity, workflow
from temporalio.client import Client

from kxmd_control.account import AccountTarget

DEFAULT_TASK_QUEUE = "kxmd-control"


@dataclass(frozen=True)
class ScheduledRunInput:
    tenant_id: str
    project_id: str
    workspace_slug: str
    schedule_id: str
    template_id: str
    occurrence_key: str
    prompt: str


@activity.defn
async def dispatch_runtime_run_activity(payload: ScheduledRunInput) -> dict[str, object]:
    """Record execution intent for a scheduled KXMD Runtime run."""
    return {
        "workflowId": f"kxmd-sched-{payload.occurrence_key}",
        "tenantId": payload.tenant_id,
        "projectId": payload.project_id,
        "workspaceSlug": payload.workspace_slug,
        "scheduleId": payload.schedule_id,
        "templateId": payload.template_id,
        "status": "dispatched",
    }


@workflow.defn
class KxmdScheduledRunWorkflow:
    """Durable workflow representing one idempotent cron-dispatched KXMD run."""

    def __init__(self) -> None:
        self._status = "pending"
        self._signals: list[dict[str, Any]] = []

    @workflow.run
    async def run(self, payload: ScheduledRunInput) -> dict[str, object]:
        self._status = "dispatching"
        receipt = await workflow.execute_activity(
            dispatch_runtime_run_activity,
            payload,
            start_to_close_timeout=workflow.timedelta(minutes=5),
        )
        self._status = str(receipt.get("status") or "dispatched")
        return receipt

    @workflow.signal
    def external_signal(self, signal_payload: dict[str, Any]) -> None:
        self._signals.append(dict(signal_payload))

    @workflow.query
    def current_status(self) -> dict[str, Any]:
        return {"status": self._status, "signalCount": len(self._signals)}


class TemporalDispatcher(Protocol):
    async def start_scheduled_run(self, payload: ScheduledRunInput) -> dict[str, Any]: ...


class LiveTemporalDispatcher:
    """Starts KxmdScheduledRunWorkflow in the fixed kxmd Temporal namespace."""

    def __init__(self, target: AccountTarget, task_queue: str = DEFAULT_TASK_QUEUE) -> None:
        self._target = target
        self._task_queue = task_queue

    async def start_scheduled_run(self, payload: ScheduledRunInput) -> dict[str, Any]:
        workflow_id = f"kxmd-sched-{payload.occurrence_key}"
        client = await Client.connect(self._target.temporal_target, namespace=self._target.namespace)
        try:
            await client.start_workflow(
                KxmdScheduledRunWorkflow.run,
                payload,
                id=workflow_id,
                task_queue=self._task_queue,
            )
            return {"workflowId": workflow_id, "namespace": self._target.namespace, "deduplicated": False, "status": "running"}
        except Exception as exc:
            if "already started" in str(exc).lower() or "already exists" in str(exc).lower():
                return {"workflowId": workflow_id, "namespace": self._target.namespace, "deduplicated": True, "status": "running"}
            raise


class InMemoryTemporalDispatcher:
    """Deterministic offline dispatcher deduplicating by occurrence_key."""

    def __init__(self, namespace: str = "kxmd") -> None:
        self.namespace = namespace
        self.started: dict[str, ScheduledRunInput] = {}
        self.signals: dict[str, list[dict[str, Any]]] = {}

    async def start_scheduled_run(self, payload: ScheduledRunInput) -> dict[str, Any]:
        workflow_id = f"kxmd-sched-{payload.occurrence_key}"
        if workflow_id in self.started:
            return {"workflowId": workflow_id, "namespace": self.namespace, "deduplicated": True, "status": "running"}
        self.started[workflow_id] = payload
        self.signals[workflow_id] = []
        return {"workflowId": workflow_id, "namespace": self.namespace, "deduplicated": False, "status": "running"}

    def signal(self, workflow_id: str, signal_payload: dict[str, Any]) -> None:
        if workflow_id not in self.started:
            raise KeyError(f"unknown workflow {workflow_id}")
        self.signals[workflow_id].append(dict(signal_payload))
