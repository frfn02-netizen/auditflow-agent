import type { Prisma } from "@prisma/client";
import { parseAnomalyFlags } from "@/lib/agent/tools";
import { prisma } from "@/lib/prisma";
import type {
  AnomalyFlag,
  ApprovalDecision,
  ApprovalDTO,
  ContractDTO,
  ExecutionLogDTO,
  InvoiceDTO,
  InvoiceStatus,
  LogPhase,
  RiskLevel,
  ServiceCategory,
  VendorDTO,
} from "@/lib/types";

export const invoiceInclude = {
  vendor: true,
  contract: true,
  logs: { orderBy: { stepOrder: "asc" as const } },
  approval: true,
} satisfies Prisma.InvoiceInclude;

export type InvoiceWithRelations = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

export function parseJsonPayload(value: string | null | undefined): unknown | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

export function toVendorDTO(vendor: InvoiceWithRelations["vendor"]): VendorDTO {
  return {
    id: vendor.id,
    name: vendor.name,
    npwp: vendor.npwp,
    bankName: vendor.bankName,
    bankAccount: vendor.bankAccount,
    riskTier: vendor.riskTier as RiskLevel,
    createdAt: vendor.createdAt.toISOString(),
  };
}

export function toContractDTO(contract: InvoiceWithRelations["contract"]): ContractDTO {
  return {
    id: contract.id,
    vendorId: contract.vendorId,
    contractNumber: contract.contractNumber,
    serviceCategory: contract.serviceCategory as ServiceCategory,
    maxBudget: contract.maxBudget,
    validUntil: contract.validUntil.toISOString(),
    createdAt: contract.createdAt.toISOString(),
  };
}

export function toApprovalDTO(approval: NonNullable<InvoiceWithRelations["approval"]>): ApprovalDTO {
  return {
    id: approval.id,
    invoiceId: approval.invoiceId,
    riskLevel: approval.riskLevel as RiskLevel,
    anomalyFlags: parseAnomalyFlags(approval.anomalyFlags) as AnomalyFlag[],
    recommendedNetPayout: approval.recommendedNetPayout,
    aiSummary: approval.aiSummary,
    reviewerName: approval.reviewerName,
    decision: approval.decision as ApprovalDecision,
    overrideNotes: approval.overrideNotes,
    webhookReceiptId: approval.webhookReceiptId,
    decidedAt: approval.decidedAt ? approval.decidedAt.toISOString() : null,
    createdAt: approval.createdAt.toISOString(),
    updatedAt: approval.updatedAt.toISOString(),
  };
}

export function toExecutionLogDTO(log: InvoiceWithRelations["logs"][number]): ExecutionLogDTO {
  return {
    id: log.id,
    invoiceId: log.invoiceId,
    stepOrder: log.stepOrder,
    phase: log.phase as LogPhase,
    thoughtProcess: log.thoughtProcess,
    toolName: log.toolName,
    toolInput: parseJsonPayload(log.toolInput),
    toolOutput: parseJsonPayload(log.toolOutput),
    provider: log.provider,
    durationMs: log.durationMs,
    createdAt: log.createdAt.toISOString(),
  };
}

export function toInvoiceDTO(invoice: InvoiceWithRelations): InvoiceDTO {
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    vendorId: invoice.vendorId,
    contractId: invoice.contractId,
    description: invoice.description,
    grossAmount: invoice.grossAmount,
    taxRate: invoice.taxRate,
    taxDeducted: invoice.taxDeducted,
    netPayout: invoice.netPayout,
    status: invoice.status as InvoiceStatus,
    createdAt: invoice.createdAt.toISOString(),
    updatedAt: invoice.updatedAt.toISOString(),
    vendor: toVendorDTO(invoice.vendor),
    contract: toContractDTO(invoice.contract),
    logs: invoice.logs.map(toExecutionLogDTO),
    approval: invoice.approval ? toApprovalDTO(invoice.approval) : null,
  };
}

export async function listInvoices(): Promise<InvoiceDTO[]> {
  const invoices = await prisma.invoice.findMany({
    include: invoiceInclude,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return invoices.map(toInvoiceDTO);
}

export async function findInvoiceDTO(invoiceId: string): Promise<InvoiceDTO | null> {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: invoiceInclude,
  });
  return invoice ? toInvoiceDTO(invoice) : null;
}
