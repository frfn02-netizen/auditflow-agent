import { prisma } from "./prisma";

export const DEMO_IDS = {
  vendors: {
    nusantaraCloud: "ven_nusantara_cloud",
    logistikPrima: "ven_logistik_prima",
    kreasiDigital: "ven_kreasi_digital",
  },
  contracts: {
    ctr2026_01: "ctr_2026_01",
    ctr2026_02: "ctr_2026_02",
    ctr2026_03: "ctr_2026_03",
  },
  invoices: {
    case1: "inv_2026_001",
    case2: "inv_2026_002",
    case3: "inv_2026_003",
    case4: "inv_2026_004",
  },
} as const;

export interface SeedSummary {
  vendors: number;
  contracts: number;
  invoices: number;
  invoiceIds: string[];
}

export async function resetDemoData(): Promise<SeedSummary> {
  // Foreign-key safe wipe: children first. All logs, approvals and decisions are
  // removed so every demo run starts from a clean PENDING state.
  await prisma.$transaction([
    prisma.disbursementApproval.deleteMany(),
    prisma.agentExecutionLog.deleteMany(),
    prisma.invoice.deleteMany(),
    prisma.contract.deleteMany(),
    prisma.vendor.deleteMany(),
  ]);

  const vendors = [
    {
      id: DEMO_IDS.vendors.nusantaraCloud,
      name: "PT Nusantara Cloud Solusi",
      npwp: "01.234.567.8-901.000",
      bankName: "Bank Cakrawala Nusantara",
      bankAccount: "1230004567890",
      riskTier: "LOW",
      createdAt: new Date("2026-11-02T01:00:00.000Z"),
    },
    {
      id: DEMO_IDS.vendors.logistikPrima,
      name: "CV Logistik Prima Jaya",
      npwp: "02.345.678.9-012.000",
      bankName: "Bank Samudra Prima",
      bankAccount: "2340005678901",
      riskTier: "MEDIUM",
      createdAt: new Date("2026-11-03T01:30:00.000Z"),
    },
    {
      id: DEMO_IDS.vendors.kreasiDigital,
      name: "PT Kreasi Digital Mandiri",
      // Intentionally missing NPWP -> triggers the 100% higher PPh 23 penalty rate (4%).
      npwp: null,
      bankName: "Bank Bintang Timur",
      bankAccount: "3450006789012",
      riskTier: "MEDIUM",
      createdAt: new Date("2026-11-04T02:00:00.000Z"),
    },
  ];

  const contracts = [
    {
      id: DEMO_IDS.contracts.ctr2026_01,
      vendorId: DEMO_IDS.vendors.nusantaraCloud,
      contractNumber: "CTR-2026-01",
      serviceCategory: "IT_CONSULTING",
      maxBudget: 25_000_000,
      validUntil: new Date("2027-06-30T16:59:59.000Z"),
      createdAt: new Date("2026-11-10T01:00:00.000Z"),
    },
    {
      id: DEMO_IDS.contracts.ctr2026_02,
      vendorId: DEMO_IDS.vendors.logistikPrima,
      contractNumber: "CTR-2026-02",
      serviceCategory: "LOGISTICS",
      maxBudget: 10_000_000,
      validUntil: new Date("2027-03-31T16:59:59.000Z"),
      createdAt: new Date("2026-11-11T01:00:00.000Z"),
    },
    {
      id: DEMO_IDS.contracts.ctr2026_03,
      vendorId: DEMO_IDS.vendors.kreasiDigital,
      contractNumber: "CTR-2026-03",
      serviceCategory: "MARKETING",
      maxBudget: 20_000_000,
      validUntil: new Date("2027-09-30T16:59:59.000Z"),
      createdAt: new Date("2026-11-12T01:00:00.000Z"),
    },
  ];

  const invoices = [
    {
      // CASE 1 — Clean Match: inside budget, active contract, valid NPWP -> 2% PPh 23, LOW risk.
      id: DEMO_IDS.invoices.case1,
      invoiceNumber: "INV-2026-001",
      vendorId: DEMO_IDS.vendors.nusantaraCloud,
      contractId: DEMO_IDS.contracts.ctr2026_01,
      description:
        "Cloud infrastructure security & compliance audit — Q4 2026 (compute, storage, IAM review)",
      grossAmount: 15_000_000,
      taxRate: 0,
      taxDeducted: 0,
      netPayout: 0,
      status: "PENDING",
      createdAt: new Date("2026-12-01T02:15:00.000Z"),
    },
    {
      // CASE 2 — Over-Budget Anomaly: Rp 12.5M gross vs Rp 10M contract ceiling -> exceeds by Rp 2.5M, HIGH risk.
      id: DEMO_IDS.invoices.case2,
      invoiceNumber: "INV-2026-002",
      vendorId: DEMO_IDS.vendors.logistikPrima,
      contractId: DEMO_IDS.contracts.ctr2026_02,
      description:
        "Freight forwarding & warehouse distribution services — Q4 2026 (Java–Sumatra lanes)",
      grossAmount: 12_500_000,
      taxRate: 0,
      taxDeducted: 0,
      netPayout: 0,
      status: "PENDING",
      createdAt: new Date("2026-12-02T03:20:00.000Z"),
    },
    {
      // CASE 3 — Missing NPWP Tax Penalty: npwp = null -> PPh 23 doubles from 2% to 4%, MEDIUM risk.
      id: DEMO_IDS.invoices.case3,
      invoiceNumber: "INV-2026-003",
      vendorId: DEMO_IDS.vendors.kreasiDigital,
      contractId: DEMO_IDS.contracts.ctr2026_03,
      description:
        "Digital brand campaign & creative production retainer — Q4 2026 (social, motion, KOL)",
      grossAmount: 8_000_000,
      taxRate: 0,
      taxDeducted: 0,
      netPayout: 0,
      status: "PENDING",
      createdAt: new Date("2026-12-03T04:10:00.000Z"),
    },
    {
      // CASE 4 — Duplicate Invoice Fraud: same invoiceNumber as Case 1, resubmitted for Rp 15M -> HIGH risk.
      id: DEMO_IDS.invoices.case4,
      invoiceNumber: "INV-2026-001",
      vendorId: DEMO_IDS.vendors.nusantaraCloud,
      contractId: DEMO_IDS.contracts.ctr2026_01,
      description:
        "Cloud infrastructure security & compliance audit — Q4 2026 (resubmission, possible double-billing)",
      grossAmount: 15_000_000,
      taxRate: 0,
      taxDeducted: 0,
      netPayout: 0,
      status: "PENDING",
      createdAt: new Date("2026-12-08T06:40:00.000Z"),
    },
  ];

  await prisma.vendor.createMany({ data: vendors });
  await prisma.contract.createMany({ data: contracts });
  await prisma.invoice.createMany({ data: invoices });

  return {
    vendors: vendors.length,
    contracts: contracts.length,
    invoices: invoices.length,
    invoiceIds: invoices.map((invoice) => invoice.id),
  };
}
