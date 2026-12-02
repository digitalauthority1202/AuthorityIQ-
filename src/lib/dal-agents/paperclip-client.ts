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

async function paperclipRequest<T>(
  path: string,
  init: RequestInit = {},
  runId?: string,
): Promise<T> {
  const baseUrl = required("PAPERCLIP_API_URL");
  const apiKey = required("PAPERCLIP_API_KEY");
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
  runId: string,
): Promise<{ issue: PaperclipIssue; comments: unknown[] }> {
  await paperclipRequest(
    "/api/issues/" + encodeURIComponent(issueId) + "/checkout",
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
      {},
      runId,
    ),
    paperclipRequest<unknown[]>(
      "/api/issues/" + encodeURIComponent(issueId) + "/comments",
      {},
      runId,
    ),
  ]);

  return { issue, comments: Array.isArray(comments) ? comments : [] };
}

export async function movePaperclipIssueToReview(
  issueId: string,
  runId: string,
  comment: string,
): Promise<void> {
  await paperclipRequest(
    "/api/issues/" + encodeURIComponent(issueId),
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
