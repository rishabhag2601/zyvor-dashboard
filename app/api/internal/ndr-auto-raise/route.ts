import { NextRequest, NextResponse } from "next/server";
import { trackAgentRun } from "@/lib/aiAgents/pulse";
import { runNdrAutoRaise } from "@/lib/ndrAutoRaise";

// Internal-only endpoint for scripts/ndr-auto-raise-cron.mjs, exempted from
// the session middleware like the other /api/internal routes (shared
// AUTH_SECRET only). Raises reattempt tickets for NDR orders with none open
// (lib/ndrAutoRaise.ts). Zyvor only.
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const r = await trackAgentRun("ndr-raiser", "Checking NDR orders for missing reattempt tickets", runNdrAutoRaise, (x) => ({
      ok: x.ok,
      summary: x.disabled ? "Switched off" : x.ok ? `Checked ${x.checked}, raised ${x.raised.length}, failed ${x.failed.length}` : x.error ?? "failed",
    }));
    return NextResponse.json(r, { status: r.ok ? 200 : 502 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
