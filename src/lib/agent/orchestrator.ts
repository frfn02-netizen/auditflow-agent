import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
  type GenerateContentResponse,
  type Part,
} from "@google/genai";
import { formatRupiah } from "@/lib/format";
import { findInvoiceDTO } from "@/lib/invoices";
import { prisma } from "@/lib/prisma";
import type { InvoiceDTO, LogPhase } from "@/lib/types";
import { executeTool, ToolError } from "./tools";

/**
 * AuditFlow Agent — Autonomous Orchestrator
 *
 * Uses Gemini (gemini-2.5-flash) with native function calling to decompose an
 * invoice audit into grounded tool calls, reason over each tool result, and
 * halt at the Human-in-the-Loop approval gate. The LLM has no disbursement tool:
 * even a fully compromised model cannot move money without a human decision.
 */

export const GEMINI_MODEL = "gemini-2.5-flash";
export const MAX_TURNS = 6;

const SYSTEM_INSTRUCTION = `You are AuditFlow Agent, an autonomous vendor and tax compliance auditor for an Indonesian B2B finance operations team. You reason over deterministic tool results and NEVER invent numbers, tax rates, NPWP status, contract terms, or anomalies.

MANDATORY AUDIT PROCEDURE
1. Call verifyContractAndDuplicate(invoiceId) first. It checks for an earlier invoice with the same invoiceNumber (double-billing fraud), checks whether the contract has expired, and checks whether grossAmount exceeds the contract maxBudget.
2. Call calculateTaxCompliance(invoiceId) second. It validates the vendor NPWP and applies Indonesian PPh 23 withholding: 2% when NPWP is valid, 4% penalty rate when NPWP is missing or invalid. It stores taxDeducted and netPayout on the invoice.
3. Call stageDisbursementForApproval(invoiceId, riskLevel, anomalyFlags, aiSummary) last. Then STOP immediately.

Call exactly one tool per turn and wait for its result. Never skip, reorder, or repeat a successful tool. Use only the exact invoiceId supplied by the user.

WHEN CALLING stageDisbursementForApproval
- riskLevel: "HIGH" if any anomaly flag from step 1 or step 2 has severity HIGH (duplicate invoice, over-budget, expired contract); otherwise "MEDIUM" if any flag has severity MEDIUM (missing or invalid NPWP); otherwise "LOW".
- anomalyFlags: the combined array of anomaly flag objects exactly as returned in the anomalyFlags field by verifyContractAndDuplicate and calculateTaxCompliance (pass [] when neither returned a flag). Do not drop, rename, or invent flags.
- aiSummary: 2-4 plain sentences addressed to the human finance reviewer. State the invoice number, vendor, contract check outcome (ceiling, duplicates, expiry), NPWP/PPh 23 outcome with the exact withholding and net payout in IDR, and a clear recommendation (for example "Recommend approval" or "Recommend rejection pending fraud investigation").

BOUNDARIES
- You cannot approve, reject, or disburse funds. Only a human reviewer can pass the HITL gate. Never claim a payment was made.
- After stageDisbursementForApproval succeeds, do not call any more tools; the workflow is halted awaiting human approval.
- Keep reasoning concise and factual. All amounts are in Indonesian Rupiah (IDR).`;

const NUDGE_PROMPT =
  "You have not completed the mandatory procedure. Continue the audit now: call the next required deterministic tool (verifyContractAndDuplicate, then calculateTaxCompliance, then stageDisbursementForApproval) with the exact invoiceId supplied by the user.";

