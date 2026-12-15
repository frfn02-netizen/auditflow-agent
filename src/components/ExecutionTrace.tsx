"use client";

import {
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleAlert,
  Code2,
  Loader2,
  ShieldAlert,
  Sparkles,
  Timer,
  XCircle,
} from "lucide-react";
import { PHASE_META, StatusBadge } from "@/components/Badges";
import { prettyJson, formatRupiah, formatTaxRate } from "@/lib/format";
import type { InvoiceDTO, ToolName } from "@/lib/types";

interface ExecutionTraceProps {
  invoice: InvoiceDTO | null;
  isRunning: boolean;
}

export function ExecutionTrace({ invoice, isRunning }: ExecutionTraceProps) {
  const logs = invoice?.logs ?? [];
  const totalDuration = logs.reduce((sum, log) => sum + log.durationMs, 0);

  return (
    <section
      aria-label="Live agent execution trace"
      className="flex h-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight text-slate-900">Live Agent Execution Trace</h2>
            {isRunning ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-sky-700">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" aria-hidden="true" />
                Agent working
              </span>
            ) : null}
            {logs.length > 0 ? (
              <span className="inline-flex items-center gap-2 text-[10px] font-semibold text-slate-400">
                <span className="font-mono">{logs.length} steps</span>
                <span className="text-slate-300">·</span>
                <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                  <Timer className="h-3 w-3" aria-hidden="true" />
                  {totalDuration} ms
                </span>
              </span>
            ) : null}
          </div>
          <p className="mt-1 truncate text-xs text-slate-500">
            {invoice ? (
              <>
                {invoice.invoiceNumber} <span className="text-slate-300">·</span> {invoice.vendor.name}{" "}
                <span className="text-slate-300">·</span> <span className="font-mono text-[11px]">{invoice.id}</span>
              </>
            ) : (
              "Select an invoice to inspect its execution trace"
            )}
          </p>
        </div>
        {invoice ? (
          <div className="flex shrink-0 items-center gap-2">
            {invoice.approval ? (
              <span className="hidden font-mono text-[10px] font-semibold text-slate-400 sm:inline">
                gate {invoice.approval.decision}
              </span>
            ) : null}
            <StatusBadge status={invoice.status} />
          </div>
        ) : null}
      </div>

      {invoice ? (
        <div className="border-b border-slate-200 bg-slate-50/70 px-5 py-2.5">
          <AgentPipeline invoice={invoice} />
        </div>
      ) : null}

      <div className="thin-scroll flex-1 overflow-y-auto px-5 py-4">
        {!invoice ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/50 px-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-400 shadow-sm">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-semibold text-slate-700">No invoice selected</p>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
              Pick an invoice from the queue to inspect its reasoning steps, tool payloads and human-in-the-loop audit
              trail.
            </p>
          </div>
        ) : logs.length === 0 ? (
          isRunning || invoice.status === "AUDITING" ? (
            <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-sky-200 bg-sky-50/40 px-6 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-sky-600" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-slate-800">The AI agent is decomposing the audit task…</p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                DeepSeek (deepseek-chat) reasons first with automatic Gemini fallback. Provider metadata, tool calls and
                tool results stream into this timeline as the agent writes them to the audit log.
              </p>
            </div>
          ) : (
            <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/50 px-6 py-8 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-indigo-500 shadow-sm">
                <Sparkles className="h-5 w-5" aria-hidden="true" />
              </div>
              <p className="mt-3 text-sm font-semibold text-slate-700">No execution trace yet</p>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                Click <span className="font-semibold text-slate-700">Run Autonomous Audit</span> on{" "}
                <span className="font-mono font-semibold text-slate-700">{invoice.invoiceNumber}</span> to watch the agent
                plan the audit, call three deterministic tools, and halt at the Human-in-the-Loop gate.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5 text-[10px] font-semibold text-slate-500">
                <span className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono">1 · verifyContractAndDuplicate</span>
                <ChevronRight className="h-3 w-3 text-slate-300" aria-hidden="true" />
                <span className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono">2 · calculateTaxCompliance</span>
                <ChevronRight className="h-3 w-3 text-slate-300" aria-hidden="true" />
                <span className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono">3 · stageDisbursementForApproval</span>
                <ChevronRight className="h-3 w-3 text-slate-300" aria-hidden="true" />
                <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 font-mono text-amber-800">HITL halt</span>
              </div>
            </div>
          )
        ) : (
          <ol className="relative space-y-3">
            {logs.map((log, index) => {
              const meta = PHASE_META[log.phase];
              const Icon = meta.icon;
              const isLast = index === logs.length - 1;
              const hasPayload = log.toolInput !== null || log.toolOutput !== null;
              const payloadLabel =
                log.toolInput !== null && log.toolOutput !== null
                  ? "input & output"
                  : log.toolOutput !== null
                    ? "output"
                    : "input";
              return (
                <li key={log.id} className="relative flex gap-3">
                  <div className="flex flex-col items-center">
                    <div
                      className={`z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${meta.iconWrapClassName}`}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </div>
                    {!isLast ? <div className="mt-1 w-px flex-1 bg-slate-200" aria-hidden="true" /> : null}
                  </div>

                  <div className="min-w-0 flex-1 pb-0.5">
                    <div className={`rounded-lg border bg-white px-3.5 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)] ${meta.cardClassName}`}>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-[10px] font-bold tracking-wider text-slate-400">
                          STEP {String(log.stepOrder).padStart(2, "0")}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wide ${meta.badgeClassName}`}
                        >
                          {log.phase}
                        </span>
                        {log.toolName ? (
                          <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                            <Code2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">{log.toolName}</span>
                          </span>
                        ) : null}
                        {log.provider ? (
                          <ProviderBadge provider={log.provider} />
                        ) : null}
                        <span className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums text-slate-500">
                          <Timer className="h-3 w-3" aria-hidden="true" />
                          {log.durationMs} ms
                        </span>
                      </div>

                      <p className="mt-2 whitespace-pre-line text-[13px] leading-relaxed text-slate-700">
                        {log.thoughtProcess}
                      </p>

                      {hasPayload ? (
                        <details className="group mt-2.5 rounded-md border border-slate-200 bg-slate-50/70">
                          <summary className="flex cursor-pointer select-none list-none items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900">
                            <ChevronRight
                              className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90"
                              aria-hidden="true"
                            />
                            Inspect payload · {payloadLabel}
                          </summary>
                          <div className="thin-scroll space-y-2.5 overflow-x-auto border-t border-slate-200 p-2.5">
                            {log.toolInput !== null ? <JsonBlock label="Input" value={log.toolInput} /> : null}
                            {log.toolOutput !== null ? <JsonBlock label="Output" value={log.toolOutput} /> : null}
                          </div>
                        </details>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}

const PROVIDER_BADGE_META: Record<string, { label: string; title: string; className: string }> = {
  deepseek: {
    label: "DeepSeek",
    title: "Executed by DeepSeek (deepseek-chat) — primary LLM provider",
    className: "border-sky-200 bg-sky-50 text-sky-700",
  },
  gemini: {
    label: "Gemini",
    title: "Executed by Gemini (gemini-2.5-flash) — fallback LLM provider",
    className: "border-violet-200 bg-violet-50 text-violet-700",
  },
};

function ProviderBadge({ provider }: { provider: string }) {
  const meta = PROVIDER_BADGE_META[provider];
  if (!meta) {
    return (
      <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
        {provider}
      </span>
    );
  }
  return (
    <span
      title={meta.title}
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}

function JsonBlock({ label, value }: { label: string; value: unknown }) {
  const text = prettyJson(value);
  return (
    <div className="min-w-0">
      <div className="mb-1 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">{label}</div>
      <pre className="thin-scroll max-h-72 overflow-auto rounded-md bg-slate-950 p-2.5 font-mono text-[11px] leading-relaxed text-slate-100">
        {text || "null"}
      </pre>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Compact tool-chain visualisation above the timeline
// ---------------------------------------------------------------------------

type StepState = "done" | "active" | "error" | "awaiting" | "rejected" | "idle";

const PIPELINE_STEPS: { key: ToolName | "hitl"; label: string; title: string }[] = [
  { key: "verifyContractAndDuplicate", label: "Verify", title: "Tool 1 · verifyContractAndDuplicate — duplicate, expiry & budget checks" },
  { key: "calculateTaxCompliance", label: "PPh 23 tax", title: "Tool 2 · calculateTaxCompliance — NPWP validity & 2% / 4% withholding" },
  { key: "stageDisbursementForApproval", label: "Stage", title: "Tool 3 · stageDisbursementForApproval — arms the HITL gate and halts" },
  { key: "hitl", label: "HITL gate", title: "Human-in-the-Loop compliance gate — human decision required" },
];

function toolStepState(invoice: InvoiceDTO, tool: ToolName): StepState {
  const calls = invoice.logs.filter((log) => log.phase === "TOOL_CALL" && log.toolName === tool);
  const results = invoice.logs.filter((log) => log.phase === "TOOL_RESULT" && log.toolName === tool);
  if (results.length > 0) {
    const last = results[results.length - 1];
    const output = last.toolOutput;
    const errored = Boolean(output && typeof output === "object" && "error" in (output as Record<string, unknown>));
    return errored ? "error" : "done";
  }
  if (calls.length > results.length) return "active";
  return "idle";
}

function hitlStepState(invoice: InvoiceDTO): StepState {
  const approval = invoice.approval;
  if (!approval) return "idle";
  if (approval.decision === "PENDING") return "awaiting";
  if (approval.decision === "REJECTED") return "rejected";
  return "done";
}

const STEP_STATE_CLASSES: Record<StepState, string> = {
  done: "border-emerald-200 bg-emerald-50 text-emerald-800",
  active: "border-sky-300 bg-sky-50 text-sky-800",
  error: "border-rose-200 bg-rose-50 text-rose-800",
  awaiting: "border-amber-300 bg-amber-50 text-amber-900",
  rejected: "border-rose-200 bg-rose-50 text-rose-800",
  idle: "border-slate-200 bg-white text-slate-400",
};

function StepIcon({ state }: { state: StepState }) {
  const className = "h-3.5 w-3.5 shrink-0";
  if (state === "done") return <CheckCircle2 className={className} aria-hidden="true" />;
  if (state === "active") return <Loader2 className={`${className} animate-spin`} aria-hidden="true" />;
  if (state === "error") return <CircleAlert className={className} aria-hidden="true" />;
  if (state === "awaiting") return <ShieldAlert className={className} aria-hidden="true" />;
  if (state === "rejected") return <XCircle className={className} aria-hidden="true" />;
  return <Circle className={className} aria-hidden="true" />;
}

function AgentPipeline({ invoice }: { invoice: InvoiceDTO }) {
  const [verify, tax, stage, hitl] = PIPELINE_STEPS;
  const steps: { key: string; label: string; title: string; state: StepState }[] = [
    { ...verify, state: toolStepState(invoice, "verifyContractAndDuplicate") },
    { ...tax, state: toolStepState(invoice, "calculateTaxCompliance") },
    { ...stage, state: toolStepState(invoice, "stageDisbursementForApproval") },
    { ...hitl, state: hitlStepState(invoice) },
  ];

  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5" aria-label="Audit pipeline status">
      {steps.map((step, index) => (
        <div key={step.key} className="flex items-center gap-1.5">
          <span
            title={step.title}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide ${STEP_STATE_CLASSES[step.state]}`}
          >
            <StepIcon state={step.state} />
            {index + 1}. {step.label}
            {step.key === "hitl" && step.state === "awaiting" ? (
              <span className="ml-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" aria-hidden="true" />
            ) : null}
          </span>
          {index < steps.length - 1 ? (
            <span className="hidden h-px w-3 bg-slate-200 sm:block" aria-hidden="true" />
          ) : null}
        </div>
      ))}
      {invoice.approval ? (
        <span className="ml-auto hidden items-center gap-1.5 text-[10px] font-semibold text-slate-500 lg:inline-flex">
          Net <span className="font-mono tabular-nums text-slate-700">{formatRupiah(invoice.approval.recommendedNetPayout)}</span>
          <span className="text-slate-300">·</span>
          PPh 23 <span className="font-mono text-slate-700">{formatTaxRate(invoice.taxRate)}</span>
        </span>
      ) : null}
    </div>
  );
}
