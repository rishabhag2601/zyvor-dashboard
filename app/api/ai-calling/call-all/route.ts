import { NextRequest, NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { getCallAllRun, startCallAll, stopCallAll, callAllOutcomes } from "@/lib/voiceAgent/aiCallAllRunner";

// Server-side Call All (lib/voiceAgent/aiCallAllRunner.ts). The page starts a
// run with POST, polls GET for progress and stops it with DELETE. The run
// keeps going when the page is closed or in a background tab.
export async function GET() {
  const run = getCallAllRun();
  if (!run) return NextResponse.json({ run: null });
  return NextResponse.json({ run, outcomes: await callAllOutcomes(run) });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  if (!Array.isArray(body.orderNames)) return NextResponse.json({ ok: false, error: "orderNames must be an array" }, { status: 400 });
  const user = await getZyvorSessionUser();
  const result = startCallAll(body.orderNames, user?.email ?? null);
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}

export async function DELETE() {
  return NextResponse.json({ ok: stopCallAll() });
}
