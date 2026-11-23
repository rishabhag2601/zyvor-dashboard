import { NextRequest, NextResponse } from "next/server";
import { syncSignupStores } from "@/lib/integrations";

// Internal-only endpoint for scripts/store-sync-cron.mjs (shared AUTH_SECRET,
// excluded from the session middleware like the other /api/internal routes).
// Store-platform orders + Meta daily spend of every SETUP/LIVE signup store.
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  if ((req.headers.get("authorization") ?? "") !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const started = Date.now();
  try {
    const stores = await syncSignupStores();
    const ok = stores.every((s) => !s.error && s.orders !== null && s.meta !== null);
    return NextResponse.json({ ok, stores, elapsedMs: Date.now() - started }, { status: ok ? 200 : 502 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
