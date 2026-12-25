// Path inventory derived from the kxmd-control OpenAPI document.
// The revision helper below is emitted by kxmd_control.clientgen. Do not edit.
export const controlPaths = [
  "/health",
  "/v1/account",
  "/v1/agents",
  "/v1/agents/register",
  "/v1/agents/{agent_id}",
  "/v1/agents/{agent_id}/heartbeat",
  "/v1/agents/{agent_id}/inbox",
  "/v1/architecture/v2-schema",
  "/v1/context/state/propose",
  "/v1/context/{action}",
  "/v1/events",
  "/v1/hub/projects/{project_id}/token",
  "/v1/improvements",
  "/v1/leases/{resource}/{action}",
  "/v1/lifecycle/preview-plan",
  "/v1/messages",
  "/v1/messages/{message_id}",
  "/v1/messages/{message_id}/ack",
  "/v1/messages/{message_id}/reply",
  "/v1/ops/snapshot",
  "/v1/registration",
  "/v1/temporal/schedules/dispatch",
  "/v1/tenants",
  "/v1/tenants/{tenant_id}",
  "/v1/tenants/{tenant_id}/artifacts/{name}",
  "/v1/tenants/{tenant_id}/memberships",
  "/v1/tenants/{tenant_id}/projects",
  "/v1/tenants/{tenant_id}/projects/{project_id}/repositories",
  "/v1/tenants/{tenant_id}/projects/{project_id}/revisions",
  "/v1/tenants/{tenant_id}/projects/{project_id}/revisions/{revision_id}",
  "/v1/workflows",
  "/v1/workflows/{run_id}",
  "/v1/workflows/{run_id}/checkpoints",
  "/v1/workflows/{run_id}/journal",
  "/v1/workflows/{run_id}/waits",
] as const;

export interface Denied {
  code: string;
  message: string;
}

export interface RevisionView {
  revisionId: string;
  sha256: string;
  canonical: string;
}

export async function publishRevision(input: {
  baseUrl: string;
  token: string;
  tenantId: string;
  projectId: string;
  document: Record<string, unknown>;
}): Promise<RevisionView> {
  const path = `/v1/tenants/${encodeURIComponent(input.tenantId)}/projects/${encodeURIComponent(input.projectId)}/revisions`;
  const response = await fetch(`${input.baseUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ document: input.document }),
  });
  if (!response.ok) {
    throw new Error(`control_api_${response.status}`);
  }
  return (await response.json()) as RevisionView;
}
