import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 10;

const heartbeatSchema = z.object({
  runId: z.string().min(1).max(200),
  agentId: z.string().min(1).max(200),
  context: z.object({
    taskId: z.string().min(1).max(200).optional(),
    wakeReason: z.string().max(100).optional(),
  }).passthrough(),
}).passthrough();

function isAuthorized(request: Request): boolean {
  const secret = process.env.PAPERCLIP_WEBHOOK_SECRET;
  const authorization = request.headers.get("authorization") || "";
  if (!secret) return false;

  const expected = Buffer.from("Bearer " + secret);
  const received = Buffer.from(authorization);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const parsed = heartbeatSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({
      error: "INVALID_HEARTBEAT",
      details: parsed.error.flatten(),
    }, { status: 400 });
  }

  const heartbeat = parsed.data;
  const admin = createSupabaseAdminClient();

  const { data: inserted, error: insertError } = await admin
    .from("dal_agent_runs")
    .insert({
      paperclip_run_id: heartbeat.runId,
      paperclip_agent_id: heartbeat.agentId,
      paperclip_task_id: heartbeat.context.taskId ?? null,
      wake_reason: heartbeat.context.wakeReason ?? null,
      payload: heartbeat,
      status: "queued",
    })
    .select("id")
    .maybeSingle();

  let queueId = inserted?.id as string | undefined;

  if (insertError) {
    const { data: existing } = await admin
      .from("dal_agent_runs")
      .select("id")
      .eq("paperclip_run_id", heartbeat.runId)
      .maybeSingle();

    if (!existing?.id) {
      return NextResponse.json({ error: "QUEUE_INSERT_FAILED" }, { status: 503 });
    }
    queueId = existing.id;
  }

  let dispatchTriggered = false;
  const dispatchUrl = process.env.N8N_PAPERCLIP_DISPATCH_WEBHOOK;

  if (dispatchUrl) {
    try {
      const dispatchResponse = await fetch(dispatchUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(process.env.N8N_WEBHOOK_SECRET
            ? { "X-DAL-Webhook-Secret": process.env.N8N_WEBHOOK_SECRET }
            : {}),
        },
        body: JSON.stringify({ queueId }),
        signal: AbortSignal.timeout(4000),
      });
      dispatchTriggered = dispatchResponse.ok;
    } catch {
      // The durable queue record remains available for the scheduled n8n poller.
    }
  }

  return NextResponse.json({
    accepted: true,
    queueId,
    dispatchTriggered,
  }, { status: 202 });
}
