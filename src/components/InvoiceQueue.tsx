"use client";

import {
  ArrowDownToLine,
  FileText,
  Loader2,
  Play,
  Receipt,
  ShieldAlert,
} from "lucide-react";
import { RiskBadge, StatusBadge } from "@/components/Badges";
import { formatRupiah, formatServiceCategory, formatTaxRate } from "@/lib/format";
import type { InvoiceDTO } from "@/lib/types";

interface InvoiceQueueProps {
  invoices: InvoiceDTO[];
  selectedId: string | null;
  runningId: string | null;
  loading: boolean;
  onSelect: (invoiceId: string) => void;
  onRunAudit: (invoiceId: string) => void;
}

export function InvoiceQueue({
  invoices,
  selectedId,
  runningId,
  loading,
  onSelect,
  onRunAudit,
}: InvoiceQueueProps) {
  return (
    <section aria-label="Invoice queue" className="rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight text-slate-900">Invoice Queue</h2>
            <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-600">
              {invoices.length}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Synthetic Indonesian B2B cases · select an invoice to inspect its live agent trace
          </p>
        </div>
      </div>

      <div className="space-y-2.5 p-3">
        {loading && invoices.length === 0
          ? Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="animate-pulse rounded-xl border border-slate-200 p-4">
                <div className="flex items-center justify-between">
                  <div className="h-3 w-24 rounded bg-slate-200" />
                  <div className="h-4 w-24 rounded-full bg-slate-200" />
                </div>
                <div className="mt-3 h-4 w-48 rounded bg-slate-200" />
                <div className="mt-3 grid grid-cols-3 gap-2">
                  <div className="h-9 rounded bg-slate-100" />
                  <div className="h-9 rounded bg-slate-100" />
                  <div className="h-9 rounded bg-slate-100" />
                </div>
              </div>
            ))
          : null}

        {!loading && invoices.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">
            No invoices found. Click <span className="font-semibold text-slate-700">Reset Demo Data</span> to seed the synthetic
            dataset.
          </div>
        ) : null}

        {invoices.map((invoice) => (
          <InvoiceCard
            key={invoice.id}
            invoice={invoice}
            selected={invoice.id === selectedId}
            running={runningId === invoice.id}
            anyRunning={Boolean(runningId)}
            onSelect={onSelect}
            onRunAudit={onRunAudit}
          />
        ))}
      </div>
    </section>
  );
}

interface InvoiceCardProps {
  invoice: InvoiceDTO;
  selected: boolean;
  running: boolean;
  anyRunning: boolean;
  onSelect: (invoiceId: string) => void;
  onRunAudit: (invoiceId: string) => void;
}

