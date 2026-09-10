import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// Latest row per ticketId, filtered to FLAGGED — feeds the NDR tab's "needs
// review — customer cancelled" badge. Includes reasonText so the badge can
// show a hover/tooltip of what triggered the flag.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const rows = await db.ndrAutoReplyLog.findMany({ where: { brand }, orderBy: { createdAt: "desc" }, take: 500 });
  const latestByTicket = new Map<string, typeof rows[number]>();
  for (const r of rows) {
    if (!latestByTicket.has(r.ticketId)) latestByTicket.set(r.ticketId, r);
  }
  const flagged = [...latestByTicket.values()]
    .filter((r) => r.action === "FLAGGED")
    .map((r) => ({ ticketId: r.ticketId, reasonText: r.reasonText, flaggedAt: r.createdAt }));
  return NextResponse.json({ ok: true, flagged });
}
