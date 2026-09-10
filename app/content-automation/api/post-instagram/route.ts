import { NextRequest, NextResponse } from "next/server";
import { postViaInstagram } from "@/lib/content-automation/instagramWorker";
import { getImageEntry } from "@/lib/content-automation/imageStore";

export const runtime = "nodejs";
export const maxDuration = 150;

export async function POST(req: NextRequest) {
  try {
    const { imageId, caption } = await req.json();
    if (!imageId) return NextResponse.json({ error: "imageId required" }, { status: 400 });
    if (!caption) return NextResponse.json({ error: "caption required" }, { status: 400 });

    const entry = getImageEntry(imageId);
    if (!entry) {
      return NextResponse.json(
        { error: "Image id expired — regenerate images and try again" },
        { status: 400 }
      );
    }

    const result = await postViaInstagram(
      entry.buf.toString("base64"),
      entry.mime,
      caption
    );
    return NextResponse.json(result);
  } catch (err) {
    console.error("[instagram]", new Date().toISOString(), (err as Error).message);
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
