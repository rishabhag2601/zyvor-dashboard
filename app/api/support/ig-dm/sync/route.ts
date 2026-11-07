import { NextResponse } from "next/server";
import { trackAgentRun } from "@/lib/aiAgents/pulse";
import { syncIgDms } from "@/lib/igDm/sync";

// "Sync now" on the Instagram DMs tab. Zyvor only (the page / IG ids are Zyvor's).
export async function POST() {
  const r = await trackAgentRun("instagram-dms", "Reading Instagram DMs (manual)", () => syncIgDms("zyvor"), (x) => ({ ok: x.ok, summary: x.ok ? `New ${x.newMessages}, drafted ${x.drafted}, auto-sent ${x.autoSent}` : x.error ?? "failed" }));
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
