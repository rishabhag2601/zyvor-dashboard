import { NextRequest, NextResponse } from "next/server";
import { trackAgentRun } from "@/lib/aiAgents/pulse";
import { syncIgDms } from "@/lib/igDm/sync";

// Internal-only endpoint for scripts/ig-dm-sync-cron.mjs, exempted from the
// session middleware (Bearer AUTH_SECRET, same as comments-sync). Zyvor only.
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const r = await trackAgentRun("instagram-dms", "Reading Instagram DMs", () => syncIgDms("zyvor"), (x) => ({
    ok: x.ok,
    summary: x.ok ? `New ${x.newMessages}, waiting ${x.waiting}, drafted ${x.drafted}, auto-sent ${x.autoSent}, held ${x.held}` : x.error ?? "failed",
  }));
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
