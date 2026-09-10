import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { fetchAndReconcilePickupPending } from "../../print-labels";
import { WEBPAREX_PRIORITY } from "../../webparex-client";

// Same Setting key the background cron stage (syncPickupPendingReconcile,
// scripts/sync-zyvor.mjs) stamps on every successful run — shared so the
// list route's "Last synced Xs ago" reflects whichever ran more recently,
// cron or an explicit Refresh click.
const PICKUP_PENDING_LAST_RUN_KEY = "zyvor:pickup-pending-reconcile:last-run-at";

// Explicit refresh for the Print Labels / Order Management list — the ONLY
// remaining path that calls webparex synchronously from a page interaction
// (see order-management/list/route.ts's GET, which is DB-first). HIGH
// priority: an interactive click must never queue behind the background
// cron's LOW-priority reconcile of the exact same endpoint.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const dateFrom = req.nextUrl.searchParams.get("dateFrom");
  const dateTo = req.nextUrl.searchParams.get("dateTo");
  try {
    const result = await fetchAndReconcilePickupPending(brand, dateFrom ?? undefined, dateTo ?? undefined, WEBPAREX_PRIORITY.HIGH);
    const syncedAt = new Date().toISOString();
    await db.setting.upsert({
      where: { key: PICKUP_PENDING_LAST_RUN_KEY },
      update: { value: syncedAt },
      create: { key: PICKUP_PENDING_LAST_RUN_KEY, value: syncedAt },
    });
    return NextResponse.json({ ok: true, updated: result.rows.length, unmatched: result.unmatched, syncedAt });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
