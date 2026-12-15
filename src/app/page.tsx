"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, RotateCcw, ShieldCheck, X } from "lucide-react";
import { ComplianceGatePanel } from "@/components/ApprovalGate";
import { ExecutionTrace } from "@/components/ExecutionTrace";
import { InvoiceQueue } from "@/components/InvoiceQueue";
import { KpiStrip } from "@/components/KpiStrip";
import { formatRupiah } from "@/lib/format";
import type {
  ApiErrorBody,
  DecisionResponse,
  InvoiceDTO,
  InvoicesResponse,
  ResetResponse,
} from "@/lib/types";

const REVIEWER = { name: "Rina Wijaya", role: "Finance Controller" } as const;

type Banner = {
  tone: "error" | "success" | "info";
  title: string;
  message: string;
  hint?: string;
};

const POLL_INTERVAL_MS = 800;

export default function DashboardPage() {
  const [invoices, setInvoices] = useState<InvoiceDTO[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Clear any live-trace polling timer if the page unmounts mid-audit.
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  // Initial load: fetch the invoice queue and auto-select the first case.
  useEffect(() => {
    let cancelled = false;

    async function loadInitial() {
      try {
        const res = await fetch("/api/invoices", { cache: "no-store" });
        const data: unknown = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          const err = (data ?? {}) as ApiErrorBody;
          setBanner({
            tone: "error",
            title: "Unable to load invoice queue",
            message: err.error ?? `Request failed (${res.status})`,
            hint: err.hint ?? "Make sure the database is initialised (npm run db:push && npm run db:seed).",
          });
          return;
        }
        const payload = data as InvoicesResponse;
        setInvoices(payload.invoices);
        setSelectedId((current) => current ?? payload.invoices[0]?.id ?? null);
      } catch (error) {
        if (cancelled) return;
        setBanner({
          tone: "error",
          title: "Unable to reach the server",
          message: error instanceof Error ? error.message : "Network error while loading invoices.",
          hint: "Confirm the dev server is running and refresh the page.",
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = useCallback(async (): Promise<InvoiceDTO[] | null> => {
    try {
      const res = await fetch("/api/invoices", { cache: "no-store" });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const err = (data ?? {}) as ApiErrorBody;
        setBanner({
          tone: "error",
          title: "Unable to refresh invoice queue",
          message: err.error ?? `Request failed (${res.status})`,
          hint: err.hint,
        });
        return null;
      }
      const payload = data as InvoicesResponse;
      setInvoices(payload.invoices);
      return payload.invoices;
    } catch (error) {
      setBanner({
        tone: "error",
        title: "Unable to reach the server",
        message: error instanceof Error ? error.message : "Network error while refreshing invoices.",
      });
      return null;
    }
  }, []);

  const runAudit = useCallback(
    async (invoiceId: string) => {
      if (runningId) return;
      setRunningId(invoiceId);
      setSelectedId(invoiceId);
      setBanner(null);

      // Optimistically reset the invoice locally so the UI reacts immediately.
      setInvoices((previous) =>
        previous.map((invoice) =>
          invoice.id === invoiceId
            ? {
                ...invoice,
                status: "AUDITING",
                logs: [],
                approval: null,
                taxRate: 0,
                taxDeducted: 0,
                netPayout: 0,
              }
            : invoice,
        ),
      );

      // Poll while the orchestrator runs so reasoning steps + tool payloads
      // stream into the trace timeline live.
      let finished = false;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      pollTimerRef.current = setInterval(() => {
        if (finished) return;
        void (async () => {
          try {
            const res = await fetch("/api/invoices", { cache: "no-store" });
            if (!res.ok || finished) return;
            const data = (await res.json()) as InvoicesResponse;
            if (!finished) setInvoices(data.invoices);
          } catch {
            // Transient polling failures are ignored; the POST result is authoritative.
          }
        })();
      }, POLL_INTERVAL_MS);

      try {
        const res = await fetch(`/api/agent/audit/${invoiceId}`, { method: "POST" });
        const data: unknown = await res.json().catch(() => null);
        finished = true;
        if (pollTimerRef.current) {
          clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }

        if (!res.ok) {
          const err = (data ?? {}) as ApiErrorBody;
          setBanner({
            tone: "error",
            title: err.code ? `Audit halted · ${err.code}` : "Audit halted",
            message: err.error ?? `Audit request failed (${res.status}).`,
            hint: err.hint,
          });
        } else {
          const ok = data as {
            invoice: InvoiceDTO;
            turns: number;
            provider?: string;
            model?: string;
            fallbackUsed?: boolean;
          };
          const providerLabel =
            ok.provider === "deepseek"
              ? `DeepSeek (${ok.model ?? "deepseek-chat"})`
              : ok.provider === "gemini"
                ? `Gemini (${ok.model ?? "gemini-2.5-flash"})`
                : "the AI agent";
          const fallbackNote = ok.fallbackUsed && ok.provider === "gemini" ? " · automatic fallback" : "";
          setBanner({
            tone: "info",
            title: `Audit staged at Human-in-the-Loop gate · ${ok.invoice.invoiceNumber}`,
            message: `Executed by ${providerLabel}${fallbackNote} · ${ok.invoice.vendor.name} · Risk ${ok.invoice.approval?.riskLevel ?? "?"} · Net payout ${formatRupiah(ok.invoice.netPayout)}. Review the anomalies and authorize or reject the disbursement in the compliance gate.`,
          });
        }
      } catch (error) {
        finished = true;
        if (pollTimerRef.current) {
          clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        setBanner({
          tone: "error",
          title: "Network error",
          message: error instanceof Error ? error.message : "Could not reach the audit endpoint.",
          hint: "Confirm the server is running and retry the audit.",
        });
      } finally {
        finished = true;
        if (pollTimerRef.current) {
          clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        await refresh();
        setRunningId(null);
      }
    },
    [runningId, refresh],
  );

  const decide = useCallback(
    async (invoiceId: string, decision: "APPROVED" | "REJECTED", overrideNotes: string) => {
      if (decidingId) return;
      setDecidingId(invoiceId);
      setBanner(null);
      try {
        const res = await fetch(`/api/approvals/${invoiceId}/decide`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            reviewerName: REVIEWER.name,
            overrideNotes: overrideNotes.trim() ? overrideNotes.trim() : undefined,
          }),
        });
        const data: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const err = (data ?? {}) as ApiErrorBody;
          setBanner({
            tone: "error",
            title: err.code ? `Decision failed · ${err.code}` : "Decision failed",
            message: err.error ?? `Approval request failed (${res.status}).`,
            hint: err.hint,
          });
          await refresh();
          return;
        }
        const ok = data as DecisionResponse;
        setInvoices((previous) => previous.map((invoice) => (invoice.id === invoiceId ? ok.invoice : invoice)));
        if (decision === "APPROVED") {
          const receiptId = ok.receipt?.receiptId ?? ok.invoice.approval?.webhookReceiptId ?? "";
          setBanner({
            tone: "success",
            title: `Disbursement executed · ${receiptId}`,
            message: `${ok.invoice.invoiceNumber} marked DISBURSED. ${formatRupiah(ok.invoice.netPayout)} sent to ${ok.invoice.vendor.name} via the simulated payment gateway webhook.`,
          });
        } else {
          setBanner({
            tone: "success",
            title: `Invoice rejected · ${ok.invoice.invoiceNumber}`,
            message: `${ok.invoice.invoiceNumber} marked REJECTED. No disbursement instruction was sent; ${formatRupiah(ok.invoice.netPayout)} withheld.`,
          });
        }
      } catch (error) {
        setBanner({
          tone: "error",
          title: "Network error",
          message: error instanceof Error ? error.message : "Could not reach the approvals endpoint.",
          hint: "Confirm the server is running and retry the decision.",
        });
      } finally {
        setDecidingId(null);
      }
    },
    [decidingId, refresh],
  );

  const resetDemo = useCallback(async () => {
    if (resetting || runningId || decidingId) return;
    setResetting(true);
    setBanner(null);
    try {
      const res = await fetch("/api/demo/reset", { method: "POST" });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const err = (data ?? {}) as ApiErrorBody;
        setBanner({
          tone: "error",
          title: err.code ? `Reset failed · ${err.code}` : "Reset failed",
          message: err.error ?? `Reset request failed (${res.status}).`,
          hint: err.hint,
        });
        await refresh();
        return;
      }
      const ok = data as ResetResponse;
      setInvoices(ok.invoices);
      setSelectedId(ok.invoices[0]?.id ?? null);
      setBanner({
        tone: "success",
        title: "Demo data reset",
        message: ok.message,
      });
    } catch (error) {
      setBanner({
        tone: "error",
        title: "Network error",
        message: error instanceof Error ? error.message : "Could not reach the demo reset endpoint.",
        hint: "Confirm the server is running and retry.",
      });
    } finally {
      setResetting(false);
    }
  }, [resetting, runningId, decidingId, refresh]);

  const selected = invoices.find((invoice) => invoice.id === selectedId) ?? null;
  const anyBusy = Boolean(runningId || decidingId || resetting);

  return (
    <div className="ops-backdrop min-h-screen">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85">
        <div className="mx-auto flex h-16 max-w-[1600px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[17px] font-semibold leading-tight tracking-tight text-slate-900">
                  AuditFlow Agent
                </span>
                <span className="hidden items-center rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em] text-indigo-700 sm:inline-flex">
                  Demo env
                </span>
              </div>
              <p className="truncate text-[11px] text-slate-500 sm:text-xs">
                Autonomous Vendor &amp; Tax Compliance Auditor
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <div
              className="flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 py-1 pl-1 pr-2.5 sm:pr-3.5"
              title="Pre-filled demo reviewer — no login required"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-800 text-[10px] font-bold text-white">
                RW
              </span>
              <span className="hidden text-xs font-medium leading-none text-slate-700 md:inline">
                Rina Wijaya <span className="px-0.5 text-slate-400">—</span> Finance Controller
              </span>
              <span className="text-xs font-semibold leading-none text-slate-700 md:hidden">Rina W.</span>
            </div>

            <button
              type="button"
              onClick={() => void resetDemo()}
              disabled={anyBusy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3"
            >
              {resetting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{resetting ? "Resetting…" : "Reset Demo Data"}</span>
              <span className="sm:hidden">{resetting ? "Resetting…" : "Reset"}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] space-y-5 px-4 py-5 sm:px-6 lg:px-8">
        <KpiStrip invoices={invoices} />

        {banner ? <BannerBar banner={banner} onDismiss={() => setBanner(null)} /> : null}

        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[45fr_55fr]">
          <div className="min-w-0 space-y-4">
            {selected ? (
              <ComplianceGatePanel
                invoice={selected}
                reviewer={REVIEWER}
                deciding={decidingId === selected.id}
                onDecide={decide}
              />
            ) : null}

            <InvoiceQueue
              invoices={invoices}
              selectedId={selectedId}
              runningId={runningId}
              loading={loading}
              onSelect={setSelectedId}
              onRunAudit={(invoiceId) => void runAudit(invoiceId)}
            />
          </div>

          <div className="thin-scroll min-w-0 xl:sticky xl:top-[84px] xl:max-h-[calc(100vh-104px)] xl:overflow-y-auto">
            <ExecutionTrace invoice={selected} isRunning={Boolean(selected && runningId === selected.id)} />
          </div>
        </div>

        <footer className="flex flex-col items-start justify-between gap-1 pb-2 pt-1 text-[11px] text-slate-400 sm:flex-row sm:items-center">
          <span>
            AuditFlow Agent · DeepSeek (deepseek-chat) function calling with Gemini 2.5 Flash fallback + 3
            deterministic compliance tools · Human-in-the-Loop gate enforced before any payout.
          </span>
          <span>100% synthetic dataset · simulated payment gateway · no real funds moved.</span>
        </footer>
      </main>
    </div>
  );
}

function BannerBar({ banner, onDismiss }: { banner: Banner; onDismiss: () => void }) {
  const toneClasses: Record<Banner["tone"], { wrap: string; iconWrap: string; title: string; hint: string }> = {
    error: {
      wrap: "border-rose-300 bg-rose-50",
      iconWrap: "bg-rose-100 text-rose-700",
      title: "text-rose-950",
      hint: "text-rose-800",
    },
    success: {
      wrap: "border-emerald-300 bg-emerald-50",
      iconWrap: "bg-emerald-100 text-emerald-700",
      title: "text-emerald-950",
      hint: "text-emerald-800",
    },
    info: {
      wrap: "border-amber-300 bg-amber-50",
      iconWrap: "bg-amber-100 text-amber-700",
      title: "text-amber-950",
      hint: "text-amber-900",
    },
  };
  const tone = toneClasses[banner.tone];
  const Icon = banner.tone === "error" ? AlertTriangle : banner.tone === "success" ? CheckCircle2 : Info;

  return (
    <div role="alert" className={`flex items-start gap-3 rounded-xl border px-4 py-3 shadow-sm ${tone.wrap}`}>
      <div className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${tone.iconWrap}`}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <p className={`text-sm font-semibold leading-tight ${tone.title}`}>{banner.title}</p>
        <p className={`mt-1 text-xs leading-relaxed ${tone.hint}`}>{banner.message}</p>
        {banner.hint ? (
          <p className={`mt-1.5 text-xs leading-relaxed ${tone.hint}`}>
            <span className="font-bold uppercase tracking-wide">Next step:</span> {banner.hint}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss message"
        className={`shrink-0 rounded-md p-1 transition hover:bg-black/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 ${tone.title}`}
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
