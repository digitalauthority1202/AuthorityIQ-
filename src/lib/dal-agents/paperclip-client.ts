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

export async function findAssignedPaperclipIssue(
  agentCode: DalAgentCode,
  runId: string,
): Promise<PaperclipIssue | null> {
  const inbox = await paperclipRequest<unknown>(
    "/api/agents/me/inbox-lite",
    agentApiKey(agentCode),
    {},
    runId,
  );

  const objectInbox = inbox && typeof inbox === "object"
    ? inbox as { issues?: unknown[]; items?: unknown[]; data?: unknown[] }
    : {};
  const rows = Array.isArray(inbox)
    ? inbox
    : Array.isArray(objectInbox.issues)
      ? objectInbox.issues
      : Array.isArray(objectInbox.items)
        ? objectInbox.items
        : Array.isArray(objectInbox.data)
          ? objectInbox.data
          : [];

  const issues = rows.filter((row): row is PaperclipIssue =>
    Boolean(row && typeof row === "object" && typeof (row as PaperclipIssue).id === "string"),
  );

  const priority = ["in_progress", "in_review", "todo", "backlog"];
  for (const status of priority) {
    const match = issues.find((issue) => issue.status === status);
    if (match) return match;
  }
  return null;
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
