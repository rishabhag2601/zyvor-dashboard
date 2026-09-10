import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// Audit view — every auto-reply sent and every cancellation flagged, most
// recent first, so the user can see exactly what the AI did and why.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const entries = await db.ndrAutoReplyLog.findMany({ where: { brand }, orderBy: { createdAt: "desc" }, take: 200 });
  return NextResponse.json({ ok: true, entries });
}
