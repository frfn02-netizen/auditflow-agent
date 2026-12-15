import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
  type GenerateContentResponse,
  type Part,
} from "@google/genai";
import OpenAI from "openai";
import type {
  ChatCompletionMessageFunctionToolCall,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { formatRupiah } from "@/lib/format";
import { findInvoiceDTO } from "@/lib/invoices";
import { prisma } from "@/lib/prisma";
import type { InvoiceDTO, LlmProvider, LogPhase } from "@/lib/types";
import { executeTool, ToolError } from "./tools";

/**
 * AuditFlow Agent — Multi-Provider Autonomous Orchestrator
 *
 * Primary provider: DeepSeek API (`deepseek-chat`) through the official OpenAI
 * SDK pointed at https://api.deepseek.com, using OpenAI-compatible `tools`
 * function calling. Fallback provider: Google Gemini (`gemini-2.5-flash`) via
 * @google/genai when DeepSeek is unconfigured or fails before the HITL gate.
 *
 * Both providers run the same bounded loop (<= 6 turns) over three server-side
 * deterministic compliance tools. The LLM has no disbursement tool: even a
 * fully compromised model cannot move money without a human decision.
 */

export const DEEPSEEK_MODEL = "deepseek-chat";
export const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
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

const CLOSING_HALT_MESSAGE =
  "Human-in-the-Loop gate armed: the invoice is now AWAITING_HUMAN_APPROVAL. Autonomous execution halted — the agent has no disbursement tool and cannot release funds until a human finance reviewer authorizes or rejects the payout.";

// ---------------------------------------------------------------------------
// Tool declarations
// ---------------------------------------------------------------------------

const VERIFY_TOOL_DESCRIPTION =
  "Deterministic contract & fraud pre-check for an invoice. Queries the database for an earlier invoice sharing the same invoiceNumber (excluding the current invoice) to detect double-billing, checks whether the linked contract has expired, and checks whether the invoice grossAmount exceeds the contract maxBudget. Returns structured findings, anomalyFlags ({code, severity, message}[]) and a riskLevel.";
const TAX_TOOL_DESCRIPTION =
  "Deterministic Indonesian PPh 23 withholding calculator for an invoice. Checks vendor NPWP validity, applies 2% when NPWP is valid or the 4% penalty rate (100% higher) when NPWP is missing/invalid, computes taxDeducted and netPayout = grossAmount - taxDeducted, persists these fields on the invoice, and returns anomalyFlags when the NPWP is missing or invalid.";
const STAGE_TOOL_DESCRIPTION =
  "Creates or updates the DisbursementApproval record (human-in-the-loop gate) with the risk level, anomaly flags, recommended net payout and AI audit summary, sets Invoice.status to AWAITING_HUMAN_APPROVAL, and strictly HALTS autonomous execution. Must be the final tool call. Requires that calculateTaxCompliance has already been run for the invoice.";

/** Native Gemini function declarations (fallback provider). */
export const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: "verifyContractAndDuplicate",
    description: VERIFY_TOOL_DESCRIPTION,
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
    description: TAX_TOOL_DESCRIPTION,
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
    description: STAGE_TOOL_DESCRIPTION,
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
          description:
            "Overall audit risk: HIGH for duplicate/over-budget/expired-contract flags, MEDIUM for NPWP penalty flags, LOW when no flags were raised.",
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

/**
 * OpenAI-compatible tool definitions for DeepSeek (`deepseek-chat`), mapped 1:1
 * to the same three deterministic tools exposed to Gemini.
 */
export const OPENAI_TOOL_DEFINITIONS: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "verifyContractAndDuplicate",
      description: VERIFY_TOOL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          invoiceId: {
            type: "string",
            description: "Exact invoice id from the ERP context, e.g. inv_2026_001.",
          },
        },
        required: ["invoiceId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "calculateTaxCompliance",
      description: TAX_TOOL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          invoiceId: {
            type: "string",
            description: "Exact invoice id from the ERP context, e.g. inv_2026_001.",
          },
        },
        required: ["invoiceId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "stageDisbursementForApproval",
      description: STAGE_TOOL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          invoiceId: {
            type: "string",
            description: "Exact invoice id from the ERP context, e.g. inv_2026_001.",
          },
          riskLevel: {
            type: "string",
            enum: ["LOW", "MEDIUM", "HIGH"],
            description:
              "Overall audit risk: HIGH for duplicate/over-budget/expired-contract flags, MEDIUM for NPWP penalty flags, LOW when no flags were raised.",
          },
          anomalyFlags: {
            type: "array",
            description:
              "Combined anomaly flags returned by verifyContractAndDuplicate and calculateTaxCompliance, passed through exactly as returned. Empty array when no anomalies were found.",
            items: {
              type: "object",
              properties: {
                code: { type: "string", description: "Flag code, e.g. OVER_BUDGET, DUPLICATE_INVOICE, MISSING_NPWP." },
                severity: { type: "string", enum: ["LOW", "MEDIUM", "HIGH"] },
                message: { type: "string", description: "Human-readable explanation of the anomaly." },
              },
              required: ["code", "severity", "message"],
            },
          },
          aiSummary: {
            type: "string",
            description:
              "2-4 sentence audit summary for the human finance reviewer: findings, PPh 23 withholding and net payout in IDR, anomalies, and a clear recommendation.",
          },
        },
        required: ["invoiceId", "riskLevel", "anomalyFlags", "aiSummary"],
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Error model + provider error classification
// ---------------------------------------------------------------------------

