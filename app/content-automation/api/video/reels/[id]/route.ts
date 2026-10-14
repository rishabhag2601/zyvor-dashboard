import { NextRequest, NextResponse } from "next/server";
import { zyvorOnly } from "@/lib/videoGen/route";
import { saveStoryboard } from "@/lib/videoStudio/reels";

export const runtime = "nodejs";

// Save an edited storyboard (and optionally the model / clip audio setting).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const body = await req.json().catch(() => ({}));
  try {
    await saveStoryboard(Number((await params).id), body.storyboard, { model: body.model, clipAudio: body.clipAudio });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
