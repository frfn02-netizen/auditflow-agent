import { z } from "zod";
import { formatRupiah } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import type { AnomalyFlag, RiskLevel } from "@/lib/types";

/**
 * Deterministic compliance tools for the AuditFlow Agent.
 *
 * The LLM never computes money or decides tax rates on its own: it can only
 * orchestrate these three grounded, side-effecting tools against SQLite.
 *   1. verifyContractAndDuplicate  -> contract ceiling, expiry, duplicate invoice number
 *   2. calculateTaxCompliance      -> NPWP validity + Indonesian PPh 23 withholding (2% / 4%)
 *   3. stageDisbursementForApproval -> writes the HITL gate and HALTS autonomous execution
 */

export class ToolError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

export const SEVERITY_RANK: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

export function highestRisk(...levels: RiskLevel[]): RiskLevel {
  return levels.reduce<RiskLevel>(
    (highest, current) => (SEVERITY_RANK[current] > SEVERITY_RANK[highest] ? current : highest),
    "LOW",
  );
}

export function riskFromFlags(flags: AnomalyFlag[]): RiskLevel {
  return flags.reduce<RiskLevel>(
    (highest, flag) => highestRisk(highest, flag.severity),
    "LOW",
  );
}

// ---------------------------------------------------------------------------
// Zod validation (also reused by the orchestrator + HITL route)
// ---------------------------------------------------------------------------

const riskLevelSchema = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  z.enum(["LOW", "MEDIUM", "HIGH"]),
);

const anomalyFlagSchema = z.object({
  code: z
    .string()
    .min(1)
    .max(80)
    .transform((value) =>
      value
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, ""),
    ),
  severity: riskLevelSchema,
  message: z.string().min(1).max(600),
});

const anomalyFlagInputSchema = z.preprocess((value) => {
  if (typeof value === "string") {
    const message = value.trim().slice(0, 600) || "Anomaly reported by agent";
    return { code: "ANOMALY_REPORTED", severity: "MEDIUM", message };
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const severity = record.severity ?? record.level ?? "MEDIUM";
    const message =
      record.message ?? record.description ?? record.detail ?? record.reason ?? record.code ?? "Anomaly reported by agent";
    return {
      code: record.code ?? `ANOMALY_${String(severity).toUpperCase()}`,
      severity,
      message,
    };
  }
  return value;
}, anomalyFlagSchema);

/** Leniently parse anomaly flags coming from the LLM, JSON storage or HTTP payloads. */
export function parseAnomalyFlags(input: unknown): AnomalyFlag[] {
  let raw: unknown = input;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return [];
    try {
      raw = JSON.parse(text);
    } catch {
      return [{ code: "ANOMALY_REPORTED", severity: "MEDIUM", message: text.slice(0, 600) }];
    }
  }
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) raw = [raw];

  const flags: AnomalyFlag[] = [];
  for (const item of raw as unknown[]) {
    const parsed = anomalyFlagInputSchema.safeParse(item);
    if (parsed.success) {
      flags.push(parsed.data);
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const message = typeof record.message === "string" && record.message.trim() ? record.message.trim() : null;
      if (!message) continue;
      const sev = String(record.severity ?? record.level ?? "MEDIUM").toUpperCase();
      const severity: RiskLevel = sev === "HIGH" || sev === "LOW" ? sev : "MEDIUM";
      const code =
        typeof record.code === "string" && record.code.trim()
          ? record.code.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_")
          : `ANOMALY_${severity}`;
      flags.push({ code, severity, message: message.slice(0, 600) });
    }
  }
  return dedupeFlags(flags);
}

export function dedupeFlags(flags: AnomalyFlag[]): AnomalyFlag[] {
  const byCode = new Map<string, AnomalyFlag>();
  for (const flag of flags) {
    const key = flag.code || flag.message.toUpperCase();
    const existing = byCode.get(key);
    if (!existing || SEVERITY_RANK[flag.severity] > SEVERITY_RANK[existing.severity]) {
      byCode.set(key, flag);
    }
  }
  return [...byCode.values()].sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.code.localeCompare(b.code),
  );
}

const invoiceIdArgsSchema = z.object({
  invoiceId: z.string().trim().min(1, "invoiceId is required"),
});

function formatZodIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
}

// ---------------------------------------------------------------------------
// Tool 1 — verifyContractAndDuplicate
// ---------------------------------------------------------------------------

export interface DuplicateMatch {
  id: string;
  invoiceNumber: string;
  vendorId: string;
  vendorName: string;
  grossAmount: number;
  status: string;
  createdAt: string;
}

export interface VerifyContractResult {
  tool: "verifyContractAndDuplicate";
  invoiceId: string;
  invoiceNumber: string;
  vendorName: string;
  contractId: string;
  contractNumber: string;
  serviceCategory: string;
  grossAmount: number;
  contractMaxBudget: number;
  remainingBudget: number;
  overBudgetAmount: number;
  validUntil: string;
  daysToExpiry: number;
  checks: {
    duplicateCheck: "PASS" | "FLAGGED";
    expiryCheck: "PASS" | "FLAGGED";
    budgetCheck: "PASS" | "FLAGGED";
  };
  duplicateDetected: boolean;
  duplicateMatches: DuplicateMatch[];
  contractExpired: boolean;
  budgetExceeded: boolean;
  anomalyFlags: AnomalyFlag[];
  riskLevel: RiskLevel;
  summary: string;
}

export async function verifyContractAndDuplicate(invoiceId: string): Promise<VerifyContractResult> {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { vendor: true, contract: true },
  });
  if (!invoice) {
    throw new ToolError("INVOICE_NOT_FOUND", `Invoice "${invoiceId}" does not exist.`);
  }

  // 1) Duplicate invoice number check — an invoice is a duplicate when an
  //    EARLIER submission (by createdAt, id as tie-breaker) shares its number.
  //    The original submission stays clean; the resubmission is flagged as
  //    a double-billing fraud signal.
  const sameNumberInvoices = await prisma.invoice.findMany({
    where: { invoiceNumber: invoice.invoiceNumber, id: { not: invoice.id } },
    include: { vendor: { select: { name: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const duplicates = sameNumberInvoices.filter(
    (row) =>
      row.createdAt.getTime() < invoice.createdAt.getTime() ||
      (row.createdAt.getTime() === invoice.createdAt.getTime() && row.id < invoice.id),
  );
  const duplicateMatches: DuplicateMatch[] = duplicates.map((row) => ({
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    vendorId: row.vendorId,
    vendorName: row.vendor.name,
    grossAmount: row.grossAmount,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  }));

  // 2) Contract validity window check.
  const now = new Date();
  const validUntil = invoice.contract.validUntil;
  const contractExpired = validUntil.getTime() < now.getTime();
  const daysToExpiry = Math.ceil((validUntil.getTime() - now.getTime()) / 86_400_000);

  // 3) Contract ceiling check (gross amount must not exceed maxBudget).
  const gross = round2(invoice.grossAmount);
  const maxBudget = round2(invoice.contract.maxBudget);
  const difference = round2(gross - maxBudget);
  const budgetExceeded = difference > 0;
  const overBudgetAmount = budgetExceeded ? difference : 0;
  const remainingBudget = round2(maxBudget - gross);

  const flags: AnomalyFlag[] = [];

  if (duplicateMatches.length > 0) {
    const refs = duplicateMatches
      .map((match) => `${match.id} (${match.vendorName}, ${formatRupiah(match.grossAmount)})`)
      .join(", ");
    flags.push({
      code: "DUPLICATE_INVOICE",
      severity: "HIGH",
      message: `Possible double-billing fraud: invoice number ${invoice.invoiceNumber} was already submitted earlier as ${refs}. Current invoice ${invoice.id} must not be paid without investigation.`,
    });
  }

  if (contractExpired) {
    flags.push({
      code: "CONTRACT_EXPIRED",
      severity: "HIGH",
      message: `Contract ${invoice.contract.contractNumber} expired on ${validUntil.toISOString().slice(0, 10)} — services are outside the valid contract window.`,
    });
  }

  if (budgetExceeded) {
    flags.push({
      code: "OVER_BUDGET",
      severity: "HIGH",
      message: `Invoice gross amount ${formatRupiah(gross)} exceeds contract ${invoice.contract.contractNumber} ceiling of ${formatRupiah(maxBudget)} by ${formatRupiah(overBudgetAmount)}.`,
    });
  }

  const riskLevel = riskFromFlags(flags);

  const summaryParts: string[] = [];
  summaryParts.push(
    duplicateMatches.length > 0
      ? `Duplicate invoice number ${invoice.invoiceNumber} found (${duplicateMatches.map((d) => d.id).join(", ")}).`
      : `No duplicate invoice number found for ${invoice.invoiceNumber}.`,
  );
  summaryParts.push(
    contractExpired
      ? `Contract ${invoice.contract.contractNumber} expired on ${validUntil.toISOString().slice(0, 10)}.`
      : `Contract ${invoice.contract.contractNumber} is active until ${validUntil.toISOString().slice(0, 10)}.`,
  );
  summaryParts.push(
    budgetExceeded
      ? `Gross ${formatRupiah(gross)} is ${formatRupiah(overBudgetAmount)} above the ${formatRupiah(maxBudget)} ceiling.`
      : `Gross ${formatRupiah(gross)} is within the ${formatRupiah(maxBudget)} ceiling (${formatRupiah(remainingBudget)} remaining).`,
  );

  return {
    tool: "verifyContractAndDuplicate",
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    vendorName: invoice.vendor.name,
    contractId: invoice.contract.id,
    contractNumber: invoice.contract.contractNumber,
    serviceCategory: invoice.contract.serviceCategory,
    grossAmount: gross,
    contractMaxBudget: maxBudget,
    remainingBudget,
    overBudgetAmount,
    validUntil: validUntil.toISOString(),
    daysToExpiry,
    checks: {
      duplicateCheck: duplicateMatches.length > 0 ? "FLAGGED" : "PASS",
      expiryCheck: contractExpired ? "FLAGGED" : "PASS",
      budgetCheck: budgetExceeded ? "FLAGGED" : "PASS",
    },
    duplicateDetected: duplicateMatches.length > 0,
    duplicateMatches,
    contractExpired,
    budgetExceeded,
    anomalyFlags: flags,
    riskLevel,
    summary: summaryParts.join(" "),
  };
}

// ---------------------------------------------------------------------------
// Tool 2 — calculateTaxCompliance
// ---------------------------------------------------------------------------

/** Synthetic NPWP format: 00.000.000.0-000.000 (15 digits). */
export const NPWP_PATTERN = /^\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3}$/;

export type NpwpStatus = "VALID" | "MISSING" | "INVALID";

export interface TaxComplianceResult {
  tool: "calculateTaxCompliance";
  invoiceId: string;
  invoiceNumber: string;
  vendorName: string;
  vendorNpwp: string | null;
  npwpStatus: NpwpStatus;
  taxArticle: "PPh 23";
  grossAmount: number;
  pph23RatePercent: number;
  taxBase: number;
  taxDeducted: number;
  netPayout: number;
  invoiceUpdated: true;
  riskLevel: RiskLevel;
  anomalyFlags: AnomalyFlag[];
  summary: string;
}

export async function calculateTaxCompliance(invoiceId: string): Promise<TaxComplianceResult> {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { vendor: true },
  });
  if (!invoice) {
    throw new ToolError("INVOICE_NOT_FOUND", `Invoice "${invoiceId}" does not exist.`);
  }

  const rawNpwp = invoice.vendor.npwp?.trim() ?? "";
  let npwpStatus: NpwpStatus;
  if (!rawNpwp) {
    npwpStatus = "MISSING";
  } else if (NPWP_PATTERN.test(rawNpwp) || /^\d{15,16}$/.test(rawNpwp.replace(/\D/g, ""))) {
    npwpStatus = "VALID";
  } else {
    npwpStatus = "INVALID";
  }

  // Indonesian PPh 23 withholding on services:
  //  - 2% when the vendor has a valid NPWP
  //  - 4% (100% higher penalty rate) when NPWP is missing or invalid
  const pph23RatePercent = npwpStatus === "VALID" ? 2 : 4;
  const grossAmount = round2(invoice.grossAmount);
  const taxDeducted = round2((grossAmount * pph23RatePercent) / 100);
  const netPayout = round2(grossAmount - taxDeducted);

  const flags: AnomalyFlag[] = [];
  if (npwpStatus === "MISSING") {
    flags.push({
      code: "MISSING_NPWP",
      severity: "MEDIUM",
      message: `Vendor ${invoice.vendor.name} has no NPWP on file — PPh 23 withholding is doubled from 2% to 4% (penalty rate), withholding ${formatRupiah(taxDeducted)} instead of ${formatRupiah(round2(grossAmount * 0.02))}.`,
    });
  } else if (npwpStatus === "INVALID") {
    flags.push({
      code: "INVALID_NPWP",
      severity: "MEDIUM",
      message: `Vendor ${invoice.vendor.name} NPWP "${rawNpwp}" does not match the valid format 00.000.000.0-000.000 — PPh 23 withholding is doubled from 2% to 4% (penalty rate), withholding ${formatRupiah(taxDeducted)}.`,
    });
  }

  const riskLevel = riskFromFlags(flags);

  // Persist the authoritative tax computation on the invoice.
  await prisma.invoice.update({
    where: { id: invoice.id },
    data: {
      taxRate: pph23RatePercent,
      taxDeducted,
      netPayout,
    },
  });

  const summary =
    npwpStatus === "VALID"
      ? `NPWP ${rawNpwp} is valid — PPh 23 applied at 2%. Tax base ${formatRupiah(grossAmount)}, withholding ${formatRupiah(taxDeducted)}, net payout ${formatRupiah(netPayout)}.`
      : npwpStatus === "MISSING"
        ? `NPWP is missing — PPh 23 penalty rate of 4% applied. Tax base ${formatRupiah(grossAmount)}, withholding ${formatRupiah(taxDeducted)}, net payout ${formatRupiah(netPayout)}.`
        : `NPWP "${rawNpwp}" is invalid — PPh 23 penalty rate of 4% applied. Tax base ${formatRupiah(grossAmount)}, withholding ${formatRupiah(taxDeducted)}, net payout ${formatRupiah(netPayout)}.`;

  return {
    tool: "calculateTaxCompliance",
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    vendorName: invoice.vendor.name,
    vendorNpwp: invoice.vendor.npwp,
    npwpStatus,
    taxArticle: "PPh 23",
    grossAmount,
    pph23RatePercent,
    taxBase: grossAmount,
    taxDeducted,
    netPayout,
    invoiceUpdated: true,
    riskLevel,
    anomalyFlags: flags,
    summary,
  };
}

// ---------------------------------------------------------------------------
// Tool 3 — stageDisbursementForApproval (HITL gate — hard stop)
// ---------------------------------------------------------------------------

export interface StageApprovalResult {
  tool: "stageDisbursementForApproval";
  staged: true;
  haltedAtHitlGate: true;
  approvalId: string;
  invoiceId: string;
  invoiceNumber: string;
  status: "AWAITING_HUMAN_APPROVAL";
  riskLevel: RiskLevel;
  anomalyFlags: AnomalyFlag[];
  recommendedNetPayout: number;
  aiSummary: string;
  message: string;
}

const stageArgsSchema = z.object({
  invoiceId: z.string().trim().min(1, "invoiceId is required"),
  riskLevel: riskLevelSchema,
  anomalyFlags: z
    .unknown()
    .transform((value) => parseAnomalyFlags(value))
    .refine((flags) => flags.length <= 12, "Too many anomaly flags (max 12)"),
  aiSummary: z.string().trim().min(10, "aiSummary must be a meaningful summary (min 10 chars)").max(2000),
});

export async function stageDisbursementForApproval(
  invoiceId: string,
  riskLevelInput: string,
  anomalyFlagsInput: unknown,
  aiSummaryInput: string,
): Promise<StageApprovalResult> {
  const parsedArgs = stageArgsSchema.safeParse({
    invoiceId,
    riskLevel: riskLevelInput,
    anomalyFlags: anomalyFlagsInput,
    aiSummary: aiSummaryInput,
  });
  if (!parsedArgs.success) {
    throw new ToolError("INVALID_TOOL_INPUT", `Invalid stageDisbursementForApproval input: ${formatZodIssues(parsedArgs.error)}`);
  }
  const { riskLevel: requestedRisk, anomalyFlags, aiSummary } = parsedArgs.data;

  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { vendor: true, contract: true, approval: true },
  });
  if (!invoice) {
    throw new ToolError("INVOICE_NOT_FOUND", `Invoice "${invoiceId}" does not exist.`);
  }
  if (invoice.status === "DISBURSED" || invoice.status === "REJECTED" || invoice.status === "APPROVED") {
    throw new ToolError(
      "INVOICE_FINALIZED",
      `Invoice ${invoice.invoiceNumber} is already finalized with status ${invoice.status} and cannot be staged again.`,
    );
  }
  if (invoice.taxRate <= 0 || invoice.netPayout <= 0) {
    throw new ToolError(
      "TAX_NOT_CALCULATED",
      "Tax has not been calculated for this invoice yet. You must call calculateTaxCompliance(invoiceId) before stageDisbursementForApproval.",
    );
  }

  // Safety escalation: the deterministic flags always win over an optimistic label.
  const flagRisk = riskFromFlags(anomalyFlags);
  const finalRisk = highestRisk(requestedRisk, flagRisk);
  const recommendedNetPayout = round2(invoice.netPayout);

  const approval = await prisma.$transaction(async (tx) => {
    const upserted = await tx.disbursementApproval.upsert({
      where: { invoiceId: invoice.id },
      create: {
        invoiceId: invoice.id,
        riskLevel: finalRisk,
        anomalyFlags: JSON.stringify(anomalyFlags),
        recommendedNetPayout,
        aiSummary,
        decision: "PENDING",
      },
      update: {
        riskLevel: finalRisk,
        anomalyFlags: JSON.stringify(anomalyFlags),
        recommendedNetPayout,
        aiSummary,
        reviewerName: null,
        decision: "PENDING",
        overrideNotes: null,
        webhookReceiptId: null,
        decidedAt: null,
      },
    });
    await tx.invoice.update({
      where: { id: invoice.id },
      data: { status: "AWAITING_HUMAN_APPROVAL" },
    });
    return upserted;
  });

  return {
    tool: "stageDisbursementForApproval",
    staged: true,
    haltedAtHitlGate: true,
    approvalId: approval.id,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    status: "AWAITING_HUMAN_APPROVAL",
    riskLevel: finalRisk,
    anomalyFlags,
    recommendedNetPayout,
    aiSummary,
    message: `Approval gate created (${finalRisk} risk). Invoice ${invoice.invoiceNumber} is now AWAITING_HUMAN_APPROVAL. Autonomous execution is halted: no disbursement can occur until a human reviewer decides.`,
  };
}