export const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: "verifyContractAndDuplicate",
    description:
      "Deterministic contract & fraud pre-check for an invoice. Queries the database for an earlier invoice sharing the same invoiceNumber (excluding the current invoice) to detect double-billing, checks whether the linked contract has expired, and checks whether the invoice grossAmount exceeds the contract maxBudget. Returns structured findings, anomalyFlags ({code, severity, message}[]) and a riskLevel.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        invoiceId: {
          type: Type.STRING,
          description: "Exact invoice id from the ERP context, e.g. inv_2026_001.",
        },
      },
      required: ["invoiceId"],
    },
  },
  {
    name: "calculateTaxCompliance",
    description:
      "Deterministic Indonesian PPh 23 withholding calculator for an invoice. Checks vendor NPWP validity, applies 2% when NPWP is valid or the 4% penalty rate (100% higher) when NPWP is missing/invalid, computes taxDeducted and netPayout = grossAmount - taxDeducted, persists these fields on the invoice, and returns anomalyFlags when the NPWP is missing or invalid.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        invoiceId: {
          type: Type.STRING,
          description: "Exact invoice id from the ERP context, e.g. inv_2026_001.",
        },
      },
      required: ["invoiceId"],
    },
  },
  {
    name: "stageDisbursementForApproval",
    description:
      "Creates or updates the DisbursementApproval record (human-in-the-loop gate) with the risk level, anomaly flags, recommended net payout and AI audit summary, sets Invoice.status to AWAITING_HUMAN_APPROVAL, and strictly HALTS autonomous execution. Must be the final tool call. Requires that calculateTaxCompliance has already been run for the invoice.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        invoiceId: {
          type: Type.STRING,
          description: "Exact invoice id from the ERP context, e.g. inv_2026_001.",
        },
        riskLevel: {
          type: Type.STRING,
          enum: ["LOW", "MEDIUM", "HIGH"],
          description: "Overall audit risk: HIGH for duplicate/over-budget/expired-contract flags, MEDIUM for NPWP penalty flags, LOW when no flags were raised.",
        },
        anomalyFlags: {
          type: Type.ARRAY,
          description:
            "Combined anomaly flags returned by verifyContractAndDuplicate and calculateTaxCompliance, passed through exactly as returned. Empty array when no anomalies were found.",
          items: {
            type: Type.OBJECT,
            properties: {
              code: { type: Type.STRING, description: "Flag code, e.g. OVER_BUDGET, DUPLICATE_INVOICE, MISSING_NPWP." },
              severity: { type: Type.STRING, enum: ["LOW", "MEDIUM", "HIGH"] },
              message: { type: Type.STRING, description: "Human-readable explanation of the anomaly." },
            },
            required: ["code", "severity", "message"],
          },
        },
        aiSummary: {
          type: Type.STRING,
          description:
            "2-4 sentence audit summary for the human finance reviewer: findings, PPh 23 withholding and net payout in IDR, anomalies, and a clear recommendation.",
        },
      },
      required: ["invoiceId", "riskLevel", "anomalyFlags", "aiSummary"],
    },
  },
];

export type AgentErrorCode =
  | "INVOICE_NOT_FOUND"
  | "MISSING_API_KEY"
  | "INVALID_API_KEY"
  | "GEMINI_RATE_LIMITED"
  | "GEMINI_MODEL_UNAVAILABLE"
  | "GEMINI_NETWORK_ERROR"
  | "GEMINI_API_ERROR"
  | "EMPTY_MODEL_RESPONSE"
  | "TOOL_FAILURE_LIMIT"
  | "AGENT_DID_NOT_STAGE"
  | "AGENT_INTERNAL_ERROR";

export class AgentOrchestratorError extends Error {
  public readonly code: AgentErrorCode;
  public readonly httpStatus: number;
  public readonly hint: string;

  constructor(code: AgentErrorCode, message: string, httpStatus: number, hint: string) {
    super(message);
    this.name = "AgentOrchestratorError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.hint = hint;
  }
}

