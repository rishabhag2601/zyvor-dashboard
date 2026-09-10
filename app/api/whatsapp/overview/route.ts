import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { getWaConfig } from "@/lib/whatsapp/config";

// Headline stats for the Overview tab: mode, message counts by status, active
// automation count, opted-out contacts.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const cfg = await getWaConfig(brand);

  const [messages, automations, contacts, optedOut] = await Promise.all([
    db.waMessage.groupBy({ by: ["status"], where: { brand }, _count: { _all: true } }),
    db.waAutomation.count({ where: { brand, enabled: true } }),
    db.waContact.count({ where: { brand } }),
    db.waContact.count({ where: { brand, optedIn: false } }),
  ]);

  const counts: Record<string, number> = { queued: 0, sent: 0, delivered: 0, read: 0, failed: 0 };
  for (const g of messages) counts[g.status] = g._count._all;
  const totalSent = counts.sent + counts.delivered + counts.read;
  const deliveredOrBetter = counts.delivered + counts.read;

  return NextResponse.json({
    mode: cfg.configured ? "live" : "mock",
    configured: cfg.configured,
    counts,
    totalSent,
    deliveryRate: totalSent ? Math.round((deliveredOrBetter / totalSent) * 100) : 0,
    readRate: totalSent ? Math.round((counts.read / totalSent) * 100) : 0,
    activeAutomations: automations,
    contacts,
    optedOut,
  });
}
