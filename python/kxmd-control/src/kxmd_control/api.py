"""HTTP surface for the kxmd account, tenants, and registration.

The process environment may point a tunnel at the loopback stores. A request
may not choose an account, database, namespace, host, or Temporal target.
A valid Authentik token still cannot read another tenant.
"""

from __future__ import annotations

import hmac
import json
import os
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any, Literal

import psycopg
from fastapi import FastAPI, Header, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from kxmd_control.account import ACCOUNT, AccountRefused, assert_request_account, resolve_account
from kxmd_control.auth import AuthentikVerifier, Login, LoginRejected
from kxmd_control.hub_bus import (
    DEFAULT_LEASE_TTL_MS,
    DEFAULT_MESSAGE_TTL_MS,
    HubBus,
    HubBusError,
    PostgresHubBus,
)
from kxmd_control.registry import (
    Actor,
    RegistryDenied,
    add_membership,
    create_project,
    create_tenant,
    update_tenant,
    map_repository,
    publish_revision,
    put_artifact,
    read_artifact,
    read_revision,
    remove_registration,
)
from kxmd_control.lifecycle_workflows import (
    DEFAULT_LIFECYCLE_TASK_QUEUE,
    PROVISION_STEPS,
    DestroyTenantInput,
    DestroyWorkspaceInput,
    LifecycleValidationError,
    ProvisionWorkspaceInput,
    build_destroy_tenant_plan,
    build_destroy_workspace_plan,
    build_provision_plan,
)
from kxmd_control.temporal_workflows import (
    LiveTemporalDispatcher,
    ScheduledRunInput,
    TemporalDispatcher,
)
from kxmd_control.unified_state import (
    EDGE_NOTIFY_CHANNEL,
    RLS_TABLES,
    SCHEMA_NAME as V2_SCHEMA_NAME,
    UNIFIED_STATE_DDL,
    UNIFIED_STATE_STATEMENTS,
)

NOT_FOUND = {"project_not_found", "revision_not_found", "artifact_not_found"}
Connect = Callable[[], psycopg.Connection]


class TargetFields(BaseModel):
    account: str | None = None
    database: str | None = None
    namespace: str | None = None
    host: str | None = None
    temporalTarget: str | None = None


class AccountView(BaseModel):
    account: str
    database: str
    namespace: str
    role: str


class Denied(BaseModel):
    code: str
    message: str


class TenantCreate(TargetFields):
    kind: Literal["personal", "org"]
    name: str = Field(min_length=1)
    identifier: str = Field(min_length=1, max_length=5)
    slug: str = Field(min_length=1, max_length=15)
    description: str | None = None


class TenantUpdate(TargetFields):
    name: str | None = None
    slug: str | None = Field(default=None, max_length=15)
    description: str | None = None
    identifier: str | None = Field(default=None, max_length=5)


class TenantView(BaseModel):
    tenantId: str
    identifier: str
    slug: str
    kind: str
    name: str
    description: str | None = None


class MembershipCreate(TargetFields):
    subject: str = Field(min_length=1)
    actor: Literal["user", "runner"]
    role: Literal["owner", "admin", "standard"]


class MembershipView(BaseModel):
    tenantId: str
    subject: str
    actor: str
    role: str


class ProjectCreate(TargetFields):
    name: str = Field(min_length=1)


class ProjectView(BaseModel):
    projectId: str
    tenantId: str
    name: str


class RepositoryCreate(TargetFields):
    remote: str = Field(min_length=1)


class RepositoryView(BaseModel):
    repositoryId: str
    projectId: str
    remote: str


class RevisionCreate(TargetFields):
    document: dict[str, object]


class RevisionView(BaseModel):
    revisionId: str
    sha256: str
    canonical: str


class ArtifactCreate(TargetFields):
    contentBase64: str


class ArtifactView(BaseModel):
    name: str
    sha256: str
    bytes: int | None = None
    contentBase64: str | None = None


class HubTokenCreate(TargetFields):
    tenantId: str = Field(default="default", min_length=1)
    token: str | None = None


class TemporalDispatchRequest(TargetFields):
    tenant_id: str = Field(min_length=1)
    project_id: str = Field(min_length=1)
    workspace_slug: str = Field(min_length=1)
    schedule_id: str = Field(min_length=1)
    template_id: str = Field(min_length=1)
    occurrence_key: str = Field(min_length=1)
    prompt: str = Field(default="")


