import { NextResponse } from "next/server";
import { AgentOrchestratorError, runAutonomousAudit } from "@/lib/agent/orchestrator";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/agent/audit/[invoiceId]
 * Clears previous logs/approval for the invoice, marks it AUDITING (with tax
 * fields reset), and runs the autonomous Gemini + deterministic tool loop.
 * The run always terminates at the Human-in-the-Loop gate (AWAITING_HUMAN_APPROVAL)
 * or reverts to PENDING with a diagnostic error log.
 */
export async function POST(_request: Request, context: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await context.params;
  if (!invoiceId || invoiceId.length > 128) {
    return NextResponse.json({ error: "Invalid invoice id.", code: "INVALID_INVOICE_ID" }, { status: 400 });
  }

  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { id: true, invoiceNumber: true, status: true },
    });
    if (!invoice) {
      return NextResponse.json(
        { error: `Invoice "${invoiceId}" was not found.`, code: "INVOICE_NOT_FOUND" },
        { status: 404 },
      );
    }
    if (invoice.status === "DISBURSED" || invoice.status === "REJECTED" || invoice.status === "APPROVED") {
      return NextResponse.json(
        {
          error: `Invoice ${invoice.invoiceNumber} is already finalized (${invoice.status}) and cannot be re-audited.`,
          code: "INVOICE_FINALIZED",
          hint: "Use “Reset Demo Data” in the top bar to restore all four synthetic cases to PENDING.",
        },
        { status: 409 },
      );
    }

    // Fresh run: wipe previous trace + approval and reset tax fields, then mark AUDITING.
    await prisma.$transaction([
      prisma.agentExecutionLog.deleteMany({ where: { invoiceId } }),
      prisma.disbursementApproval.deleteMany({ where: { invoiceId } }),
      prisma.invoice.update({
        where: { id: invoiceId },
        data: { status: "AUDITING", taxRate: 0, taxDeducted: 0, netPayout: 0 },
      }),
    ]);

    const result = await runAutonomousAudit(invoiceId);

    return NextResponse.json(
      {
        success: true,
        invoiceId,
        turns: result.turns,
        staged: true,
        invoice: result.invoice,
      },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof AgentOrchestratorError) {
      if (error.code === "INVOICE_NOT_FOUND") {
        return NextResponse.json({ error: error.message, code: error.code, hint: error.hint }, { status: 404 });
      }
      return NextResponse.json(
        { error: error.message, code: error.code, hint: error.hint },
        { status: error.httpStatus },
      );
    }
    console.error(`POST /api/agent/audit/${invoiceId} failed:`, error);
    return NextResponse.json(
      {
        error: "Unexpected orchestrator error. No disbursement was staged.",
        code: "AGENT_INTERNAL_ERROR",
        hint: "Check the server logs and retry the audit.",
      },
      { status: 500 },
    );
  }
}
