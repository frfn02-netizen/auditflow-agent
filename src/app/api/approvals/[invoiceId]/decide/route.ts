import { NextResponse } from "next/server";
import { z } from "zod";
import { triggerDisbursementWebhook, type DisbursementWebhookRequest } from "@/lib/agent/payments";
import { parseAnomalyFlags } from "@/lib/agent/tools";
import { formatRupiah, maskBankAccount } from "@/lib/format";
import { findInvoiceDTO, invoiceInclude } from "@/lib/invoices";
import { prisma } from "@/lib/prisma";
import type { DisbursementReceipt } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const decideBodySchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  reviewerName: z.string().trim().min(2, "reviewerName is required").max(120),
  overrideNotes: z.string().trim().max(1000).optional().nullable(),
});

/**
 * POST /api/approvals/[invoiceId]/decide
 * Human-in-the-Loop decision endpoint.
 *  - Logs a HITL_GATE entry (the human decision) and an EXECUTION entry.
 *  - APPROVED: calls the simulated payment-gateway webhook (triggerDisbursementWebhook),
 *    stores the deterministic receipt ID (DISB-ID-<timestamp>) and marks the invoice DISBURSED.
 *  - REJECTED: marks the invoice REJECTED and sends nothing to the payment gateway.
 */
export async function POST(request: Request, context: { params: Promise<{ invoiceId: string }> }) {
  const requestStartedAt = Date.now();
  const { invoiceId } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON.", code: "INVALID_JSON" }, { status: 400 });
  }

  const parsedBody = decideBodySchema.safeParse(body);
  if (!parsedBody.success) {
    return NextResponse.json(
      {
        error: "Invalid decision payload.",
        code: "VALIDATION_ERROR",
        details: parsedBody.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; "),
      },
      { status: 400 },
    );
  }
  const { decision, reviewerName } = parsedBody.data;
  const overrideNotes = parsedBody.data.overrideNotes?.trim() ? parsedBody.data.overrideNotes.trim() : null;

  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: invoiceInclude,
    });
    if (!invoice) {
      return NextResponse.json(
        { error: `Invoice "${invoiceId}" was not found.`, code: "INVOICE_NOT_FOUND" },
        { status: 404 },
      );
    }
    if (invoice.status !== "AWAITING_HUMAN_APPROVAL") {
      return NextResponse.json(
        {
          error: `Invoice ${invoice.invoiceNumber} is not awaiting human approval (current status: ${invoice.status}).`,
          code: "NOT_AWAITING_APPROVAL",
          hint: "Run the autonomous audit first, or reset the demo data.",
        },
        { status: 409 },
      );
    }
    const approval = invoice.approval;
    if (!approval || approval.decision !== "PENDING") {
      return NextResponse.json(
        {
          error: `Invoice ${invoice.invoiceNumber} has no pending approval gate (decision: ${approval?.decision ?? "missing"}).`,
          code: "APPROVAL_NOT_PENDING",
        },
        { status: 409 },
      );
    }

    const anomalyFlags = parseAnomalyFlags(approval.anomalyFlags);
    const decidedAt = new Date();
    const maxStep = await prisma.agentExecutionLog.aggregate({
      where: { invoiceId },
      _max: { stepOrder: true },
    });
    const nextStep = (maxStep._max.stepOrder ?? 0) + 1;

    const hitlStepOrder = nextStep;
    const executionStepOrder = nextStep + 1;

    let receipt: DisbursementReceipt | null = null;

    if (decision === "APPROVED") {
      const webhookRequest: DisbursementWebhookRequest = {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        approvalId: approval.id,
        vendorName: invoice.vendor.name,
        bankName: invoice.vendor.bankName,
        bankAccountMasked: maskBankAccount(invoice.vendor.bankAccount),
        amount: invoice.netPayout,
        currency: "IDR",
        idempotencyKey: `DISB-${invoice.id}-${approval.id}`,
        requestedBy: reviewerName,
        requestedAt: decidedAt.toISOString(),
      };

      const webhookStartedAt = Date.now();
      try {
        receipt = await triggerDisbursementWebhook(webhookRequest);
      } catch (webhookError) {
        console.error(`Disbursement webhook failed for ${invoice.invoiceNumber}:`, webhookError);
        return NextResponse.json(
          {
            error: "The simulated payment gateway webhook failed. The invoice remains AWAITING_HUMAN_APPROVAL and no funds were released.",
            code: "WEBHOOK_FAILED",
            hint: "Retry the authorization. The request is idempotent.",
          },
          { status: 502 },
        );
      }
      const webhookDurationMs = Date.now() - webhookStartedAt;

      const notesSuffix = overrideNotes ? ` Override / audit notes: "${overrideNotes}".` : "";
      const hitlThought =
        `HITL gate cleared: ${reviewerName} authorized disbursement of ${formatRupiah(invoice.netPayout)} for ${invoice.invoiceNumber} (${invoice.vendor.name}) at ${approval.riskLevel} risk with ${anomalyFlags.length} anomaly flag(s).${notesSuffix}`;
      const executionThought =
        `Simulated payment gateway webhook ACCEPTED for ${invoice.invoiceNumber}: ${formatRupiah(receipt.amount)} sent to ${invoice.vendor.bankName} ${webhookRequest.bankAccountMasked}. Receipt ${receipt.receiptId} (ref ${receipt.reference}) issued; invoice marked DISBURSED. No real funds were moved.`;

      await prisma.$transaction([
        prisma.agentExecutionLog.create({
          data: {
            invoiceId: invoice.id,
            stepOrder: hitlStepOrder,
            phase: "HITL_GATE",
            thoughtProcess: hitlThought,
            toolName: null,
            toolInput: JSON.stringify({
              invoiceId: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              approvalId: approval.id,
              decision,
              reviewerName,
              overrideNotes,
            }),
            toolOutput: JSON.stringify({
              gate: "PASSED",
              decision: "APPROVED",
              riskLevel: approval.riskLevel,
              anomalyFlags,
              recommendedNetPayout: invoice.netPayout,
              statusBefore: "AWAITING_HUMAN_APPROVAL",
            }),
            durationMs: Date.now() - requestStartedAt,
          },
        }),
        prisma.agentExecutionLog.create({
          data: {
            invoiceId: invoice.id,
            stepOrder: executionStepOrder,
            phase: "EXECUTION",
            thoughtProcess: executionThought,
            toolName: "triggerDisbursementWebhook",
            toolInput: JSON.stringify(webhookRequest),
            toolOutput: JSON.stringify(receipt),
            durationMs: webhookDurationMs,
          },
        }),
        prisma.disbursementApproval.update({
          where: { id: approval.id },
          data: {
            decision: "APPROVED",
            reviewerName,
            overrideNotes,
            webhookReceiptId: receipt.receiptId,
            decidedAt,
          },
        }),
        prisma.invoice.update({
          where: { id: invoice.id },
          data: { status: "DISBURSED" },
        }),
      ]);
    } else {
      const notesSuffix = overrideNotes ? ` Override / audit notes: "${overrideNotes}".` : "";
      const hitlThought =
        `HITL gate rejected: ${reviewerName} declined ${invoice.invoiceNumber} (${invoice.vendor.name}) at ${approval.riskLevel} risk. ${formatRupiah(invoice.netPayout)} withheld from disbursement.${notesSuffix}`;
      const executionThought =
        `Invoice ${invoice.invoiceNumber} marked REJECTED. No payment-gateway instruction was sent and ${formatRupiah(invoice.netPayout)} remains unspent.`;

      await prisma.$transaction([
        prisma.agentExecutionLog.create({
          data: {
            invoiceId: invoice.id,
            stepOrder: hitlStepOrder,
            phase: "HITL_GATE",
            thoughtProcess: hitlThought,
            toolName: null,
            toolInput: JSON.stringify({
              invoiceId: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              approvalId: approval.id,
              decision,
              reviewerName,
              overrideNotes,
            }),
            toolOutput: JSON.stringify({
              gate: "CLOSED",
              decision: "REJECTED",
              riskLevel: approval.riskLevel,
              anomalyFlags,
              recommendedNetPayout: invoice.netPayout,
              statusBefore: "AWAITING_HUMAN_APPROVAL",
            }),
            durationMs: Date.now() - requestStartedAt,
          },
        }),
        prisma.agentExecutionLog.create({
          data: {
            invoiceId: invoice.id,
            stepOrder: executionStepOrder,
            phase: "EXECUTION",
            thoughtProcess: executionThought,
            toolName: "finalizeInvoiceRejection",
            toolInput: JSON.stringify({
              invoiceId: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              approvalId: approval.id,
              reviewerName,
              overrideNotes,
            }),
            toolOutput: JSON.stringify({
              invoiceId: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              status: "REJECTED",
              disbursementTriggered: false,
              withheldAmount: invoice.netPayout,
            }),
            durationMs: 0,
          },
        }),
        prisma.disbursementApproval.update({
          where: { id: approval.id },
          data: {
            decision: "REJECTED",
            reviewerName,
            overrideNotes,
            webhookReceiptId: null,
            decidedAt,
          },
        }),
        prisma.invoice.update({
          where: { id: invoice.id },
          data: { status: "REJECTED" },
        }),
      ]);
    }

    const updated = await findInvoiceDTO(invoice.id);
    if (!updated) {
      return NextResponse.json(
        { error: "Decision was saved but the invoice could not be reloaded.", code: "RELOAD_FAILED" },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true, invoice: updated, receipt }, { status: 200 });
  } catch (error) {
    console.error(`POST /api/approvals/${invoiceId}/decide failed:`, error);
    return NextResponse.json(
      {
        error: "Unexpected error while recording the human decision. No state was changed.",
        code: "INTERNAL_ERROR",
        hint: "Retry the decision. If the problem persists, reset the demo data.",
      },
      { status: 500 },
    );
  }
}
