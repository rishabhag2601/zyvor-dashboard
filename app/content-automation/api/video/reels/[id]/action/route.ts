import { NextRequest, NextResponse } from "next/server";
import { zyvorOnly } from "@/lib/videoGen/route";
import { LimitError } from "@/lib/videoGen/jobs";
import { produce, replan, rerender } from "@/lib/videoStudio/reels";

export const runtime = "nodejs";

// { action: "produce" | "replan" | "rerender", brief? }
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const id = Number((await params).id);
  const body = await req.json().catch(() => ({}));
  try {
    if (body.action === "produce") await produce(id, g.actor);
    else if (body.action === "replan") await replan(id, typeof body.brief === "string" ? body.brief : undefined);
    else if (body.action === "rerender") await rerender(id);
    else return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: e instanceof LimitError ? 429 : 400 });
  }
}