class LifecyclePreviewRequest(TargetFields):
    kind: Literal["provision_workspace", "destroy_workspace", "destroy_tenant"] = "provision_workspace"
    org_id: str = Field(min_length=1)
    workspace_slug: str | None = None
    workspace_slugs: list[str] | None = None
    owner_id: str | None = None
    plan_tier: str = "standard"
    ro_base_version: str = "v2.0.0"
    idempotency_key: str = "preview-001"
    vcpus: int = 2
    memory_mib: int = 2048
    disk_gib: int = 32
    ip_hint: str | None = None
    snapshot_before_destroy: bool = False
    keep_cow_volume: bool = False
    purge_billing: bool = True
    revoke_tokens: bool = True


class V2SchemaView(BaseModel):
    schemaName: str
    edgeNotifyChannel: str
    rlsTables: list[str]
    statementCount: int
    lifecycleTaskQueue: str
    provisionSteps: list[list[str]]
    ddl: str


class LifecyclePreviewView(BaseModel):
    kind: str
    taskQueue: str
    steps: list[dict[str, Any]]


def create_app(
    *,
    connect: Connect | None = None,
    verifier: AuthentikVerifier | None = None,
    artifact_root: Path | None = None,
    hub_bus: HubBus | None = None,
    hub_admin_token: str | None = None,
    temporal_dispatcher: TemporalDispatcher | None = None,
) -> FastAPI:
    app = FastAPI(title="kxmd-control", version="0.0.0")
    app.state.connect = connect
    app.state.verifier = verifier
    app.state.artifact_root = artifact_root or Path(
        os.environ.get("KXMD_ARTIFACTS", "/var/lib/kxmd/artifacts/kxmd")
    )
    app.state.hub_bus = hub_bus if hub_bus is not None else (PostgresHubBus(connect) if connect is not None else None)
    app.state.hub_admin_token = (
        hub_admin_token if hub_admin_token is not None else os.environ.get("KXMD_HUB_ADMIN_TOKEN", "")
    )
    app.state.temporal_dispatcher = temporal_dispatcher

    @app.exception_handler(HubBusError)
    async def refuse_hub(_request: Request, error: HubBusError) -> JSONResponse:
        return JSONResponse(
            status_code=error.status,
            content={"code": error.code, "error": error.code, "message": str(error)},
        )

    @app.exception_handler(AccountRefused)
    async def refuse_account(_request: Request, error: AccountRefused) -> JSONResponse:
        status = 404 if isinstance(error, RegistryDenied) and error.code in NOT_FOUND else 403
        return JSONResponse(status_code=status, content={"code": error.code, "message": str(error)})

    @app.exception_handler(LoginRejected)
    async def reject_login(_request: Request, error: LoginRejected) -> JSONResponse:
        return JSONResponse(status_code=401, content={"code": error.code, "message": str(error)})

    @app.exception_handler(psycopg.errors.InvalidSchemaName)
    @app.exception_handler(psycopg.errors.UndefinedTable)
    async def registration_unavailable(_request: Request, _error: psycopg.Error) -> JSONResponse:
        return JSONResponse(
            status_code=503,
            content={
                "code": "registration_unavailable",
                "message": "registration is not installed",
            },
        )

    @app.middleware("http")
    async def refuse_foreign_target(request: Request, call_next):
        query_account = request.query_params.get("account")
        header_account = request.headers.get("x-kxmd-account")
        try:
            assert_request_account(
                account=query_account,
                database=request.query_params.get("database"),
                namespace=request.query_params.get("namespace"),
                host=request.query_params.get("host") or request.headers.get("x-kxmd-host"),
                temporal_target=request.query_params.get("temporalTarget")
                or request.headers.get("x-kxmd-temporal-target"),
            )
            assert_request_account(account=header_account)
            if query_account and header_account and query_account != header_account:
                raise AccountRefused("account_not_kxmd", "request account headers disagree")
        except AccountRefused as error:
            return JSONResponse(status_code=403, content={"code": error.code, "message": str(error)})
        return await call_next(request)

    def account_view() -> AccountView:
        return AccountView(account=ACCOUNT, database=ACCOUNT, namespace=ACCOUNT, role=ACCOUNT)

    def refuse_body(body: TargetFields) -> None:
        assert_request_account(
            account=body.account,
            database=body.database,
            namespace=body.namespace,
            host=body.host,
            temporal_target=body.temporalTarget,
        )

    def login(request: Request) -> Actor:
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer "):
            raise LoginRejected("login_required", "Authorization bearer token is required")
        token = header.split(" ", 1)[1].strip()
        checker: AuthentikVerifier | None = request.app.state.verifier
        if checker is None:
            raise LoginRejected("login_rejected", "Authentik verifier is not configured")
        accepted: Login = checker.verify(token)
        return Actor(accepted.subject, accepted.kind, accepted.platform_admin)

    def connection() -> psycopg.Connection:
        factory: Connect | None = app.state.connect
        if factory is None:
            raise RegistryDenied("registry_unavailable", "registration database is not configured")
        return factory()

    @app.get("/health", operation_id="health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    @app.get("/v1/account", response_model=AccountView, responses={403: {"model": Denied}}, operation_id="getAccount")
    def get_account(
        account: str | None = None,
        database: str | None = None,
        namespace: str | None = None,
        host: str | None = None,
        temporalTarget: str | None = None,
        x_kxmd_account: str | None = Header(default=None),
    ) -> AccountView:
        refuse_body(
            TargetFields(
                account=x_kxmd_account if x_kxmd_account is not None else account,
                database=database,
                namespace=namespace,
                host=host,
                temporalTarget=temporalTarget,
            )
        )
        if x_kxmd_account is not None and account is not None and x_kxmd_account != account:
            raise AccountRefused("account_not_kxmd", "request account headers disagree")
        return account_view()

    @app.post("/v1/account", response_model=AccountView, responses={403: {"model": Denied}}, operation_id="postAccount")
    def post_account(choice: TargetFields | None = None) -> AccountView:
        refuse_body(choice or TargetFields())
        return account_view()

    @app.get(
        "/v1/architecture/v2-schema",
        response_model=V2SchemaView,
        responses={403: {"model": Denied}},
        operation_id="getV2Schema",
    )
    def get_v2_schema() -> V2SchemaView:
        return V2SchemaView(
            schemaName=V2_SCHEMA_NAME,
            edgeNotifyChannel=EDGE_NOTIFY_CHANNEL,
            rlsTables=list(RLS_TABLES),
            statementCount=len(UNIFIED_STATE_STATEMENTS),
            lifecycleTaskQueue=DEFAULT_LIFECYCLE_TASK_QUEUE,
            provisionSteps=[[step, comp] for step, comp in PROVISION_STEPS],
            ddl=UNIFIED_STATE_DDL,
        )

    @app.post(
        "/v1/lifecycle/preview-plan",
        response_model=LifecyclePreviewView,
        responses={400: {"model": Denied}, 403: {"model": Denied}},
        operation_id="previewLifecyclePlan",
    )
    def post_lifecycle_preview_plan(body: LifecyclePreviewRequest) -> LifecyclePreviewView | JSONResponse:
        refuse_body(body)
        try:
            if body.kind == "provision_workspace":
                steps = build_provision_plan(
                    ProvisionWorkspaceInput(
                        org_id=body.org_id,
                        workspace_slug=body.workspace_slug or "",
                        owner_id=body.owner_id or "",
                        plan_tier=body.plan_tier,
                        ro_base_version=body.ro_base_version,
                        idempotency_key=body.idempotency_key,
                        vcpus=body.vcpus,
                        memory_mib=body.memory_mib,
                        disk_gib=body.disk_gib,
                        ip_hint=body.ip_hint,
                    )
                )
            elif body.kind == "destroy_workspace":
                steps = build_destroy_workspace_plan(
                    DestroyWorkspaceInput(
                        org_id=body.org_id,
                        workspace_slug=body.workspace_slug or "",
                        idempotency_key=body.idempotency_key,
                        snapshot_before_destroy=body.snapshot_before_destroy,
                        keep_cow_volume=body.keep_cow_volume,
                    )
                )
            else:
                steps = build_destroy_tenant_plan(
                    DestroyTenantInput(
                        org_id=body.org_id,
                        workspace_slugs=tuple(body.workspace_slugs or ()),
                        idempotency_key=body.idempotency_key,
                        purge_billing=body.purge_billing,
                        revoke_tokens=body.revoke_tokens,
                    )
                )
        except LifecycleValidationError as exc:
            return JSONResponse(
                status_code=400,
                content={"code": "invalid_lifecycle_input", "message": str(exc)},
            )
        return LifecyclePreviewView(
            kind=body.kind,
            taskQueue=DEFAULT_LIFECYCLE_TASK_QUEUE,
            steps=steps,
        )

    @app.post("/v1/tenants", response_model=TenantView, operation_id="createTenant")
    def post_tenant(body: TenantCreate, request: Request) -> dict[str, str | None]:
        refuse_body(body)
        actor = login(request)
        with connection() as conn:
            return create_tenant(
                conn,
                actor=actor,
                kind=body.kind,
                name=body.name,
                identifier=body.identifier,
                slug=body.slug,
                description=body.description,
            )

    @app.patch("/v1/tenants/{tenant_id}", response_model=TenantView, operation_id="updateTenant")
    def patch_tenant(tenant_id: str, body: TenantUpdate, request: Request) -> dict[str, str | None]:
        refuse_body(body)
        actor = login(request)
        with connection() as conn:
            return update_tenant(
                conn,
                actor=actor,
                tenant_id=tenant_id,
                name=body.name,
                slug=body.slug,
                description=body.description,
                identifier=body.identifier,
            )

    @app.post(
        "/v1/tenants/{tenant_id}/memberships",
        response_model=MembershipView,
        operation_id="addMembership",
    )
    def post_membership(tenant_id: str, body: MembershipCreate, request: Request) -> dict[str, str]:
        refuse_body(body)
        actor = login(request)
        with connection() as conn:
            return add_membership(
                conn,
                actor=actor,
                tenant_id=tenant_id,
                subject=body.subject,
                member_actor=body.actor,
                role=body.role,
            )

    @app.post("/v1/tenants/{tenant_id}/projects", response_model=ProjectView, operation_id="createProject")
    def post_project(tenant_id: str, body: ProjectCreate, request: Request) -> dict[str, str]:
        refuse_body(body)
        actor = login(request)
        with connection() as conn:
            return create_project(conn, actor=actor, tenant_id=tenant_id, name=body.name)

    @app.post(
        "/v1/tenants/{tenant_id}/projects/{project_id}/repositories",
        response_model=RepositoryView,
        operation_id="mapRepository",
    )
    def post_repository(
        tenant_id: str,
        project_id: str,
        body: RepositoryCreate,
        request: Request,
    ) -> dict[str, str]:
        refuse_body(body)
        actor = login(request)
        with connection() as conn:
            return map_repository(
                conn,
                actor=actor,
                tenant_id=tenant_id,
                project_id=project_id,
                remote=body.remote,
            )

    @app.post(
        "/v1/tenants/{tenant_id}/projects/{project_id}/revisions",
        response_model=RevisionView,
        operation_id="publishRevision",
    )
    def post_revision(
        tenant_id: str,
        project_id: str,
        body: RevisionCreate,
        request: Request,
    ) -> dict[str, str]:
        refuse_body(body)
        actor = login(request)
        with connection() as conn:
            return publish_revision(
                conn,
                actor=actor,
                tenant_id=tenant_id,
                project_id=project_id,
                document=body.document,
            )

    @app.get(
        "/v1/tenants/{tenant_id}/projects/{project_id}/revisions/{revision_id}",
        response_model=RevisionView,
        operation_id="readRevision",
    )
    def get_revision(tenant_id: str, project_id: str, revision_id: str, request: Request) -> dict[str, str]:
        actor = login(request)
        with connection() as conn:
            return read_revision(
                conn,
                actor=actor,
                tenant_id=tenant_id,
                project_id=project_id,
                revision_id=revision_id,
            )

    @app.put(
        "/v1/tenants/{tenant_id}/artifacts/{name}",
        response_model=ArtifactView,
        operation_id="putArtifact",
    )
    def put_tenant_artifact(
        tenant_id: str,
        name: str,
        body: ArtifactCreate,
        request: Request,
    ) -> dict[str, str | int]:
        refuse_body(body)
        actor = login(request)
        with connection() as conn:
            return put_artifact(
                conn,
                actor=actor,
                tenant_id=tenant_id,
                name=name,
                content_base64=body.contentBase64,
                root=request.app.state.artifact_root,
            )

    @app.get(
        "/v1/tenants/{tenant_id}/artifacts/{name}",
        response_model=ArtifactView,
        operation_id="readArtifact",
    )
    def get_tenant_artifact(tenant_id: str, name: str, request: Request) -> dict[str, str]:
        actor = login(request)
        with connection() as conn:
            return read_artifact(
                conn,
                actor=actor,
                tenant_id=tenant_id,
                name=name,
                root=request.app.state.artifact_root,
            )

    @app.delete("/v1/registration", operation_id="removeRegistration")
    def delete_registration(request: Request) -> dict[str, bool]:
        actor = login(request)
        if not actor.platform_admin:
            raise RegistryDenied("registration_removal_forbidden", "only a platform admin can remove registration")
        with connection() as conn:
            remove_registration(conn)
        return {"removed": True}

    # ----- Hosted 18-route Hub Bus (REC-07 / py-mg4) & Temporal Dispatch (py-mg5) -----

    def _bus() -> HubBus:
        bus: HubBus | None = app.state.hub_bus
        if bus is None:
            raise HubBusError(503, "hub_bus_unavailable", "hosted hub bus is not configured")
        return bus

    def _bearer(request: Request) -> str:
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer "):
            return ""
        return header.split(" ", 1)[1].strip()

    def _is_admin_token(request: Request) -> bool:
        expected = str(app.state.hub_admin_token or "").strip()
        supplied = _bearer(request)
        return bool(expected and supplied and hmac.compare_digest(supplied, expected))

    def _auth_project(request: Request, project: str) -> None:
        if not project:
            raise HubBusError(400, "invalid_project", "project is required")
        if _is_admin_token(request):
            return
        token = _bearer(request)
        if not token or not _bus().verify_project_token(project, token):
            raise HubBusError(401, "invalid_auth", "invalid project or admin token")

    def _auth_agent(request: Request, project: str) -> dict[str, Any]:
        _auth_project(request, project)
        agent_id = request.headers.get("x-kxmd-agent-id", "").strip()
        agent_key = request.headers.get("x-kxmd-agent-key", "").strip()
        return _bus().verify_agent(project, agent_id, agent_key)

    async def _json_body(request: Request) -> dict[str, Any]:
        try:
            data = await request.json()
        except Exception as exc:
            raise HubBusError(400, "invalid_json", "valid JSON object body required") from exc
        if not isinstance(data, dict):
            raise HubBusError(400, "invalid_json", "JSON object body required")
        return data

    @app.post("/v1/hub/projects/{project_id}/token", operation_id="provisionHubProjectToken")
    def post_hub_project_token(project_id: str, body: HubTokenCreate, request: Request) -> dict[str, Any]:
        refuse_body(body)
        if not _is_admin_token(request):
            login(request)
        return _bus().provision_project_token(project_id, body.tenantId, body.token)

    @app.post("/v1/agents/register", operation_id="hubRegisterAgent")
    async def hub_register_agent(request: Request) -> dict[str, Any]:
        body = await _json_body(request)
        project = str(body.get("project") or request.query_params.get("project") or "").strip()
        _auth_project(request, project)
        caps = body.get("capabilities")
        if caps is not None and not isinstance(caps, list):
            raise HubBusError(400, "invalid_capabilities", "capabilities must be a list")
        result = _bus().register_agent(
            project=project,
            name=str(body.get("name") or ""),
            capabilities=[str(c) for c in caps] if isinstance(caps, list) else None,
            host=str(body.get("host")) if body.get("host") is not None else None,
        )
        return result

    @app.get("/v1/agents", operation_id="hubListAgents")
    def hub_list_agents(
        request: Request,
        project: str = Query(...),
        includeOffline: bool = Query(default=False),
    ) -> dict[str, Any]:
        _auth_project(request, project)
        return {"agents": _bus().list_agents(project, include_offline=includeOffline)}

    @app.get("/v1/events", operation_id="hubEvents")
    async def hub_events(
        request: Request,
        project: str = Query(...),
        agentId: str = Query(...),
        presenceOnly: bool = Query(default=False),
    ) -> StreamingResponse:
        agent = _auth_agent(request, project)
        if agent["id"] != agentId:
            raise HubBusError(403, "agent_query_mismatch", "agentId query does not match authenticated agent")
        agents = _bus().list_agents(project, include_offline=True)
        inbox = [] if presenceOnly else _bus().list_inbox(project, agentId)

        async def stream() -> AsyncIterator[bytes]:
            ready = {
                "type": "ready",
                "project": project,
                "agentId": agentId,
                "agents": agents,
                "presenceOnly": presenceOnly,
            }
            yield f"event: ready\ndata: {json.dumps(ready)}\n\n".encode("utf-8")
            for msg in inbox:
                yield f"event: message\ndata: {json.dumps(msg)}\n\n".encode("utf-8")

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"},
        )

    @app.post("/v1/agents/{agent_id}/heartbeat", operation_id="hubHeartbeatAgent")
    def hub_heartbeat_agent(agent_id: str, request: Request, project: str = Query(default="")) -> dict[str, Any]:
        eff_project = project or request.headers.get("x-kxmd-project", "")
        agent = _auth_agent(request, eff_project)
        if agent["id"] != agent_id:
            raise HubBusError(403, "agent_path_mismatch", "agent path does not match authenticated agent")
        return {"agent": _bus().heartbeat_agent(eff_project, agent_id)}

    @app.delete("/v1/agents/{agent_id}", operation_id="hubDisconnectAgent")
    def hub_disconnect_agent(agent_id: str, request: Request, project: str = Query(default="")) -> dict[str, Any]:
        eff_project = project or request.headers.get("x-kxmd-project", "")
        agent = _auth_agent(request, eff_project)
        if agent["id"] != agent_id:
            raise HubBusError(403, "agent_path_mismatch", "agent path does not match authenticated agent")
        return _bus().disconnect_agent(eff_project, agent_id)

    @app.get("/v1/agents/{agent_id}/inbox", operation_id="hubAgentInbox")
    def hub_agent_inbox(agent_id: str, request: Request, project: str = Query(default="")) -> dict[str, Any]:
        eff_project = project or request.headers.get("x-kxmd-project", "")
        agent = _auth_agent(request, eff_project)
        if agent["id"] != agent_id:
            raise HubBusError(403, "agent_path_mismatch", "agent path does not match authenticated agent")
        return {"messages": _bus().list_inbox(eff_project, agent_id)}

    @app.post("/v1/messages", operation_id="hubSendMessage")
    async def hub_send_message(request: Request) -> JSONResponse:
        body = await _json_body(request)
        project = str(body.get("project") or request.query_params.get("project") or "").strip()
        agent = _auth_agent(request, project)
        res = _bus().send_message(
            project=project,
            sender_id=agent["id"],
            target=str(body.get("target") or ""),
            content=str(body.get("content") or ""),
            delivery=str(body.get("delivery") or "followUp"),
            ttl_ms=int(body.get("ttlMs") if body.get("ttlMs") is not None else DEFAULT_MESSAGE_TTL_MS),
            idempotency_key=str(body.get("idempotencyKey")) if body.get("idempotencyKey") else None,
            workflow_context=body.get("workflowContext") if isinstance(body.get("workflowContext"), dict) else None,
        )
        return JSONResponse(status_code=200 if res["duplicate"] else 201, content=res)

    @app.get("/v1/messages/{message_id}", operation_id="hubGetMessage")
    def hub_get_message(message_id: str, request: Request, project: str = Query(default="")) -> dict[str, Any]:
        eff_project = project or request.headers.get("x-kxmd-project", "")
        agent = _auth_agent(request, eff_project)
        return {"message": _bus().get_message(eff_project, agent["id"], message_id)}

    @app.delete("/v1/messages/{message_id}", operation_id="hubCancelMessage")
    def hub_cancel_message(message_id: str, request: Request, project: str = Query(default="")) -> dict[str, Any]:
        eff_project = project or request.headers.get("x-kxmd-project", "")
        agent = _auth_agent(request, eff_project)
        return {"message": _bus().cancel_message(eff_project, agent["id"], message_id)}

    @app.post("/v1/messages/{message_id}/ack", operation_id="hubAckMessage")
    async def hub_ack_message(message_id: str, request: Request, project: str = Query(default="")) -> dict[str, Any]:
        body = await _json_body(request)
        eff_project = project or str(body.get("project") or request.headers.get("x-kxmd-project") or "").strip()
        agent = _auth_agent(request, eff_project)
        return {"message": _bus().ack_message(eff_project, agent["id"], message_id)}

    @app.post("/v1/messages/{message_id}/reply", operation_id="hubReplyMessage")
    async def hub_reply_message(message_id: str, request: Request, project: str = Query(default="")) -> dict[str, Any]:
        body = await _json_body(request)
        eff_project = project or str(body.get("project") or request.headers.get("x-kxmd-project") or "").strip()
        agent = _auth_agent(request, eff_project)
        return {"message": _bus().reply_message(eff_project, agent["id"], message_id, str(body.get("content") or ""))}

    @app.get("/v1/workflows", operation_id="hubListWorkflows")
    def hub_list_workflows(request: Request, project: str = Query(...)) -> dict[str, Any]:
        _auth_project(request, project)
        return {"runs": _bus().list_workflows(project)}

    @app.get("/v1/workflows/{run_id}", operation_id="hubGetWorkflow")
    def hub_get_workflow(run_id: str, request: Request, project: str = Query(...)) -> dict[str, Any]:
        _auth_project(request, project)
        return {"run": _bus().get_workflow(project, run_id)}

    @app.post("/v1/workflows/{run_id}/checkpoints", operation_id="hubWorkflowCheckpoint")
    async def hub_workflow_checkpoint(run_id: str, request: Request) -> dict[str, Any]:
        body = await _json_body(request)
        project = str(body.get("project") or request.query_params.get("project") or "").strip()
        agent = _auth_agent(request, project)
        return _bus().record_checkpoint(
            project=project,
            agent_id=agent["id"],
            run_id=run_id,
            stage_id=str(body.get("stageId") or ""),
            status=str(body.get("status") or "passed"),
            summary=str(body.get("summary") or ""),
        )

    @app.post("/v1/workflows/{run_id}/waits", operation_id="hubWorkflowWait")
    async def hub_workflow_wait(run_id: str, request: Request) -> dict[str, Any]:
        body = await _json_body(request)
        project = str(body.get("project") or request.query_params.get("project") or "").strip()
        agent = _auth_agent(request, project)
        return _bus().record_wait(
            project=project,
            agent_id=agent["id"],
            run_id=run_id,
            stage_id=str(body.get("stageId") or ""),
            signal_key=str(body.get("signalKey") or ""),
            timeout_ms=int(body.get("timeoutMs") if body.get("timeoutMs") is not None else 3_600_000),
        )

    @app.post("/v1/workflows/{run_id}/journal", operation_id="hubWorkflowJournal")
    async def hub_workflow_journal(run_id: str, request: Request) -> JSONResponse:
        body = await _json_body(request)
        project = str(body.get("project") or request.query_params.get("project") or "").strip()
        agent = _auth_agent(request, project)
        res = _bus().record_journal(
            project=project,
            agent_id=agent["id"],
            run_id=run_id,
            category=str(body.get("category") or "observation"),
            area=str(body.get("area") or "implementation"),
            severity=str(body.get("severity") or "info"),
            summary=str(body.get("summary") or ""),
            stage_id=str(body.get("stageId")) if body.get("stageId") else None,
            evidence=[str(e) for e in body.get("evidence")] if isinstance(body.get("evidence"), list) else None,
        )
        return JSONResponse(status_code=201, content=res)

    @app.get("/v1/improvements", operation_id="hubImprovements")
    def hub_improvements(request: Request, project: str = Query(...)) -> dict[str, Any]:
        _auth_project(request, project)
        return _bus().get_improvements(project)

    @app.post("/v1/context/state/propose", operation_id="hubContextStatePropose")
    async def hub_context_state_propose(request: Request) -> JSONResponse:
        body = await _json_body(request)
        project = str(body.get("project") or request.query_params.get("project") or "").strip()
        _auth_agent(request, project)
        return JSONResponse(status_code=201, content=_bus().context_state_propose(project, body))

    @app.post("/v1/context/{action}", operation_id="hubContextRead")
    async def hub_context_read(action: Literal["get", "recall", "state", "episode", "explain"], request: Request) -> dict[str, Any]:
        body = await _json_body(request)
        project = str(body.get("project") or request.query_params.get("project") or "").strip()
        _auth_agent(request, project)
        return _bus().context_read(project, action, body)

    @app.post("/v1/leases/{resource}/{action}", operation_id="hubLeaseOp")
    async def hub_lease_op(
        resource: str,
        action: Literal["acquire", "renew", "release"],
        request: Request,
    ) -> dict[str, Any]:
        body = await _json_body(request)
        project = str(body.get("project") or request.query_params.get("project") or "").strip()
        agent = _auth_agent(request, project)
        ttl_ms = int(body.get("ttlMs") if body.get("ttlMs") is not None else DEFAULT_LEASE_TTL_MS)
        if action == "acquire":
            return _bus().acquire_lease(project, agent["id"], resource, ttl_ms=ttl_ms)
        if "fencingToken" not in body:
            raise HubBusError(400, "fencing_token_required", "fencingToken is required")
        token = int(body["fencingToken"])
        if action == "renew":
            return _bus().renew_lease(project, agent["id"], resource, token, ttl_ms=ttl_ms)
        return _bus().release_lease(project, agent["id"], resource, token)

    @app.get("/v1/ops/snapshot", operation_id="hubOpsSnapshot")
    def hub_ops_snapshot(request: Request, project: str = Query(...)) -> dict[str, Any]:
        _auth_project(request, project)
        return _bus().ops_snapshot(project)

    @app.post("/v1/temporal/schedules/dispatch", operation_id="dispatchTemporalSchedule")
    async def post_temporal_schedule_dispatch(body: TemporalDispatchRequest, request: Request) -> dict[str, Any]:
        refuse_body(body)
        if not _is_admin_token(request):
            login(request)
        dispatcher: TemporalDispatcher | None = app.state.temporal_dispatcher
        if dispatcher is None:
            if not os.environ.get("KXMD_DB_PASSWORD"):
                raise HubBusError(503, "temporal_unavailable", "Temporal dispatcher is not configured")
            dispatcher = LiveTemporalDispatcher(resolve_account(os.environ))
        payload = ScheduledRunInput(
            tenant_id=body.tenant_id,
            project_id=body.project_id,
            workspace_slug=body.workspace_slug,
            schedule_id=body.schedule_id,
            template_id=body.template_id,
            occurrence_key=body.occurrence_key,
            prompt=body.prompt or f"Scheduled {body.template_id} ({body.occurrence_key})",
        )
        receipt = await dispatcher.start_scheduled_run(payload)
        if app.state.hub_bus is not None:
            app.state.hub_bus.upsert_workflow(
                project=body.project_id,
                run_id=str(receipt["workflowId"]),
                definition_id=body.template_id,
                status=str(receipt.get("status") or "running"),
                stages=[{"id": "schedule", "status": "running", "attempts": 1, "summary": f"occurrence={body.occurrence_key}"}],
                temporal_workflow_id=str(receipt["workflowId"]),
            )
        return {"ok": True, **receipt}

    return app


def _default_verifier() -> AuthentikVerifier | None:
    issuer = os.environ.get("KXMD_AUTHENTIK_ISSUER", "")
    audience = os.environ.get("KXMD_AUTHENTIK_AUDIENCE", "")
    jwks_url = os.environ.get("KXMD_AUTHENTIK_JWKS_URL", "")
    if not issuer or not audience or not jwks_url:
        return None
    return AuthentikVerifier(issuer=issuer, audience=audience, jwks_url=jwks_url)


def _default_connect() -> Connect | None:
    if not os.environ.get("KXMD_DB_PASSWORD"):
        return None

    def connect() -> psycopg.Connection:
        from kxmd_control.account import resolve_account

        target = resolve_account(os.environ)
        return psycopg.connect(
            host=target.host,
            port=target.port,
            dbname=target.database,
            user=target.role,
            password=target.password,
            connect_timeout=5,
        )

    return connect


app = create_app(connect=_default_connect(), verifier=_default_verifier())
