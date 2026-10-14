import fs from "node:fs";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { zyvorOnly } from "@/lib/videoGen/route";

export const runtime = "nodejs";

// One of the reel's uploaded photos (thumbnails in the storyboard editor).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; index: string }> }) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const { id, index } = await params;
  const reel = await getDb("zyvor").videoReel.findUnique({ where: { id: Number(id) } });
  const p = reel ? (JSON.parse(reel.photoPathsJson) as string[])[Number(index)] : undefined;
  if (!p || !fs.existsSync(p)) return NextResponse.json({ error: "No such photo." }, { status: 404 });
  const type = p.endsWith(".png") ? "image/png" : p.endsWith(".webp") ? "image/webp" : "image/jpeg";
  return new NextResponse(fs.readFileSync(p), { headers: { "Content-Type": type, "Cache-Control": "private, max-age=86400" } });
}
