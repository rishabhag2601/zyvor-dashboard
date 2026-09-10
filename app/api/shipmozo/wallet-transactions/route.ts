import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// Full wallet-ledger history for the active brand (no date filtering server
// side — the P&L page needs to date-filter passbook lines by their own
// txnDate AND separately look up an RTO shipment's matching RTO_SHIPPING row
// by orderId regardless of range, so it fetches everything once, same
// pattern as /api/shipmozo/shipments). `raw` is dropped to keep the payload
// small; everything the UI needs is already a top-level column.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const transactions = await db.walletTransaction.findMany({
    where: { brand },
    orderBy: { txnDate: "desc" },
    select: {
      id: true, passbookId: true, txnDate: true, orderId: true, awb: true,
      narration: true, category: true, type: true, amount: true, balance: true,
    },
  });
  return NextResponse.json({ transactions });
}