// ---------------------------------------------------------------------------
// Dispatcher used by the orchestrator
// ---------------------------------------------------------------------------

export async function executeTool(name: string, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  switch (name) {
    case "verifyContractAndDuplicate": {
      const parsed = invoiceIdArgsSchema.safeParse(args);
      if (!parsed.success) {
        throw new ToolError("INVALID_TOOL_INPUT", `Invalid verifyContractAndDuplicate input: ${formatZodIssues(parsed.error)}`);
      }
      const result = await verifyContractAndDuplicate(parsed.data.invoiceId);
      return result as unknown as Record<string, unknown>;
    }
    case "calculateTaxCompliance": {
      const parsed = invoiceIdArgsSchema.safeParse(args);
      if (!parsed.success) {
        throw new ToolError("INVALID_TOOL_INPUT", `Invalid calculateTaxCompliance input: ${formatZodIssues(parsed.error)}`);
      }
      const result = await calculateTaxCompliance(parsed.data.invoiceId);
      return result as unknown as Record<string, unknown>;
    }
    case "stageDisbursementForApproval": {
      const result = await stageDisbursementForApproval(
        String(args.invoiceId ?? ""),
        String(args.riskLevel ?? ""),
        args.anomalyFlags,
        String(args.aiSummary ?? ""),
      );
      return result as unknown as Record<string, unknown>;
    }
    default:
      throw new ToolError("UNKNOWN_TOOL", `Tool "${name}" is not registered. Available tools: verifyContractAndDuplicate, calculateTaxCompliance, stageDisbursementForApproval.`);
  }
}
