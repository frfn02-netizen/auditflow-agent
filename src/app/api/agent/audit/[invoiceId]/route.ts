import { NextResponse } from "next/server";
import { acquireAuditLock, consumeAuditRateLimit, getClientIp, releaseAuditLock } from "@/lib/agent/guard";
import { AgentOrchestratorError, runAutonomousAudit } from "@/lib/agent/orchestrator";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/agent/audit/[invoiceId]
 * Protected autonomous audit endpoint:
 *  - Rate limited to 15 audit runs per IP per hour (in-memory) to protect LLM credits.
 *  - Rejects concurrent duplicate triggers for an invoice that is already AUDITING
 *    via an in-process lock plus an atomic DB status claim.
 *  - Clears previous logs/approval, resets tax fields, marks AUDITING, then runs
 *    DeepSeek deepseek-chat (primary) with automatic Gemini 2.5 Flash fallback.
 * The run always terminates at the Human-in-the-Loop gate (AWAITING_HUMAN_APPROVAL)
 * or reverts to PENDING with a diagnostic error log.
 */
export async function POST(request: Request, context: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await context.params;
  if (!invoiceId || invoiceId.length > 128) {
    return NextResponse.json({ error: "Invalid invoice id.", code: "INVALID_INVOICE_ID" }, { status: 400 });
  }

  const rate = consumeAuditRateLimit(getClientIp(request));
  const rateHeaders = {
    "X-RateLimit-Limit": String(rate.limit),
    "X-RateLimit-Remaining": String(rate.remaining),
    "X-RateLimit-Reset": String(Math.ceil(rate.resetAt / 1000)),
  };

  if (!rate.allowed) {
    const minutes = Math.max(1, Math.ceil(rate.retryAfterSeconds / 60));
    return NextResponse.json(
      {
        error: `Audit rate limit exceeded: maximum ${rate.limit} audit runs per IP per hour. No LLM credits were consumed and no invoice was changed.`,
        code: "RATE_LIMITED",
        hint: `Try again in about ${minutes} minute(s). The quota protects shared LLM credits from accidental or abusive audit loops.`,
      },
      {
        status: 429,
        headers: { ...rateHeaders, "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  let locked = false;
  try {
    if (!acquireAuditLock(invoiceId)) {
      return NextResponse.json(
        {
          error: `An autonomous audit is already running for invoice "${invoiceId}".`,
          code: "AUDIT_IN_PROGRESS",
          hint: "Wait for the active run to finish; the live trace updates automatically. Duplicate concurrent triggers are blocked to protect LLM credits.",
        },
        { status: 409, headers: rateHeaders },
      );
    }
    locked = true;

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { id: true, invoiceNumber: true, status: true },
    });
    if (!invoice) {
      return NextResponse.json(
        { error: `Invoice "${invoiceId}" was not found.`, code: "INVOICE_NOT_FOUND" },
        { status: 404, headers: rateHeaders },
      );
    }
    if (invoice.status === "AUDITING") {
      return NextResponse.json(
        {
          error: `Invoice ${invoice.invoiceNumber} is already being audited (status: AUDITING).`,
          code: "AUDIT_IN_PROGRESS",
          hint: "Wait for the active run to finish. If a previous server crash left it stuck, use Reset Demo Data.",
        },
        { status: 409, headers: rateHeaders },
      );
    }
    if (invoice.status === "DISBURSED" || invoice.status === "REJECTED" || invoice.status === "APPROVED") {
      return NextResponse.json(
        {
          error: `Invoice ${invoice.invoiceNumber} is already finalized (${invoice.status}) and cannot be re-audited.`,
          code: "INVOICE_FINALIZED",
          hint: "Use “Reset Demo Data” in the top bar to restore all four synthetic cases to PENDING.",
        },
        { status: 409, headers: rateHeaders },
      );
    }

    // Atomic claim: only one run can transition the invoice into AUDITING.
    const claim = await prisma.invoice.updateMany({
      where: {
        id: invoiceId,
        status: { notIn: ["AUDITING", "DISBURSED", "REJECTED", "APPROVED"] },
      },
      data: { status: "AUDITING", taxRate: 0, taxDeducted: 0, netPayout: 0 },
    });
    if (claim.count === 0) {
      const current = await prisma.invoice.findUnique({
        where: { id: invoiceId },
        select: { status: true, invoiceNumber: true },
      });
      if (current?.status === "AUDITING") {
        return NextResponse.json(
          {
            error: `Invoice ${current.invoiceNumber} is already being audited (status: AUDITING).`,
            code: "AUDIT_IN_PROGRESS",
            hint: "Wait for the active run to finish. If a previous server crash left it stuck, use Reset Demo Data.",
          },
          { status: 409, headers: rateHeaders },
        );
      }
      return NextResponse.json(
        {
          error: `Invoice ${current?.invoiceNumber ?? invoiceId} is already finalized (${current?.status ?? "unknown"}) and cannot be re-audited.`,
          code: "INVOICE_FINALIZED",
          hint: "Use “Reset Demo Data” in the top bar to restore all four synthetic cases to PENDING.",
        },
        { status: 409, headers: rateHeaders },
      );
    }

    // Fresh run: wipe previous trace + approval.
    await prisma.$transaction([
      prisma.agentExecutionLog.deleteMany({ where: { invoiceId } }),
      prisma.disbursementApproval.deleteMany({ where: { invoiceId } }),
    ]);

    const result = await runAutonomousAudit(invoiceId);

    return NextResponse.json(
      {
        success: true,
        invoiceId,
        turns: result.turns,
        staged: true,
        provider: result.provider,
        model: result.model,
        fallbackUsed: result.fallbackUsed,
        invoice: result.invoice,
      },
      { status: 200, headers: rateHeaders },
    );
  } catch (error) {
    if (error instanceof AgentOrchestratorError) {
      const payload = {
        error: error.message,
        code: error.code,
        hint: error.hint,
        ...(error.upstreamStatus !== null ? { upstreamStatus: error.upstreamStatus } : {}),
        ...(error.upstreamMessage ? { upstreamMessage: error.upstreamMessage } : {}),
        ...(error.rawUpstreamError ? { rawUpstreamError: error.rawUpstreamError } : {}),
      };
      if (error.code === "INVOICE_NOT_FOUND") {
        return NextResponse.json(payload, { status: 404, headers: rateHeaders });
      }
      return NextResponse.json(payload, { status: error.httpStatus, headers: rateHeaders });
    }
    console.error(`POST /api/agent/audit/${invoiceId} failed:`, error);
    return NextResponse.json(
      {
        error: "Unexpected orchestrator error. No disbursement was staged.",
        code: "AGENT_INTERNAL_ERROR",
        hint: "Check the server logs and retry the audit.",
      },
      { status: 500, headers: rateHeaders },
    );
  } finally {
    if (locked) releaseAuditLock(invoiceId);
  }
}