interface LogParams {
  phase: LogPhase;
  thoughtProcess: string;
  toolName?: string | null;
  toolInput?: string | null;
  toolOutput?: string | null;
  durationMs?: number;
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1)}…`;
}

function extractErrorText(error: unknown): string {
  if (error instanceof Error) {
    const extra = error as Error & { status?: unknown; code?: unknown; response?: unknown };
    let json = "";
    try {
      json = JSON.stringify(error, Object.getOwnPropertyNames(error));
    } catch {
      json = "";
    }
    const responseText = extra.response
      ? (() => {
          try {
            return JSON.stringify(extra.response);
          } catch {
            return String(extra.response);
          }
        })()
      : "";
    return `${error.message ?? ""} ${extra.status ?? ""} ${extra.code ?? ""} ${json} ${responseText}`;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Classify Gemini SDK / network failures into actionable, UI-friendly errors. */
function mapGeminiError(error: unknown): AgentOrchestratorError {
  if (error instanceof AgentOrchestratorError) return error;
  const raw = extractErrorText(error).trim();
  const haystack = raw.toLowerCase();
  const preview = raw.replace(/\s+/g, " ").slice(0, 280);

  if (/api key not valid|api_key_invalid|invalid api key|api key expired|permission_denied|unauthenticated|\b401\b|\b403\b/.test(haystack)) {
    return new AgentOrchestratorError(
      "INVALID_API_KEY",
      "Gemini rejected the configured API key (authentication/permission error).",
      502,
      "Open .env.local / .env and replace GEMINI_API_KEY with a valid key from https://aistudio.google.com/apikey, then restart the server.",
    );
  }
  if (/resource_exhausted|rate limit|quota|too many requests|\b429\b|exceeded your current quota/.test(haystack)) {
    return new AgentOrchestratorError(
      "GEMINI_RATE_LIMITED",
      "Gemini rate limit or daily quota exceeded for gemini-2.5-flash.",
      429,
      "Wait 30-60 seconds and click Retry Audit. If the quota is exhausted, enable billing on your Google AI Studio project or try again later.",
    );
  }
  if (/is not found for api version|model.*not found|not_found|\b404\b/.test(haystack)) {
    return new AgentOrchestratorError(
      "GEMINI_MODEL_UNAVAILABLE",
      `The configured Gemini model (${GEMINI_MODEL}) is not available for this API key.`,
      502,
      "Check that your API key has access to gemini-2.5-flash in Google AI Studio, or update GEMINI_MODEL support in src/lib/agent/orchestrator.ts.",
    );
  }
  if (/fetch failed|econnrefused|econnreset|etimedout|enotfound|eai_again|socket|network|timeout|und_err|aborted/.test(haystack)) {
    return new AgentOrchestratorError(
      "GEMINI_NETWORK_ERROR",
      "Could not reach the Gemini API (network error or timeout).",
      503,
      "Check the server's outbound internet connection / proxy settings and retry the audit.",
    );
  }
  return new AgentOrchestratorError(
    "GEMINI_API_ERROR",
    `Gemini API call failed: ${preview || "unknown error"}`,
    502,
    "Retry the audit. If the error persists, verify GEMINI_API_KEY and Gemini API status.",
  );
}

function describeToolCall(name: string, args: Record<string, unknown>): string {
  const invoiceId = String(args.invoiceId ?? "unknown");
  switch (name) {
    case "verifyContractAndDuplicate":
      return `Dispatching verifyContractAndDuplicate for ${invoiceId}: duplicate invoice number, contract expiry and contract ceiling checks.`;
    case "calculateTaxCompliance":
      return `Dispatching calculateTaxCompliance for ${invoiceId}: NPWP validation and Indonesian PPh 23 withholding (2% valid NPWP / 4% penalty rate).`;
    case "stageDisbursementForApproval":
      return `Dispatching stageDisbursementForApproval for ${invoiceId}: riskLevel=${String(args.riskLevel ?? "?")}, anomalyFlags=${
        Array.isArray(args.anomalyFlags) ? args.anomalyFlags.length : 0
      }. This arms the Human-in-the-Loop gate and halts autonomous execution.`;
    default:
      return `Dispatching tool ${name} with ${JSON.stringify(args)}.`;
  }
}

function describeToolResult(name: string, result: unknown, isError: boolean, payload: string): string {
  const record = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  if (isError) {
    return `Tool ${name} returned an error [${String(record.error ?? "ERROR")}]: ${String(record.message ?? "Unknown tool error")}`;
  }
  switch (name) {
    case "verifyContractAndDuplicate": {
      const checks = (record.checks ?? {}) as Record<string, string>;
      return `Contract checks complete: duplicate=${checks.duplicateCheck ?? "?"}, expiry=${checks.expiryCheck ?? "?"}, budget=${checks.budgetCheck ?? "?"}. ${String(record.summary ?? "")}`.trim();
    }
    case "calculateTaxCompliance":
      return String(record.summary ?? payload);
    case "stageDisbursementForApproval":
      return String(record.message ?? "Invoice staged for human approval.");
    default:
      return truncate(payload, 600);
  }
}

function buildAuditPrompt(invoice: {
  id: string;
  invoiceNumber: string;
  description: string;
  grossAmount: number;
  vendor: { name: string };
  contract: { contractNumber: string; serviceCategory: string; maxBudget: number; validUntil: Date };
}): string {
  return `Run the full vendor compliance audit for invoice "${invoice.id}".