export type AgentErrorCode =
  | "INVOICE_NOT_FOUND"
  | "MISSING_API_KEY"
  | "INVALID_API_KEY"
  | "GEMINI_RATE_LIMITED"
  | "GEMINI_MODEL_UNAVAILABLE"
  | "GEMINI_NETWORK_ERROR"
  | "GEMINI_API_ERROR"
  | "DEEPSEEK_RATE_LIMITED"
  | "DEEPSEEK_MODEL_UNAVAILABLE"
  | "DEEPSEEK_NETWORK_ERROR"
  | "DEEPSEEK_API_ERROR"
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

function extractErrorText(error: unknown): string {
  if (error instanceof Error) {
    const extra = error as Error & {
      status?: unknown;
      code?: unknown;
      type?: unknown;
      response?: unknown;
      cause?: unknown;
      error?: unknown;
    };
    const chunks: string[] = [error.name, error.message];
    if (extra.status !== undefined) chunks.push(String(extra.status));
    if (extra.code !== undefined) chunks.push(String(extra.code));
    if (extra.type !== undefined) chunks.push(String(extra.type));
    for (const key of ["response", "cause", "error"] as const) {
      const value = extra[key];
      if (value === undefined || value === null) continue;
      if (value instanceof Error) {
        chunks.push(extractErrorText(value));
      } else {
        try {
          chunks.push(JSON.stringify(value));
        } catch {
          chunks.push(String(value));
        }
      }
    }
    try {
      chunks.push(JSON.stringify(error, Object.getOwnPropertyNames(error)));
    } catch {
      // Ignore non-serializable error objects; message/name are already captured.
    }
    return chunks.join(" ");
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function getErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  if (typeof record.status === "number") return record.status;
  if (typeof record.statusCode === "number") return record.statusCode;
  const response = record.response;
  if (response && typeof response === "object") {
    const status = (response as Record<string, unknown>).status;
    if (typeof status === "number") return status;
  }
  return null;
}

/** Classify provider SDK / network failures into actionable, UI-friendly errors. */
function mapProviderError(error: unknown, provider: LlmProvider): AgentOrchestratorError {
  if (error instanceof AgentOrchestratorError) return error;
  const status = getErrorStatus(error);
  const raw = extractErrorText(error).trim();
  const haystack = raw.toLowerCase();
  const preview = raw.replace(/\s+/g, " ").slice(0, 280);
  const providerName = provider === "deepseek" ? "DeepSeek" : "Gemini";
  const model = provider === "deepseek" ? DEEPSEEK_MODEL : GEMINI_MODEL;
  const keyHint =
    provider === "deepseek"
      ? "Set a valid DEEPSEEK_API_KEY (or OPENAI_API_KEY) in .env / .env.local and restart the server. If you only have a Gemini key, GEMINI_API_KEY is used automatically as a fallback."
      : "Set a valid GEMINI_API_KEY in .env / .env.local and restart the server.";

  if (
    status === 401 ||
    status === 403 ||
    /api key not valid|api_key_invalid|invalid api key|api key expired|permission_denied|unauthenticated|authenticationerror|permissiondeniederror|\b401\b|\b403\b/.test(
      haystack,
    )
  ) {
    return new AgentOrchestratorError(
      "INVALID_API_KEY",
      `${providerName} rejected the configured API key (authentication/permission error).`,
      502,
      keyHint,
    );
  }

  if (
    status === 402 ||
    status === 429 ||
    /insufficient balance|insufficient_quota|insufficient quota|resource_exhausted|rate limit|quota|too many requests|exceeded your current quota|billing|\b402\b|\b429\b/.test(
      haystack,
    )
  ) {
    const code: AgentErrorCode = provider === "deepseek" ? "DEEPSEEK_RATE_LIMITED" : "GEMINI_RATE_LIMITED";
    return new AgentOrchestratorError(
      code,
      `${providerName} quota, credit balance, or rate limit exceeded for ${model}.`,
      429,
      `Wait 30-60 seconds and retry the audit. Check your ${providerName} account balance / billing and usage limits.${
        provider === "deepseek" ? " You can also configure GEMINI_API_KEY as an automatic fallback provider." : ""
      }`,
    );
  }

  if (
    status === 404 ||
    /is not found for api version|model.*not found|not_found|unknown model|does not exist|\b404\b/.test(haystack)
  ) {
    const code: AgentErrorCode = provider === "deepseek" ? "DEEPSEEK_MODEL_UNAVAILABLE" : "GEMINI_MODEL_UNAVAILABLE";
    return new AgentOrchestratorError(
      code,
      `The configured ${providerName} model (${model}) is not available for this API key.`,
      502,
      `Confirm ${providerName} model ${model} is available for your account, then retry the audit.`,
    );
  }

  if (
    /fetch failed|econnrefused|econnreset|etimedout|enotfound|eai_again|socket|network|timeout|und_err|aborted|connection error|apiconnectionerror|apiconnectiontimeouterror/.test(
      haystack,
    )
  ) {
    const code: AgentErrorCode = provider === "deepseek" ? "DEEPSEEK_NETWORK_ERROR" : "GEMINI_NETWORK_ERROR";
    return new AgentOrchestratorError(
      code,
      `Could not reach the ${providerName} API (network error or timeout).`,
      503,
      "Check the server's outbound internet connection / proxy settings and retry the audit.",
    );
  }

  const code: AgentErrorCode = provider === "deepseek" ? "DEEPSEEK_API_ERROR" : "GEMINI_API_ERROR";
  return new AgentOrchestratorError(
    code,
    `${providerName} API call failed: ${preview || "unknown error"}`,
    502,
    `Retry the audit. If the error persists, verify your ${providerName} API key and service status.`,
  );
}

function normalizeFailure(error: unknown, provider: LlmProvider): AgentOrchestratorError {
  if (error instanceof AgentOrchestratorError) return error;
  const providerName = provider === "deepseek" ? "DeepSeek" : "Gemini";
  return new AgentOrchestratorError(
    "AGENT_INTERNAL_ERROR",
    `Unexpected ${providerName} orchestrator error: ${error instanceof Error ? error.message : String(error)}`,
    500,
    "Retry the audit. If the problem persists, inspect the server logs and the execution trace.",
  );
}

// ---------------------------------------------------------------------------
// Execution log writer + deterministic tool execution
// ---------------------------------------------------------------------------

interface LogParams {
  phase: LogPhase;
  thoughtProcess: string;
  toolName?: string | null;
  toolInput?: string | null;
  toolOutput?: string | null;
  durationMs?: number;
  /** Overrides the writer's default provider (e.g. failover preamble / diagnostics). */
  provider?: LlmProvider | null;
}

interface StepWriter {
  write(params: LogParams): Promise<void>;
}

async function createStepWriter(invoiceId: string, provider: LlmProvider | null): Promise<StepWriter> {
  const lastLog = await prisma.agentExecutionLog.aggregate({
    where: { invoiceId },
    _max: { stepOrder: true },
  });
  let stepOrder = lastLog._max.stepOrder ?? 0;

  return {
    async write(params: LogParams): Promise<void> {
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
          provider: params.provider !== undefined ? params.provider : provider,
          durationMs: Math.max(0, Math.round(params.durationMs ?? 0)),
        },
      });
    },
  };
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1)}…`;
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

interface ToolOutcome {
  result: Record<string, unknown>;
  payload: string;
  isError: boolean;
}

async function runLoggedTool(
  writer: StepWriter,
  toolName: string,
  args: Record<string, unknown>,
  modelLatencyMs: number,
  rawToolInput?: string,
): Promise<ToolOutcome> {
  const toolInput = rawToolInput ?? JSON.stringify(args);

  await writer.write({
    phase: "TOOL_CALL",
    thoughtProcess: describeToolCall(toolName, args),
    toolName,
    toolInput,
    durationMs: modelLatencyMs,
  });

  const toolStartedAt = Date.now();
  let result: Record<string, unknown>;
  let isError = false;
  try {
    result = await executeTool(toolName, args);
  } catch (error) {
    isError = true;
    if (error instanceof ToolError) {
      result = { error: error.code, message: error.message };
    } else {
      result = {
        error: "TOOL_EXECUTION_FAILED",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const toolDurationMs = Date.now() - toolStartedAt;
  const payload = JSON.stringify(result);

  await writer.write({
    phase: "TOOL_RESULT",
    thoughtProcess: describeToolResult(toolName, result, isError, payload),
    toolName,
    toolInput,
    toolOutput: payload,
    durationMs: toolDurationMs,
  });

  return { result, payload, isError };
}

async function logToolArgumentFailure(
  writer: StepWriter,
  toolName: string,
  rawArguments: string,
  message: string,
  modelLatencyMs: number,
): Promise<ToolOutcome> {
  const result = { error: "INVALID_TOOL_ARGUMENTS", message };
  const payload = JSON.stringify(result);
  const toolInput = JSON.stringify({ rawArguments });

  await writer.write({
    phase: "TOOL_CALL",
    thoughtProcess: `Model attempted to call ${toolName} with malformed JSON arguments.`,
    toolName,
    toolInput,
    durationMs: modelLatencyMs,
  });
  await writer.write({
    phase: "TOOL_RESULT",
    thoughtProcess: describeToolResult(toolName, result, true, payload),
    toolName,
    toolInput,
    toolOutput: payload,
    durationMs: 0,
  });

  return { result, payload, isError: true };
}

// ---------------------------------------------------------------------------
// Shared prompt
// ---------------------------------------------------------------------------

interface AuditInvoiceContext {
  id: string;
  invoiceNumber: string;
  description: string;
  grossAmount: number;
  vendor: { name: string };
  contract: { contractNumber: string; serviceCategory: string; maxBudget: number; validUntil: Date };
}

function buildAuditPrompt(invoice: AuditInvoiceContext): string {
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
  provider: LlmProvider;
  model: string;
  fallbackUsed: boolean;
}

// ---------------------------------------------------------------------------
// Primary provider — DeepSeek (OpenAI-compatible chat completions + tools)
// ---------------------------------------------------------------------------

function parseOpenAiToolArguments(rawArguments: string): { args: Record<string, unknown>; error: string | null } {
  const text = (rawArguments ?? "").trim();
  if (!text) return { args: {}, error: null };
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { args: parsed as Record<string, unknown>, error: null };
    }
    return { args: {}, error: "Tool arguments must be a JSON object." };
  } catch (error) {
    return {
      args: {},
      error: `Tool arguments are not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function readDeepSeekReasoning(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const value = (message as Record<string, unknown>).reasoning_content;
  return typeof value === "string" ? value.trim() : "";
}

