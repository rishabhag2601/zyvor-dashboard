import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { toISTDate } from "@/lib/format";

// Answered AI calls (COD confirmation + NDR) per IST day, for the P&L's
// "AI Calls" cost line. Only calls Plivo reported as `connected` count:
// busy / no_answer / failed calls cost nothing (no OpenAI session, no Plivo
// charge). Deduped by Plivo call UUID (`interactionId`) in case a webhook
// was delivered twice. All-time; the page filters by its own date range.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const rows = await db.voiceAgentLog.findMany({
    where: {
      brand,
      endpoint: { in: ["plivo-webhook", "ndr-call-webhook"] },
      requestJson: { contains: '"status":"connected"' },
    },
    select: { id: true, interactionId: true, createdAt: true },
  });
  const seen = new Set<string>();
  const byDate: Record<string, number> = {};
  for (const r of rows) {
    const key = r.interactionId ?? `id:${r.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const d = toISTDate(r.createdAt.toISOString());
    byDate[d] = (byDate[d] ?? 0) + 1;
  }
  return NextResponse.json({ byDate });
}