ERP invoice context:
- Invoice number: ${invoice.invoiceNumber}
- Vendor: ${invoice.vendor.name}
- Contract: ${invoice.contract.contractNumber} (${invoice.contract.serviceCategory}), ceiling ${formatRupiah(invoice.contract.maxBudget)}, valid until ${invoice.contract.validUntil.toISOString().slice(0, 10)}
- Description: ${invoice.description}
- Gross amount: ${formatRupiah(invoice.grossAmount)}

Use invoiceId "${invoice.id}" for every tool call. Follow the mandatory procedure in order: verifyContractAndDuplicate -> calculateTaxCompliance -> stageDisbursementForApproval, then stop.`;
}

export interface AuditRunResult {
  invoice: InvoiceDTO;
  turns: number;
  staged: true;
}

/**
 * Run the autonomous audit for one invoice. Assumes the API route has already
 * cleared previous logs and set the invoice status to AUDITING.
 *
 * On any failure the orchestrator appends a diagnostic REASONING log, restores
 * the invoice to PENDING, and throws an AgentOrchestratorError with an
 * actionable status code + hint for the UI.
 */
export async function runAutonomousAudit(invoiceId: string): Promise<AuditRunResult> {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { vendor: true, contract: true },
  });
  if (!invoice) {
    throw new AgentOrchestratorError("INVOICE_NOT_FOUND", `Invoice "${invoiceId}" was not found.`, 404, "Refresh the invoice queue and try again.");
  }

  const runStartedAt = Date.now();
  const lastLog = await prisma.agentExecutionLog.aggregate({
    where: { invoiceId },
    _max: { stepOrder: true },
  });
  let stepOrder = lastLog._max.stepOrder ?? 0;

  const log = async (params: LogParams): Promise<void> => {
    stepOrder += 1;
    await prisma.agentExecutionLog.create({
      data: {
        invoiceId,
        stepOrder,
        phase: params.phase,
        thoughtProcess: params.thoughtProcess,
        toolName: params.toolName ?? null,
        toolInput: params.toolInput ?? null,
        toolOutput: params.toolOutput ?? null,
        durationMs: Math.max(0, Math.round(params.durationMs ?? 0)),
      },
    });
  };

  // --- Pre-flight: API key check with an actionable message -----------------
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const message =
      "GEMINI_API_KEY is not configured, so the autonomous audit cannot start. No invoice data was changed and no disbursement was staged.";
    const hint =
      "Copy .env.example to .env (or .env.local), set GEMINI_API_KEY to a valid key from https://aistudio.google.com/apikey, then restart the server with `npm run dev` and click Retry Audit.";
    try {
      await log({
        phase: "REASONING",
        thoughtProcess: `AGENT RUN HALTED [MISSING_API_KEY]: ${message}`,
        toolOutput: JSON.stringify({ ok: false, code: "MISSING_API_KEY", message, hint }),
        durationMs: Date.now() - runStartedAt,
      });
      await prisma.invoice.update({ where: { id: invoiceId }, data: { status: "PENDING" } });
    } catch (persistError) {
      console.error("Failed to persist missing-key diagnostic log:", persistError);
    }
    throw new AgentOrchestratorError("MISSING_API_KEY", message, 503, hint);
  }

  const ai = new GoogleGenAI({ apiKey });
  const contents: Content[] = [{ role: "user", parts: [{ text: buildAuditPrompt(invoice) }] }];

  let staged = false;
  let turns = 0;
  let consecutiveToolErrors = 0;
  let nudgeCount = 0;

  try {
    for (let turn = 1; turn <= MAX_TURNS && !staged; turn += 1) {
      turns = turn;
      const modelStartedAt = Date.now();
      let response: GenerateContentResponse;
      try {
        response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents,
          config: {
            systemInstruction: SYSTEM_INSTRUCTION,
            temperature: 0.1,
            tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
            automaticFunctionCalling: { disable: true },
          },
        });
      } catch (error) {
        throw mapGeminiError(error);
      }
      const modelLatencyMs = Date.now() - modelStartedAt;

      const candidate = response.candidates?.[0];
      if (!candidate || !candidate.content) {
        const blockReason = response.promptFeedback?.blockReason;
        throw new AgentOrchestratorError(
          "EMPTY_MODEL_RESPONSE",
          `Gemini returned an empty response${blockReason ? ` (prompt blocked: ${blockReason})` : ""}.`,
          502,
          "Retry the audit. If the response keeps being blocked, simplify the invoice description and try again.",
        );
      }

      const parts: Part[] = candidate.content.parts ?? [];
      const thoughtTexts: string[] = [];
      const visibleTexts: string[] = [];
      for (const part of parts) {
        if (typeof part.text !== "string") continue;
        const trimmed = part.text.trim();
        if (!trimmed) continue;
        if (part.thought) thoughtTexts.push(trimmed);
        else visibleTexts.push(trimmed);
      }
      const visibleText = visibleTexts.join("\n").trim();

      // 1) Record every reasoning / thought part emitted by the model.
      for (const thought of thoughtTexts) {
        await log({
          phase: "REASONING",
          thoughtProcess: `Internal reasoning: ${truncate(thought, 2400)}`,
          durationMs: modelLatencyMs,
        });
      }
      if (visibleText) {
        await log({
          phase: "REASONING",
          thoughtProcess: truncate(visibleText, 4000),
          durationMs: modelLatencyMs,
        });
      }

      const functionCalls: FunctionCall[] = parts
        .map((part) => part.functionCall)
        .filter((call): call is FunctionCall => Boolean(call && call.name));

      if (functionCalls.length === 0) {
        // Model replied with text only — nudge it back to the mandatory procedure.
        contents.push({ role: "model", parts });
        nudgeCount += 1;
        if (turn >= MAX_TURNS) break;
        contents.push({ role: "user", parts: [{ text: NUDGE_PROMPT }] });
        continue;
      }

      // Preserve the model turn verbatim (including thought signatures) for the next call.
      contents.push({ role: "model", parts });

      const functionResponseParts: Part[] = [];
      for (const call of functionCalls) {
        const toolName = call.name as string;
        const args: Record<string, unknown> =
          call.args && typeof call.args === "object" ? (call.args as Record<string, unknown>) : {};

        if (staged) {
          // Hard stop: never execute tools after the HITL gate has been staged.
          functionResponseParts.push({
            functionResponse: {
              ...(call.id ? { id: call.id } : {}),
              name: toolName,
              response: {
                error: "HITL_GATE_ALREADY_STAGED",
                message: "Execution halted at the Human-in-the-Loop gate. No further tools may run.",
              },
            },
          });
          continue;
        }

        await log({
          phase: "TOOL_CALL",
          thoughtProcess: describeToolCall(toolName, args),
          toolName,
          toolInput: JSON.stringify(args),
          durationMs: modelLatencyMs,
        });

        const toolStartedAt = Date.now();
        let toolResult: Record<string, unknown>;
        let isToolError = false;
        try {
          toolResult = await executeTool(toolName, args);
          consecutiveToolErrors = 0;
        } catch (error) {
          isToolError = true;
          consecutiveToolErrors += 1;
          if (error instanceof ToolError) {
            toolResult = { error: error.code, message: error.message };
          } else {
            toolResult = {
              error: "TOOL_EXECUTION_FAILED",
              message: error instanceof Error ? error.message : String(error),
            };
          }
        }
        const toolDurationMs = Date.now() - toolStartedAt;
        const toolPayload = JSON.stringify(toolResult);

        await log({
          phase: "TOOL_RESULT",
          thoughtProcess: describeToolResult(toolName, toolResult, isToolError, toolPayload),
          toolName,
          toolInput: JSON.stringify(args),
          toolOutput: toolPayload,
          durationMs: toolDurationMs,
        });

        functionResponseParts.push({
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: toolName,
            response: toolResult,
          },
        });

        if (toolName === "stageDisbursementForApproval" && !isToolError) {
          staged = true;
        }
      }

      contents.push({ role: "user", parts: functionResponseParts });

      if (staged) {
        await log({
          phase: "REASONING",
          thoughtProcess:
            "Human-in-the-Loop gate armed: the invoice is now AWAITING_HUMAN_APPROVAL. Autonomous execution halted — the agent has no disbursement tool and cannot release funds until a human finance reviewer authorizes or rejects the payout.",
        });
        break;
      }

      if (consecutiveToolErrors >= 3) {
        throw new AgentOrchestratorError(
          "TOOL_FAILURE_LIMIT",
          "The agent hit three consecutive tool errors and was stopped to protect ledger integrity.",
          502,
          "Retry the audit. If errors persist, run `npm run db:reset` to restore the synthetic dataset and check the execution trace for the failing tool.",
        );
      }
    }

    if (!staged) {
      throw new AgentOrchestratorError(
        "AGENT_DID_NOT_STAGE",
        `The agent finished ${turns} turn(s) without calling stageDisbursementForApproval, so nothing was staged for human review.`,
        502,
        nudgeCount > 0
          ? "Retry the audit. If the model keeps replying without tool calls, confirm GEMINI_API_KEY has access to gemini-2.5-flash with function calling enabled."
          : "Retry the audit. If the issue persists, check the execution trace for tool errors.",
      );
    }
  } catch (error) {
    const failure =
      error instanceof AgentOrchestratorError
        ? error
        : new AgentOrchestratorError(
            "AGENT_INTERNAL_ERROR",
            `Unexpected orchestrator error: ${error instanceof Error ? error.message : String(error)}`,
            500,
            "Retry the audit. If the problem persists, inspect the server logs and the execution trace.",
          );

    try {
      await log({
        phase: "REASONING",
        thoughtProcess: `AGENT RUN HALTED [${failure.code}]: ${failure.message} No disbursement was staged; invoice returned to PENDING.`,
        toolOutput: JSON.stringify({
          ok: false,
          code: failure.code,
          message: failure.message,
          hint: failure.hint,
        }),
        durationMs: Date.now() - runStartedAt,
      });
      await prisma.invoice.update({ where: { id: invoiceId }, data: { status: "PENDING" } });
    } catch (persistError) {
      console.error("Failed to persist agent failure diagnostic:", persistError);
    }
    throw failure;
  }

  const invoiceDTO = await findInvoiceDTO(invoiceId);
  if (!invoiceDTO) {
    throw new AgentOrchestratorError("INVOICE_NOT_FOUND", `Invoice "${invoiceId}" disappeared after the audit.`, 404, "Refresh the invoice queue.");
  }

  return { invoice: invoiceDTO, turns, staged: true };
}
