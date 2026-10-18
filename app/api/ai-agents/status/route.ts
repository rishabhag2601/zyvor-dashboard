import { NextResponse } from "next/server";
import { getAgentsSnapshot } from "@/lib/aiAgents/status";

// Live state of every AI agent (lib/aiAgents/status.ts). Read-only. Gated by
// the "ai-agents" module in lib/zyvorAccess.ts.
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await getAgentsSnapshot());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
