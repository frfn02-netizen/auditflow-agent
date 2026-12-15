import {
  Brain,
  FileJson,
  Loader2,
  ShieldAlert,
  UserCheck,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { AnomalyFlag, InvoiceStatus, LogPhase, RiskLevel } from "@/lib/types";

interface StatusMeta {
  label: string;
  className: string;
  dotClassName: string;
}

export const STATUS_META: Record<InvoiceStatus, StatusMeta> = {
  PENDING: {
    label: "Pending Audit",
    className: "border-slate-200 bg-slate-100 text-slate-600",
    dotClassName: "bg-slate-400",
  },
  AUDITING: {
    label: "Auditing",
    className: "border-sky-200 bg-sky-50 text-sky-700",
    dotClassName: "bg-sky-500",
  },
  AWAITING_HUMAN_APPROVAL: {
    label: "Awaiting Approval",
    className: "border-amber-300 bg-amber-50 text-amber-800",
    dotClassName: "bg-amber-500",
  },
  APPROVED: {
    label: "Approved",
    className: "border-indigo-200 bg-indigo-50 text-indigo-700",
    dotClassName: "bg-indigo-500",
  },
  REJECTED: {
    label: "Rejected",
    className: "border-rose-200 bg-rose-50 text-rose-700",
    dotClassName: "bg-rose-500",
  },
  DISBURSED: {
    label: "Disbursed",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
    dotClassName: "bg-emerald-500",
  },
};

export function StatusBadge({ status }: { status: InvoiceStatus }) {
  const meta = STATUS_META[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${meta.className}`}
    >
      {status === "AUDITING" ? (
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
      ) : (
        <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClassName}`} aria-hidden="true" />
      )}
      {meta.label}
    </span>
  );
}

export const RISK_META: Record<RiskLevel, { label: string; className: string; barClassName: string }> = {
  LOW: {
    label: "LOW RISK",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
    barClassName: "bg-emerald-500",
  },
  MEDIUM: {
    label: "MEDIUM RISK",
    className: "border-amber-300 bg-amber-50 text-amber-800",
    barClassName: "bg-amber-500",
  },
  HIGH: {
    label: "HIGH RISK",
    className: "border-rose-300 bg-rose-50 text-rose-700",
    barClassName: "bg-rose-500",
  },
};

export function RiskBadge({ risk, className = "" }: { risk: RiskLevel; className?: string }) {
  const meta = RISK_META[risk];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider ${meta.className} ${className}`}
    >
      <ShieldAlert className="h-3 w-3" aria-hidden="true" />
      {meta.label}
    </span>
  );
}

interface PhaseMeta {
  badgeClassName: string;
  iconWrapClassName: string;
  cardClassName: string;
  icon: LucideIcon;
}

export const PHASE_META: Record<LogPhase, PhaseMeta> = {
  REASONING: {
    badgeClassName: "border-indigo-200 bg-indigo-50 text-indigo-700",
    iconWrapClassName: "border-indigo-200 bg-indigo-50 text-indigo-600",
    cardClassName: "border-slate-200",
    icon: Brain,
  },
  TOOL_CALL: {
    badgeClassName: "border-sky-200 bg-sky-50 text-sky-700",
    iconWrapClassName: "border-sky-200 bg-sky-50 text-sky-600",
    cardClassName: "border-slate-200",
    icon: Wrench,
  },
  TOOL_RESULT: {
    badgeClassName: "border-violet-200 bg-violet-50 text-violet-700",
    iconWrapClassName: "border-violet-200 bg-violet-50 text-violet-600",
    cardClassName: "border-slate-200",
    icon: FileJson,
  },
  HITL_GATE: {
    badgeClassName: "border-amber-300 bg-amber-50 text-amber-800",
    iconWrapClassName: "border-amber-300 bg-amber-50 text-amber-700",
    cardClassName: "border-amber-200",
    icon: UserCheck,
  },
  EXECUTION: {
    badgeClassName: "border-emerald-200 bg-emerald-50 text-emerald-700",
    iconWrapClassName: "border-emerald-200 bg-emerald-50 text-emerald-600",
    cardClassName: "border-emerald-200",
    icon: Zap,
  },
};

export function AnomalyBadge({ severity }: { severity: RiskLevel }) {
  const classes: Record<RiskLevel, string> = {
    HIGH: "border-rose-300 bg-rose-100 text-rose-800",
    MEDIUM: "border-amber-300 bg-amber-100 text-amber-800",
    LOW: "border-sky-200 bg-sky-50 text-sky-700",
  };
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wide ${classes[severity]}`}
    >
      {severity}
    </span>
  );
}

export function AnomalyList({ flags }: { flags: AnomalyFlag[] }) {
  if (flags.length === 0) return null;
  return (
    <ul className="space-y-2">
      {flags.map((flag) => {
        const high = flag.severity === "HIGH";
        const medium = flag.severity === "MEDIUM";
        const boxClass = high
          ? "border-rose-200 bg-rose-50/70"
          : medium
            ? "border-amber-200 bg-amber-50/70"
            : "border-sky-200 bg-sky-50/70";
        return (
          <li key={`${flag.code}-${flag.message}`} className={`rounded-lg border px-3 py-2 ${boxClass}`}>
            <div className="flex flex-wrap items-center gap-1.5">
              <AnomalyBadge severity={flag.severity} />
              <span className="font-mono text-[11px] font-bold tracking-wide text-slate-800">{flag.code}</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-700">{flag.message}</p>
          </li>
        );
      })}
    </ul>
  );
}
