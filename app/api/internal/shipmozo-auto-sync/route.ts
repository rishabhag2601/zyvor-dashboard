import { NextRequest, NextResponse } from "next/server";
import { runShipmozoAutoSync } from "@/lib/shipmozoAutoSync";

// Internal-only endpoint for scripts/shipmozo-auto-sync-cron.mjs, exempted
// from the session middleware like the other /api/internal routes (shared
// AUTH_SECRET only). Runs "Sync Shopify" + "Sync Shimozo" for Zyvor and
// Towish without anyone at the dashboard (lib/shipmozoAutoSync.ts).
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const r = await runShipmozoAutoSync();
    return NextResponse.json(r, { status: r.ok ? 200 : 502 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
