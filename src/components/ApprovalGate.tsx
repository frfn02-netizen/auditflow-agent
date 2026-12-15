"use client";

import { useState, type ReactNode } from "react";
import {
  BadgeCheck,
  CheckCircle2,
  CircleSlash,
  Clock3,
  Landmark,
  Loader2,
  Receipt,
  ShieldAlert,
  Sparkles,
  UserCheck,
  XCircle,
} from "lucide-react";
import { AnomalyList, RiskBadge } from "@/components/Badges";
import { formatDateTime, formatRupiah, maskBankAccount } from "@/lib/format";
import type { InvoiceDTO } from "@/lib/types";

interface ComplianceGatePanelProps {
  invoice: InvoiceDTO;
  reviewer: { name: string; role: string };
  deciding: boolean;
  onDecide: (invoiceId: string, decision: "APPROVED" | "REJECTED", overrideNotes: string) => Promise<void>;
}

/**
 * Renders the Human-in-the-Loop gate card for invoices awaiting approval and
 * the final decision / receipt card for invoices already resolved.
 */
export function ComplianceGatePanel({ invoice, reviewer, deciding, onDecide }: ComplianceGatePanelProps) {
  const approval = invoice.approval;

  if (invoice.status === "AWAITING_HUMAN_APPROVAL" && approval && approval.decision === "PENDING") {
    return (
      <HITLApprovalCard
        key={`${invoice.id}-${approval.id}`}
        invoice={invoice}
        reviewer={reviewer}
        deciding={deciding}
        onDecide={onDecide}
      />
    );
  }

  if (invoice.status === "DISBURSED" && approval) {
    return <DecisionSummaryCard invoice={invoice} tone="disbursed" />;
  }

  if (invoice.status === "REJECTED" && approval) {
    return <DecisionSummaryCard invoice={invoice} tone="rejected" />;
  }

  if (invoice.status === "APPROVED" && approval) {
    return (
      <section className="rounded-xl border border-indigo-200 bg-white px-4 py-3.5 shadow-sm">
        <div className="flex items-center gap-2 text-sm font-semibold text-indigo-900">
          <Clock3 className="h-4 w-4 text-indigo-600" aria-hidden="true" />
          Approval recorded — execution pending
        </div>
        <p className="mt-1 text-xs text-slate-600">
          {approval.reviewerName ?? "Reviewer"} approved {invoice.invoiceNumber}. Disbursement execution is pending.
        </p>
      </section>
    );
  }

  return null;
}

// ---------------------------------------------------------------------------
// HITL gate — awaiting human decision
// ---------------------------------------------------------------------------

interface HITLApprovalCardProps {
  invoice: InvoiceDTO;
  reviewer: { name: string; role: string };
  deciding: boolean;
  onDecide: (invoiceId: string, decision: "APPROVED" | "REJECTED", overrideNotes: string) => Promise<void>;
}