function InvoiceCard({ invoice, selected, running, anyRunning, onSelect, onRunAudit }: InvoiceCardProps) {
  const { status, approval, vendor, contract } = invoice;
  const isAuditable = status === "PENDING";
  const isAwaiting = status === "AWAITING_HUMAN_APPROVAL";
  const isAuditing = status === "AUDITING" || running;

  const cardBorder = isAwaiting
    ? "border-amber-300 bg-amber-50/20"
    : selected
      ? "border-indigo-300 bg-indigo-50/20"
      : "border-slate-200 bg-white hover:border-slate-300";

  return (
    <div
      className={`rounded-xl border transition focus-within:ring-2 focus-within:ring-indigo-500/30 ${cardBorder} ${
        selected ? "shadow-[0_0_0_2px_rgba(99,102,241,0.18)]" : ""
      }`}
    >
      <button
        type="button"
        onClick={() => onSelect(invoice.id)}
        aria-pressed={selected}
        className="block w-full rounded-t-xl px-4 pb-3 pt-3 text-left focus:outline-none"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-bold tracking-tight text-slate-700">
              {invoice.invoiceNumber}
            </span>
            <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-500">
              <FileText className="h-3 w-3" aria-hidden="true" />
              {contract.contractNumber}
            </span>
            {approval ? <RiskBadge risk={approval.riskLevel} /> : null}
          </div>
          <StatusBadge status={status} />
        </div>

        <div className="mt-1.5 flex items-baseline justify-between gap-2">
          <h3 className="truncate text-[15px] font-semibold tracking-tight text-slate-900">{vendor.name}</h3>
          <span className="hidden shrink-0 text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:inline">
            {formatServiceCategory(contract.serviceCategory)}
          </span>
        </div>
        <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-500" title={invoice.description}>
          {invoice.description}
        </p>

        <div className="mt-2.5 grid grid-cols-3 gap-2 rounded-lg border border-slate-100 bg-slate-50/80 px-2.5 py-2">
          <div className="min-w-0">
            <div className="text-[9px] font-bold uppercase tracking-[0.1em] text-slate-400">Gross Amount</div>
            <div className="mt-0.5 truncate font-mono text-[13px] font-semibold tabular-nums text-slate-800">
              {formatRupiah(invoice.grossAmount)}
            </div>
          </div>
          <div className="min-w-0 border-l border-slate-200/80 pl-2.5">
            <div className="text-[9px] font-bold uppercase tracking-[0.1em] text-slate-400">Tax Rate</div>
            <div
              className={`mt-0.5 truncate font-mono text-[13px] font-semibold tabular-nums ${
                invoice.taxRate === 4
                  ? "text-amber-700"
                  : invoice.taxRate > 0
                    ? "text-slate-800"
                    : "text-slate-400"
              }`}
            >
              {formatTaxRate(invoice.taxRate)}
              {invoice.taxRate > 0 ? (
                <span className="ml-1 font-sans text-[9px] font-semibold uppercase tracking-wide text-slate-400">PPh 23</span>
              ) : null}
            </div>
          </div>
          <div className="min-w-0 border-l border-slate-200/80 pl-2.5">
            <div className="text-[9px] font-bold uppercase tracking-[0.1em] text-slate-400">Net Payout</div>
            <div
              className={`mt-0.5 truncate font-mono text-[13px] font-semibold tabular-nums ${
                invoice.netPayout > 0 ? "text-slate-900" : "text-slate-400"
              }`}
            >
              {invoice.netPayout > 0 ? formatRupiah(invoice.netPayout) : "—"}
            </div>
          </div>
        </div>
      </button>

      <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2.5">
        <div className="min-w-0 text-[11px] text-slate-500">
          {approval && approval.decision === "APPROVED" && approval.webhookReceiptId ? (
            <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-emerald-700">
              <Receipt className="h-3 w-3" aria-hidden="true" />
              {approval.webhookReceiptId}
            </span>
          ) : approval && approval.decision === "REJECTED" ? (
            <span className="truncate">
              Declined by <span className="font-semibold text-slate-700">{approval.reviewerName ?? "reviewer"}</span>
            </span>
          ) : approval ? (
            <span className="truncate">
              Net payout{" "}
              <span className="font-mono font-semibold text-slate-700 tabular-nums">
                {formatRupiah(approval.recommendedNetPayout)}
              </span>{" "}
              · {approval.anomalyFlags.length} anomaly flag{approval.anomalyFlags.length === 1 ? "" : "s"}
            </span>
          ) : (
            <span className="truncate">
              Contract ceiling <span className="font-mono font-semibold text-slate-700 tabular-nums">{formatRupiah(contract.maxBudget)}</span>
              <span className="hidden sm:inline"> · NPWP {vendor.npwp ? "on file" : "missing"}</span>
            </span>
          )}
        </div>

        {isAuditable || isAuditing ? (
          <button
            type="button"
            onClick={() => onRunAudit(invoice.id)}
            disabled={anyRunning}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isAuditing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            )}
            {isAuditing ? "Auditing…" : "Run Autonomous Audit"}
          </button>
        ) : isAwaiting ? (
          <button
            type="button"
            onClick={() => onSelect(invoice.id)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 transition hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2"
          >
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            Review Gate
            <ArrowDownToLine className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : (
          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            {status === "DISBURSED" ? "Verified" : status === "REJECTED" ? "Closed" : status}
          </span>
        )}
      </div>
    </div>
  );
}
