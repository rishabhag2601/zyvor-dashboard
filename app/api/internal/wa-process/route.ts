import { NextRequest, NextResponse } from "next/server";
import { processDueEvents } from "@/lib/whatsapp/process";
import { retryAuthPending, sweepXConversions } from "@/lib/xAds/capi";

// Internal-only endpoint for scripts/wa-process-cron.mjs, exempted from the
// session middleware like the other /api/internal routes (shared AUTH_SECRET
// only). Sends every due WhatsApp event (delayed automations and the
// abandoned-cart steps) for all brands. Replaces the old wa-worker.mjs, which
// ran lib/whatsapp through npx tsx on each tick.
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const r = await processDueEvents();
    // Same tick sends X conversions for COD orders confirmed since the last
    // one (X_CAPI_SEND_ON=confirmed) and resumes sends cut off by a restart.
    // auth_pending rows (X Ads API access not approved yet) are retried here
    // too, at most every 3 hours.
    const x = await sweepXConversions();
    const xRetry = await retryAuthPending();
    return NextResponse.json({ ok: true, ...r, xConversions: x, xAuthRetry: xRetry });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
