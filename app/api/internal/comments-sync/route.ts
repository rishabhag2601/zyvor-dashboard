import { NextRequest, NextResponse } from "next/server";
import { trackAgentRun } from "@/lib/aiAgents/pulse";
import { syncAdComments } from "@/lib/adComments/sync";

// Internal-only endpoint for scripts/ad-comments-sync-zyvor.mjs, exempted
// from the session middleware (same pattern as support-email-sync): the
// cron has no session, only the shared AUTH_SECRET. Zyvor only (the page id
// in lib/adComments/pageToken.ts is Zyvor's).
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const r = await trackAgentRun("social-comments", "Reading Facebook and Instagram comments", () => syncAdComments("zyvor"), (x) => ({
    ok: x.ok,
    summary: x.ok ? `New ${x.newComments ?? 0}, classified ${x.classified ?? 0}, auto-replied ${x.autoReplied ?? 0}, hidden ${x.autoHidden ?? 0}, deleted ${x.autoDeleted ?? 0}` : x.reason === "permission_pending" ? "Waiting for Meta permissions" : x.error ?? x.reason ?? "failed",
  }));
  // permission_pending is an expected state until Meta scopes are granted,
  // not a server error.
  return NextResponse.json(r, { status: r.ok || r.reason === "permission_pending" ? 200 : 502 });
}