async function runDeepSeekAttempt(invoice: AuditInvoiceContext, apiKey: string): Promise<{ turns: number }> {
  const writer = await createStepWriter(invoice.id, "deepseek");
  const client = new OpenAI({
    apiKey,
    baseURL: DEEPSEEK_BASE_URL,
    timeout: 60_000,
    maxRetries: 1,
  });

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM_INSTRUCTION },
    { role: "user", content: buildAuditPrompt(invoice) },
  ];

  let staged = false;
  let turns = 0;
  let consecutiveToolErrors = 0;
  let nudgeCount = 0;

  for (let turn = 1; turn <= MAX_TURNS && !staged; turn += 1) {
    turns = turn;
    const modelStartedAt = Date.now();
    let completion;
    try {
      completion = await client.chat.completions.create({
        model: DEEPSEEK_MODEL,
        messages,
        tools: OPENAI_TOOL_DEFINITIONS,
        tool_choice: "auto",
        temperature: 0.1,
        max_tokens: 1200,
      });
    } catch (error) {
      throw mapProviderError(error, "deepseek");
    }
    const modelLatencyMs = Date.now() - modelStartedAt;

    const message = completion.choices?.[0]?.message;
    if (!message) {
      throw new AgentOrchestratorError(
        "EMPTY_MODEL_RESPONSE",
        `DeepSeek (${DEEPSEEK_MODEL}) returned an empty response.`,
        502,
        "Retry the audit. If the response keeps being empty, verify the DeepSeek API status.",
      );
    }

    const content = typeof message.content === "string" ? message.content.trim() : "";
    const reasoningText = readDeepSeekReasoning(message);

    if (reasoningText) {
      await writer.write({
        phase: "REASONING",
        thoughtProcess: `Internal reasoning: ${truncate(reasoningText, 2400)}`,
        durationMs: modelLatencyMs,
      });
    }
    if (content) {
      await writer.write({
        phase: "REASONING",
        thoughtProcess: truncate(content, 4000),
        durationMs: modelLatencyMs,
      });
    }

    const functionCalls = (message.tool_calls ?? []).filter(
      (call): call is ChatCompletionMessageFunctionToolCall =>
        call.type === "function" && Boolean(call.function && call.function.name),
    );

    if (functionCalls.length === 0) {
      // Model replied with text only — nudge it back to the mandatory procedure.
      messages.push({ role: "assistant", content: content || null });
      nudgeCount += 1;
      if (turn >= MAX_TURNS) break;
      messages.push({ role: "user", content: NUDGE_PROMPT });
      continue;
    }

    const normalizedToolCalls: ChatCompletionMessageFunctionToolCall[] = functionCalls.map((call, index) => ({
      id: call.id || `call_${turn}_${index}`,
      type: "function",
      function: {
        name: call.function.name,
        arguments: call.function.arguments ?? "{}",
      },
    }));

    messages.push({ role: "assistant", content: content || null, tool_calls: normalizedToolCalls });

    for (const call of normalizedToolCalls) {
      if (staged) {
        // Hard stop: never execute tools after the HITL gate has been staged.
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({
            error: "HITL_GATE_ALREADY_STAGED",
            message: "Execution halted at the Human-in-the-Loop gate. No further tools may run.",
          }),
        });
        continue;
      }

      const toolName = call.function.name;
      const { args, error: parseError } = parseOpenAiToolArguments(call.function.arguments);
      const outcome = parseError
        ? await logToolArgumentFailure(writer, toolName, call.function.arguments, parseError, modelLatencyMs)
        : await runLoggedTool(writer, toolName, args, modelLatencyMs, call.function.arguments);

      if (outcome.isError) consecutiveToolErrors += 1;
      else consecutiveToolErrors = 0;

      messages.push({ role: "tool", tool_call_id: call.id, content: outcome.payload });

      if (toolName === "stageDisbursementForApproval" && !outcome.isError) {
        staged = true;
      }
    }

    if (staged) {
      await writer.write({
        phase: "REASONING",
        thoughtProcess: CLOSING_HALT_MESSAGE,
        durationMs: 0,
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
      `DeepSeek (${DEEPSEEK_MODEL}) finished ${turns} turn(s) without calling stageDisbursementForApproval, so nothing was staged for human review.`,
      502,
      nudgeCount > 0
        ? "Retry the audit. If the model keeps replying without tool calls, verify that your DeepSeek API key can access deepseek-chat with function calling enabled."
        : "Retry the audit. If the issue persists, check the execution trace for tool errors.",
    );
  }

  return { turns };
}

