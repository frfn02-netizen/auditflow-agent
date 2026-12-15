// Shared domain types + DTO shapes used by the API layer and the browser UI.
// This file must stay free of server-only imports so it can be bundled client-side.

export const RISK_LEVELS = ["LOW", "MEDIUM", "HIGH"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const INVOICE_STATUSES = [
  "PENDING",
  "AUDITING",
  "AWAITING_HUMAN_APPROVAL",
  "APPROVED",
  "REJECTED",
  "DISBURSED",
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const LOG_PHASES = [
  "REASONING",
  "TOOL_CALL",
  "TOOL_RESULT",
  "HITL_GATE",
  "EXECUTION",
] as const;
export type LogPhase = (typeof LOG_PHASES)[number];

export const LLM_PROVIDERS = ["deepseek", "gemini"] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

export const APPROVAL_DECISIONS = ["PENDING", "APPROVED", "REJECTED"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export const SERVICE_CATEGORIES = [
  "IT_CONSULTING",
  "LOGISTICS",
  "CONSTRUCTION",
  "MARKETING",
] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

export const TOOL_NAMES = [
  "verifyContractAndDuplicate",
  "calculateTaxCompliance",
  "stageDisbursementForApproval",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface AnomalyFlag {
  code: string;
  severity: RiskLevel;
  message: string;
}

export interface VendorDTO {
  id: string;
  name: string;
  npwp: string | null;
  bankName: string;
  bankAccount: string;
  riskTier: RiskLevel;
  createdAt: string;
}

export interface ContractDTO {
  id: string;
  vendorId: string;
  contractNumber: string;
  serviceCategory: ServiceCategory;
  maxBudget: number;
  validUntil: string;
  createdAt: string;
}

export interface ExecutionLogDTO {
  id: string;
  invoiceId: string;
  stepOrder: number;
  phase: LogPhase;
  thoughtProcess: string;
  toolName: string | null;
  toolInput: unknown | null;
  toolOutput: unknown | null;
  provider: string | null;
  durationMs: number;
  createdAt: string;
}

export interface ApprovalDTO {
  id: string;
  invoiceId: string;
  riskLevel: RiskLevel;
  anomalyFlags: AnomalyFlag[];
  recommendedNetPayout: number;
  aiSummary: string;
  reviewerName: string | null;
  decision: ApprovalDecision;
  overrideNotes: string | null;
  webhookReceiptId: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceDTO {
  id: string;
  invoiceNumber: string;
  vendorId: string;
  contractId: string;
  description: string;
  grossAmount: number;
  taxRate: number;
  taxDeducted: number;
  netPayout: number;
  status: InvoiceStatus;
  createdAt: string;
  updatedAt: string;
  vendor: VendorDTO;
  contract: ContractDTO;
  logs: ExecutionLogDTO[];
  approval: ApprovalDTO | null;
}

export interface InvoicesResponse {
  invoices: InvoiceDTO[];
  serverTime: string;
}

export interface DisbursementReceipt {
  receiptId: string;
  status: "ACCEPTED";
  gateway: string;
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
  currency: "IDR";
  processedAt: string;
  idempotencyKey: string;
  reference: string;
  message: string;
  steps: string[];
}

export interface DecisionResponse {
  success: true;
  invoice: InvoiceDTO;
  receipt: DisbursementReceipt | null;
}

export interface ResetResponse {
  success: true;
  message: string;
  summary: {
    vendors: number;
    contracts: number;
    invoices: number;
    invoiceIds: string[];
  };
  invoices: InvoiceDTO[];
}

export interface ApiErrorBody {
  error: string;
  code?: string;
  hint?: string;
  details?: string;
  upstreamStatus?: number;
  upstreamMessage?: string;
  rawUpstreamError?: string;
}
