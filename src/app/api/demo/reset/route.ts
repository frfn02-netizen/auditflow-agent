import { NextResponse } from "next/server";
import { listInvoices } from "@/lib/invoices";
import { resetDemoData } from "@/lib/seed";

export const dynamic = "force-dynamic";

/** POST /api/demo/reset — re-runs the deterministic synthetic seeder for a 1-click clean demo. */
export async function POST() {
  try {
    const summary = await resetDemoData();
    const invoices = await listInvoices();
    return NextResponse.json(
      {
        success: true,
        message: "Synthetic demo dataset restored: 4 invoices reset to PENDING with no logs or approvals.",
        summary,
        invoices,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("POST /api/demo/reset failed:", error);
    return NextResponse.json(
      {
        error: "Failed to reset the demo dataset.",
        code: "RESET_FAILED",
        hint: "Ensure the SQLite database is reachable (`npm run db:push`) and retry.",
      },
      { status: 500 },
    );
  }
}