// ---------------------------------------------------------------------------
// Fallback provider — Google Gemini (native function calling via @google/genai)
// ---------------------------------------------------------------------------

async function runGeminiAttempt(
  invoice: AuditInvoiceContext,
  apiKey: string,
  preamble?: string,
): Promise<{ turns: number }> {
  const writer = await createStepWriter(invoice.id, "gemini");
  if (preamble) {
    await writer.write({
      phase: "REASONING",
      thoughtProcess: preamble,
      durationMs: 0,
    });
  }

  const ai = new GoogleGenAI({ apiKey });
  const contents: Content[] = [{ role: "user", parts: [{ text: buildAuditPrompt(invoice) }] }];

  let staged = false;
  let turns = 0;
  let consecutiveToolErrors = 0;
  let nudgeCount = 0;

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
      throw mapProviderError(error, "gemini");
    }
    const modelLatencyMs = Date.now() - modelStartedAt;

    const candidate = response.candidates?.[0];
    if (!candidate || !candidate.content) {
      const blockReason = response.promptFeedback?.blockReason;
      throw new AgentOrchestratorError(
        "EMPTY_MODEL_RESPONSE",
        `Gemini (${GEMINI_MODEL}) returned an empty response${blockReason ? ` (prompt blocked: ${blockReason})` : ""}.`,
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

    for (const thought of thoughtTexts) {
      await writer.write({
        phase: "REASONING",
        thoughtProcess: `Internal reasoning: ${truncate(thought, 2400)}`,
        durationMs: modelLatencyMs,
      });
    }
    if (visibleText) {
      await writer.write({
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

      const outcome = await runLoggedTool(writer, toolName, args, modelLatencyMs);
      if (outcome.isError) consecutiveToolErrors += 1;
      else consecutiveToolErrors = 0;

      functionResponseParts.push({
        functionResponse: {
          ...(call.id ? { id: call.id } : {}),
          name: toolName,
          response: outcome.result,
        },
      });

      if (toolName === "stageDisbursementForApproval" && !outcome.isError) {
        staged = true;
      }
    }

    contents.push({ role: "user", parts: functionResponseParts });

    if (staged) {
      await writer.write({
        phase: "REASONING",
        thoughtProcess: CLOSING_HALT_MESSAGE,
        durationMs: 0,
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
      `Gemini (${GEMINI_MODEL}) finished ${turns} turn(s) without calling stageDisbursementForApproval, so nothing was staged for human review.`,
      502,
      nudgeCount > 0
        ? "Retry the audit. If the model keeps replying without tool calls, confirm GEMINI_API_KEY has access to gemini-2.5-flash with function calling enabled."
        : "Retry the audit. If the issue persists, check the execution trace for tool errors.",
    );
  }

  return { turns };
}

// ---------------------------------------------------------------------------
// Multi-provider entry point
// ---------------------------------------------------------------------------

async function resetRunForFallback(invoiceId: string): Promise<void> {
  await prisma.$transaction([
    prisma.agentExecutionLog.deleteMany({ where: { invoiceId } }),
    prisma.disbursementApproval.deleteMany({ where: { invoiceId } }),
    prisma.invoice.update({
      where: { id: invoiceId },
      data: { status: "AUDITING", taxRate: 0, taxDeducted: 0, netPayout: 0 },
    }),
  ]);
}

async function buildAuditResult(
  invoiceId: string,
  turns: number,
  provider: LlmProvider,
  model: string,
  fallbackUsed: boolean,
): Promise<AuditRunResult> {
  const invoiceDTO = await findInvoiceDTO(invoiceId);
  if (!invoiceDTO) {
    throw new AgentOrchestratorError(
      "INVOICE_NOT_FOUND",
      `Invoice "${invoiceId}" disappeared after the audit.`,
      404,
      "Refresh the invoice queue.",
    );
  }
  return { invoice: invoiceDTO, turns, staged: true, provider, model, fallbackUsed };
}

/**
 * Run the autonomous audit for one invoice. Assumes the API route has already
 * cleared previous logs and set the invoice status to AUDITING.
 *
 * Provider policy:
 *   1. DeepSeek (`deepseek-chat`, key from DEEPSEEK_API_KEY or OPENAI_API_KEY).
 *   2. If DeepSeek is unconfigured or fails before staging, and GEMINI_API_KEY
 *      is present, clear the partial DeepSeek run and automatically retry with
 *      Gemini (`gemini-2.5-flash`). Every log row records which provider ran it.
 *
 * On final failure the orchestrator appends a diagnostic REASONING log,
 * restores the invoice to PENDING, and throws an AgentOrchestratorError with an
 * actionable status code + hint for the UI.
 */
export async function runAutonomousAudit(invoiceId: string): Promise<AuditRunResult> {
  const runStartedAt = Date.now();
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { vendor: true, contract: true },
  });
  if (!invoice) {
    throw new AgentOrchestratorError(
      "INVOICE_NOT_FOUND",
      `Invoice "${invoiceId}" was not found.`,
      404,
      "Refresh the invoice queue and try again.",
    );
  }

  const deepseekKey = process.env.DEEPSEEK_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || null;
  const geminiKey = process.env.GEMINI_API_KEY?.trim() || null;

  // --- Pre-flight: no provider configured -----------------------------------
  if (!deepseekKey && !geminiKey) {
    const message =
      "No LLM API key is configured (set DEEPSEEK_API_KEY or OPENAI_API_KEY for DeepSeek, and optionally GEMINI_API_KEY as fallback), so the autonomous audit cannot start. No invoice data was changed and no disbursement was staged.";
    const hint =
      "Copy .env.example to .env (or .env.local), set DEEPSEEK_API_KEY (or OPENAI_API_KEY) for DeepSeek deepseek-chat — GEMINI_API_KEY is an optional fallback — then restart the server with `npm run dev` and click Retry Audit.";
    try {
      const writer = await createStepWriter(invoiceId, null);
      await writer.write({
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

  let activeProvider: LlmProvider = deepseekKey ? "deepseek" : "gemini";
  let deepseekFailure: AgentOrchestratorError | null = null;

  try {
    if (deepseekKey) {
      try {
        const outcome = await runDeepSeekAttempt(invoice, deepseekKey);
        return await buildAuditResult(invoiceId, outcome.turns, "deepseek", DEEPSEEK_MODEL, false);
      } catch (error) {
        const failure = normalizeFailure(error, "deepseek");
        deepseekFailure = failure;
        if (!geminiKey) throw failure;

        console.warn(
          `DeepSeek audit failed for ${invoiceId} [${failure.code}]: ${failure.message}. Falling back to Gemini (${GEMINI_MODEL}).`,
        );
        try {
          await resetRunForFallback(invoiceId);
        } catch (resetError) {
          throw new AgentOrchestratorError(
            "AGENT_INTERNAL_ERROR",
            `DeepSeek failed [${failure.code}] and the partial run could not be cleared before Gemini fallback: ${
              resetError instanceof Error ? resetError.message : String(resetError)
            }`,
            500,
            "Use Reset Demo Data to restore the synthetic dataset, then retry the audit.",
          );
        }
      }
    }

    // Gemini is either the configured primary (no DeepSeek key) or the fallback.
    activeProvider = "gemini";
    const fallbackUsed = Boolean(deepseekFailure) || !deepseekKey;
    const preamble = deepseekFailure
      ? `Primary provider DeepSeek (${DEEPSEEK_MODEL}) failed [${deepseekFailure.code}]: ${deepseekFailure.message} Automatically falling back to Gemini (${GEMINI_MODEL}); partial DeepSeek steps were cleared and the invoice was reset to AUDITING before restarting the audit from scratch.`
      : undefined;

    if (!geminiKey) {
      throw new AgentOrchestratorError(
        "MISSING_API_KEY",
        "No fallback Gemini API key is configured.",
        503,
        "Set GEMINI_API_KEY or DEEPSEEK_API_KEY in .env and restart the server.",
      );
    }

    try {
      const outcome = await runGeminiAttempt(invoice, geminiKey, preamble);
      return await buildAuditResult(invoiceId, outcome.turns, "gemini", GEMINI_MODEL, fallbackUsed);
    } catch (error) {
      const geminiFailure = normalizeFailure(error, "gemini");
      if (deepseekFailure) {
        throw new AgentOrchestratorError(
          geminiFailure.code,
          `DeepSeek primary provider failed (${deepseekFailure.code}: ${deepseekFailure.message}) and Gemini fallback also failed (${geminiFailure.code}: ${geminiFailure.message}).`,
          geminiFailure.httpStatus,
          `${geminiFailure.hint} DeepSeek primary error: ${deepseekFailure.message}`,
        );
      }
      throw geminiFailure;
    }
  } catch (error) {
    const failure = normalizeFailure(error, activeProvider);

    try {
      const writer = await createStepWriter(invoiceId, activeProvider);
      await writer.write({
        phase: "REASONING",
        thoughtProcess: `AGENT RUN HALTED [${failure.code}]: ${failure.message} No disbursement was staged; invoice returned to PENDING.`,
        toolOutput: JSON.stringify({
          ok: false,
          code: failure.code,
          message: failure.message,
          hint: failure.hint,
          provider: activeProvider,
          ...(deepseekFailure ? { deepseekFailure: { code: deepseekFailure.code, message: deepseekFailure.message } } : {}),
        }),
        durationMs: Date.now() - runStartedAt,
      });
      await prisma.invoice.update({ where: { id: invoiceId }, data: { status: "PENDING" } });
    } catch (persistError) {
      console.error("Failed to persist agent failure diagnostic:", persistError);
    }
    throw failure;
  }
}
