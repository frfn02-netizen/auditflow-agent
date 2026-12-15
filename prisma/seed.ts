import { prisma } from "../src/lib/prisma";
import { resetDemoData } from "../src/lib/seed";

async function main() {
  const summary = await resetDemoData();
  console.log("AuditFlow Agent — synthetic demo dataset seeded");
  console.log(`  Vendors:   ${summary.vendors}`);
  console.log(`  Contracts: ${summary.contracts}`);
  console.log(`  Invoices:  ${summary.invoices} (${summary.invoiceIds.join(", ")})`);
  console.log("  Case 1 INV-2026-001: Clean match (valid NPWP, within CTR-2026-01 ceiling)");
  console.log("  Case 2 INV-2026-002: Over-budget anomaly (Rp 12.5M vs Rp 10M ceiling)");
  console.log("  Case 3 INV-2026-003: Missing NPWP (PPh 23 penalty 4% instead of 2%)");
  console.log("  Case 4 INV-2026-004: Duplicate of INV-2026-001 (double-billing fraud signal)");
}

main()
  .catch((error) => {
    console.error("Seeding failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
