import { BadgeCheck, Clock3, ShieldAlert, Wallet, type LucideIcon } from "lucide-react";
import { formatRupiah } from "@/lib/format";
import type { InvoiceDTO } from "@/lib/types";

type Tone = "indigo" | "slate" | "amber" | "emerald";

const TONE_CLASSES: Record<Tone, { iconWrap: string; value: string; accent: string }> = {
  indigo: {
    iconWrap: "border-indigo-100 bg-indigo-50 text-indigo-600",
    value: "text-slate-900",
    accent: "bg-indigo-500",
  },
  slate: {
    iconWrap: "border-slate-200 bg-slate-100 text-slate-600",
    value: "text-slate-900",
    accent: "bg-slate-400",
  },
  amber: {
    iconWrap: "border-amber-200 bg-amber-50 text-amber-600",
    value: "text-slate-900",
    accent: "bg-amber-500",
  },
  emerald: {
    iconWrap: "border-emerald-200 bg-emerald-50 text-emerald-600",
    value: "text-slate-900",
    accent: "bg-emerald-500",
  },
};

interface KpiCardProps {
  icon: LucideIcon;
  label: string;
  value: string;
  sub: string;
  tone: Tone;
  highlight?: boolean;
}

function KpiCard({ icon: Icon, label, value, sub, tone, highlight = false }: KpiCardProps) {
  const toneClasses = TONE_CLASSES[tone];
  return (
    <div
      className={`relative overflow-hidden rounded-xl border bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition ${
        highlight ? "border-amber-300 ring-1 ring-amber-200/70" : "border-slate-200"
      }`}
    >
      <span className={`absolute inset-x-0 top-0 h-0.5 ${toneClasses.accent}`} aria-hidden="true" />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">{label}</p>
          <p className={`mt-1.5 truncate text-[22px] font-semibold leading-tight tracking-tight tabular-nums ${toneClasses.value}`}>
            {value}
          </p>
          <p className="mt-1 truncate text-[11px] text-slate-500">{sub}</p>
        </div>
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${toneClasses.iconWrap}`}>
          <Icon className="h-4 w-4" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

export function KpiStrip({ invoices }: { invoices: InvoiceDTO[] }) {
  const audited = invoices.filter(
    (invoice) =>
      invoice.status === "AWAITING_HUMAN_APPROVAL" ||
      invoice.status === "APPROVED" ||
      invoice.status === "DISBURSED",
  );
  const totalStagedPayout = audited.reduce((sum, invoice) => sum + invoice.netPayout, 0);
  const pendingAudits = invoices.filter(
    (invoice) => invoice.status === "PENDING" || invoice.status === "AUDITING",
  ).length;
  const awaitingApproval = invoices.filter((invoice) => invoice.status === "AWAITING_HUMAN_APPROVAL").length;
  const disbursed = invoices.filter((invoice) => invoice.status === "DISBURSED");
  const disbursedTotal = disbursed.reduce((sum, invoice) => sum + invoice.netPayout, 0);
  const rejectedCount = invoices.filter((invoice) => invoice.status === "REJECTED").length;

  return (
    <section aria-label="Key performance indicators" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard
        icon={Wallet}
        tone="indigo"
        label="Total Staged Payout (IDR)"
        value={formatRupiah(totalStagedPayout)}
        sub={`Net of PPh 23 · ${audited.length} audited invoice${audited.length === 1 ? "" : "s"}`}
      />
      <KpiCard
        icon={Clock3}
        tone="slate"
        label="Pending Audits"
        value={String(pendingAudits)}
        sub={`${invoices.length} synthetic invoices in queue`}
      />
      <KpiCard
        icon={ShieldAlert}
        tone="amber"
        label="Awaiting Human Approval"
        value={String(awaitingApproval)}
        sub={awaitingApproval > 0 ? "Halted at HITL compliance gate" : "No payouts blocked at the gate"}
        highlight={awaitingApproval > 0}
      />
      <KpiCard
        icon={BadgeCheck}
        tone="emerald"
        label="Disbursed Verified"
        value={String(disbursed.length)}
        sub={
          disbursed.length > 0
            ? `${formatRupiah(disbursedTotal)} settled via webhook`
            : rejectedCount > 0
              ? `${rejectedCount} rejected · no funds released`
              : "No disbursements executed yet"
        }
      />
    </section>
  );
}
