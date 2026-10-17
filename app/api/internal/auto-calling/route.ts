import { NextRequest, NextResponse } from "next/server";
import { autoCallTick } from "@/lib/voiceAgent/autoCalling";

// Internal-only endpoint for scripts/auto-calling-cron.mjs, exempted from the
// session middleware like the other /api/internal routes: the cron has only
// the shared AUTH_SECRET. Starts a scheduled calling run when a slot is open
// (lib/voiceAgent/autoCalling.ts) and returns at once.
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, ...(await autoCallTick()) });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
