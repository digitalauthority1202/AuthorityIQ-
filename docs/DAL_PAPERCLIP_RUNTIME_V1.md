# Digital Authority Labs — Paperclip + OpenAI Runtime V1

## Scope

This additive change introduces a Paperclip HTTP heartbeat receiver and a server-side OpenAI Agents SDK execution endpoint to the existing AuthorityIQ Next.js application. It does not replace the existing prompt runner, provider abstraction, scoring logic, HubSpot integration, or Paperclip database.

The integration uses:
1. Paperclip HTTP adapter to deliver heartbeat payloads.
2. AuthorityIQ heartbeat route to authenticate and persist an idempotent queue record.
3. n8n Cloud to dispatch the queue record to the execute route.
4. OpenAI Agents SDK to run the mapped DAL specialist.
5. Per-agent Paperclip API keys to check out the assigned issue and move it to human review.
6. Supabase table dal_agent_runs as the durable inbox and execution ledger.

## Required environment variables

Set these server-side only:
- OPENAI_API_KEY
- DAL_AGENT_MODEL (defaults to OPENAI_MODEL, then gpt-5-mini)
- PAPERCLIP_API_URL (Paperclip server origin)
- PAPERCLIP_WEBHOOK_SECRET (shared secret configured in the Paperclip HTTP adapter)
- PAPERCLIP_AGENT_MAP_JSON (JSON map from Paperclip agent UUID to DAL code)
- PAPERCLIP_AGENT_KEY_DAL_001 through PAPERCLIP_AGENT_KEY_DAL_012 (one Paperclip agent API key per agent)
- DAL_EXECUTOR_SECRET (shared secret between n8n and the execute endpoint)
- N8N_PAPERCLIP_DISPATCH_WEBHOOK (optional n8n webhook URL)
- N8N_WEBHOOK_SECRET (required whenever the dispatch webhook is configured)
- Existing Supabase URL and service-role key.

Never expose service-role keys, Paperclip agent API keys, or runtime secrets to browser code or agent prompts.

## Paperclip adapter

Configure each Paperclip agent with:
~~~json
{
  "adapterType": "http",
  "adapterConfig": {
    "url": "https://YOUR-AUTHORITYIQ-DEPLOYMENT/api/paperclip/heartbeat",
    "method": "POST",
    "headers": {
      "Authorization": "Bearer YOUR_PAPERCLIP_WEBHOOK_SECRET"
    },
    "timeoutMs": 10000,
    "payloadTemplate": {
      "source": "digital-authority-labs"
    }
  }
}
~~~

Paperclip sends runId, agentId, and context in the request body. A taskId is used when the wake was triggered by an assignment; for timer/on-demand wakes without a taskId, the runtime reads the authenticated agent's compact inbox and selects the highest-priority actionable issue.

## Agent identity mapping

PAPERCLIP_AGENT_MAP_JSON maps Paperclip's real agent IDs to stable DAL codes:

~~~json
{
  "PAPERCLIP-CEO-UUID": "DAL-001",
  "PAPERCLIP-INTELLIGENCE-UUID": "DAL-002",
  "PAPERCLIP-MARKET-UUID": "DAL-003"
}
~~~

Populate all 12 entries after the Paperclip company and agents have been inspected/provisioned. Do not use example strings as real IDs.

Create one Paperclip agent API key for each agent and store it in the matching server-side environment variable. This keeps task checkout and issue updates scoped to the acting agent rather than sharing one board credential.

## n8n dispatch workflow

Create a workflow named DAL — Paperclip Agent Dispatch.

### Webhook-triggered path

1. Webhook node: POST, path dal-paperclip-dispatch.
2. Verify X-DAL-Webhook-Secret against an n8n credential or secret.
3. Validate queueId as UUID.
4. HTTP Request node: POST https://YOUR-AUTHORITYIQ-DEPLOYMENT/api/paperclip/execute.
5. Set Authorization: Bearer YOUR_DAL_EXECUTOR_SECRET.
6. JSON body: { "queueId": "={{ $json.body.queueId }}" }.
7. On 409, do not retry immediately; the run may already be claimed or the Paperclip checkout belongs to another agent.
8. On transient 5xx, retry with bounded exponential backoff. The endpoint permits at most three attempts; after exhaustion, alert the operator.

### Recovery poller

Add a scheduled workflow that runs every minute and queries dal_agent_runs for status = queued, oldest first, with a bounded batch size (e.g. 10). Dispatch each id to the same execute endpoint. Use a Supabase service credential stored in n8n credentials, never in workflow literals.

The webhook path provides low latency; the poller recovers queued work if webhook dispatch was unavailable.

## Execution behavior

The execute endpoint:
- Accepts only the configured executor secret.
- Claims a queued or retryable failed run once.
- Resolves the Paperclip agent UUID to a DAL specialist code.
- Uses the matching agent-scoped Paperclip API key.
- Uses the taskId supplied by Paperclip or retrieves the agent's compact inbox for scheduled/on-demand heartbeats.
- Checks out the assigned Paperclip issue.
- Stops on checkout HTTP 409; it never steals another agent's task.
- Loads the issue and recent comments.
- Runs the specialist with the OpenAI Agents SDK.
- Adds the result as a Paperclip issue comment and moves the issue to in_review.
- Persists success or failure in dal_agent_runs.

This V1 registry is intentionally text-only. Agents can analyse task context and prepare deliverables, but they do not have CRM write, outbound messaging, publishing, payment, or deployment tools. Those capabilities must be added individually with explicit scopes and approval gates.

## Database migration

Apply supabase/migrations/0003_dal_agent_runtime.sql only after:
1. Confirming the target Supabase project is the intended AuthorityIQ project.
2. Restoring the paused project if necessary and approving any cost implications.
3. Comparing existing migrations and checking for a table-name collision.
4. Backing up or confirming a recoverable database state.

The new queue table has RLS enabled and intentionally has no anon/authenticated policies. Access is server-side only.

## Preview and acceptance

Do not merge to main or deploy production from this branch. Validate in a preview environment after Vercel project access and environment variables are confirmed.

Acceptance checks:
- Invalid heartbeat secret returns 401.
- Valid heartbeat persists one queue row and returns 202.
- Replayed runId does not create a duplicate.
- Unknown Paperclip agent ID fails closed.
- Missing task ID falls back to the authenticated agent inbox.
- No actionable issue produces a successful idle heartbeat.
- A checkout conflict returns 409 and is not retried.
- Transient failures are retried at most three times.
- Successful agent run adds a comment and moves the issue to in_review.
- Failed runs retain an error code and diagnostic message.
- No secrets appear in client bundles or logs.
