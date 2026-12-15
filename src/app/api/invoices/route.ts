import { NextResponse } from "next/server";
import { listInvoices } from "@/lib/invoices";

export const dynamic = "force-dynamic";

/** GET /api/invoices — all invoices with vendor, contract, execution logs and approval gate. */
export async function GET() {
  try {
    const invoices = await listInvoices();
    return NextResponse.json(
      { invoices, serverTime: new Date().toISOString() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("GET /api/invoices failed:", error);
    return NextResponse.json(
      {
        error: "Failed to load invoices from the database.",
        code: "DATABASE_ERROR",
        hint: "Run `npm run db:push && npm run db:seed` to initialise the SQLite database, then retry.",
      },
      { status: 500 },
    );
  }
}
