import { NextRequest, NextResponse } from "next/server";
import { runAutoReplyPass } from "../../shipmozo/ndr-auto-reply";

// Internal-only endpoint for scripts/ndr-auto-reply-cron.mjs — exempted from
// the auth middleware matcher (same pattern as /api/ingest) since the cron
// script has no dashboard session, only a shared secret. Scope: Zyvor only,
// per this feature's explicit scope.
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await runAutoReplyPass("zyvor");
  return NextResponse.json(result);
}
