import { NextRequest, NextResponse } from "next/server";
import { trackAgentRun } from "@/lib/aiAgents/pulse";
import { runNdrTicketFollowUp } from "@/lib/ndrTicketFollowUp";

// Internal-only endpoint for scripts/ndr-ticket-followup-cron.mjs, exempted
// from the session middleware like the other /api/internal routes (shared
// AUTH_SECRET only). Follows up quiet reattempt tickets of NDR orders the
// customer agreed to on a call (lib/ndrTicketFollowUp.ts). Zyvor only.
// Body { dryRun: true, only?: ["#4015"] } returns the comments unposted.
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const opts = { dryRun: body?.dryRun === true, only: Array.isArray(body?.only) ? body.only.map(String) : undefined };
  try {
    const r = opts.dryRun
      ? await runNdrTicketFollowUp(opts)
      : await trackAgentRun("ndr-follower", "Following up quiet tickets of call-agreed NDR orders", () => runNdrTicketFollowUp(opts), (x) => ({
          ok: x.ok,
          summary: x.disabled ? "Switched off" : x.ok ? `Agreed ${x.agreed}, followed up ${x.posted.length}, failed ${x.failed.length}` : x.error ?? "failed",
        }));
    return NextResponse.json(r, { status: r.ok ? 200 : 502 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
