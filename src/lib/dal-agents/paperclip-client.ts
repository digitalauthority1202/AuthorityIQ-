import type { DalAgentCode } from "./registry";

type PaperclipIssue = {
  id: string;
  title?: string;
  description?: string;
  status?: string;
  [key: string]: unknown;
};

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("MISSING_ENV_" + name);
  return value.replace(/\/$/, "");
}

function agentApiKey(agentCode: DalAgentCode): string {
  const envName = "PAPERCLIP_AGENT_KEY_" + agentCode.replace("-", "_");
  const value = process.env[envName];
  if (!value) throw new Error("MISSING_ENV_" + envName);
  return value;
}

async function paperclipRequest<T>(
  path: string,
  apiKey: string,
  init: RequestInit = {},
  runId?: string,
): Promise<T> {
  const baseUrl = required("PAPERCLIP_API_URL");
  const response = await fetch(baseUrl + path, {
    ...init,
    headers: {
      authorization: "Bearer " + apiKey,
      "content-type": "application/json",
      ...(runId ? { "X-Paperclip-Run-Id": runId } : {}),
      ...init.headers,
    },
    cache: "no-store",
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const error = new Error("PAPERCLIP_HTTP_" + response.status + ": " + detail.slice(0, 500));
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }

  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function checkoutPaperclipIssue(
  issueId: string,
  agentId: string,
  agentCode: DalAgentCode,
  runId: string,
): Promise<{ issue: PaperclipIssue; comments: unknown[] }> {
  const apiKey = agentApiKey(agentCode);
  await paperclipRequest(
    "/api/issues/" + encodeURIComponent(issueId) + "/checkout",
    apiKey,
    {
      method: "POST",
      body: JSON.stringify({
        agentId,
        expectedStatuses: ["todo", "backlog", "blocked", "in_review"],
      }),
    },
    runId,
  );

  const [issue, comments] = await Promise.all([
    paperclipRequest<PaperclipIssue>(
      "/api/issues/" + encodeURIComponent(issueId),
      apiKey,
      {},
      runId,
    ),
    paperclipRequest<unknown[]>(
      "/api/issues/" + encodeURIComponent(issueId) + "/comments",
      apiKey,
      {},
      runId,
    ),
  ]);

  return { issue, comments: Array.isArray(comments) ? comments : [] };
}

export async function movePaperclipIssueToReview(
  issueId: string,
  agentCode: DalAgentCode,
  runId: string,
  comment: string,
): Promise<void> {
  await paperclipRequest(
    "/api/issues/" + encodeURIComponent(issueId),
    agentApiKey(agentCode),
    {
      method: "PATCH",
      body: JSON.stringify({
        status: "in_review",
        comment: comment.slice(0, 12000),
      }),
    },
    runId,
  );
}
