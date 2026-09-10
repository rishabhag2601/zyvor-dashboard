// Single source of truth for "is this order an RTO" — the wallet passbook,
// same rule as P&L's RTO Deductions (app/[store]/pnl/page.tsx, the useMemo
// block starting at RTO_DEDUCTED_NARRATION). An order is RTO iff it has an
// "Order RTO amount Deducted" WalletTransaction row, netted against any
// "Order Rto Amount Refund" rows for the same orderId (fully-refunded orders
// are dropped entirely). Originally duplicated between the RTO tab
// (app/api/shipmozo/rto/list/route.ts) and P&L; extracted here so the Report
// tab (app/api/shipmozo/report/route.ts) can't drift from it a third way.
// P&L's copy stays a client-side useMemo (can't import server code) and must
// still be kept byte-identical by hand — verify by comparing live counts
// after any edit to either side.
const RTO_DEDUCTED_NARRATION = "order rto amount deducted";
const RTO_REFUND_NARRATION = "order rto amount refund";

function toISTDate(d: Date): string {
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

export interface PassbookRtoEntry {
  trackingId: string; // Shipmozo orderId — matches Shipment.orderId
  eventDate: string; // earliest "Order RTO amount Deducted" txnDate, IST, YYYY-MM-DD
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getRtoPassbookSet(db: any, brand: string): Promise<Map<string, PassbookRtoEntry>> {
  const walletTx = await db.walletTransaction.findMany({ where: { brand }, select: { orderId: true, narration: true, amount: true, txnDate: true } });

  const deductedByOrderId = new Map<string, { totalDeducted: number; rowCount: number; earliestDate: string }>();
  for (const t of walletTx) {
    if ((t.narration ?? "").trim().toLowerCase() !== RTO_DEDUCTED_NARRATION || !t.orderId) continue;
    const date = toISTDate(t.txnDate);
    const mag = Math.abs(t.amount);
    const existing = deductedByOrderId.get(t.orderId);
    if (existing) {
      existing.totalDeducted += mag;
      existing.rowCount += 1;
      if (date < existing.earliestDate) existing.earliestDate = date;
    } else {
      deductedByOrderId.set(t.orderId, { totalDeducted: mag, rowCount: 1, earliestDate: date });
    }
  }

  const refundedByOrderId = new Map<string, number>();
  for (const t of walletTx) {
    if ((t.narration ?? "").trim().toLowerCase() !== RTO_REFUND_NARRATION || !t.orderId) continue;
    refundedByOrderId.set(t.orderId, (refundedByOrderId.get(t.orderId) ?? 0) + Math.abs(t.amount));
  }

  const result = new Map<string, PassbookRtoEntry>();
  for (const [trackingId, info] of deductedByOrderId) {
    const refunded = refundedByOrderId.get(trackingId) ?? 0;
    if (refunded > 0 && info.totalDeducted - refunded <= 0) continue; // fully netted — never happened financially
    result.set(trackingId, { trackingId, eventDate: info.earliestDate });
  }
  return result;
}
