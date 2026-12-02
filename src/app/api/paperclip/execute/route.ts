import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { run } from "@openai/agents";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { dalAgents, resolveDalAgentCode } from "@/lib/dal-agents/registry";
import {
  checkoutPaperclipIssue,
  movePaperclipIssueToReview,
} from "@/lib/dal-agents/paperclip-client";

export const runtime = "nodejs";
export const maxDuration = 60;

const executeSchema = z.object({
  queueId: z.string().uuid(),
});

function isAuthorized(request: Request): boolean {
  const secret = process.env.DAL_EXECUTOR_SECRET;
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

  const parsed = executeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "INVALID_REQUEST" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data: queuedRun, error: readError } = await admin
    .from("dal_agent_runs")
    .select("*")
    .eq("id", parsed.data.queueId)
    .maybeSingle();

  if (readError || !queuedRun) {
    return NextResponse.json({ error: "QUEUE_RUN_NOT_FOUND" }, { status: 404 });
  }

  if (queuedRun.status === "succeeded") {
    return NextResponse.json({ accepted: true, reused: true, status: "succeeded" });
  }

  if (queuedRun.status !== "queued") {
    return NextResponse.json({ error: "RUN_NOT_QUEUED" }, { status: 409 });
  }

  const { data: claimed, error: claimError } = await admin
    .from("dal_agent_runs")
    .update({
      status: "running",
      attempts: Number(queuedRun.attempts || 0) + 1,
      started_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      error_code: null,
      error_message: null,
    })
    .eq("id", queuedRun.id)
    .eq("status", "queued")
    .select("id")
    .maybeSingle();

  if (claimError || !claimed) {
    return NextResponse.json({ error: "RUN_ALREADY_CLAIMED" }, { status: 409 });
  }

  const runId = queuedRun.paperclip_run_id as string;
  const agentId = queuedRun.paperclip_agent_id as string;
  const issueId = queuedRun.paperclip_task_id as string | null;

  try {
    if (!issueId) throw new Error("PAPERCLIP_TASK_ID_MISSING");

    const agentCode = resolveDalAgentCode(agentId);
    const agent = dalAgents[agentCode];
    const { issue, comments } = await checkoutPaperclipIssue(issueId, agentId, agentCode, runId);

    const taskInput = JSON.stringify({
      task: {
        id: issue.id,
        title: issue.title ?? "Untitled Paperclip task",
        description: issue.description ?? "",
        status: issue.status ?? "unknown",
      },
      recentComments: comments.slice(-20),
      wakeContext: queuedRun.payload,
      instruction: "Work only on the assigned task. Prepare the result for human review. Do not perform external side effects.",
    });

    const result = await run(agent, taskInput);
    const outputText = String(result.finalOutput ?? "").slice(0, 12000);
    if (!outputText.trim()) throw new Error("AGENT_EMPTY_OUTPUT");

    await movePaperclipIssueToReview(issueId, agentCode, runId, outputText);

    const { error: finishError } = await admin
      .from("dal_agent_runs")
      .update({
        status: "succeeded",
        output_text: outputText,
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", queuedRun.id);

    if (finishError) throw new Error("QUEUE_COMPLETION_UPDATE_FAILED");

    return NextResponse.json({
      accepted: true,
      status: "succeeded",
      agentCode,
      issueId,
      outputText,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "AGENT_EXECUTION_FAILED";
    await admin
      .from("dal_agent_runs")
      .update({
        status: "failed",
        error_code: message.split(":")[0].slice(0, 100),
        error_message: message.slice(0, 1500),
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", queuedRun.id);

    const status = (error as Error & { status?: number }).status;
    if (status === 409 || message.includes("PAPERCLIP_HTTP_409")) {
      return NextResponse.json({ error: "PAPERCLIP_CHECKOUT_CONFLICT" }, { status: 409 });
    }

    return NextResponse.json({ error: "AGENT_EXECUTION_FAILED", detail: message.slice(0, 500) }, { status: 500 });
  }
}