function HITLApprovalCard({ invoice, reviewer, deciding, onDecide }: HITLApprovalCardProps) {
  const approval = invoice.approval;
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState<"APPROVED" | "REJECTED" | null>(null);
  if (!approval) return null;

  const busy = deciding || pending !== null;
  const flags = approval.anomalyFlags;
  const taxPenalty = invoice.taxRate >= 4;

  async function handleDecision(decision: "APPROVED" | "REJECTED") {
    if (busy) return;
    setPending(decision);
    try {
      await onDecide(invoice.id, decision, notes);
    } finally {
      setPending(null);
    }
  }

  return (
    <section
      id="hitl-gate"
      aria-label="Human-in-the-Loop Compliance Gate"
      className="overflow-hidden rounded-xl border border-amber-300 bg-white shadow-[0_4px_18px_rgba(217,119,6,0.10)] ring-1 ring-amber-200/60"
    >
      <div className="flex items-start justify-between gap-3 border-b border-amber-200 bg-gradient-to-r from-amber-50 via-amber-50/70 to-orange-50/40 px-4 py-3.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500 text-white shadow-sm">
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold tracking-tight text-slate-900">
                Human-in-the-Loop Compliance Gate
              </h2>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" aria-hidden="true" />
                Awaiting decision
              </span>
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-600">
              Autonomous execution halted ·{" "}
              <span className="font-mono font-semibold text-slate-700">{invoice.invoiceNumber}</span> · {invoice.vendor.name}
            </p>
          </div>
        </div>
        <RiskBadge risk={approval.riskLevel} className="mt-0.5" />
      </div>

      <div className="space-y-3.5 px-4 py-4">
        <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">
              Recommended Net Payout
            </div>
            <div className="mt-0.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-slate-900">
              {formatRupiah(approval.recommendedNetPayout)}
            </div>
          </div>
          <div className="text-right text-[11px] leading-relaxed text-slate-500">
            <div className="inline-flex items-center gap-1.5">
              <Landmark className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              {invoice.vendor.bankName}
            </div>
            <div className="font-mono text-[11px] text-slate-600">
              {maskBankAccount(invoice.vendor.bankAccount)} · NPWP{" "}
              {invoice.vendor.npwp ?? <span className="font-semibold text-amber-700">missing</span>}
            </div>
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">
              Detected Anomalies
            </h3>
            <span className="font-mono text-[10px] font-semibold text-slate-400">
              {flags.length} flag{flags.length === 1 ? "" : "s"}
            </span>
          </div>
          {flags.length > 0 ? (
            <AnomalyList flags={flags} />
          ) : (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                <span className="font-semibold">No anomalies detected.</span> Invoice matches its contract, is not a
                duplicate, and the vendor NPWP is valid.
              </span>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2 py-0.5">
            <span className="text-slate-500">Gross invoice amount</span>
            <span className="font-mono font-medium tabular-nums text-slate-800">
              {formatRupiah(invoice.grossAmount)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 py-0.5">
            <span className="flex flex-wrap items-center gap-1.5 text-slate-500">
              PPh 23 withholding
              <span
                className={`rounded border px-1 py-px font-mono text-[10px] font-bold ${
                  taxPenalty
                    ? "border-amber-300 bg-amber-50 text-amber-800"
                    : "border-slate-200 bg-slate-100 text-slate-700"
                }`}
              >
                {invoice.taxRate}%
              </span>
              {taxPenalty ? <span className="font-medium text-amber-700">penalty rate (no valid NPWP)</span> : null}
            </span>
            <span className="font-mono font-medium tabular-nums text-rose-600">
              − {formatRupiah(invoice.taxDeducted)}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 border-t border-slate-200 pt-1.5">
            <span className="font-semibold text-slate-800">Net payout to vendor</span>
            <span className="font-mono font-semibold tabular-nums text-slate-900">{formatRupiah(invoice.netPayout)}</span>
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">
            <Sparkles className="h-3.5 w-3.5 text-indigo-500" aria-hidden="true" />
            AI Audit Summary
          </div>
          <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-2.5 text-[13px] leading-relaxed text-slate-700">
            <p className="whitespace-pre-line">{approval.aiSummary}</p>
          </div>
        </div>

        <div>
          <label htmlFor="override-notes" className="mb-1 flex items-center justify-between text-[11px] font-semibold text-slate-700">
            <span>
              Override / Audit Notes <span className="font-normal text-slate-400">(optional)</span>
            </span>
            <span className="font-mono text-[10px] font-normal text-slate-400">{notes.length}/1000</span>
          </label>
          <textarea
            id="override-notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value.slice(0, 1000))}
            disabled={busy}
            rows={2}
            placeholder="e.g. Approved after confirming revised purchase order with Procurement; vendor to submit NPWP before next payout."
            className="block w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs leading-relaxed text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:cursor-not-allowed disabled:bg-slate-50"
          />
        </div>

        <div className="space-y-2.5 border-t border-slate-100 pt-3">
          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-500">
            <UserCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            <span>
              Reviewing as <span className="font-semibold text-slate-700">{reviewer.name}</span> — {reviewer.role}. Your
              decision and notes are written permanently to the audit trail.
            </span>
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => handleDecision("APPROVED")}
              disabled={busy}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-3.5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {pending === "APPROVED" ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              )}
              {pending === "APPROVED" ? "Executing webhook…" : "Authorize & Execute Disbursement"}
            </button>
            <button
              type="button"
              onClick={() => handleDecision("REJECTED")}
              disabled={busy}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-rose-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-rose-700 shadow-sm transition hover:bg-rose-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
            >
              {pending === "REJECTED" ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <XCircle className="h-4 w-4" aria-hidden="true" />
              )}
              {pending === "REJECTED" ? "Rejecting…" : "Reject Invoice"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Final decision / disbursement receipt card
// ---------------------------------------------------------------------------

function SummaryField({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[9px] font-bold uppercase tracking-[0.12em] text-slate-400">{label}</dt>
      <dd className={`mt-0.5 break-words text-xs font-medium text-slate-800 ${mono ? "font-mono tabular-nums" : ""}`}>
        {children}
      </dd>
    </div>
  );
}

function DecisionSummaryCard({ invoice, tone }: { invoice: InvoiceDTO; tone: "disbursed" | "rejected" }) {
  const approval = invoice.approval;
  if (!approval) return null;
  const disbursed = tone === "disbursed";

  return (
    <section
      aria-label={disbursed ? "Disbursement receipt" : "Rejection summary"}
      className={`overflow-hidden rounded-xl border bg-white shadow-sm ${
        disbursed ? "border-emerald-300" : "border-rose-300"
      }`}
    >
      <div
        className={`flex items-start justify-between gap-3 border-b px-4 py-3.5 ${
          disbursed
            ? "border-emerald-200 bg-gradient-to-r from-emerald-50 to-teal-50/50"
            : "border-rose-200 bg-gradient-to-r from-rose-50 to-orange-50/40"
        }`}
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <div
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white shadow-sm ${
              disbursed ? "bg-emerald-600" : "bg-rose-600"
            }`}
          >
            {disbursed ? (
              <BadgeCheck className="h-4 w-4" aria-hidden="true" />
            ) : (
              <CircleSlash className="h-4 w-4" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className={`text-sm font-semibold tracking-tight ${disbursed ? "text-emerald-950" : "text-rose-950"}`}>
              {disbursed ? "Disbursement Executed — HITL Gate Cleared" : "Invoice Rejected — Disbursement Blocked"}
            </h2>
            <p className="mt-0.5 truncate text-xs text-slate-600">
              <span className="font-mono font-semibold text-slate-700">{invoice.invoiceNumber}</span> · {invoice.vendor.name}
            </p>
          </div>
        </div>
        <RiskBadge risk={approval.riskLevel} className="mt-0.5" />
      </div>

      <div className="space-y-3 px-4 py-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          {disbursed ? (
            <SummaryField label="Payment Receipt ID" mono>
              <span className="inline-flex items-center gap-1 text-emerald-700">
                <Receipt className="h-3 w-3" aria-hidden="true" />
                {approval.webhookReceiptId ?? "—"}
              </span>
            </SummaryField>
          ) : (
            <SummaryField label="Withheld Amount" mono>
              <span className="text-rose-700">{formatRupiah(invoice.netPayout)}</span>
            </SummaryField>
          )}
          <SummaryField label={disbursed ? "Net Amount Disbursed" : "Decision"} mono={disbursed}>
            {disbursed ? formatRupiah(invoice.netPayout) : <span className="text-rose-700">REJECTED — no payout</span>}
          </SummaryField>
          <SummaryField label="Decision Time">{formatDateTime(approval.decidedAt)}</SummaryField>
          <SummaryField label={disbursed ? "Authorized By" : "Rejected By"}>{approval.reviewerName ?? "—"}</SummaryField>
          <SummaryField label="Beneficiary">{invoice.vendor.name}</SummaryField>
          <SummaryField label="Bank Account">
            {invoice.vendor.bankName} · {maskBankAccount(invoice.vendor.bankAccount)}
          </SummaryField>
        </dl>

        {approval.overrideNotes ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-700">
            <span className="font-semibold text-slate-800">Override / audit notes:</span> {approval.overrideNotes}
          </div>
        ) : null}

        <p className="text-[11px] leading-relaxed text-slate-500">
          {disbursed
            ? "Simulated payment-gateway webhook accepted — no real funds were moved. The HITL gate decision and webhook receipt are recorded in the execution trace."
            : "The HITL gate blocked this payout. No payment-gateway instruction was sent; the full decision audit trail is preserved in the execution trace."}
        </p>
      </div>
    </section>
  );
}
