import { formatRupiah } from "@/lib/format";
import type { DisbursementReceipt } from "@/lib/types";

/**
 * Simulated payment-gateway webhook.
 *
 * This module NEVER moves real money. It emulates a bank/payment gateway
 * "POST /v1/disbursements" call and returns a deterministic, timestamp-based
 * receipt ID (DISB-ID-<epoch-ms>) once the HITL gate has been approved.
 */

export interface DisbursementWebhookRequest {
  invoiceId: string;
  invoiceNumber: string;
  approvalId: string;
  vendorName: string;
  bankName: string;
  bankAccountMasked: string;
  amount: number;
  currency: "IDR";
  idempotencyKey: string;
  requestedBy: string;
  requestedAt: string;
}

const SIMULATED_GATEWAY = "SIMULATED-BANK-GATEWAY";

/** Deterministic receipt ID derived purely from the settlement timestamp. */
export function buildReceiptId(timestampMs: number): string {
  return `DISB-ID-${timestampMs}`;
}

/** Deterministic bank reference derived from the invoice and settlement timestamp. */
export function buildDisbursementReference(invoiceId: string, timestampMs: number): string {
  const suffix = timestampMs.toString(36).toUpperCase();
  return `PAYOUT-${invoiceId.toUpperCase()}-${suffix}`;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function triggerDisbursementWebhook(
  request: DisbursementWebhookRequest,
): Promise<DisbursementReceipt> {
  const steps: string[] = [];
  steps.push(
    `[${new Date().toISOString()}] webhook accepted: POST /v1/disbursements (idempotency-key: ${request.idempotencyKey})`,
  );

  // Simulated gateway latency (beneficiary validation + settlement).
  await sleep(120);
  steps.push(
    `[${new Date().toISOString()}] beneficiary verified: ${request.bankName} • ${request.bankAccountMasked} (${request.vendorName})`,
  );
  await sleep(80);

  const settledAt = new Date();
  const timestamp = settledAt.getTime();
  const receiptId = buildReceiptId(timestamp);
  const reference = buildDisbursementReference(request.invoiceId, timestamp);

  steps.push(
    `[${settledAt.toISOString()}] ${request.currency} ${request.amount.toLocaleString("en-US")} settled to beneficiary; receipt ${receiptId} issued`,
  );

  return {
    receiptId,
    status: "ACCEPTED",
    gateway: SIMULATED_GATEWAY,
    invoiceId: request.invoiceId,
    invoiceNumber: request.invoiceNumber,
    amount: request.amount,
    currency: "IDR",
    processedAt: settledAt.toISOString(),
    idempotencyKey: request.idempotencyKey,
    reference,
    message: `Simulated disbursement of ${formatRupiah(request.amount)} for ${request.invoiceNumber} accepted by the mock payment gateway. No real funds were moved.`,
    steps,
  };
}
